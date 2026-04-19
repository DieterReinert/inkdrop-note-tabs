import { Buffer } from 'node:buffer'
import { EditorView, type ViewUpdate } from '@codemirror/view'
import type {
  EditorCommands,
  EditorViewMode,
  EnvironmentCommands,
  MDECommands
} from '@inkdropapp/types'
import { SessionStore } from './session-store.js'
import type {
  NoteTab,
  NoteTabsSnapshot,
  PersistedTab,
  TabSelection
} from './types.js'

const DEFAULT_SNAPSHOT: NoteTabsSnapshot = {
  tabs: [],
  activeTabId: null,
  canReopenClosedTab: false,
  isRestoring: true
}

const DEFAULT_VIEW_MODE: EditorViewMode = 'edit'

interface StoreSnapshot {
  noteId: string | null
  title: string
  bookId: string | null
  savedBody: string
  viewMode: EditorViewMode
  savingNoteId: string | null
}

interface ManagerConfig {
  maxTabs: number
  maxClosedTabs: number
  maxPersistedDraftBytes: number
  persistDirtyDrafts: boolean
  restorePreviousSession: boolean
}

interface PendingActivation {
  noteId: string
  focusEditor: boolean
}

type Listener = () => void

let tabManager: TabManager | null = null

export class TabManager {
  private readonly listeners = new Set<Listener>()
  private readonly warnedForLargeDrafts = new Set<string>()
  private readonly dispatchEnvironment =
    inkdrop.commands.getDispatch<EnvironmentCommands>(document.body)
  private readonly dispatchEditor =
    inkdrop.commands.getDispatch<EditorCommands>(document.body)
  private readonly dispatchMde =
    inkdrop.commands.getDispatch<MDECommands>(document.body)

  private sessionStore: SessionStore | null = null
  private extension: ReturnType<typeof EditorView.updateListener.of> | null = null
  private tabs: NoteTab[] = []
  private closedTabs: NoteTab[] = []
  private activeTabId: string | null = null
  private snapshot: NoteTabsSnapshot = DEFAULT_SNAPSHOT
  private prevStoreSnapshot: StoreSnapshot | null = null
  private pendingActivation: PendingActivation | null = null

  private editorLoadSub: { dispose(): void } | null = null
  private editorUnloadSub: { dispose(): void } | null = null
  private appQuitSub: { dispose(): void } | null = null
  private storeUnsubscribe: (() => void) | null = null

  private isApplyingDraft = false
  private isRestoring = true
  private persistenceErrorShown = false

  activate() {
    this.sessionStore = new SessionStore(this.handlePersistenceError)
    this.extension = EditorView.updateListener.of(this.handleEditorUpdate)
    this.prevStoreSnapshot = this.getStoreSnapshot()

    this.editorLoadSub = inkdrop.onEditorLoad(this.extendEditor)
    this.editorUnloadSub = inkdrop.onEditorUnload(this.handleEditorUnload)
    this.appQuitSub = inkdrop.onAppQuit(this.handleAppQuit)
    this.storeUnsubscribe = inkdrop.store.subscribe(this.handleStoreChange)

    if (inkdrop.getActiveEditor()) {
      this.extendEditor()
    }

    void this.restoreTabs()
  }

  deactivate() {
    this.captureCurrentEditorState()
    this.unextendEditor()

    if (this.editorLoadSub) {
      this.editorLoadSub.dispose()
      this.editorLoadSub = null
    }

    if (this.editorUnloadSub) {
      this.editorUnloadSub.dispose()
      this.editorUnloadSub = null
    }

    if (this.appQuitSub) {
      this.appQuitSub.dispose()
      this.appQuitSub = null
    }

    if (this.storeUnsubscribe) {
      this.storeUnsubscribe()
      this.storeUnsubscribe = null
    }

    if (this.sessionStore) {
      void this.sessionStore.dispose()
    }
  }

  subscribe(listener: Listener) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot(): NoteTabsSnapshot {
    return this.snapshot
  }

  activateTab(noteId: string, opts?: { focusEditor?: boolean; pushState?: boolean }) {
    const tab = this.findTab(noteId)
    if (!tab) return

    const current = this.getStoreSnapshot()
    if (current.noteId) {
      this.captureCurrentEditorState(current.noteId, current)
    }

    this.pendingActivation = {
      noteId,
      focusEditor: opts?.focusEditor ?? true
    }

    this.dispatchEnvironment('core:open-note', {
      noteId,
      selectInNoteListBar: true,
      pushState: opts?.pushState ?? false,
      viewMode: tab.viewMode
    })
  }

  closeCurrentTab() {
    if (!this.activeTabId) return
    this.closeTab(this.activeTabId)
  }

  closeTab(noteId: string) {
    const index = this.tabs.findIndex(tab => tab.noteId === noteId)
    if (index < 0) return

    const current = this.getStoreSnapshot()
    if (current.noteId === noteId) {
      this.captureCurrentEditorState(noteId, current)
    }

    const [closedTab] = this.tabs.splice(index, 1)
    this.pushClosedTab(cloneTab(closedTab))

    const wasActive = this.activeTabId === noteId
    const nextTab = wasActive
      ? this.tabs[index] ?? this.tabs[index - 1] ?? null
      : null

    if (wasActive) {
      this.activeTabId = nextTab ? nextTab.noteId : null
    }

    this.emitChange()
    this.persistSession()

    if (!wasActive) return

    if (nextTab) {
      this.activateTab(nextTab.noteId, { focusEditor: false, pushState: false })
      return
    }

    this.pendingActivation = null
    this.dispatchEnvironment('core:close-note')
  }

  reopenClosedTab() {
    const closedTab = this.closedTabs.shift()
    if (!closedTab) return

    const existing = this.findTab(closedTab.noteId)
    if (existing) {
      this.emitChange()
      this.activateTab(existing.noteId, { focusEditor: false, pushState: false })
      return
    }

    this.tabs.push(cloneTab(closedTab))
    this.trimTabs(closedTab.noteId)
    this.emitChange()
    this.persistSession()
    this.activateTab(closedTab.noteId, { focusEditor: false, pushState: false })
  }

  openRelativeTab(offset: number) {
    if (this.tabs.length < 2 || !this.activeTabId) return

    const currentIndex = this.tabs.findIndex(tab => tab.noteId === this.activeTabId)
    if (currentIndex < 0) return

    const nextIndex = (currentIndex + offset + this.tabs.length) % this.tabs.length
    const nextTab = this.tabs[nextIndex]
    if (!nextTab) return

    this.activateTab(nextTab.noteId, { focusEditor: false, pushState: false })
  }

  private async restoreTabs() {
    const config = this.getConfig()
    if (config.restorePreviousSession) {
      const session = await this.sessionStore?.load()
      if (session && session.tabs.length > 0) {
        this.tabs = session.tabs.map(deserializeTab)
        this.closedTabs = session.closedTabs.map(deserializeTab)
        if (!config.persistDirtyDrafts) {
          for (const tab of [...this.tabs, ...this.closedTabs]) {
            tab.draftBody = null
          }
        }
        this.trimTabs()
        this.activeTabId =
          session.activeTabId && this.findTab(session.activeTabId)
            ? session.activeTabId
            : this.tabs[0]?.noteId ?? null
        this.isRestoring = false
        this.emitChange()

        const current = this.getStoreSnapshot()
        if (this.activeTabId) {
          if (current.noteId === this.activeTabId) {
            this.syncTabFromStore(current)
            this.pendingActivation = {
              noteId: this.activeTabId,
              focusEditor: false
            }
            this.tryRestorePendingTab()
          } else {
            this.activateTab(this.activeTabId, {
              focusEditor: false,
              pushState: false
            })
          }
        }
        return
      }
    }

    this.isRestoring = false
    this.ensureTabForSnapshot(this.getStoreSnapshot())
    this.emitChange()
    this.persistSession()
  }

  private handleStoreChange = () => {
    const next = this.getStoreSnapshot()
    const prev = this.prevStoreSnapshot
    const didNoteChange = !prev || prev.noteId !== next.noteId

    if (prev?.noteId && didNoteChange) {
      this.captureCurrentEditorState(prev.noteId, prev)
    }

    if (prev?.savingNoteId && !next.savingNoteId) {
      this.handleSaveCompleted(prev.savingNoteId, next)
    }

    if (prev?.noteId && !next.noteId) {
      this.handleNoteClosed(prev.noteId)
      this.prevStoreSnapshot = next
      return
    }

    if (
      !prev ||
      didNoteChange ||
      prev.title !== next.title ||
      prev.bookId !== next.bookId ||
      prev.viewMode !== next.viewMode ||
      prev.savedBody !== next.savedBody
    ) {
      this.ensureTabForSnapshot(next)
      this.syncTabFromStore(next, { syncSavedBody: didNoteChange })
    }

    if (
      didNoteChange &&
      next.noteId &&
      this.pendingActivation?.noteId !== next.noteId
    ) {
      const nextTab = this.findTab(next.noteId)
      if (nextTab && (isDirtyTab(nextTab) || nextTab.selection)) {
        this.pendingActivation = {
          noteId: next.noteId,
          focusEditor: false
        }
      }
    }

    this.prevStoreSnapshot = next
    this.tryRestorePendingTab()
  }

  private handleEditorUpdate = (update: ViewUpdate) => {
    if (this.isApplyingDraft || !this.activeTabId) return
    if (!update.docChanged && !update.selectionSet) return

    const tab = this.findTab(this.activeTabId)
    if (!tab) return

    let didChangeDirtyState = false

    if (update.docChanged) {
      const body = update.state.doc.toString()
      const dirty = body !== tab.savedBody
      const nextDraftBody = dirty ? body : null
      didChangeDirtyState = nextDraftBody !== tab.draftBody
      tab.draftBody = nextDraftBody
    }

    if (update.selectionSet) {
      tab.selection = {
        anchor: update.state.selection.main.anchor,
        head: update.state.selection.main.head
      }
    }

    if (didChangeDirtyState) {
      this.emitChange()
    }

    if (update.docChanged) {
      this.persistSession()
    }
  }

  private handleEditorUnload = () => {
    this.captureCurrentEditorState()
  }

  private handleAppQuit = () => {
    this.captureCurrentEditorState()
    void this.sessionStore?.flush()
  }

  private extendEditor = () => {
    if (!this.extension) return
    this.dispatchMde('editor:add-extension', {
      extension: this.extension
    })
    this.tryRestorePendingTab()
  }

  private unextendEditor = () => {
    if (!this.extension) return
    this.dispatchMde('editor:remove-extension', {
      extension: this.extension
    })
  }

  private tryRestorePendingTab() {
    if (!this.pendingActivation) return

    const current = this.getStoreSnapshot()
    if (!current.noteId || current.noteId !== this.pendingActivation.noteId) return

    const tab = this.findTab(current.noteId)
    if (!tab) {
      this.pendingActivation = null
      return
    }

    const view = getEditorView()
    if (!view) return

    const targetBody = tab.draftBody ?? current.savedBody
    const currentBody = view.state.doc.toString()
    const selection = clampSelection(tab.selection, targetBody.length)

    this.isApplyingDraft = true
    try {
      if (currentBody !== targetBody) {
        view.dispatch({
          changes: {
            from: 0,
            to: view.state.doc.length,
            insert: targetBody
          }
        })
      }

      if (selection) {
        view.dispatch({
          selection,
          scrollIntoView: true
        })
      }
    } finally {
      this.isApplyingDraft = false
    }

    if (this.pendingActivation.focusEditor) {
      this.dispatchEditor('editor:focus')
    }

    this.pendingActivation = null
  }

  private handleNoteClosed(noteId: string) {
    const index = this.tabs.findIndex(tab => tab.noteId === noteId)
    if (index < 0) {
      this.activeTabId = null
      this.emitChange()
      return
    }

    const [closedTab] = this.tabs.splice(index, 1)
    this.pushClosedTab(cloneTab(closedTab))

    const nextTab = this.tabs[index] ?? this.tabs[index - 1] ?? null
    this.activeTabId = nextTab ? nextTab.noteId : null
    this.emitChange()
    this.persistSession()

    if (nextTab) {
      this.activateTab(nextTab.noteId, { focusEditor: false, pushState: false })
    }
  }

  private handleSaveCompleted(noteId: string, snapshot: StoreSnapshot) {
    const tab = this.findTab(noteId)
    if (!tab) return

    tab.savedBody = snapshot.noteId === noteId ? snapshot.savedBody : tab.savedBody
    if (tab.draftBody === tab.savedBody) {
      tab.draftBody = null
    }

    this.emitChange()
    this.persistSession()
  }

  private ensureTabForSnapshot(snapshot: StoreSnapshot) {
    if (!snapshot.noteId) {
      this.activeTabId = null
      return
    }

    const existing = this.findTab(snapshot.noteId)
    if (existing) {
      existing.title = snapshot.title
      existing.bookId = snapshot.bookId
      existing.viewMode = snapshot.viewMode
      existing.savedBody = snapshot.savedBody
      existing.lastViewedAt = Date.now()
    } else {
      this.tabs.push({
        noteId: snapshot.noteId,
        title: snapshot.title,
        bookId: snapshot.bookId,
        viewMode: snapshot.viewMode,
        lastViewedAt: Date.now(),
        savedBody: snapshot.savedBody,
        draftBody: null,
        selection: null
      })
      this.trimTabs(snapshot.noteId)
    }

    this.closedTabs = this.closedTabs.filter(tab => tab.noteId !== snapshot.noteId)
    this.activeTabId = snapshot.noteId
  }

  private syncTabFromStore(
    snapshot: StoreSnapshot,
    opts?: {
      syncSavedBody?: boolean
    }
  ) {
    if (!snapshot.noteId) return
    const tab = this.findTab(snapshot.noteId)
    if (!tab) return

    tab.title = snapshot.title
    tab.bookId = snapshot.bookId
    tab.viewMode = snapshot.viewMode

    if (opts?.syncSavedBody) {
      tab.savedBody = snapshot.savedBody
    }

    if (tab.draftBody === tab.savedBody) {
      tab.draftBody = null
    }

    this.emitChange()
    this.persistSession()
  }

  private captureCurrentEditorState(noteId = this.activeTabId ?? undefined, store?: StoreSnapshot) {
    if (!noteId) return

    const tab = this.findTab(noteId)
    if (!tab) return

    const view = getEditorView()
    if (view) {
      const body = view.state.doc.toString()
      const selection = view.state.selection.main
      const savedBody = store?.savedBody ?? tab.savedBody
      const nextDraftBody = body === savedBody ? null : body
      const didChangeDirtyState = nextDraftBody !== tab.draftBody

      tab.savedBody = savedBody
      tab.selection = {
        anchor: selection.anchor,
        head: selection.head
      }
      tab.draftBody = nextDraftBody
      tab.lastViewedAt = Date.now()

      if (didChangeDirtyState) {
        this.emitChange()
      }

      this.persistSession()
      return
    }

    const legacyEditor = getLegacyEditor()
    if (!legacyEditor) return

    const body = legacyEditor.getValue()
    const anchor = legacyEditor.getCursor('anchor')
    const head = legacyEditor.getCursor('head')
    const savedBody = store?.savedBody ?? tab.savedBody
    const nextDraftBody = body === savedBody ? null : body

    tab.savedBody = savedBody
    tab.selection = {
      anchor: legacyEditor.indexFromPos(anchor),
      head: legacyEditor.indexFromPos(head)
    }
    tab.draftBody = nextDraftBody
    tab.lastViewedAt = Date.now()
    this.emitChange()
    this.persistSession()
  }

  private trimTabs(protectedNoteId?: string) {
    const { maxTabs } = this.getConfig()
    if (this.tabs.length <= maxTabs) return

    const removableTabs = this.tabs
      .filter(
        tab => tab.noteId !== this.activeTabId && tab.noteId !== protectedNoteId
      )
      .sort((a, b) => {
        const aDirty = isDirtyTab(a) ? 1 : 0
        const bDirty = isDirtyTab(b) ? 1 : 0
        if (aDirty !== bDirty) return aDirty - bDirty
        return a.lastViewedAt - b.lastViewedAt
      })

    while (this.tabs.length > maxTabs && removableTabs.length > 0) {
      const tab = removableTabs.shift()
      if (!tab) break
      this.tabs = this.tabs.filter(current => current.noteId !== tab.noteId)
      this.pushClosedTab(cloneTab(tab))
    }
  }

  private pushClosedTab(tab: NoteTab) {
    this.closedTabs = [tab, ...this.closedTabs.filter(item => item.noteId !== tab.noteId)]
    const { maxClosedTabs } = this.getConfig()
    this.closedTabs = this.closedTabs.slice(0, maxClosedTabs)
  }

  private persistSession() {
    if (this.isRestoring) return

    const config = this.getConfig()
    if (!config.restorePreviousSession) return

    this.sessionStore?.scheduleSave({
      version: 1,
      updatedAt: Date.now(),
      activeTabId: this.activeTabId,
      tabs: this.tabs.map(tab => serializeTab(tab, config, this.warnedForLargeDrafts)),
      closedTabs: this.closedTabs.map(tab =>
        serializeTab(tab, config, this.warnedForLargeDrafts)
      )
    })
  }

  private getConfig(): ManagerConfig {
    return {
      maxTabs: Math.max(1, inkdrop.config.get('note-tabs.maxTabs') || 12),
      maxClosedTabs: Math.max(
        0,
        inkdrop.config.get('note-tabs.maxClosedTabs') || 10
      ),
      maxPersistedDraftBytes: Math.max(
        1024,
        inkdrop.config.get('note-tabs.maxPersistedDraftBytes') || 1024 * 1024
      ),
      persistDirtyDrafts:
        inkdrop.config.get('note-tabs.persistDirtyDrafts') !== false,
      restorePreviousSession:
        inkdrop.config.get('note-tabs.restorePreviousSession') !== false
    }
  }

  private getStoreSnapshot(): StoreSnapshot {
    const {
      editingNote,
      editor: { savingNoteId = null, viewMode = DEFAULT_VIEW_MODE } = {}
    } = inkdrop.store.getState()

    return {
      noteId: editingNote ? editingNote._id : null,
      title: editingNote?.title || 'Untitled',
      bookId: editingNote?.bookId || null,
      savedBody: editingNote?.body || '',
      viewMode,
      savingNoteId
    }
  }

  private findTab(noteId: string) {
    return this.tabs.find(tab => tab.noteId === noteId) || null
  }

  private handlePersistenceError = (title: string, error: unknown) => {
    if (this.persistenceErrorShown) return
    this.persistenceErrorShown = true
    inkdrop.notifications.addError(title, {
      detail: error instanceof Error ? error.message : String(error),
      dismissable: true
    })
  }

  private emitChange() {
    this.snapshot = {
      tabs: this.tabs,
      activeTabId: this.activeTabId,
      canReopenClosedTab: this.closedTabs.length > 0,
      isRestoring: this.isRestoring
    }

    for (const listener of this.listeners) {
      listener()
    }
  }
}

export function setTabManager(manager: TabManager | null) {
  tabManager = manager
}

export function getTabManager() {
  return tabManager
}

function serializeTab(
  tab: NoteTab,
  config: ManagerConfig,
  warnedForLargeDrafts: Set<string>
): PersistedTab {
  const persisted: PersistedTab = {
    noteId: tab.noteId,
    title: tab.title,
    bookId: tab.bookId,
    viewMode: tab.viewMode,
    lastViewedAt: tab.lastViewedAt,
    selection: tab.selection
  }

  if (
    !config.persistDirtyDrafts ||
    !isDirtyTab(tab) ||
    typeof tab.draftBody !== 'string'
  ) {
    return persisted
  }

  const draftSize = Buffer.byteLength(tab.draftBody, 'utf8')
  if (draftSize > config.maxPersistedDraftBytes) {
    if (!warnedForLargeDrafts.has(tab.noteId)) {
      warnedForLargeDrafts.add(tab.noteId)
      inkdrop.notifications.addInfo('Skipped restoring a large draft on restart', {
        detail: `${tab.title || 'Untitled'} exceeded the note-tabs draft size limit.`,
        dismissable: true
      })
    }
    return persisted
  }

  persisted.savedBody = tab.savedBody
  persisted.draftBody = tab.draftBody
  return persisted
}

function deserializeTab(tab: PersistedTab): NoteTab {
  return {
    noteId: tab.noteId,
    title: tab.title,
    bookId: tab.bookId,
    viewMode: tab.viewMode,
    lastViewedAt: tab.lastViewedAt,
    savedBody: tab.savedBody ?? '',
    draftBody: tab.draftBody ?? null,
    selection: tab.selection
  }
}

function cloneTab(tab: NoteTab): NoteTab {
  return {
    ...tab,
    selection: tab.selection ? { ...tab.selection } : null
  }
}

function isDirtyTab(tab: NoteTab) {
  return typeof tab.draftBody === 'string' && tab.draftBody !== tab.savedBody
}

function getEditorView(editor = inkdrop.getActiveEditor()) {
  if (!editor) return null
  const candidate = editor as any
  if (
    candidate.state &&
    typeof candidate.dispatch === 'function' &&
    candidate.state.doc
  ) {
    return candidate
  }
  if (
    candidate.cm &&
    candidate.cm.state &&
    typeof candidate.cm.dispatch === 'function' &&
    candidate.cm.state.doc
  ) {
    return candidate.cm
  }

  return null
}

function getLegacyEditor(editor = inkdrop.getActiveEditor()) {
  if (!editor) return null
  const candidate = editor as any

  if (
    candidate.cm &&
    typeof candidate.cm.getValue === 'function' &&
    typeof candidate.cm.getCursor === 'function' &&
    typeof candidate.cm.indexFromPos === 'function'
  ) {
    return candidate.cm
  }

  if (
    typeof candidate.getValue === 'function' &&
    typeof candidate.getCursor === 'function' &&
    typeof candidate.indexFromPos === 'function'
  ) {
    return candidate
  }

  return null
}

function clampSelection(selection: TabSelection | null, length: number) {
  if (!selection) return null

  return {
    anchor: clamp(selection.anchor, length),
    head: clamp(selection.head, length)
  }
}

function clamp(value: number, max: number) {
  return Math.max(0, Math.min(value, max))
}
