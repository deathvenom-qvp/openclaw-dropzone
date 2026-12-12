// src/limits.ts
var tooManyFiles = (count, max) => `The folder has ${count.toLocaleString("en-US")} ${count === 1 ? "file" : "files"}, over the ${max.toLocaleString("en-US")} limit. Zip it and use Upload large file instead.`;

// src/pure.ts
function fileOf(entry) {
  const file = entry.file;
  if (!file) return Promise.resolve(void 0);
  return new Promise((resolve) => file((blob) => resolve(blob), () => resolve(void 0)));
}
function readAll(reader) {
  return new Promise((resolve, reject) => {
    const all = [];
    const step = () => reader.readEntries(
      (batch) => {
        if (!batch || batch.length === 0) resolve(all);
        else {
          all.push(...batch);
          step();
        }
      },
      reject
    );
    step();
  });
}
var MAX_DEPTH = 100;
async function walkDirectory(root) {
  const out = [];
  const dirs = /* @__PURE__ */ new Set();
  const paths = /* @__PURE__ */ new Set();
  const visit = async (dir, prefix, depth) => {
    if (depth > MAX_DEPTH || dirs.has(dir) || paths.has(prefix)) return;
    dirs.add(dir);
    paths.add(prefix);
    const reader = dir.createReader?.();
    if (!reader) return;
    for (const entry of await readAll(reader)) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory) await visit(entry, path, depth + 1);
      else if (entry.isFile) out.push({ path, entry });
    }
  };
  await visit(root, "", 0);
  return out;
}
async function collectDropped(transfer) {
  const out = [];
  for (let i = 0; i < transfer.items.length; i += 1) {
    const item = transfer.items.item?.(i) ?? transfer.items[i] ?? null;
    if (!item) continue;
    const entry = item.webkitGetAsEntry?.() ?? item.getAsFileSystemEntry?.() ?? null;
    if (entry?.isDirectory) {
      const files = [];
      for (const walked of await walkDirectory(entry)) {
        const blob = await fileOf(walked.entry);
        if (blob) files.push({ path: walked.path, size: blob.size, blob });
      }
      if (files.length > 0) out.push({ name: entry.name, kind: "folder", files });
    } else if (entry?.isFile) {
      const blob = await fileOf(entry);
      if (blob) out.push({ name: entry.name, kind: "file", files: [{ path: "", size: blob.size, blob }] });
    } else {
      const file = item.getAsFile?.();
      if (file) out.push({ name: file.name, kind: "file", files: [{ path: "", size: file.size, blob: file }] });
    }
  }
  if (out.length === 0 && transfer.files) {
    for (const file of Array.from(transfer.files)) {
      if (file) out.push({ name: file.name, kind: "file", files: [{ path: "", size: file.size, blob: file }] });
    }
  }
  return out;
}
function nameOf(kind, files) {
  if (kind === "file") return files[0].name;
  return (files[0].webkitRelativePath ?? files[0].name).split("/")[0];
}
var mb = (bytes) => (bytes / 1048576).toFixed(bytes < 10 * 1048576 ? 1 : 0);
var countFiles = (count) => `${count.toLocaleString("en-US")} ${count === 1 ? "file" : "files"}`;
function pathLine(kind, saved, fileCount, sizeBytes) {
  if (kind === "file") return `Uploaded file: ${saved}`;
  const parts = [];
  if (fileCount !== void 0) parts.push(countFiles(fileCount));
  if (sizeBytes !== void 0) parts.push(`${mb(sizeBytes)} MB`);
  return `Uploaded folder: ${saved}${parts.length > 0 ? ` (${parts.join(", ")})` : ""}`;
}
function withPath(draft, line) {
  return `${draft.trim() ? `${draft.trimEnd()}

` : ""}${line}`;
}
function rejectionText(rejected) {
  const shown = rejected.slice(0, 6).map((entry) => `- ${entry.name}: ${entry.reason}`);
  const more = rejected.length - shown.length;
  const head = rejected.length === 1 ? "Drop rejected" : `${rejected.length} drops rejected`;
  return more > 0 ? `${head}
${shown.join("\n")}
- and ${more} more` : `${head}
${shown.join("\n")}`;
}
export {
  collectDropped,
  countFiles,
  fileOf,
  mb,
  nameOf,
  pathLine,
  rejectionText,
  tooManyFiles,
  walkDirectory,
  withPath
};
