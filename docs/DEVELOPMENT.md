# Development

## Requirements

- Node 26 (the host's default node may be older; the repo's builds were done
  on `v26.14.0` via nvm).
- OpenClaw host `>= 2026.12.5`; the manifest declares `pluginApi 2026.12.8`.
- For the end-to-end suite: a headless Brave (or Chromium) on PATH.

## Build

```bash
npm install        # esbuild + typescript + @types/node (dev only)
npm run build      # tsc --noEmit, then build.mjs
```

`build.mjs` bundles `src/control-ui.ts` + `src/control-ui.css` into
`dist/control-ui/<sha256(js‖css)[0:16]>/`, bundles the Gateway side to
`dist/index.js`, and the pure logic to `dist/pure.mjs` for the unit tests. It
**repoints `openclaw.plugin.json` at the new content hash and stages
`package/`** (dist + manifest + README + assets) — the install folder. Never
hand-edit the hash.

## Test

```bash
npm test           # unit suite, node:test, with coverage
bash test/run.sh   # unit + end-to-end: throwaway Gateway + headless Brave
```

- `test/unit.mjs` covers `src/pure.ts` (the walk, caps messages, draft/path
  formatting) against structural doubles — no DOM.
- `test/e2e.mjs` drives a real browser against a throwaway Gateway: drops,
  buttons, caps, collisions, resume, cleanup.
- `test/new-chat.mjs` is the regression guard for the New Chat page's
  class-name patch (ADR 0003): if the host renames those classes, the buttons
  go missing there and nothing else breaks — that test says so first.
- `test/fixtures.py` + `test/run.sh` wire the fixtures into the e2e Gateway.

### The fixture contract matters

Two real-browser traps already shipped once because the doubles lied:

1. `FileEntry.file()` is **callback-based** and requires its success callback;
   a promise-style double hid the bug until a real folder was dropped.
2. The host's `.btn` rules outrank the UA `[hidden]` rule; a double that
   ignored the cascade showed a dead Cancel button until a human clicked it.

When you add a DOM double, check it against the real API's error messages,
not just its happy path.

## Release

See [docs/RELEASE.md](RELEASE.md): versioning rules, the install steps, the
verification matrix, and the changelog. In short: bump both manifests, build,
run the full suite green, `rsync -a --delete package/
~/.openclaw/extensions/dropzone/`, restart the Gateway, prove with
`openclaw plugins list` + `plugins doctor`.

## Where the history lives

- `docs/adr/` — the three architecture decisions (composer integration,
  unfiltered recursive walk, the big-upload merge).
- `docs/GLOSSARY.md` — domain vocabulary; read it before renaming anything.
- `docs/AUDIT.md` — the 0.4.1 audit: eleven findings, each with a concrete
  case and the smallest fix that closed it.
- `.scratch/qa/` — the 107 QA probes from the 0.4.0 run (dev artifacts).