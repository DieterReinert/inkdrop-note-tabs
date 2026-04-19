# note-tabs

Browser-like note tabs for [Inkdrop](https://www.inkdrop.app/).

Open multiple notes as tabs in a single window, switch between them quickly, reopen closed tabs, and restore your tab session after restarting Inkdrop.

To keep memory usage lower, `note-tabs` keeps Inkdrop's single-editor model. Only the active note is mounted in the editor.

![note-tabs demo](./assets/demo.png)

## Install

```sh
ipm install note-tabs
```

Then, reload the app.

## Usage

- Open notes normally from the note list, links, or commands
- Each opened note appears as a tab above the note editor
- Click a tab to switch to it
- Click `×` to close a tab
- Use the reopen button to restore the most recently closed tab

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

- `note-tabs.maxTabs`
- `note-tabs.maxClosedTabs`
- `note-tabs.restorePreviousSession`
- `note-tabs.persistDirtyDrafts`
- `note-tabs.maxPersistedDraftBytes`

## Development

```sh
npm install
npm run build
npm run lint
```
