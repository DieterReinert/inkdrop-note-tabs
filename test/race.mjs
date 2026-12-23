import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { InkdropPlugin } from '../src/plugin.ts'
import { host, turn, note, ids } from './host.mjs'

const fixture = {
  version: 1,
  activeTabId: 'A',
  tabs: [
    {
      noteId: 'A',
      savedBody: 'saved A',
      draftBody: 'old',
      selection: { anchor: 8, head: -5 }
    },
    { noteId: 'D' }
  ],
  closedTabs: [{ noteId: 'E' }]
}
async function setup(t, settings = {}) {
  const h = await host(t, 'modern', settings)
  const p = new InkdropPlugin(env => ({
    directory: path.dirname(h.file),
    file: h.file,
    fs: env.fs
  }))
  t.after(() => p.deactivate())
  return { h, p }
}

function pause(io, method) {
  const gate = Promise.withResolvers(),
    started = Promise.withResolvers(),
    original = io[method]
  io[method] = async (...args) => {
    io[method] = original
    started.resolve()
    await gate.promise
    return original(...args)
  }
  return { entered: started.promise, resume: gate.resolve }
}

test('the previous editor cannot identify a note by matching text alone', async t => {
  const { h, p } = await setup(t)
  const m = await h.start(p)
  h.open('A', 'edit', { body: '' })
  await turn()
  h.select('B', 'edit', { body: '' })
  h.edit('late A')
  await turn()
  assert.equal(m.getSnapshot().tabs[1].draftBody, null)
  h.mount('')
  h.edit('new B')
  assert.equal(m.getSnapshot().tabs[1].draftBody, 'new B')
})

test('a stale save snapshot cannot acknowledge an edit not yet mirrored by the host', async t => {
  const { h, p } = await setup(t)
  const m = await h.start(p)
  h.open('A')
  h.edit('latest')
  h.state.editor.savingNoteId = 'A'
  h.emit('store')
  h.state.editor.savingNoteId = null
  h.emit('store')
  assert.equal(m.getSnapshot().tabs[0].draftBody, 'latest')
  h.emit('db', { id: 'A', doc: { ...note('A'), body: 'latest' } })
  assert.equal(m.getSnapshot().tabs[0].draftBody, null)
})

test('a save followed by undo to the previous base is still dirty after completion', async t => {
  const { h, p } = await setup(t)
  const m = await h.start(p)
  h.open('A')
  h.edit('first')
  h.state.editingNote.body = 'first'
  h.state.editor.savingNoteId = 'A'
  h.emit('store')
  h.edit('saved A')
  h.open('B')
  h.state.editor.savingNoteId = null
  h.emit('store')
  assert.equal(m.getSnapshot().tabs[0].savedBody, 'first')
  assert.equal(m.getSnapshot().tabs[0].draftBody, 'saved A')
})

test('on-demand editor extension failure warns once and retries on the next mount', async t => {
  const { h, p } = await setup(t)
  const dispatch = h.env.commands.getDispatch()
  let fail = true
  h.env.commands.getDispatch = () => (name, payload) => {
    if (fail && name === 'editor:add-extension') {
      fail = false
      throw Error('SENSITIVE')
    }
    return dispatch(name, payload)
  }
  const m = await h.start(p)
  h.open('A')
  assert.equal(h.messages.length, 1)
  h.open('B')
  h.edit('retry')
  assert.equal(m.getSnapshot().tabs[1].draftBody, 'retry')
  await p.deactivate()
  assert.equal(h.count(), 0)
})

test('repeated activation does not multiply any command or extension, including late layout availability', async t => {
  const { h, p } = await setup(t)
  const components = h.env.components
  components.registerClass(undefined, 'EditorLayout')
  await h.start(p)
  components.registerClass(h.initial, 'EditorLayout')
  assert.notEqual(components.getComponentClass('EditorLayout'), h.initial)
  h.open('A')
  const n = h.count()
  p.activate(h.env)
  assert.equal(h.count(), n)
  await p.deactivate()
  assert.equal(h.count(), 0)
  assert.equal(components.getComponentClass('EditorLayout'), h.initial)
})

test('delayed read merges live edits and closed history without reviving an older draft', async t => {
  const { h, p } = await setup(t)
  await h.write(fixture)
  const read = pause(h.env.fs, 'readFile')
  p.activate(h.env)
  await read.entered
  h.open('A')
  h.edit('')
  h.open('C')
  h.command('close-current-tab')
  h.open('A')
  read.resume()
  await p.manager.ready
  await turn()
  assert.equal(h.body(), '')
  assert.equal(p.manager.getSnapshot().activeTabId, 'A')
  await p.deactivate()
  const saved = await h.read()
  assert.deepEqual(ids(saved.closedTabs), ['C', 'E'])
  assert.equal(saved.recovery[0].draftBody, 'old')
  h.open(null)
  await h.start(p)
  assert.equal(h.body(), '')
  h.edit('saved A')
  h.open('B')
  h.open('A')
  await turn()
  assert.equal(
    h.body(),
    'saved A',
    'discarding a new edit must not reapply a conflict'
  )
})

test('eviction during startup keeps the live draft in recovery, not in the tab strip', async t => {
  const { h, p } = await setup(t, { maxTabs: 1, maxClosedTabs: 0 })
  await h.write(fixture)
  p.activate(h.env)
  h.open('A')
  h.edit('first')
  h.open('B')
  h.edit('second')
  h.configure('maxTabs', 4)
  await p.manager.ready
  await p.deactivate()
  const saved = await h.read()
  assert.deepEqual(ids(saved.tabs), ['D', 'B'])
  assert.deepEqual(saved.recovery.map(t => t.draftBody).sort(), [
    'first',
    'old'
  ])
})

test('deactivation during read never navigates or replaces untouched data', async t => {
  const { h, p } = await setup(t, { maxTabs: 1, maxClosedTabs: 0 })
  await h.write(fixture)
  const read = pause(h.env.fs, 'readFile')
  p.activate(h.env)
  await read.entered
  const done = p.deactivate()
  read.resume()
  await done
  assert.equal(h.count(), 0)
  assert.deepEqual(await h.read(), fixture)
  assert.equal(h.calls.length, 0)
})

test('deactivation during initialization protects both a user edit and the existing session', async t => {
  const { h, p } = await setup(t)
  await h.write(fixture)
  p.activate(h.env)
  h.open('B')
  h.edit('during read')
  await p.deactivate()
  assert.equal(h.count(), 0)
  const saved = await h.read()
  assert.deepEqual(ids(saved.tabs), ['A', 'D', 'B'])
  assert.equal(saved.tabs[0].draftBody, 'old')
  assert.equal(saved.tabs[2].draftBody, 'during read')
})

test('quit starts a flush before debounce and reload waits for the old replacement', async t => {
  const { h, p } = await setup(t)
  await h.start(p)
  h.open('A')
  h.edit('one')
  const write = pause(h.env.fs, 'rename')
  h.emit('quit')
  await turn()
  const closing = p.deactivate()
  await write.entered
  h.open(null)
  p.activate(h.env)
  await turn()
  const loading = p.manager.getSnapshot().isRestoring
  write.resume()
  await closing
  await p.manager.ready
  await turn()
  assert.ok(loading)
  assert.equal(h.body(), 'one')
  h.edit('two')
  await p.deactivate()
  assert.equal((await h.read()).tabs[0].draftBody, 'two')
})

test('delayed save acknowledges only the old edit of A, even with B selected', async t => {
  const { h, p } = await setup(t)
  const m = await h.start(p)
  h.open('A')
  h.edit('first')
  h.state.editingNote.body = 'first'
  h.state.editor.savingNoteId = 'A'
  h.emit('store')
  h.edit('second')
  h.open('B')
  h.edit('')
  h.state.editor.savingNoteId = null
  h.emit('store')
  const [a, b] = m.getSnapshot().tabs
  assert.equal(a.savedBody, 'first')
  assert.equal(a.draftBody, 'second')
  assert.equal(b.draftBody, '')
  h.state.editingNote.body = ''
  h.state.editor.savingNoteId = 'B'
  h.emit('store')
  h.state.editor.lastError = 'failed'
  h.state.editor.savingNoteId = null
  h.emit('store')
  assert.equal(m.getSnapshot().tabs[1].draftBody, '')
})

test('a newer saved revision wins; keep the conflict without applying it even on a later revert', async t => {
  const { h, p } = await setup(t)
  await h.write(fixture)
  h.open('A', 'edit', { body: 'synced' })
  await h.start(p)
  assert.equal(h.body(), 'synced')
  assert.equal(h.messages.length, 1)
  h.open('B')
  h.open('A')
  await turn()
  assert.equal(h.body(), 'saved A')
  await p.deactivate()
  assert.equal((await h.read()).recovery[0].draftBody, 'old')
})

test('late activation can identify a pre-existing empty edit, including an immediate close', async t => {
  const { h, p } = await setup(t)
  h.open('A', 'edit', { body: '' })
  h.state.editor.changed = true
  const db = Promise.withResolvers()
  h.env.localDB.notes = { get: () => db.promise }
  p.activate(h.env)
  h.command('close-current-tab')
  db.resolve(note('A'))
  await p.manager.ready
  await p.deactivate()
  assert.equal((await h.read()).closedTabs[0].draftBody, '')
})

test('store-first A/B/C, late B mount and detached view updates do not cross note boundaries', async t => {
  const { h, p } = await setup(t)
  const m = await h.start(p)
  h.open('A')
  h.edit('draft A')
  h.open('B')
  h.edit('draft B')
  h.open('C')
  h.edit('draft C')
  const stale = h.env.getActiveEditor()
  h.select('B')
  h.select('A')
  h.mount('saved B')
  await turn()
  assert.equal(h.body(), 'saved B')
  h.mount('saved A')
  await turn()
  assert.equal(h.body(), 'draft A')
  stale.dispatch({ changes: { from: 0, insert: 'stale' } })
  assert.deepEqual(
    m.getSnapshot().tabs.map(t => t.draftBody),
    ['draft A', 'draft B', 'draft C']
  )
  h.select('C')
  h.select('A')
  h.mount('saved A')
  await turn()
  assert.equal(h.body(), 'draft A')
  h.emit('db', { id: 'B', deleted: true })
  assert.deepEqual(ids(m.getSnapshot().tabs), ['A', 'C'])
  await p.deactivate()
  assert.equal((await h.read()).recovery[0].draftBody, 'draft B')
})

test('cancel an outstanding navigation, reopen the still-mounted note and retain focus', async t => {
  const { h, p } = await setup(t)
  const m = await h.start(p)
  h.open('B')
  h.open('A')
  h.edit('a')
  h.delay = true
  h.command('activate-tab', 'B')
  h.command('close-tab', 'B')
  assert.equal(h.calls.at(-1)[1].noteId, 'A')
  h.command('close-current-tab')
  h.command('reopen-closed-tab')
  assert.equal(m.getSnapshot().activeTabId, 'A')
  assert.equal(h.body(), 'a')
  assert.equal(h.calls.at(-1)[0], 'core:open-note')
})

test('no file access with restoration disabled, then merge protected data on opt-in', async t => {
  const { h, p } = await setup(t, { restorePreviousSession: false })
  await h.write(fixture)
  const read = t.mock.method(h.env.fs, 'readFile')
  await h.start(p)
  h.open('B')
  h.edit('live')
  assert.equal(read.mock.callCount(), 0)
  h.configure('restorePreviousSession', true)
  await p.manager.ready
  await p.deactivate()
  const session = await h.read()
  assert.deepEqual(ids(session.tabs), ['A', 'D', 'B'])
  assert.equal(session.activeTabId, 'B')
  assert.equal(session.tabs[0].draftBody, 'old')
})

test('secondary windows never compete with the main writer', async t => {
  const { h, p } = await setup(t)
  h.env.isMainWindow = false
  await h.write(fixture)
  await h.start(p)
  h.open('X')
  h.edit('secondary')
  await p.deactivate()
  assert.deepEqual(await h.read(), fixture)
})

test('transient and permanent read failures are bounded and never log bodies or overwrite unreadable files', async t => {
  for (const count of [1, 2]) {
    const { h, p } = await setup(t)
    await h.write(fixture)
    let calls = 0
    h.env.fs.readFile = async (...args) => {
      if (++calls <= count)
        throw Object.assign(Error('SENSITIVE'), { code: 'EACCES' })
      return readFile(...args)
    }
    await h.start(p)
    if (count === 1) assert.equal(h.body(), 'old')
    h.open('B')
    h.edit('SENSITIVE')
    await p.deactivate()
    assert.ok(!JSON.stringify(h.messages).includes('SENSITIVE'))
    if (count === 2) {
      assert.equal(calls, 2)
      assert.deepEqual(await h.read(), fixture)
      assert.equal(h.messages.length, 1)
    }
  }
})

test('activation unwinds failed registration and each cleanup proceeds independently', async t => {
  for (const stage of [
    'command',
    'layout',
    'subscription',
    'extension',
    'cleanup'
  ]) {
    const { h, p } = await setup(t)
    const { env } = h
    h.open('A')
    const fail = () => {
      throw Error('SENSITIVE')
    }
    const reset = []
    function inject(object, key, value) {
      reset.push(() => {
        object[key] = original
      })
      const original = object[key]
      object[key] = value
    }
    if (stage === 'command') inject(env.commands, 'add', fail)
    if (stage === 'layout') inject(env.components, 'registerClass', fail)
    if (stage === 'subscription') inject(env.localDB, 'onNoteChange', fail)
    if (stage === 'extension') inject(env.commands, 'getDispatch', () => fail)
    if (stage === 'cleanup') inject(env, 'onAppQuit', () => ({ dispose: fail }))
    p.activate(env)
    await p.deactivate()
    assert.equal(h.count(), 0)
    assert.ok(h.messages.length)
    assert.ok(!JSON.stringify(h.messages).includes('SENSITIVE'))
    reset.forEach(f => f())
    await h.start(p)
    assert.equal(h.commands.size, 6)
    assert.equal(h.extensions.size, 1)
    const other = () => null
    env.components.registerClass(other, 'EditorLayout')
    await p.deactivate()
    assert.equal(env.components.getComponentClass('EditorLayout'), other)
    assert.equal(h.count(), 0)
  }
})

test('an unresolved saved version cannot erase a pre-existing empty edit on reload', async t => {
  const { h, p } = await setup(t)
  h.open('A', 'edit', { body: '' })
  h.state.editor.changed = true
  const lookup = Promise.withResolvers()
  h.env.localDB.notes = { get: () => lookup.promise }
  await h.start(p)
  await p.deactivate()
  const snapshot = await h.read()
  assert.equal(snapshot.tabs[0].draftBody, '')
  h.open(null)
  await h.start(p)
  lookup.resolve(note('A'))
  await turn()
  assert.equal(
    h.body(),
    'saved A',
    'unknown baselines cannot be automatically applied'
  )
  await p.deactivate()
  assert.equal((await h.read()).recovery[0].draftBody, '')
})

test('reverting an edit while loading takes precedence over a historical draft', async t => {
  const { h, p } = await setup(t)
  await h.write(fixture)
  p.activate(h.env)
  h.open('A')
  h.edit('new')
  h.edit('saved A')
  await p.manager.ready
  await p.deactivate()
  const saved = await h.read()
  assert.equal(saved.tabs.find(t => t.noteId === 'A').draftBody, undefined)
  assert.equal(saved.recovery[0].draftBody, 'old')
})

test('a close during initial read with zero history cannot resurrect a tab', async t => {
  const { h, p } = await setup(t, { maxClosedTabs: 0 })
  await h.write(fixture)
  p.activate(h.env)
  h.open('A')
  h.command('close-current-tab')
  await p.manager.ready
  await p.deactivate()
  const saved = await h.read()
  assert.deepEqual(ids(saved.tabs), ['D'])
  assert.equal(saved.recovery[0].draftBody, 'old')
})

test('a live database deletion during startup also removes matching closed tabs', async t => {
  const { h, p } = await setup(t)
  await h.write(fixture)
  p.activate(h.env)
  h.emit('db', { id: 'E', deleted: true })
  h.emit('db', { id: 'A', deleted: true })
  await p.manager.ready
  await p.deactivate()
  const saved = await h.read()
  assert.deepEqual(ids(saved.tabs), ['D'])
  assert.equal(saved.closedTabs.length, 0)
  assert.equal(saved.recovery[0].draftBody, 'old')
})

test('a pending save cannot drop an undo when the tab leaves both collections', async t => {
  const { h, p } = await setup(t, { maxTabs: 1, maxClosedTabs: 0 })
  await h.start(p)
  h.open('A')
  h.edit('saving')
  h.state.editingNote.body = 'saving'
  h.state.editor.savingNoteId = 'A'
  h.emit('store')
  h.edit('saved A')
  h.open('B')
  h.state.editor.savingNoteId = null
  h.emit('store')
  await p.deactivate()
  const disk = await h.read()
  assert.equal(disk.recovery?.[0].draftBody, 'saved A')
  assert.equal(disk.recovery[0].savedBody, 'saving')
  await h.start(p)
  h.open('A', 'edit', { body: 'saving' })
  await turn()
  assert.equal(h.body(), 'saved A')
})

test('a stale Redux body echo before changed does not displace the latest edit', async t => {
  const { h, p } = await setup(t)
  const m = await h.start(p)
  h.open('A')
  h.edit('intermediate')
  h.edit('latest')
  h.state.editingNote.body = 'intermediate'
  h.emit('store')
  assert.equal(m.getSnapshot().tabs[0].draftBody, 'latest')
  assert.equal(m.getSnapshot().tabs[0].savedBody, 'saved A')
  assert.equal(h.messages.length, 0)
})

test('a newer database revision is not the base of a pre-existing edit', async t => {
  const { h, p } = await setup(t)
  h.open('A', 'edit', { body: 'old edit' })
  h.state.editor.changed = true
  h.env.localDB.notes = {
    get: async () => ({ ...note('A'), _rev: '2-b', body: 'synced' })
  }
  await h.start(p)
  h.open('B')
  h.open('A', 'edit', { body: 'synced', _rev: '2-b' })
  await turn()
  assert.equal(h.body(), 'synced')
  await p.deactivate()
  assert.equal((await h.read()).recovery[0].draftBody, 'old edit')
})

test('restore on a mounted editor preserves the mode and draft even after an early cursor event', async t => {
  const { h, p } = await setup(t)
  const disk = structuredClone(fixture)
  disk.tabs[0].viewMode = 'sideBySide'
  await h.write(disk)
  h.open('A')
  p.activate(h.env)
  h.mount('saved A').dispatch({ selection: { anchor: 1 } })
  await p.manager.ready
  await turn()
  assert.equal(h.body(), 'old')
  assert.ok(h.calls.some(([c]) => c === 'view:show-side-by-side'))
  assert.equal(p.manager.getSnapshot().tabs[0].viewMode, 'sideBySide')
})

test('a matching not-found error during restore falls through to the next tab, preserving its predecessor’s draft', async t => {
  const { h, p } = await setup(t)
  h.delay = true
  await h.write(fixture)
  const m = await h.start(p)
  h.state.editor.openingNoteId = 'A'
  h.emit('store')
  h.state.editor.openingNoteId = undefined
  h.state.editor.lastError = {
    cause: { status: 404 },
    debugInfo: { noteId: 'A' }
  }
  h.emit('store')
  assert.deepEqual(ids(m.getSnapshot().tabs), ['D'])
  assert.equal(h.calls.at(-1)[1].noteId, 'D')
  await p.deactivate()
  assert.equal((await h.read()).recovery[0].draftBody, 'old')
})

test('a stale or ambiguous failure must not remove another requested tab', async t => {
  const { h, p } = await setup(t)
  await h.write(fixture)
  const m = await h.start(p)
  h.delay = true
  for (const error of [
    { cause: { status: 404 }, debugInfo: { noteId: 'A' } },
    { cause: { status: 503 }, debugInfo: { noteId: 'D' } }
  ]) {
    h.command('activate-tab', 'D')
    Object.assign(h.state.editor, { openingNoteId: 'D', lastError: undefined })
    h.emit('store')
    Object.assign(h.state.editor, {
      openingNoteId: undefined,
      lastError: error
    })
    h.emit('store')
    assert.deepEqual(ids(m.getSnapshot().tabs), ['A', 'D'])
  }
})
