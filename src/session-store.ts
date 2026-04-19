import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { EditorViewMode } from '@inkdropapp/types'
import type { PersistedSession, PersistedTab, TabSelection } from './types.js'

const SESSION_VERSION = 1
const SESSION_FILE_NAME = 'session.json'
const SAVE_DELAY = 300

type ErrorReporter = (title: string, error: unknown) => void

export class SessionStore {
  private filePath = path.join(
    inkdrop.userDataPath,
    'plugins',
    'note-tabs',
    SESSION_FILE_NAME
  )

  private pendingSession: PersistedSession | null = null
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private writeChain: Promise<void> = Promise.resolve()
  private lastSerialized = ''

  constructor(private readonly onError: ErrorReporter) {}

  async load(): Promise<PersistedSession | null> {
    try {
      const raw = await readFile(this.filePath, 'utf8')
      this.lastSerialized = raw.trim()
      return normalizeSession(JSON.parse(raw))
    } catch (error) {
      if (isFileNotFoundError(error)) return null
      this.onError('Failed to restore note tabs session', error)
      return null
    }
  }

  scheduleSave(session: PersistedSession) {
    this.pendingSession = session
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
    }
    this.saveTimer = setTimeout(() => {
      void this.flush()
    }, SAVE_DELAY)
  }

  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }

    if (!this.pendingSession) {
      await this.writeChain
      return
    }
    const session = this.pendingSession
    this.pendingSession = null

    const serialized = JSON.stringify(session, null, 2)
    if (serialized === this.lastSerialized) return

    this.writeChain = this.writeChain
      .then(async () => {
        await mkdir(path.dirname(this.filePath), { recursive: true })
        await writeFile(this.filePath, `${serialized}\n`, 'utf8')
        this.lastSerialized = serialized
      })
      .catch(error => {
        this.onError('Failed to persist note tabs session', error)
      })

    await this.writeChain
  }

  async dispose(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    await this.flush()
  }
}

function normalizeSession(value: unknown): PersistedSession | null {
  if (!isObject(value)) return null
  if (value.version !== SESSION_VERSION) return null

  const tabs = Array.isArray(value.tabs)
    ? value.tabs.map(normalizeTab).filter(isPersistedTab)
    : []
  const closedTabs = Array.isArray(value.closedTabs)
    ? value.closedTabs.map(normalizeTab).filter(isPersistedTab)
    : []

  return {
    version: SESSION_VERSION,
    updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : Date.now(),
    activeTabId: typeof value.activeTabId === 'string' ? value.activeTabId : null,
    tabs,
    closedTabs
  }
}

function normalizeTab(value: unknown): PersistedTab | null {
  if (!isObject(value)) return null
  if (typeof value.noteId !== 'string' || value.noteId.length === 0) return null

  return {
    noteId: value.noteId,
    title: typeof value.title === 'string' ? value.title : 'Untitled',
    bookId: typeof value.bookId === 'string' ? value.bookId : null,
    viewMode: normalizeViewMode(value.viewMode),
    lastViewedAt:
      typeof value.lastViewedAt === 'number' ? value.lastViewedAt : Date.now(),
    selection: normalizeSelection(value.selection),
    savedBody: typeof value.savedBody === 'string' ? value.savedBody : undefined,
    draftBody: typeof value.draftBody === 'string' ? value.draftBody : undefined
  }
}

function isPersistedTab(value: PersistedTab | null): value is PersistedTab {
  return value !== null
}

function normalizeSelection(value: unknown): TabSelection | null {
  if (!isObject(value)) return null
  if (typeof value.anchor !== 'number' || typeof value.head !== 'number') {
    return null
  }

  return {
    anchor: value.anchor,
    head: value.head
  }
}

function normalizeViewMode(value: unknown): EditorViewMode {
  switch (value) {
    case 'preview':
    case 'sideBySide':
    case 'edit':
      return value
    default:
      return 'edit'
  }
}

function isObject(value: unknown): value is Record<string, any> {
  return value instanceof Object
}

function isFileNotFoundError(error: unknown): boolean {
  return isObject(error) && error.code === 'ENOENT'
}
