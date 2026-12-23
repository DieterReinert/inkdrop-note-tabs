// Opt-in only. Use a verified test-mode Desktop binary, never a running window.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { verifyInstall, withRegistry } from './registry.mjs'

const linux = process.platform === 'linux'
const [version, binary, option] = process.argv.slice(2)
assert.ok(linux || process.platform === 'win32')
assert.ok(
  ['6.1.5', '6.2.0', '6.3.0', '6.4.0', '6.5.0', '6.5.1'].includes(version) &&
    binary &&
    (!option || option === '--ipm'),
  'Usage: node test/desktop.mjs <verified version> <absolute path to Inkdrop executable> [--ipm]'
)
const kind = version.startsWith('6.5.') ? 'modern' : 'legacy'
const stage = join('dist', kind)
const { version: build } = JSON.parse(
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
async function isolate(endpoint, port = 0) {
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
                const local = options?.host === '127.0.0.1' && Number(options.port) === ${port} && ${port} > 0
                return options?.path || local ? connect.apply(this,args) : this.destroy()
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

// These functions run inside the isolated test child, never a running app.
function nativeAction({ app, Menu, BrowserWindow }, label) {
  if (label === 'quit') {
    setImmediate(() => app.quit())
    return true
  }
  const menu = Menu.getApplicationMenu()?.items.find(
    item => item.label.replaceAll('&', '') === 'Navigate'
  )
  const items = menu?.submenu.items.filter(item => item.label === label)
  if (items?.length !== 1 || !items[0].enabled)
    return 'missing, disabled or duplicate: ' + label
  items[0].click({}, BrowserWindow.getFocusedWindow())
  return true
}

async function install({ app }, { apiUrl, build, old }) {
  const ipm = globalThis.inkdropApplication.ipm
  if (ipm.env.getInkdropDirectory() !== app.getPath('userData'))
    return 'unexpected package root'
  // Keep Desktop's version, resolver, updater, network client and extractor.
  // Substitute only the server address, before installing any packages.
  const defaults = ipm.registry.apiClient.defaults
  defaults.baseURL = apiUrl + new URL(defaults.baseURL).pathname
  await ipm.install('note-tabs', old)
  const update = (await ipm.getOutdated()).find(p => p.name === 'note-tabs')
  if (update?.version !== old || update.latestVersion !== build)
    return 'wrong update offer'
  await ipm.update('note-tabs')
  if ((await ipm.getOutdated()).some(p => p.name === 'note-tabs'))
    return 'unexpected second offer'
  return true
}

async function inMain(endpoint, action, input) {
  const socket = new WebSocket(endpoint)
  await once(socket, 'open')
  try {
    const reply = once(socket, 'message')
    socket.send(
      JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: {
          returnByValue: true,
          awaitPromise: true,
          expression: `(() => {
          const electron = process.getBuiltinModule('module').createRequire(process.execPath)('electron')
          if (electron.app.getPath('userData') !== ${JSON.stringify(profile)}) return 'wrong profile'
          return (${action})(electron, ${JSON.stringify(input)})
        })()`
        }
      })
    )
    const [message] = await reply
    const { result } = JSON.parse(message.data)
    assert.equal(
      result?.result.value,
      true,
      result?.exceptionDetails?.exception?.description?.split('\n')[0] ??
        action.name
    )
  } finally {
    socket.close()
  }
}

async function run(test, { quit = false, registry } = {}) {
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
    await Promise.race([
      endpoints[0].then(url => isolate(url, registry?.port)),
      exited
    ])
    browser = await chromium.connectOverCDP(
      await Promise.race([endpoints[1], exited])
    )
    const context = browser.contexts()[0]
    const page = context.pages()[0] ?? (await context.waitForEvent('page'))
    page.setDefaultTimeout(12000)
    page.on('pageerror', e => errors.push(e.name))
    const endpoint = await endpoints[0]
    if (test === restart) {
      // Startup blur can flush Inkdrop's own save before the first Playwright
      // locator runs. Observe the dirty → saving → clean transition in-page.
      await page.waitForFunction(() => !!window.inkdrop?.store?.subscribe)
      await page.evaluate(id => {
        const seen = (window.restored = {
          base: false,
          dirty: false,
          saving: false
        })
        const watch = () => {
          const { editingNote, editor } = inkdrop.store.getState()
          if (editingNote?._id !== id) return
          if (editingNote.body === 'Saved Beacon') seen.base = true
          if (editingNote.body !== '' || !editor.changed) return
          if (
            document.querySelector(
              '.editor-header-note-tabs .is-active.is-dirty'
            )
          )
            seen.dirty = true
          if (editor.savingNoteId === id && seen.dirty) seen.saving = true
        }
        inkdrop.store.subscribe(watch)
        new MutationObserver(watch).observe(document.body, {
          subtree: true,
          attributes: true,
          childList: true
        })
        watch()
      }, ids[1])
    }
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
    if (registry) {
      const { apiUrl, old, requests } = registry
      await inMain(endpoint, install, { apiUrl, old: old.version, build })
      assert.deepEqual(
        requests.filter(r => r[2]),
        [
          [version, old.version, true],
          [version, build, true]
        ]
      )
      assert.deepEqual(errors, [])
      console.log(version, 'Desktop IPM upgraded', old.version, 'to', build)
      return
    }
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
      await test(page, label => inMain(endpoint, nativeAction, label))
      if (quit) {
        await inMain(endpoint, nativeAction, 'quit')
        assert.deepEqual(await exit, [0, null])
      }
    } catch (error) {
      console.error(
        'Guest state:',
        await page
          .evaluate(async ids => {
            const { editingNote, editor } = inkdrop.store.getState()
            const view = inkdrop.getActiveEditor()
            const saved =
              editingNote?._id &&
              (await inkdrop.localDB.notes
                .get(editingNote._id)
                .catch(() => null))
            return {
              selected: ids?.indexOf(editingNote?._id),
              opening: !!editor.openingNoteId,
              saving: !!editor.savingNoteId,
              changed: editor.changed,
              savedEmpty: saved?.body === '',
              savedMatches: saved?.body === editingNote?.body,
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
async function verify(page, menu) {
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
  await menu('Next Tab')
  await active(page, a, draft)
  await menu('Previous Tab')
  await active(page, b, 'Saved Beacon')
  await menu('Close Current Tab')
  await active(page, a, draft)
  await menu('Reopen Closed Tab')
  await active(page, b, 'Saved Beacon')
  console.log('native Navigate menu callbacks passed')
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
  await page.waitForFunction(() => window.restored.dirty)
  assert.ok(await page.evaluate(() => window.restored.base))
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await page.waitForFunction(
    async id =>
      window.restored.saving &&
      !inkdrop.store.getState().editor.changed &&
      (await inkdrop.localDB.notes.get(id)).body === '',
    b
  )
  await tabs.locator('.is-active.is-dirty').waitFor({ state: 'detached' })
  assert.deepEqual(await tabs.getByRole('tab').allTextContents(), [
    'Atlas',
    'Beacon'
  ])
  await tabs.getByRole('tab', { name: 'Atlas' }).click()
  await active(page, a, draft)
  console.log(
    'fresh process restored the saved base, dirty empty draft and order; Desktop then saved the empty edit'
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
  await externalChange(page)
  await active(page, a, draft)
  await page.evaluate(text => {
    const view = inkdrop.getActiveEditor()
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      userEvent: 'input.type'
    })
  }, lastEdit)
}

const lastEdit = 'Final edit before quitting 🪴'
async function externalChange(page) {
  // Simulate another writer using Inkdrop's actual local database. Keep the
  // changed note inactive so opening it is a separate, observable operation.
  const id = ids[2]
  const disk = await readSession()
  const row = {
    ...disk.tabs[0],
    noteId: id,
    title: 'Comet',
    savedBody: 'Saved Comet',
    draftBody: 'Old Comet draft'
  }
  disk.tabs.push(row)
  await writeFile(session, JSON.stringify(disk))
  await enable(page)
  const tabs = page.locator('.editor-header-note-tabs:not(.is-restoring)')
  await tabs.getByRole('tab', { name: 'Comet' }).waitFor()
  await page.evaluate(async id => {
    const db = inkdrop.localDB.notes
    const note = await db.get(id)
    await db.put({
      ...note,
      title: 'Renamed',
      body: 'External revision',
      updatedAt: Date.now()
    })
  }, id)
  const renamed = tabs.getByRole('tab', { name: 'Renamed' })
  await renamed.click()
  await active(page, id, 'External revision')
  await tabs.getByRole('tab', { name: 'Atlas' }).click()
  await active(page, ids[0], draft)
  await page.evaluate(async id => {
    const db = inkdrop.localDB.notes
    const note = await db.get(id)
    if (note.body !== 'External revision')
      throw Error('Overwritten external revision')
    await db.remove(id, note._rev)
  }, id)
  await renamed.waitFor({ state: 'detached' })
  await disable(page)
  const result = await readSession()
  assert.ok(![...result.tabs, ...result.closedTabs].some(t => t.noteId === id))
  assert.ok(
    result.recovery.some(
      t =>
        t.noteId === id &&
        t.conflict &&
        t.draftBody === row.draftBody &&
        t.savedBody === row.savedBody
    )
  )
  await enable(page)
  await tabs.getByRole('tab', { name: 'Atlas', selected: true }).waitFor()
  console.log(
    'external rename, body update, conflict recovery and deletion passed'
  )
}

async function afterQuit(page) {
  await active(page, ids[0], lastEdit)
  const saved = await page.evaluate(
    async ([id, text]) => (await inkdrop.localDB.notes.get(id)).body === text,
    [ids[0], lastEdit]
  )
  const disk = await readSession()
  assert.ok(
    saved ||
      disk.tabs.some(t => t.noteId === ids[0] && t.draftBody === lastEdit)
  )
  console.log(
    'edit immediately before app.quit survived restart; saved by host:',
    saved
  )
  await command(page, 'core:new-note')
  await page.waitForFunction(ids => {
    const { editingNote, editor } = inkdrop.store.getState()
    return (
      editingNote?._id &&
      !ids.includes(editingNote._id) &&
      !editor.openingNoteId &&
      inkdrop.getActiveEditor()?.state.doc.length === 0
    )
  }, ids)
  await command(page, 'editor:focus')
  await page.waitForFunction(() => inkdrop.getActiveEditor()?.hasFocus)
  const id = await page.evaluate(() => inkdrop.store.getState().editingNote._id)
  const text = 'First edit 日本語'
  await page.keyboard.insertText(text)
  await active(page, id, text)
  await page.waitForFunction(() => inkdrop.store.getState().editor.changed)
  await command(page, 'core:save-note')
  await page.waitForFunction(
    async ([id, text]) => {
      const { editingNote, editor } = inkdrop.store.getState()
      return (
        editingNote?._id === id &&
        !editor.changed &&
        !editor.savingNoteId &&
        (await inkdrop.localDB.notes.get(id)).body === text
      )
    },
    [id, text]
  )
  await disable(page)
  const result = await readSession()
  assert.equal(result.activeTabId, id)
  assert.equal(result.tabs.filter(t => t.noteId === id).length, 1)
  assert.equal(result.tabs.find(t => t.noteId === id).draftBody, undefined)
  console.log('new note kept one tab and the same ID through its first save')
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
  if (option === '--ipm') {
    await withRegistry(registry => run(install, { registry }))
  } else {
    await mkdir(dir, { recursive: true })
    const archive = await readFile(`.amp/in/artifacts/note-tabs-${build}.tgz`)
    execFileSync('tar', ['-xzf', '-', '--strip-components=1'], {
      cwd: dir,
      input: archive
    })
  }
  await verifyInstall(dir, stage)
  if (kanban)
    for (const file of ['package.json', 'lib', 'styles']) {
      await cp(join(kanban, file), join(packages, 'status-kanban', file), {
        recursive: true
      })
    }
  await run(verify)
  await run(restart, { quit: true })
  await run(afterQuit)
} finally {
  await rm(home, { recursive: true, force: true, maxRetries: 5 })
}
