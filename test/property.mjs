import test from 'node:test'
import assert from 'node:assert/strict'
import * as fc from 'fast-check'
import { Tabs, clampSelection, dirty } from '../src/tabs.ts'
import { parseSession } from '../src/session-store.ts'
import { readConfig } from '../src/tab-manager.ts'
import { host, distribution, ids, turn } from './host.mjs'

const defaults = readConfig({ config: { get() {} } })
const seed = 0x6501
const text = fc.oneof(
  fc.string({ unit: 'grapheme' }),
  fc
    .array(fc.integer({ min: 0, max: 65535 }), { maxLength: 80 })
    .map(a => String.fromCharCode(...a)),
  fc.constantFrom(
    '',
    '\ud800',
    '\udfff',
    '中文',
    'é',
    'e\u0301',
    '日本語',
    '📝',
    '## heading\n- [x] hello\n'
  )
)
const entry = {
  noteId: 'A',
  bookId: 'n',
  title: 'Title',
  viewMode: 'preview',
  savedBody: 'saved A'
}
const withoutTime = s => ({ ...s, updatedAt: 0 })

test('10,000 encodings at exact byte boundaries, selections and round trips', async () => {
  await fc.assert(
    fc.property(
      text,
      text,
      text,
      fc.integer(),
      fc.integer(),
      fc.integer({ min: -1, max: 1 }),
      fc.boolean(),
      (id, title, body, anchor, head, delta, persist) => {
        const size = Buffer.byteLength(body, 'utf8')
        const config = {
          ...defaults,
          persistDirtyDrafts: persist,
          maxPersistedDraftBytes: size + delta
        }
        const tabs = new Tabs(config),
          note = { ...entry, noteId: `note:${id}`, title }
        tabs.open(note, 1)
        tabs.open(note, 2)
        assert.equal(tabs.tabs.length, 1)
        tabs.edit(note.noteId, body, { anchor, head })
        const eligible = persist && delta >= 0 && body !== note.savedBody
        const serialized = tabs.serialize(),
          tab = serialized.tabs[0]
        assert.equal(tab.draftBody, eligible ? body : undefined)
        assert.equal(tab.savedBody, eligible ? note.savedBody : undefined)
        assert.equal(dirty(tabs.tabs[0]), body !== note.savedBody)
        assert.deepEqual(
          [tab.selection.anchor, tab.selection.head],
          [anchor, head].map(n =>
            n < 0 ? 0 : n > body.length ? body.length : n
          )
        )
        const parsed = parseSession(JSON.stringify(serialized))
        assert.ok(parsed)
        tabs.restore(parsed)
        tabs.restore(parsed)
        assert.deepEqual(withoutTime(tabs.serialize()), withoutTime(serialized))
      }
    ),
    { seed, numRuns: 10000 }
  )
})

test('UTF-8 below, exactly at, and above the default cap; split edits have the same result', () => {
  for (const delta of [-1, 0, 1]) {
    const prefix = '📝日本語中文\ne\u0301é'
    const body =
      prefix + 'a'.repeat(1048576 + delta - Buffer.byteLength(prefix))
    const tabs = new Tabs(defaults)
    tabs.open(entry)
    tabs.edit('A', body, null)
    const expected = tabs.serialize().tabs[0]
    assert.ok(expected.draftBody === (delta <= 0 ? body : undefined))
    tabs.edit('A', prefix, null)
    tabs.edit('A', body, null)
    assert.deepEqual(tabs.serialize().tabs[0], expected)
  }
  assert.deepEqual(clampSelection({ anchor: Infinity, head: NaN }, 7), {
    anchor: 7,
    head: 0
  })
  assert.deepEqual(clampSelection({ anchor: 6.9, head: -1 }, 9), {
    anchor: 6,
    head: 0
  })
})

test('10,000 raw and structured inputs reject bad bodies, duplicate ids and unknown versions', async () => {
  const value = fc.oneof(
    fc.jsonValue(),
    text,
    fc.double(),
    fc.constant(undefined)
  )
  await fc.assert(
    fc.property(value, value, value, text, (version, id, draftBody, noise) => {
      const tab = {
        ...entry,
        noteId: id,
        draftBody,
        lastViewedAt: version,
        selection: { anchor: version, head: 1e100 }
      }
      const session = { version: 1, tabs: [tab], activeTabId: noise }
      const parsed = parseSession(JSON.stringify(session))
      if (typeof draftBody !== 'string' || typeof id !== 'string' || !id.trim())
        assert.equal(parsed, null)
      else {
        const state = new Tabs(defaults)
        state.restore(parsed)
        assert.equal(state.activeTabId, id)
        assert.equal(state.tabs[0].draftBody, draftBody)
      }
      assert.equal(
        parseSession(JSON.stringify({ ...session, closedTabs: [tab] })),
        null
      )
      if (version !== 1)
        assert.equal(parseSession(JSON.stringify({ version, tabs: [] })), null)
      const raw = parseSession(noise)
      if (raw) assert.equal(raw.version, 1)
      const cfg = readConfig({ config: { get: () => version } })
      for (const [key, min] of [
        ['maxTabs', 1],
        ['maxClosedTabs', 0],
        ['maxPersistedDraftBytes', 1024]
      ]) {
        assert.equal(
          cfg[key],
          Number.isSafeInteger(version) ? Math.max(min, version) : defaults[key]
        )
      }
    }),
    { seed, numRuns: 10000 }
  )
})

test('every truncated prefix is rejected; unknown or wrongly typed arrays are not silently discarded', () => {
  const raw = JSON.stringify({
    version: 1,
    tabs: [{ ...entry, draftBody: 'hello 📝' }],
    closedTabs: []
  })
  for (let i = 0; i < raw.length; i++)
    assert.equal(parseSession(raw.slice(0, i)), null)
  for (const key of ['tabs', 'closedTabs', 'recovery'])
    for (const value of [null, {}, false, 1, '', [{}]]) {
      assert.equal(
        parseSession(JSON.stringify({ version: 1, tabs: [], [key]: value })),
        null
      )
    }
})

// Deterministic covering array: enumerate the Cartesian product, keep a row
// only when it witnesses a previously unseen pair, then check every pair.
function coveringArray(axes) {
  const pairs = new Set(),
    rows = []
  function visit(row) {
    if (row.length < axes.length) {
      for (const x of axes[row.length]) visit([...row, x])
      return
    }
    const before = pairs.size
    for (let i = 0; i < row.length; i++)
      for (let j = i + 1; j < row.length; j++)
        pairs.add(JSON.stringify([i, row[i], j, row[j]]))
    if (before !== pairs.size) rows.push(row)
  }
  visit([])
  for (let i = 0; i < axes.length; i++)
    for (let j = i + 1; j < axes.length; j++)
      for (const a of axes[i])
        for (const b of axes[j])
          assert.ok(rows.some(r => r[i] === a && r[j] === b))
  return rows
}

test('packaged adapters: pairwise runtime, mode, limits, startup, persistence, selection, input, file health', async t => {
  const rows = coveringArray([
    ['modern', 'legacy'],
    ['edit', 'preview', 'sideBySide'],
    [1, 3],
    [0, 2],
    [true, false],
    [true, false],
    [false, true],
    ['clean', 'empty', 'exact', 'over'],
    [false, true],
    ['missing', 'corrupt', 'future']
  ])
  t.diagnostic(`${rows.length} rows`)
  for (const [
    kind,
    mode,
    maxTabs,
    maxClosedTabs,
    persistDirtyDrafts,
    restorePreviousSession,
    reverse,
    size,
    late,
    health
  ] of rows) {
    const h = await host(t, kind, {
      maxTabs,
      maxClosedTabs,
      persistDirtyDrafts,
      restorePreviousSession,
      maxPersistedDraftBytes: 1024
    })
    const raw = { corrupt: '{"version":1,', future: '{"version":7,"tabs":[]}' }[
      health
    ]
    if (raw) await h.write(raw)
    const plugin = await distribution(kind)
    if (late) h.open('X')
    const m = await h.start(plugin)
    h.open('A', mode)
    await turn()
    const draft = {
      empty: '',
      exact: '📝'.repeat(256),
      over: '📝'.repeat(256) + 'x'
    }[size]
    if (draft !== undefined)
      h.edit(draft, reverse ? draft.length : 0, reverse ? 0 : draft.length)
    h.open('B')
    h.open('A', mode)
    await turn()
    assert.equal(h.body(), draft ?? 'saved A')
    assert.deepEqual(
      ids(m.getSnapshot().tabs),
      maxTabs === 1 ? ['A'] : late ? ['X', 'A', 'B'] : ['A', 'B']
    )
    if (draft !== undefined)
      assert.equal(
        h.env.getActiveEditor().state.selection.main.anchor,
        reverse ? draft.length : 0
      )
    await h.stop(plugin)
    assert.equal(h.count(), 0)
    if (raw) assert.equal(await h.env.fs.readFile(h.file, 'utf8'), raw)
    else if (!restorePreviousSession)
      await assert.rejects(h.read(), { code: 'ENOENT' })
    else {
      const saved = await h.read(),
        a = saved.tabs.find(t => t.noteId === 'A')
      assert.equal(
        a.draftBody,
        persistDirtyDrafts && size !== 'over' ? draft : undefined
      )
      assert.equal(a.viewMode, mode)
      assert.ok(saved.closedTabs.length <= maxClosedTabs)
      if (!persistDirtyDrafts)
        assert.doesNotMatch(JSON.stringify(saved), /draftBody|savedBody/)
    }
  }
})
