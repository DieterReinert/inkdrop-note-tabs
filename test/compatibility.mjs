import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { host, ids, distribution, original, turn } from './host.mjs'

const bindings = {
  'ctrl-tab': 'note-tabs:open-next-tab',
  'ctrl-shift-tab': 'note-tabs:open-prev-tab',
  'ctrl-shift-t': 'note-tabs:reopen-closed-tab',
  'ctrl-shift-w': 'note-tabs:close-current-tab'
}
test('published keymap and menu still invoke the same commands', async () => {
  const resource = async dir =>
    JSON.parse(await readFile(`${dir}/note-tabs.json`, 'utf8'))
  assert.deepEqual(await resource('keymaps'), { body: bindings })
  assert.deepEqual(
    (await resource('menus')).menu[0].submenu.map(item => item.command),
    Object.values(bindings)
  )
})

export async function characterize(h, plugin) {
  const m = await h.start(plugin)
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(plugin.config).map(([k, v]) => [k, v.default])
    ),
    {
      maxTabs: 12,
      maxClosedTabs: 10,
      restorePreviousSession: true,
      persistDirtyDrafts: true,
      maxPersistedDraftBytes: 1048576
    }
  )
  assert.deepEqual(
    [...h.commands.keys()].sort(),
    [
      ...Object.values(bindings),
      'note-tabs:activate-tab',
      'note-tabs:close-tab'
    ].sort()
  )
  for (const [name, cmd] of h.commands)
    assert.equal(
      !!cmd.hiddenInCommandPalette,
      !Object.values(bindings).includes(name)
    )
  const trace = []
  const check = async (order, active) => {
    await turn()
    const snap = m.getSnapshot()
    assert.deepEqual(ids(snap.tabs), order.split(''))
    assert.equal(snap.activeTabId, active)
    trace.push([
      order,
      active,
      snap.canReopenClosedTab,
      snap.tabs.map(t => t.draftBody)
    ])
  }
  h.open('A', 'sideBySide')
  h.open('B', 'preview')
  h.open('C')
  h.open('C')
  await check('ABC', 'C')
  h.command('open-next-tab')
  await check('ABC', 'A')
  h.command('open-prev-tab')
  await check('ABC', 'C')
  h.command('close-tab', 'B')
  await check('AC', 'C')
  h.command('reopen-closed-tab')
  await check('ACB', 'B')
  h.command('close-current-tab')
  await check('AC', 'C')
  h.command('activate-tab', 'A')
  await check('AC', 'A')
  h.edit('日本語\n🍋', 5, 1)
  await check('AC', 'A')
  await h.stop(plugin)
  const session = await h.read()
  assert.equal(session.version, 1)
  assert.deepEqual(ids(session.closedTabs), ['B'])
  assert.equal(session.closedTabs[0].viewMode, 'preview')
  assert.equal(session.tabs[0].draftBody, '日本語\n🍋')
  assert.equal(session.tabs[0].savedBody, 'saved A')
  assert.deepEqual(session.tabs[0].selection, { anchor: 5, head: 1 })
  assert.equal(session.tabs[0].viewMode, 'sideBySide')
  assert.equal(h.count(), 0)
  return {
    trace,
    opens: h.calls.filter(([c]) => c === 'core:open-note'),
    session
  }
}

test('0.1.0 characterization and differential upgrade/downgrade', async t => {
  const base = await original(t)
  const h = await host(t, 'original')
  const expected = await characterize(h, base)
  const normalize = value =>
    JSON.parse(
      JSON.stringify(value, (k, v) =>
        ['updatedAt', 'lastViewedAt'].includes(k) ? 0 : v
      )
    )
  if (process.env.BASELINE_ONLY) return
  for (const kind of ['legacy', 'modern']) {
    const actual = await characterize(
      await host(t, kind),
      await distribution(kind)
    )
    assert.deepEqual(normalize(actual), normalize(expected))
  }
  let draft = '日本語\n🍋'
  for (const kind of [
    'modern',
    'legacy',
    'modern',
    'modern',
    'legacy',
    'original'
  ]) {
    const target = await host(t, kind, {}, h.env.userDataPath)
    const plugin = kind === 'original' ? base : await distribution(kind)
    const m = await target.start(plugin)
    assert.deepEqual(ids(m.getSnapshot().tabs), ['A', 'C'])
    assert.equal(target.body(), draft)
    draft += '!'
    target.edit(draft, 5, 1)
    await target.stop(plugin)
    const next = await target.read()
    assert.equal(next.tabs[0].draftBody, draft)
    assert.deepEqual(ids(next.closedTabs), ['B'])
  }
})

test('released mixed v1 file survives both upgrades and repeated downgrades', async t => {
  const golden = JSON.parse(await readFile('test/fixtures/0.1.0.json', 'utf8'))
  for (const first of ['modern', 'legacy']) {
    const root = await host(t, first)
    await root.write(golden)
    for (const kind of [first, 'legacy', 'modern', 'modern', 'legacy']) {
      const h = await host(t, kind, {}, root.env.userDataPath),
        p = await distribution(kind)
      const m = await h.start(p)
      assert.equal(m.getSnapshot().activeTabId, 'C')
      assert.deepEqual(
        m.getSnapshot().tabs.map(t => t.draftBody),
        ['', '中文\n🍋', null]
      )
      await h.stop(p)
      assert.deepEqual(await h.read(), golden)
    }
  }
})

test('interrupt real file writes, restart through the opposite adapter and preserve every complete draft', async t => {
  for (const stage of [
    'debounce',
    'before',
    'partial',
    'pending',
    'committed'
  ]) {
    const h = await host(t, 'legacy'),
      p = await distribution('legacy')
    await h.write(await readFile('test/fixtures/0.1.0.json', 'utf8'))
    const child = spawnSync(
      process.execPath,
      ['test/interrupt.mjs', h.env.userDataPath, stage],
      { timeout: 15000 }
    )
    assert.equal(child.status, 67, child.stderr.toString())
    const m = await h.start(p)
    assert.equal(m.getSnapshot().activeTabId, stage === 'committed' ? 'X' : 'C')
    assert.equal(m.getSnapshot().tabs[0].draftBody, '')
    await h.stop(p)
    const result = await h.read()
    if (stage === 'pending')
      assert.equal(result.recovery[0].draftBody, 'in flight')
    if (stage === 'committed')
      assert.equal(result.tabs.at(-1).draftBody, 'in flight')
    if (stage === 'partial')
      assert.equal((await readFile(h.file + '.tmp')).length, 11)
  }
})
