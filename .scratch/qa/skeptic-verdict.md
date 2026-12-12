# Dropzone QA — Skeptic Verdict

**Date:** 2026-12-12 (EST) · **Scope:** bounded finish of the skeptic run (the earlier run hit its timeout before writing its verdict)
**Verdict: PASS** — 2 Low findings recorded, non-blocking; everything else green with exit-code evidence.

## 1. My own runs (this session)

| Run | Exit | Result |
|---|---|---|
| `node --test --experimental-test-coverage test/unit.mjs` (once, for freshness) | **0** | 17/17 pass · `dist/pure.mjs` **100.00% line / 94.12% branch / 100.00% funcs** |

Per the finish instructions I did NOT run `test/run.sh` (port 18998 belongs to the test-automation sibling); its e2e exit code is taken from its report below.

## 2. Committed state (`git log --oneline`; 83afbfb..HEAD = 7 commits, repo total 8)

- `20b400e` intake (glossary + ADR 0001–0002) → `83afbfb` vendor big-upload v0.3.0 → `052d456` merge per CEO decisions 1–6 → `5ae6348` ADR 0003 + unit tests for walk/caps/toast → `f878de6` green under Node v26.14.0 → `505ef23` pure-logic probes → `2b0a0c2` QA clean run (lock sync + control-ui artifact rebuild) → `da98cac` clean-run report + gateway probes + tprobe → `3f8c4de` exploratory report → `fe32fe5` this verdict. HEAD = `fe32fe5`.
- Working tree clean vs HEAD for all tracked files. Untracked leftovers: `.openclaw/`, `.scratch/monitor3.log`, `.scratch/monitor4.log` (owner's call per the report); `.scratch/qa/exploratory.md` is committed (`3f8c4de`).
- `dist/index.js` and `dist/pure.mjs` are **byte-identical to HEAD** (`git diff HEAD -- dist/index.js dist/pure.mjs` empty). The control-ui hash drift `9cdd9197332f5bfa → 4087e8fb92c644fa` is **trailing license-banner comments only** — the bundle code is byte-identical (verified by stripping banners; root cause: the control-ui bundle inlines the openclaw plugin-sdk, and the peer resolved to openclaw@2026.12.10 vs the out-of-lock version used at commit time). `2b0a0c2` committed the new artifacts together with the manifest repoint and the lock sync, so manifest and dist agree in the committed tree.

## 3. Sibling reports (read in full; probes read too)

- **`.scratch/qa/clean-verification.md`** (test-automation): `git clean -xfd` exit 0 · `npm install` exit 0 (stale vendored lock re-synced) · `npm run build` exit 0 · **`bash test/run.sh` exit 0** — unit 17/17, new-chat 20 PASS + ALL PASSED, **e2e 50 PASS + ALL PASSED**, gateway log clean (`FATAL|dropzone.*(rror|fail)` grep empty). Coverage table: 100.00% line / 94.12% branch / 100.00% funcs. Optional unit-only re-run exit 0 — no flakes. run.sh executed exactly once; port 18998 belonged to it.
- **`.scratch/qa/exploratory.md`** (exploratory): probe-pure **37 checks ALL PASSED, exit 0**; probe-gateway **70 checks ALL PASSED, exit 0**; flow verdicts 1–10 (flows 2 and 3 carry the two findings below); probe-side defects fixed within the retry budget and documented.
- Probes read: `.scratch/qa/probes/probe-pure.mjs` (committed `505ef23`, 37 checks) and `.scratch/qa/probes/probe-gateway.mjs` (committed `da98cac`, 70 checks).

## 4. Definition of done — checked item by item

1. **Clean-state verification with exit codes** — ✓ `clean-verification.md` documents five commands with exit codes, all 0, from `git clean -xfd` through `test/run.sh`.
2. **≥90% line coverage on walk/caps/toast logic** — ✓ `dist/pure.mjs` 100.00% line (94.12% branch, 100.00% funcs). The walk/caps/toast logic is `src/pure.ts` + `src/limits.ts`, bundled to `dist/pure.mjs`; the same figure appears in my re-run and in the sibling's run.sh.
3. **Exploratory edge cases covered** — ✓ flows 1–10 plus collectDropped/format, safeName/publish, resume/stale-part, and limits edges: 107 checks total across both probes, all green.
4. **Type-check clean** — ✓ `npm run build` (`tsc -p tsconfig.json --noEmit && node build.mjs`) exit 0 (clean-verification.md step 3; my earlier build run also exit 0).

## 5. Cross-checks against the project's own docs

- **`.scratch/GLOSSARY.md`**: no avoid-words (uploader, scan, crawl, harvest, quota, budget, error banner, outbox, upload store, file bus) in README.md, src/, test/. The terms Dropzone, Drop, Walk, Cap, Rejection toast, Composer draft, Attachment pipeline are used as defined. ✓
- **`.scratch/adr/0003`** conformance: `host.ui.registerAction({ placement: "composer" })` at `src/control-ui.ts:46–50` (not registerReplacement) ✓; attach-menu hidden via CSS patch (`src/control-ui.css:27–28`) and guarded by `test/e2e.mjs:14` ("default add-files control replaced") ✓; caps = maxMb (default 1024, schema range 1–20480) + maxFiles (default 10000, range 1–100000) in `openclaw.plugin.json` matching README ✓; one job per dropped item, sequential queue, drop never sends by itself (`src/drop.ts` queue + draft insert via `withPath`) ✓; resume-within-10-min and `name (2)` collision rule kept (`src/index.ts` IDLE_MS + `publish`) ✓; New Chat toolbar class-name patch (`src/new-chat.ts`) + regression test kept ✓.
- **`README.md`**: matches the implementation — 4 MB pieces, `<workspace>/uploads/` save location, caps with rejection toast, replacement-not-addition, empty folders contribute nothing, `name (2)` on repeats, New Chat buttons. ✓

## 6. Defects (exact, per file — both Low, non-blocking)

| # | File | Defect | Evidence | Severity |
|---|---|---|---|---|
| A | `src/limits.ts:3` | `tooManyFiles` has **no singular handling**: at count=1 / max=0 the toast reads "The folder has **1 files**, over the 0 limit…". `countFiles` pluralizes correctly; `tooManyFiles` interpolates `${count} files` unconditionally. Reachable only via direct registration (the config schema minimum is 1), hence cosmetic. | probe-pure **E11** + probe-gateway **3h** (both green, documented as the finding); the unit test asserts the message content, not the grammar | Low (CVSS 3.6) |
| B | `src/drop.ts:206` | The window `drop` listener does `void collectDropped(transfer).then(...)` with **no `.catch`**: a walk error (reader rejection mid-walk) is silently lost — nothing queued, no rejection toast, plus an unhandled promise rejection in the browser console. Every other error path (begin/send inside `process()`) routes into the dismissible rejection toast. | probe-pure **2f** (collectDropped rejects on reader error) + exploratory Finding B | Low (CVSS 3.6) |

Nit (not a defect): `src/limits.ts:1` comment says caps are "Checked in the browser and the Gateway" — caps are enforced gateway-side only (the browser displays the gateway's rejection; the config range is validated by the host schema). Harmless wording.

## 7. Verdict

**PASS.** The committed state at HEAD `fe32fe5` satisfies every definition-of-done item with exit-code evidence: clean-state `test/run.sh` exit 0 (unit 17/17, new-chat + e2e 50 PASS, gateway log clean), 100.00% line / 94.12% branch coverage on `dist/pure.mjs` (reproduced by my own run, exit 0), type-check clean via build exit 0, and 107 exploratory checks green. The two Low findings (limits.ts grammar edge, drop.ts unhandled walk error) are recorded defects that do not violate the DoD; the control-ui hash drift is a benign, committed, root-caused artifact regeneration. I judge — I never fix.
