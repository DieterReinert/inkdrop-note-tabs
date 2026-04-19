"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createNoteTabsEditorLayout = createNoteTabsEditorLayout;
const jsx_runtime_1 = require("react/jsx-runtime");
const editor_header_note_tabs_js_1 = require("./editor-header-note-tabs.js");
function createNoteTabsEditorLayout(OriginalEditorLayout) {
    const NoteTabsEditorLayout = (props) => {
        return ((0, jsx_runtime_1.jsxs)("div", { className: "note-tabs-editor-layout", children: [(0, jsx_runtime_1.jsx)("div", { className: "note-tabs-editor-layout__tabs", children: (0, jsx_runtime_1.jsx)(editor_header_note_tabs_js_1.EditorHeaderNoteTabs, {}) }), (0, jsx_runtime_1.jsx)("div", { className: "note-tabs-editor-layout__body", children: (0, jsx_runtime_1.jsx)(OriginalEditorLayout, { ...props }) })] }));
    };
    return NoteTabsEditorLayout;
}
