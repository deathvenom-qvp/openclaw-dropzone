# Dropzone QA — clean-run verification

Date: 2026-12-12 (EST) · Project: `dropzone` (openclaw-plugin-dropzone 0.4.0)
Scope: bounded finish of the clean-run QA — single `test/run.sh` execution, coverage record, artifact rebuild verification, commits.

## Environment

| Item | Value |
|---|---|
| Host | Linux 6.12.118+deb13-amd64 (x64) |
| Node used (tests, build) | **v26.14.0** — nvm at `/home/deathvenom369/.nvm/versions/node/v26.14.0/bin/node`; `test/run.sh` prepends the Gateway's node to PATH itself, so the suite always runs on the Gateway runtime |
| Node system default | v20.19.2 (`/usr/bin/node`) — *not* used by run.sh |
| npm | 11.21.3 (bundled with node v26.14.0) |
| openclaw runtime | git-install checkout, version 2026.12.8 (`~/.openclaw/git-install/openclaw`) |
| openclaw in lockfile (peer) | **2026.12.10** (`node_modules/openclaw`, `peer: true`, registry tarball) — the version whose control-ui build inlines license banners |
| @openclaw/ai in lockfile | 2026.12.10 |
| Plugin peer range | `openclaw >=2026.12.5` (package.json); manifest `openclawVersion: 2026.12.8` |

## Commands and exit codes

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `git clean -xfd` | 0 | Tree wiped to committed state (start of clean run) |
| 2 | `npm install` | 0 | Lockfile synced — the vendored lock was stale (big-upload 0.1.0 naming, no openclaw peer); now dropzone 0.4.0 with openclaw resolved to 2026.12.10 |
| 3 | `npm run build` | 0 | Regenerated control-ui bundle; hash `9cdd9197332f5bfa` → `4087e8fb92c644fa` (see finding below); `dist/index.js` and `dist/pure.mjs` reproduce byte-identically |
| 4 | `bash test/run.sh` (from project root, once) | **0** | Unit 17/17 · new-chat 20 PASS + ALL PASSED · e2e 50 PASS + ALL PASSED · no FATAL/error lines in gateway log |
| 5 | `node --test test/unit.mjs` (optional unit-only flakiness re-run) | 0 | 17/17 pass again — no flakes |

run.sh detail (step 4): unit tests via `node --test --experimental-test-coverage test/unit.mjs` → tests 17, pass 17, fail 0, cancelled 0, skipped 0, duration ~130 ms. Gateway on port 18998 (owned by this QA run; the skeptic sibling does not run run.sh), headless Brave, TMPDIR short-path workaround for Chromium's singleton socket. `grep -E "FATAL|dropzone.*(rror|fail)"` over the gateway log: empty.

## Measured coverage (dist/pure.mjs, from the run.sh execution)

```
file      | line % | branch % | funcs % | uncovered lines
dist      |        |          |         |
 pure.mjs | 100.00 |    94.12 |  100.00 |
all files | 100.00 |    94.12 |  100.00 |
```

- **Line: 100.00% · Branch: 94.12% · Funcs: 100.00%** — `dist/pure.mjs` (and, identically, all files; pure.mjs is the only coverage-instrumented unit).
- The 94.12% branch figure is unchanged from the prior green run; the uncovered branches are defensive guards (e.g. reader-error paths exercised only via rejection, not every arm).

## Findings

### 1. Control-UI hash drift — root-caused (not a code change)

- `dist/control-ui/` (and the `package/` mirror) hash directory changed **`9cdd9197332f5bfa` → `4087e8fb92c644fa`**, with `openclaw.plugin.json` (both copies) repointed at the new entry/styles.
- Root cause: the **openclaw 2026.12.10 peer** (lockfile resolution after the stale vendored lock was synced) inlines **trailing license-banner comments** into the control-ui bundle. The bundle *code* is byte-identical old→new; only comment text differs.
- `dist/index.js` and `dist/pure.mjs` reproduce **byte-identically** across rebuilds — no drift there.
- Conclusion: benign, expected artifact of the peer upgrade; committed so manifest and dist agree.

### 2. Stale vendored lockfile

- The vendored `package-lock.json` predated the merge (big-upload 0.1.0 naming, no openclaw peer entry). `npm install` after `git clean -xfd` re-synced it to dropzone 0.4.0 with `openclaw@2026.12.10` (peer). Committed.

### 3. Flakiness

- The full suite has now run across the engineering runs plus this clean QA run; additionally one unit-only re-run in this session (step 5) reproduced 17/17. **No flakes observed.** `run.sh` executed exactly once in this session (budget: at most twice).

### 4. Leftover probe decisions

- `.scratch/tprobe.ts` (5 lines): type/hash probe used during the hash-drift diagnosis (`ControlUiHost` import + `createHash` stability). **Decision: committed** to `.scratch/` as a diagnostic record — `.scratch/` is tracked, so keeping it preserves the reasoning trail.
- `.scratch/qa/probes/probe-gateway.mjs` (sibling's gateway-handler probes, flows 3–6 + edges): verified green in this session (exit 0, ALL PASSED) and committed alongside the report.
- Left untracked intentionally: `.openclaw/` (local workspace state), `.scratch/monitor3.log` (monitor log, owner's call).

## Repro

```sh
cd dropzone
git clean -xfd && npm install && npm run build
bash test/run.sh          # exit 0 expected; coverage table in stdout
```
