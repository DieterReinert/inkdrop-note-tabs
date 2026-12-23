// Opt-in only. Use a verified test-mode Desktop binary, never a running window.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

const linux = process.platform === 'linux'
const [version, binary] = process.argv.slice(2)
assert.ok(linux || process.platform === 'win32')
assert.ok(
  ['6.2.0', '6.3.0', '6.4.0', '6.5.0', '6.5.1'].includes(version) && binary,
  'Usage: node test/desktop.mjs <verified version> <absolute path to Inkdrop executable>'
)
const kind = version.startsWith('6.5.') ? 'modern' : 'legacy'
const stage = join('dist', kind)
const { version: build, main } = JSON.parse(
  await readFile(join(stage, 'package.json'), 'utf8')
)
const name = 'note-tabs'
const kanban = process.env.KANBAN_PATH
const home = await mkdtemp(join(tmpdir(), 'Note Tabs 検証 '))
const profile = join(home, 'profile')
const packages = join(profile, 'packages')
const session = join(profile, 'plugins', name, 'session.json')
const readSession = async () => JSON.parse(await readFile(session, 'utf8'))
const screenshot = `.amp/in/artifacts/desktop-${version}-${process.platform}.png`
const styles = (page, count) =>
  page.waitForFunction(
    n =>
      [...document.querySelectorAll('style')].filter(el =>
        el.textContent.includes('.editor-header-note-tabs__list')
      ).length === n,
    count
  )

// As in the Code Runner test rig, stop before application startup. Don't let
// test instances register inkdrop:// on the real desktop or call external APIs.
async function isolate(endpoint) {
  const socket = new WebSocket(endpoint)
  await once(socket, 'open')
  let id = 0
  const send = (method, params) =>
    socket.send(JSON.stringify({ id: ++id, method, params }))
  try {
    await new Promise((ok, fail) => {
      socket.onmessage = ({ data }) => {
        const msg = JSON.parse(data)
        if (msg.method === 'Debugger.paused') {
          send('Debugger.evaluateOnCallFrame', {
            callFrameId: msg.params.callFrames[0].callFrameId,
            expression: `(() => {
              const { app, dialog } = require('electron')
              const { Socket } = require('node:net')
              const connect = Socket.prototype.connect
              Socket.prototype.connect = function(...args) {
                const options = Array.isArray(args[0]) ? args[0][0] : args[0]
                return options?.path ? connect.apply(this,args) : this.destroy()
              }
              const noop = () => false
              app.setAsDefaultProtocolClient = noop
              dialog.showErrorBox = () => console.error('TEST_HOST_ERROR')
              return app.setAsDefaultProtocolClient === noop && process.env.INKDROP_TEST_MODE === '1' &&
                app.getVersion() === ${JSON.stringify(version)} && process.env.INKDROP_USER_DATA_PATH === ${JSON.stringify(profile)}
            })()`
          })
        } else if (msg.id === 3) {
          if (!msg.result?.result?.value)
            return fail(Error('Cannot confirm version and test isolation'))
          send('Debugger.resume')
          ok()
        }
      }
      send('Debugger.enable')
      send('Runtime.runIfWaitingForDebugger')
    })
  } finally {
    socket.close()
  }
}

async function run(test) {
  const env = {
    INKDROP_TEST_MODE: '1',
    INKDROP_USER_DATA_PATH: profile,
    INKDROP_HOME: profile,
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    TEMP: home,
    TMP: home,
    TMPDIR: home,
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_CONFIG_HOME: home,
    XDG_RUNTIME_DIR: home,
    XDG_STATE_HOME: join(home, 'state')
  }
  for (const key of [
    'SystemRoot',
    'WINDIR',
    'ComSpec',
    'ProgramFiles',
    'ProgramData',
    'PATH',
    'DISPLAY',
    'XAUTHORITY',
    'LD_LIBRARY_PATH',
    'LANG'
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  const child = spawn(
    resolve(binary),
    [
      '--inspect-brk=127.0.0.1:0',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--disable-background-networking',
      '--disable-component-update',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--proxy-server=http://127.0.0.1:1'
    ],
    { cwd: home, detached: linux, stdio: ['ignore', 'ignore', 'pipe'], env }
  )
  const endpoints = ['Debugger', 'DevTools'].map(
    prefix =>
      new Promise(ok => {
        child.stderr.on('data', chunk => {
          const match = String(chunk).match(
            new RegExp(`${prefix} listening on (ws://127\\.0\\.0\\.1:\\S+)`)
          )
          if (match) ok(match[1])
        })
      })
  )
  const exit = once(child, 'exit')
  const exited = exit.then(([code, signal]) => {
    throw Error(`Desktop exited: ${signal || code}`)
  })
  const errors = []
  child.stderr.on('data', chunk => {
    if (/TEST_HOST_ERROR|FATAL:|error while loading/.test(String(chunk)))
      errors.push('Desktop startup error')
  })
  function stop() {
    if (!child.pid || child.exitCode !== null || child.signalCode) return
    if (linux) process.kill(-child.pid, 'SIGKILL')
    else spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'])
  }
  const timeout = setTimeout(stop, 75000)
  let browser
  try {
    await Promise.race([endpoints[0].then(isolate), exited])
    browser = await chromium.connectOverCDP(
      await Promise.race([endpoints[1], exited])
    )
    const context = browser.contexts()[0]
    const page = context.pages()[0] ?? (await context.waitForEvent('page'))
    page.setDefaultTimeout(12000)
    page.on('pageerror', e => errors.push(e.name))
    await page.waitForFunction(
      () =>
        window.inkdrop?.store?.getState().books?.all?.length === 2 &&
        document.body.innerText.includes('Test Mode')
    )
    const data = await page.evaluate(() => [
      inkdrop.userDataPath,
      ...(inkdrop.packages.packageDirPaths ??
        inkdrop.packages.getPackageDirPaths())
    ])
    assert.deepEqual(data, [profile, packages])
    await page.waitForFunction(
      () => !!inkdrop.packages.getActivePackage('note-tabs')
    )
    const info = await page.evaluate(async () => {
      const pkg = inkdrop.packages.getActivePackage('note-tabs')
      return [
        pkg.metadata.version,
        await inkdrop.packages.resolvePackagePath('note-tabs'),
        pkg.stylesheets.length
      ]
    })
    assert.deepEqual(info, [build, join(packages, name), 1])
    await styles(page, 1)
    console.log(
      version,
      process.platform,
      kind,
      'test mode, isolated paths, package and CSS verified'
    )
    try {
      await test(page)
    } catch (error) {
      console.error(
        'Guest state:',
        await page
          .evaluate(ids => {
            const { editingNote, editor } = inkdrop.store.getState()
            const view = inkdrop.getActiveEditor()
            return {
              selected: ids?.indexOf(editingNote?._id),
              opening: !!editor.openingNoteId,
              saving: !!editor.savingNoteId,
              changed: editor.changed,
              empty: editingNote?.body === '',
              matches: view?.state.doc.toString() === editingNote?.body,
              selection: view?.state.selection.main.toJSON(),
              focus: view?.hasFocus,
              tabs: [
                ...document.querySelectorAll(
                  '.editor-header-note-tabs [role=tab]'
                )
              ].map(el => el.ariaSelected)
            }
          }, ids)
          .catch(() => 'window unavailable'),
        errors
      )
      throw error
    }
    assert.deepEqual(errors, [])
  } finally {
    clearTimeout(timeout)
    stop()
    await browser?.close()
    if (child.pid) await exit
  }
}

async function disable(page, plugin = name) {
  await page.evaluate(
    id =>
      new Promise(done => {
        const pkg = inkdrop.packages.getActivePackage(id)
        const sub = pkg.onDidDeactivate(() => {
          sub.dispose()
          done()
        })
        inkdrop.packages.disablePackage(id)
      }),
    plugin
  )
  if (plugin === name) await styles(page, 0)
}
async function enable(page, plugin = name) {
  await page.evaluate(async id => {
    await inkdrop.packages.enablePackage(id)
  }, plugin)
  if (plugin === name) await styles(page, 1)
}
const command = (page, cmd, args) =>
  page.evaluate(
    ([cmd, args]) => {
      inkdrop.commands.dispatch(document.body, cmd, args)
    },
    [cmd, args]
  )
const active = (page, id, body) =>
  page.waitForFunction(
    ([id, body]) => {
      const s = inkdrop.store.getState()
      return (
        s.editingNote?._id === id &&
        !s.editor.openingNoteId &&
        inkdrop.getActiveEditor()?.state.doc.toString() === body
      )
    },
    [id, body]
  )
const draft = 'Unfinished 日本語 📝'
let ids
async function verify(page) {
  const tabs = page.locator('.editor-header-note-tabs')
  const tab = title => tabs.getByRole('tab', { name: title, exact: true })
  ids = await page.evaluate(async () => {
    const { Note } = require('inkdrop').models
    const bookId = Object.keys(inkdrop.store.getState().books.hash)[0]
    const ids = []
    for (const title of ['Atlas', 'Beacon', 'Comet']) {
      const n = new Note({
        bookId,
        title,
        body: `Saved ${title}`,
        status: 'active'
      })
      await n.save()
      ids.push(n._id)
    }
    return ids
  })
  const [a, b, c] = ids
  for (const [i, title] of ['Atlas', 'Beacon', 'Comet'].entries()) {
    await command(page, 'core:open-note', { noteId: ids[i], viewMode: 'edit' })
    await active(page, ids[i], `Saved ${title}`)
    await tab(title).waitFor()
  }
  assert.equal(await tabs.count(), 1)
  assert.equal(await tabs.evaluate(el => getComputedStyle(el).display), 'flex')
  await tab('Beacon').click()
  await active(page, b, 'Saved Beacon')
  await command(page, 'note-tabs:open-next-tab')
  await active(page, c, 'Saved Comet')
  await command(page, 'note-tabs:open-prev-tab')
  await active(page, b, 'Saved Beacon')
  await tab('Comet').click({ button: 'middle' })
  await tab('Comet').waitFor({ state: 'detached' })
  await command(page, 'note-tabs:reopen-closed-tab')
  await active(page, c, 'Saved Comet')
  await tabs.getByRole('tab', { name: 'Comet', selected: true }).waitFor()
  await tabs.getByRole('button', { name: 'Close Comet' }).click()
  await active(page, b, 'Saved Beacon')
  await tab('Atlas').click()
  await active(page, a, 'Saved Atlas')
  await page.waitForFunction(() => inkdrop.getActiveEditor()?.hasFocus)
  console.log('open, click, navigation, close, reopen and focus passed')
  // Desktop restores its own navigation selection again at 100 ms.
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 120)))
  await page.evaluate(text => {
    const view = inkdrop.getActiveEditor()
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      userEvent: 'input.type'
    })
  }, draft)
  await tabs.locator('.is-active.is-dirty').waitFor()
  await page.waitForFunction(
    text => inkdrop.store.getState().editingNote.body === text,
    draft
  )
  await page.evaluate(() =>
    inkdrop.getActiveEditor().dispatch({
      selection: { anchor: 6, head: 1 },
      userEvent: 'select'
    })
  )
  await page.screenshot({ path: screenshot })
  assert.deepEqual(
    await page.evaluate(() =>
      inkdrop.getActiveEditor().state.selection.main.toJSON()
    ),
    { anchor: 6, head: 1 }
  )
  await disable(page)
  await tabs.waitFor({ state: 'detached' })
  const disk = await readSession()
  assert.equal(disk.activeTabId, a)
  const row = disk.tabs.find(t => t.noteId === a)
  assert.equal(row.draftBody, draft)
  assert.deepEqual(row.selection, { anchor: 6, head: 1 })
  assert.equal(disk.closedTabs[0].noteId, c)
  console.log(
    'dirty draft, reverse selection, history and disable flush passed'
  )
  await enable(page)
  await tab('Atlas').waitFor()
  await active(page, a, draft)
  await command(page, 'core:save-note')
  await page.waitForFunction(
    async ([id, text]) => (await inkdrop.localDB.notes.get(id)).body === text,
    [a, draft]
  )
  await tabs.locator('.is-active.is-dirty').waitFor({ state: 'detached' })
  await page.evaluate(() => inkdrop.config.set('note-tabs.maxClosedTabs', 0))
  await tabs
    .locator('.editor-header-note-tabs__reopen-button')
    .waitFor({ state: 'detached' })
  await page.evaluate(() => inkdrop.config.set('note-tabs.maxTabs', 1))
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.editor-header-note-tabs [role=tab]')
        .length === 1
  )
  await active(page, a, draft)
  console.log('reactivation, save acknowledgement and live limits passed')
  await page.evaluate(() => {
    inkdrop.config.set('note-tabs.maxTabs', 12)
    inkdrop.config.set('note-tabs.maxClosedTabs', 10)
  })
  await command(page, 'core:open-note', { noteId: b })
  await active(page, b, 'Saved Beacon')
  await page.keyboard.press('Control+Tab')
  await active(page, a, draft)
  await page.keyboard.press('Control+Shift+Tab')
  await active(page, b, 'Saved Beacon')
  // Playwright sends physical US key codes. Inkdrop resolves them with the
  // system keyboard layout (e.g. the W key is at KeyZ on Belgian AZERTY).
  const shifted = async letter => {
    const key = await page.evaluate(letter => {
      for (const key of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
        const code = `Key${key}`
        const event = new KeyboardEvent('keydown', {
          key,
          code,
          shiftKey: true,
          ctrlKey: true
        })
        if (
          inkdrop.keymaps.keystrokeForKeyboardEvent(event) ===
          `ctrl-shift-${letter}`
        )
          return code
      }
    }, letter)
    assert.ok(key, `Cannot locate Ctrl+Shift+${letter} on the host keyboard`)
    await page.keyboard.press(`Control+Shift+${key}`)
  }
  await shifted('W')
  await active(page, a, draft)
  await shifted('T')
  await active(page, b, 'Saved Beacon')
  console.log('four keymap bindings and wrap passed')
  await command(page, 'view:show-side-by-side')
  await page.waitForFunction(
    () => inkdrop.store.getState().editor.viewMode === 'sideBySide'
  )
  await command(page, 'view:show-preview')
  await page.waitForFunction(
    () => inkdrop.store.getState().editor.viewMode === 'preview'
  )
  await command(page, 'view:show-editor')
  await active(page, b, 'Saved Beacon')
  await command(page, 'editor:focus')
  await page.waitForFunction(() => inkdrop.getActiveEditor()?.hasFocus)
  // The host flushes saves on a delayed blur after leaving preview. Make
  // the following edit after that flush, then test the unsaved checkpoint.
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 150)))
  await page.evaluate(() => {
    const view = inkdrop.getActiveEditor()
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: '' },
      userEvent: 'delete.selection'
    })
  })
  await tabs.locator('.is-active.is-dirty').waitFor()
  const until = Date.now() + 5000
  while (
    (await readSession()).tabs.find(t => t.noteId === b)?.draftBody !== ''
  ) {
    assert.ok(Date.now() < until, 'Empty draft did not reach disk')
    await delay(25)
  }
  assert.equal(
    (await readSession()).tabs.find(t => t.noteId === b)?.savedBody,
    'Saved Beacon'
  )
  assert.ok(
    await page.evaluate(
      async id => (await inkdrop.localDB.notes.get(id)).body === 'Saved Beacon',
      b
    ),
    'Host saved before interruption'
  )
  console.log('mode changes and empty draft checkpoint passed')
}

async function restart(page) {
  const [a, b] = ids
  const tabs = page.locator('.editor-header-note-tabs')
  await tabs.getByRole('tab', { name: 'Beacon', selected: true }).waitFor()
  await active(page, b, '')
  await tabs.locator('.is-active.is-dirty').waitFor()
  assert.equal(
    await page.evaluate(
      async id => (await inkdrop.localDB.notes.get(id)).body === 'Saved Beacon',
      b
    ),
    true
  )
  assert.deepEqual(await tabs.getByRole('tab').allTextContents(), [
    'Atlas',
    'Beacon'
  ])
  await tabs.getByRole('tab', { name: 'Atlas' }).click()
  await active(page, a, draft)
  console.log(
    'fresh process restored empty draft, saved base, tab order and active note'
  )
  for (const [toggle, layout] of [
    ['sidebar', 'slim'],
    ['distraction-free', 'distraction-free'],
    ['distraction-free', 'slim'],
    ['sidebar', 'full']
  ]) {
    await command(page, `view:toggle-${toggle}`)
    const root = page.locator(`.main-layout-${layout}`)
    await root.locator('.editor-header-note-tabs').waitFor()
    await root.locator('.editor-layout .cm-editor').waitFor()
    await active(page, a, draft)
  }
  console.log('slim, distraction-free and full layouts passed')
  await disable(page)
  await tabs.waitFor({ state: 'detached' })
  if (kanban) await coexist(page)
  await conflict(page, a)
}

async function conflict(page, id) {
  // The plugin is disabled. Give an old 0.1.0 draft a real guest note ID
  // whose current database body differs from the draft's saved base.
  const fixture = JSON.parse(await readFile('test/fixtures/0.1.0.json', 'utf8'))
  const prior = { ...fixture.tabs[1], noteId: id, viewMode: 'edit' }
  await writeFile(
    session,
    JSON.stringify({
      version: 1,
      updatedAt: fixture.updatedAt,
      activeTabId: id,
      tabs: [prior],
      closedTabs: []
    })
  )
  await enable(page)
  await page
    .locator('.editor-header-note-tabs:not(.is-restoring)')
    .getByRole('tab', { name: 'Atlas', selected: true })
    .waitFor()
  await active(page, id, draft)
  await disable(page)
  const { recovery } = await readSession()
  assert.ok(
    recovery?.some(
      row =>
        row.conflict &&
        row.noteId === id &&
        row.draftBody === prior.draftBody &&
        row.savedBody === prior.savedBody
    )
  )
  assert.ok(
    await page.evaluate(
      async ([id, text]) => (await inkdrop.localDB.notes.get(id)).body === text,
      [id, draft]
    )
  )
  console.log('divergent 0.1.0 draft and newer saved body both retained')
}

async function coexist(page) {
  const board = 'status-kanban'
  const card = page.getByRole('button', { name: /^Comet\b/ })
  const strip = page.locator('.editor-header-note-tabs')
  const editor = page.locator('.editor-layout .cm-editor')
  const gone = { state: 'detached' }
  await disable(page, board)
  const orders = [
    [name, board],
    [board, name]
  ]
  for (const order of orders) {
    for (const [first, last] of orders) {
      for (const plugin of order) await enable(page, plugin)
      await strip.getByRole('tab', { name: 'Atlas' }).waitFor()
      await editor.waitFor()
      assert.equal(await strip.count(), 1)
      assert.equal(await editor.count(), 1)
      await command(page, 'status-kanban:show')
      await card.waitFor()
      await editor.waitFor(gone)
      await card.click()
      await active(page, ids[2], 'Saved Comet')
      await strip.getByRole('tab', { name: 'Comet', selected: true }).waitFor()
      await command(page, 'status-kanban:show')
      await card.waitFor()
      await command(page, 'note-tabs:close-current-tab')
      await page.waitForFunction(
        id => inkdrop.store.getState().editingNote?._id !== id,
        ids[2]
      )
      await disable(page, first)
      if (last === board) {
        await strip.waitFor(gone)
        await card.click()
        await active(page, ids[2], 'Saved Comet')
      } else {
        await card.waitFor(gone)
        await strip.getByRole('tab', { name: 'Atlas' }).click()
        await active(page, ids[0], draft)
      }
      await disable(page, last)
      await strip.waitFor(gone)
      await editor.waitFor()
      assert.equal(await editor.count(), 1)
      await command(page, 'core:open-note', {
        noteId: ids[0],
        viewMode: 'edit'
      })
      await active(page, ids[0], draft)
      console.log(
        'Kanban: enabled',
        order.join(' then '),
        'and disabled',
        first,
        'then',
        last
      )
    }
  }
}

try {
  await mkdir('.amp/in/artifacts', { recursive: true })
  const dir = join(packages, name)
  await mkdir(dir, { recursive: true })
  const archive = await readFile(`.amp/in/artifacts/note-tabs-${build}.tgz`)
  execFileSync('tar', ['-xzf', '-', '--strip-components=1'], {
    cwd: dir,
    input: archive
  })
  for (const file of [
    'package.json',
    main,
    'styles/note-tabs.css',
    'keymaps/note-tabs.json',
    'menus/note-tabs.json'
  ]) {
    const packed = await readFile(join(dir, file))
    assert.ok(
      packed.equals(await readFile(join(stage, file))),
      `Repack ${kind}: stale ${file}`
    )
  }
  if (kanban)
    for (const file of ['package.json', 'lib', 'styles']) {
      await cp(join(kanban, file), join(packages, 'status-kanban', file), {
        recursive: true
      })
    }
  await run(verify)
  await run(restart)
} finally {
  await rm(home, { recursive: true, force: true, maxRetries: 5 })
}
