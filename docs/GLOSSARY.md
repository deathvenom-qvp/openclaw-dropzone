# Dropzone

An OpenClaw feature plugin that lets a person drag files and whole folders onto the Control UI chat and send them to the agent through the existing attachment pipeline.

## Language

**Dropzone**:
The plugin itself — the browser-side gesture handler plus its backend validation operations.
_Avoid_: uploader, drop-uploader

**Drop**:
One gesture: files and/or folders dragged onto the Control UI chat area. A drop yields one or more **Walks**.
_Avoid_: upload, submission

**Walk**:
The full recursive enumeration of a dropped folder into files, each identified by its path relative to the dropped folder's root. A Walk includes every file — no filtering.
_Avoid_: scan, crawl, harvest

**Cap**:
The per-drop limits a **Walk** is measured against: the Gateway's per-file attachment limit, a maximum file count, and a maximum total size. Exceeding a Cap rejects files, never truncates silently.
_Avoid_: quota, budget, limit-set

**Rejection toast**:
The dismissible notice naming exactly which files a **Cap** rejected and why, matching the Control UI's existing size-rejection pattern.
_Avoid_: error banner, warning

**Composer draft**:
The staged message plus attachments waiting for the human's send. A **Drop** adds to the draft; it never sends by itself.
_Avoid_: outbox, pending message

**Attachment pipeline**:
The Gateway mechanism that validates and saves uploaded files with a message, then copies them into the agent workspace during turn preparation. Dropzone feeds folder files through it so paths survive into the workspace.
_Avoid_: upload store, file bus