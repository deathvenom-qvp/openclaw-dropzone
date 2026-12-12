# Dropzone

Drag files and whole folders onto the OpenClaw Control UI chat — or use the
**Upload file** / **Upload folder** composer buttons. The browser slices the
data into pieces of up to 4 MB; the Gateway saves them under
`<agent workspace>/uploads/` and the saved path lands in the composer draft.
A drop never sends by itself.

Merged from **big-upload v0.3.0 by Ken**: one chunked-upload pipeline serves
both the buttons and the drag gesture (see [ADR 0003](docs/adr/0003-merge-big-upload-single-chunked-pipeline.md)).

## What it does

- **Drag anywhere.** Dropping files or folders over the chat shows an overlay,
  walks folders recursively with no filtering (dotfiles and `node_modules`
  included, symlink cycles guarded; folders deeper than 100 levels are not
  walked), and feeds the same chunked-upload pipeline. An empty folder
  contributes nothing.
- **Caps with named rejections.** `maxMb` applies to one file or to a folder
  in total; `maxFiles` caps one folder. Overflow becomes a dismissible
  rejection toast naming the rejected items — nothing is truncated silently.
- **Resumable.** A dropped connection or a chat switch resumes when the chat
  is shown again, within 10 minutes. Reloading the page loses the upload.
- **Never replaces.** A repeat name becomes `name (2)`; folders keep their
  structure; dotfiles keep their dots; zero-byte files are accepted; a name
  that is empty or all dots saves as `upload`.
- **Composer-native.** The upload control replaces the default add-files
  button; the New Chat page (which has no plugin slot) gets the same buttons.
  One upload at a time per chat, four concurrent uploads per Gateway.

## Install

From GitHub:

```bash
openclaw plugins install git:https://github.com/deathvenom-qvp/openclaw-dropzone
```

From a checkout (or live-link it for development):

```bash
openclaw plugins install ./dropzone        # copy
openclaw plugins install ./dropzone --link # link
```

Then restart the Gateway. `openclaw plugins list` should show Dropzone
enabled, and `openclaw plugins doctor` should pass.

## Configuration

```json5
{
  plugins: {
    entries: {
      dropzone: {
        config: {
          maxMb: 1024,     // 1–20480: largest file, or folder in total
          maxFiles: 10000, // 1–100000: most files in one folder
        },
      },
    },
  },
  gateway: { uploads: { enabled: true } }, // false turns uploads off Gateway-wide
}
```

## Where things land

A dropped `report.zip` becomes `uploads/report.zip`; a dropped folder `site/`
becomes `uploads/site/…` with its structure intact. The composer draft gains a
line like `Uploaded folder: uploads/site (12 files, 3.4 MB)` or
`Uploaded file: uploads/report.zip`, ready for the agent to read.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — the pipeline, storage, retry
  and safety rules.
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) — build, test, and the fixture
  gaps your browser finds that the suite cannot.
- [docs/RELEASE.md](docs/RELEASE.md) — versioning, install and verification
  runbook, changelog.
- [docs/adr/](docs/adr/) — the decision trail (ADRs 0001–0003).
- [docs/GLOSSARY.md](docs/GLOSSARY.md) — the domain vocabulary.
- [docs/AUDIT.md](docs/AUDIT.md) — the 0.4.1 ponytail audit, all eleven
  findings and their fixes.

## Development

```bash
npm install
npm run build     # type-check + esbuild bundles (dist/ + content-hashed control-ui)
npm test          # unit tests with coverage
bash test/run.sh  # unit + end-to-end on a throwaway Gateway and headless Brave
```

## License

MIT — see [LICENSE](LICENSE).