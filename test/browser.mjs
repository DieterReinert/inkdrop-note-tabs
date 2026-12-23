import assert from 'node:assert/strict'
import test from 'node:test'
import { launch, screenshot } from './browser/page.mjs'

const tab = (page, name) => page.getByRole('tab', { name })
const button = (page, name) => page.getByRole('button', { name })
const dirty = (page, name) =>
  tab(page, name).locator('.editor-header-note-tabs__dirty-dot')

async function edit(page, body, anchor = 0, head = anchor) {
  await page.locator('.cm-content').focus()
  await page.keyboard.press('ControlOrMeta+a')
  if (body) await page.keyboard.insertText(body)
  else await page.keyboard.press('Backspace')
  await page.waitForFunction(
    text => host.state.editor.changed && host.state.editingNote.body === text,
    body
  )
  await page.evaluate(selection => host.view.dispatch({ selection }), {
    anchor,
    head
  })
}

async function restored(page, body, anchor = 0, head = anchor) {
  await page.waitForFunction(
    text => host.view?.state.doc.toString() === text,
    body
  )
  assert.deepEqual(
    await page.evaluate(() => {
      const { anchor, head } = host.view.state.selection.main
      return [anchor, head]
    }),
    [anchor, head]
  )
}

async function active(page, name) {
  await page.getByRole('tab', { name, selected: true }).waitFor()
  assert.equal(await page.getByRole('tab', { selected: true }).count(), 1)
  await page.getByRole('heading', { name }).waitFor()
  await page.locator('.cm-editor').waitFor()
}

test('startup: native module renders one tab strip and one editor', async t => {
  const { page } = await launch(t)
  await active(page, 'Atlas')
  await screenshot(page, 'startup')
  assert.equal(await page.getByRole('tablist').count(), 1)
  assert.equal(await page.getByRole('tab').count(), 1)
  assert.ok(
    await page.evaluate(() =>
      [
        'require',
        'module',
        'exports',
        'Buffer',
        'process',
        '__dirname',
        '__filename',
        'inkdrop',
        'electron'
      ].every(k => !(k in window))
    )
  )
})

test('title changes, duplicate labels and keyboard navigation retain identity', async t => {
  const { page } = await launch(t)
  await edit(page, 'Saved Beacon', 8, 0)
  await page.evaluate(() => host.rename('Beacon'))
  await dirty(page, 'Beacon').waitFor()
  await page.evaluate(() => host.open(1))
  await page.waitForFunction(() => host.state.editingNote._id === 'note:1')
  const duplicate = tab(page, 'Beacon')
  assert.equal(await duplicate.count(), 2)
  await duplicate.last().focus()
  await page.keyboard.press('ArrowLeft')
  assert.ok(await duplicate.first().evaluate(e => document.activeElement === e))
  await page.keyboard.press('Enter')
  await active(page, 'Atlas')
  await restored(page, 'Saved Beacon', 8, 0)
  await page.evaluate(() => host.rename('   '))
  await active(page, 'Untitled')
  await dirty(page, 'Untitled').waitFor()
})

test('A/B/C: keep edits, empty draft and directional selections across rapid changes and restart', async t => {
  const { page, start } = await launch(t)
  await active(page, 'Atlas')
  await edit(page, 'Draft α', 6, 1)
  await dirty(page, 'Atlas').waitFor()
  await page.evaluate(() => host.open(1))
  await active(page, 'Beacon')
  await restored(page, 'Saved Beacon')
  await edit(page, '')
  await dirty(page, 'Beacon').waitFor()
  await page.evaluate(() => host.open(2))
  await active(page, 'Comet')
  await restored(page, 'Saved Comet')
  await edit(page, 'Last draft', 2, 8)
  await page.evaluate(() => {
    host.open(1)
    host.open(2)
    host.open(0)
  })
  await active(page, 'Atlas')
  await restored(page, 'Draft α', 6, 1)
  await tab(page, 'Beacon').click()
  await active(page, 'Beacon')
  await restored(page, '')
  await page.evaluate(() => host.quit())
  await start()
  await active(page, 'Beacon')
  await restored(page, '')
  await dirty(page, 'Beacon').waitFor()
  await tab(page, 'Comet').click()
  await restored(page, 'Last draft', 2, 8)
  await tab(page, 'Atlas').click()
  await restored(page, 'Draft α', 6, 1)
})

test('the dirty indicator survives store mirroring until the note is saved', async t => {
  const { page } = await launch(t)
  await edit(page, 'Saved by host')
  await dirty(page, 'Atlas').waitFor()
  await page.evaluate(() => host.save())
  await dirty(page, 'Atlas').waitFor({ state: 'detached' })
  await page.evaluate(() => host.open(1))
  await active(page, 'Beacon')
  await tab(page, 'Atlas').click()
  await active(page, 'Atlas')
  await restored(page, 'Saved by host')
  assert.equal(await dirty(page, 'Atlas').count(), 0)
})

test('pointer and shipped keymap: wrap, middle close, close button, LIFO reopen, last tab', async t => {
  const { page } = await launch(t)
  await page.evaluate(() => {
    host.open(1)
    host.open(2)
  })
  await active(page, 'Comet')
  await page.keyboard.press('Control+Tab')
  await active(page, 'Atlas')
  await page.keyboard.press('Control+Shift+Tab')
  await active(page, 'Comet')
  await tab(page, 'Beacon').click({ button: 'middle' })
  await active(page, 'Comet')
  assert.equal(await tab(page, 'Beacon').count(), 0)
  await button(page, 'Close Comet').click()
  await active(page, 'Atlas')
  await button(page, 'Reopen closed tab').click()
  await active(page, 'Comet')
  await page.keyboard.press('Control+Shift+t')
  await active(page, 'Beacon')
  for (const name of ['Beacon', 'Comet', 'Atlas']) {
    await active(page, name)
    await page.keyboard.press('Control+Shift+w')
  }
  await page.locator('.cm-editor').waitFor({ state: 'detached' })
  assert.equal(await page.getByRole('tab').count(), 0)
  await button(page, 'Reopen closed tab').click()
  await active(page, 'Atlas')
})

async function clean(page) {
  assert.deepEqual(await page.evaluate(() => host.resources()), [])
  assert.equal(await page.getByRole('tablist').count(), 0)
  await page.evaluate(() => host.open(2))
  await page.getByRole('heading', { name: 'Comet' }).waitFor()
  await page.locator('.cm-editor').waitFor()
}

for (const variant of ['full', 'slim', 'distraction-free']) {
  test(`late activation, live tab limit and cleanup in ${variant}`, async t => {
    const { page } = await launch(t, { late: true, variant })
    await active(page, 'Atlas')
    await page.evaluate(() => host.open(1))
    await active(page, 'Beacon')
    await page.evaluate(() => host.configure('note-tabs.maxTabs', 1))
    await tab(page, 'Atlas').waitFor({ state: 'detached' })
    await active(page, 'Beacon')
    await page.evaluate(() => host.stop())
    await clean(page)
  })
}

for (const colorScheme of ['light', 'dark']) {
  for (const width of [360, 1280]) {
    const deviceScaleFactor = width === 360 ? 2 : 1
    const name = `tabs-${colorScheme}-${width}@${deviceScaleFactor}x`
    test(`visual: ${name}, keyboard focus and overflow`, async t => {
      const { page } = await launch(t, {
        width,
        colorScheme,
        deviceScaleFactor
      })
      await edit(page, 'Work in progress')
      await page.evaluate(() => {
        for (let i = 1; i <= 6; i++) host.open(i)
      })
      await active(page, 'Untitled')
      await page.keyboard.press('Control+Shift+w')
      await active(page, 'Launch')
      await edit(page, 'Launch checklist')
      const list = page.getByRole('tablist')
      const current = tab(page, 'Launch')
      assert.equal(
        await list.evaluate(el => el.scrollWidth > el.clientWidth),
        width === 360
      )
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth
        )
      )
      // Check auto-scroll before focusing: browser focus can hide a missing scroll.
      await page.waitForFunction(() => {
        const strip = document
          .querySelector('[role=tablist]')
          .getBoundingClientRect()
        const selected = document
          .querySelector('[role=tab][aria-selected=true]')
          .getBoundingClientRect()
        return (
          selected.left >= strip.left - 1 && selected.right <= strip.right + 1
        )
      })
      await page.keyboard.press('Tab')
      await current.focus()
      assert.ok(
        await current.evaluate(el => {
          const style = getComputedStyle(el)
          return (
            el.matches(':focus-visible') &&
            (style.outlineStyle !== 'none' || style.boxShadow !== 'none')
          )
        })
      )
      await screenshot(page, name)
      await page.keyboard.press('Control+Tab')
      await active(page, 'Atlas')
      await restored(page, 'Work in progress')
    })
  }
}

// $env:KANBAN_PATH='..\inkdrop-status-kanban'; node --test --test-name-pattern=Kanban test/browser.mjs
if (process.env.KANBAN_PATH) {
  const orders = [
    ['tabs', 'kanban'],
    ['kanban', 'tabs']
  ]
  for (const order of orders)
    for (const [first, last] of orders) {
      test(`Kanban: activate ${order.join(' then ')}, stop ${first} then ${last}`, async t => {
        const { page } = await launch(t, { order, late: true, width: 1400 })
        await active(page, 'Atlas')
        await edit(page, 'Before opening the board', 3)
        const board = button(page, 'Open status kanban')
        const card = button(page, /^Beacon/)
        await board.click()
        await card.waitFor()
        assert.equal(await page.locator('.cm-editor').count(), 0)
        if (first === 'tabs') await screenshot(page, `board-${order[0]}-first`)
        await card.click()
        await active(page, 'Beacon')
        await restored(page, 'Saved Beacon')
        await tab(page, 'Atlas').click()
        await restored(page, 'Before opening the board', 3)
        await board.click()
        await card.waitFor()
        await page.evaluate(name => host.stop(name), first)
        if (last === 'kanban') {
          assert.equal(await page.getByRole('tablist').count(), 0)
          await card.click()
          await page.getByRole('heading', { name: 'Beacon' }).waitFor()
        } else {
          assert.equal(await board.count(), 0)
          await active(page, 'Atlas')
          await tab(page, 'Beacon').click()
          await active(page, 'Beacon')
        }
        await page.evaluate(name => host.stop(name), last)
        await clean(page)
        for (let i = 0; i < 3; i++) {
          await page.evaluate(() => host.enable())
          assert.equal(await page.getByRole('tablist').count(), 1)
          assert.equal(await page.locator('.cm-editor').count(), 1)
          await board.click()
          await card.waitFor()
          await page.keyboard.press('Control+Shift+w')
          assert.ok((await page.locator('.cm-editor').count()) <= 1)
          await page.evaluate(name => host.stop(name), first)
          await page.evaluate(name => host.stop(name), last)
          await clean(page)
        }
      })
    }
}
