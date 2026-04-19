import type { EditorViewMode } from '@inkdropapp/types';
export interface TabSelection {
    anchor: number;
    head: number;
}
export interface NoteTab {
    noteId: string;
    title: string;
    bookId: string | null;
    viewMode: EditorViewMode;
    lastViewedAt: number;
    savedBody: string;
    draftBody: string | null;
    selection: TabSelection | null;
}
export interface PersistedTab {
    noteId: string;
    title: string;
    bookId: string | null;
    viewMode: EditorViewMode;
    lastViewedAt: number;
    selection: TabSelection | null;
    savedBody?: string;
    draftBody?: string;
}
export interface PersistedSession {
    version: 1;
    updatedAt: number;
    activeTabId: string | null;
    tabs: PersistedTab[];
    closedTabs: PersistedTab[];
}
export interface NoteTabsSnapshot {
    tabs: readonly NoteTab[];
    activeTabId: string | null;
    canReopenClosedTab: boolean;
    isRestoring: boolean;
}
