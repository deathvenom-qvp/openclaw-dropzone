// Exploratory QA probes for Dropzone's pure logic (dist/pure.mjs).
// Flows covered: 1 empty folder, 2 single file, 7 symlink cycle, 8 dotfiles,
// 9 deep nesting, 10 MAX_DEPTH backstop — plus collectDropped/format edges.
// Run from the project root: node .scratch/qa/probes/probe-pure.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Copy the bundle so a concurrent sibling `npm run build` (rm -rf dist) cannot
// pull the file out mid-import.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dropzone-qa-pure-"));
const bundle = path.join(tmp, "pure.mjs");
fs.copyFileSync("dist/pure.mjs", bundle);
const {
  collectDropped, countFiles, mb, nameOf, pathLine, rejectionText, tooManyFiles, walkDirectory, withPath,
} = await import(pathToFileURL(bundle).href);

let failed = 0;
const check = (name, ok, extra = "") => {
  if (!ok) failed += 1;
  console.log(ok ? "PASS" : "FAIL", name, extra);
};

// --- doubles -----------------------------------------------------------------
const fileEntry = (name, size) => ({ isFile: true, isDirectory: false, name, file: async () => ({ size, name }) });
const paged = (entries) => ({
  readEntries(ok) { const batch = entries.splice(0, 100); ok(batch); },
});
const dirEntry = (name, children) => ({ isDirectory: true, isFile: false, name, createReader: () => paged(children) });
const transferOf = (items, files) => ({ items: Object.assign(items, { item: undefined }), files });

/** root -> d1 -> d2 -> ... -> dn -> bottom.txt (bottom.txt sits n dirs deep);
 *  every di also holds at-i.txt so truncation is countable. */
const chain = (n) => {
  let inner = dirEntry(`d${n}`, [fileEntry("bottom.txt", 1), fileEntry(`at${n}.txt`, 1)]);
  for (let i = n - 1; i >= 1; i -= 1) {
    const next = inner;
    inner = dirEntry(`d${i}`, [next, fileEntry(`at${i}.txt`, 1)]);
  }
  return { isDirectory: true, isFile: false, name: "root", createReader: () => paged(n >= 1 ? [inner] : []) };
};

// --- flow 1: empty folder drop ----------------------------------------------
{
  const dropped = await collectDropped(transferOf([{ webkitGetAsEntry: () => dirEntry("void", []) }]));
  check("1a empty folder contributes nothing", dropped.length === 0, JSON.stringify(dropped));

  const nested = dirEntry("e", [dirEntry("f", []), dirEntry("g", [dirEntry("h", [])])]);
  const dropped2 = await collectDropped(transferOf([{ webkitGetAsEntry: () => nested }]));
  check("1b folder of only empty subfolders contributes nothing", dropped2.length === 0, JSON.stringify(dropped2));

  const mixed = await collectDropped(transferOf([
    { webkitGetAsEntry: () => dirEntry("void", []) },
    { webkitGetAsEntry: () => fileEntry("solo.txt", 3) },
    { webkitGetAsEntry: () => dirEntry("full", [fileEntry("a.txt", 1)]) },
  ]));
  check("1c mixed drop: empty folder vanishes, order preserved",
    mixed.length === 2 && mixed[0].name === "solo.txt" && mixed[1].name === "full",
    JSON.stringify(mixed.map((d) => d.name)));
}

// --- flow 2: single-file drop -------------------------------------------------
{
  const dropped = await collectDropped(transferOf([{ webkitGetAsEntry: () => fileEntry("solo.txt", 7) }]));
  check("2a single file: one item, empty relative path, size from blob",
    dropped.length === 1 && dropped[0].kind === "file" && dropped[0].files.length === 1
    && dropped[0].files[0].path === "" && dropped[0].files[0].size === 7,
    JSON.stringify(dropped));

  const zero = await collectDropped(transferOf([{ webkitGetAsEntry: () => fileEntry("empty.txt", 0) }]));
  check("2b zero-byte single file still collects (gateway decides later)",
    zero.length === 1 && zero[0].files[0].size === 0);

  const nullish = await collectDropped(transferOf([
    { webkitGetAsEntry: () => null, getAsFileSystemEntry: () => null, getAsFile: () => null },
    null,
  ]));
  check("2c items with no entry and no file are skipped silently", nullish.length === 0, JSON.stringify(nullish));

  const folderNullFile = dirEntry("partly", [
    fileEntry("ok.txt", 2),
    { isFile: true, isDirectory: false, name: "ghost.txt", file: async () => null },
  ]);
  const half = await collectDropped(transferOf([{ webkitGetAsEntry: () => folderNullFile }]));
  check("2d folder file whose file() resolves null is skipped, siblings kept",
    half.length === 1 && half[0].files.length === 1 && half[0].files[0].path === "ok.txt", JSON.stringify(half));

  const noReader = { isDirectory: true, isFile: false, name: "unreadable", createReader: undefined };
  const nr = await collectDropped(transferOf([{ webkitGetAsEntry: () => noReader }]));
  check("2e directory without a reader contributes nothing (not treated as a file)", nr.length === 0, JSON.stringify(nr));

  const erring = { isDirectory: true, isFile: false, name: "r", createReader: () => ({ readEntries: (_ok, err) => err(new Error("disk gone")) }) };
  let rejected = false;
  try { await collectDropped(transferOf([{ webkitGetAsEntry: () => erring }])); } catch { rejected = true; }
  check("2f walk error rejects collectDropped (drop.ts has no .catch — see findings)", rejected);
}

// --- flow 7: symlink cycle in the walked tree ----------------------------------
{
  // 7a identity cycle: the same directory object again (symlink to an ancestor).
  const kids = [fileEntry("x.txt", 1)];
  const root = { isDirectory: true, isFile: false, name: "root", createReader: () => paged(kids) };
  kids.push(root);
  const a = await walkDirectory(root);
  check("7a identity cycle terminates, files not duplicated",
    a.length === 1 && a[0].path === "x.txt", JSON.stringify(a.map((w) => w.path)));

  // 7b path cycle through a wrapper directory containing root.
  const kids2 = [fileEntry("y.txt", 1)];
  const root2 = { isDirectory: true, isFile: false, name: "root", createReader: () => paged(kids2) };
  kids2.push({ isDirectory: true, isFile: false, name: "loop", createReader: () => paged([root2, fileEntry("z.txt", 1)]) });
  const b = await walkDirectory(root2);
  check("7b path cycle: loop/z.txt kept, loop/root subtree not re-walked",
    b.map((w) => w.path).sort().join() === "loop/z.txt,y.txt", JSON.stringify(b.map((w) => w.path).sort()));

  // 7c mutual cycle between two distinct objects.
  const aa = { isDirectory: true, isFile: false, name: "a", createReader: undefined };
  const bb = { isDirectory: true, isFile: false, name: "b", createReader: undefined };
  aa.createReader = () => paged([fileEntry("in-a.txt", 1), bb]);
  bb.createReader = () => paged([fileEntry("in-b.txt", 1), aa]);
  const root3 = { isDirectory: true, isFile: false, name: "root", createReader: () => paged([aa]) };
  const c = await walkDirectory(root3);
  check("7c mutual a<->b cycle: each file once, terminates",
    c.map((w) => w.path).sort().join() === "a/b/in-b.txt,a/in-a.txt", JSON.stringify(c.map((w) => w.path).sort()));

  // 7d two sibling symlinks to the same ancestor.
  const kids4 = [fileEntry("s.txt", 1)];
  const root4 = { isDirectory: true, isFile: false, name: "root", createReader: () => paged(kids4) };
  kids4.push(root4, root4);
  const d = await walkDirectory(root4);
  check("7d duplicate sibling links to root: walked once", d.length === 1 && d[0].path === "s.txt", JSON.stringify(d));

  // 7e a cycle of FRESH objects (identity and path sets cannot name it):
  // only the MAX_DEPTH backstop terminates it. Hypothetical for Chrome
  // (entries are stable), but the backstop must still hold.
  const makeLevel = (depth) => ({
    isDirectory: true, isFile: false, name: "loop",
    createReader: () => {
      let sent = false;
      return { readEntries(ok) { if (sent) return ok([]); sent = true; ok([fileEntry(`f${depth}.txt`, 1), makeLevel(depth + 1)]); } };
    },
  });
  const e = await walkDirectory(makeLevel(0));
  check("7e fresh-object cycle ends at the depth backstop, no hang",
    e.length === 101, `got ${e.length} (want root.txt + 100 levels = 101)`);
}

// --- flow 8: dotfiles -----------------------------------------------------------
{
  const root = dirEntry("r", [
    fileEntry(".env", 1),
    dirEntry(".git", [fileEntry("config", 0), dirEntry(".hooks", [fileEntry("post-commit", 1)])]),
    fileEntry("..dots", 1),
    dirEntry(".hidden", [dirEntry(".deeper", [fileEntry("x", 1)])]),
  ]);
  const walked = await walkDirectory(root);
  const paths = walked.map((w) => w.path).sort();
  check("8a dotfiles and dotted folders walk unfiltered at every level",
    paths.join() === "..dots,.env,.git/.hooks/post-commit,.git/config,.hidden/.deeper/x",
    JSON.stringify(paths));

  const dropRoot = () => dirEntry("r", [
    fileEntry(".env", 1),
    dirEntry(".git", [fileEntry("config", 0), dirEntry(".hooks", [fileEntry("post-commit", 1)])]),
    fileEntry("..dots", 1),
    dirEntry(".hidden", [dirEntry(".deeper", [fileEntry("x", 1)])]),
  ]);
  const dropped = await collectDropped(transferOf([{ webkitGetAsEntry: dropRoot }]));
  check("8b collectDropped keeps dotted paths relative to the drop root",
    dropped.length === 1 && dropped[0].files.map((f) => f.path).sort().join() === paths.join(),
    JSON.stringify(dropped[0]?.files.map((f) => f.path)));
}

// --- flow 9: deep nesting --------------------------------------------------------
{
  const at100 = await walkDirectory(chain(100));
  check("9a 100-deep chain walks fully (100 level files + bottom)", at100.length === 101, `files=${at100.length}`);
  const deepest = at100.find((w) => w.path.endsWith("bottom.txt"));
  check("9b the depth-100 file itself is present with its full path",
    deepest !== undefined && deepest.path === Array.from({ length: 100 }, (_, i) => `d${i + 1}`).join("/") + "/bottom.txt",
    deepest?.path.slice(-40));

  const at101 = await walkDirectory(chain(101));
  check("9c file 101 directories deep is cut off by the backstop",
    !at101.some((w) => w.path.endsWith("bottom.txt")) && at101.length === 100,
    `files=${at101.length}`);

  const deep = chain(99);
  const d = await walkDirectory(deep);
  check("9d a 99-deep tree walks fully (100 files)", d.length === 100, `files=${d.length}`);
}

// --- flow 10: MAX_DEPTH backstop ---------------------------------------------------
{
  const t0 = Date.now();
  const huge = await walkDirectory(chain(400));
  check("10a 400-deep chain terminates at exactly 100 file levels", huge.length === 100, `files=${huge.length}`);
  check("10b termination is prompt (no silent stall)", Date.now() - t0 < 5000, `${Date.now() - t0}ms`);
  const maxDepthFiles = huge.filter((w) => w.path.split("/").length - 1 > 100);
  check("10c nothing deeper than 100 directories survives", maxDepthFiles.length === 0, JSON.stringify(maxDepthFiles[0]));
}

// --- collectDropped / formatting edges ---------------------------------------------
{
  // rejectionText truncation boundary: exactly 6 shows all, 7 adds "and 1 more".
  const six = rejectionText(Array.from({ length: 6 }, (_, i) => ({ name: `f${i}`, reason: "r" })));
  check("E1 rejectionText: 6 rejected items list every one, no 'more' line",
    six.split("\n").filter((l) => l.startsWith("- f")).length === 6 && !six.includes("more"), six.slice(0, 60));
  const seven = rejectionText(Array.from({ length: 7 }, (_, i) => ({ name: `f${i}`, reason: "r" })));
  check("E2 rejectionText: 7 rejected items end with '- and 1 more'", seven.endsWith("- and 1 more"), seven.slice(-30));

  check("E3 withPath normalizes whitespace-only drafts", withPath("\n\n\t ", "L") === "L");
  check("E4 withPath keeps an existing draft and separates with a blank line",
    withPath("draft  \n", "L") === "draft\n\nL");

  check("E5 nameOf folder with empty webkitRelativePath yields '' (edge; picker always prefixes)",
    nameOf("folder", [{ name: "f", webkitRelativePath: "" }]) === "");
  check("E6 nameOf file returns the file's own name", nameOf("file", [{ name: "a.bin" }]) === "a.bin");

  check("E7 countFiles(0) pluralizes as '0 files' (unreachable via drops)", countFiles(0) === "0 files");
  check("E8 mb(0) formats as '0.0'", mb(0) === "0.0");
  check("E9 pathLine folder without counts has no parenthetical",
    pathLine("folder", "/ws/uploads/x") === "Uploaded folder: /ws/uploads/x");
  check("E10 pathLine file never counts", pathLine("file", "/ws/uploads/a.bin", 3, 9) === "Uploaded file: /ws/uploads/a.bin");

  check("E11 tooManyFiles(1, 0): singular '1 file' at the count=1 edge (QA finding A, fixed in b3f3d49)",
    tooManyFiles(1, 0) === "The folder has 1 file, over the 0 limit. Zip it and use Upload large file instead.", tooManyFiles(1, 0));

  // index fallback: items.item(i) missing but items[i] present.
  const items = [{ webkitGetAsEntry: () => fileEntry("idx.txt", 4) }];
  const indexed = await collectDropped({ items: Object.assign(items, { item: undefined }), files: undefined });
  check("E12 collectDropped falls back to numeric index access", indexed.length === 1 && indexed[0].name === "idx.txt");

  // transfer with no items but a flat files list (covered by unit; confirm order).
  const flat = await collectDropped({ items: Object.assign([], { item: undefined }), files: [{ name: "p.txt", size: 1 }, { name: "q.txt", size: 2 }] });
  check("E13 flat file list fallback preserves order", flat.map((f) => f.name).join() === "p.txt,q.txt");

  // a folder whose only content is a nested empty folder + one file at depth.
  const deepOne = dirEntry("r", [dirEntry("a", [dirEntry("b", [fileEntry("c.txt", 5)])])]);
  const dd = await collectDropped(transferOf([{ webkitGetAsEntry: () => deepOne }]));
  check("E14 deep single file lands with its full relative path",
    dd[0].files[0].path === "a/b/c.txt" && dd[0].files[0].size === 5);
}

console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);
