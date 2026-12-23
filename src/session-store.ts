import type { PersistedSession, PersistedTab } from './types.js'

export interface Storage {
  directory: string
  file: string
  fs: {
    readFile(file: string, encoding: 'utf8'): Promise<string>
    writeFile(file: string, data: string, encoding: 'utf8'): Promise<void>
    mkdir(dir: string, options: { recursive: true }): Promise<unknown>
    rename(from: string, to: string): Promise<void>
    rm(file: string): Promise<void>
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function timestamp(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

// Never silently filter a damaged entry: it might contain the only copy of a draft.
export function parseSession(raw: string): PersistedSession | null {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (!object(data) || data.version !== 1 || !Array.isArray(data.tabs))
    return null
  const seen = new Set<string>()
  function list(items: unknown, recovery = false) {
    if (!Array.isArray(items)) return null
    const result: PersistedTab[] = []
    for (const item of items) {
      if (!object(item)) return null
      const {
        noteId,
        title,
        bookId,
        viewMode,
        lastViewedAt,
        selection,
        savedBody,
        draftBody
      } = item
      if (
        typeof noteId !== 'string' ||
        !noteId.trim() ||
        (!recovery && seen.has(noteId))
      )
        return null
      seen.add(noteId)
      if (
        (savedBody !== undefined || draftBody !== undefined || recovery) &&
        (typeof savedBody !== 'string' || typeof draftBody !== 'string')
      )
        return null
      result.push({
        noteId,
        title: typeof title === 'string' ? title : 'Untitled',
        bookId: typeof bookId === 'string' ? bookId : null,
        viewMode:
          viewMode === 'preview' || viewMode === 'sideBySide'
            ? viewMode
            : 'edit',
        lastViewedAt: timestamp(lastViewedAt),
        selection:
          object(selection) &&
          typeof selection.anchor === 'number' &&
          typeof selection.head === 'number'
            ? {
                anchor: timestamp(selection.anchor),
                head: timestamp(selection.head)
              }
            : null,
        ...(recovery && item.conflict ? { conflict: true } : {}),
        ...(item.unverified && typeof draftBody === 'string'
          ? { unverified: true }
          : {}),
        ...(typeof draftBody === 'string' && typeof savedBody === 'string'
          ? { savedBody, draftBody }
          : {})
      })
    }
    return result
  }
  const tabs = list(data.tabs)
  const closedTabs = list(data.closedTabs === undefined ? [] : data.closedTabs)
  const recovery = list(data.recovery === undefined ? [] : data.recovery, true)
  if (!tabs || !closedTabs || !recovery) return null
  return {
    version: 1,
    updatedAt: timestamp(data.updatedAt),
    activeTabId: typeof data.activeTabId === 'string' ? data.activeTabId : null,
    tabs,
    closedTabs,
    ...(recovery.length ? { recovery } : {})
  }
}

// A new module instance can activate before an older instance finishes closing.
// Share just the completion fence, not the host environment or any note data.
const closing = Symbol.for('note-tabs.session.closing')
const scope = globalThis as typeof globalThis & { [closing]?: Promise<void> }

function content(session: PersistedSession) {
  return JSON.stringify({ ...session, updatedAt: 0 })
}

export class SessionStore {
  private writable = false
  private timer?: ReturnType<typeof setTimeout>
  private deadline?: ReturnType<typeof setTimeout>
  private pending?: () => PersistedSession
  private tail = Promise.resolve()
  private last = ''
  private revision = 0
  private recovered = false

  constructor(
    private io: Storage,
    private report: (reason: string) => void
  ) {}

  private async read(path: string) {
    try {
      return await this.io.fs.readFile(path, 'utf8')
    } catch (error) {
      if (object(error) && error.code === 'ENOENT') return null
      throw error
    }
  }

  async load() {
    this.writable = false
    this.cancel()
    await Promise.all([scope[closing], this.tail])
    this.last = ''
    const { file, fs } = this.io
    const tmp = file + '.tmp'
    const backup = file + '.recovery'
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw = await this.read(file)
        const current = raw === null ? null : parseSession(raw)
        if (raw !== null && !current) break
        const previous = await this.read(backup)
        const pending = (await this.read(tmp)) ?? previous
        const interrupted = pending === null ? null : parseSession(pending)
        if (previous !== null && (previous !== pending || !current)) break
        if (pending !== null && !interrupted) {
          this.report(
            'Incomplete Note Tabs write. Back up session.json.tmp and move it aside to resume persistence.'
          )
          return current
        }
        if (interrupted && !current) await fs.rename(tmp, file)
        const session = current ?? interrupted
        if (session) this.last = content(session)
        if (current && interrupted) {
          // Do not truncate the only copy of an interrupted draft on retry.
          if (previous === null) await fs.rename(tmp, backup)
          this.recovered = true
          const original = [
            ...current.tabs,
            ...current.closedTabs,
            ...(current.recovery ?? [])
          ]
          for (const tab of [
            ...interrupted.tabs,
            ...interrupted.closedTabs,
            ...(interrupted.recovery ?? [])
          ]) {
            if (
              tab.draftBody !== undefined &&
              !original.some(
                t => t.noteId === tab.noteId && t.draftBody === tab.draftBody
              )
            ) {
              ;(current.recovery ??= []).push({ ...tab, conflict: true })
            }
          }
          this.last = ''
          this.report(
            'Recovered an interrupted Note Tabs write. Check the recovery entries in session.json.'
          )
        }
        this.writable = true
        return session
      } catch {
        /* Retry a transient read once before failing closed. */
      }
    }
    this.report(
      'Note Tabs could not read this session. The original files are protected. Back them up and reload after repair.'
    )
    return null
  }

  scheduleSave(snapshot: () => PersistedSession) {
    if (!this.writable) return
    this.revision++
    this.pending = snapshot
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), 300)
    this.deadline ??= setTimeout(() => void this.flush(), 2000)
  }

  cancel() {
    this.revision++
    clearTimeout(this.timer)
    clearTimeout(this.deadline)
    this.timer = this.deadline = this.pending = undefined
  }

  flush() {
    const snapshot = this.pending
    this.cancel()
    if (!snapshot) return this.tail
    const revision = this.revision
    this.tail = this.tail
      .then(async () => {
        const session = snapshot()
        const next = content(session)
        if (next === this.last) return
        const { fs, directory, file } = this.io
        const tmp = file + '.tmp'
        const raw = JSON.stringify(session) + '\n'
        await fs.mkdir(directory, { recursive: true })
        await fs.writeFile(tmp, raw, 'utf8')
        if ((await fs.readFile(tmp, 'utf8')) !== raw)
          throw Error('Incomplete write')
        await fs.rename(tmp, file)
        if (this.recovered) {
          await fs.rm(file + '.recovery')
          this.recovered = false
        }
        this.last = next
      })
      .catch(() => {
        this.last = ''
        if (revision === this.revision) this.pending = snapshot
        this.report(
          'Note Tabs could not persist the session. Keep Inkdrop open and check disk space and file permissions.'
        )
      })
    return this.tail
  }

  dispose(ready: Promise<void>) {
    return (scope[closing] = Promise.all([scope[closing], ready]).then(() =>
      this.flush()
    ))
  }
}
