export const COMMANDS = {
  activateTab: 'note-tabs:activate-tab',
  closeTab: 'note-tabs:close-tab',
  closeCurrentTab: 'note-tabs:close-current-tab',
  openNextTab: 'note-tabs:open-next-tab',
  openPrevTab: 'note-tabs:open-prev-tab',
  reopenClosedTab: 'note-tabs:reopen-closed-tab'
} as const

export type NoteTabsCommands = {
  'note-tabs:activate-tab': {
    noteId: string
  }
  'note-tabs:close-tab': {
    noteId: string
  }
  'note-tabs:close-current-tab': undefined
  'note-tabs:open-next-tab': undefined
  'note-tabs:open-prev-tab': undefined
  'note-tabs:reopen-closed-tab': undefined
}
