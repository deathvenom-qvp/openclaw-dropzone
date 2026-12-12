# Big Upload

Adds "Upload large file" and "Upload folder" buttons to the OpenClaw webchat
composer. The browser sends the data in pieces of up to 4 MB and the Gateway
saves it in `<agent workspace>/uploads/`, then the path is added to the draft.

- Size limit: `plugins.entries.big-upload.config.maxMb` (default 1024). It
  applies to one file, or to a folder in total. Folders hold up to 10,000 files.
- Folders keep their structure and file names, dotfiles included. Browsers do
  not report empty subfolders, so those are not created.
- A dropped connection or chat switch resumes when the chat is shown again,
  within 10 minutes. Reloading the page loses the upload.
- OpenClaw has no plugin slot on the New Chat page, so `src/new-chat.ts` adds the
  buttons to that page's toolbar by class name. After an OpenClaw update, run the
  tests: if those names changed, the buttons go missing there only.
- Nothing is ever replaced; a repeat becomes `name (2)`.

Build with `npm run build`. Type checking needs `node_modules/openclaw` to link
to the installed OpenClaw package. `package/` is the folder to install.
`test/run.sh [dir]` runs the end-to-end test on a throwaway Gateway.
