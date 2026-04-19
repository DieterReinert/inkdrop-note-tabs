import { readFileSync } from 'node:fs'
import path from 'node:path'
import { COMMANDS } from './commands.js'
import type { NoteTabsCommands } from './commands.js'
import { createNoteTabsEditorLayout } from './components/note-tabs-editor-layout.js'
import { TabManager, setTabManager } from './tab-manager.js'

class InkdropPlugin {
  config = {
    maxTabs: {
      title: 'Maximum tabs',
      type: 'integer',
      description: 'Keep at most this many note tabs in memory.',
      default: 12,
      minimum: 1
    },
    maxClosedTabs: {
      title: 'Closed tab history',
      type: 'integer',
      description: 'Remember this many recently closed tabs for reopening.',
      default: 10,
      minimum: 0
    },
    restorePreviousSession: {
      title: 'Restore previous session',
      type: 'boolean',
      description: 'Restore open note tabs when Inkdrop starts again.',
      default: true
    },
    persistDirtyDrafts: {
      title: 'Persist dirty drafts',
      type: 'boolean',
      description: 'Restore unsaved tab drafts after restarting Inkdrop.',
      default: true
    },
    maxPersistedDraftBytes: {
      title: 'Maximum persisted draft size',
      type: 'integer',
      description: 'Skip restoring oversized dirty drafts after restart.',
      default: 1048576,
      minimum: 1024
    }
  }

  private manager: TabManager | null = null
  private commands: { dispose(): void } | null = null
  private originalEditorLayout: React.ComponentType<any> | null = null
  private noteTabsEditorLayout: React.ComponentType<any> | null = null
  private styleDisposable: { dispose(): void } | null = null

  activate() {
    this.manager = new TabManager()
    setTabManager(this.manager)
    this.loadStyles()

    this.originalEditorLayout =
      inkdrop.components.getComponentClass('EditorLayout') ?? null
    if (this.originalEditorLayout) {
      this.noteTabsEditorLayout = createNoteTabsEditorLayout(
        this.originalEditorLayout
      )
      inkdrop.components.registerClass(this.noteTabsEditorLayout, 'EditorLayout')
    }

    this.commands = inkdrop.commands.add<NoteTabsCommands>(document.body, {
      [COMMANDS.activateTab]: {
        hiddenInCommandPalette: true,
        didDispatch: event => {
          const noteId = (event.detail as { noteId?: string } | undefined)?.noteId
          if (!noteId) return
          this.manager?.activateTab(noteId)
        }
      },
      [COMMANDS.closeTab]: {
        hiddenInCommandPalette: true,
        didDispatch: event => {
          const noteId = (event.detail as { noteId?: string } | undefined)?.noteId
          if (!noteId) return
          this.manager?.closeTab(noteId)
        }
      },
      [COMMANDS.closeCurrentTab]: {
        displayName: 'Note Tabs: Close Current Tab',
        description: 'Close the active note tab.',
        didDispatch: () => {
          this.manager?.closeCurrentTab()
        }
      },
      [COMMANDS.openNextTab]: {
        displayName: 'Note Tabs: Open Next Tab',
        description: 'Switch to the next open note tab.',
        didDispatch: () => {
          this.manager?.openRelativeTab(1)
        }
      },
      [COMMANDS.openPrevTab]: {
        displayName: 'Note Tabs: Open Previous Tab',
        description: 'Switch to the previous open note tab.',
        didDispatch: () => {
          this.manager?.openRelativeTab(-1)
        }
      },
      [COMMANDS.reopenClosedTab]: {
        displayName: 'Note Tabs: Reopen Closed Tab',
        description: 'Restore the most recently closed note tab.',
        didDispatch: () => {
          this.manager?.reopenClosedTab()
        }
      }
    })

    this.manager.activate()
  }

  deactivate() {
    if (this.commands) {
      this.commands.dispose()
      this.commands = null
    }

    if (this.styleDisposable) {
      this.styleDisposable.dispose()
      this.styleDisposable = null
    }

    if (this.manager) {
      this.manager.deactivate()
      this.manager = null
    }

    if (this.originalEditorLayout) {
      inkdrop.components.registerClass(this.originalEditorLayout, 'EditorLayout')
    }
    this.noteTabsEditorLayout = null
    this.originalEditorLayout = null

    setTabManager(null)
  }

  private loadStyles() {
    const stylePath = path.resolve(__dirname, '..', 'styles', 'note-tabs.css')

    try {
      const source = readFileSync(stylePath, 'utf8')
      this.styleDisposable = inkdrop.styles.addStyleSheet(source, {
        sourcePath: stylePath,
        priority: 5
      })
    } catch (error) {
      inkdrop.notifications.addError('Failed to load note-tabs styles', {
        detail: error instanceof Error ? error.message : String(error),
        dismissable: true
      })
    }
  }
}

const plugin = new InkdropPlugin()
export default plugin
