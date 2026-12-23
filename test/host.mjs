import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { EditorView } from '@codemirror/view'
import { EditorState } from '@codemirror/state'

const require = createRequire(import.meta.url)
const commonView = require('@codemirror/view').EditorView
export const baseline = '7399fa36976400c5e584355fa316aec743cf73bb'
export const turn = () => new Promise(resolve => setImmediate(resolve))
export const ids = tabs => tabs.map(t => t.noteId)
export const note = id => ({
  _id: id,
  title: id,
  bookId: 'book:1',
  body: `saved ${id}`,
  _rev: '1-a'
})

// Keep the released reader/writer executable without vendoring a second implementation.
export async function original(t) {
  const dir = await fs.mkdtemp(path.resolve('node_modules/.note-tabs-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args)
  for (const file of git(
    'ls-tree',
    '-r',
    '--name-only',
    baseline,
    'lib',
    'styles',
    'package.json'
  )
    .toString()
    .trim()
    .split('\n')) {
    const dest = path.join(dir, file)
    await fs.mkdir(path.dirname(dest), { recursive: true })
    await fs.writeFile(dest, git('show', `${baseline}:${file}`))
  }
  return require(dir).default
}

export async function distribution(kind, dir = '.') {
  if (kind === 'legacy')
    return require(path.resolve(dir, 'lib/legacy.cjs')).default
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'inkdrop')
        return {
          shortCircuit: true,
          url: 'data:text/javascript,export {default as path} from "node:path"'
        }
      return next(specifier, context)
    }
  })
  try {
    return (await import(pathToFileURL(path.resolve(dir, 'lib/index.js'))))
      .default
  } finally {
    hooks.deregister()
  }
}

export async function host(t, kind = 'modern', settings = {}, root) {
  const cjs = kind !== 'modern'
  const State = cjs ? require('@codemirror/state').EditorState : EditorState
  const View = cjs ? commonView : EditorView
  const dir = root ?? (await fs.mkdtemp(path.join(tmpdir(), 'note-tabs-')))
  if (!root) t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'plugins', 'note-tabs', 'session.json')
  const events = new Map(),
    extensions = new Set(),
    commands = new Map(),
    messages = [],
    calls = []
  const updates = [],
    layouts = new Map(
      ['main:full', 'main:slim', 'main:distraction-free'].map(key => [
        key,
        ['custom', 'EditorLayout']
      ])
    )
  const initial = () => null
  let layout = initial,
    view = null
  const state = {
    editingNote: null,
    editor: { viewMode: 'edit', changed: false }
  }
  const listen = key => fn => {
    if (!events.has(key)) events.set(key, new Set())
    const token = (...args) => fn(...args)
    events.get(key).add(token)
    return { dispose: () => events.get(key).delete(token) }
  }
  const emit = (key, arg) => {
    for (const fn of [...(events.get(key) ?? [])]) fn(arg)
  }
  const dispatch = (name, detail) => {
    calls.push([name, detail])
    if (name === 'editor:add-extension') extensions.add(detail.extension)
    if (name === 'editor:remove-extension') extensions.delete(detail.extension)
    if (name === 'core:open-note' && !h.delay)
      h.open(detail.noteId, detail.viewMode)
    if (name === 'core:close-note' && !h.delay) h.open(null)
    const cmd = commands.get(name)
    if (cmd) cmd.didDispatch({ detail })
    return true
  }
  globalThis.document = { body: {} }
  const env = {
    userDataPath: dir,
    isMainWindow: true,
    fs: { ...fs },
    config: {
      get: key => settings[key.slice(10)],
      onDidChange: (key, fn) => listen(key)(fn)
    },
    store: {
      getState: () => state,
      subscribe: fn => listen('store')(fn).dispose
    },
    onEditorLoad: listen('load'),
    onEditorUnload: listen('unload'),
    onAppQuit: listen('quit'),
    localDB: { onNoteChange: listen('db') },
    getActiveEditor: () => view,
    notifications: {
      addError: (...args) => messages.push(args),
      addInfo: (...args) => messages.push(args)
    },
    components: {
      getComponentClass: key => (key === 'EditorLayout' ? layout : undefined),
      registerClass: (fn, key) => {
        assert.equal(key, 'EditorLayout')
        layout = fn
        emit('class', fn)
      },
      onClassRegistered: (key, fn) => listen('class')(fn)
    },
    layouts: {
      getLayout: key => layouts.get(key),
      setLayout: (key, value) => {
        updates.push(key)
        layouts.set(key, value)
      }
    },
    styles: { addStyleSheet: () => listen('style')(() => {}) },
    commands: {
      getDispatch: () => dispatch,
      dispatch: (_, ...args) => dispatch(...args),
      add: (target, defs) => {
        assert.equal(target, document.body)
        for (const [key, value] of Object.entries(defs)) {
          assert.ok(!commands.has(key), `duplicate command: ${key}`)
          commands.set(key, value)
        }
        return {
          dispose: () => Object.keys(defs).forEach(key => commands.delete(key))
        }
      }
    }
  }
  if (kind === 'original') globalThis.inkdrop = env
  else delete globalThis.inkdrop
  const h = {
    env,
    state,
    commands,
    calls,
    messages,
    updates,
    layouts,
    initial,
    file,
    emit,
    extensions,
    count: () =>
      commands.size +
      extensions.size +
      [...events.values()].reduce((n, s) => n + s.size, 0),
    command: (name, noteId) =>
      dispatch(
        'note-tabs:' + name,
        noteId === undefined ? undefined : { noteId }
      ),
    configure(key, value) {
      settings[key] = value
      emit('note-tabs.' + key, { newValue: value })
    },
    select(id, mode = 'edit', data = {}) {
      state.editingNote = id ? { ...note(id), ...data } : null
      Object.assign(state.editor, {
        viewMode: mode,
        changed: false,
        openingNoteId: undefined
      })
      emit('store')
    },
    open(id, mode, data) {
      h.unload()
      h.select(id, mode, data)
      if (id) h.mount(state.editingNote.body)
    },
    unload() {
      if (view) {
        view = null
        emit('unload')
      }
    },
    mount(doc) {
      const editor = {
        state: State.create({ doc }),
        dispatch(spec) {
          const startState = this.state,
            tr = startState.update(spec)
          this.state = tr.state
          for (const listener of this.state.facet(View.updateListener))
            listener({
              view: this,
              startState,
              state: this.state,
              docChanged: tr.docChanged,
              selectionSet: !!tr.selection,
              transactions: [tr]
            })
        }
      }
      view = editor
      emit('load', editor)
      editor.state = State.create({
        doc: editor.state.doc,
        selection: editor.state.selection,
        extensions: [...extensions]
      })
      return editor
    },
    edit(body, anchor = body.length, head = anchor) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: body },
        selection: { anchor, head },
        userEvent: 'input.type'
      })
    },
    body: () => view.state.doc.toString(),
    write: async session => {
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(
        file,
        typeof session === 'string' ? session : JSON.stringify(session)
      )
    },
    read: async () => JSON.parse(await fs.readFile(file, 'utf8')),
    async start(plugin) {
      plugin.activate(env)
      const manager = plugin.manager
      if (kind === 'original') {
        for (let i = 0; i < 10000 && manager.getSnapshot().isRestoring; i++)
          await turn()
      } else await manager.ready
      await turn()
      assert.equal(manager.getSnapshot().isRestoring, false)
      return manager
    },
    async stop(plugin) {
      const manager = plugin.manager
      await plugin.deactivate(env)
      if (kind === 'original') await manager.sessionStore.flush()
    }
  }
  return h
}
