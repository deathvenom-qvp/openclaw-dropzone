import type { ControlUiHost } from "openclaw/plugin-sdk/control-ui";
import { countFiles, mb, nameOf, type BlobLike, type Kind } from "./pure.js";

type Reply = { ok: boolean; error?: string; id?: string; chunkBytes?: number; chunkFiles?: number; path?: string };

export type { Kind };

/** One file of an upload: its path inside the upload, and its bytes. */
export type Item = { path: string; size: number; blob: BlobLike };
/** What the user handed us: a picked or dropped file, or a whole folder. */
export type Picked = { kind: Kind; name: string; items: Item[] };

/** An answer from the plugin, as opposed to a dropped connection worth retrying. */
export class Refused extends Error {}

/** The Gateway holds an upload for 10 idle minutes; retry a dropped connection that long. */
const RETRY_MS = 10 * 60_000;

export async function call(host: ControlUiHost, name: string, params: Record<string, unknown>): Promise<Reply> {
  const reply = (await host.request(`dropzone.${name}`, params)) as Reply;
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
  name: string;
  kind: Kind;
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

/** Turn picker files into the pipeline's shape: a folder's files by their path inside it. */
export function pickedFrom(kind: Kind, files: File[]): Picked {
  if (kind === "file") return { kind, name: files[0].name, items: [{ path: "", size: files[0].size, blob: files[0] }] };
  return {
    kind,
    name: nameOf("folder", files),
    items: files.map((file) => ({ path: file.webkitRelativePath.split("/").slice(1).join("/"), size: file.size, blob: file })),
  };
}

/** Ask the Gateway for room. Nothing is sent yet. */
export async function begin(host: ControlUiHost, picked: Picked, agentId: string): Promise<Job> {
  const request =
    picked.kind === "folder"
      ? { files: picked.items.map(({ path, size }) => ({ path, size })) }
      : { size: picked.items[0].size };
  const reply = await call(host, "begin", { name: picked.name, ...request, agentId });
  let end = 0;
  return {
    name: picked.name,
    kind: picked.kind,
    data: new Blob(picked.items.map((item) => item.blob as Blob)),
    ends: picked.items.map((item) => (end += item.size)),
    id: reply.id!,
    chunkBytes: reply.chunkBytes!,
    chunkFiles: reply.chunkFiles!,
    sent: 0,
    startedAt: Date.now(),
  };
}

/** End of the next piece: limited by bytes, and by how many files it touches. */
function nextEnd(job: Job): number {
  const first = job.ends.findIndex((end) => end > job.sent);
  const lastFile = job.ends[first + job.chunkFiles - 1] ?? job.data.size;
  return Math.min(job.sent + job.chunkBytes, lastFile, job.data.size);
}

/**
 * One request with retries. A plugin answer (Refused) is final; anything else
 * is a dropped connection worth asking again — the Gateway holds the upload
 * for 10 idle minutes, so keep asking until the job's 10-minute budget is
 * spent. `finish` rides the same loop: its Gateway-side `finished` map makes
 * a repeated call return the saved path instead of failing the upload.
 */
async function retry<T>(job: Job, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    signal.throwIfAborted();
    try {
      return await work();
    } catch (error) {
      if (error instanceof Refused || Date.now() - job.startedAt > RETRY_MS) throw error;
      await new Promise((done) => setTimeout(done, attempt * 1500));
    }
  }
}

export async function send(host: ControlUiHost, job: Job, signal: AbortSignal, progress: () => void): Promise<string> {
  while (job.sent < job.data.size) {
    const offset = job.sent;
    const end = nextEnd(job);
    const data = await toBase64(job.data.slice(offset, end));
    await retry(job, signal, () => call(host, "chunk", { id: job.id, offset, data }));
    job.sent = Math.max(job.sent, end);
    signal.throwIfAborted();
    progress();
  }
  return (await retry(job, signal, () => call(host, "finish", { id: job.id }))).path!;
}

const count = (job: Job) => (job.kind === "folder" ? countFiles(job.ends.length) : "");

export function summary(job: Job): string {
  const total = job.data.size;
  const percent = total ? Math.floor((job.sent / total) * 100) : 100;
  return `${mb(job.sent)} of ${mb(total)} MB (${percent}%)${count(job) && `, ${count(job)}`}`;
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
