import assert from 'node:assert/strict'
import { execFileSync, execSync } from 'node:child_process'
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import semver from 'semver'
import { distribution, host } from './host.mjs'

const readJSON = async file => JSON.parse(await readFile(file, 'utf8'))
test('release ranges select one artifact on stable Inkdrop 6 and neither on 5 or 7', async () => {
  const legacy = await readJSON('dist/legacy/package.json'),
    modern = await readJSON('dist/modern/package.json')
  assert.ok(
    semver.gt(modern.version, legacy.version) &&
      semver.gt(legacy.version, '0.1.0')
  )
  for (const [version, expected] of Object.entries({
    '4.7.0': [],
    '5.9.0': [],
    '6.0.0': [legacy],
    '6.4.9': [legacy],
    '6.5.0': [modern],
    '6.5.1': [modern],
    '6.6.0': [modern],
    '7.0.0': []
  })) {
    assert.deepEqual(
      [legacy, modern].filter(pkg =>
        semver.satisfies(version, pkg.engines.inkdrop)
      ),
      expected
    )
  }
})

test('isolated reproducible builds, local archive allowlist and extracted plugin smoke', async t => {
  const dir = await mkdtemp(path.resolve('node_modules/.note-tabs-build-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const file of [
    'package.json',
    'tsconfig.json',
    'src',
    'scripts',
    'styles',
    'menus',
    'keymaps',
    'assets',
    'README.md',
    'LICENSE'
  ])
    await cp(file, path.join(dir, file), { recursive: true })
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: dir })
  for (const kind of ['modern', 'legacy']) {
    const cwd = path.join(dir, 'dist', kind)
    const [pack] = JSON.parse(
      execSync('npm pack --ignore-scripts --offline --json', {
        cwd,
        encoding: 'utf8'
      })
    )
    const manifest = await readJSON(path.join(cwd, 'package.json'))
    assert.equal(manifest.name, 'note-tabs')
    assert.equal(manifest.type, kind === 'modern' ? 'module' : 'commonjs')
    assert.ok(
      !manifest.dependencies && !manifest.devDependencies && !manifest.scripts
    )
    assert.deepEqual(manifest.styleSheets, ['note-tabs.css'])
    const main = kind === 'modern' ? 'lib/index.js' : 'lib/legacy.cjs'
    assert.equal(manifest.main, './' + main)
    assert.deepEqual(
      pack.files.map(f => f.path).sort(),
      [
        main,
        'package.json',
        'LICENSE',
        'README.md',
        'assets/demo.png',
        'menus/note-tabs.json',
        'keymaps/note-tabs.json',
        'styles/note-tabs.css'
      ].sort()
    )
    execFileSync('tar', ['-xzf', pack.filename], { cwd })
    const extracted = path.join(cwd, 'package')
    for (const { path: file } of pack.files) {
      const bytes = await readFile(path.join(extracted, file))
      assert.ok(
        bytes.equals(await readFile(path.join('dist', kind, file))),
        `non-reproducible ${kind}/${file}`
      )
    }
    const js = await readFile(path.join(extracted, main), 'utf8')
    assert.equal(js, await readFile(main, 'utf8'))
    if (kind === 'modern') {
      assert.doesNotMatch(
        js,
        /\b(?:require|exports|module|__dirname|__filename|process|Buffer|electron|eval|Function|inkdrop\.)\b|node:/
      )
      const modules = new Set(
        [...js.matchAll(/from "([^"]+)"/g)].map(m => m[1])
      )
      assert.deepEqual(
        modules,
        new Set([
          'inkdrop',
          'react',
          'react/jsx-runtime',
          '@codemirror/state',
          '@codemirror/view'
        ])
      )
    }
    const p = await distribution(kind, extracted),
      h = await host(t, kind)
    await h.start(p)
    h.open('A')
    h.edit('')
    await h.stop(p)
    assert.equal((await h.read()).tabs[0].draftBody, '')
    assert.equal(h.count(), 0)
    t.diagnostic(
      `${kind} ${pack.files.length} files, ${Buffer.byteLength(js)} B JavaScript, ${pack.size} B tgz`
    )
  }
})
