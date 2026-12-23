// Opt-in client verification. Install the IPM under test in a separate prefix.
import assert from 'node:assert/strict'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { verifyInstall, withRegistry } from './registry.mjs'

const prefix = process.argv[2] ?? '.amp/in/ipm'
const path = resolve(prefix, 'node_modules/@inkdropapp/ipm')
const { version } = JSON.parse(
  await readFile(join(path, 'package.json'), 'utf8')
)
delete process.env.INKDROP_VERSION
process.env.NO_PROXY = '127.0.0.1'
const { IPM } = await import(pathToFileURL(join(path, 'lib/index.js')))
const name = 'note-tabs'
const root = await mkdtemp(join(tmpdir(), 'IPM Note Tabs 検証 '))
try {
  await withRegistry(async ({ apiUrl, old, legacy, modern, requests }) => {
    const client = (appVersion, home) =>
      new IPM({ appVersion, appHomePath: home, apiUrl })
    for (const app of [
      '5.11.10',
      '6.0.0',
      '6.1.5',
      '6.2.0',
      '6.3.0',
      '6.4.0',
      '6.5.0',
      '6.5.1',
      '7.0.0'
    ]) {
      const home = join(root, app)
      const ipm = client(app, home)
      if (!app.startsWith('6.')) {
        await assert.rejects(ipm.install(name), /No compatible version/)
        continue
      }
      const modernHost = app.startsWith('6.5.')
      const pkg = modernHost ? modern : legacy
      const check = () =>
        verifyInstall(
          join(home, 'packages', name),
          modernHost ? 'dist/modern' : 'dist/legacy'
        )
      await ipm.install(name)
      assert.deepEqual(requests.at(-1), [app, pkg.version, true])
      await check()
      await assert.rejects(
        ipm.install(name, (modernHost ? legacy : modern).version),
        /not compatible/
      )
      await check()
      await ipm.install(name, pkg.version)
      await check()
      await ipm.install(name, old.version)
      assert.deepEqual(await ipm.getOutdated(), [
        { name, version: old.version, latestVersion: pkg.version }
      ])
      await ipm.update(name)
      await check()
      assert.deepEqual(await ipm.getOutdated(), [])
    }

    const home = join(root, 'upgrade')
    const dir = join(home, 'packages', name)
    const data = join(home, 'plugins', name)
    await mkdir(data, { recursive: true })
    const session = await readFile('test/fixtures/0.1.0.json')
    await writeFile(join(data, 'session.json'), session)
    const before = client('6.4.0', home),
      after = client('6.5.1', home)
    await before.install(name)
    assert.deepEqual(await after.getOutdated(), [
      { name, version: legacy.version, latestVersion: modern.version }
    ])
    await after.update(name)
    await verifyInstall(dir, 'dist/modern')
    assert.deepEqual(await before.getOutdated(), [])
    await before.update(name)
    await verifyInstall(dir, 'dist/legacy')
    await before.uninstall(name)
    assert.ok(session.equals(await readFile(join(data, 'session.json'))))
    const dev = join(home, 'dev', 'packages', name)
    await after.link(resolve('dist/modern'), { dev: true })
    assert.equal(await realpath(dev), await realpath('dist/modern'))
    if (after.unlink) await after.unlink(name, { dev: true })
    else await rm(dev)
    await assert.rejects(realpath(dev), { code: 'ENOENT' })
    assert.ok(requests.every(([host]) => host))
    console.log(
      `IPM ${version}: 9 host inputs, ${requests.filter(r => r[2]).length} downloads; installs, pins, upgrades, rollback and development link passed`
    )
  })
} finally {
  await rm(root, { recursive: true, force: true })
}
