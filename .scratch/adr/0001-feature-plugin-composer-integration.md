# Dropzone is a feature plugin integrated into the chat composer

Drag-and-drop is browser-side, so a tool plugin or backend-only plugin cannot own it. We decided on an OpenClaw **feature plugin** (`defineControlUiPlugin` + backend operations) whose browser surface integrates with the existing Control UI chat composer: drops anywhere over the chat show an overlay, and dropped files land in the **Composer draft** as ordinary attachments rather than in a standalone plugin page.

## Considered Options

- Standalone plugin page for uploads — rejected: detaches the gesture from the conversation it feeds.
- Tool plugin (`upload_folder` agent tool) — rejected for v1: no browser gesture to catch; deferred as possible v2.
- Composer replacement — available via `registerReplacement`, but the built-in composer already handles file drops, paste, and picker; Dropzone should extend, not replace, unless the host offers no lighter hook.