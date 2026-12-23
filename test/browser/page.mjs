import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { after, before } from 'node:test'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const origin = 'https://inkdrop.invalid'
const require = createRequire(import.meta.url)
const kanban = process.env.KANBAN_PATH
const files = new Map()
let browser

before(async () => {
  // Split the host, its exports and the optional CommonJS sibling together.
  // The tested plugin is NOT an entry point: Chromium links its actual files.
  const { outputFiles } = await build({
    entryPoints: {
      host: 'test/browser/host.jsx',
      react: 'react',
      jsx: 'react/jsx-runtime',
      view: '@codemirror/view',
      state: '@codemirror/state',
      ...(kanban && { kanban: join(kanban, 'lib/index.js') })
    },
    alias: { react: dirname(require.resolve('react')) },
    external: ['inkdrop'],
    bundle: true,
    splitting: true,
    format: 'esm',
    outdir: '.',
    write: false
  })
  for (const file of outputFiles)
    files.set('/' + basename(file.path), file.text)
  for (const name of await readdir('lib', { recursive: true })) {
    if (name.endsWith('.js'))
      files.set(
        '/lib/' + name.replaceAll('\\', '/'),
        await readFile(join('lib', name))
      )
  }

  const imports = {
    inkdrop: '/inkdrop.js',
    '@codemirror/view': '/view.js',
    '@codemirror/state': '/state.js'
  }
  files.set(
    '/inkdrop.js',
    `export const path = { join: (...p) => p.join('/') }`
  )
  // esbuild emits default-only exports for the two React CommonJS entries.
  for (const [id, name] of [
    ['react', 'react'],
    ['react/jsx-runtime', 'jsx']
  ]) {
    imports[id] = `/${name}.mjs`
    files.set(
      imports[id],
      `import lib from '/${name}.js'; export default lib;
      export const {${Object.keys(require(id))}} = lib`
    )
  }
  const css = await readFile('styles/note-tabs.css', 'utf8')
  const sibling = kanban
    ? await readFile(join(kanban, 'styles/status-kanban.css'), 'utf8')
    : ''
  files.set(
    '/',
    `<!DOCTYPE html><meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-inline' blob: inkdrop-plugin:">
    <script type="importmap">${JSON.stringify({ imports })}</script>
    <style>${await readFile('test/browser/host.css', 'utf8')}</style>
    <style>${css}</style><style>${sibling}</style><main></main>`
  )
  browser = await chromium.launch()
})

after(() => browser?.close())

export async function launch(
  t,
  { width = 980, colorScheme = 'light', deviceScaleFactor = 1, ...options } = {}
) {
  const page = await browser.newPage({
    viewport: { width, height: 400 },
    colorScheme,
    deviceScaleFactor,
    serviceWorkers: 'block',
    offline: true
  })
  const errors = []
  page.setDefaultTimeout(3000)
  page.on('pageerror', e => errors.push(e.stack))
  page.on('console', msg => {
    if (['warning', 'error'].includes(msg.type())) errors.push(msg.text())
  })
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.context().route('**/*', async route => {
    const url = new URL(route.request().url())
    const key = url.pathname
    if (url.origin !== origin || !files.has(key)) {
      errors.push(`Unexpected request: ${url}`)
      return route.abort()
    }
    await route.fulfill({
      body: files.get(key),
      contentType: key === '/' ? 'text/html' : 'text/javascript'
    })
  })
  const keys = JSON.parse(await readFile('keymaps/note-tabs.json', 'utf8')).body
  async function start() {
    await page.goto(origin)
    await page.evaluate(
      async args => {
        const { start } = await import('/host.js')
        const { default: tabs } = await import('/lib/index.js')
        const kanban = args.order?.includes('kanban')
          ? (await import('/kanban.js')).default
          : null
        window.host = await start({ tabs, kanban }, args)
      },
      { ...options, keys }
    )
  }
  await start()
  return { page, start }
}

export const screenshot = (page, name) =>
  page.screenshot({
    path: `.amp/in/artifacts/${name}.png`,
    animations: 'disabled',
    caret: 'hide'
  })
