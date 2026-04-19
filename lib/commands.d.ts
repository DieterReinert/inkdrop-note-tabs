export declare const COMMANDS: {
    readonly activateTab: "note-tabs:activate-tab";
    readonly closeTab: "note-tabs:close-tab";
    readonly closeCurrentTab: "note-tabs:close-current-tab";
    readonly openNextTab: "note-tabs:open-next-tab";
    readonly openPrevTab: "note-tabs:open-prev-tab";
    readonly reopenClosedTab: "note-tabs:reopen-closed-tab";
};
export type NoteTabsCommands = {
    'note-tabs:activate-tab': {
        noteId: string;
    };
    'note-tabs:close-tab': {
        noteId: string;
    };
    'note-tabs:close-current-tab': undefined;
    'note-tabs:open-next-tab': undefined;
    'note-tabs:open-prev-tab': undefined;
    'note-tabs:reopen-closed-tab': undefined;
};
