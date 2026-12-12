# Dropzone: one plugin, one chunked pipeline for the buttons and the drag gesture

Merge of big-upload v0.3.0 into Dropzone (CEO decisions, 2026-12-11/12).

## Decisions

1. **One plugin.** id `dropzone`, name "Dropzone". big-upload's chunked-upload
   mechanism (4 MB pieces, `begin`/`chunk`/`finish`/`cancel`, resume within
   10 minutes, `name (2)` collision rule) becomes the single pipeline for BOTH
   the composer buttons and the new drag gesture.
2. **Button hook: `registerAction` with `placement: "composer"` — not
   `registerReplacement` composer.** Reasons:
   - The upload UX depends on the host task card (`composer.startTask`,
     `task.update` progress, `task.propose(..., { insert: true })` with a
     single undo step). A replacement composer has no task card — `startTask`
     throws there — so a replacement would lose progress, Cancel, and the undo
     receipt, or reimplement them.
   - A replacement composer also means rebuilding the built-in editor surface
     (draft, mentions, paste, admission, disabled states) to swap one button.
   - `registerAction` renders a compact toolbar button after the attachment
     menu, survives host updates, and is the hook big-upload v0.3.0 already
     proved on this host version.
   To satisfy "replaces, not an addition beside it": the default add-files
   control (`.agent-chat__attach-menu` inside the composer footer) is hidden by
   a class-name CSS patch in `control-ui.css` — the same class-name-risk
   approach as the New Chat toolbar patch. If the host renames the class, the
   default button reappears beside ours and nothing breaks; `test/e2e.mjs`
   guards that the control is hidden in a chat.
3. **Mechanism supersession.** ADR 0002 routed the recursive walk through the
   Gateway attachment pipeline. Superseded: dropped files ride the chunked-upload
   pipeline instead (one job per dropped item, sequential queue), because that
   is the pipeline that survives big folders, resumes, and collision-renames.
   Relative-path preservation and the workspace copy under
   `<workspace>/uploads/<name>/...` are unchanged from ADR 0002's intent.
4. **Caps supersession.** The intake caps (256 files / 256 MiB, ADR 0002) are
   superseded by merged config: `maxMb` (default 1024, range 1–20480, one file
   or folder total) + `maxFiles` (default 10000). The CEO veto of filtering
   recorded in ADR 0002 stands: the walk has no filters; overflow becomes a
   dismissible Rejection toast naming the rejected items, never a silent
   truncate.
5. **Drop-zone mechanics.** `DataTransferItemList` +
   `webkitGetAsEntry()`/`getAsFileSystemEntry()` (flat `getAsFile`/`files`
   fallback); recursive walk with no filtering (dotfiles, `node_modules`
   included); symlink visited-set guard (entry identity + path sets, depth
   backstop); empty directories contribute nothing; feeds the same pipeline.
   The drop never sends by itself — paths land in the composer draft.
6. **Kept from big-upload:** resume-within-10-min semantics, `name (2)`
   collision rule, 4 MB pieces, the New Chat toolbar class-name patch
   (`src/new-chat.ts`) and its regression test (`test/new-chat.mjs`).

## Consequences

- Gateway methods are `dropzone.*`; config is `plugins.entries.dropzone.config`.
- `src/pure.ts` holds the DOM-free logic (walk, caps messages, rejection toast
  text, draft/path formatting); `test/unit.mjs` covers it with ≥90% coverage.
- **Status (2026-12-12, CTO note at skeptic review):** big-upload was uninstalled
  after proof-of-live (final build loaded, `plugins doctor` exit 0, gateway log
  clean — runbook V5/V8), *before* CEO acceptance; the original plan retired it
  after acceptance. Dropzone is the sole upload plugin. Rollback: reinstall from
  `~/src/big-upload/package/` (0.3.0).
