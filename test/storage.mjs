import test from 'node:test'
import assert from 'node:assert/strict'
import { SessionStore } from '../src/session-store.ts'
import { turn } from './host.mjs'

export function disk() {
  const files = new Map(),
    writes = []
  const io = {
    directory: '/profile',
    file: '/profile/session.json',
    fs: {
      async readFile(file, encoding) {
        assert.equal(encoding, 'utf8')
        if (!files.has(file)) throw Object.assign(Error(), { code: 'ENOENT' })
        return files.get(file)
      },
      async writeFile(file, data) {
        files.set(file, data)
        writes.push(data)
      },
      async mkdir(dir, opts) {
        assert.equal(dir, io.directory)
        assert.equal(opts.recursive, true)
      },
      async rename(from, to) {
        assert.equal(from, io.file + '.tmp')
        assert.ok(to === io.file || to === io.file + '.recovery')
        files.set(to, files.get(from))
        files.delete(from)
      },
      async rm(file) {
        files.delete(file)
      }
    }
  }
  const errors = []
  const store = () => new SessionStore(io, reason => errors.push(reason))
  return { io, store, errors, files, writes }
}
const session = id => ({
  version: 1,
  updatedAt: 1,
  activeTabId: id,
  tabs: [
    {
      noteId: id,
      title: id,
      bookId: null,
      viewMode: 'edit',
      selection: null,
      lastViewedAt: 1
    }
  ],
  closedTabs: []
})

test('debounce trailing changes, cap continuous edits and ignore timestamp-only changes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { store, writes } = disk(),
    s = store()
  await s.load()
  s.scheduleSave(() => session('A'))
  t.mock.timers.tick(299)
  await turn()
  assert.equal(writes.length, 0)
  s.scheduleSave(() => session('B'))
  t.mock.timers.tick(299)
  await turn()
  assert.equal(writes.length, 0)
  t.mock.timers.tick(1)
  await turn()
  assert.equal(JSON.parse(writes[0]).activeTabId, 'B')
  s.scheduleSave(() => ({ ...session('B'), updatedAt: 5 }))
  t.mock.timers.tick(301)
  await turn()
  assert.equal(writes.length, 1)
  for (let i = 0; i < 20; i++) {
    s.scheduleSave(() => session(String(i)))
    t.mock.timers.tick(100)
  }
  await turn()
  assert.equal(writes.length, 2)
  t.mock.timers.tick(60000)
  await turn()
  assert.equal(writes.length, 2)
})

test('A → pending B → A compares after the preceding replacement', async () => {
  const { store, io, files, writes } = disk(),
    s = store()
  await s.load()
  s.scheduleSave(() => session('A'))
  await s.flush()
  const gate = Promise.withResolvers(),
    rename = io.fs.rename
  io.fs.rename = async (...args) => {
    await gate.promise
    await rename(...args)
  }
  s.scheduleSave(() => session('B'))
  const b = s.flush()
  await turn()
  s.scheduleSave(() => session('A'))
  const a = s.flush()
  await turn()
  assert.equal(writes.length, 2)
  gate.resolve()
  await Promise.all([a, b])
  assert.equal(JSON.parse(files.get(io.file)).activeTabId, 'A')
  assert.equal(writes.length, 3)
})

for (const fail of ['mkdir', 'writeFile', 'rename', 'short'])
  test(`last good session survives ${fail} failure and explicit retry`, async () => {
    const { store, io, files, errors } = disk(),
      s = store()
    await s.load()
    s.scheduleSave(() => session('A'))
    await s.flush()
    const original = { ...io.fs }
    if (fail === 'short')
      io.fs.writeFile = (file, data) =>
        original.writeFile(file, data.slice(0, 11))
    else
      io.fs[fail] = async () => {
        throw Error('SENSITIVE')
      }
    s.scheduleSave(() => session('B'))
    await s.flush()
    assert.equal(JSON.parse(files.get(io.file)).activeTabId, 'A')
    assert.equal(errors.length, 1)
    assert.ok(!JSON.stringify(errors).includes('SENSITIVE'))
    io.fs = original
    await s.flush()
    assert.equal((await store().load()).activeTabId, 'B')
  })

for (const raw of [
  '{"secret":"draft',
  'null',
  '{"version":2}',
  '{"version":1,"tabs":[false]}',
  '{"version":1,"tabs":[{"noteId":"A","draftBody":5}]}'
])
  test(`do not replace invalid session ${raw.length}`, async () => {
    const { store, io, files, errors } = disk(),
      s = store()
    files.set(io.file, raw)
    assert.equal(await s.load(), null)
    s.scheduleSave(() => session('B'))
    await s.flush()
    assert.equal(files.get(io.file), raw)
    assert.equal(errors.length, 1)
  })

test('missing primary and complete pending write recover; partial write cannot replace a committed file', async () => {
  const { store, io, files } = disk()
  files.set(io.file + '.tmp', JSON.stringify(session('A')))
  assert.equal((await store().load()).activeTabId, 'A')
  files.set(io.file, JSON.stringify(session('B')))
  files.set(io.file + '.tmp', '{"version":')
  assert.equal((await store().load()).activeTabId, 'B')
})

test('a failed write cannot requeue an obsolete snapshot behind a newer flush', async () => {
  const { io, store, files } = disk(),
    s = store()
  await s.load()
  const gate = Promise.withResolvers(),
    original = io.fs.rename
  io.fs.rename = async () => {
    io.fs.rename = original
    await gate.promise
    throw Error('disk full')
  }
  s.scheduleSave(() => session('A'))
  const a = s.flush()
  await turn()
  s.scheduleSave(() => session('B'))
  const b = s.flush()
  gate.resolve()
  await Promise.all([a, b])
  await s.dispose(Promise.resolve())
  assert.equal(JSON.parse(files.get(io.file)).activeTabId, 'B')
})

test('a later invalid load revokes write access even if the same store previously wrote successfully', async () => {
  const { io, store, files } = disk(),
    s = store()
  await s.load()
  files.set(io.file, '{"version":99}')
  await s.load()
  s.scheduleSave(() => session('X'))
  await s.flush()
  assert.equal(files.get(io.file), '{"version":99}')
})

test('after interruption both committed and uncommitted edits survive restart and a second failed write', async () => {
  const { io, store, files } = disk(),
    s = store(),
    a = session('A'),
    b = session('A')
  Object.assign(a.tabs[0], { draftBody: 'old', savedBody: 'saved' })
  Object.assign(b.tabs[0], { draftBody: '', savedBody: 'saved' })
  files.set(io.file, JSON.stringify(a))
  files.set(io.file + '.tmp', JSON.stringify(b))
  const result = await s.load()
  assert.equal(result.tabs[0].draftBody, 'old')
  assert.equal(result.recovery[0].draftBody, '')
  const original = io.fs.writeFile
  io.fs.writeFile = (path, data) => original(path, data.slice(0, 3))
  s.scheduleSave(() => result)
  await s.flush()
  assert.ok([...files.values()].some(value => value.includes('"draftBody":""')))
  assert.deepEqual(JSON.parse(files.get(io.file)), a)
})
