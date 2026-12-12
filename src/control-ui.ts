import { defineControlUiPlugin, type ControlUiAction } from "openclaw/plugin-sdk/control-ui";
import { installDropZone } from "./drop.js";
import { installNewChat } from "./new-chat.js";
import { nameOf, pathLine, withPath } from "./pure.js";
import { begin, call, messageOf, pick, pickedFrom, send, summary, type Job, type Kind } from "./upload.js";

type Context = Parameters<ControlUiAction["run"]>[0];

/**
 * Unfinished uploads by chat. A dropped connection or a chat switch retires the
 * action that started the upload; `attach` then continues it from here.
 */
const jobs = new Map<string, Job>();
const keyOf = (context: Pick<Context, "agentId" | "sessionKey">) => JSON.stringify([context.agentId, context.sessionKey]);

async function follow(context: Context, job: Job, changed: () => void): Promise<void> {
  const { composer, host, signal } = context;
  if (!composer) return;
  const task = composer.startTask({ title: `Uploading ${job.name}`, startedAt: job.startedAt });
  const progress = () => task.update({ summary: summary(job) });
  try {
    progress();
    const saved = await send(host, job, task.signal, progress);
    // Keep the job until the draft can take the path, so a retired view can still deliver it.
    task.signal.throwIfAborted();
    const inserted = task.propose(withPath(composer.draft, pathLine(job.kind, saved, job.ends.length, job.data.size)), { title: job.kind === "folder" ? "Folder uploaded" : "File uploaded", insert: true });
    jobs.delete(keyOf(context));
    changed();
    await inserted;
  } catch (error) {
    // Let the host finish retiring the action before telling that apart from Cancel.
    await new Promise((done) => setTimeout(done, 50));
    if (signal.aborted) return;
    if (jobs.get(keyOf(context)) === job) jobs.delete(keyOf(context));
    changed();
    await call(host, "cancel", { id: job.id }).catch(() => undefined);
    if (!task.signal.aborted) task.fail(messageOf(error));
  }
}

export default defineControlUiPlugin({
  id: "dropzone",
  activate(host) {
    const changed = () => host.ui.invalidate();
    const register = (kind: Kind, id: string, label: string) =>
      host.ui.registerAction({
        id,
        label,
        // The host's standard logos: the attach button's paperclip for files,
        // the built-in folder glyph for folders.
        icon: kind === "folder" ? "folder" : "paperclip",
        placement: "composer",
        // A chat shows one upload at a time, so starting the other kind would replace it.
        resolve: (context) => ({ disabled: (jobs.get(keyOf(context))?.kind ?? kind) !== kind }),
        async run(context) {
          // Clicking the pressed button cancels the running upload instead.
          if (!context.composer || jobs.has(keyOf(context))) return;
          const files = await pick(kind);
          if (files.length === 0 || context.signal.aborted || jobs.has(keyOf(context))) return;
          try {
            const job = await begin(context.host, pickedFrom(kind, files), context.agentId ?? "main");
            jobs.set(keyOf(context), job);
            changed();
            await follow(context, job, changed);
          } catch (error) {
            if (!context.signal.aborted) context.composer.startTask({ title: `Uploading ${nameOf(kind, files)}` }).fail(messageOf(error));
          }
        },
        async attach(context) {
          const job = jobs.get(keyOf(context));
          if (job?.kind === kind) await follow(context, job, changed);
        },
      });
    register("file", "upload", "Upload large file");
    register("folder", "upload-folder", "Upload folder");
    const drop = installDropZone(host);
    const newChat = installNewChat(host);
    return () => {
      drop();
      newChat();
    };
  },
});
