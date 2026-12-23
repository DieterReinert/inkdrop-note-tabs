# Changelog

## 0.2.0 (Inkdrop 6.5–6.x) and 0.1.1 (Inkdrop 6.0–6.4) · 2026-12-23

Both builds keep the same commands, shortcuts, setting names and defaults. The 6.5 build uses native ES modules, Inkdrop's filesystem and browser APIs. Earlier 6.x releases use a separate CommonJS package from the same source.

- Keep drafts, including an intentionally cleared note, associated with the correct editor while switching, saving and reloading. Keep conflicting text for recovery instead of replaying it over a newer note.
- Honor one open tab and zero history, retain the selected tab when reducing limits, and restore history even after closing the last tab. Keep eligible overflow drafts outside the history limit.
- Verify temporary writes before replacing a session, serialize reloads and preserve unknown or damaged files. Save important work before quitting: Inkdrop may exit before a final write completes.
- Refresh the existing main layouts on activation, respect later component replacements, and clean up extensions, listeners and commands. Improve keyboard focus and active-tab visibility in overflowing strips.

Before reverting to 0.1.0, back up the session directory and copy out recovery drafts. See [recovery instructions](README.md#drafts-and-recovery) and [release gates](docs/migration.md#release-and-rollback-gates).

## 0.1.0

Initial CommonJS release for Inkdrop 6.
