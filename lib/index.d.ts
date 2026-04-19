declare class InkdropPlugin {
    config: {
        maxTabs: {
            title: string;
            type: string;
            description: string;
            default: number;
            minimum: number;
        };
        maxClosedTabs: {
            title: string;
            type: string;
            description: string;
            default: number;
            minimum: number;
        };
        restorePreviousSession: {
            title: string;
            type: string;
            description: string;
            default: boolean;
        };
        persistDirtyDrafts: {
            title: string;
            type: string;
            description: string;
            default: boolean;
        };
        maxPersistedDraftBytes: {
            title: string;
            type: string;
            description: string;
            default: number;
            minimum: number;
        };
    };
    private manager;
    private commands;
    private originalEditorLayout;
    private noteTabsEditorLayout;
    private styleDisposable;
    activate(): void;
    deactivate(): void;
    private loadStyles;
}
declare const plugin: InkdropPlugin;
export default plugin;
