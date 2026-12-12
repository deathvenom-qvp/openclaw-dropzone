# Dropzone — Exploratory QA Report

Date: 2026-12-12 · Runtime: Node v26.14.0 (the Gateway's node, resolved via the PATH trick in `test/run.sh`)
Probes (run from the project root, against a start-of-run snapshot copy of `dist/index.js`):

| Probe | Checks | Result | Exit code |
|---|---|---|---|
| `.scratch/qa/probes/probe-pure.mjs` (committed 505ef23; flows 1, 2, 7, 8, 9, 10 + collectDropped/format edges) | 37 | ALL PASSED | **0** |
| `.scratch/qa/probes/probe-gateway.mjs` (flows 3, 4, 5, 6 + safeName/publish/stale-part/limits edges) | 70 | ALL PASSED | **0** |

Both probes re-run green against the current `dist/` in the same session.

## Flow verdicts

| # | Flow | Verdict | Checks |
|---|---|---|---|
| 1 | Empty-folder drop | **Clean bill** — empty folders and folders of only empty subfolders contribute nothing; mixed drops keep order; empty folder vanishes | 1a–1c |
| 2 | Single-file drop | **Bug — Finding B** (happy path clean: zero-byte files collect, entry-less items skipped, null `file()` keeps siblings, directory-without-reader contributes nothing; the walk-error path is unhandled) | 2a–2f |
| 3 | maxFiles cap | **Bug — Finding A** (all functional checks green: exact-cap boundary, cap+1 rejection naming both counts with zip advice, no part left behind, 10,000/10,001 default boundary, single file bypasses the cap, maxFiles=1/0 edges; only blemish is the "1 files" grammar at the 1-file/maxFiles=0 edge) | 3a–3h |
| 4 | maxMb cap | **Clean bill** — exact-cap boundary accepted, one byte over rejected with ceil'd size, "file"/"folder" wording, maxMb=0 accepts an all-empty folder (0 > 0 is false), 1024 MB default boundary, `uploads.enabled=false` turns begin away | 4a–4i |
| 5 | Name collision "(2)" suffix | **Clean bill** — file/folder/cross-type collisions get "(2)" with both trees intact, extension kept, extension-less safe, ".env"→"env" then "env (2)", third copy "(3)", safeName table (empty/./.. /separators/SMB-illegal/control chars/trailing dot+space/60+20 truncation/unicode kept), 1000-collision cap message, sanitize-identical collision named, case-sensitive fs keeps README/readme distinct | 5a–5l |
| 6 | Resume after disconnect | **Clean bill** — lost-reply resend is idempotent (no double-write), correct offset continuation, repeated finish returns the same path, out-of-order/past-end/zero-byte/negative-offset chunks refused, incomplete finish and post-cancel chunks get the expired message, unknown-id cancel is a no-op, MAX_ACTIVE=4 with slot freed on completion, CHUNK_FILES=200 hostile-chunk backstop, oversized base64 refused, >24h UUID parts swept on begin while fresh/non-UUID parts are kept, same-offset new bytes on resend ignored, zero-byte single file and empty file list refused, malformed/65-char agentId refused | 6a–6cc |
| 7 | Symlink cycle | **Clean bill** — identity cycle, path cycle, mutual a↔b cycle, duplicate sibling links, and fresh-object cycles all terminate with each file exactly once; the last one ends at the depth backstop without hanging | 7a–7e |
| 8 | Dotfiles | **Clean bill** — dotfiles and dotted folders (.env, .git, ..dots, .hidden) walk unfiltered at every level; collectDropped keeps dotted paths relative to the drop root | 8a–8b |
| 9 | Deep nesting | **Clean bill** — 100-deep chain walks fully (101 files), the depth-100 file carries its full path, a 101-deep file is cut by the backstop, a 99-deep tree walks fully | 9a–9d |
| 10 | MAX_DEPTH backstop | **Clean bill** — a 400-deep chain terminates at exactly 100 file levels, promptly (no silent stall), nothing deeper than 100 directories survives | 10a–10c |

## Findings

### Finding A — `tooManyFiles` lacks singular handling (cosmetic) — duplicate observation marked

- **Where:** `src/limits.ts:3` (`tooManyFiles`), surfaced through the browser-side cap check (`src/pure.ts` re-export) and the Gateway `begin` check (`src/index.ts:56`).
- **Repro:** set the dropzone plugin config `maxFiles: 0`, then drop a folder containing exactly one file (or call gateway `begin` with a one-file folder). The rejection toast reads:
  `The folder has 1 files, over the 0 limit. Zip it and use Upload large file instead.`
  Expected: "1 file". `countFiles` pluralizes correctly; `tooManyFiles` interpolates `${count} files` unconditionally.
- **Reachability:** only when count=1 and max=0 (the message requires count > max), hence a config edge.
- **Duplicates:** observed independently twice — probe-pure E11 (`tooManyFiles(1, 0)`) and probe-gateway 3h (Gateway message for the same edge). One bug, two observations.
- **Severity:** **Low** — CVSS:3.1/AV:L/AC:L/PR:N/UI:R/S:U/C:N/I:L/A:N = **3.6 (Low)**. Cosmetic grammar in a rejection toast; the count itself is correct.

### Finding B — walk-error drop is unhandled: silent failure + unhandled rejection

- **Where:** `src/drop.ts`, the window `drop` listener: `void collectDropped(transfer).then((dropped) => { ... })` — no `.catch`.
- **Repro:** drag a folder whose walk rejects — e.g. a subdirectory read fails mid-walk (permissions/IO error; in the probe, a `DirLike` whose `readEntries` rejects — probe-pure 2f confirms `collectDropped` rejects). Observed result: nothing is queued, no upload starts, **no rejection toast appears**, the drop is silently lost, and the browser console logs an unhandled promise rejection.
- **Contrast:** every other error path (begin/send failures in `process()`) routes into the dismissible rejection toast naming the item; only the collect step lacks the same treatment.
- **Severity:** **Low** — CVSS:3.1/AV:L/AC:L/PR:N/UI:R/S:U/C:N/I:N/A:L = **3.6 (Low)**. Rare trigger (a walk error), but a fully silent loss of the dropped item plus an unhandled rejection. Fix shape: a `.catch` on the collect promise that pushes `{ name, reason }` into the existing rejection toast.

No duplicates between findings.

## Probe history (transparency)

The first `probe-gateway.mjs` run surfaced two **probe-side** defects (not src bugs), fixed and re-run once (within the two-retry budget):

1. **6s** called `finish` on an upload that had received zero chunks → "The upload is incomplete", so the MAX_ACTIVE slot was correctly *not* freed; the probe now sends the byte before finishing.
2. The stale-parts section planted `.part` directories in a fresh workspace before any `begin` had created `uploads/` → ENOENT; the probe now pre-creates the directory (same pattern as the earlier 5j fix).

Second run: 70/70 PASS, exit 0. `probe-pure.mjs` re-run afterwards: 37/37 PASS, exit 0.
