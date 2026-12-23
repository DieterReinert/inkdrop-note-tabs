import { Transaction, type Text } from '@codemirror/state'
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import type {
  EditorCommands,
  EditorViewMode,
  Environment,
  EnvironmentCommands,
  MDECommands
} from '@inkdropapp/types'
import type { NoteTabsCommands } from './commands.js'
import { SessionStore, type Storage } from './session-store.js'
import { Tabs, clampSelection, dirty } from './tabs.js'
import type { ManagerConfig, NoteTabsSnapshot, NoteTab } from './types.js'

export function readConfig(env: Environment): ManagerConfig {
  const get = (key: string): unknown => env.config.get(`note-tabs.${key}`)
  function integer(key: string, minimum: number, fallback: number) {
    const n = get(key)
    return typeof n === 'number' && Number.isSafeInteger(n)
      ? Math.max(minimum, n)
      : fallback
  }
  return {
    maxTabs: integer('maxTabs', 1, 12),
    maxClosedTabs: integer('maxClosedTabs', 0, 10),
    maxPersistedDraftBytes: integer('maxPersistedDraftBytes', 1024, 1048576),
    persistDirtyDrafts: get('persistDirtyDrafts') !== false,
    restorePreviousSession: get('restorePreviousSession') !== false
  }
}

function readStore(env: Environment) {
  const { editingNote: note, editor = {} } = env.store.getState()
  const id: string | null =
    typeof note?._id === 'string' && note._id && typeof note.body === 'string'
      ? note._id
      : null
  return {
    id,
    title: typeof note?.title === 'string' ? note.title : 'Untitled',
    body: String(note?.body ?? ''),
    revision: typeof note?._rev === 'string' ? note._rev : null,
    bookId: typeof note?.bookId === 'string' ? note.bookId : null,
    viewMode: (editor.viewMode ?? 'edit') as EditorViewMode,
    saving: editor.savingNoteId as string | undefined,
    opening: editor.openingNoteId as string | undefined,
    changed: !!editor.changed,
    error: editor.lastError,
    readOnly: !!(editor.readOnly || editor.revisionLocked)
  }
}

type Selection = ReturnType<typeof readStore>
type Subscription = { dispose(): void }
type Commands = EnvironmentCommands &
  EditorCommands &
  MDECommands &
  NoteTabsCommands

export class TabManager {
  private readonly listeners = new Set<() => void>()
  private readonly subscriptions: Subscription[] = []
  private readonly warnings = new Set<string>()
  private readonly changedDuringLoad = new Set<string>()
  private readonly state: Tabs
  private readonly session: SessionStore
  private current: Selection
  private snapshot: NoteTabsSnapshot = {
    tabs: [],
    activeTabId: null,
    canReopenClosedTab: false,
    isRestoring: true
  }
  private owner?: { view: EditorView; id: string; doc: Text }
  private outgoing?: { view: EditorView; doc: Text }
  private saving?: { id: string; body: string; edited?: string }
  private requested?: string
  private closingNote = false
  private focus?: string
  private applying = false
  private interacted = false
  private stopped = false
  private restoring = true
  private quitting = false
  private installed = false
  private readonly extension = [
    EditorView.updateListener.of(update => this.onUpdate(update)),
    // Inkdrop reuses the EditorView. setState rebuilds view plugins without
    // an update transaction or another onEditorLoad event.
    ViewPlugin.define(view => {
      this.deferBind(view)
      return {}
    })
  ]
  readonly dispatch
  ready = Promise.resolve()

  constructor(
    private env: Environment,
    storage: Storage
  ) {
    this.state = new Tabs(readConfig(env))
    this.current = readStore(env)
    this.dispatch = env.commands.getDispatch<Commands>(document.body)
    this.session = new SessionStore(storage, reason => this.warn(reason))
  }

  add(subscription: Subscription) {
    this.subscriptions.push(subscription)
  }

  activate() {
    const env = this.env
    if (this.current.id) this.open(this.current)
    this.add(env.onEditorLoad(this.onLoad))
    this.add(
      env.onEditorUnload(() => {
        this.owner = this.outgoing = undefined
      })
    )
    this.add(
      env.onAppQuit(() => {
        this.quitting = true
        return this.restoring
          ? this.ready.then(() => this.session.flush())
          : this.session.flush()
      })
    )
    this.add({ dispose: env.store.subscribe(this.onStore) })
    this.add(env.localDB.onNoteChange(this.onNoteChange))
    for (const key of Object.keys(this.state.config)) {
      this.add(env.config.onDidChange(`note-tabs.${key}`, this.configure))
    }
    const view = env.getActiveEditor()
    if (view) this.onLoad(view)
    this.loadSession()
  }

  private loadSession() {
    this.restoring = true
    this.ready = this.restore().catch(() => {
      this.session.cancel()
      this.restoring = false
      this.warn(
        'Note Tabs could not finish restoring. Reload the plugin before continuing.'
      )
    })
  }

  deactivate() {
    this.stopped = true
    this.owner = this.outgoing = undefined
    this.listeners.clear()
    const closing = this.session.dispose(this.ready)
    for (const sub of this.subscriptions.reverse()) {
      try {
        sub.dispose()
      } catch {
        this.warn('Note Tabs could not finish cleanup. Reload Inkdrop.')
      }
    }
    this.subscriptions.length = 0
    return closing
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  getSnapshot = () => this.snapshot

  private warn(reason: string) {
    if (this.warnings.has(reason)) return
    this.warnings.add(reason)
    this.env.notifications.addError(reason, { dismissable: true })
  }

  private configure = () => {
    if (this.stopped) return
    const wasEnabled = this.state.config.restorePreviousSession
    this.state.configure(readConfig(this.env))
    if (!this.state.config.restorePreviousSession) this.session.cancel()
    else if (!wasEnabled && !this.restoring) this.loadSession()
    this.changed()
  }

  private changed() {
    const { tabs, closedTabs, activeTabId } = this.state
    this.snapshot = {
      tabs: tabs.map(t => ({ ...t })),
      activeTabId,
      canReopenClosedTab: closedTabs.length > 0,
      isRestoring: this.restoring
    }
    for (const listener of this.listeners) listener()
    this.persist()
  }

  private persist() {
    if (
      this.restoring ||
      !this.state.config.restorePreviousSession ||
      this.env.isMainWindow === false
    )
      return
    this.session.scheduleSave(() =>
      this.state.serialize(() =>
        this.warn(
          'A draft exceeds the Note Tabs size limit. Save it before reloading or quitting.'
        )
      )
    )
  }

  private async restore() {
    const state = this.state
    const session =
      this.env.isMainWindow === false || !state.config.restorePreviousSession
        ? null
        : await this.session.load()
    const resume = state.config.restorePreviousSession && session
    if (this.stopped && !this.interacted) return
    if (resume) {
      // A cursor event can bind the initial view before the draft arrives.
      this.owner = undefined
      if (this.interacted) {
        state.merge(resume, this.changedDuringLoad)
      } else {
        state.restore(resume)
        if (!state.activeTabId) this.open(this.current)
        else if (state.activeTabId === this.current.id) {
          const viewMode = state.find(state.activeTabId)!.viewMode
          this.open({ ...this.current, viewMode })
          if (!this.quitting && viewMode !== this.current.viewMode) {
            const commands = {
              edit: 'view:show-editor',
              preview: 'view:show-preview',
              sideBySide: 'view:show-side-by-side'
            } as const
            this.dispatch(commands[viewMode])
          }
        }
      }
    }
    this.changedDuringLoad.clear()
    this.restoring = false
    this.changed()
    if (this.stopped || this.quitting) return
    if (
      !this.interacted &&
      state.activeTabId &&
      state.activeTabId !== this.current.id
    ) {
      this.activateTab(state.activeTabId, false)
    } else this.bindEditor()
  }

  activateTab(id: string, focus = true) {
    const tab = this.state.find(id)
    if (!tab || this.stopped) return
    this.interacted = true
    this.focus = focus ? id : undefined
    if (
      id === this.current.id &&
      !this.requested &&
      !this.current.opening &&
      !this.closingNote
    ) {
      this.bindEditor()
      return
    }
    this.closingNote = false
    this.requested = id
    this.dispatch('core:open-note', {
      noteId: id,
      selectInNoteListBar: true,
      pushState: false,
      viewMode: tab.viewMode
    })
  }

  openRelativeTab(offset: number) {
    const id = this.state.relative(
      offset,
      this.requested ?? this.state.activeTabId
    )
    if (id) this.activateTab(id, false)
  }

  closeCurrentTab() {
    const id = this.state.activeTabId
    if (id) this.closeTab(id)
  }

  closeTab(id: string) {
    if (!this.state.find(id) || this.stopped) return
    const navigate = this.state.activeTabId === id || this.requested === id
    this.interacted = true
    if (this.restoring) this.changedDuringLoad.add(id)
    this.state.close(id)
    this.changed()
    if (!navigate) return
    if (this.state.activeTabId) this.activateTab(this.state.activeTabId, false)
    else {
      this.requested = undefined
      this.closingNote = true
      this.dispatch('core:close-note')
    }
  }

  reopenClosedTab() {
    const tab = this.state.reopen()
    if (!tab) return
    this.changed()
    this.activateTab(tab.noteId, false)
  }

  private open(current: Selection) {
    const { id, title, bookId, viewMode, body } = current
    if (!id) return
    const previous =
      this.state.find(id) ?? this.state.closedTabs.find(t => t.noteId === id)
    if (
      previous &&
      dirty(previous) &&
      (previous.unverified || previous.savedBody !== body) &&
      previous.draftBody !== body
    )
      this.conflict()
    const tab = this.state.open({
      noteId: id,
      title,
      bookId,
      viewMode,
      savedBody: body
    })
    if (current.changed && !current.opening && !previous) {
      this.interacted = true
      // Late activation: the Redux body can already be an unsaved edit.
      this.captureExisting(tab, current)
    }
  }

  private captureExisting(tab: NoteTab, { body, revision }: Selection) {
    const id = tab.noteId
    tab.unverified = true
    tab.draftBody = body
    const db = this.env.localDB.notes
    if (!db) return
    void db
      .get(id)
      .then(saved => {
        if (
          this.stopped ||
          !tab.unverified ||
          saved?._id !== id ||
          typeof saved.body !== 'string'
        )
          return
        if (this.state.find(id) !== tab && !this.state.closedTabs.includes(tab))
          return
        if (revision && revision !== saved._rev) {
          this.state.protect(tab, true)
          this.conflict()
          this.changed()
          return
        }
        delete tab.unverified
        tab.savedBody = saved.body
        const latest = tab.draftBody ?? body
        tab.draftBody = latest === saved.body ? null : latest
        this.changed()
      })
      .catch(() => {
        if (!this.stopped)
          this.warn(
            'Save the current note before reloading. Note Tabs could not verify its saved version.'
          )
      })
  }

  private conflict() {
    this.warn(
      'The saved note changed. Note Tabs kept your earlier draft separately. Check session.json recovery before reloading.'
    )
  }

  private onNoteChange = ({ id, doc, deleted }: Record<string, unknown>) => {
    if (this.stopped || typeof id !== 'string') return
    if (deleted && this.restoring) {
      this.interacted = true
      this.changedDuringLoad.add(id)
    }
    const tab =
      this.state.find(id) ?? this.state.closedTabs.find(t => t.noteId === id)
    if (!tab) return
    if (deleted) {
      const active = this.state.activeTabId === id
      if (dirty(tab)) this.conflict()
      this.state.remove(id)
      this.changed()
      if (active && this.state.activeTabId)
        this.activateTab(this.state.activeTabId, false)
    } else if (
      doc &&
      typeof doc === 'object' &&
      '_id' in doc &&
      doc._id === id &&
      'body' in doc &&
      typeof doc.body === 'string'
    ) {
      if (this.saving?.id === id && this.saving.body === doc.body)
        this.completeSave()
      else if (tab.draftBody === doc.body) this.state.saved(id, doc.body)
      else if (dirty(tab) && tab.savedBody !== doc.body) {
        this.state.protect(tab, true)
        this.conflict()
      } else if (!dirty(tab)) tab.savedBody = doc.body
      if ('title' in doc && typeof doc.title === 'string') tab.title = doc.title
      if ('bookId' in doc && typeof doc.bookId === 'string')
        tab.bookId = doc.bookId
      this.changed()
    }
  }

  private completeSave() {
    if (!this.saving) return
    const { id, body, edited } = this.saving
    this.saving = undefined
    this.state.saved(id, body)
    // The user may have evicted the edited tab while its older save was pending.
    const archived = this.state.recovery.find(
      t => t.noteId === id && t.draftBody === edited && !t.conflict
    )
    if (archived) {
      archived.savedBody = body
      delete archived.unverified
    }
  }

  private onStore = () => {
    if (this.stopped || this.quitting) return
    const prev = this.current,
      next = readStore(this.env)
    this.current = next
    if (prev.saving !== next.saving) {
      if (this.saving && !next.error) {
        this.completeSave()
        this.changed()
      }
      this.saving = undefined
      if (next.saving && next.id === next.saving) {
        this.saving = { id: next.id, body: next.body }
      }
    }
    if (next.error && !next.opening && prev.opening === this.requested) {
      const id = this.requested
      this.requested = undefined
      // Only Inkdrop's identified missing-note failure is a deletion. A
      // failed sync, old revision or another request's error is not evidence.
      if (
        id &&
        next.error.cause?.status === 404 &&
        next.error.debugInfo?.noteId === id &&
        !next.error.debugInfo.revision
      ) {
        this.onNoteChange({ id, deleted: true })
        return
      }
    }
    if (prev.id !== next.id) {
      this.interacted = true
      this.closingNote = false
      const view = this.env.getActiveEditor()
      this.outgoing =
        view && prev.id ? { view, doc: view.state.doc } : undefined
      this.owner = undefined
      this.requested = undefined
      if (next.id) this.open(next)
      else if (prev.id && this.state.find(prev.id)) {
        if (this.restoring) this.changedDuringLoad.add(prev.id)
        this.state.close(prev.id)
        if (this.state.activeTabId)
          this.activateTab(this.state.activeTabId, false)
      }
      this.changed()
    } else if (next.id) {
      const tab = this.state.find(next.id)
      if (!tab) return
      if (
        prev.title !== next.title ||
        prev.bookId !== next.bookId ||
        prev.viewMode !== next.viewMode
      ) {
        Object.assign(tab, {
          title: next.title,
          bookId: next.bookId,
          viewMode: next.viewMode
        })
        this.changed()
      }
      if (
        prev.body !== next.body &&
        !next.changed &&
        (!dirty(tab) || prev.revision !== next.revision) &&
        next.body !== tab.draftBody &&
        next.body !== tab.savedBody
      ) {
        this.open(next)
        this.changed()
      }
    }
    if (prev.opening && !next.opening)
      this.deferBind(this.env.getActiveEditor())
  }

  private onLoad = (view: EditorView) => {
    if (
      this.stopped ||
      !view?.state?.doc ||
      view !== this.env.getActiveEditor()
    )
      return
    if (!this.installed) {
      try {
        this.dispatch('editor:add-extension', { extension: this.extension })
        this.installed = true
        this.add({
          dispose: () =>
            this.dispatch('editor:remove-extension', {
              extension: this.extension
            })
        })
      } catch {
        this.warn(
          'Note Tabs could not monitor this editor. Save the note before switching.'
        )
        return
      }
    }
    this.deferBind(view)
  }

  private deferBind(view?: EditorView | null) {
    if (view)
      queueMicrotask(() => {
        if (!this.stopped && view === this.env.getActiveEditor())
          this.bindEditor()
      })
  }

  editorRendered(id: string | null) {
    if (this.stopped || id !== this.current.id) return
    this.outgoing = undefined
    this.bindEditor()
  }

  private bindEditor() {
    if (this.stopped || this.quitting || this.restoring || this.applying) return
    const { id, opening, readOnly, body } = this.current
    if (!id || opening || readOnly || this.state.activeTabId !== id) return
    const tab = this.state.find(id),
      view = this.env.getActiveEditor()
    if (
      !tab ||
      !view?.state?.doc ||
      view.dom?.isConnected === false ||
      view.state.readOnly
    )
      return
    const doc = view.state.doc
    if (this.outgoing?.view === view && this.outgoing.doc === doc) return
    if (
      this.owner?.view !== view ||
      this.owner.id !== id ||
      this.owner.doc !== doc
    ) {
      const text = doc.toString()
      if (text !== body && text !== tab.draftBody) return
      const target = tab.draftBody ?? text
      const selection = clampSelection(tab.selection, target.length)
      this.applying = true
      try {
        if (target !== text || selection)
          view.dispatch({
            changes:
              target !== text
                ? { from: 0, to: doc.length, insert: target }
                : undefined,
            selection: selection ?? undefined,
            scrollIntoView: !!selection
          })
        const { anchor, head } = view.state.selection.main
        tab.selection = { anchor, head }
        this.owner = { view, id, doc: view.state.doc }
      } catch {
        this.warn(
          'Note Tabs could not restore the draft. Reopen the note to try again.'
        )
      } finally {
        this.applying = false
      }
    }
    if (this.focus === id) {
      this.focus = undefined
      this.dispatch('editor:focus')
    }
  }

  private onUpdate(update: ViewUpdate) {
    if (
      this.stopped ||
      this.applying ||
      (!update.docChanged && !update.selectionSet)
    )
      return
    const { id, body, readOnly } = this.current
    const { view, startState, state } = update
    if (
      !id ||
      readOnly ||
      this.state.activeTabId !== id ||
      this.env.getActiveEditor() !== view ||
      view.state !== state
    )
      return
    if (this.outgoing?.view === view && this.outgoing.doc === startState.doc)
      return
    const tab = this.state.find(id)
    if (!tab) return
    if (
      this.owner?.view !== view ||
      this.owner.id !== id ||
      this.owner.doc !== startState.doc
    ) {
      if (startState.doc.toString() !== body) return
      if (!update.docChanged && tab.draftBody !== null) return
    }
    this.owner = { view, id, doc: state.doc }
    const { anchor, head } = state.selection.main
    if (update.docChanged) {
      const text = state.doc.toString()
      if (
        update.transactions.some(
          tr => tr.annotation(Transaction.addToHistory) === false
        ) &&
        text === body
      ) {
        this.owner = undefined
        this.deferBind(view)
        return
      }
      this.interacted = true
      if (this.restoring) this.changedDuringLoad.add(id)
      if (this.saving?.id === id) {
        this.saving.edited = text
        // Undo to the old base is still an edit if the in-flight save wins.
        if (text === tab.savedBody && text !== this.saving.body)
          tab.unverified = true
      }
      this.state.edit(id, text, { anchor, head })
      this.changed()
    } else if (
      tab.selection?.anchor !== anchor ||
      tab.selection.head !== head
    ) {
      tab.selection = { anchor, head }
      this.persist()
    }
  }
}
