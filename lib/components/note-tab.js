"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.NoteTab = void 0;
const jsx_runtime_1 = require("react/jsx-runtime");
const react_1 = require("react");
const NoteTab = function NoteTab({ tab, active, onSelect, onClose }) {
    const title = tab.title.trim() || 'Untitled';
    const dirty = typeof tab.draftBody === 'string' && tab.draftBody !== tab.savedBody;
    const handleSelect = (0, react_1.useCallback)(() => {
        onSelect(tab.noteId);
    }, [onSelect, tab.noteId]);
    const handleClose = (0, react_1.useCallback)((event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose(tab.noteId);
    }, [onClose, tab.noteId]);
    const handleMouseDown = (0, react_1.useCallback)((event) => {
        if (event.button !== 1)
            return;
        event.preventDefault();
        onClose(tab.noteId);
    }, [onClose, tab.noteId]);
    return ((0, jsx_runtime_1.jsxs)("div", { className: `editor-header-note-tabs__tab ${active ? 'is-active' : ''} ${dirty ? 'is-dirty' : ''}`, onMouseDown: handleMouseDown, children: [(0, jsx_runtime_1.jsxs)("button", { type: "button", className: "editor-header-note-tabs__tab-button", onClick: handleSelect, title: title, children: [(0, jsx_runtime_1.jsx)("span", { className: "editor-header-note-tabs__tab-title", children: title }), dirty ? ((0, jsx_runtime_1.jsx)("span", { className: "editor-header-note-tabs__dirty-dot", "aria-hidden": "true" })) : null] }), (0, jsx_runtime_1.jsx)("button", { type: "button", className: "editor-header-note-tabs__close-button", onClick: handleClose, title: `Close ${title}`, "aria-label": `Close ${title}`, children: "\u00D7" })] }));
};
exports.NoteTab = NoteTab;
