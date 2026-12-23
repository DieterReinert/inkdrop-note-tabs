import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import test from 'node:test'
import * as fc from 'fast-check'
import { Tabs } from '../src/tabs.ts'
import { distribution, host, ids, note, turn } from './host.mjs'

const config = fc.record({
  maxTabs: fc.integer({ min: 1, max: 5 }),
  maxClosedTabs: fc.integer({ min: 0, max: 4 }),
  maxPersistedDraftBytes: fc.constantFrom(1024, 1025, 4096),
  persistDirtyDrafts: fc.boolean(),
  restorePreviousSession: fc.boolean()
})

// Symbolic targets keep commands useful after shrinking. Missing targets are
// intentional: closing twice, stale saves and editor events must be harmless.
const id = fc.constantFrom('a', 'b', 'c', 'd', 'e', 'f')
const target = fc.oneof(
  id,
  fc.constant('active'),
  fc.constantFrom('closed', 'lost')
)
const command = (weight, op, fields = {}) => ({
  weight,
  arbitrary: fc.record({ op: fc.constant(op), ...fields })
})
const commands = fc.array(
  fc.oneof(
    command(8, 'open', {
      target: fc.oneof(id, target),
      mode: fc.constantFrom('edit', 'preview', 'sideBySide'),
      external: fc.boolean()
    }),
    command(5, 'edit', {
      target: fc.oneof(id, fc.constant('active')),
      text: fc.constantFrom('base', 'new', 'empty', 'limit', 'over'),
      select: fc.boolean()
    }),
    command(3, 'saved', { target, latest: fc.boolean() }),
    command(4, 'close', { target }),
    command(2, 'remove', { target }),
    command(3, 'reopen'),
    command(2, 'relative', { offset: fc.integer({ min: -20, max: 20 }) }),
    command(2, 'configure', { config }),
    command(2, 'restart')
  ),
  { minLength: 1, maxLength: 80, size: 'max' }
)

// One ledger per note. Only IDs move between the strip and the undo stack;
// dirty entries belonging to neither collection must still be recoverable.
function recovery(m) {
  return [...m.notes.values()].filter(
    t => !m.open.includes(t.noteId) && !m.history.includes(t.noteId)
  )
}

function enforceLimits(m) {
  while (m.open.length > m.config.maxTabs) {
    const candidates = m.open.filter(id => id !== m.active)
    const clean = candidates.filter(id => m.notes.get(id).draftBody === null)
    const pool = clean.length ? clean : candidates
    const time = id => m.notes.get(id).lastViewedAt
    const oldest = pool.reduce((a, b) => (time(a) <= time(b) ? a : b))
    m.open = m.open.filter(id => id !== oldest)
    m.history.unshift(oldest)
  }
  m.history = m.history.slice(0, m.config.maxClosedTabs)
  for (const t of recovery(m)) {
    if (t.draftBody === null) m.notes.delete(t.noteId)
  }
}

const kib = '📝'.repeat(256)

function persisted(m, { savedBody, draftBody, ...metadata }) {
  if (
    m.config.persistDirtyDrafts &&
    draftBody !== null &&
    Buffer.byteLength(draftBody) <= m.config.maxPersistedDraftBytes
  ) {
    return { ...metadata, savedBody, draftBody }
  }
  return metadata
}

function byId(a, b) {
  return a.noteId.localeCompare(b.noteId)
}

function check(m, real) {
  const tabs = m.open.map(id => m.notes.get(id))
  const closed = m.history.map(id => m.notes.get(id))
  const extra = recovery(m).sort(byId)
  const session = real.serialize()
  assert.deepEqual(real.config, { ...m.config })
  assert.equal(real.activeTabId, m.active)
  assert.deepEqual(real.tabs, tabs)
  assert.deepEqual(real.closedTabs, closed)
  assert.deepEqual([...real.recovery].sort(byId), extra)

  const encode = t => persisted(m, t)
  assert.equal(session.version, 1)
  assert.ok(Number.isFinite(session.updatedAt))
  assert.equal(session.activeTabId, m.active)
  assert.deepEqual(session.tabs, tabs.map(encode))
  assert.deepEqual(session.closedTabs, closed.map(encode))
  assert.deepEqual(
    [...(session.recovery ?? [])].sort(byId),
    extra.map(encode).filter(t => t.draftBody !== undefined)
  )
}

function step(m, real, cmd, now) {
  const targets = {
    active: m.active,
    closed: m.history[0],
    lost: recovery(m)[0]?.noteId
  }
  const fallback = cmd.op === 'open' ? 'a' : 'missing'
  const id =
    cmd.target in targets ? (targets[cmd.target] ?? fallback) : cmd.target
  const tab = m.notes.get(id)
  switch (cmd.op) {
    case 'open': {
      // A new store snapshot explicitly recreates a previously deleted ID.
      // Divergent external updates to dirty notes belong to integration tests.
      const savedBody =
        cmd.external && tab?.draftBody == null
          ? `external ${now}`
          : (tab?.savedBody ?? `original ${id}`)
      const note = {
        noteId: id,
        title: `Title ${now}`,
        bookId: now % 2 ? `book:${now}` : null,
        savedBody,
        viewMode: cmd.mode
      }
      real.open({ ...note }, now)
      m.notes.set(id, {
        ...note,
        // Refreshing metadata is not a new activation.
        lastViewedAt: id === m.active ? tab.lastViewedAt : now,
        selection: tab?.selection ?? null,
        draftBody: tab?.draftBody ?? null
      })
      if (!m.open.includes(id)) m.open.push(id)
      m.history = m.history.filter(other => other !== id)
      m.active = id
      break
    }
    case 'edit': {
      const body = {
        base: tab?.savedBody ?? '',
        new: `revision ${now}`,
        empty: '',
        limit: kib,
        over: kib + '!'
      }[cmd.text]
      const selection = cmd.select ? { anchor: body.length, head: 0 } : null
      real.edit(id, body, selection && { ...selection })
      if (m.open.includes(id)) {
        tab.draftBody = body === tab.savedBody ? null : body
        tab.selection = selection
      }
      break
    }
    case 'saved': {
      const body = cmd.latest ? (tab?.draftBody ?? '') : `older revision ${now}`
      real.saved(id, body)
      // An archived recovery copy keeps its original base until its own
      // draft is acknowledged. Open and undoable tabs track every save.
      if (m.open.includes(id) || m.history.includes(id)) tab.savedBody = body
      if (tab?.draftBody === body) tab.draftBody = null
      break
    }
    case 'remove':
    case 'close': {
      real[cmd.op](id)
      if (cmd.op === 'remove') m.history = m.history.filter(i => i !== id)
      const index = m.open.indexOf(id)
      if (index < 0) break
      if (cmd.op === 'close') m.history.unshift(id)
      if (m.active === id) {
        m.active = m.open[index + 1] ?? m.open[index - 1] ?? null
      }
      m.open.splice(index, 1)
      break
    }
    case 'reopen': {
      real.reopen(now)
      if (m.history.length) {
        m.active = m.history.shift()
        m.notes.get(m.active).lastViewedAt = now
        m.open.push(m.active)
      }
      break
    }
    case 'relative': {
      const n = m.open.length
      const pos = m.open.indexOf(m.active) + cmd.offset
      assert.equal(
        real.relative(cmd.offset),
        n < 2 ? null : m.open[((pos % n) + n) % n]
      )
      break
    }
    case 'configure':
      real.configure({ ...cmd.config })
      m.config = cmd.config
      break
    case 'restart': {
      const disk = JSON.parse(JSON.stringify(real.serialize()))
      real = new Tabs({ ...m.config })
      real.restore(disk)
      // Clean notes have no persisted body. Ineligible drafts lose their
      // bodies, not their positions, selections, or modes in the strip/history.
      for (const tab of m.notes.values()) {
        if (persisted(m, tab).draftBody === undefined) {
          tab.savedBody = ''
          tab.draftBody = null
        }
      }
      break
    }
  }
  enforceLimits(m)
  check(m, real)
  return real
}

test('seeded command sequences match the note ledger after every step', async t => {
  const seed = 0x74616273
  let runs = 0
  let steps = 0
  await fc.assert(
    fc.property(config, commands, (config, actions) => {
      const m = {
        config,
        notes: new Map(),
        open: [],
        history: [],
        active: null
      }
      let real = new Tabs({ ...config })
      check(m, real)
      let now = 0
      for (const action of actions) real = step(m, real, action, ++now)
      runs++
      steps += actions.length
    }),
    { seed, numRuns: 3000 }
  )
  t.diagnostic(`${runs} sequences, ${steps} commands, seed ${seed}`)
})

// Exercise the whole lifecycle independently of the eviction model above.
// Three notes fit in both lists. Keep saved values separate from live edits.
test('reloads, host saves and repeated activation agree with the visible document ledger', async t => {
  const seed = 65010
  const plugin = await distribution('modern')
  const sequence = fc.array(
    fc.constantFrom(
      'A',
      'B',
      'C',
      'edit',
      'clear',
      'save',
      'close',
      'undo',
      'next',
      'previous',
      'activate',
      'reload',
      'quit',
      'privacy'
    ),
    { minLength: 1, maxLength: 48, size: 'max' }
  )
  let steps = 0
  await fc.assert(
    fc.asyncProperty(sequence, async actions => {
      const h = await host(t, 'modern', {}, '/synthetic')
      const files = new Map()
      h.env.fs = {
        async mkdir() {},
        async readFile(key) {
          if (!files.has(key)) throw Object.assign(Error(), { code: 'ENOENT' })
          return files.get(key)
        },
        async writeFile(key, value) {
          files.set(key, value)
        },
        async rename(from, to) {
          files.set(to, files.get(from))
          files.delete(from)
        }
      }
      const saved = new Map(['A', 'B', 'C'].map(id => [id, note(id).body]))
      const edits = new Map(),
        open = [],
        closed = []
      const select = h.open
      h.open = (id, mode) => select(id, mode, { body: saved.get(id) })
      let active = null,
        persist = true
      const start = async () => {
        await h.start(plugin)
        assert.equal(h.commands.size, 6)
      }
      const stop = async () => {
        await plugin.deactivate()
        assert.equal(h.count(), 0)
        const disk = JSON.parse(files.get(h.file))
        assert.equal(disk.activeTabId, active)
        assert.deepEqual(ids(disk.tabs), open)
        assert.deepEqual(ids(disk.closedTabs), closed)
        for (const row of [...disk.tabs, ...disk.closedTabs]) {
          assert.equal(
            row.draftBody,
            persist ? edits.get(row.noteId) : undefined
          )
          if (!persist) assert.ok(!('savedBody' in row))
        }
        if (!persist) edits.clear()
        h.open(null)
      }
      await start()
      try {
        for (const action of actions) {
          steps++
          if (saved.has(action)) {
            if (active !== action) h.open(action)
            if (!open.includes(action)) open.push(action)
            if (closed.includes(action))
              closed.splice(closed.indexOf(action), 1)
            active = action
          } else if (action === 'activate') plugin.activate(h.env)
          else if (action === 'quit' || action === 'reload') {
            if (action === 'quit') h.emit('quit')
            await stop()
            await start()
          } else if (action === 'privacy')
            h.configure('persistDirtyDrafts', (persist = !persist))
          else if (action === 'undo') {
            h.command('reopen-closed-tab')
            if (closed.length) {
              active = closed.shift()
              open.push(active)
            }
          } else if (active) {
            const i = open.indexOf(active)
            if (action === 'close') {
              h.command('close-current-tab')
              closed.unshift(active)
              open.splice(i, 1)
              active = open[Math.min(i, open.length - 1)] ?? null
            } else if (action === 'next' || action === 'previous') {
              h.command(action === 'next' ? 'open-next-tab' : 'open-prev-tab')
              active =
                open[
                  (i + (action === 'next' ? 1 : -1) + open.length) % open.length
                ]
            } else if (action === 'save') {
              const body = edits.get(active) ?? saved.get(active)
              h.state.editingNote.body = body
              h.state.editor.savingNoteId = active
              h.emit('store')
              saved.set(active, body)
              edits.delete(active)
              h.state.editor.savingNoteId = null
              h.emit('store')
            } else {
              const body = action === 'clear' ? '' : `edit ${active}`
              h.edit(body)
              if (body === saved.get(active)) edits.delete(active)
              else edits.set(active, body)
            }
          }
          await turn()
          const actual = plugin.manager.getSnapshot()
          assert.deepEqual(ids(actual.tabs), open)
          assert.equal(actual.activeTabId, active)
          assert.equal(actual.canReopenClosedTab, !!closed.length)
          assert.equal(h.state.editingNote?._id ?? null, active)
          for (const tab of actual.tabs)
            assert.equal(tab.draftBody, edits.get(tab.noteId) ?? null)
          if (active)
            assert.equal(h.body(), edits.get(active) ?? saved.get(active))
        }
        await stop()
        assert.deepEqual(h.messages, [])
      } finally {
        await plugin.deactivate()
      }
    }),
    { seed, numRuns: 1000 }
  )
  t.diagnostic(`1000 lifecycle sequences, ${steps} commands, seed ${seed}`)
})
