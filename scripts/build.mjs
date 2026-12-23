import { build } from 'esbuild'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

const manifest = JSON.parse(await readFile('package.json', 'utf8'))
const shared = [
  'react',
  'react/jsx-runtime',
  '@codemirror/view',
  '@codemirror/state'
]
const target = process.argv[2]
if (!target) await rm('lib', { recursive: true, force: true })
for (const kind of ['modern', 'legacy']) {
  if (target && kind !== target) continue
  const legacy = kind === 'legacy'
  const main = legacy ? './lib/legacy.cjs' : manifest.main
  const external = [
    ...shared,
    ...(legacy ? ['node:fs/promises', 'node:path'] : ['inkdrop'])
  ]
  const { metafile, outputFiles } = await build({
    entryPoints: [legacy ? 'src/legacy.ts' : 'src/index.tsx'],
    outfile: main,
    format: legacy ? 'cjs' : 'esm',
    platform: legacy ? 'node' : 'browser',
    jsx: 'automatic',
    tsconfig: 'tsconfig.json',
    target: 'es2022',
    bundle: true,
    external,
    metafile: true,
    write: false
  })
  const js = outputFiles[0].text
  for (const [name, info] of Object.entries(metafile.inputs)) {
    if (
      !name.startsWith('src/') ||
      info.imports.some(i => i.external && !external.includes(i.path))
    )
      throw Error(`Unexpected dependency in ${name}`)
  }
  if (
    !legacy &&
    /\b(?:require|module|exports|__dirname|__filename|process|Buffer|electron)\b|node:/.test(
      js
    )
  )
    throw Error('Non-browser code in modern bundle')
  await mkdir('lib', { recursive: true })
  await writeFile(main, js)
  const dir = `dist/${kind}`
  await rm(dir, { recursive: true, force: true })
  const { scripts, devDependencies, ...pkg } = manifest
  if (legacy)
    Object.assign(pkg, {
      main,
      type: 'commonjs',
      version: '0.1.1',
      engines: { inkdrop: '>=6.0.0 <6.5.0' }
    })
  pkg.files = [main.slice(2), ...manifest.files.slice(1)]
  for (const file of pkg.files)
    await cp(file, path.join(dir, file), { recursive: true })
  await writeFile(`${dir}/package.json`, JSON.stringify(pkg, null, 2) + '\n')
  console.log(kind, pkg.version, main, outputFiles[0].contents.length, 'bytes')
}
