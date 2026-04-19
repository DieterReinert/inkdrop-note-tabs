import type { NoteTab as NoteTabState } from '../types.js';
interface Props {
    tab: NoteTabState;
    active: boolean;
    onSelect(noteId: string): void;
    onClose(noteId: string): void;
}
export declare const NoteTab: ({ tab, active, onSelect, onClose }: Props) => import("react/jsx-runtime").JSX.Element;
export {};
