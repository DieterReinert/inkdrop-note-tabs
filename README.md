# note-tabs

Browser-like note tabs for [Inkdrop](https://www.inkdrop.app/).

Open multiple notes as tabs in a single window, switch between them quickly, reopen closed tabs, and restore your tab session after restarting Inkdrop.

To keep memory usage lower, `note-tabs` keeps Inkdrop's single-editor model. Only the active note is mounted in the editor.

![note-tabs demo](./assets/demo.png)

## Install

Install **note-tabs** from Inkdrop's plugin preferences, then reload the app. The two builds in this checkout are release candidates. Installing from the registry gets a published version, not this checkout.

| Inkdrop Desktop | Build | Entry point |
| --- | --- | --- |
| 6.0 through 6.4 | 0.1.1, legacy CommonJS | `dist/legacy/lib/legacy.cjs` |
| 6.5 through 6.x | 0.2.0, native ES modules | `dist/modern/lib/index.js` |

Older versions of Inkdrop may hide Note Tabs in the Install list when the latest release requires a newer Desktop. If the plugin is missing, use the standalone CLI. **Set `INKDROP_VERSION` to your actual Desktop version** before installing or updating. The CLI can default to 6.0.0 even on a newer machine. For example, on 6.5.1:

```sh
INKDROP_VERSION=6.5.1 ipm install note-tabs
```

```powershell
$env:INKDROP_VERSION = '6.5.1'
ipm install note-tabs
```

Use one build at a time. Before updating, disabling, or downgrading, save important notes and back up the session files described below. After changing Desktop versions, update Note Tabs too. If you return to an older Desktop, reinstall the compatible build. Inkdrop won't offer a downgrade in the updates list. Do not install the repository root on 6.0–6.4.

## Usage

- Open notes normally from the note list, links, or commands
- Each opened note appears as a tab above the note editor
- Click a tab to switch to it
- Click `×` or middle-click a tab to close it
- Use the reopen button to restore the most recently closed tab
- Use Left, Right, Home or End on a focused tab, then Enter or Space to select it

## Keybindings

Default keybindings:

```json
{
  "body": {
    "ctrl-tab": "note-tabs:open-next-tab",
    "ctrl-shift-tab": "note-tabs:open-prev-tab",
    "ctrl-shift-t": "note-tabs:reopen-closed-tab",
    "ctrl-shift-w": "note-tabs:close-current-tab"
  }
}
```

## Configuration

| Setting | Default | Effect |
| --- | --- | --- |
| `note-tabs.maxTabs` | `12` | Minimum 1. Keep the active note. Evict the least recently viewed clean tab first, then an inactive dirty tab if necessary. |
| `note-tabs.maxClosedTabs` | `10` | Minimum 0. Zero disables reopen history. |
| `note-tabs.restorePreviousSession` | `true` | Read and write the main window's session. Turning it off leaves existing files alone. |
| `note-tabs.persistDirtyDrafts` | `true` | Include eligible unsaved bodies and their saved originals. Turning it off omits both on the next successful session write. |
| `note-tabs.maxPersistedDraftBytes` | `1048576` | Inclusive per-draft UTF-8 byte limit, minimum 1024. Larger edits stay in memory only. |

## Drafts and recovery

A dot indicates an unsaved body, including an intentionally empty one. Note Tabs never asks Inkdrop to save a note. Inkdrop can save restored edits when you switch notes, the editor loses focus or the app quits. The dot disappears after Inkdrop saves the edit. **Save important work before quitting.** Draft recovery depends on your settings, available storage and how much time Inkdrop has before it exits.

The main window stores a local, **plain-text** session at `<userDataPath>/plugins/note-tabs/session.json` under Inkdrop's user data directory. This is separate from the installed package. It contains IDs, titles, notebook IDs, timestamps, modes and selections. Treat it and any adjacent `.tmp` or `.recovery` files as private. Don't attach them to a bug report.

- If a dirty note falls out of history, open the same note to recover the draft when its saved text still matches. The history limit doesn't delete unsaved work.
- If the saved text changed, Note Tabs keeps the conflicting version separately rather than applying it over newer text. With eligible persistence, look for `recovery` entries in `session.json`. Compare `draftBody` with `savedBody` and the current note. Copy wanted text to a **new** note first. An empty `draftBody` means the text was cleared deliberately.
- If a storage warning appears, keep Inkdrop open and copy live edits somewhere safe. Back up all three files before making repairs. If the main file is corrupt or from a newer version, Note Tabs stops writing. Recover text from copies, move the damaged files aside and reload only after saving your work. Never replace a good file with a partial write.

The two new builds share the original version-1 session format. **0.1.0 does not preserve the additional recovery records** when it rewrites a file. Recover those drafts before rolling back to it.

## Development

Use a full Git checkout, Node 22.18 or a compatible newer release, npm and `tar`. Tests use synthetic notes and temporary files. The browser tests require Playwright Chromium.

```sh
npm ci
npx playwright install --only-shell chromium
npm run test:pr
npm run test:all
```

`npm run build` regenerates the tracked `lib` files and stages each complete plugin under `dist`. For development, link **one** staged package with `ipm link ./dist/modern --dev` or `ipm link ./dist/legacy --dev` in a disposable Inkdrop profile with Development Mode enabled. Rebuild and reload after changes. Use the package name `note-tabs` when unlinking.

See the [migration and release guide](docs/migration.md) for the compatibility evidence and release gates, and the [verification report](docs/verification.md) for test commands, results and limitations.
