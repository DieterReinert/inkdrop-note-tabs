import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'

// Give genuine IPM clients a read-only loopback registry. Never start a
// publisher, depend on account credentials or install in a user's profile.
export async function withRegistry(check) {
  const original = await readFile('.amp/in/original.tgz')
  assert.equal(
    createHash('sha256').update(original).digest('hex'),
    '698927b92f957de35a1f84b5c3dcb53e314aee036f851dd164abed612dada871',
    'Expected the published 0.1.0 archive'
  )
  const old = JSON.parse(
    execFileSync('tar', ['-xOzf', '-', './package.json'], { input: original })
  )
  const legacy = JSON.parse(await readFile('dist/legacy/package.json', 'utf8'))
  const modern = JSON.parse(await readFile('dist/modern/package.json', 'utf8'))
  const archives = new Map([[old.version, original]])
  for (const pkg of [legacy, modern]) {
    archives.set(
      pkg.version,
      await readFile(`.amp/in/artifacts/note-tabs-${pkg.version}.tgz`)
    )
  }
  const versions = Object.fromEntries(
    [old, legacy, modern].map(pkg => [pkg.version, pkg])
  )
  const details = {
    name: old.name,
    versions,
    releases: { latest: modern.version },
    metadata: modern
  }
  const requests = []
  const server = createServer((req, res) => {
    const match =
      /^\/v[12]\/packages\/note-tabs(?:\/versions\/([.\d]+)(\/tarball)?)?$/.exec(
        req.url
      )
    if (
      req.method !== 'GET' ||
      !match ||
      (match[1] && !archives.has(match[1]))
    ) {
      res.writeHead(404).end()
      return
    }
    const [, version, download] = match
    requests.push([req.headers['x-client-version'], version, !!download])
    if (download) res.end(archives.get(version))
    else {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(version ? versions[version] : details))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const port = server.address().port
    const apiUrl = `http://127.0.0.1:${port}`
    for (const pkg of Object.values(versions)) {
      pkg.dist = {
        tarball: `${apiUrl}/v2/packages/note-tabs/versions/${pkg.version}/tarball`
      }
    }
    await check({ apiUrl, port, old, legacy, modern, requests })
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

export async function verifyInstall(directory, stage) {
  const files = async root => (await readdir(root, { recursive: true })).sort()
  const expected = await files(stage)
  assert.deepEqual(await files(directory), expected)
  for (const path of expected) {
    const entry = await readFile(join(stage, path)).catch(error => {
      if (error.code !== 'EISDIR') throw error
    })
    if (entry)
      assert.ok(
        entry.equals(await readFile(join(directory, path))),
        `Stale ${path}`
      )
  }
}
