"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SessionStore = void 0;
const promises_1 = require("node:fs/promises");
const node_path_1 = __importDefault(require("node:path"));
const SESSION_VERSION = 1;
const SESSION_FILE_NAME = 'session.json';
const SAVE_DELAY = 300;
class SessionStore {
    onError;
    filePath = node_path_1.default.join(inkdrop.userDataPath, 'plugins', 'note-tabs', SESSION_FILE_NAME);
    pendingSession = null;
    saveTimer = null;
    writeChain = Promise.resolve();
    lastSerialized = '';
    constructor(onError) {
        this.onError = onError;
    }
    async load() {
        try {
            const raw = await (0, promises_1.readFile)(this.filePath, 'utf8');
            this.lastSerialized = raw.trim();
            return normalizeSession(JSON.parse(raw));
        }
        catch (error) {
            if (isFileNotFoundError(error))
                return null;
            this.onError('Failed to restore note tabs session', error);
            return null;
        }
    }
    scheduleSave(session) {
        this.pendingSession = session;
        if (this.saveTimer) {
            clearTimeout(this.saveTimer);
        }
        this.saveTimer = setTimeout(() => {
            void this.flush();
        }, SAVE_DELAY);
    }
    async flush() {
        if (this.saveTimer) {
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
        }
        if (!this.pendingSession) {
            await this.writeChain;
            return;
        }
        const session = this.pendingSession;
        this.pendingSession = null;
        const serialized = JSON.stringify(session, null, 2);
        if (serialized === this.lastSerialized)
            return;
        this.writeChain = this.writeChain
            .then(async () => {
            await (0, promises_1.mkdir)(node_path_1.default.dirname(this.filePath), { recursive: true });
            await (0, promises_1.writeFile)(this.filePath, `${serialized}\n`, 'utf8');
            this.lastSerialized = serialized;
        })
            .catch(error => {
            this.onError('Failed to persist note tabs session', error);
        });
        await this.writeChain;
    }
    async dispose() {
        if (this.saveTimer) {
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
        }
        await this.flush();
    }
}
exports.SessionStore = SessionStore;
function normalizeSession(value) {
    if (!isObject(value))
        return null;
    if (value.version !== SESSION_VERSION)
        return null;
    const tabs = Array.isArray(value.tabs)
        ? value.tabs.map(normalizeTab).filter(isPersistedTab)
        : [];
    const closedTabs = Array.isArray(value.closedTabs)
        ? value.closedTabs.map(normalizeTab).filter(isPersistedTab)
        : [];
    return {
        version: SESSION_VERSION,
        updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : Date.now(),
        activeTabId: typeof value.activeTabId === 'string' ? value.activeTabId : null,
        tabs,
        closedTabs
    };
}
function normalizeTab(value) {
    if (!isObject(value))
        return null;
    if (typeof value.noteId !== 'string' || value.noteId.length === 0)
        return null;
    return {
        noteId: value.noteId,
        title: typeof value.title === 'string' ? value.title : 'Untitled',
        bookId: typeof value.bookId === 'string' ? value.bookId : null,
        viewMode: normalizeViewMode(value.viewMode),
        lastViewedAt: typeof value.lastViewedAt === 'number' ? value.lastViewedAt : Date.now(),
        selection: normalizeSelection(value.selection),
        savedBody: typeof value.savedBody === 'string' ? value.savedBody : undefined,
        draftBody: typeof value.draftBody === 'string' ? value.draftBody : undefined
    };
}
function isPersistedTab(value) {
    return value !== null;
}
function normalizeSelection(value) {
    if (!isObject(value))
        return null;
    if (typeof value.anchor !== 'number' || typeof value.head !== 'number') {
        return null;
    }
    return {
        anchor: value.anchor,
        head: value.head
    };
}
function normalizeViewMode(value) {
    switch (value) {
        case 'preview':
        case 'sideBySide':
        case 'edit':
            return value;
        default:
            return 'edit';
    }
}
function isObject(value) {
    return value instanceof Object;
}
function isFileNotFoundError(error) {
    return isObject(error) && error.code === 'ENOENT';
}
