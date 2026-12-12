# Folder drops are walked recursively, unfiltered, through the attachment pipeline

A dropped folder is enumerated by a full recursive **Walk** that preserves each file's path relative to the dropped root and includes every file — `node_modules`, `.git`, dotfiles included (CEO decision, 2026-12-11). Symlinked directories are followed with a visited-set guard against cycles. Files ride the existing **Attachment pipeline** so history, the Files panel, and workspace copies all keep working; relative paths must survive into the agent workspace.

## Considered Options

- Zip the folder and send one archive — rejected: hides content until unzipped and splits one concept across two surfaces.
- Skip junk (`node_modules`, dot-folders) by default — proposed, rejected by the CEO: the folder arrives whole; the **Caps** (256 files, 256 MiB total, Gateway per-file limit) are the protection, with a **Rejection toast** naming what was rejected.
- Write files straight into the workspace via a custom backend op — rejected for v1: duplicates what the Attachment pipeline already does during turn preparation.