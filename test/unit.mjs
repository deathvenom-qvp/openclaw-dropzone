// Unit tests for Dropzone's DOM-free logic (src/pure.ts, bundled to dist/pure.mjs):
// the recursive walk, the caps messages, and the draft/path formatting.
// Run with coverage: node --test --experimental-test-coverage test/unit.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  collectDropped,
  countFiles,
  fileOf,
  mb,
  nameOf,
  pathLine,
  rejectionText,
  tooManyFiles,
  walkDirectory,
  withPath,
} from "../dist/pure.mjs";

const fileEntry = (name, size) => ({ isFile: true, isDirectory: false, name, file: (ok) => ok({ size, name }) });
const paged = (entries) => ({
  readEntries(ok) {
    const batch = entries.splice(0, 100); // Chrome hands over at most 100 at a time.
    ok(batch);
  },
});
const dirEntry = (name, children) => ({ isDirectory: true, isFile: false, name, createReader: () => paged(children) });

test("walk: every file with its relative path, no filtering", async () => {
  const root = dirEntry("Project [v2]", [
    dirEntry("sub", [fileEntry("a.txt", 3), dirEntry("deep", [fileEntry("b.txt", 4)])]),
    fileEntry(".env", 1),
    dirEntry(".git", [fileEntry("config", 0)]),
    dirEntry("node_modules", [dirEntry("pkg", [fileEntry("i.js", 2)])]),
    dirEntry("empty", []),
    dirEntry("plans", [fileEntry("é 日本 & 'q' #1.pdf", 90000)]),
  ]);
  const walked = await walkDirectory(root);
  assert.deepEqual(
    walked.map((w) => w.path).sort(),
    [".env", ".git/config", "node_modules/pkg/i.js", "plans/é 日本 & 'q' #1.pdf", "sub/a.txt", "sub/deep/b.txt"],
  );
});

test("walk: sizes and blobs come from the entries", async () => {
  const root = dirEntry("r", [fileEntry("a.bin", 42)]);
  const walked = await walkDirectory(root);
  assert.equal(walked.length, 1);
  assert.equal((await fileOf(walked[0].entry)).size, 42);
});

test("walk: symlink cycle guard — identity and path repeats terminate", async () => {
  const kids = [fileEntry("x.txt", 1)];
  const root = { isDirectory: true, isFile: false, name: "root", createReader: () => paged(kids) };
  kids.push(root); // the same directory object again (symlink to an ancestor)
  kids.push({ isDirectory: true, isFile: false, name: "loop", createReader: () => paged([root]) }); // a cycle by path
  const walked = await walkDirectory(root);
  assert.deepEqual(walked.map((w) => w.path), ["x.txt"]);
});

test("walk: drains more than one batch of 100", async () => {
  const kids = Array.from({ length: 250 }, (_, i) => fileEntry(`f${i}`, i));
  const walked = await walkDirectory(dirEntry("many", kids));
  assert.equal(walked.length, 250);
});

test("walk: depth backstop terminates a deep chain", async () => {
  let deepest = dirEntry("d120", [fileEntry("bottom.txt", 1)]);
  for (let i = 119; i >= 1; i -= 1) deepest = dirEntry(`d${i}`, [deepest, fileEntry(`at${i}.txt`, 1)]);
  const walked = await walkDirectory(deepest);
  assert.ok(walked.some((w) => w.path === "at1.txt"));
  assert.ok(!walked.some((w) => w.path.endsWith("bottom.txt")), "past the depth backstop");
});

test("walk: reader errors reject", async () => {
  const root = { isDirectory: true, isFile: false, name: "r", createReader: () => ({ readEntries: (_ok, err) => err(new Error("nope")) }) };
  await assert.rejects(walkDirectory(root), /nope/);
});

const transferOf = (items, files) => ({ items: Object.assign(items, { item: undefined }), files });

test("collectDropped: a folder entry walks into relative paths", async () => {
  const folder = dirEntry("My Project", [fileEntry(".env", 1), dirEntry("src", [fileEntry("a.ts", 2)])]);
  const dropped = await collectDropped(transferOf([{ webkitGetAsEntry: () => folder }]));
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0].kind, "folder");
  assert.equal(dropped[0].name, "My Project");
  assert.deepEqual(dropped[0].files.map((f) => f.path).sort(), [".env", "src/a.ts"]);
});

test("collectDropped: getAsFileSystemEntry works too", async () => {
  const f = fileEntry("solo.txt", 5);
  const dropped = await collectDropped(transferOf([{ getAsFileSystemEntry: () => f }]));
  assert.equal(dropped[0].kind, "file");
  assert.equal(dropped[0].files[0].path, "");
  assert.equal(dropped[0].files[0].size, 5);
});

test("collectDropped: entries-less items fall back to getAsFile", async () => {
  const dropped = await collectDropped(transferOf([{ getAsFile: () => ({ name: "flat.txt", size: 3 }) }]));
  assert.equal(dropped[0].kind, "file");
  assert.equal(dropped[0].name, "flat.txt");
});

test("collectDropped: no items at all uses the flat file list", async () => {
  const dropped = await collectDropped(transferOf([], [{ name: "list.txt", size: 1 }]));
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0].files[0].blob.name, "list.txt");
});

test("collectDropped: an empty folder contributes nothing", async () => {
  const dropped = await collectDropped(transferOf([{ webkitGetAsEntry: () => dirEntry("void", []) }]));
  assert.deepEqual(dropped, []);
});

test("nameOf: the folder's own name, or the file's name", () => {
  assert.equal(nameOf("file", [{ name: "a.bin" }]), "a.bin");
  assert.equal(nameOf("folder", [{ name: "f", webkitRelativePath: "My Project/f" }]), "My Project");
  assert.equal(nameOf("folder", [{ name: "fallback" }]), "fallback");
});

test("mb and countFiles formatting", () => {
  assert.equal(mb(5 * 1048576), "5.0");
  assert.equal(mb(10 * 1048576), "10");
  assert.equal(mb(70 * 1048576 + 123), "70");
  assert.equal(countFiles(1), "1 file");
  assert.equal(countFiles(10001), "10,001 files");
});

test("pathLine: the draft line for files and folders", () => {
  assert.equal(pathLine("file", "/ws/uploads/x.bin"), "Uploaded file: /ws/uploads/x.bin");
  assert.equal(pathLine("folder", "/ws/uploads/My Project", 2, 3 * 1048576), "Uploaded folder: /ws/uploads/My Project (2 files, 3.0 MB)");
  assert.equal(pathLine("folder", "/ws/uploads/x"), "Uploaded folder: /ws/uploads/x");
});

test("withPath: appends to the draft, never sends", () => {
  assert.equal(withPath("", "line"), "line");
  assert.equal(withPath("   ", "line"), "line");
  assert.equal(withPath("look at this", "line"), "look at this\n\nline");
  assert.equal(withPath("look at this  \n", "line"), "look at this\n\nline");
});

test("rejectionText: names the rejected files, never truncates silently", () => {
  assert.equal(rejectionText([{ name: "huge.bin", reason: "The file is 260 MB, over the 250 MB limit" }]),
    "Drop rejected\n- huge.bin: The file is 260 MB, over the 250 MB limit");
  const many = rejectionText([
    { name: "a", reason: "why a" },
    { name: "b", reason: "why b" },
    { name: "c", reason: "why c" },
  ]);
  assert.equal(many, "3 drops rejected\n- a: why a\n- b: why b\n- c: why c");
  const overflow = rejectionText(Array.from({ length: 8 }, (_, i) => ({ name: `f${i}`, reason: "r" })));
  assert.ok(overflow.startsWith("8 drops rejected\n"));
  assert.ok(overflow.endsWith("- and 2 more"));
  assert.equal(overflow.split("\n").filter((l) => l.startsWith("- f")).length, 6);
});

test("tooManyFiles: the cap message names both counts", () => {
  const message = tooManyFiles(10001, 10000);
  assert.ok(message.includes("10,001 files"));
  assert.ok(message.includes("10,000 limit"));
  assert.ok(message.includes("Zip it"));
});

test("tooManyFiles: singular grammar at the count=1 edge (QA probe E11)", () => {
  const message = tooManyFiles(1, 0);
  assert.ok(message.startsWith("The folder has 1 file,"), message);
  assert.ok(!message.includes("1 files"), message);
  assert.ok(message.includes("over the 0 limit"), message);
});
