import assert from 'node:assert/strict'
import { mkdir, rm, rmdir } from 'node:fs/promises'
import test from 'node:test'
import { distribution, host, ids, note, original, turn } from './host.mjs'

const kinds = process.env.BASELINE_ONLY ? ['original'] : ['modern', 'legacy']
const duration = Number(process.env.SOAK_MS ?? 60_000) / kinds.length
const seed = 0x74616273

for (const kind of kinds) {
  test(`${kind}: mixed session soak, seed ${seed}`, async t => {
    assert.ok(Number.isFinite(duration) && duration > 0)
    let state = seed
    const pick = n => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return Math.floor((state / 2 ** 32) * n)
    }
    const plugin =
      kind === 'original' ? await original(t) : await distribution(kind)
    const config = { maxClosedTabs: 5 }
    const h = await host(t, kind, config)
    const notes = Array.from({ length: 32 }, (_, i) => note(`note:${i}`))
    const db = new Map(notes.map(n => [n._id, n]))
    const open = h.open
    h.open = (id, mode) => open(id, mode, db.get(id))
    let errors = 0,
      steps = 0,
      reloads = 0,
      edits = 0,
      saves = 0
    const unexpected = []
    h.env.notifications.addError = reason => {
      if (/could not persist/.test(reason)) errors++
      else if (
        !/exceeds the Note Tabs size limit|Recovered an interrupted/.test(
          reason
        )
      )
        unexpected.push(reason)
    }
    let m = await h.start(plugin)
    h.open(notes[0]._id)
    const live = h.count()
    const heap = () => {
      global.gc()
      return Math.round(process.memoryUsage().heapUsed / 1024)
    }
    const before = heap()
    const start = performance.now()
    try {
      do {
        h.configure('maxTabs', 2 + pick(15))
        h.configure('persistDirtyDrafts', pick(4) !== 0)
        h.configure('maxPersistedDraftBytes', pick(2) ? 1024 : 4096)
        const existing = ids(m.getSnapshot().tabs)
        h.open(notes.find(n => !existing.includes(n._id))._id)
        await turn()
        for (let i = 0; i < 128; i++) {
          steps++
          const { activeTabId: id, tabs } = m.getSnapshot()
          const op = pick(10)
          if (op < 3) {
            const target = notes[pick(notes.length)]._id
            const mode = pick(2) ? 'edit' : 'sideBySide'
            if (ids(tabs).includes(target)) h.command('activate-tab', target)
            else h.open(target, mode)
          } else if (op === 3) h.command('open-next-tab')
          else if (op === 4 && tabs.length > 1) h.command('close-current-tab')
          else if (op <= 5) h.command('reopen-closed-tab')
          else if (op === 6) {
            const view = h.env.getActiveEditor()
            view.dispatch({
              selection: { anchor: pick(view.state.doc.length + 1) }
            })
          } else if (op === 7) {
            saves++
            h.state.editingNote = { ...h.state.editingNote, body: h.body() }
            h.state.editor.savingNoteId = id
            h.emit('store')
            const saved = {
              ...db.get(id),
              body: h.body(),
              _rev: `${steps + 1}-a`
            }
            db.set(id, saved)
            h.state.editingNote = saved
            h.state.editor.savingNoteId = null
            h.emit('store')
          } else {
            edits++
            h.edit(pick(5) ? `draft ${steps}\n` + 'é'.repeat(pick(1024)) : '')
          }
          await turn()
          const snapshot = m.getSnapshot()
          const active = snapshot.tabs.find(
            tab => tab.noteId === snapshot.activeTabId
          )
          assert.ok(active && snapshot.tabs.length <= config.maxTabs)
          assert.equal(new Set(ids(snapshot.tabs)).size, snapshot.tabs.length)
          assert.equal(active.noteId, h.state.editingNote._id)
          assert.equal(h.body(), active.draftBody ?? db.get(active.noteId).body)
          if (op === 7) assert.equal(active.draftBody, null)
          assert.equal(h.count(), live)
        }

        // A directory at the synthetic session path rejects both direct and atomic writes.
        const fail = reloads % 8 === 1
        if (fail) {
          await rm(h.file, { force: true })
          await mkdir(h.file, { recursive: true })
        }
        const snapshot = m.getSnapshot()
        const previousErrors = errors
        await h.stop(plugin)
        assert.equal(h.count(), 0)
        assert.deepEqual(unexpected, [])
        assert.equal(errors - previousErrors, Number(fail))
        h.open(null)
        if (fail) await rmdir(h.file)
        h.calls.length = h.updates.length = h.messages.length = 0
        m = await h.start(plugin)
        reloads++
        if (!fail) {
          const disk = await h.read()
          assert.deepEqual(ids(disk.tabs), ids(snapshot.tabs))
          assert.ok(disk.closedTabs.length <= config.maxClosedTabs)
          const restored = m.getSnapshot()
          assert.deepEqual(ids(restored.tabs), ids(snapshot.tabs))
          assert.equal(restored.activeTabId, snapshot.activeTabId)
          for (const [i, tab] of snapshot.tabs.entries()) {
            const keep =
              config.persistDirtyDrafts &&
              tab.draftBody !== null &&
              Buffer.byteLength(tab.draftBody) <= config.maxPersistedDraftBytes
            assert.equal(
              disk.tabs[i].draftBody,
              keep ? tab.draftBody : undefined
            )
            assert.equal(
              restored.tabs[i].draftBody,
              keep ? tab.draftBody : null
            )
          }
        }
      } while (reloads < 2 || performance.now() - start < duration)
    } finally {
      if (plugin.manager) await h.stop(plugin)
      h.open(null)
      t.diagnostic(
        `${steps} steps, ${edits} edits, ${saves} saves, ${reloads} reloads, ${errors} storage errors, resources ${live}→${h.count()}, heap ${before}→${heap()} KiB`
      )
    }
    assert.equal(h.count(), 0)
    assert.ok(edits && saves && errors)
  })
}
