import React from 'react'
import { EditorHeaderNoteTabs } from './editor-header-note-tabs.js'

export function createNoteTabsEditorLayout(
  OriginalEditorLayout: React.ComponentType<any>
) {
  const NoteTabsEditorLayout = (props: any) => {
    return (
      <div className="note-tabs-editor-layout">
        <div className="note-tabs-editor-layout__tabs">
          <EditorHeaderNoteTabs />
        </div>

        <div className="note-tabs-editor-layout__body">
          <OriginalEditorLayout {...props} />
        </div>
      </div>
    )
  }

  return NoteTabsEditorLayout
}
