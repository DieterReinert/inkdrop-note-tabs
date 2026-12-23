import React, { useCallback, useLayoutEffect, useRef } from 'react'
import { dirty as isDirty } from '../tabs.js'
import type { NoteTab as NoteTabState } from '../types.js'

interface Props {
  tab: NoteTabState
  active: boolean
  onSelect(noteId: string): void
  onClose(noteId: string): void
}

export const NoteTab = function NoteTab({
  tab,
  active,
  onSelect,
  onClose
}: Props) {
  const title = tab.title.trim() || 'Untitled'
  const dirty = isDirty(tab)
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (active)
      ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, title])

  const handleSelect = useCallback(() => {
    onSelect(tab.noteId)
  }, [onSelect, tab.noteId])

  const handleClose = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.preventDefault()
      event.stopPropagation()
      onClose(tab.noteId)
    },
    [onClose, tab.noteId]
  )

  const handleMouseDown = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (event.button !== 1) return
      event.preventDefault()
      onClose(tab.noteId)
    },
    [onClose, tab.noteId]
  )

  return (
    <div
      ref={ref}
      className={`editor-header-note-tabs__tab ${
        active ? 'is-active' : ''
      } ${dirty ? 'is-dirty' : ''}`}
      onMouseDown={handleMouseDown}
    >
      <button
        type="button"
        role="tab"
        aria-selected={active}
        aria-description={dirty ? 'Unsaved changes' : undefined}
        tabIndex={active ? 0 : -1}
        className="editor-header-note-tabs__tab-button"
        onClick={handleSelect}
        title={title}
      >
        <span className="editor-header-note-tabs__tab-title">{title}</span>
        {dirty ? (
          <span
            className="editor-header-note-tabs__dirty-dot"
            aria-hidden="true"
          />
        ) : null}
      </button>

      <button
        type="button"
        className="editor-header-note-tabs__close-button"
        onClick={handleClose}
        title={`Close ${title}`}
        aria-label={`Close ${title}`}
      >
        ×
      </button>
    </div>
  )
}
