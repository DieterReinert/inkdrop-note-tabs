// Seeded faults include asynchronous errors that expression-only mutators miss.
// Every run starts with a passing control, and mutates disposable sources only.
import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const mutants = []
function group(file, suite, edits) {
  for (const [name, from, to] of edits)
    mutants.push({ file: `src/${file}.ts`, suite, name, from, to })
}
group('tabs', 'exhaustive', [
  ['duplicate open', 'let tab = this.find(id)', 'let tab = undefined'],
  ['missing close', 'if (index < 0) return', 'if (index > 0) return'],
  [
    'close active',
    'if (id === this.activeTabId)',
    'if (id !== this.activeTabId)'
  ],
  [
    'neighbor order',
    'this.tabs[index] ?? this.tabs[index - 1]',
    'this.tabs[index - 1] ?? this.tabs[index]'
  ],
  ['wrap backwards', 'i + offset', 'i - offset'],
  ['one tab', 'n < 2', 'n < 1'],
  ['forget to pop', 'this.closedTabs.shift()', 'this.closedTabs[0]'],
  ['FIFO', 'this.closedTabs.unshift(tab)', 'this.closedTabs.push(tab)'],
  ['relax maximum', 'if (extra > 0)', 'if (extra > 1)'],
  ['evict active', 't.noteId !== this.activeTabId', 'true'],
  [
    'evict dirty',
    'Number(dirty(a)) - Number(dirty(b))',
    'Number(dirty(b)) - Number(dirty(a))'
  ],
  [
    'newest eviction',
    'a.lastViewedAt - b.lastViewedAt',
    'b.lastViewedAt - a.lastViewedAt'
  ],
  [
    'history off by one',
    'splice(this.config.maxClosedTabs)',
    'splice(this.config.maxClosedTabs + 1)'
  ],
  ['discard overflow', 'this.protect(tab)\n  }', 'void tab\n  }'],
  ['lose restored active', '? session.activeTabId', '? null']
])
group('tabs', 'property', [
  ['ignore empty', 'tab.draftBody !== null &&', '!!tab.draftBody &&'],
  [
    'disable dirty',
    '!tab.unverified && body === tab.savedBody ? null : body',
    'null'
  ],
  ['ignore bytes', 'encoder.encode(draftBody).length', 'draftBody.length'],
  [
    'reject exact cap',
    'length > this.config.maxPersistedDraftBytes',
    'length >= this.config.maxPersistedDraftBytes'
  ],
  ['ignore privacy', '!this.config.persistDirtyDrafts ||', 'false ||'],
  [
    'drop saved base',
    '{ ...metadata, savedBody, draftBody }',
    '{ ...metadata, draftBody }'
  ],
  ['lose empty on load', 'tab.draftBody ?? null', 'tab.draftBody || null'],
  ['negative cursor', 'Math.max(0, Math.min', 'Math.max(-1, Math.min'],
  [
    'swapped selection',
    'head: limit(selection.head)',
    'head: limit(selection.anchor)'
  ]
])
group('session-store', 'storage', [
  ['accept future version', 'data.version !== 1', 'data.version < 1'],
  ['overwrite unreadable', 'if (!this.writable) return', ''],
  ['eager timer', 'this.flush(), 300', 'this.flush(), 299'],
  ['no maximum wait', 'this.flush(), 2000', 'this.flush(), 5000'],
  ['overlap writes', 'this.tail = this.tail', 'this.tail = Promise.resolve()'],
  ['timestamp churn', '...session, updatedAt: 0', '...session'],
  [
    'truncate primary',
    "fs.writeFile(tmp, raw, 'utf8')",
    "fs.writeFile(file, raw, 'utf8')"
  ],
  ['ignore short write', "throw Error('Incomplete write')", 'void 0'],
  ['obsolete retry', 'if (revision === this.revision)', 'if (true)'],
  [
    'no recovery backup',
    'if (previous === null) await fs.rename(tmp, backup)',
    ''
  ],
  [
    'drop error handling',
    'this.pending = snapshot\n        this.report',
    'this.pending = undefined\n        this.report'
  ]
])
group('session-store', 'property', [
  ['accept duplicates', '!recovery && seen.has(noteId)', 'false'],
  ['ignore bad body', "typeof draftBody !== 'string'", 'false']
])
group('session-store', 'race', [
  ['remove reload fence', '[scope[closing], this.tail]', '[this.tail]']
])
group('tab-manager', 'property', [
  [
    'zero history fallback',
    "integer('maxClosedTabs', 0, 10)",
    "integer('maxClosedTabs', 0, 10) || 10"
  ],
  ['ignore limits', 'Math.max(minimum, n)', 'n']
])
group('tab-manager', 'race', [
  ['early navigation', 'if (this.stopped && !this.interacted) return', ''],
  [
    'ignore live edits',
    'state.merge(resume, this.changedDuringLoad)',
    'state.restore(resume)'
  ],
  [
    'erase startup tombstones',
    'state.merge(resume, this.changedDuringLoad)',
    'state.merge(resume, new Set())'
  ],
  ['drop provisional edit', 'tab.unverified = true', 'delete tab.unverified'],
  [
    'wrong draft',
    'const target = tab.draftBody ?? text',
    'const target = this.state.tabs[0]?.draftBody ?? text'
  ],
  [
    'empty restoration',
    'const target = tab.draftBody ?? text',
    'const target = tab.draftBody || text'
  ],
  [
    'no editor check',
    'if (text !== body && text !== tab.draftBody) return',
    ''
  ],
  ['stale document', 'this.outgoing.doc === startState.doc', 'false'],
  ['lost undo', 'text !== this.saving.body', 'text === this.saving.body'],
  ['ignore revision', 'revision && revision !== saved._rev', 'false'],
  [
    'trust stale echo',
    '(!dirty(tab) || prev.revision !== next.revision)',
    'true'
  ],
  ['skip archived edit', 'if (archived)', 'if (false)'],
  ['failed save succeeds', 'this.saving && !next.error', 'this.saving'],
  [
    'wrong save',
    'this.state.saved(id, body)',
    "this.state.saved(this.current.id ?? '', body)"
  ],
  ['no extension disposal', "'editor:remove-extension'", "'editor:noop'"],
  ['no teardown', 'sub.dispose()', 'void sub']
])
group('plugin', 'race', [
  ['duplicate activation', 'if (this.manager) return', ''],
  [
    'steal layout',
    "env.components.getComponentClass('EditorLayout') === wrapper",
    'true'
  ]
])

const run = promisify(execFile)
const suites = ['storage', 'race', 'property', 'exhaustive', 'model']
async function check(m) {
  const cwd = await mkdtemp(path.resolve('dist/mutant-'))
  try {
    for (const file of ['src', 'test', 'lib', 'package.json', 'tsconfig.json'])
      await cp(file, path.join(cwd, file), { recursive: true })
    if (m) {
      const file = path.join(cwd, m.file)
      const code = (await readFile(file, 'utf8')).replaceAll('\r\n', '\n')
      if (!code.includes(m.from)) throw Error(`Stale mutation: ${m.name}`)
      await writeFile(file, code.replace(m.from, m.to))
    }
    const selection = m
      ? [[m.suite], suites.filter(s => s !== m.suite)]
      : [suites]
    for (const tests of selection) {
      try {
        await run(
          process.execPath,
          [
            '--import',
            'tsx',
            '--test',
            '--test-reporter=tap',
            ...tests.map(s => `test/${s}.mjs`)
          ],
          { cwd, timeout: 45000, maxBuffer: 8 * 1024 * 1024 }
        )
      } catch (e) {
        if (e.killed) return 'timeout'
        if (
          m &&
          /failureType: 'testCodeFailure'/.test(e.stdout) &&
          /location: '.*\.mjs:(?!1:1')\d+:\d+'/.test(e.stdout) &&
          !/ERR_MODULE_NOT_FOUND|TransformError|SyntaxError:/.test(e.stdout)
        )
          return 'killed'
        throw Error(
          `Invalid run: ${m?.name ?? 'control'} ${e.stdout?.match(/not ok [\s\S]{1,750}/)?.[0] ?? e.stdout?.slice(-750)} ${e.stderr}`
        )
      }
    }
    return m ? 'survived' : 'control'
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}
await mkdir('dist', { recursive: true })
if ((await check()) !== 'control') throw Error('Control timed out')
const results = { killed: [], survived: [], timeout: [] }
const queue = mutants.values()
async function worker() {
  for (const mutant of queue) {
    const result = await check(mutant)
    results[result].push(mutant.name)
    console.log(result, mutant.name)
  }
}
const workers = await Promise.allSettled([worker(), worker(), worker()])
for (const worker of workers)
  if (worker.status === 'rejected') throw worker.reason
console.log(
  `${results.killed.length}/${mutants.length} killed, ${results.survived.length} survived, ${results.timeout.length} timed out`
)
if (results.killed.length !== mutants.length) process.exitCode = 1
