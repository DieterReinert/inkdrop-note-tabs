import React, { StrictMode, useEffect, useLayoutEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { EditorState, StateEffect } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

const titles = [
  'Atlas',
  'Beacon',
  'Comet',
  'Quarterly planning and retrospective',
  '調査ノート',
  '🚀 Launch',
  '   '
]
const notes = titles.map((title, index) => ({
  _id: `note:${index}`,
  _rev: '1-a',
  bookId: 'book:1',
  title,
  body: `Saved ${title}`,
  status: index % 2 ? 'onHold' : 'active'
}))

// Only renderer IPC is synthetic. A fresh document loses all plugin/host state
// except these virtual files, which never leave the test's browser context.
const fs = {
  async mkdir() {},
  async rm(path) {
    sessionStorage.removeItem(path)
  },
  async readFile(path, encoding) {
    const text = sessionStorage.getItem(path)
    if (text === null) throw Object.assign(new Error(path), { code: 'ENOENT' })
    return encoding ? text : new TextEncoder().encode(text)
  },
  async writeFile(path, text) {
    sessionStorage.setItem(path, text)
  },
  async rename(from, to) {
    await fs.writeFile(to, await fs.readFile(from, 'utf8'))
    sessionStorage.removeItem(from)
  }
}

const paint = () =>
  new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  )

export async function start(
  plugins,
  { keys, late, variant = 'full', order = ['tabs'] }
) {
  const subscriptions = new Set()
  const listen = key => fn => {
    const sub = { key, fn }
    subscriptions.add(sub)
    return { dispose: () => subscriptions.delete(sub) }
  }
  function emit(key, value) {
    for (const sub of [...subscriptions]) if (sub.key === key) sub.fn(value)
  }

  let state = {
    editingNote: notes[0],
    editor: { changed: false, viewMode: 'edit' },
    mde: { extensions: [] }
  }
  function update(patch) {
    state = { ...state, ...patch }
    emit('store')
    render()
  }
  function open(note, viewMode = 'edit') {
    if (note?._id === state.editingNote?._id) return
    update({
      editingNote: note,
      editor: { changed: false, viewMode },
      noteListBar: { selectedNoteIds: note ? [note._id] : [] }
    })
  }

  let view = null
  const onEdit = EditorView.updateListener.of(change => {
    if (!change.docChanged) return
    const id = state.editingNote._id
    // The editor mirrors edits into Redux before marking them changed. This
    // mirror is NOT a database save. Ignore updates from a replaced document.
    setTimeout(() => {
      if (view !== change.view || id !== state.editingNote?._id) return
      update({
        editingNote: { ...state.editingNote, body: view.state.doc.toString() }
      })
      update({ editor: { ...state.editor, changed: true } })
    }, 1)
  })

  function CodeMirror({ note, extensions }) {
    const parent = useRef(null)
    const create = () =>
      EditorState.create({ doc: note.body, extensions: [onEdit, extensions] })
    useLayoutEffect(() => {
      view = new EditorView({ parent: parent.current, state: create() })
      emit('load', view)
      return () => {
        view.destroy()
        view = null
        emit('unload')
      }
    }, [])
    // Inkdrop can reuse the view after the store has already changed notes.
    useEffect(() => {
      if (view.state.doc.toString() !== note.body) view.setState(create())
    }, [note._id])
    useEffect(() => {
      view.dispatch({
        effects: StateEffect.reconfigure.of([onEdit, extensions])
      })
    }, [extensions])
    return <div ref={parent} />
  }

  function EditorLayout({ note, extensions }) {
    return (
      <section className="editor-layout">
        <h1>{note?.title.trim() || 'Untitled'}</h1>
        {note && <CodeMirror note={note} extensions={extensions} />}
      </section>
    )
  }
  const registry = {
    EditorLayout,
    SideBarMenuSectionStatus: () => <span>Status</span>
  }
  const layouts = {
    'main:full': ['EditorLayout'],
    'main:slim': ['EditorLayout'],
    'main:distraction-free': ['EditorLayout'],
    'sidebar-menu': ['SideBarMenuSectionStatus']
  }
  const main = `main:${variant}`
  const root = createRoot(document.querySelector('main'))
  let cached = {}
  function render() {
    if (!cached.EditorLayout) return
    const { EditorLayout: Editor, SideBarMenuSectionStatus: Status } = cached
    root.render(
      <StrictMode>
        {plugins.kanban && (
          <aside>
            <Status />
          </aside>
        )}
        <Editor note={state.editingNote} extensions={state.mde.extensions} />
      </StrictMode>
    )
  }
  const mount = () => {
    cached = { ...registry }
    render()
  }

  function dispatch(name, detail) {
    switch (name) {
      case 'core:open-note':
        return open(
          notes.find(n => n._id === detail.noteId),
          detail.viewMode
        )
      case 'core:close-note':
        return open(null)
      case 'editor:focus':
        return view?.focus()
      case 'editor:add-extension':
      case 'editor:remove-extension': {
        const extensions = new Set(state.mde.extensions)
        if (name === 'editor:add-extension') extensions.add(detail.extension)
        else extensions.delete(detail.extension)
        return update({ mde: { extensions: [...extensions] } })
      }
      default:
        emit(name, new CustomEvent(name, { detail }))
    }
  }
  document.body.addEventListener('keydown', event => {
    if (!event.ctrlKey) return
    const command =
      keys[`ctrl-${event.shiftKey ? 'shift-' : ''}${event.key.toLowerCase()}`]
    if (command) {
      event.preventDefault()
      dispatch(command)
    }
  })

  const settings = {}
  const env = {
    isMainWindow: true,
    windowType: 'main',
    userDataPath: '/synthetic',
    fs,
    commands: {
      dispatch: (_, name, detail) => dispatch(name, detail),
      getDispatch: () => dispatch,
      add(_, commands) {
        const subs = Object.entries(commands).map(([name, cmd]) =>
          listen(name)(cmd.didDispatch ?? cmd)
        )
        return { dispose: () => subs.forEach(s => s.dispose()) }
      }
    },
    config: {
      get: key =>
        settings[key] ?? plugins.tabs.config?.[key.split('.')[1]]?.default,
      onDidChange: (key, fn) => listen(key)(fn)
    },
    notifications: { addError: console.error, addInfo: console.info },
    components: {
      getComponentClass: name => registry[name],
      registerClass(component, name) {
        registry[name] = component
        emit(name, component)
      },
      onClassRegistered: (name, fn) => listen(name)(fn)
    },
    layouts: {
      getLayout: key => layouts[key],
      setLayout(key, list) {
        layouts[key] = list
        // Registration alone doesn't invalidate Inkdrop's mounted layout.
        if (cached.EditorLayout && (key === main || key === 'sidebar-menu')) {
          for (const name of list) cached[name] = registry[name]
          update({ layouts })
        }
      }
    },
    store: {
      getState: () => state,
      subscribe: fn => listen('store')(fn).dispose
    },
    getActiveEditor: () => view,
    onEditorLoad: listen('load'),
    onEditorUnload: listen('unload'),
    onAppQuit: listen('quit'),
    localDB: {
      onNoteChange: listen('db'),
      notes: {
        get: async id => notes.find(n => n._id === id),
        findWithStatus: async status => ({
          docs: notes.filter(n => n.status === status),
          cursor: null
        })
      }
    }
  }
  if (plugins.kanban) window.inkdrop = env // Required by the legacy sibling only.
  if (late) {
    mount()
    await paint()
  }
  for (const name of order) plugins[name].activate(env)
  if (!late) mount()
  await paint()

  return {
    open: index => open(notes[index]),
    rename(title) {
      update({ editingNote: { ...state.editingNote, title } })
    },
    async enable() {
      for (const name of order) plugins[name].activate(env)
      await paint()
    },
    get view() {
      return view
    },
    get state() {
      return state
    },
    quit: () => emit('quit'),
    async stop(name = 'tabs') {
      await plugins[name].deactivate(env)
      await paint()
    },
    resources: () =>
      [...subscriptions]
        .map(s => s.key)
        .concat(state.mde.extensions.map(() => 'extension')),
    configure(key, value) {
      const oldValue = env.config.get(key)
      settings[key] = value
      emit(key, { oldValue, newValue: value })
    },
    save() {
      const note = state.editingNote
      update({ editor: { ...state.editor, savingNoteId: note._id } })
      notes[notes.findIndex(n => n._id === note._id)] = note
      emit('db', { id: note._id, doc: note })
      update({
        editor: { ...state.editor, changed: false, savingNoteId: null }
      })
    }
  }
}
