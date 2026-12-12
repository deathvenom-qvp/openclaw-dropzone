import type { ControlUiHost } from "openclaw/plugin-sdk/control-ui";
import { MAX_FILES, tooManyFiles } from "./limits.js";

type Reply = { ok: boolean; error?: string; id?: string; chunkBytes?: number; chunkFiles?: number; path?: string };

export type Kind = "file" | "folder";

const mb = (bytes: number) => (bytes / 1048576).toFixed(bytes < 10 * 1048576 ? 1 : 0);

/** An answer from the plugin, as opposed to a dropped connection worth retrying. */
class Refused extends Error {}

export async function call(host: ControlUiHost, name: string, params: Record<string, unknown>): Promise<Reply> {
  const reply = (await host.request(`big-upload.${name}`, params)) as Reply;
  if (!reply.ok) throw new Refused(reply.error ?? "Upload failed");
  return reply;
}

export function pick(kind: Kind): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.webkitdirectory = kind === "folder";
    input.addEventListener("change", () => resolve([...(input.files ?? [])]), { once: true });
    input.addEventListener("cancel", () => resolve([]), { once: true });
    input.click();
  });
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^[^,]*,/u, ""));
    reader.onerror = () => reject(new Refused("The browser could not read it. A file may have changed or be open in another program."));
    reader.readAsDataURL(blob);
  });
}

export type Job = {
  kind: Kind;
  name: string;
  /** Every file back to back. The browser reads each one only when its turn comes. */
  data: Blob;
  /** Where each file ends in `data`. */
  ends: number[];
  id: string;
  chunkBytes: number;
  chunkFiles: number;
  sent: number;
  startedAt: number;
};

/** A folder's own name, and its files by their path inside it. */
export function describe(kind: Kind, files: File[]): { name: string; request: Record<string, unknown> } {
  if (kind === "file") return { name: files[0].name, request: { size: files[0].size } };
  const inside = files.map((file) => ({ path: file.webkitRelativePath.split("/").slice(1).join("/"), size: file.size }));
  return { name: files[0].webkitRelativePath.split("/")[0], request: { files: inside } };
}

/** Ask the Gateway for room. Nothing is sent yet. */
export async function begin(host: ControlUiHost, kind: Kind, files: File[], agentId: string): Promise<Job> {
  if (files.length > MAX_FILES) throw new Error(tooManyFiles(files.length));
  const { name, request } = describe(kind, files);
  const reply = await call(host, "begin", { name, ...request, agentId });
  let end = 0;
  return {
    kind, name, data: new Blob(files), ends: files.map((file) => (end += file.size)),
    id: reply.id!, chunkBytes: reply.chunkBytes!, chunkFiles: reply.chunkFiles!, sent: 0, startedAt: Date.now(),
  };
}

/** End of the next piece: limited by bytes, and by how many files it touches. */
function nextEnd(job: Job): number {
  const first = job.ends.findIndex((end) => end > job.sent);
  const lastFile = job.ends[first + job.chunkFiles - 1] ?? job.data.size;
  return Math.min(job.sent + job.chunkBytes, lastFile, job.data.size);
}

export async function send(host: ControlUiHost, job: Job, signal: AbortSignal, progress: () => void): Promise<string> {
  while (job.sent < job.data.size) {
    const offset = job.sent;
    const end = nextEnd(job);
    const data = await toBase64(job.data.slice(offset, end));
    for (let attempt = 1; ; attempt += 1) {
      signal.throwIfAborted();
      try {
        await call(host, "chunk", { id: job.id, offset, data });
        break;
      } catch (error) {
        if (error instanceof Refused || attempt === 6) throw error;
        await new Promise((done) => setTimeout(done, attempt * 1500));
      }
    }
    job.sent = Math.max(job.sent, end);
    signal.throwIfAborted();
    progress();
  }
  return (await call(host, "finish", { id: job.id })).path!;
}

const count = (job: Job) => (job.kind === "folder" ? `${job.ends.length.toLocaleString("en-US")} ${job.ends.length === 1 ? "file" : "files"}` : "");

export function summary(job: Job): string {
  const total = job.data.size;
  const percent = total ? Math.floor((job.sent / total) * 100) : 100;
  return `${mb(job.sent)} of ${mb(total)} MB (${percent}%)${count(job) && `, ${count(job)}`}`;
}

/** The draft with the line that tells the agent where the upload is. */
export function withPath(draft: string, job: Job, saved: string): string {
  const line = job.kind === "folder" ? `Uploaded folder: ${saved} (${count(job)}, ${mb(job.data.size)} MB)` : `Uploaded file: ${saved}`;
  return `${draft.trim() ? `${draft.trimEnd()}\n\n` : ""}${line}`;
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
