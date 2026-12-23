import assert from 'node:assert/strict'
import { rm, stat } from 'node:fs/promises'
import test from 'node:test'
import { distribution, host, ids, original, turn } from './host.mjs'

const kib = ('x'.repeat(127) + '\n').repeat(8)
const scenarios = [1, 10, 25, 50, 100, 250].map(n => [n, 1])
for (const size of [100, 1024, 5120]) scenarios.push([10, size])

function stats(samples) {
  samples.sort((a, b) => a - b)
  const mid = samples.length / 2
  const median = (samples[mid - 1] + samples[mid]) / 2
  return `${median.toFixed(4)}/${samples[Math.ceil(samples.length * 0.95) - 1].toFixed(4)}`
}

async function benchmark(t, plugin, kind, n, size) {
  const h = await host(t, kind, { maxTabs: n })
  const body = kib.repeat(size)
  const draft = '!' + body.slice(1)
  // Command-driven opens (including restart) must load the same saved text.
  const open = h.open
  h.open = (id, mode) => open(id, mode, { body: id === 'target' ? body : kib })
  const samples = {}
  for (let round = 0; round <= 20; round++) {
    const time = async (key, run) => {
      const start = performance.now()
      const result = await run()
      if (round) (samples[key] ??= []).push(performance.now() - start)
      return result
    }
    await rm(h.file, { force: true })
    const m = await time('activate', () => h.start(plugin))
    for (let i = 1; i < n; i++) h.open(`note:${i}`)
    await turn()
    await time('open', () => h.open('target'))
    assert.equal(m.getSnapshot().tabs.length, n)
    if (n > 1) {
      h.command('open-next-tab')
      await turn()
      assert.equal(m.getSnapshot().activeTabId, 'note:1')
      await time('switch', () => h.command('open-prev-tab'))
    }
    await turn()
    assert.equal(m.getSnapshot().activeTabId, 'target')
    const view = h.env.getActiveEditor()
    await time('cursor', () => view.dispatch({ selection: { anchor: 1 } }))
    await time('edit', () =>
      view.dispatch({
        changes: { from: 0, to: 1, insert: '!' },
        userEvent: 'input.type'
      })
    )
    await time('close', () => h.command('close-current-tab'))
    assert.equal(m.getSnapshot().tabs.length, n - 1)
    await time('reopen', () => h.command('reopen-closed-tab'))
    await turn()
    assert.ok(h.body() === draft, 'reopen lost draft')
    // Flush includes real serialization, writing to the temporary file and teardown.
    await time('flush', () => h.stop(plugin))
    assert.equal(h.count(), 0)
    h.open(null)
    const session = await h.read()
    assert.equal(session.tabs.length, n)
    assert.equal(session.activeTabId, 'target')
    const eligible = size <= 1024
    assert.ok(session.tabs.at(-1).draftBody === (eligible ? draft : undefined))
    await time('stringify', () => JSON.stringify(session))
    const restored = await time('restore', () => h.start(plugin))
    assert.deepEqual(ids(restored.getSnapshot().tabs), ids(session.tabs))
    assert.ok(
      h.body() === (eligible ? draft : body),
      'unexpected restored text'
    )
    await h.stop(plugin)
    assert.equal(h.count(), 0)
    h.open(null)
    h.calls.length = 0
  }
  const times = Object.entries(samples).map(
    ([op, values]) => `${op}=${stats(values)}`
  )
  t.diagnostic(
    `${n} tabs, ${size} KiB target, ${(await stat(h.file)).size} B session: ${times.join(' ')}`
  )
}

async function churn(t, plugin, kind) {
  const h = await host(t, kind, { maxTabs: 13, maxClosedTabs: 10 })
  const m = await h.start(plugin)
  const notes = Array.from({ length: 12 }, (_, i) => `note:${i}`)
  for (const id of notes) h.open(id)
  await turn()
  h.calls.length = 0
  const live = h.count()
  const heap = () => {
    global.gc()
    return Math.round(process.memoryUsage().heapUsed / 1024)
  }
  const before = heap()
  t.diagnostic(
    `live=${live} commands=${h.commands.size} extensions=${h.extensions.size} heap=${before} KiB`
  )
  for (const op of ['switch', 'open/close']) {
    const times = []
    const begin = performance.now()
    for (let i = 0; i < 10_000; i++) {
      const start = performance.now()
      if (op === 'switch') h.command('open-next-tab')
      else {
        h.open(`temporary:${i}`)
        h.command('close-current-tab')
      }
      await turn()
      times.push(performance.now() - start)
      assert.equal(
        m.getSnapshot().activeTabId,
        op === 'switch' ? notes[i % notes.length] : notes.at(-1)
      )
      h.calls.length = 0 // Host instrumentation must not retain dispatch history.
    }
    const elapsed = performance.now() - begin
    assert.deepEqual(ids(m.getSnapshot().tabs), notes)
    assert.equal(h.count(), live)
    const timing = stats(times)
    times.length = 0
    t.diagnostic(
      `10000 ${op} (incl. turn)=${timing} total=${elapsed.toFixed(1)} ms heap=${heap()} KiB`
    )
  }
  await h.stop(plugin)
  assert.equal(h.count(), 0)
  assert.equal((await h.read()).closedTabs.length, 10)
}

for (const kind of process.env.BASELINE_ONLY
  ? ['original']
  : ['original', 'modern', 'legacy']) {
  test(`${kind}: host timings and bounded churn`, async t => {
    const plugin =
      kind === 'original' ? await original(t) : await distribution(kind)
    t.diagnostic(
      'Median/p95 ms, 1 warmup + 20 trials; 1 KiB neighbors. 5 MiB drafts exceed the default limit.'
    )
    for (const [n, size] of scenarios) await benchmark(t, plugin, kind, n, size)
    await churn(t, plugin, kind)
  })
}
