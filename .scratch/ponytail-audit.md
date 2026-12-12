# Ponytail audit — Dropzone

**Audited:** whole repo at HEAD `5b1a332` (tree clean). Read: README, package.json, openclaw.plugin.json, build.mjs, tsconfig, all of `src/`, all of `test/`, `.scratch/GLOSSARY.md`, the three ADRs, the release runbook, the QA probe notes (skinned), and enough of the installed OpenClaw Control UI bundle to confirm how `host.request` behaves when the socket is down. No code changed.

**What this repo does:** Dropzone is an OpenClaw plugin that puts drag-and-drop upload on the Control UI chat. Ken drags files or whole folders onto the page (or presses the two Upload buttons); the browser slices them into ≤4 MB base64 pieces, the Gateway writes them into `<agent workspace>/uploads/` under collision-safe names, and the saved path is added to the composer draft. A drop never sends by itself.

**Load assumed:** ONE OpenClaw gateway, ONE operator (Ken) in a browser; folders up to `maxFiles=10000` / `maxMb=1024` per drop; a single sequential upload queue per drop; resume within 10 minutes. Not multi-tenant. Everything below is judged against that load.

The main flows were traced end to end and hold up: browser drop → `collectDropped`/walk → caps → gateway `begin`/`chunk`/`finish` → `uploads/` save → draft path insert; and the button flow through `registerAction`/`attach` and the New Chat page. The gateway's path scrubbing, collision renaming, stale-part cleanup, idle eviction and the 8-way parallel writes are all correct for this load, and the test suite is genuinely good (18 unit + 71 e2e checks, hostile-input battery included). The findings below are the gaps around that solid core.

## Must fix

1. **A lost `finish` reply fails an upload that already succeeded** (`src/upload.ts:113`, `src/index.ts:257-283`)
   - **What this is:** `send()` retries every `chunk` call up to 6 times, but the final `finish` call gets no retry at all. The Gateway also keeps finished paths in a `finished` map "so a browser that lost the reply can ask again" — and no browser code ever asks again.
   - **Problem:** If the connection drops while `finish` is in flight, the call rejects, the whole upload reports as failed ("Couldn't upload …" card, or a rejection toast for drops) and the job is deleted — even though the Gateway saved the file. Ken redoes the drop and gets a `(2)` copy. The `finished` map's stated purpose has no caller.
   - **Fix:** Give `finish` the same attempt loop as `chunk` — move the finish call inside `send`'s retry block. A few lines, and it makes the `finished` map earn its keep.
   - **If we skip:** Every blip at the last moment turns a finished upload into a failure card plus a duplicate on retry.

2. **The browser gives up on a dropped connection after ~22 s; the promise is 10 minutes** (`src/upload.ts:100-110`)
   - **What this is:** The chunk retry budget is 5 retries with backoffs 1.5+3+4.5+6+7.5 s ≈ 22.5 s total, then the upload fails.
   - **Problem:** The README promises "A dropped connection or chat switch resumes when the chat is shown again, within 10 minutes", and the Gateway holds the upload for 10 idle minutes — but the browser quits at ~22.5 s. Concrete case: Ken's laptop sleeps 2 minutes mid-way through a 1 GB folder upload; on wake the socket is gone, the 6 attempts burn inside ~22.5 s, the job fails and is deleted, and the follow-up `cancel` even deletes the Gateway's part. The Gateway waited; the browser never claimed the bytes.
   - **Fix:** Make the budget time-based instead of attempt-count-based: `if (error instanceof Refused || Date.now() - job.startedAt > 10 * 60_000) throw error;`. `job.startedAt` already exists; one line.
   - **If we skip:** Any outage longer than ~22 s (lid close, Wi-Fi handoff) fails an upload that was still resumable.

3. **An empty file is refused alone but accepted inside a folder** (`src/index.ts:196`, `src/index.ts:108-135`)
   - **What this is:** `begin` rejects a single file with `size < 1` ("The file is empty"), while `readEntries` accepts zero-byte files in folders — the fixtures upload `empty.txt` and `zz/last-empty` inside folders without complaint. The same rule applied differently in two places.
   - **Problem:** The same file gets two verdicts depending on packaging. Concrete case: Ken drags a 0-byte `notes.txt` onto the chat → rejection toast "notes.txt: The file is empty". He drags a folder whose only file is `notes.txt` → it saves as `uploads/MyFolder/notes.txt`.
   - **Fix:** Allow 0 for a single file (`size < 0` instead of `size < 1`), and create the empty part in `finish` when `received === 0` — a zero-byte single file gets no chunk, so `publish` would rename a part that never existed (ENOENT). Two small edits.
   - **If we skip:** Empty files stay second-class inputs and the split rule stays in two places.

## Should fix

4. **Folder-member names keep characters the top-level scrub removes** (`src/index.ts:36-53`)
   - **What this is:** Two name scrubs with different rules. `safeName` (the upload's own name) replaces `<>:"|?*[]`, backtick and control chars; `safeRelativePath` (paths inside the folder) replaces only control chars and backslash.
   - **Problem:** A dropped folder can carry `<>:"|?*[]` and backtick into nested file names. Concrete case: workspace on the SMB share that `test/run.sh` documents ("pass a network share to test saving there"); a folder contains `report:Q1.txt`; every byte is read, chunked and sent, then the write of that one entry fails (SMB rejects `:`), the whole upload is discarded and the toast shows a raw errno. The identical drop on ext4 succeeds — the rule depends on the filesystem, and the failure comes last, after all the work.
   - **Fix:** Merge — extract `safeName`'s character replace into one named segment-scrub and call it from `safeRelativePath`'s map too. Reuse, no new layer.
   - **If we skip:** Folder uploads fail late and only on shares, with a message that names nothing useful.

5. **Top-level dotfiles lose their dot; folder dotfiles keep it** (`src/index.ts:39`, `src/index.ts:48-52`)
   - **What this is:** `safeName` strips leading dots (`.replace(/^\.+/u, "")`); `safeRelativePath` keeps names "as they are, dotfiles included" (its own docstring, and the README's promise).
   - **Problem:** The same file gets two names depending on how it arrives. Concrete case: drag `.env` onto the chat → saved as `uploads/env`; drag a folder containing `.env` → saved as `uploads/MyProject/.env`. Also `.env` and `env` dropped as separate files collide into `env` and `env (2)` (QA probe 5h confirmed this is today's intent).
   - **Fix:** Keep the leading dot and guard only the all-dot names: use "upload" when the name is empty or all dots, otherwise leave it. Update the one probe expectation. The strip exists to defuse `.`/`..`-style names; the guard does that without eating real dots.
   - **If we skip:** Dotfiles at the top level lose their identity, and the README's "dotfiles included" reads differently from what the top level does.

6. **A failed `finish` leaves a zombie upload for 10 minutes; a failed `chunk` does not** (`src/index.ts:244-251`, `src/index.ts:263-281`)
   - **What this is:** Error cleanup is asymmetric. A `chunk` write error discards the whole upload immediately; a `finish` error (the `publish` call throwing) just propagates — the upload stays in the `uploads` map until its 10-minute idle timer evicts it.
   - **Problem:** A failed finish keeps occupying one of the 4 `MAX_ACTIVE` slots for 10 minutes. Concrete case: a folder where 1000 names are already taken → `publish` throws "Too many uploads share that name"; the browser gets its toast and retries, but the dead upload still counts against the cap. Four such failures and every new upload is blocked with "Too many uploads are running. Try again shortly."
   - **Fix:** Wrap `finish`'s exclusive body in the same catch-and-discard as `chunk` (discard on error, then rethrow). A few lines that delete the asymmetry.
   - **If we skip:** Failed uploads linger as zombies and can fill the concurrency cap.

7. **The contenteditable draft branch has no test, and its newline math is off by one** (`src/drop.ts:55-78`)
   - **What this is:** `insertIntoDraft` has a contenteditable branch for when the chat editor is a contenteditable div instead of a textarea. No test ever exercises it: unit tests cover `pure.ts`, the e2e drops into a textarea, and New Chat uses its own textarea inserter.
   - **Problem:** Its length math assumes the DOM text equals `innerText`, and a draft that already ends in a newline gains one more. Concrete case: contenteditable draft `"abc\n"` (Ken pressed Enter), then a file upload finishes: `kept = 3`, `added = "\n\nline"`, inserted at the end → `"abc\n\n\nline"` — one blank line more than the textarea branch produces (`"abc\n\nline"`).
   - **Fix:** Pick one: delete the branch (`findEditor` only reaches it if the host replaces the textarea; re-add it with a test when that happens), or add an e2e drop against a contenteditable editor and normalize the trailing newline. Deleting is the smaller fix.
   - **If we skip:** If the host ever swaps the editor, the first thing Ken sees is a formatting bug nobody tested.

## Nice to have

8. **The depth backstop truncates silently** (`src/pure.ts:50`, `src/pure.ts:63`)
   - **What this is:** `walkDirectory` stops at `MAX_DEPTH = 100` and simply returns without the deeper files; nothing reports it. The unit test even asserts the silent cut.
   - **Problem:** It contradicts the product line "nothing is truncated silently" (caps reject with names; the toast names items). Concrete case: a tree nested 120 levels deep — the files in the last 20 levels never upload, and the draft line says "Uploaded folder" as if everything landed; the agent then reads a half folder and never knows.
   - **Fix:** Smallest: document the limit in the README ("folders deeper than 100 levels are not walked"). Fuller: count skipped deep dirs and append "N folders deeper than 100 levels were skipped" to the detail line.
   - **If we skip:** Deep build trees upload incomplete with no warning.

9. **The post-send insert wait shows a stale band and can deliver to the wrong page** (`src/drop.ts:141-149`)
   - **What this is:** After `send` returns, `process` sets `current = undefined` and polls `insert` every 400 ms until the editor takes the path — without re-rendering the progress band, and without pinning which page's editor should receive it.
   - **Problem:** During the wait the band keeps showing "Uploading X (100%)" until the insert succeeds. And if Ken navigates during the wait, `findEditor`'s body fallback finds whatever editor exists now. Concrete case: the upload finishes, Ken clicks New Chat before the insert lands → the "Uploaded folder: …" line appears in the new-chat draft, not the chat it came from.
   - **Fix:** Call `renderProgress()` right after `current = undefined` so the band hides; if the wrong-page landing matters, capture the editor before the wait loop. Two small edits.
   - **If we skip:** A stale "Uploading" band, and on navigation a path line in the wrong composer.

10. **Four exports with no importer anywhere** (`src/index.ts:36`, `src/index.ts:47`, `src/pure.ts:10`, `src/upload.ts:14`)
    - **What this is:** Grepped the whole tree (src, test, probes, build): `safeName` and `safeRelativePath` are used only inside `index.ts`; `DEFAULT_MAX_FILES` is re-exported from `pure.ts` but `index.ts` imports it from `limits.js` directly and no test imports it; `Refused` is used only inside `upload.ts`.
    - **Problem:** Exported surface is read, tested and fixed later; none of these has a consumer.
    - **Fix:** Drop the `export` keywords and the one re-export line. Roughly -4 lines, nothing else changes.
    - **If we skip:** Nothing breaks; the next reader wonders who consumes them.

11. **Tracked byproducts: a cache, an ignored-but-tracked log, a one-off probe, and a duplicate build tree** (`graphify-out/`, `.scratch/monitor.log`, `.scratch/tprobe.ts`, `package/`)
    - **What this is:** `graphify-out/cache/stat-index.json` is a committed cache; `.scratch/monitor.log` is tracked even though `.gitignore` ignores `monitor*.log` (the other seven monitor logs are untracked); `.scratch/tprobe.ts` is a one-off type probe; `package/` mirrors `dist/` byte-for-byte in git.
    - **Problem:** Two copies of every build artifact live in history, and the ignore rule lies about monitor.log (a tracked file keeps updating anyway).
    - **Fix:** `git rm --cached` the cache, monitor.log and tprobe.ts; keep or drop `package/` — if dropped, note that `npm run build` must run before install (the runbook already builds first). No source change.
    - **If we skip:** The repo carries duplicate artifacts forever and the ignore rule misreports.

## Verdict

Healthy core — the pipeline, caps, renaming and tests are solid. Fix the retry trio (1–3) first: they are the difference between "resumes, like the README says" and a failure card plus a duplicate. Then the two name-scrub merges (4–5).

**Lean:** -4 lines and 3–4 tracked artifact files possible; -0 dependencies (esbuild, typescript and @types/node are all load-bearing).

**Not checked:** did not run the suite or a live Gateway/Brave in this sandbox (static audit); the minified Control UI host bundle was read only far enough to confirm `host.request` rejects with "gateway not connected" when the socket is closed (so the plugin's own retry loop is what makes resume work); QA probe files and the graphify cache were skimmed, not read in full; `dist/` bundles were not diffed against `src/` (the manifest content hash was verified to match the built files).