"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_fs_1 = require("node:fs");
const node_path_1 = __importDefault(require("node:path"));
const commands_js_1 = require("./commands.js");
const note_tabs_editor_layout_js_1 = require("./components/note-tabs-editor-layout.js");
const tab_manager_js_1 = require("./tab-manager.js");
class InkdropPlugin {
    config = {
        maxTabs: {
            title: 'Maximum tabs',
            type: 'integer',
            description: 'Keep at most this many note tabs in memory.',
            default: 12,
            minimum: 1
        },
        maxClosedTabs: {
            title: 'Closed tab history',
            type: 'integer',
            description: 'Remember this many recently closed tabs for reopening.',
            default: 10,
            minimum: 0
        },
        restorePreviousSession: {
            title: 'Restore previous session',
            type: 'boolean',
            description: 'Restore open note tabs when Inkdrop starts again.',
            default: true
        },
        persistDirtyDrafts: {
            title: 'Persist dirty drafts',
            type: 'boolean',
            description: 'Restore unsaved tab drafts after restarting Inkdrop.',
            default: true
        },
        maxPersistedDraftBytes: {
            title: 'Maximum persisted draft size',
            type: 'integer',
            description: 'Skip restoring oversized dirty drafts after restart.',
            default: 1048576,
            minimum: 1024
        }
    };
    manager = null;
    commands = null;
    originalEditorLayout = null;
    noteTabsEditorLayout = null;
    styleDisposable = null;
    activate() {
        this.manager = new tab_manager_js_1.TabManager();
        (0, tab_manager_js_1.setTabManager)(this.manager);
        this.loadStyles();
        this.originalEditorLayout =
            inkdrop.components.getComponentClass('EditorLayout') ?? null;
        if (this.originalEditorLayout) {
            this.noteTabsEditorLayout = (0, note_tabs_editor_layout_js_1.createNoteTabsEditorLayout)(this.originalEditorLayout);
            inkdrop.components.registerClass(this.noteTabsEditorLayout, 'EditorLayout');
        }
        this.commands = inkdrop.commands.add(document.body, {
            [commands_js_1.COMMANDS.activateTab]: {
                hiddenInCommandPalette: true,
                didDispatch: event => {
                    const noteId = event.detail?.noteId;
                    if (!noteId)
                        return;
                    this.manager?.activateTab(noteId);
                }
            },
            [commands_js_1.COMMANDS.closeTab]: {
                hiddenInCommandPalette: true,
                didDispatch: event => {
                    const noteId = event.detail?.noteId;
                    if (!noteId)
                        return;
                    this.manager?.closeTab(noteId);
                }
            },
            [commands_js_1.COMMANDS.closeCurrentTab]: {
                displayName: 'Note Tabs: Close Current Tab',
                description: 'Close the active note tab.',
                didDispatch: () => {
                    this.manager?.closeCurrentTab();
                }
            },
            [commands_js_1.COMMANDS.openNextTab]: {
                displayName: 'Note Tabs: Open Next Tab',
                description: 'Switch to the next open note tab.',
                didDispatch: () => {
                    this.manager?.openRelativeTab(1);
                }
            },
            [commands_js_1.COMMANDS.openPrevTab]: {
                displayName: 'Note Tabs: Open Previous Tab',
                description: 'Switch to the previous open note tab.',
                didDispatch: () => {
                    this.manager?.openRelativeTab(-1);
                }
            },
            [commands_js_1.COMMANDS.reopenClosedTab]: {
                displayName: 'Note Tabs: Reopen Closed Tab',
                description: 'Restore the most recently closed note tab.',
                didDispatch: () => {
                    this.manager?.reopenClosedTab();
                }
            }
        });
        this.manager.activate();
    }
    deactivate() {
        if (this.commands) {
            this.commands.dispose();
            this.commands = null;
        }
        if (this.styleDisposable) {
            this.styleDisposable.dispose();
            this.styleDisposable = null;
        }
        if (this.manager) {
            this.manager.deactivate();
            this.manager = null;
        }
        if (this.originalEditorLayout) {
            inkdrop.components.registerClass(this.originalEditorLayout, 'EditorLayout');
        }
        this.noteTabsEditorLayout = null;
        this.originalEditorLayout = null;
        (0, tab_manager_js_1.setTabManager)(null);
    }
    loadStyles() {
        const stylePath = node_path_1.default.resolve(__dirname, '..', 'styles', 'note-tabs.css');
        try {
            const source = (0, node_fs_1.readFileSync)(stylePath, 'utf8');
            this.styleDisposable = inkdrop.styles.addStyleSheet(source, {
                sourcePath: stylePath,
                priority: 5
            });
        }
        catch (error) {
            inkdrop.notifications.addError('Failed to load note-tabs styles', {
                detail: error instanceof Error ? error.message : String(error),
                dismissable: true
            });
        }
    }
}
const plugin = new InkdropPlugin();
exports.default = plugin;
