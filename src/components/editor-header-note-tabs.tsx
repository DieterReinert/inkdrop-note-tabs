import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { COMMANDS } from '../commands.js'
import { NoteTab } from './note-tab.js'
import type { TabManager } from '../tab-manager.js'

export const EditorHeaderNoteTabs = ({ manager }: { manager: TabManager }) => {
  const { subscribe, getSnapshot, dispatch } = manager
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  useEffect(() => {
    // A note switch between identical documents may not reset CodeMirror.
    queueMicrotask(() => manager.editorRendered(snapshot.activeTabId))
  }, [manager, snapshot.activeTabId])

  const handleSelect = useCallback(
    (noteId: string) => {
      dispatch(COMMANDS.activateTab, { noteId })
    },
    [dispatch]
  )

  const handleClose = useCallback(
    (noteId: string) => {
      dispatch(COMMANDS.closeTab, { noteId })
    },
    [dispatch]
  )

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
      <div
        className="editor-header-note-tabs__list"
        role="tablist"
        aria-label="Open notes"
        onKeyDown={event => {
          if (
            !(event.target instanceof HTMLElement) ||
            event.target.role !== 'tab'
          )
            return
          const tabs = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>('[role=tab]')
          )
          const i = tabs.indexOf(event.target)
          const target = {
            ArrowRight: i + 1,
            ArrowLeft: i - 1,
            Home: 0,
            End: tabs.length - 1
          }[event.key]
          if (target === undefined) return
          event.preventDefault()
          tabs[(target + tabs.length) % tabs.length].focus()
        }}
      >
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
