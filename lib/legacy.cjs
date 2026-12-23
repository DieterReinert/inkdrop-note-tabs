"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/legacy.ts
var legacy_exports = {};
__export(legacy_exports, {
  default: () => legacy_default
});
module.exports = __toCommonJS(legacy_exports);
var fs = __toESM(require("node:fs/promises"), 1);
var path = __toESM(require("node:path"), 1);

// src/commands.ts
var COMMANDS = {
  activateTab: "note-tabs:activate-tab",
  closeTab: "note-tabs:close-tab",
  closeCurrentTab: "note-tabs:close-current-tab",
  openNextTab: "note-tabs:open-next-tab",
  openPrevTab: "note-tabs:open-prev-tab",
  reopenClosedTab: "note-tabs:reopen-closed-tab"
};

// src/components/editor-header-note-tabs.tsx
var import_react2 = require("react");

// src/components/note-tab.tsx
var import_react = require("react");

// src/tabs.ts
var encoder = new TextEncoder();
function clampSelection(selection, length) {
  if (!selection) return null;
  const limit = (n) => Math.max(0, Math.min(length, Math.trunc(n) || 0));
  return { anchor: limit(selection.anchor), head: limit(selection.head) };
}
function dirty(tab) {
  return tab.draftBody !== null && (tab.unverified === true || tab.draftBody !== tab.savedBody);
}
var Tabs = class {
  constructor(config) {
    this.config = config;
  }
  config;
  tabs = [];
  closedTabs = [];
  recovery = [];
  activeTabId = null;
  find(id) {
    return this.tabs.find((t) => t.noteId === id);
  }
  open(note, now = Date.now()) {
    const id = note.noteId;
    let tab = this.find(id);
    if (!tab) {
      tab = this.closedTabs.find((t) => t.noteId === id) ?? {
        ...note,
        lastViewedAt: now,
        selection: null,
        draftBody: null
      };
      this.closedTabs = this.closedTabs.filter((t) => t.noteId !== id);
      this.tabs.push(tab);
    }
    if (dirty(tab) && (tab.unverified || tab.savedBody !== note.savedBody) && tab.draftBody !== note.savedBody) {
      this.protect(tab, true);
      tab.draftBody = null;
      tab.selection = null;
    }
    Object.assign(tab, note);
    delete tab.unverified;
    if (tab.draftBody === note.savedBody) tab.draftBody = null;
    if (tab.draftBody === null) {
      const recovered = this.recovery.findIndex(
        (t) => !t.conflict && !t.unverified && t.noteId === id && t.savedBody === note.savedBody
      );
      if (recovered >= 0) {
        const [draft] = this.recovery.splice(recovered, 1);
        tab.draftBody = draft.draftBody;
        tab.selection = draft.selection;
      }
    }
    if (this.activeTabId !== id) tab.lastViewedAt = now;
    this.activeTabId = id;
    this.trim();
    return tab;
  }
  edit(id, body, selection) {
    const tab = this.find(id);
    if (!tab) return;
    tab.draftBody = !tab.unverified && body === tab.savedBody ? null : body;
    tab.selection = clampSelection(selection, body.length);
  }
  saved(id, body) {
    const tab = this.find(id) ?? this.closedTabs.find((t) => t.noteId === id);
    if (tab) {
      tab.savedBody = body;
      delete tab.unverified;
      if (tab.draftBody === body) tab.draftBody = null;
    }
    this.recovery = this.recovery.filter(
      (t) => t.noteId !== id || t.draftBody !== body
    );
  }
  relative(offset, from = this.activeTabId) {
    const i = this.tabs.findIndex((t) => t.noteId === from);
    const n = this.tabs.length;
    return i < 0 || n < 2 ? null : this.tabs[((i + offset) % n + n) % n].noteId;
  }
  close(id) {
    const index = this.tabs.findIndex((t) => t.noteId === id);
    if (index < 0) return;
    const [tab] = this.tabs.splice(index, 1);
    if (id === this.activeTabId) {
      this.activeTabId = (this.tabs[index] ?? this.tabs[index - 1])?.noteId ?? null;
    }
    this.closedTabs.unshift(tab);
    this.trimHistory();
  }
  remove(id) {
    const index = this.tabs.findIndex((t) => t.noteId === id);
    if (index >= 0) {
      this.protect(this.tabs[index]);
      this.tabs.splice(index, 1);
      if (this.activeTabId === id)
        this.activeTabId = (this.tabs[index] ?? this.tabs[index - 1])?.noteId ?? null;
    }
    const closed = this.closedTabs.find((t) => t.noteId === id);
    if (closed) {
      this.protect(closed);
      this.closedTabs = this.closedTabs.filter((t) => t !== closed);
    }
  }
  reopen(now = Date.now()) {
    const tab = this.closedTabs.shift();
    if (!tab) return;
    tab.lastViewedAt = now;
    this.tabs.push(tab);
    this.activeTabId = tab.noteId;
    this.trim();
    return tab;
  }
  configure(config) {
    this.config = config;
    this.trim();
  }
  protect(tab, conflict = false) {
    if (!dirty(tab)) return;
    const copy = this.recovery.find(
      (t) => t.noteId === tab.noteId && t.draftBody === tab.draftBody && t.savedBody === tab.savedBody
    );
    if (copy) {
      if (conflict) copy.conflict = true;
    } else
      this.recovery.unshift(conflict ? { ...tab, conflict: true } : { ...tab });
  }
  // Keep live order and undo history when reading the session races an edit.
  // An overflow draft is not an open tab. A conflicting copy is never replayed.
  merge(session, changed) {
    const { tabs, closedTabs, recovery, activeTabId } = this;
    const live = [...tabs, ...closedTabs, ...recovery];
    const touched = /* @__PURE__ */ new Set([...changed, ...live.map((t) => t.noteId)]);
    this.decode(session);
    for (const prior of [...this.tabs, ...this.closedTabs]) {
      if (!dirty(prior) || !touched.has(prior.noteId)) continue;
      const current = live.find((t) => t.noteId === prior.noteId);
      if (current && !changed.has(prior.noteId) && !prior.unverified && !dirty(current) && current.savedBody === prior.savedBody) {
        current.draftBody = prior.draftBody;
        current.selection = prior.selection;
      } else if (prior.draftBody !== current?.draftBody && prior.draftBody !== current?.savedBody)
        this.protect(prior, true);
    }
    this.tabs = this.tabs.filter((t) => !touched.has(t.noteId)).concat(tabs);
    this.closedTabs = closedTabs.concat(
      this.closedTabs.filter((t) => !touched.has(t.noteId))
    );
    for (const tab of recovery) this.protect(tab);
    this.activeTabId = activeTabId ?? this.tabs[0]?.noteId ?? null;
    this.trim();
  }
  trim() {
    const extra = this.tabs.length - this.config.maxTabs;
    if (extra > 0) {
      const victims = this.tabs.filter((t) => t.noteId !== this.activeTabId).sort(
        (a, b) => Number(dirty(a)) - Number(dirty(b)) || a.lastViewedAt - b.lastViewedAt
      ).slice(0, extra);
      const removed = new Set(victims);
      this.tabs = this.tabs.filter((t) => !removed.has(t));
      this.closedTabs = victims.reverse().concat(this.closedTabs);
    }
    this.trimHistory();
  }
  trimHistory() {
    for (const tab of this.closedTabs.splice(this.config.maxClosedTabs))
      this.protect(tab);
  }
  restore(session) {
    this.decode(session);
    this.trim();
  }
  decode(session) {
    const decode = (tab) => ({
      ...tab,
      savedBody: this.config.persistDirtyDrafts ? tab.savedBody ?? "" : "",
      draftBody: this.config.persistDirtyDrafts ? tab.draftBody ?? null : null
    });
    this.tabs = session.tabs.map(decode);
    this.closedTabs = session.closedTabs.map(decode);
    this.recovery = (session.recovery ?? []).map(decode).filter(dirty);
    this.activeTabId = session.activeTabId && this.find(session.activeTabId) ? session.activeTabId : this.tabs[0]?.noteId ?? null;
  }
  serialize(onOversize) {
    const encode = ({
      draftBody,
      savedBody,
      unverified,
      ...metadata
    }) => {
      if (!this.config.persistDirtyDrafts || draftBody === null || !unverified && draftBody === savedBody)
        return metadata;
      if (encoder.encode(draftBody).length > this.config.maxPersistedDraftBytes) {
        onOversize?.();
        return metadata;
      }
      return unverified ? { ...metadata, savedBody, draftBody, unverified } : { ...metadata, savedBody, draftBody };
    };
    const recovery = this.recovery.map(encode).filter((t) => t.draftBody !== void 0);
    return {
      version: 1,
      updatedAt: Date.now(),
      activeTabId: this.activeTabId,
      tabs: this.tabs.map(encode),
      closedTabs: this.closedTabs.map(encode),
      ...recovery.length ? { recovery } : {}
    };
  }
};

// src/components/note-tab.tsx
var import_jsx_runtime = require("react/jsx-runtime");
var NoteTab = function NoteTab2({
  tab,
  active,
  onSelect,
  onClose
}) {
  const title = tab.title.trim() || "Untitled";
  const dirty2 = dirty(tab);
  const ref = (0, import_react.useRef)(null);
  (0, import_react.useLayoutEffect)(() => {
    if (active)
      ref.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, title]);
  const handleSelect = (0, import_react.useCallback)(() => {
    onSelect(tab.noteId);
  }, [onSelect, tab.noteId]);
  const handleClose = (0, import_react.useCallback)(
    (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClose(tab.noteId);
    },
    [onClose, tab.noteId]
  );
  const handleMouseDown = (0, import_react.useCallback)(
    (event) => {
      if (event.button !== 1) return;
      event.preventDefault();
      onClose(tab.noteId);
    },
    [onClose, tab.noteId]
  );
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
    "div",
    {
      ref,
      className: `editor-header-note-tabs__tab ${active ? "is-active" : ""} ${dirty2 ? "is-dirty" : ""}`,
      onMouseDown: handleMouseDown,
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": active,
            "aria-description": dirty2 ? "Unsaved changes" : void 0,
            tabIndex: active ? 0 : -1,
            className: "editor-header-note-tabs__tab-button",
            onClick: handleSelect,
            title,
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "editor-header-note-tabs__tab-title", children: title }),
              dirty2 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "span",
                {
                  className: "editor-header-note-tabs__dirty-dot",
                  "aria-hidden": "true"
                }
              ) : null
            ]
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          "button",
          {
            type: "button",
            className: "editor-header-note-tabs__close-button",
            onClick: handleClose,
            title: `Close ${title}`,
            "aria-label": `Close ${title}`,
            children: "\xD7"
          }
        )
      ]
    }
  );
};

// src/components/editor-header-note-tabs.tsx
var import_jsx_runtime2 = require("react/jsx-runtime");
var EditorHeaderNoteTabs = ({ manager }) => {
  const { subscribe, getSnapshot, dispatch } = manager;
  const snapshot = (0, import_react2.useSyncExternalStore)(subscribe, getSnapshot, getSnapshot);
  (0, import_react2.useEffect)(() => {
    queueMicrotask(() => manager.editorRendered(snapshot.activeTabId));
  }, [manager, snapshot.activeTabId]);
  const handleSelect = (0, import_react2.useCallback)(
    (noteId) => {
      dispatch(COMMANDS.activateTab, { noteId });
    },
    [dispatch]
  );
  const handleClose = (0, import_react2.useCallback)(
    (noteId) => {
      dispatch(COMMANDS.closeTab, { noteId });
    },
    [dispatch]
  );
  const handleReopen = (0, import_react2.useCallback)(() => {
    dispatch(COMMANDS.reopenClosedTab);
  }, [dispatch]);
  if (!snapshot.tabs.length && !snapshot.canReopenClosedTab) return null;
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
    "div",
    {
      className: `editor-header-note-tabs ${snapshot.isRestoring ? "is-restoring" : ""}`,
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          "div",
          {
            className: "editor-header-note-tabs__list",
            role: "tablist",
            "aria-label": "Open notes",
            onKeyDown: (event) => {
              if (!(event.target instanceof HTMLElement) || event.target.role !== "tab")
                return;
              const tabs = Array.from(
                event.currentTarget.querySelectorAll("[role=tab]")
              );
              const i = tabs.indexOf(event.target);
              const target = {
                ArrowRight: i + 1,
                ArrowLeft: i - 1,
                Home: 0,
                End: tabs.length - 1
              }[event.key];
              if (target === void 0) return;
              event.preventDefault();
              tabs[(target + tabs.length) % tabs.length].focus();
            },
            children: snapshot.tabs.map((tab) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
              NoteTab,
              {
                tab,
                active: tab.noteId === snapshot.activeTabId,
                onSelect: handleSelect,
                onClose: handleClose
              },
              tab.noteId
            ))
          }
        ),
        snapshot.canReopenClosedTab ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          "button",
          {
            type: "button",
            className: "editor-header-note-tabs__reopen-button",
            onClick: handleReopen,
            title: "Reopen closed tab",
            "aria-label": "Reopen closed tab",
            children: "\u21BA"
          }
        ) : null
      ]
    }
  );
};

// src/components/note-tabs-editor-layout.tsx
var import_jsx_runtime3 = require("react/jsx-runtime");
function createNoteTabsEditorLayout(OriginalEditorLayout, manager) {
  const NoteTabsEditorLayout = (props) => {
    const active = NoteTabsEditorLayout.manager;
    if (!active) return /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(OriginalEditorLayout, { ...props });
    return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "note-tabs-editor-layout", children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "note-tabs-editor-layout__tabs", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(EditorHeaderNoteTabs, { manager: active }) }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "note-tabs-editor-layout__body", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(OriginalEditorLayout, { ...props }) })
    ] });
  };
  NoteTabsEditorLayout.manager = manager;
  return NoteTabsEditorLayout;
}

// src/tab-manager.ts
var import_state = require("@codemirror/state");
var import_view = require("@codemirror/view");

// src/session-store.ts
function object(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function timestamp(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
function parseSession(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!object(data) || data.version !== 1 || !Array.isArray(data.tabs))
    return null;
  const seen = /* @__PURE__ */ new Set();
  function list(items, recovery2 = false) {
    if (!Array.isArray(items)) return null;
    const result = [];
    for (const item of items) {
      if (!object(item)) return null;
      const {
        noteId,
        title,
        bookId,
        viewMode,
        lastViewedAt,
        selection,
        savedBody,
        draftBody
      } = item;
      if (typeof noteId !== "string" || !noteId.trim() || !recovery2 && seen.has(noteId))
        return null;
      seen.add(noteId);
      if ((savedBody !== void 0 || draftBody !== void 0 || recovery2) && (typeof savedBody !== "string" || typeof draftBody !== "string"))
        return null;
      result.push({
        noteId,
        title: typeof title === "string" ? title : "Untitled",
        bookId: typeof bookId === "string" ? bookId : null,
        viewMode: viewMode === "preview" || viewMode === "sideBySide" ? viewMode : "edit",
        lastViewedAt: timestamp(lastViewedAt),
        selection: object(selection) && typeof selection.anchor === "number" && typeof selection.head === "number" ? {
          anchor: timestamp(selection.anchor),
          head: timestamp(selection.head)
        } : null,
        ...recovery2 && item.conflict ? { conflict: true } : {},
        ...item.unverified && typeof draftBody === "string" ? { unverified: true } : {},
        ...typeof draftBody === "string" && typeof savedBody === "string" ? { savedBody, draftBody } : {}
      });
    }
    return result;
  }
  const tabs = list(data.tabs);
  const closedTabs = list(data.closedTabs === void 0 ? [] : data.closedTabs);
  const recovery = list(data.recovery === void 0 ? [] : data.recovery, true);
  if (!tabs || !closedTabs || !recovery) return null;
  return {
    version: 1,
    updatedAt: timestamp(data.updatedAt),
    activeTabId: typeof data.activeTabId === "string" ? data.activeTabId : null,
    tabs,
    closedTabs,
    ...recovery.length ? { recovery } : {}
  };
}
var closing = /* @__PURE__ */ Symbol.for("note-tabs.session.closing");
var scope = globalThis;
function content(session) {
  return JSON.stringify({ ...session, updatedAt: 0 });
}
var SessionStore = class {
  constructor(io, report) {
    this.io = io;
    this.report = report;
  }
  io;
  report;
  writable = false;
  timer;
  deadline;
  pending;
  tail = Promise.resolve();
  last = "";
  revision = 0;
  recovered = false;
  async read(path2) {
    try {
      return await this.io.fs.readFile(path2, "utf8");
    } catch (error) {
      if (object(error) && error.code === "ENOENT") return null;
      throw error;
    }
  }
  async load() {
    this.writable = false;
    this.cancel();
    await Promise.all([scope[closing], this.tail]);
    this.last = "";
    const { file, fs: fs2 } = this.io;
    const tmp = file + ".tmp";
    const backup = file + ".recovery";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw = await this.read(file);
        const current = raw === null ? null : parseSession(raw);
        if (raw !== null && !current) break;
        const previous = await this.read(backup);
        const pending = await this.read(tmp) ?? previous;
        const interrupted = pending === null ? null : parseSession(pending);
        if (previous !== null && (previous !== pending || !current)) break;
        if (pending !== null && !interrupted) {
          this.report(
            "Incomplete Note Tabs write. Back up session.json.tmp and move it aside to resume persistence."
          );
          return current;
        }
        if (interrupted && !current) await fs2.rename(tmp, file);
        const session = current ?? interrupted;
        if (session) this.last = content(session);
        if (current && interrupted) {
          if (previous === null) await fs2.rename(tmp, backup);
          this.recovered = true;
          const original = [
            ...current.tabs,
            ...current.closedTabs,
            ...current.recovery ?? []
          ];
          for (const tab of [
            ...interrupted.tabs,
            ...interrupted.closedTabs,
            ...interrupted.recovery ?? []
          ]) {
            if (tab.draftBody !== void 0 && !original.some(
              (t) => t.noteId === tab.noteId && t.draftBody === tab.draftBody
            )) {
              ;
              (current.recovery ??= []).push({ ...tab, conflict: true });
            }
          }
          this.last = "";
          this.report(
            "Recovered an interrupted Note Tabs write. Check the recovery entries in session.json."
          );
        }
        this.writable = true;
        return session;
      } catch {
      }
    }
    this.report(
      "Note Tabs could not read this session. The original files are protected. Back them up and reload after repair."
    );
    return null;
  }
  scheduleSave(snapshot) {
    if (!this.writable) return;
    this.revision++;
    this.pending = snapshot;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 300);
    this.deadline ??= setTimeout(() => void this.flush(), 2e3);
  }
  cancel() {
    this.revision++;
    clearTimeout(this.timer);
    clearTimeout(this.deadline);
    this.timer = this.deadline = this.pending = void 0;
  }
  flush() {
    const snapshot = this.pending;
    this.cancel();
    if (!snapshot) return this.tail;
    const revision = this.revision;
    this.tail = this.tail.then(async () => {
      const session = snapshot();
      const next = content(session);
      if (next === this.last) return;
      const { fs: fs2, directory, file } = this.io;
      const tmp = file + ".tmp";
      const raw = JSON.stringify(session) + "\n";
      await fs2.mkdir(directory, { recursive: true });
      await fs2.writeFile(tmp, raw, "utf8");
      if (await fs2.readFile(tmp, "utf8") !== raw)
        throw Error("Incomplete write");
      await fs2.rename(tmp, file);
      if (this.recovered) {
        await fs2.rm(file + ".recovery");
        this.recovered = false;
      }
      this.last = next;
    }).catch(() => {
      this.last = "";
      if (revision === this.revision) this.pending = snapshot;
      this.report(
        "Note Tabs could not persist the session. Keep Inkdrop open and check disk space and file permissions."
      );
    });
    return this.tail;
  }
  dispose(ready) {
    return scope[closing] = Promise.all([scope[closing], ready]).then(
      () => this.flush()
    );
  }
};

// src/tab-manager.ts
function readConfig(env) {
  const get = (key) => env.config.get(`note-tabs.${key}`);
  function integer(key, minimum, fallback) {
    const n = get(key);
    return typeof n === "number" && Number.isSafeInteger(n) ? Math.max(minimum, n) : fallback;
  }
  return {
    maxTabs: integer("maxTabs", 1, 12),
    maxClosedTabs: integer("maxClosedTabs", 0, 10),
    maxPersistedDraftBytes: integer("maxPersistedDraftBytes", 1024, 1048576),
    persistDirtyDrafts: get("persistDirtyDrafts") !== false,
    restorePreviousSession: get("restorePreviousSession") !== false
  };
}
function readStore(env) {
  const { editingNote: note, editor = {} } = env.store.getState();
  const id = typeof note?._id === "string" && note._id && typeof note.body === "string" ? note._id : null;
  return {
    id,
    title: typeof note?.title === "string" ? note.title : "Untitled",
    body: String(note?.body ?? ""),
    revision: typeof note?._rev === "string" ? note._rev : null,
    bookId: typeof note?.bookId === "string" ? note.bookId : null,
    viewMode: editor.viewMode ?? "edit",
    saving: editor.savingNoteId,
    opening: editor.openingNoteId,
    changed: !!editor.changed,
    error: editor.lastError,
    readOnly: !!(editor.readOnly || editor.revisionLocked)
  };
}
var TabManager = class {
  constructor(env, storage) {
    this.env = env;
    this.state = new Tabs(readConfig(env));
    this.current = readStore(env);
    this.dispatch = env.commands.getDispatch(document.body);
    this.session = new SessionStore(storage, (reason) => this.warn(reason));
  }
  env;
  listeners = /* @__PURE__ */ new Set();
  subscriptions = [];
  warnings = /* @__PURE__ */ new Set();
  changedDuringLoad = /* @__PURE__ */ new Set();
  state;
  session;
  current;
  snapshot = {
    tabs: [],
    activeTabId: null,
    canReopenClosedTab: false,
    isRestoring: true
  };
  owner;
  outgoing;
  saving;
  requested;
  closingNote = false;
  focus;
  applying = false;
  interacted = false;
  stopped = false;
  restoring = true;
  quitting = false;
  installed = false;
  extension = [
    import_view.EditorView.updateListener.of((update) => this.onUpdate(update)),
    // Inkdrop reuses the EditorView. setState rebuilds view plugins without
    // an update transaction or another onEditorLoad event.
    import_view.ViewPlugin.define((view) => {
      this.deferBind(view);
      return {};
    })
  ];
  dispatch;
  ready = Promise.resolve();
  add(subscription) {
    this.subscriptions.push(subscription);
  }
  activate() {
    const env = this.env;
    if (this.current.id) this.open(this.current);
    this.add(env.onEditorLoad(this.onLoad));
    this.add(
      env.onEditorUnload(() => {
        this.owner = this.outgoing = void 0;
      })
    );
    this.add(
      env.onAppQuit(() => {
        this.quitting = true;
        return this.restoring ? this.ready.then(() => this.session.flush()) : this.session.flush();
      })
    );
    this.add({ dispose: env.store.subscribe(this.onStore) });
    this.add(env.localDB.onNoteChange(this.onNoteChange));
    for (const key of Object.keys(this.state.config)) {
      this.add(env.config.onDidChange(`note-tabs.${key}`, this.configure));
    }
    const view = env.getActiveEditor();
    if (view) this.onLoad(view);
    this.loadSession();
  }
  loadSession() {
    this.restoring = true;
    this.ready = this.restore().catch(() => {
      this.session.cancel();
      this.restoring = false;
      this.warn(
        "Note Tabs could not finish restoring. Reload the plugin before continuing."
      );
    });
  }
  deactivate() {
    this.stopped = true;
    this.owner = this.outgoing = void 0;
    this.listeners.clear();
    const closing2 = this.session.dispose(this.ready);
    for (const sub of this.subscriptions.reverse()) {
      try {
        sub.dispose();
      } catch {
        this.warn("Note Tabs could not finish cleanup. Reload Inkdrop.");
      }
    }
    this.subscriptions.length = 0;
    return closing2;
  }
  subscribe = (listener) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;
  warn(reason) {
    if (this.warnings.has(reason)) return;
    this.warnings.add(reason);
    this.env.notifications.addError(reason, { dismissable: true });
  }
  configure = () => {
    if (this.stopped) return;
    const wasEnabled = this.state.config.restorePreviousSession;
    this.state.configure(readConfig(this.env));
    if (!this.state.config.restorePreviousSession) this.session.cancel();
    else if (!wasEnabled && !this.restoring) this.loadSession();
    this.changed();
  };
  changed() {
    const { tabs, closedTabs, activeTabId } = this.state;
    this.snapshot = {
      tabs: tabs.map((t) => ({ ...t })),
      activeTabId,
      canReopenClosedTab: closedTabs.length > 0,
      isRestoring: this.restoring
    };
    for (const listener of this.listeners) listener();
    this.persist();
  }
  persist() {
    if (this.restoring || !this.state.config.restorePreviousSession || this.env.isMainWindow === false)
      return;
    this.session.scheduleSave(
      () => this.state.serialize(
        () => this.warn(
          "A draft exceeds the Note Tabs size limit. Save it before reloading or quitting."
        )
      )
    );
  }
  async restore() {
    const state = this.state;
    const session = this.env.isMainWindow === false || !state.config.restorePreviousSession ? null : await this.session.load();
    const resume = state.config.restorePreviousSession && session;
    if (this.stopped && !this.interacted) return;
    if (resume) {
      this.owner = void 0;
      if (this.interacted) {
        state.merge(resume, this.changedDuringLoad);
      } else {
        state.restore(resume);
        if (!state.activeTabId) this.open(this.current);
        else if (state.activeTabId === this.current.id) {
          const viewMode = state.find(state.activeTabId).viewMode;
          this.open({ ...this.current, viewMode });
          if (!this.quitting && viewMode !== this.current.viewMode) {
            const commands = {
              edit: "view:show-editor",
              preview: "view:show-preview",
              sideBySide: "view:show-side-by-side"
            };
            this.dispatch(commands[viewMode]);
          }
        }
      }
    }
    this.changedDuringLoad.clear();
    this.restoring = false;
    this.changed();
    if (this.stopped || this.quitting) return;
    if (!this.interacted && state.activeTabId && state.activeTabId !== this.current.id) {
      this.activateTab(state.activeTabId, false);
    } else this.bindEditor();
  }
  activateTab(id, focus = true) {
    const tab = this.state.find(id);
    if (!tab || this.stopped) return;
    this.interacted = true;
    this.focus = focus ? id : void 0;
    if (id === this.current.id && !this.requested && !this.current.opening && !this.closingNote) {
      this.bindEditor();
      return;
    }
    this.closingNote = false;
    this.requested = id;
    this.dispatch("core:open-note", {
      noteId: id,
      selectInNoteListBar: true,
      pushState: false,
      viewMode: tab.viewMode
    });
  }
  openRelativeTab(offset) {
    const id = this.state.relative(
      offset,
      this.requested ?? this.state.activeTabId
    );
    if (id) this.activateTab(id, false);
  }
  closeCurrentTab() {
    const id = this.state.activeTabId;
    if (id) this.closeTab(id);
  }
  closeTab(id) {
    if (!this.state.find(id) || this.stopped) return;
    const navigate = this.state.activeTabId === id || this.requested === id;
    this.interacted = true;
    if (this.restoring) this.changedDuringLoad.add(id);
    this.state.close(id);
    this.changed();
    if (!navigate) return;
    if (this.state.activeTabId) this.activateTab(this.state.activeTabId, false);
    else {
      this.requested = void 0;
      this.closingNote = true;
      this.dispatch("core:close-note");
    }
  }
  reopenClosedTab() {
    const tab = this.state.reopen();
    if (!tab) return;
    this.changed();
    this.activateTab(tab.noteId, false);
  }
  open(current) {
    const { id, title, bookId, viewMode, body } = current;
    if (!id) return;
    const previous = this.state.find(id) ?? this.state.closedTabs.find((t) => t.noteId === id);
    if (previous && dirty(previous) && (previous.unverified || previous.savedBody !== body) && previous.draftBody !== body)
      this.conflict();
    const tab = this.state.open({
      noteId: id,
      title,
      bookId,
      viewMode,
      savedBody: body
    });
    if (current.changed && !current.opening && !previous) {
      this.interacted = true;
      this.captureExisting(tab, current);
    }
  }
  captureExisting(tab, { body, revision }) {
    const id = tab.noteId;
    tab.unverified = true;
    tab.draftBody = body;
    const db = this.env.localDB.notes;
    if (!db) return;
    void db.get(id).then((saved) => {
      if (this.stopped || !tab.unverified || saved?._id !== id || typeof saved.body !== "string")
        return;
      if (this.state.find(id) !== tab && !this.state.closedTabs.includes(tab))
        return;
      if (revision && revision !== saved._rev) {
        this.state.protect(tab, true);
        this.conflict();
        this.changed();
        return;
      }
      delete tab.unverified;
      tab.savedBody = saved.body;
      const latest = tab.draftBody ?? body;
      tab.draftBody = latest === saved.body ? null : latest;
      this.changed();
    }).catch(() => {
      if (!this.stopped)
        this.warn(
          "Save the current note before reloading. Note Tabs could not verify its saved version."
        );
    });
  }
  conflict() {
    this.warn(
      "The saved note changed. Note Tabs kept your earlier draft separately. Check session.json recovery before reloading."
    );
  }
  onNoteChange = ({ id, doc, deleted }) => {
    if (this.stopped || typeof id !== "string") return;
    if (deleted && this.restoring) {
      this.interacted = true;
      this.changedDuringLoad.add(id);
    }
    const tab = this.state.find(id) ?? this.state.closedTabs.find((t) => t.noteId === id);
    if (!tab) return;
    if (deleted) {
      const active = this.state.activeTabId === id;
      if (dirty(tab)) this.conflict();
      this.state.remove(id);
      this.changed();
      if (active && this.state.activeTabId)
        this.activateTab(this.state.activeTabId, false);
    } else if (doc && typeof doc === "object" && "_id" in doc && doc._id === id && "body" in doc && typeof doc.body === "string") {
      if (this.saving?.id === id && this.saving.body === doc.body)
        this.completeSave();
      else if (tab.draftBody === doc.body) this.state.saved(id, doc.body);
      else if (dirty(tab) && tab.savedBody !== doc.body) {
        this.state.protect(tab, true);
        this.conflict();
      } else if (!dirty(tab)) tab.savedBody = doc.body;
      if ("title" in doc && typeof doc.title === "string") tab.title = doc.title;
      if ("bookId" in doc && typeof doc.bookId === "string")
        tab.bookId = doc.bookId;
      this.changed();
    }
  };
  completeSave() {
    if (!this.saving) return;
    const { id, body, edited } = this.saving;
    this.saving = void 0;
    this.state.saved(id, body);
    const archived = this.state.recovery.find(
      (t) => t.noteId === id && t.draftBody === edited && !t.conflict
    );
    if (archived) {
      archived.savedBody = body;
      delete archived.unverified;
    }
  }
  onStore = () => {
    if (this.stopped || this.quitting) return;
    const prev = this.current, next = readStore(this.env);
    this.current = next;
    if (prev.saving !== next.saving) {
      if (this.saving && !next.error) {
        this.completeSave();
        this.changed();
      }
      this.saving = void 0;
      if (next.saving && next.id === next.saving) {
        this.saving = { id: next.id, body: next.body };
      }
    }
    if (next.error && !next.opening && prev.opening === this.requested) {
      const id = this.requested;
      this.requested = void 0;
      if (id && next.error.cause?.status === 404 && next.error.debugInfo?.noteId === id && !next.error.debugInfo.revision) {
        this.onNoteChange({ id, deleted: true });
        return;
      }
    }
    if (prev.id !== next.id) {
      this.interacted = true;
      this.closingNote = false;
      const view = this.env.getActiveEditor();
      this.outgoing = view && prev.id ? { view, doc: view.state.doc } : void 0;
      this.owner = void 0;
      this.requested = void 0;
      if (next.id) this.open(next);
      else if (prev.id && this.state.find(prev.id)) {
        if (this.restoring) this.changedDuringLoad.add(prev.id);
        this.state.close(prev.id);
        if (this.state.activeTabId)
          this.activateTab(this.state.activeTabId, false);
      }
      this.changed();
    } else if (next.id) {
      const tab = this.state.find(next.id);
      if (!tab) return;
      if (prev.title !== next.title || prev.bookId !== next.bookId || prev.viewMode !== next.viewMode) {
        Object.assign(tab, {
          title: next.title,
          bookId: next.bookId,
          viewMode: next.viewMode
        });
        this.changed();
      }
      if (prev.body !== next.body && !next.changed && (!dirty(tab) || prev.revision !== next.revision) && next.body !== tab.draftBody && next.body !== tab.savedBody) {
        this.open(next);
        this.changed();
      }
    }
    if (prev.opening && !next.opening)
      this.deferBind(this.env.getActiveEditor());
  };
  onLoad = (view) => {
    if (this.stopped || !view?.state?.doc || view !== this.env.getActiveEditor())
      return;
    if (!this.installed) {
      try {
        this.dispatch("editor:add-extension", { extension: this.extension });
        this.installed = true;
        this.add({
          dispose: () => this.dispatch("editor:remove-extension", {
            extension: this.extension
          })
        });
      } catch {
        this.warn(
          "Note Tabs could not monitor this editor. Save the note before switching."
        );
        return;
      }
    }
    this.deferBind(view);
  };
  deferBind(view) {
    if (view)
      queueMicrotask(() => {
        if (!this.stopped && view === this.env.getActiveEditor())
          this.bindEditor();
      });
  }
  editorRendered(id) {
    if (this.stopped || id !== this.current.id) return;
    this.outgoing = void 0;
    this.bindEditor();
  }
  bindEditor() {
    if (this.stopped || this.quitting || this.restoring || this.applying) return;
    const { id, opening, readOnly, body } = this.current;
    if (!id || opening || readOnly || this.state.activeTabId !== id) return;
    const tab = this.state.find(id), view = this.env.getActiveEditor();
    if (!tab || !view?.state?.doc || view.dom?.isConnected === false || view.state.readOnly)
      return;
    const doc = view.state.doc;
    if (this.outgoing?.view === view && this.outgoing.doc === doc) return;
    if (this.owner?.view !== view || this.owner.id !== id || this.owner.doc !== doc) {
      const text = doc.toString();
      if (text !== body && text !== tab.draftBody) return;
      const target = tab.draftBody ?? text;
      const selection = clampSelection(tab.selection, target.length);
      this.applying = true;
      try {
        if (target !== text || selection)
          view.dispatch({
            changes: target !== text ? { from: 0, to: doc.length, insert: target } : void 0,
            selection: selection ?? void 0,
            scrollIntoView: !!selection
          });
        const { anchor, head } = view.state.selection.main;
        tab.selection = { anchor, head };
        this.owner = { view, id, doc: view.state.doc };
      } catch {
        this.warn(
          "Note Tabs could not restore the draft. Reopen the note to try again."
        );
      } finally {
        this.applying = false;
      }
    }
    if (this.focus === id) {
      this.focus = void 0;
      this.dispatch("editor:focus");
    }
  }
  onUpdate(update) {
    if (this.stopped || this.applying || !update.docChanged && !update.selectionSet)
      return;
    const { id, body, readOnly } = this.current;
    const { view, startState, state } = update;
    if (!id || readOnly || this.state.activeTabId !== id || this.env.getActiveEditor() !== view || view.state !== state)
      return;
    if (this.outgoing?.view === view && this.outgoing.doc === startState.doc)
      return;
    const tab = this.state.find(id);
    if (!tab) return;
    if (this.owner?.view !== view || this.owner.id !== id || this.owner.doc !== startState.doc) {
      if (startState.doc.toString() !== body) return;
      if (!update.docChanged && tab.draftBody !== null) return;
    }
    this.owner = { view, id, doc: state.doc };
    const { anchor, head } = state.selection.main;
    if (update.docChanged) {
      const text = state.doc.toString();
      if (update.transactions.some(
        (tr) => tr.annotation(import_state.Transaction.addToHistory) === false
      ) && text === body) {
        this.owner = void 0;
        this.deferBind(view);
        return;
      }
      this.interacted = true;
      if (this.restoring) this.changedDuringLoad.add(id);
      if (this.saving?.id === id) {
        this.saving.edited = text;
        if (text === tab.savedBody && text !== this.saving.body)
          tab.unverified = true;
      }
      this.state.edit(id, text, { anchor, head });
      this.changed();
    } else if (tab.selection?.anchor !== anchor || tab.selection.head !== head) {
      tab.selection = { anchor, head };
      this.persist();
    }
  }
};

// src/plugin.ts
var InkdropPlugin = class {
  constructor(storage) {
    this.storage = storage;
  }
  storage;
  config = {
    maxTabs: {
      title: "Maximum tabs",
      type: "integer",
      description: "Keep at most this many note tabs in memory.",
      default: 12,
      minimum: 1
    },
    maxClosedTabs: {
      title: "Closed tab history",
      type: "integer",
      description: "Remember this many recently closed tabs for reopening.",
      default: 10,
      minimum: 0
    },
    restorePreviousSession: {
      title: "Restore previous session",
      type: "boolean",
      description: "Restore open note tabs when Inkdrop starts again.",
      default: true
    },
    persistDirtyDrafts: {
      title: "Persist dirty drafts",
      type: "boolean",
      description: "Restore unsaved tab drafts after restarting Inkdrop.",
      default: true
    },
    maxPersistedDraftBytes: {
      title: "Maximum persisted draft size",
      type: "integer",
      description: "Skip restoring oversized dirty drafts after restart.",
      default: 1048576,
      minimum: 1024
    }
  };
  manager = null;
  closing;
  activate(env) {
    if (this.manager) return;
    try {
      const manager = new TabManager(env, this.storage(env));
      this.manager = manager;
      manager.add(this.registerCommands(env));
      const install = (original) => {
        const wrapper = createNoteTabsEditorLayout(original, manager);
        manager.add({
          dispose() {
            wrapper.manager = null;
            if (env.components.getComponentClass("EditorLayout") === wrapper) {
              env.components.registerClass(original, "EditorLayout");
            }
            refresh(env);
          }
        });
        env.components.registerClass(wrapper, "EditorLayout");
        refresh(env);
      };
      const layout = env.components.getComponentClass("EditorLayout");
      if (layout) install(layout);
      else {
        const waiting = env.components.onClassRegistered(
          "EditorLayout",
          (original) => {
            waiting.dispose();
            if (this.manager === manager) install(original);
          }
        );
        manager.add(waiting);
      }
      manager.activate();
    } catch {
      void this.deactivate();
      env.notifications.addError(
        "Note Tabs could not start. Reload the plugin to try again."
      );
    }
  }
  registerCommands(env) {
    return env.commands.add(document.body, {
      [COMMANDS.activateTab]: {
        hiddenInCommandPalette: true,
        didDispatch: (event) => {
          const noteId = event.detail?.noteId;
          if (!noteId) return;
          this.manager?.activateTab(noteId);
        }
      },
      [COMMANDS.closeTab]: {
        hiddenInCommandPalette: true,
        didDispatch: (event) => {
          const noteId = event.detail?.noteId;
          if (!noteId) return;
          this.manager?.closeTab(noteId);
        }
      },
      [COMMANDS.closeCurrentTab]: {
        displayName: "Note Tabs: Close Current Tab",
        description: "Close the active note tab.",
        didDispatch: () => {
          this.manager?.closeCurrentTab();
        }
      },
      [COMMANDS.openNextTab]: {
        displayName: "Note Tabs: Open Next Tab",
        description: "Switch to the next open note tab.",
        didDispatch: () => {
          this.manager?.openRelativeTab(1);
        }
      },
      [COMMANDS.openPrevTab]: {
        displayName: "Note Tabs: Open Previous Tab",
        description: "Switch to the previous open note tab.",
        didDispatch: () => {
          this.manager?.openRelativeTab(-1);
        }
      },
      [COMMANDS.reopenClosedTab]: {
        displayName: "Note Tabs: Reopen Closed Tab",
        description: "Restore the most recently closed note tab.",
        didDispatch: () => {
          this.manager?.reopenClosedTab();
        }
      }
    });
  }
  deactivate() {
    const manager = this.manager;
    this.manager = null;
    if (manager) this.closing = manager.deactivate();
    return this.closing;
  }
};
function refresh(env) {
  for (const name of ["main:full", "main:slim", "main:distraction-free"]) {
    const layout = env.layouts.getLayout(name);
    if (layout?.includes("EditorLayout"))
      env.layouts.setLayout(name, [...layout]);
  }
}

// src/legacy.ts
var legacy_default = new InkdropPlugin((env) => {
  const directory = path.join(env.userDataPath, "plugins", "note-tabs");
  return { directory, file: path.join(directory, "session.json"), fs };
});
