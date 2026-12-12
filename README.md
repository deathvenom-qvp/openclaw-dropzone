# Dropzone

Drag files and whole folders onto the OpenClaw Control UI chat, or use the
"Upload large file" / "Upload folder" composer buttons. The browser sends the
data in pieces of up to 4 MB and the Gateway saves it in
`<agent workspace>/uploads/`, then the path is added to the draft. Merged from
**big-upload v0.3.0 by Ken**; the chunked-upload mechanism is the single
pipeline for both the buttons and the drag gesture (ADR 0003).

- **Drag anywhere:** dropping files or folders over the chat shows an overlay,
  walks folders recursively with no filtering (dotfiles and `node_modules`
  included, symlink cycles guarded; folders deeper than 100 levels are not
  walked), and feeds the same chunked-upload pipeline. An empty folder
  contributes nothing. The drop never sends by itself.
- **Caps:** `plugins.entries.dropzone.config.maxMb` (default 1024, range
  1–20480) applies to one file, or to a folder in total.
  `plugins.entries.dropzone.config.maxFiles` (default 10000) is the most files
  in one folder. Overflow becomes a dismissible Rejection toast naming the
  rejected items; nothing is truncated silently.
- **Replacement, not addition:** the upload control replaces the default
  add-files button in the composer (hidden by a class-name CSS patch, ADR
  0003). The New Chat page has no plugin slot, so `src/new-chat.ts` adds the
  buttons to that page's toolbar by class name; after an OpenClaw update, run
  the tests — if those names changed, the buttons go missing there only.
- Folders keep their structure and file names. Dotfiles keep their dots at
  the top level and inside folders; a name that is empty or all dots saves as
  `upload`. Zero-byte files are accepted. Browsers do not report empty
  subfolders, so those are not created.
- A dropped connection or chat switch resumes when the chat is shown again,
  within 10 minutes. Reloading the page loses the upload.
- Nothing is ever replaced; a repeat becomes `name (2)`.

Build with `npm run build` (type check + esbuild bundles, including
`dist/pure.mjs` for the unit tests). `test/run.sh [dir]` runs the unit tests
with coverage plus the end-to-end tests on a throwaway Gateway and headless
Brave. `package/` is the folder to install.
