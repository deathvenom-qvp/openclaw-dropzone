/*
 * Dropzone's DOM-free logic: the recursive walk of a dropped folder, the caps
 * messages, and the draft/path formatting. Everything here is pure (or takes
 * structural doubles), so test/unit.mjs covers it without a browser. Bundled
 * to dist/pure.mjs by build.mjs for those tests.
 */

export { tooManyFiles } from "./limits.js";

export type Kind = "file" | "folder";

/** Structural double for File/Blob; the real DOM types satisfy it. */
export type BlobLike = { size: number };

/** Structural double for FileSystemEntry and its reader. */
export type DirLike = {
  isDirectory: boolean;
  isFile: boolean;
  name: string;
  createReader?: () => { readEntries: (ok: (batch: DirLike[]) => void, err?: (error: unknown) => void) => void };
  /** The real FileEntry.file() is callback-based and requires its success callback. */
  file?: (ok: (file: BlobLike & { name?: string }) => void, err?: (error: unknown) => void) => void;
};

/** Await the callback-based FileEntry.file() without inventing a second API.
 *  The call stays on the entry (receiver and all): a detached method call
 *  throws "Illegal invocation" in Chrome. */
export function fileOf(entry: DirLike): Promise<(BlobLike & { name?: string }) | undefined> {
  if (!entry.file) return Promise.resolve(undefined);
  return new Promise((resolve) => entry.file!((blob) => resolve(blob), () => resolve(undefined)));
}

export type WalkedFile = { path: string; entry: DirLike };

/** Chrome hands directory entries over in batches of at most 100; drain them all. */
function readAll(
  reader: { readEntries: (ok: (batch: DirLike[]) => void, err?: (error: unknown) => void) => void },
): Promise<DirLike[]> {
  return new Promise((resolve, reject) => {
    const all: DirLike[] = [];
    const step = () =>
      reader.readEntries(
        (batch) => {
          if (!batch || batch.length === 0) resolve(all);
          else {
            all.push(...batch);
            step();
          }
        },
        reject,
      );
    step();
  });
}

/** Backstop against a symlink cycle the visited sets cannot name. */
const MAX_DEPTH = 100;

/**
 * The full recursive enumeration of a dropped folder (ADR 0002): every file,
 * dotfiles and node_modules included, each with its path relative to the drop's
 * root. Symlinked directories are followed; a visited set of entry identities
 * and paths guards against cycles. Empty directories contribute nothing.
 */
export async function walkDirectory(root: DirLike): Promise<WalkedFile[]> {
  const out: WalkedFile[] = [];
  const dirs = new Set<DirLike>();
  const paths = new Set<string>();
  const visit = async (dir: DirLike, prefix: string, depth: number): Promise<void> => {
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

export type DropItem = {
  webkitGetAsEntry?: () => DirLike | null;
  getAsFileSystemEntry?: () => DirLike | null;
  getAsFile?: () => (BlobLike & { name: string }) | null;
};

export type DropItemList = {
  length: number;
  item?: (index: number) => DropItem | null;
  [index: number]: DropItem | null | number;
};

export type DropTransfer = {
  items: DropItemList;
  files?: ArrayLike<BlobLike & { name: string }>;
};

export type DroppedFile = { path: string; size: number; blob: BlobLike };
export type Dropped = { name: string; kind: Kind; files: DroppedFile[] };

/**
 * One drop becomes one entry per dragged item: a folder walks into files with
 * relative paths, a file stays a single empty-path item. Items without file
 * system entries fall back to the flat file list. An empty folder contributes
 * nothing at all.
 */
export async function collectDropped(transfer: DropTransfer): Promise<Dropped[]> {
  const out: Dropped[] = [];
  for (let i = 0; i < transfer.items.length; i += 1) {
    const item = transfer.items.item?.(i) ?? (transfer.items[i] as DropItem | null | undefined) ?? null;
    if (!item) continue;
    const entry = item.webkitGetAsEntry?.() ?? item.getAsFileSystemEntry?.() ?? null;
    if (entry?.isDirectory) {
      const files: DroppedFile[] = [];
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

/** The folder's own name from a picker's files, or the file's name. */
export function nameOf(kind: Kind, files: ArrayLike<{ name: string; webkitRelativePath?: string }>): string {
  if (kind === "file") return files[0].name;
  return (files[0].webkitRelativePath ?? files[0].name).split("/")[0];
}

export const mb = (bytes: number) => (bytes / 1048576).toFixed(bytes < 10 * 1048576 ? 1 : 0);

export const countFiles = (count: number) => `${count.toLocaleString("en-US")} ${count === 1 ? "file" : "files"}`;

/** The line that tells the agent where the upload landed. */
export function pathLine(kind: Kind, saved: string, fileCount?: number, sizeBytes?: number): string {
  if (kind === "file") return `Uploaded file: ${saved}`;
  const parts: string[] = [];
  if (fileCount !== undefined) parts.push(countFiles(fileCount));
  if (sizeBytes !== undefined) parts.push(`${mb(sizeBytes)} MB`);
  return `Uploaded folder: ${saved}${parts.length > 0 ? ` (${parts.join(", ")})` : ""}`;
}

/** The draft with that line appended, the way big-upload ever did. */
export function withPath(draft: string, line: string): string {
  return `${draft.trim() ? `${draft.trimEnd()}\n\n` : ""}${line}`;
}

/** The dismissible Rejection toast body: names every rejected item, never truncates silently. */
export function rejectionText(rejected: { name: string; reason: string }[]): string {
  const shown = rejected.slice(0, 6).map((entry) => `- ${entry.name}: ${entry.reason}`);
  const more = rejected.length - shown.length;
  const head = rejected.length === 1 ? "Drop rejected" : `${rejected.length} drops rejected`;
  return more > 0 ? `${head}\n${shown.join("\n")}\n- and ${more} more` : `${head}\n${shown.join("\n")}`;
}
