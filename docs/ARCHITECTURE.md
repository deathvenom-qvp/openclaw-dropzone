# Architecture

Dropzone is an OpenClaw feature plugin with three faces: a **browser
control-ui plugin** (drop zone, buttons, upload client), a **Gateway plugin**
(`begin`/`chunk`/`finish`/`cancel` methods that write to disk), and a **pure
logic module** (`src/pure.ts`) shared by both and unit-tested without a DOM.

## The pipeline

```
browser                                   Gateway
───────                                   ───────
drop / pick ─ collectDropped / pickedFrom
        └─ begin(name, files|size) ──────► create <uuid>.part, caps, disk check
        └─ chunk(offset, base64) ────────► append bytes, 8-way parallel writes
        └─ chunk … (≤4 MB per call)
        └─ finish() ─────────────────────► publish part → uploads/<name>[( n)]
        └─ cancel() ─────────────────────► discard part
        ◄─ saved path ─────────────────── insert path line into the draft
```

Every request goes through `call()` in `src/upload.ts`: a plugin answer
(`ok: false`) is a `Refused` and is final; anything else (socket down,
Gateway restarting) is a dropped connection and is retried.

### Retry and idempotency

- **Retry budget is time-based.** A dropped connection keeps being asked
  about until the job's 10-minute budget is spent — matching the Gateway's
  10-minute idle hold. An attempt-count budget failed resumable uploads on
  every Wi-Fi handoff (audit finding 2).
- **`finish` rides the same retry loop.** The Gateway keeps finished paths in
  a `finished` map so a browser that lost the reply can ask again; a repeated
  `finish` returns the saved path instead of failing the upload (finding 1).
- **Chunks are offset-addressed.** A retry after a lost reply resends bytes
  that are already on disk; the Gateway recognises the repeat and skips it.
- **One serial tail per upload.** `exclusive()` chains every mutation of an
  upload so a retried chunk cannot interleave with itself.

### Storage and safety

- Parts live in `uploads/.<uuid>.part` until `publish` renames them; stale
  parts from Gateway restarts are swept after 24 h.
- **One named scrub** (`segmentScrub`) governs the upload's own name and every
  member of a folder: control chars, backslash, and the characters SMB shares
  reject. The rule never depends on where a file arrived from or which
  filesystem it lands on (findings 4–5).
- `publish` never replaces: `name`, `name (2)`, … up to 1000 attempts.
- Caps are checked in `begin` (size, file count, disk space, active-upload
  slots) so rejection happens before a single byte is sent.

### Concurrency

- `MAX_ACTIVE = 4` uploads per Gateway; one upload at a time per chat in the
  browser (starting the other kind replaces the running one).
- `PARALLEL_FILES = 8` writers inside one chunk; `CHUNK_FILES = 200` files per
  chunk keeps a request short when a folder holds many tiny files.

## Browser side

- **Drag anywhere** (`src/drop.ts`): window-level capture listeners show an
  overlay and collect `DataTransferItem` entries. Folder entries walk via
  `webkitGetAsEntry` + `createReader`; `FileEntry.file()` is callback-based in
  the real DOM — `fileOf()` in `src/pure.ts` wraps it and keeps the call on
  the entry (a detached call throws *Illegal invocation* in Chrome).
- **Buttons** (`src/control-ui.ts`): `host.ui.registerAction` with placement
  `composer`, the host's built-in `paperclip` / `folder` icons. The default
  add-files button is hidden by a class-name CSS patch (ADR 0003); the New
  Chat page has no plugin slot, so `src/new-chat.ts` adds the same buttons to
  its toolbar by class name and guards that patch with `test/new-chat.mjs`.
- **Popups**: progress band and rejection toast render with the host's
  standard `agent-chat__composer-status` band component — the same one the
  standard upload status uses. Only the floating placement is Dropzone's.

## Gateway side

`src/index.ts` registers four methods under the `dropzone.` namespace
(`begin`, `chunk`, `finish`, `cancel`), each `operator.write` scoped and each
returning `{ ok, … } | { ok: false, error }` so the browser can name failures.
Upload state is an in-memory `Map` plus the part directory on disk; a Gateway
restart loses live uploads but sweeps their stranded parts on the next `begin`.

## Known fixture gaps

The e2e suite synthesizes drops with a patched `DataTransfer` and never
produces a real folder, and its DOM doubles predate two real-browser traps
(the callback `file()`, and host CSS outranking `[hidden]`). Both were found
by hand in a live browser, not by the suite. A true folder-drop e2e and a
computed-style assertion for hidden buttons are the known next hardening.