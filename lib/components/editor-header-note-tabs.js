"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EditorHeaderNoteTabs = void 0;
const jsx_runtime_1 = require("react/jsx-runtime");
const react_1 = require("react");
const commands_js_1 = require("../commands.js");
const note_tab_js_1 = require("./note-tab.js");
const tab_manager_js_1 = require("../tab-manager.js");
const EMPTY_SNAPSHOT = {
    tabs: [],
    activeTabId: null,
    canReopenClosedTab: false,
    isRestoring: true
};
const EditorHeaderNoteTabs = () => {
    const snapshot = (0, react_1.useSyncExternalStore)(subscribe, getSnapshot, getSnapshot);
    const dispatch = inkdrop.commands.getDispatch(document.body);
    const handleSelect = (0, react_1.useCallback)((noteId) => {
        dispatch(commands_js_1.COMMANDS.activateTab, { noteId });
    }, [dispatch]);
    const handleClose = (0, react_1.useCallback)((noteId) => {
        dispatch(commands_js_1.COMMANDS.closeTab, { noteId });
    }, [dispatch]);
    const handleReopen = (0, react_1.useCallback)(() => {
        dispatch(commands_js_1.COMMANDS.reopenClosedTab);
    }, [dispatch]);
    if (!snapshot.tabs.length && !snapshot.canReopenClosedTab)
        return null;
    return ((0, jsx_runtime_1.jsxs)("div", { className: `editor-header-note-tabs ${snapshot.isRestoring ? 'is-restoring' : ''}`, children: [(0, jsx_runtime_1.jsx)("div", { className: "editor-header-note-tabs__list", role: "tablist", children: snapshot.tabs.map(tab => ((0, jsx_runtime_1.jsx)(note_tab_js_1.NoteTab, { tab: tab, active: tab.noteId === snapshot.activeTabId, onSelect: handleSelect, onClose: handleClose }, tab.noteId))) }), snapshot.canReopenClosedTab ? ((0, jsx_runtime_1.jsx)("button", { type: "button", className: "editor-header-note-tabs__reopen-button", onClick: handleReopen, title: "Reopen closed tab", "aria-label": "Reopen closed tab", children: "\u21BA" })) : null] }));
};
exports.EditorHeaderNoteTabs = EditorHeaderNoteTabs;
function subscribe(onStoreChange) {
    const manager = (0, tab_manager_js_1.getTabManager)();
    if (!manager)
        return () => { };
    return manager.subscribe(onStoreChange);
}
function getSnapshot() {
    const manager = (0, tab_manager_js_1.getTabManager)();
    if (!manager)
        return EMPTY_SNAPSHOT;
    return manager.getSnapshot();
}
