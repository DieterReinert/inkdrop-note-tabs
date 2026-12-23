# Pre-release migration verification

**Both packages passed in real Inkdrop Desktop on Windows and Linux.** All 12 configurations installed the compatible update from a local registry, recovered an intentionally empty draft after a forced restart and retained the last edit across a normal quit. The oldest verified Desktop is 6.1.5. These checks ran before publication.

## Desktop guest runs

| Desktop x64 | CommonJS 0.1.1 | Native ESM 0.2.0 |
| --- | --- | --- |
| Windows | 6.1.5, 6.2.0, 6.3.0, 6.4.0 | 6.5.0, 6.5.1 |
| Linux (Ubuntu 24.04 under WSL2, Xvfb) | 6.1.5, 6.2.0, 6.3.0, 6.4.0 | 6.5.0, 6.5.1 |

`test/desktop.mjs` launches a fresh child process in `INKDROP_TEST_MODE=1` with a disposable profile containing spaces and Japanese characters. It checks the version, Test Mode label, two demo notebooks, profile, package root, loaded version and CSS. Playwright connects only to this child. The harness blocks protocol registration and outbound main-process TCP except the optional loopback registry, disables Chromium background networking and uses a dead proxy. Linux also used a loopback-only network namespace and a private display.

- Three synthetic notes exercised switching, focus, middle-click, close buttons, history, all four shortcuts, wrapping, edit/preview/side-by-side and the full, slim and distraction-free layouts. The test also invoked all four native Navigate menu callbacks. Playwright sends physical key codes; on the Windows keyboard Inkdrop mapped `KeyZ` to W. This does not test OS-level shortcut interception or physical menu clicks.
- The test checks the Unicode edit and reversed selection in the session after disabling the plugin, the editor after re-enabling, a real save in the guest database, live limits of one tab and zero history, and stylesheet removal and re-registration.
- Before killing the child, the test waits for the empty draft and nonempty base in `session.json` and checks the base in the database. A fresh process must load that base, restore the empty edit as dirty and retain tab order and identity. This tests a **completed checkpoint**, not power-loss durability.
- Each configuration ran all four activation/teardown orders with Status Kanban 0.1.4, including opening a card, closing a tab on the board, using the remaining plugin and returning to one editor. The test substitutes a guest ID in a conflicting 0.1.0 fixture and checks the recovery row and newer saved body. A second case renames and changes an inactive note through `localDB.notes.put`, opens it, then deletes it through `remove`. The tab disappeared and the old draft and base remained in recovery. These are real local database events, not live synchronization.
- The harness edits the document and calls Electron's `app.quit()` without waiting for the plugin debounce. Each process exited with code zero. The next launch found the edit in the editor and guest database in all 12 cases. Inkdrop itself saved it, so this does **not** establish that shutdown awaits plugin writes. Finally, `core:new-note`, keyboard input and first save kept one tab with the same note ID.

**Why the dirty dot sometimes disappeared.** On Windows 6.1.5, a restart trace showed the restored empty edit marked dirty at 802 ms, a host save at 814 ms, database revision 2 at 820 ms and a clean tab at 835 ms. Reading the database confirmed the empty edit was saved. A late locator could miss the entire dirty interval. This reproduces the symptom seen earlier on Windows, where the database was not recorded. The test now observes the initial dirty state in the renderer, triggers blur and requires a save for that same ID, an empty database body and a clean tab. It also accounts for Desktop's delayed selection restore and blur after mode changes.

## IPM installation and rollback

**Local registry, real installers.** `test/registry.mjs` serves the original 0.1.0 archive and both candidates over HTTP on loopback. It assumes full version history with 0.2.0 listed as latest. With `--ipm`, each Desktop process uses its own IPM client with only the registry address redirected. It installs 0.1.0, checks the update offer, upgrades, checks that no further update is offered and exits. The harness verifies both downloads and client headers, compares every installed file against staging and starts the updated plugin in a fresh process. This exercises the installer, not the Preferences UI or an in-place hot upgrade.

`test/ipm.mjs` separately ran the published IPM libraries 1.0.6, 1.1.3, 1.1.6 and 1.2.0 on both OSes. Each run made 31 archive downloads. The seven 6.x inputs (6.0.0 plus the six versions above) selected the matching release, accepted the matching pin, rejected the opposite pin without changing files and upgraded from 0.1.0. Versions 5.11.10 and 7.0.0 had no compatible release. The 6.4.0 → 6.5.1 client transition offered and installed 0.2.0. On return to 6.4.0 there was no downgrade offer, but direct update installed 0.1.1. A session fixture survived replacement and uninstall byte-for-byte. Development links resolved to the staged directory. These are version inputs, not additional Desktop runs.

**Live registry, published packages only.** On Windows, IPM 1.2.0 installed the published Note Tabs 0.1.0 into temporary directories with host inputs 6.0.0, 6.4.0 and 6.5.1. Each entry matched the original download and no update was offered. As a split-release control, the same clients checked a Code Runner 0.1.0 manifest and received offers of 0.1.1, 0.1.1 and 0.2.0 respectively. This cannot establish how the service will handle unpublished Note Tabs versions.

## What was exercised

Run date: 2026-12-23. Node 22.18.0, npm 10.9.3, TypeScript 6.0.2, `@inkdropapp/types` 0.3.1, React/React DOM 19.3.1, CodeMirror state 6.7.6/view 6.44.4 and Playwright 1.66.1. The implementation under test is `f72f9d3`. The original build, lint and type check passed before changes. The original generated JS totaled 39,359 bytes in the Windows checkout (CRLF).

| Check | Result and scope |
| --- | --- |
| `npm test` | 71 passed. Two builds, 11 baseline regressions each, controlled editor and lifecycle races, storage faults, Unicode and configuration properties. |
| `npm run test:model` | 6 passed. Independent tab ledger, whole-plugin lifecycle model and bounded enumeration. |
| `npm run test:compatibility` | 6 passed. Differential behavior, migrations, actual process interruption, ranges, offline packing and extraction. |
| `npm run test:e2e` | 16 passed with Status Kanban; 12 without it. Real Chromium, React Strict Mode and CodeMirror, simulated Inkdrop APIs and note data. |
| `npm run test:coverage` | 55 rerun checks. c8: 84.27% lines, 90.03% branches, 96.05% functions. `tabs.ts` 97.86% lines, `session-store.ts` 98.83%, `tab-manager.ts` 90.19%. Browser executions are not included. |
| `npm run test:mutation` | 58 deliberate faults, 58 killed (100% of this set), 0 surviving, 0 equivalent identified, 0 timed out, 0 uncovered. |
| `npm run test:performance` | 3 passed: 0.1.0, modern and legacy. See timings below. |
| `npm run test:soak` | 2 passed per OS, 30 seconds per build. Windows: 874,368 actions, 6,831 reloads and 854 deliberately failed writes. Linux: 2,143,616 actions, 16,747 reloads and 2,094 deliberately failed writes. Tracked resources returned from 17 to zero in every run. |

The main gate passed all 99 tests on each OS with Status Kanban enabled. The four board cases run only when `KANBAN_PATH` is set. Coverage, mutation, performance and soak also passed separately on both systems. The CI workflow defines a read-only Windows/macOS/Linux gate and manual extended checks. It was not run remotely.

The staged distributions have no runtime npm dependencies. `npm audit --omit=dev` reported zero findings. A full audit still reported five moderate development-tree findings involving `glob` and `minimatch` via Inkdrop types and c8. The suggested forced downgrade of the Inkdrop typings was not applied.

### Characterization and upgrades

The test harness extracts the original committed JS and manifest from `7399fa36976400c5e584355fa316aec743cf73bb` using Git, not a rebuilt copy. `test/compatibility.mjs` normalizes the two timestamps and compares navigation, open command payloads, drafts, history, selections, modes and serialized output. It also checks the five defaults, all six commands and palette visibility, four bindings and menu order. The common trace matched. The original paired with each new reader/writer, and the two new builds read one another's files repeatedly. `test/fixtures/0.1.0.json` is a mixed original v1 session. Empty, closed-only, invalid, deleted, Unicode and large cases also run as constructed inputs. There is no known earlier supported schema to convert. Unsupported versions are protected, not guessed.

The original failed 11 targeted assertions: incoming active tab at limit one, zero history, immutable snapshots, Redux edit versus save, stale editor after close, store-before-editor navigation, live limits, late layout refresh, double activation, closed-only restoration and trimming around the persisted active ID. All pass on both replacements. Additional intentional differences include stable tie breaking, dirty overflow recovery, conservative conflict handling, main-window-only writes, host-managed styles, keyboard navigation, visible focus and tracking real edits separately from cursor motion. No unexplained difference remained in the shared trace.

### Randomized, bounded and adversarial cases

- fast-check seed `0x6501`: 10,000 encoding/selection/round-trip samples plus 10,000 structured and raw malformed-input samples. The UTF-8 oracle is Node's byte counter, independent of browser `TextEncoder`. The suite includes mixed Markdown, combining marks, CJK, emoji, lone surrogates and the 1 MiB boundary ±1 byte. It rejects every truncated prefix of a representative document.
- Seed `1952539251`: 3,000 sequences and 116,969 actions against a separate note ledger, including invalid targets, edits, saves, removal, history, opening, relative navigation, limits, modes, settings and restoration. Seed `65010`: another 1,000 sequences and 22,973 actions against the built modern plugin, checking visible documents, toggles, activation, quit, persistence and reload. fast-check shrinks failing sequences. The smaller lifecycle model deliberately keeps all three notes within the limits; the first model exercises overflow.
- All ordered subsets of five IDs with each active position: 1,306 states, 48,322 transitions and 53,546 relative queries. Separately, three IDs with every dirty mask, open/history split and active position: 445 states × 12 limit pairs = 5,340 cases, 21,360 transitions. This is bounded exploration, not proof for arbitrary histories.
- 101 rows cover every pair across build, editor mode, open and closed limits, restoration, draft persistence, selection direction, dirty/empty/exact/oversize input, late startup and missing/corrupt/future files. Other dimensions run separately: version ranges, two themes × two widths, three main layouts, and both plugin start orders × both stop orders. No simulated OS label stands in for another OS.
- Controlled promises, fake timers and real temporary files distinguish 299/300/301 ms, continuous input, idle time, pending B then A, reverse completion, pending initialization and reactivation, partial writes, bad reads and failed replacements. A child exits during debounce, before a write, after a partial write, before rename or after rename. The other adapter restarts on the resulting files. This does not simulate a power cut inside an OS rename, every possible interruption point or IPC teardown.
- Regressions cover a late database result for an intentionally empty edit, undo during a pending save followed by eviction, older Redux mirrors, revision mismatch, early cursor events, missing-note errors, shutdown before initialization and unmounted editor listeners. Tests compare edits against their original note IDs and check sentinel content never reaches plugin notifications.

The mutation runner uses disposable copies, a passing control, explicit source substitutions and real test failures. It rejects stale substitutions and compilation/import failures. It targets boundaries, selection direction, active and neighbor choice, duplicate prevention, privacy, empty edits, save identity, stale listeners, revision checks, write ordering, recovery and cleanup. Initial survivors led to tests for cancellation before initialization and failed saves after body mirroring. The score covers the listed hand-seeded faults only; it is not a Stryker score or a measure of every possible mutation.

### Browser and coexistence

The browser imports the actual `lib/index.js` under the inspected CSP and a shared import map, without Node, Electron, a CommonJS loader or a global Inkdrop object. The optional [Status Kanban](https://github.com/DieterReinert/inkdrop-status-kanban/tree/6b45e1da7216939deb9d0337654436beb1dc5a79) run supplies its required legacy global. The sibling build and styles are read-only. The tests cover opening a card, returning to a draft, closing via command on the board, both teardown orders and three further enable/disable cycles per order. With Kanban outside the tabs wrapper the board replaces the strip; in the opposite order the strip stays above the board. Both return to one editor. Light/dark captures at 1280 CSS px (1×) and 360 px (2×) show active scroll position, focus, truncation and dirty indicators. The test host handles key events, storage, layouts and database notifications.

### Performance trade-off

Windows harness median/p95 milliseconds over 20 trials after one warm-up, 10 tabs with a 1 MiB target and 1 KiB neighbors. The tests time Node-hosted CodeMirror state, command handling and real local files, not DOM painting or Desktop IPC.

| Operation | 0.1.0 | Modern | Legacy |
| --- | ---: | ---: | ---: |
| Switch | 1.16/1.60 | 1.17/2.97 | 1.21/2.91 |
| Cursor | 0.012/0.018 | 0.016/0.029 | 0.013/0.021 |
| Edit | 0.55/0.78 | 0.14/0.15 | 0.12/0.14 |
| Close | 0.82/2.30 | 0.04/0.06 | 0.03/0.05 |
| Flush and teardown | 7.59/9.62 | 17.67/19.80 | 17.47/19.11 |
| Restore | 6.27/10.84 | 10.26/11.52 | 9.83/11.27 |

Flush and restore cost more. The new path verifies the temporary contents and replaces the primary rather than directly rewriting it, and checks for interrupted files on startup. The 1 KiB modern flush median was 6.34 ms versus 0.86 ms originally. The suite also ran 1, 10, 25, 50, 100 and 250 tabs, 100 KiB and 5 MiB documents, 10,000 switches and 10,000 open/close cycles per build. The 5 MiB body correctly exceeded the default cap. Post-GC heap increased by about 0.9 and 1.3 MiB in the short modern and legacy soaks respectively. This is not a long-term leak assessment.

Offline `npm pack` and extraction yielded eight files each, byte-matched to an independent rebuild. Modern JS: 42,965 bytes; legacy JS: 45,017 bytes. The final Windows npm archives were 28,027 and 28,607 bytes respectively. The Desktop upgrade runs used the same staging trees packed by IPM 1.2.0's `createTarball` method, 28,092 and 28,683 bytes. That local experiment exposed the private class with an in-memory export and invoked validation and packing only. No publishing or upload method ran. Archive sizes depend on the packer and checkout line endings.

## Reproduce locally

Use full Git history. From a fresh checkout, install with `npm ci` and `npx playwright install --only-shell chromium` (add `--with-deps` on a fresh Linux runner). Run `npm run test:pr` for the regular gate or `npm run test:all` for the extended run. `npm test` rebuilds both packages first. To run a suite alone, build first. `SOAK_MS` sets the total soak duration in milliseconds.

```powershell
$env:KANBAN_PATH = (Resolve-Path ..\inkdrop-status-kanban).Path
npm run test:all
git diff --exit-code -- lib
```

To reproduce **expected failures** against 0.1.0 only, set `REPRO_ORIGINAL=1` for `node --test test/regression.mjs`. Clear it before the green run. `BASELINE_ONLY=1` selects just the original in the differential trace and benchmark. The browser writes synthetic screenshots to `.amp/in/artifacts/`. No real account, credentials, notes or live profile are required.

The Desktop harness is opt-in, outside `test:all`. Use a trusted extracted test build with verified guest-mode support in a disposable environment, Node 22 and `tar`. Never substitute a personal profile. Redirecting `userData` alone does not isolate the OS credential store. Set `KANBAN_PATH` as above for the board cases, or leave it unset for the standalone run. Example from the repository root:

```powershell
npm run build
New-Item -Force -ItemType Directory .amp/in/artifacts | Out-Null
npm pack ./dist/legacy --ignore-scripts --offline --pack-destination .amp/in/artifacts
npm pack ./dist/modern --ignore-scripts --offline --pack-destination .amp/in/artifacts
node test/desktop.mjs 6.5.1 C:\lab\6.5.1\app\Inkdrop.exe
```

On Linux, use the same archives and run e.g. `xvfb-run -a node test/desktop.mjs 6.4.0 /opt/Inkdrop/inkdrop` in an isolated environment. The harness removes its temporary profile on exit. To repeat installer checks with the npm archives above, cache the published original and an IPM library first. The registry fixture checks the original archive's SHA-256. The test itself needs only loopback access.

```powershell
curl.exe -qfsSL https://api.inkdrop.app/v2/packages/note-tabs/versions/0.1.0/tarball -o .amp/in/original.tgz
npm install --prefix .amp/in/ipm --no-save --ignore-scripts @inkdropapp/ipm@1.2.0
node test/ipm.mjs .amp/in/ipm
node test/desktop.mjs 6.5.1 C:\lab\6.5.1\app\Inkdrop.exe --ipm
```

**Remaining limits.** The official 6.0.0 Windows and Linux download URLs returned HTTP 403 and the available Flathub history stopped before that release. A 6.0.0 installer input does not verify that Desktop runtime. macOS, live account synchronization, the public rollout of the candidates and the future Node-disabled Desktop remain unverified. Current Desktop exposes Node. The separate Chromium runs tested the modern module without it. Follow the [release gates](migration.md#release-and-rollback-gates) before distribution.
