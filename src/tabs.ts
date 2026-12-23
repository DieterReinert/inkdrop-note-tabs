import type {
  ManagerConfig,
  NoteTab,
  PersistedSession,
  PersistedTab,
  TabSelection
} from './types.js'

type OpenNote = Pick<
  NoteTab,
  'noteId' | 'title' | 'bookId' | 'viewMode' | 'savedBody'
>
const encoder = new TextEncoder()

export function clampSelection(selection: TabSelection | null, length: number) {
  if (!selection) return null
  const limit = (n: number) => Math.max(0, Math.min(length, Math.trunc(n) || 0))
  return { anchor: limit(selection.anchor), head: limit(selection.head) }
}

export function dirty(tab: NoteTab) {
  return (
    tab.draftBody !== null &&
    (tab.unverified === true || tab.draftBody !== tab.savedBody)
  )
}

export class Tabs {
  tabs: NoteTab[] = []
  closedTabs: NoteTab[] = []
  recovery: NoteTab[] = []
  activeTabId: string | null = null

  constructor(public config: ManagerConfig) {}

  find(id: string) {
    return this.tabs.find(t => t.noteId === id)
  }

  open(note: OpenNote, now = Date.now()) {
    const id = note.noteId
    let tab = this.find(id)
    if (!tab) {
      tab = this.closedTabs.find(t => t.noteId === id) ?? {
        ...note,
        lastViewedAt: now,
        selection: null,
        draftBody: null
      }
      this.closedTabs = this.closedTabs.filter(t => t.noteId !== id)
      this.tabs.push(tab)
    }
    if (
      dirty(tab) &&
      (tab.unverified || tab.savedBody !== note.savedBody) &&
      tab.draftBody !== note.savedBody
    ) {
      this.protect(tab, true)
      tab.draftBody = null
      tab.selection = null
    }
    Object.assign(tab, note)
    delete tab.unverified
    if (tab.draftBody === note.savedBody) tab.draftBody = null
    if (tab.draftBody === null) {
      const recovered = this.recovery.findIndex(
        t =>
          !t.conflict &&
          !t.unverified &&
          t.noteId === id &&
          t.savedBody === note.savedBody
      )
      if (recovered >= 0) {
        const [draft] = this.recovery.splice(recovered, 1)
        tab.draftBody = draft.draftBody
        tab.selection = draft.selection
      }
    }
    if (this.activeTabId !== id) tab.lastViewedAt = now
    this.activeTabId = id
    this.trim()
    return tab
  }

  edit(id: string, body: string, selection: TabSelection | null) {
    const tab = this.find(id)
    if (!tab) return
    tab.draftBody = !tab.unverified && body === tab.savedBody ? null : body
    tab.selection = clampSelection(selection, body.length)
  }

  saved(id: string, body: string) {
    const tab = this.find(id) ?? this.closedTabs.find(t => t.noteId === id)
    if (tab) {
      tab.savedBody = body
      delete tab.unverified
      if (tab.draftBody === body) tab.draftBody = null
    }
    this.recovery = this.recovery.filter(
      t => t.noteId !== id || t.draftBody !== body
    )
  }

  relative(offset: number, from = this.activeTabId) {
    const i = this.tabs.findIndex(t => t.noteId === from)
    const n = this.tabs.length
    return i < 0 || n < 2
      ? null
      : this.tabs[(((i + offset) % n) + n) % n].noteId
  }

  close(id: string) {
    const index = this.tabs.findIndex(t => t.noteId === id)
    if (index < 0) return
    const [tab] = this.tabs.splice(index, 1)
    if (id === this.activeTabId) {
      this.activeTabId =
        (this.tabs[index] ?? this.tabs[index - 1])?.noteId ?? null
    }
    this.closedTabs.unshift(tab)
    this.trimHistory()
  }

  remove(id: string) {
    const index = this.tabs.findIndex(t => t.noteId === id)
    if (index >= 0) {
      this.protect(this.tabs[index])
      this.tabs.splice(index, 1)
      if (this.activeTabId === id)
        this.activeTabId =
          (this.tabs[index] ?? this.tabs[index - 1])?.noteId ?? null
    }
    const closed = this.closedTabs.find(t => t.noteId === id)
    if (closed) {
      this.protect(closed)
      this.closedTabs = this.closedTabs.filter(t => t !== closed)
    }
  }

  reopen(now = Date.now()) {
    const tab = this.closedTabs.shift()
    if (!tab) return
    tab.lastViewedAt = now
    this.tabs.push(tab)
    this.activeTabId = tab.noteId
    this.trim()
    return tab
  }

  configure(config: ManagerConfig) {
    this.config = config
    this.trim()
  }

  protect(tab: NoteTab, conflict = false) {
    if (!dirty(tab)) return
    const copy = this.recovery.find(
      t =>
        t.noteId === tab.noteId &&
        t.draftBody === tab.draftBody &&
        t.savedBody === tab.savedBody
    )
    if (copy) {
      if (conflict) copy.conflict = true
    } else
      this.recovery.unshift(conflict ? { ...tab, conflict: true } : { ...tab })
  }

  // Keep live order and undo history when reading the session races an edit.
  // An overflow draft is not an open tab. A conflicting copy is never replayed.
  merge(session: PersistedSession, changed: ReadonlySet<string>) {
    const { tabs, closedTabs, recovery, activeTabId } = this
    const live = [...tabs, ...closedTabs, ...recovery]
    const touched = new Set([...changed, ...live.map(t => t.noteId)])
    this.decode(session)
    for (const prior of [...this.tabs, ...this.closedTabs]) {
      if (!dirty(prior) || !touched.has(prior.noteId)) continue
      const current = live.find(t => t.noteId === prior.noteId)
      if (
        current &&
        !changed.has(prior.noteId) &&
        !prior.unverified &&
        !dirty(current) &&
        current.savedBody === prior.savedBody
      ) {
        current.draftBody = prior.draftBody
        current.selection = prior.selection
      } else if (
        prior.draftBody !== current?.draftBody &&
        prior.draftBody !== current?.savedBody
      )
        this.protect(prior, true)
    }
    this.tabs = this.tabs.filter(t => !touched.has(t.noteId)).concat(tabs)
    this.closedTabs = closedTabs.concat(
      this.closedTabs.filter(t => !touched.has(t.noteId))
    )
    for (const tab of recovery) this.protect(tab)
    this.activeTabId = activeTabId ?? this.tabs[0]?.noteId ?? null
    this.trim()
  }

  private trim() {
    const extra = this.tabs.length - this.config.maxTabs
    if (extra > 0) {
      const victims = this.tabs
        .filter(t => t.noteId !== this.activeTabId)
        .sort(
          (a, b) =>
            Number(dirty(a)) - Number(dirty(b)) ||
            a.lastViewedAt - b.lastViewedAt
        )
        .slice(0, extra)
      const removed = new Set(victims)
      this.tabs = this.tabs.filter(t => !removed.has(t))
      this.closedTabs = victims.reverse().concat(this.closedTabs)
    }
    this.trimHistory()
  }

  private trimHistory() {
    for (const tab of this.closedTabs.splice(this.config.maxClosedTabs))
      this.protect(tab)
  }

  restore(session: PersistedSession) {
    this.decode(session)
    this.trim()
  }

  private decode(session: PersistedSession) {
    const decode = (tab: PersistedTab): NoteTab => ({
      ...tab,
      savedBody: this.config.persistDirtyDrafts ? (tab.savedBody ?? '') : '',
      draftBody: this.config.persistDirtyDrafts ? (tab.draftBody ?? null) : null
    })
    this.tabs = session.tabs.map(decode)
    this.closedTabs = session.closedTabs.map(decode)
    this.recovery = (session.recovery ?? []).map(decode).filter(dirty)
    this.activeTabId =
      session.activeTabId && this.find(session.activeTabId)
        ? session.activeTabId
        : (this.tabs[0]?.noteId ?? null)
  }

  serialize(onOversize?: () => void): PersistedSession {
    const encode = ({
      draftBody,
      savedBody,
      unverified,
      ...metadata
    }: NoteTab): PersistedTab => {
      if (
        !this.config.persistDirtyDrafts ||
        draftBody === null ||
        (!unverified && draftBody === savedBody)
      )
        return metadata
      if (
        encoder.encode(draftBody).length > this.config.maxPersistedDraftBytes
      ) {
        onOversize?.()
        return metadata
      }
      return unverified
        ? { ...metadata, savedBody, draftBody, unverified }
        : { ...metadata, savedBody, draftBody }
    }
    const recovery = this.recovery
      .map(encode)
      .filter(t => t.draftBody !== undefined)
    return {
      version: 1,
      updatedAt: Date.now(),
      activeTabId: this.activeTabId,
      tabs: this.tabs.map(encode),
      closedTabs: this.closedTabs.map(encode),
      ...(recovery.length ? { recovery } : {})
    }
  }
}
