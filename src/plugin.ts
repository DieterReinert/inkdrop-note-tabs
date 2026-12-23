import type {
  Environment,
  IInkdropPlugin,
  ConfigSchema
} from '@inkdropapp/types'
import { COMMANDS } from './commands.js'
import type { NoteTabsCommands } from './commands.js'
import { createNoteTabsEditorLayout } from './components/note-tabs-editor-layout.js'
import { TabManager } from './tab-manager.js'
import type { Storage } from './session-store.js'

export class InkdropPlugin implements IInkdropPlugin {
  constructor(private storage: (env: Environment) => Storage) {}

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
  } satisfies Record<string, ConfigSchema>

  private manager: TabManager | null = null
  private closing?: Promise<void>

  activate(env: Environment) {
    if (this.manager) return
    try {
      const manager = new TabManager(env, this.storage(env))
      this.manager = manager
      manager.add(this.registerCommands(env))
      const install = (original: React.ComponentType) => {
        const wrapper = createNoteTabsEditorLayout(original, manager)
        manager.add({
          dispose() {
            wrapper.manager = null
            if (env.components.getComponentClass('EditorLayout') === wrapper) {
              env.components.registerClass(original, 'EditorLayout')
            }
            refresh(env)
          }
        })
        env.components.registerClass(wrapper, 'EditorLayout')
        refresh(env)
      }
      const layout = env.components.getComponentClass('EditorLayout')
      if (layout) install(layout)
      else {
        const waiting = env.components.onClassRegistered(
          'EditorLayout',
          original => {
            waiting.dispose()
            if (this.manager === manager) install(original)
          }
        )
        manager.add(waiting)
      }
      manager.activate()
    } catch {
      void this.deactivate()
      env.notifications.addError(
        'Note Tabs could not start. Reload the plugin to try again.'
      )
    }
  }

  private registerCommands(env: Environment) {
    return env.commands.add<NoteTabsCommands>(document.body, {
      [COMMANDS.activateTab]: {
        hiddenInCommandPalette: true,
        didDispatch: event => {
          const noteId = (event.detail as { noteId?: string } | undefined)
            ?.noteId
          if (!noteId) return
          this.manager?.activateTab(noteId)
        }
      },
      [COMMANDS.closeTab]: {
        hiddenInCommandPalette: true,
        didDispatch: event => {
          const noteId = (event.detail as { noteId?: string } | undefined)
            ?.noteId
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
  }

  deactivate() {
    const manager = this.manager
    this.manager = null
    if (manager) this.closing = manager.deactivate()
    return this.closing
  }
}

function refresh(env: Environment) {
  for (const name of ['main:full', 'main:slim', 'main:distraction-free']) {
    const layout = env.layouts.getLayout(name)
    if (layout?.includes('EditorLayout'))
      env.layouts.setLayout(name, [...layout])
  }
}
