# Dropzone 0.4.0 — Release Runbook

**Date:** 2026-12-12 (EST) · **Released state:** `cf69856` (tree clean) · **Install:** `~/.openclaw/extensions/dropzone` (global path), control-ui hash `10c1f0976f87e146`

---

## 1. Versioning note

**0.4.0** is the merge release: Dropzone (drag-anywhere + upload buttons, chunked save pipeline) merged with **big-upload 0.3.0** (vendored as the starting tree at `83afbfb`). One plugin replaces both.

Decision trail (read in order):

- `.scratch/adr/0001-feature-plugin-composer-integration.md` — feature-plugin form; composer integration approach.
- `.scratch/adr/0002-recursive-walk-no-filtering-via-attachment-pipeline.md` — folders walk recursively, unfiltered, through the attachment pipeline.
- `.scratch/adr/0003-merge-big-upload-single-chunked-pipeline.md` — merge plan, hook choice, supersessions (big-upload 0.3.0 retired/uninstalled).

Version lineage: big-upload 0.3.0 (vendored) → dropzone 0.4.0. Next feature bump: 0.5.0; patch fixes keep 0.4.x.

## 2. Install steps

```bash
export PATH="$HOME/.nvm/versions/node/v26.14.0/bin:$PATH"
cd <repo>/dropzone

# 1. Build (type-check + esbuild; emits dist/ and content-hashed control-ui dir, repoints manifest)
npm install            # only if node_modules/lock is stale
npm run build          # exit 0

# 2. Stage → package/ (dist, openclaw.plugin.json, README.md, assets)

# 3. Install into the global extensions root
rsync -a --delete package/ ~/.openclaw/extensions/dropzone/

# 4. Restart the gateway so the new build loads
openclaw gateway restart   # (or service-level restart per host convention)
```

The control-ui path is content-hashed (`dist/control-ui/<sha256(js‖css)[0:16]>`); `build.mjs` repoints `openclaw.plugin.json` at it, so manifest and dist always agree after a build. Never hand-edit the hash.

## 3. Verification steps (PASS/FAIL from the real 2026-12-12 history)

| # | Check | Command / evidence | Result |
|---|-------|--------------------|--------|
| V1 | Full suite green on the exact release tree | fix-worker run on `cf69856`: unit **18/18**, `bash test/run.sh` **exit 0** (new-chat ALL PASSED, e2e **71 PASS + ALL PASSED**), coverage `dist/pure.mjs` **100% line / 94.29% branch / 100% funcs** | **PASS** |
| V2 | Engineering skeptic | PASS over git history (`20b400e..cf69856`, 12 commits; merge + QA fixes accounted for) | **PASS** |
| V3 | QA skeptic | `.scratch/qa/skeptic-verdict.md` — verdict **PASS**; 2 Low findings (A: `tooManyFiles` singular grammar; B: unhandled walk-error drop) both fixed in `b3f3d49` and `a23d466` with tests/e2e proof; probes 37+70 checks green | **PASS** |
| V4 | Install synced to final build | `diff -rq package/dist ~/.openclaw/extensions/dropzone/dist` + manifest diff → **identical**; `openclaw plugins list` shows Dropzone **enabled 0.4.0** from `global:dropzone/dist/index.js` (exit 0) | **PASS** |
| V5 | big-upload retired | `openclaw plugins list \| grep -i big-upload` → **no match** (grep exit 1); plugin uninstalled, stays gone | **PASS** |
| V6 | Plugin loads without errors | `openclaw plugins doctor` → exit 0, "discovery, module loading, compatibility, and configuration checks passed" | **PASS** |
| V7 | Gateway log clean since latest restart | Latest restart = log line 19115 (`http server listening (23 plugins: … dropzone …)`, 2026-12-12T10:59Z). Since then: dropzone entries = 4, **all INFO**; **0 WARN/ERROR** for dropzone. (9 ERROR lines exist, all unrelated: other sessions' tool-id fumbling + claude-cli weekly-limit failover.) | **PASS** |
| V8 | Manifest ↔ dist agreement on disk | `openclaw.plugin.json` → `dist/control-ui/10c1f0976f87e146/index.js` (+ `index.css`); both files present; recomputed content hash from installed files = `10c1f0976f87e146` — exact match | **PASS** |

Re-verify cheaply after any redeploy: V4–V8 only (the suite need not re-run if the tree is unchanged).

## 4. Rollback

big-upload 0.3.0 is retired but recoverable from `~/src/big-upload/package/`:

```bash
export PATH="$HOME/.nvm/versions/node/v26.14.0/bin:$PATH"
# 1. Remove dropzone, reinstall big-upload from its staged package
rsync -a --delete ~/src/big-upload/package/ ~/.openclaw/extensions/big-upload/
rm -rf ~/.openclaw/extensions/dropzone        # or: openclaw plugins uninstall dropzone
# 2. Restart and confirm
openclaw gateway restart
openclaw plugins list   # expect: big-upload enabled 0.3.0, dropzone absent
```

No data migration is needed either way: both plugins write into the agent workspace upload area via the same attachment pipeline; in-flight chunks are name-keyed and resume-safe (see ADR 0003).

## 5. Changelog — 0.4.0 (2026-12-12)

### Dropzone 0.4.0
- **Merged big-upload 0.3.0 into Dropzone** — single plugin, single chunked save pipeline (ADR 0003); big-upload uninstalled.
- **Drag files and folders anywhere onto the chat** — recursive, unfiltered folder walk via the attachment pipeline (ADR 0002); window-level drop listener with rejection-toast error handling.
- **Upload buttons preserved** from big-upload; attach menu replaced by the drop-zone UX via CSS patch (ADR 0001, CEO decisions 1–6).
- **Caps with clear rejections:** `maxMb` (default 1024, max 20480) and `maxFiles` (default 10000, max 100000) per drop/upload; singular/plural grammar fixed at the count=1 edge.
- **Resume + housekeeping:** stale-part cleanup, MAX_ACTIVE concurrency bound, collision-safe naming.
- **Quality:** unit 18/18; e2e 71 PASS; `dist/pure.mjs` 100% line / 94.29% branch / 100% funcs; QA + engineering skeptics PASS; 2 QA Low findings fixed in-release.

### Superseded
- big-upload 0.3.0 (retired; rollback path above).

## 6. Changelog — 0.4.1 (2026-12-12)

Patch release: all eleven findings of the ponytail audit (`.scratch/ponytail-audit.md`) fixed.

### Dropzone 0.4.1
- **Retry trio (findings 1–3):** `finish` now retries inside `send`'s retry block like `chunk` — a lost reply no longer fails an upload the Gateway already saved (a repeated finish returns the saved path); the retry budget becomes time-based (keep retrying until 10 minutes elapse, or a plugin `Refused`), so a 2-minute outage stays resumable like the README promises; zero-byte single files are accepted (`begin` takes `size < 0` as the only file rejection, `finish` creates the empty part).
- **One named scrub, dotfiles keep their dots (findings 4–5):** `safeName`'s character replace is extracted into a single segment scrub shared by folder members, so the rule never depends on arrival path or filesystem (SMB-safe); top-level dotfiles keep their leading dot, and an empty or all-dot name saves as `upload`.
- **No zombie uploads (finding 6):** a failed `finish` discards its upload like a failed `chunk` does — no 10-minute linger against the `MAX_ACTIVE` cap.
- **Contenteditable branch deleted (finding 7):** the untested `insertIntoDraft` branch with off-by-one newline math is gone; re-add with a test when the host swaps the editor.
- **README depth note (finding 8):** the 100-level walk backstop is now documented ("folders deeper than 100 levels are not walked").
- **Post-send insert pinned (finding 9):** the path line is delivered to the editor captured before the wait loop (navigation can no longer misdeliver it), and the progress band re-renders immediately after send — no stale "Uploading … 100%".
- **Dead exports dropped (finding 10):** `safeName`, `safeRelativePath`, the `DEFAULT_MAX_FILES` re-export and `Refused` lose their unused `export`s.
- **Tracked byproducts untracked (finding 11):** `graphify-out/cache/stat-index.json`, `.scratch/monitor.log`, `.scratch/tprobe.ts` and `package/` leave git; `package/` is now a pure build artifact — `npm run build` must run before install (the runbook already builds first).
- **README behavior sync:** dotfiles keep dots everywhere, all-dot names save as `upload`, zero-byte files accepted.

### Quality
- Unit suite + `bash test/run.sh` re-run on the release tree (see the finisher report for exit codes and coverage).

## 7. Changelog — 0.4.2 (2026-12-12)

Patch release: Ken's live-UI feedback — standard logos, standard popup, and the folder-drop bug his browser was the first to hit.

### Dropzone 0.4.2
- **Standard upload logos:** the composer buttons keep the host's built-in icons (paperclip for files, folder for folders) instead of the custom mask overrides; the New Chat page buttons get the same lucide glyphs instead of a solid square. `src/icon.svg` / `src/folder.svg` are deleted.
- **Standard popup dialog:** the drop progress band and rejection toast render with the host's standard `agent-chat__composer-status` / `-status-band` component — the same one the standard upload status uses; only the floating placement stays with the plugin.
- **Folder drop fixed:** the real `FileEntry.file()` is callback-based and requires its success callback; the walk called it bare, so every real folder drop died with "1 argument required, but only 0 present" (the e2e fixtures mocked a zero-arg promise and hid it). `fileOf()` in `pure.ts` wraps the callback API, and the unit fixtures now mimic the real browser contract.

## 8. Changelog — 0.4.3 (2026-12-12)

Patch release: Ken's second live-UI round — the zip-drop error, the dead Cancel button, and the tooltip wording.

### Dropzone 0.4.3
- **"Illegal invocation" on dropped files:** `fileOf()` extracted `entry.file` from the entry and called it detached; Chrome's prototype methods need their receiver, so every file (zip or not) died on drop. The call now stays on the entry. Ken's guess was the zip; the zip was innocent.
- **Dead Cancel button:** the host's `.btn` rules outrank the UA `[hidden]` rule, so a rejection toast showed both Cancel and Dismiss — and Cancel's handler only touches running uploads, so clicking it did nothing. `.dropzone-band .btn[hidden] { display: none; }` makes the bands honest: toast shows Dismiss only, progress band Cancel only.
- **"Upload large file" → "Upload file":** the composer tooltip/label, the New Chat label, the over-cap message ("Zip it and use Upload file instead."), the README, and both browser-suite selectors.
