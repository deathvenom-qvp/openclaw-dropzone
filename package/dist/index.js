// src/index.ts
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

// src/limits.ts
var DEFAULT_MAX_FILES = 1e4;
var tooManyFiles = (count, max) => `The folder has ${count.toLocaleString("en-US")} ${count === 1 ? "file" : "files"}, over the ${max.toLocaleString("en-US")} limit. Zip it and use Upload large file instead.`;

// src/index.ts
var CHUNK_BYTES = 4 * 1024 * 1024;
var CHUNK_FILES = 200;
var PARALLEL_FILES = 8;
var DEFAULT_MAX_MB = 1024;
var MAX_ACTIVE = 4;
var IDLE_MS = 10 * 6e4;
var STALE_PART_MS = 24 * 60 * 6e4;
function safeName(input) {
  const base = (input.split(/[\\/]/u).pop() ?? "").replace(/[\u0000-\u001f\u007f<>:"|?*\[\]`]/gu, "_").replace(/^\.+/u, "").replace(/[. ]+$/u, "");
  const ext = path.extname(base).slice(0, 20);
  const stem = Array.from(base.slice(0, base.length - path.extname(base).length)).slice(0, 60).join("");
  return `${stem || "upload"}${ext}`;
}
function safeRelativePath(input) {
  const parts = typeof input === "string" ? input.split("/") : [];
  const bad = (part) => part === "" || part === "." || part === ".." || Buffer.byteLength(part) > 255;
  if (parts.length === 0 || parts.some(bad)) throw new Error(`The folder has a file name that cannot be saved: ${String(input).slice(0, 200)}`);
  return parts.map((part) => part.replace(/[\u0000-\u001f\u007f\\]/gu, "_")).join("/");
}
function readEntries(files, maxFileCount) {
  if (!Array.isArray(files) || files.length === 0) throw new Error("The folder has no files");
  if (files.length > maxFileCount) throw new Error(tooManyFiles(files.length, maxFileCount));
  const seen = /* @__PURE__ */ new Set();
  let start = 0;
  return files.map((file) => {
    const entry = { path: safeRelativePath(file?.path), size: file?.size, start };
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw new Error("Invalid file size");
    if (seen.has(entry.path)) throw new Error(`The folder has two files named ${entry.path}`);
    seen.add(entry.path);
    start += entry.size;
    return entry;
  });
}
async function parallel(items, work) {
  const queue = items.values();
  let failed = false;
  const results = await Promise.allSettled(
    Array.from({ length: PARALLEL_FILES }, async () => {
      for (const item of queue) {
        if (failed) return;
        await work(item).catch((error) => {
          failed = true;
          throw error;
        });
      }
    })
  );
  for (const result of results) if (result.status === "rejected") throw result.reason;
}
async function writeEntry(upload, entry, position, bytes) {
  const target = upload.folder ? path.join(upload.part, entry.path) : upload.part;
  const parent = path.dirname(target);
  if (upload.folder && parent !== upload.part) {
    if (!upload.made.has(parent)) upload.made.set(parent, fs.mkdir(parent, { recursive: true, mode: 448 }));
    await upload.made.get(parent);
  }
  const file = await fs.open(target, position === 0 ? "wx" : "r+", 384);
  try {
    let written = 0;
    while (written < bytes.length) {
      written += (await file.write(bytes, written, bytes.length - written, position + written)).bytesWritten;
    }
  } finally {
    await file.close();
  }
}
var removePart = (part) => fs.rm(part, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
async function publish({ part, dir, name, folder }) {
  const ext = folder ? "" : path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 1; n < 1e3; n += 1) {
    const target = path.join(dir, n === 1 ? name : `${stem} (${n})${ext}`);
    if (folder) {
      if (await fs.lstat(target).catch(() => void 0)) continue;
      try {
        await fs.rename(part, target);
        return target;
      } catch (error) {
        if (["EEXIST", "ENOTEMPTY", "ENOTDIR"].includes(error.code ?? "")) continue;
        throw error;
      }
    }
    try {
      await (await fs.open(target, "wx", 384)).close();
    } catch (error) {
      if (error.code === "EEXIST") continue;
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
var index_default = definePluginEntry({
  id: "dropzone",
  name: "Dropzone",
  description: "Drag files and folders onto the chat, or use the upload buttons; saved to the agent workspace in small pieces.",
  register(api) {
    const uploads = /* @__PURE__ */ new Map();
    const finished = /* @__PURE__ */ new Map();
    const config = api.pluginConfig;
    const maxBytes = (config?.maxMb ?? DEFAULT_MAX_MB) * 1024 * 1024;
    const maxFileCount = config?.maxFiles ?? DEFAULT_MAX_FILES;
    const discard = async (id) => {
      const upload = uploads.get(id);
      if (!upload) return;
      uploads.delete(id);
      clearTimeout(upload.idle);
      await removePart(upload.part);
    };
    const touch = (id, upload) => {
      clearTimeout(upload.idle);
      upload.idle = setTimeout(() => void exclusive(upload, () => discard(id)).catch(() => void 0), IDLE_MS);
      upload.idle.unref();
    };
    const exclusive = (upload, work) => {
      const run = upload.tail.then(work);
      upload.tail = run.catch(() => void 0);
      return run;
    };
    const lookup = (params) => {
      const id = String(params.id);
      const upload = uploads.get(id);
      if (!upload) throw new Error("This upload expired or was cancelled. Start it again.");
      return { id, upload };
    };
    const method = (name, work) => api.registerGatewayMethod(
      `dropzone.${name}`,
      async ({ params }) => {
        try {
          return { ok: true, ...await work(params) };
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      },
      { scope: "operator.write" }
    );
    method("begin", async (params) => {
      const cfg = api.runtime.config.current();
      if (cfg.gateway?.uploads?.enabled === false) throw new Error("Uploads are turned off on this Gateway");
      const folder = params.files !== void 0;
      const entries = folder ? readEntries(params.files, maxFileCount) : [{ path: "", size: params.size, start: 0 }];
      const size = entries.reduce((total, entry) => total + entry.size, 0);
      if (!folder && (!Number.isSafeInteger(size) || size < 1)) throw new Error("The file is empty");
      if (size > maxBytes) {
        throw new Error(`The ${folder ? "folder" : "file"} is ${Math.ceil(size / 1048576)} MB, over the ${maxBytes / 1048576} MB limit`);
      }
      if (uploads.size >= MAX_ACTIVE) throw new Error("Too many uploads are running. Try again shortly.");
      const agentId = String(params.agentId);
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/iu.test(agentId)) throw new Error("Unknown agent");
      const workspace = api.runtime.agent.resolveAgentWorkspaceDir(cfg, agentId);
      if (!(await fs.stat(workspace).catch(() => void 0))?.isDirectory()) throw new Error("The agent has no workspace folder");
      const dir = path.join(workspace, "uploads");
      await fs.mkdir(dir, { recursive: true, mode: 448 });
      for (const entry of await fs.readdir(dir)) {
        if (!/^\.[0-9a-f-]{36}\.part$/u.test(entry)) continue;
        const stat = await fs.stat(path.join(dir, entry)).catch(() => void 0);
        if (stat && Date.now() - stat.mtimeMs > STALE_PART_MS) await removePart(path.join(dir, entry));
      }
      const disk = await fs.statfs(dir);
      if (disk.bavail * disk.bsize < size) throw new Error("Not enough free disk space");
      const id = randomUUID();
      const part = path.join(dir, `.${id}.part`);
      if (folder) await fs.mkdir(part, { mode: 448 });
      const upload = {
        dir,
        name: safeName(String(params.name)),
        folder,
        entries,
        size,
        received: 0,
        part,
        made: /* @__PURE__ */ new Map(),
        tail: Promise.resolve()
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
        if (upload.received !== upload.size) throw new Error("The upload is incomplete");
        if (upload.folder) {
          try {
            await parallel(upload.entries.filter((entry) => entry.size === 0), (entry) => writeEntry(upload, entry, 0, new Uint8Array()));
          } catch (error) {
            await discard(id);
            throw error;
          }
        }
        const target = await publish(upload);
        uploads.delete(id);
        clearTimeout(upload.idle);
        finished.set(id, target);
        setTimeout(() => finished.delete(id), IDLE_MS).unref();
        return { path: target };
      });
    });
    method("cancel", async (params) => {
      const upload = uploads.get(String(params.id));
      if (upload) await exclusive(upload, () => discard(String(params.id)));
      return {};
    });
  }
});
export {
  index_default as default,
  safeName,
  safeRelativePath
};
