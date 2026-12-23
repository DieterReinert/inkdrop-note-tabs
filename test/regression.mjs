import test from 'node:test'
import assert from 'node:assert/strict'
import { host, ids, distribution, original, turn } from './host.mjs'

const cases = {
  'one tab protects incoming note': [
    { maxTabs: 1 },
    async (h, m) => {
      h.open('A')
      h.edit('x')
      h.open('B')
      assert.deepEqual(ids(m.getSnapshot().tabs), ['B'])
      h.command('reopen-closed-tab')
      await turn()
      assert.equal(h.body(), 'x')
    }
  ],
  'zero history stays empty': [
    { maxClosedTabs: 0 },
    async (h, m) => {
      h.open('A')
      h.command('close-current-tab')
      assert.equal(m.getSnapshot().canReopenClosedTab, false)
    }
  ],
  'immutable render snapshots': [
    {},
    async (h, m) => {
      h.open('A')
      const before = m.getSnapshot()
      h.edit('x')
      h.open('B')
      assert.deepEqual(ids(before.tabs), ['A'])
      assert.equal(before.tabs[0].draftBody, null)
    }
  ],
  'edit echoed by Redux is not a completed save': [
    {},
    async (h, m) => {
      h.open('A')
      h.edit('')
      h.state.editingNote.body = ''
      h.state.editor.changed = true
      h.emit('store')
      assert.equal(m.getSnapshot().tabs[0].draftBody, '')
    }
  ],
  'stale editor must not write over the tab selected on close': [
    {},
    async (h, m) => {
      h.open('A')
      h.open('B')
      h.edit('dirty B')
      h.delay = true
      h.command('close-current-tab')
      h.edit('late B')
      assert.equal(m.getSnapshot().tabs[0].draftBody, null)
    }
  ],
  'store-first navigation cannot dispatch into old editor': [
    {},
    async h => {
      h.open('A')
      h.edit('draft A')
      h.open('B')
      h.select('A')
      await turn()
      assert.equal(h.body(), 'saved B')
    }
  ],
  'config limits apply immediately': [
    {},
    async (h, m) => {
      h.open('A')
      h.open('B')
      h.configure('maxTabs', 1)
      assert.deepEqual(ids(m.getSnapshot().tabs), ['B'])
    }
  ],
  'refresh all three main layouts on late activation': [
    {},
    async h => {
      assert.deepEqual(new Set(h.updates), new Set(h.layouts.keys()))
    }
  ],
  'activation is idempotent': [
    {},
    async (h, m, p) => {
      const count = h.count()
      p.activate(h.env)
      assert.equal(h.count(), count)
    }
  ],
  'closed-only session can reopen': [
    {},
    async (h, m) => {
      assert.equal(m.getSnapshot().canReopenClosedTab, true)
    },
    { version: 1, tabs: [], closedTabs: [{ noteId: 'A' }] }
  ],
  'restore protects stored active id before trimming': [
    { maxTabs: 1 },
    async (h, m) => {
      assert.equal(m.getSnapshot().activeTabId, 'A')
    },
    {
      version: 1,
      activeTabId: 'A',
      tabs: [
        { noteId: 'A', lastViewedAt: 1 },
        { noteId: 'B', lastViewedAt: 2 }
      ],
      closedTabs: []
    }
  ]
}
for (const kind of process.env.REPRO_ORIGINAL
  ? ['original']
  : ['modern', 'legacy']) {
  for (const [name, [config, run, fixture]] of Object.entries(cases))
    test(`${kind}: ${name}`, async t => {
      const h = await host(t, kind, { ...config })
      if (fixture) await h.write(fixture)
      const p =
        kind === 'original' ? await original(t) : await distribution(kind)
      const m = await h.start(p)
      try {
        await run(h, m, p)
      } finally {
        await h.stop(p)
      }
      assert.equal(h.count(), 0)
    })
}
