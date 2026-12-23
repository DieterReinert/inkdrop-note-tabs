import assert from 'node:assert/strict'
import test from 'node:test'
import { Tabs } from '../src/tabs.ts'

const ids = ['a', 'b', 'c', 'd', 'e']
const defaults = {
  maxTabs: 6,
  maxClosedTabs: 6,
  maxPersistedDraftBytes: 1024,
  persistDirtyDrafts: true,
  restorePreviousSession: true
}

// Yield prefixes too: e.g. both [b,a] and [b,a,c] are states of {a,b,c}.
function* orders(ids) {
  yield []
  for (const id of ids) {
    for (const rest of orders(ids.filter(other => other !== id))) {
      yield [id, ...rest]
    }
  }
}

function note(noteId) {
  return {
    noteId,
    title: noteId,
    savedBody: '',
    bookId: null,
    viewMode: 'edit'
  }
}

function tab(id, dirty = false) {
  return {
    ...note(id),
    lastViewedAt: id.charCodeAt(0),
    draftBody: dirty ? `draft ${id}` : null,
    selection: dirty ? { anchor: 1, head: 0 } : null
  }
}

function session(tabs, activeTabId, closed = []) {
  const encode = ({ draftBody, savedBody, ...metadata }) =>
    draftBody === null ? metadata : { ...metadata, savedBody, draftBody }
  return {
    version: 1,
    updatedAt: 1000,
    activeTabId,
    tabs: tabs.map(encode),
    closedTabs: closed.map(encode)
  }
}

function check(real, tabs, active, closed = [], recovery = []) {
  assert.equal(real.activeTabId, active)
  assert.deepEqual(real.tabs, tabs)
  assert.deepEqual(real.closedTabs, closed)
  const byId = (a, b) => a.noteId.localeCompare(b.noteId)
  assert.deepEqual([...real.recovery].sort(byId), [...recovery].sort(byId))
}

test('all ordered subsets of five notes, every active position and target', t => {
  const states = [0, 0, 0, 0, 0, 0]
  let transitions = 0
  for (const order of orders(ids)) {
    const tabs = order.map(id => tab(id))
    for (const active of order.length ? order : [null]) {
      states[order.length]++
      const real = new Tabs({ ...defaults })
      const reset = () => real.restore(session(tabs, active))
      let now = 1000
      reset()
      check(real, tabs, active)
      real.reopen(++now)
      check(real, tabs, active)
      transitions++

      const i = order.indexOf(active)
      // 'f' is absent even in the five-tab states.
      for (const id of [...ids, 'f']) {
        const index = order.indexOf(id)
        const remaining = tabs.filter(t => t.noteId !== id)
        const next =
          id === active ? (order[i + 1] ?? order[i - 1] ?? null) : active

        reset()
        real.open(note(id), ++now)
        const visited = { ...tab(id), lastViewedAt: now }
        const selected = tabs.map(t =>
          t.noteId === id && id !== active ? visited : t
        )
        if (index < 0) selected.push(visited)
        check(real, selected, id)

        reset()
        real.remove(id)
        check(real, remaining, next)

        reset()
        real.close(id)
        check(real, remaining, next, index < 0 ? [] : [tabs[index]])
        real.reopen(++now)
        if (index < 0) check(real, tabs, active)
        else check(real, [...remaining, { ...visited, lastViewedAt: now }], id)
        transitions += 4

        reset()
        real.edit(id, `draft ${id}`, { anchor: 1, head: 0 })
        const edited = tabs.map(t => (t.noteId === id ? tab(id, true) : t))
        check(real, edited, active)
        real.saved(id, `draft ${id}`)
        const saved = edited.map(t =>
          t.noteId === id
            ? { ...t, savedBody: t.draftBody, draftBody: null }
            : t
        )
        check(real, saved, active)
        transitions += 2
      }
    }
  }
  assert.deepEqual(states, [1, 5, 40, 180, 480, 600])
  t.diagnostic(
    `${states.reduce((a, b) => a + b)} ordered/active states, ${transitions} transitions`
  )
})

test('relative wraps in either direction without activation, even after multiple laps', t => {
  let queries = 0
  for (const order of orders(ids)) {
    const tabs = order.map(id => tab(id))
    for (const active of order.length ? order : [null]) {
      const real = new Tabs({ ...defaults })
      real.restore(session(tabs, active))
      const i = order.indexOf(active)
      const ring = [...order.slice(i), ...order.slice(0, i)]
      for (let offset = -20; offset <= 20; offset++) {
        const target = ring.length < 2 ? null : ring.at(offset % ring.length)
        assert.equal(real.relative(offset), target)
        check(real, tabs, active)
        queries++
      }
    }
  }
  t.diagnostic(`${queries} relative queries`)
})

// Rank survivors, independently of eviction order. Newer dirty notes win;
// at equal times later positions survive. The losers already have undo order.
function bounded(tabs, active, closed, config, recovery = []) {
  const rank = t => Number(t.draftBody !== null)
  const others = tabs.filter(t => t.noteId !== active).reverse()
  others.sort((a, b) => rank(b) - rank(a) || b.lastViewedAt - a.lastViewedAt)
  const losers = others.slice(config.maxTabs - 1)
  const undo = [...losers, ...closed]
  const overflow = undo
    .slice(config.maxClosedTabs)
    .filter(t => t.draftBody !== null)
  return {
    tabs: tabs.filter(t => !losers.includes(t)),
    active,
    closed: undo.slice(0, config.maxClosedTabs),
    recovery: [...recovery, ...overflow]
  }
}

function* smallStates() {
  for (const order of orders(['a', 'b', 'c'])) {
    for (let mask = 0; mask < 2 ** order.length; mask++) {
      const all = order.map((id, i) => tab(id, mask & (1 << i)))
      for (let split = 0; split <= all.length; split++) {
        const tabs = all.slice(0, split)
        const closed = all.slice(split)
        for (const active of split ? order.slice(0, split) : [null]) {
          yield { tabs, active, closed }
        }
      }
    }
  }
}

test('every three-note dirty mask, history split and pair of limits', t => {
  let states = 0
  let cases = 0
  for (const { tabs, active, closed } of smallStates()) {
    states++
    for (const maxTabs of [1, 2, 3]) {
      for (const maxClosedTabs of [0, 1, 2, 3]) {
        const config = { ...defaults, maxTabs, maxClosedTabs }
        const expected = bounded(tabs, active, closed, config)
        const real = new Tabs({ ...defaults })
        const verify = ({ tabs, active, closed, recovery }) =>
          check(real, tabs, active, closed, recovery)
        real.restore(session(tabs, active, closed))
        real.configure({ ...config })
        verify(expected)

        const fresh = { ...tab('d'), lastViewedAt: 1001 }
        real.open(note('d'), 1001)
        verify(
          bounded(
            [...expected.tabs, fresh],
            'd',
            expected.closed,
            config,
            expected.recovery
          )
        )

        // Restore must replace live state, not merge with the preceding open.
        real.restore(session(tabs, active, closed))
        verify(expected)
        real.reopen(1002)
        const [top, ...rest] = expected.closed
        if (top) {
          const reopened = { ...top, lastViewedAt: 1002 }
          verify(
            bounded(
              [...expected.tabs, reopened],
              top.noteId,
              rest,
              config,
              expected.recovery
            )
          )
        } else verify(expected)
        cases++
      }
    }
  }
  assert.equal(states, 445)
  t.diagnostic(
    `${states} dirty/history states, ${cases} limit combinations, ${cases * 4} transitions`
  )
})

test('ties evict from the left within each cleanliness class', () => {
  const real = new Tabs({ ...defaults, maxTabs: 2 })
  const tabs = ['e', 'd', 'c', 'b', 'a'].map((id, i) => ({
    ...tab(id, i % 2 === 1),
    lastViewedAt: 1
  }))
  real.restore(session(tabs, 'c'))
  const [e, d, c, b, a] = tabs
  check(real, [c, b], 'c', [d, a, e])
})
