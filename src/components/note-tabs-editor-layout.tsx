import React from 'react'
import { EditorHeaderNoteTabs } from './editor-header-note-tabs.js'
import type { TabManager } from '../tab-manager.js'

export function createNoteTabsEditorLayout(
  OriginalEditorLayout: React.ComponentType,
  manager: TabManager
) {
  const NoteTabsEditorLayout = (props: object) => {
    // Other plugins may still hold this component after deactivation.
    const active = NoteTabsEditorLayout.manager
    if (!active) return <OriginalEditorLayout {...props} />
    return (
      <div className="note-tabs-editor-layout">
        <div className="note-tabs-editor-layout__tabs">
          <EditorHeaderNoteTabs manager={active} />
        </div>

        <div className="note-tabs-editor-layout__body">
          <OriginalEditorLayout {...props} />
        </div>
      </div>
    )
  }
  NoteTabsEditorLayout.manager = manager as TabManager | null

  return NoteTabsEditorLayout
}
