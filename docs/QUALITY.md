# Quality and release checks

## Repeatable checks

From the D: source checkout:

```powershell
npm ci
npm run check
npm audit
$env:CARGO_TARGET_DIR = 'C:/Projects/dotfiles/src-tauri/target'
cargo test --lib --manifest-path src-tauri/Cargo.toml
npm run tauri -- build --no-bundle
```

Development server: port 4140 (HMR 4141). Do not run source edits from the C: build cache.

## Intentional safety boundaries

- Undo validates the destination tree before reversing. Replacements/merges and cancelled operations are not registered as undoable. An unsuccessful undo retains remaining work; cross-volume move undo may fail safely and require manual restoration.
- Extraction stages content before touching destination files. Conflicts require Skip, Keep Both or Replace; Replace is explicitly non-undoable. Archive links/special files and traversal paths are rejected. Safety budget: 100,000 entries / 2 GiB expanded output.
- Recursive copy/move refuses self/descendant destinations and directory reparse points rather than following potentially cyclic or external trees.
- Text preview reads at most its requested limit (hard cap 8 MiB); UI defaults to 512 KiB and discloses truncation. Copy copies only displayed text.
- DOCX/XLSX input: 32 MiB; ZIP-expanded document budget: 64 MiB / 10,000 members. Spreadsheet worker timeout: 10 seconds. Spreadsheet display cap: 32 sheets, 2,000 data rows, 128 columns.
- GitHub credentials use Windows Credential Manager. Legacy plain settings migrate only after secure storage succeeds. Ordinary export and browser persistence omit credentials; import preserves the current credential.
- Hiding sidebar sections does not disconnect accounts or remove pinned items. Restore via Settings > Sidebar.

## Desktop acceptance before release

- Columns: root → nested folder → two leaf files; no phantom column, coherent address/paste target, keyboard/F2/Space/filter/refresh behavior, selection after switching views.
- Preview: normal save, atomic replacement, pinned preview, scroll/page/sheet continuity, deleted/renamed file, rapid selection, large-file budget errors.
- Operations: same-volume and cross-volume copies/moves; existing destination collisions; cancellation; permissions; low disk space; removable and network volumes; undo after external edits.
- Dialogs: Tab/Shift+Tab stays inside, Escape closes only the top dialog, background file shortcuts do nothing, focus returns afterward.
- Settings: section visibility persists after restart, native scale and small windows remain usable, credentials never appear in shared settings JSON.
- Clean profile, installed upgrade, signed artifact policy, accurate version metadata, accessibility/screen-reader pass and sustained performance remain separate acceptance gates. Unit tests and successful packaging are not certification.

Release-specific checks and limitations: [v0.5.0](releases/0.5.0.md).
