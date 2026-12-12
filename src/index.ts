import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { DEFAULT_MAX_FILES, tooManyFiles } from "./limits.js";

const CHUNK_BYTES = 4 * 1024 * 1024;
/** Keeps one request short when a folder holds many tiny files. */
const CHUNK_FILES = 200;
const PARALLEL_FILES = 8;
const DEFAULT_MAX_MB = 1024;
const MAX_ACTIVE = 4;
const IDLE_MS = 10 * 60_000;
const STALE_PART_MS = 24 * 60 * 60_000;

/** `start` is where the file begins in the upload, which is all files back to back. */
type Entry = { path: string; size: number; start: number };

type Upload = {
  dir: string;
  name: string;
  folder: boolean;
  /** A single file is one entry with an empty path. */
  entries: Entry[];
  size: number;
  received: number;
  /** Where the bytes go until the upload is complete: a file, or a folder. */
  part: string;
  made: Map<string, Promise<unknown>>;
  /** Serializes work on this upload, so a retried chunk cannot interleave. */
  tail: Promise<unknown>;
  idle?: NodeJS.Timeout;
};

/**
 * The characters a path segment cannot carry: control chars, backslash, and
 * the names SMB shares reject. One named scrub for the upload's own name and
 * every member of a dropped folder (audit findings 4–5), so the rule never
 * depends on where a file arrived from or which filesystem it lands on.
 */
const segmentScrub = /[\u0000-\u001f\u007f\\<>:"|?*\[\]`]/gu;

/** Keep the original name readable, but safe as a single path segment on SMB shares. Dotfiles keep their dots; an empty or all-dot name becomes "upload". */
function safeName(input: string): string {
  const base = (input.split(/[\\/]/u).pop() ?? "").replace(segmentScrub, "_").replace(/[. ]+$/u, "");
  const ext = path.extname(base).slice(0, 20);
  const stem = Array.from(base.slice(0, base.length - path.extname(base).length)).slice(0, 60).join("");
  return `${stem || "upload"}${ext}`;
}

/** Check a path inside an uploaded folder. Members get the same segment scrub; dotfiles keep their dots. */
function safeRelativePath(input: unknown): string {
  const parts = typeof input === "string" ? input.split("/") : [];
  const bad = (part: string) => part === "" || part === "." || part === ".." || Buffer.byteLength(part) > 255;
  if (parts.length === 0 || parts.some(bad)) throw new Error(`The folder has a file name that cannot be saved: ${String(input).slice(0, 200)}`);
  return parts.map((part) => part.replace(segmentScrub, "_")).join("/");
}

function readEntries(files: unknown, maxFileCount: number): Entry[] {
  if (!Array.isArray(files) || files.length === 0) throw new Error("The folder has no files");
  if (files.length > maxFileCount) throw new Error(tooManyFiles(files.length, maxFileCount));
  const seen = new Set<string>();
  let start = 0;
  return files.map((file: { path?: unknown; size?: unknown } | null) => {
    const entry = { path: safeRelativePath(file?.path), size: file?.size as number, start };
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw new Error("Invalid file size");
    if (seen.has(entry.path)) throw new Error(`The folder has two files named ${entry.path}`);
    seen.add(entry.path);
    start += entry.size;
    return entry;
  });
}

/** Run `work` on a few items at once. Nothing is still running when this settles. */
async function parallel<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = items.values();
  let failed = false;
  const results = await Promise.allSettled(
    Array.from({ length: PARALLEL_FILES }, async () => {
      for (const item of queue) {
        if (failed) return;
        await work(item).catch((error: unknown) => {
          failed = true;
          throw error;
        });
      }
    }),
  );
  for (const result of results) if (result.status === "rejected") throw result.reason;
}

async function writeEntry(upload: Upload, entry: Entry, position: number, bytes: Uint8Array): Promise<void> {
  const target = upload.folder ? path.join(upload.part, entry.path) : upload.part;
  const parent = path.dirname(target);
  if (upload.folder && parent !== upload.part) {
    if (!upload.made.has(parent)) upload.made.set(parent, fs.mkdir(parent, { recursive: true, mode: 0o700 }));
    await upload.made.get(parent);
  }
  const file = await fs.open(target, position === 0 ? "wx" : "r+", 0o600);
  try {
    let written = 0;
    while (written < bytes.length) {
      written += (await file.write(bytes, written, bytes.length - written, position + written)).bytesWritten;
    }
  } finally {
    await file.close();
  }
}

const removePart = (part: string) => fs.rm(part, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

/** Move the finished part to a free name without ever replacing existing files. */
async function publish({ part, dir, name, folder }: Upload): Promise<string> {
  const ext = folder ? "" : path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 1; n < 1000; n += 1) {
    const target = path.join(dir, n === 1 ? name : `${stem} (${n})${ext}`);
    if (folder) {
      if (await fs.lstat(target).catch(() => undefined)) continue;
      try {
        // Renaming a folder cannot replace a file or a folder with contents.
        await fs.rename(part, target);
        return target;
      } catch (error) {
        if (["EEXIST", "ENOTEMPTY", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
        throw error;
      }
    }
    try {
      await (await fs.open(target, "wx", 0o600)).close();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    try {
      await fs.rename(part, target);
    } catch (error) {
      await fs.rm(target, { force: true });
      throw error;
    }
    return target;
  }
  throw new Error("Too many uploads share that name");
}

export default definePluginEntry({
  id: "dropzone",
  name: "Dropzone",
  description: "Drag files and folders onto the chat, or use the upload buttons; saved to the agent workspace in small pieces.",
  register(api) {
    const uploads = new Map<string, Upload>();
    /** Saved paths by upload id, so a browser that lost the reply can ask again. */
    const finished = new Map<string, string>();
    const config = api.pluginConfig as { maxMb?: number; maxFiles?: number } | undefined;
    const maxBytes = (config?.maxMb ?? DEFAULT_MAX_MB) * 1024 * 1024;
    const maxFileCount = config?.maxFiles ?? DEFAULT_MAX_FILES;

    const discard = async (id: string) => {
      const upload = uploads.get(id);
      if (!upload) return;
      uploads.delete(id);
      clearTimeout(upload.idle);
      await removePart(upload.part);
    };
    const touch = (id: string, upload: Upload) => {
      clearTimeout(upload.idle);
      upload.idle = setTimeout(() => void exclusive(upload, () => discard(id)).catch(() => undefined), IDLE_MS);
      upload.idle.unref();
    };
    const exclusive = <T>(upload: Upload, work: () => Promise<T>): Promise<T> => {
      const run = upload.tail.then(work);
      upload.tail = run.catch(() => undefined);
      return run;
    };
    const lookup = (params: Record<string, unknown>) => {
      const id = String(params.id);
      const upload = uploads.get(id);
      if (!upload) throw new Error("This upload expired or was cancelled. Start it again.");
      return { id, upload };
    };
    /** Thrown errors are masked by the Gateway, so return a message the browser can show. */
    const method = (name: string, work: (params: Record<string, unknown>) => Promise<Record<string, unknown>>) =>
      api.registerGatewayMethod(
        `dropzone.${name}`,
        async ({ params }) => {
          try {
            return { ok: true, ...(await work(params)) };
          } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
          }
        },
        { scope: "operator.write" },
      );

    method("begin", async (params) => {
      const cfg = api.runtime.config.current() as Parameters<typeof api.runtime.agent.resolveAgentWorkspaceDir>[0];
      if (cfg.gateway?.uploads?.enabled === false) throw new Error("Uploads are turned off on this Gateway");
      const folder = params.files !== undefined;
      const entries = folder ? readEntries(params.files, maxFileCount) : [{ path: "", size: params.size as number, start: 0 }];
      const size = entries.reduce((total, entry) => total + entry.size, 0);
      if (!folder && (!Number.isSafeInteger(size) || size < 0)) throw new Error("The file is empty");
      if (size > maxBytes) {
        throw new Error(`The ${folder ? "folder" : "file"} is ${Math.ceil(size / 1048576)} MB, over the ${maxBytes / 1048576} MB limit`);
      }
      if (uploads.size >= MAX_ACTIVE) throw new Error("Too many uploads are running. Try again shortly.");
      const agentId = String(params.agentId);
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/iu.test(agentId)) throw new Error("Unknown agent");
      const workspace = api.runtime.agent.resolveAgentWorkspaceDir(cfg, agentId);
      if (!(await fs.stat(workspace).catch(() => undefined))?.isDirectory()) throw new Error("The agent has no workspace folder");
      const dir = path.join(workspace, "uploads");
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      // A Gateway restart can strand unfinished parts; nothing else removes them.
      for (const entry of await fs.readdir(dir)) {
        if (!/^\.[0-9a-f-]{36}\.part$/u.test(entry)) continue;
        const stat = await fs.stat(path.join(dir, entry)).catch(() => undefined);
        if (stat && Date.now() - stat.mtimeMs > STALE_PART_MS) await removePart(path.join(dir, entry));
      }
      const disk = await fs.statfs(dir);
      if (disk.bavail * disk.bsize < size) throw new Error("Not enough free disk space");
      const id = randomUUID();
      const part = path.join(dir, `.${id}.part`);
      if (folder) await fs.mkdir(part, { mode: 0o700 });
      const upload: Upload = {
        dir, name: safeName(String(params.name)), folder, entries, size, received: 0, part,
        made: new Map(), tail: Promise.resolve(),
      };
      uploads.set(id, upload);
      touch(id, upload);
      return { id, chunkBytes: CHUNK_BYTES, chunkFiles: CHUNK_FILES };
    });

    method("chunk", async (params) => {
      const { id, upload } = lookup(params);
      const { offset, data } = params;
      if (typeof data !== "string" || data.length > Math.ceil(CHUNK_BYTES / 3) * 4) throw new Error("Invalid chunk");
      const bytes = Buffer.from(data, "base64");
      return exclusive(upload, async () => {
        lookup(params);
        // A retry after a lost reply resends bytes that are already on disk.
        if (typeof offset === "number" && bytes.length > 0 && offset + bytes.length === upload.received) return { received: upload.received };
        if (offset !== upload.received || bytes.length === 0 || upload.received + bytes.length > upload.size) throw new Error("Chunk is out of order");
        const from = upload.received;
        const to = from + bytes.length;
        const touched = upload.entries.filter((entry) => entry.size > 0 && entry.start < to && entry.start + entry.size > from);
        if (touched.length > CHUNK_FILES) throw new Error("Invalid chunk");
        try {
          await parallel(touched, (entry) => {
            const begin = Math.max(entry.start, from);
            return writeEntry(upload, entry, begin - entry.start, bytes.subarray(begin - from, Math.min(entry.start + entry.size, to) - from));
          });
        } catch (error) {
          // Some of these bytes may be on disk, so this chunk cannot be repeated.
          await discard(id);
          throw error;
        }
        upload.received = to;
        touch(id, upload);
        return { received: upload.received };
      });
    });

    method("finish", async (params) => {
      const pending = uploads.get(String(params.id));
      if (pending) await pending.tail;
      const done = finished.get(String(params.id));
      if (done) return { path: done };
      const { id, upload } = lookup(params);
      return exclusive(upload, async () => {
        lookup(params);
        try {
          if (upload.received !== upload.size) throw new Error("The upload is incomplete");
          // Zero-byte files get no chunk, so their part does not exist yet:
          // folder members and, for a zero-byte single file, the file itself.
          await parallel(upload.entries.filter((entry) => entry.size === 0), (entry) => writeEntry(upload, entry, 0, new Uint8Array()));
          const target = await publish(upload);
          uploads.delete(id);
          clearTimeout(upload.idle);
          finished.set(id, target);
          setTimeout(() => finished.delete(id), IDLE_MS).unref();
          return { path: target };
        } catch (error) {
          // Symmetry with chunk: a failed finish discards the upload instead
          // of holding a MAX_ACTIVE slot until the idle timer evicts it.
          await discard(id);
          throw error;
        }
      });
    });

    method("cancel", async (params) => {
      const upload = uploads.get(String(params.id));
      if (upload) await exclusive(upload, () => discard(String(params.id)));
      return {};
    });
  },
});
