import React, { useCallback, useSyncExternalStore } from 'react'
import { COMMANDS } from '../commands.js'
import type { NoteTabsCommands } from '../commands.js'
import { NoteTab } from './note-tab.js'
import { getTabManager } from '../tab-manager.js'
import type { NoteTabsSnapshot } from '../types.js'

const EMPTY_SNAPSHOT: NoteTabsSnapshot = {
  tabs: [],
  activeTabId: null,
  canReopenClosedTab: false,
  isRestoring: true
}

export const EditorHeaderNoteTabs = () => {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const dispatch = inkdrop.commands.getDispatch<NoteTabsCommands>(document.body)

  const handleSelect = useCallback((noteId: string) => {
    dispatch(COMMANDS.activateTab, { noteId })
  }, [dispatch])

  const handleClose = useCallback((noteId: string) => {
    dispatch(COMMANDS.closeTab, { noteId })
  }, [dispatch])

  const handleReopen = useCallback(() => {
    dispatch(COMMANDS.reopenClosedTab)
  }, [dispatch])

  if (!snapshot.tabs.length && !snapshot.canReopenClosedTab) return null

  return (
    <div
      className={`editor-header-note-tabs ${
        snapshot.isRestoring ? 'is-restoring' : ''
      }`}
    >
      <div className="editor-header-note-tabs__list" role="tablist">
        {snapshot.tabs.map(tab => (
          <NoteTab
            key={tab.noteId}
            tab={tab}
            active={tab.noteId === snapshot.activeTabId}
            onSelect={handleSelect}
            onClose={handleClose}
          />
        ))}
      </div>

      {snapshot.canReopenClosedTab ? (
        <button
          type="button"
          className="editor-header-note-tabs__reopen-button"
          onClick={handleReopen}
          title="Reopen closed tab"
          aria-label="Reopen closed tab"
        >
          ↺
        </button>
      ) : null}
    </div>
  )
}

function subscribe(onStoreChange: () => void) {
  const manager = getTabManager()
  if (!manager) return () => {}
  return manager.subscribe(onStoreChange)
}

function getSnapshot(): NoteTabsSnapshot {
  const manager = getTabManager()
  if (!manager) return EMPTY_SNAPSHOT
  return manager.getSnapshot()
}
