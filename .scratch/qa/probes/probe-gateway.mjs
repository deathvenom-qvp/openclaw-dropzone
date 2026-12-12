// Exploratory QA probes for Dropzone's Gateway handlers (dist/index.js, driven
// through the same fake-api pattern test/e2e.mjs uses).
// Flows covered: 3 maxFiles cap, 4 maxMb cap, 5 name collision "(2)" suffix,
// 6 resume-after-disconnect, plus safeName/publish/stale-part/limits edges.
// Run from the project root: node .scratch/qa/probes/probe-gateway.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dropzone-qa-gw-"));
const OC = fs.realpathSync(path.join(os.homedir(), ".openclaw/git-install/openclaw"));
fs.mkdirSync(path.join(tmp, "unit/node_modules"), { recursive: true });
fs.symlinkSync(OC, path.join(tmp, "unit/node_modules/openclaw"));
fs.copyFileSync("dist/index.js", path.join(tmp, "unit/i.mjs")); // snapshot: a sibling build cannot pull it mid-import
const plugin = (await import(pathToFileURL(path.join(tmp, "unit/i.mjs")).href)).default;

let failed = 0;
const check = (name, ok, extra = "") => {
  if (!ok) failed += 1;
  console.log(ok ? "PASS" : "FAIL", name, extra);
};

const m = {};
let up = "";
/** Register a fresh plugin instance with its own workspace. Returns the uploads dir. */
const register = (config, cfg = {}) => {
  const ws = fs.mkdtempSync(path.join(tmp, "ws-"));
  up = path.join(ws, "uploads");
  m.methods = {};
  plugin.register({
    pluginConfig: config,
    registerGatewayMethod: (n, h) => (m[n.split(".")[1]] = (params) => h({ params })),
    runtime: { config: { current: () => cfg }, agent: { resolveAgentWorkspaceDir: () => ws } },
  });
  return up;
};
const ls = () => (fs.existsSync(up) ? fs.readdirSync(up).sort() : []);
const b64 = (buf) => Buffer.from(buf).toString("base64");
const file = (name, ...parts) => ({ name, content: Buffer.concat(parts.map((p) => Buffer.from(p))) });
const CHUNK = 4 * 1024 * 1024;
const CHFILES = 200;

/** Upload a single file the way upload.ts does. */
const uploadFile = async (name, content) => {
  const r = await m.begin({ name, size: content.length, agentId: "main" });
  if (!r.ok) return r;
  for (let off = 0; off < content.length; off += CHUNK) {
    const c = await m.chunk({ id: r.id, offset: off, data: b64(content.subarray(off, off + CHUNK)) });
    if (!c.ok) return c;
  }
  return m.finish({ id: r.id });
};

/** Upload a folder the way upload.ts does: files back to back, nextEnd-shaped chunks. */
const uploadFolder = async (name, files) => {
  const r = await m.begin({ name, files: files.map((f) => ({ path: f.name, size: f.content.length })), agentId: "main" });
  if (!r.ok) return r;
  const data = Buffer.concat(files.map((f) => f.content));
  const ends = [];
  let e = 0;
  for (const f of files) { e += f.content.length; ends.push(e); }
  let sent = 0;
  while (sent < data.length) {
    const first = ends.findIndex((end) => end > sent);
    const lastFile = ends[first + CHFILES - 1] ?? data.length;
    const end = Math.min(sent + CHUNK, lastFile, data.length);
    const c = await m.chunk({ id: r.id, offset: sent, data: b64(data.subarray(sent, end)) });
    if (!c.ok) return c;
    sent = end;
  }
  return m.finish({ id: r.id });
};
const treeOf = (dir) => {
  const out = {};
  const walk = (d) => { for (const ent of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, ent.name); if (ent.isDirectory()) walk(p); else out[path.relative(dir, p)] = fs.readFileSync(p); } };
  walk(dir);
  return out;
};
const sameTree = (a, b) => {
  const x = treeOf(a), y = treeOf(b);
  const ks = new Set([...Object.keys(x), ...Object.keys(y)]);
  return [...ks].every((k) => x[k] !== undefined && y[k] !== undefined && x[k].equals(y[k]));
};

// --- flow 3: over-cap by count (maxFiles) -------------------------------------
{
  register({ maxFiles: 3 });
  const r3 = await m.begin({ name: "ok", files: [{ path: "a", size: 1 }, { path: "b", size: 1 }, { path: "c", size: 1 }], agentId: "main" });
  check("3a exactly maxFiles accepted", r3.ok === true, r3.error);
  await m.cancel({ id: r3.id });
  const r4 = await m.begin({ name: "over", files: [{ path: "a", size: 1 }, { path: "b", size: 1 }, { path: "c", size: 1 }, { path: "d", size: 1 }], agentId: "main" });
  check("3b maxFiles+1 rejected naming both counts + zip advice",
    r4.ok === false && /4 files/.test(r4.error) && /over the 3 limit/.test(r4.error) && /Zip it/.test(r4.error), r4.error);
  check("3c rejection leaves no part behind", ls().length === 0, JSON.stringify(ls()));

  register({}); // defaults: maxFiles 10000, maxMb 1024
  const big = Array.from({ length: 10000 }, (_, i) => ({ path: `f${i}`, size: 0 }));
  const rBig = await m.begin({ name: "tenk", files: big, agentId: "main" });
  check("3d default cap accepts exactly 10,000 files", rBig.ok === true, rBig.error);
  await m.cancel({ id: rBig.id });
  const rBig2 = await m.begin({ name: "tenk1", files: [...big, { path: "f10000", size: 0 }], agentId: "main" });
  check("3e default cap rejects 10,001 files with the exact message",
    rBig2.ok === false && rBig2.error === "The folder has 10,001 files, over the 10,000 limit. Zip it and use Upload large file instead.", rBig2.error);

  register({ maxFiles: 1 });
  const one = await m.begin({ name: "solo", size: 5, agentId: "main" });
  check("3f a single file bypasses maxFiles (no file list to count)", one.ok === true, one.error);
  await m.cancel({ id: one.id });
  const two = await m.begin({ name: "pair", files: [{ path: "a", size: 1 }, { path: "b", size: 1 }], agentId: "main" });
  check("3g maxFiles 1 rejects a 2-file folder", two.ok === false && /2 files/.test(two.error), two.error);

  register({ maxFiles: 0 });
  const zero = await m.begin({ name: "one", files: [{ path: "a", size: 1 }], agentId: "main" });
  check("3h maxFiles 0 rejects even one file ('1 file' singular grammar, QA finding A)",
    zero.ok === false && zero.error.startsWith("The folder has 1 file, over the 0 limit."), zero.error);
}

// --- flow 4: over-cap by size (maxMb) ------------------------------------------
{
  register({ maxMb: 1 });
  const exact = await m.begin({ name: "exact", size: 1048576, agentId: "main" });
  check("4a size exactly at maxMb accepted (boundary)", exact.ok === true, exact.error);
  await m.cancel({ id: exact.id });
  const over = await m.begin({ name: "over", size: 1048577, agentId: "main" });
  check("4b one byte over: rejected with ceil'd size in the message",
    over.ok === false && over.error === "The file is 2 MB, over the 1 MB limit", over.error);
  const foldOver = await m.begin({ name: "fold", files: [{ path: "a", size: 614400 }, { path: "b", size: 614400 }], agentId: "main" });
  check("4c folder total over cap says 'folder'",
    foldOver.ok === false && foldOver.error === "The folder is 2 MB, over the 1 MB limit", foldOver.error);
  const foldExact = await m.begin({ name: "foldok", files: [{ path: "a", size: 524288 }, { path: "b", size: 524288 }], agentId: "main" });
  check("4d folder total exactly at cap accepted", foldExact.ok === true, foldExact.error);
  await m.cancel({ id: foldExact.id });

  register({ maxMb: 0 });
  const tiny = await m.begin({ name: "tiny", size: 1, agentId: "main" });
  check("4e maxMb 0 rejects any non-empty file", tiny.ok === false && /1 MB, over the 0 MB limit/.test(tiny.error), tiny.error);
  const empties = await uploadFolder("empties", [file("a", ""), file("b/c", "")]);
  check("4f maxMb 0 still accepts an all-empty folder (0 > 0 is false)",
    empties.ok === true && fs.readFileSync(path.join(empties.path, "a")).length === 0 && fs.readFileSync(path.join(empties.path, "b/c")).length === 0, empties.error ?? empties.path);

  register({}); // default 1024
  const dExact = await m.begin({ name: "dg", size: 1024 * 1024 * 1024, agentId: "main" });
  check("4g default cap accepts exactly 1024 MB", dExact.ok === true, dExact.error);
  await m.cancel({ id: dExact.id });
  const dOver = await m.begin({ name: "dgo", size: 1024 * 1024 * 1024 + 1, agentId: "main" });
  check("4h default cap rejects 1024 MB + 1 byte", dOver.ok === false && /1025 MB, over the 1024 MB limit/.test(dOver.error), dOver.error);

  register({}, { gateway: { uploads: { enabled: false } } });
  const off = await m.begin({ name: "off", size: 1, agentId: "main" });
  check("4i gateway uploads.enabled=false turns begin away", off.ok === false && off.error === "Uploads are turned off on this Gateway", off.error);
}

// --- flow 5: name collision -> "(2)" suffix --------------------------------------
{
  register({});
  // 5a plain file collision.
  const a1 = await uploadFile("x.txt", Buffer.from("one"));
  const a2 = await uploadFile("x.txt", Buffer.from("two"));
  check("5a file collision gets 'x (2).txt', both contents intact",
    a1.path.endsWith("/x.txt") && a2.path.endsWith("/x (2).txt")
    && fs.readFileSync(a1.path).toString() === "one" && fs.readFileSync(a2.path).toString() === "two",
    `${a1.path} | ${a2.path}`);

  // 5b extension preserved in the suffixed name.
  const b1 = await uploadFile("report.pdf", Buffer.from("r"));
  const b2 = await uploadFile("report.pdf", Buffer.from("r"));
  check("5b extension kept: 'report (2).pdf'", b2.path.endsWith("/report (2).pdf"), b2.path);
  await uploadFile("report.pdf", Buffer.from("r"));

  // 5c extension-less file.
  const c1 = await uploadFile("README", Buffer.from("r"));
  const c2 = await uploadFile("README", Buffer.from("r"));
  check("5c extension-less: 'README (2)'", c2.path.endsWith("/README (2)"), c2.path);

  // 5d folder collision, contents intact.
  const d1 = await uploadFolder("F", [file("inner.txt", "i1")]);
  const d2 = await uploadFolder("F", [file("inner.txt", "i2"), file("sub/deep.txt", "d2")]);
  check("5d folder collision gets 'F (2)' with its own tree",
    d1.path.endsWith("/F") && d2.path.endsWith("/F (2)")
    && fs.readFileSync(path.join(d1.path, "inner.txt")).toString() === "i1"
    && fs.readFileSync(path.join(d2.path, "inner.txt")).toString() === "i2"
    && fs.readFileSync(path.join(d2.path, "sub/deep.txt")).toString() === "d2",
    `${d1.path} | ${d2.path}`);

  // 5e file landing where a FOLDER already is (O_EXCL on a dir must be EEXIST, not EISDIR).
  const e1 = await uploadFolder("Z", [file("z.txt", "z")]);
  const e2 = await uploadFile("Z", Buffer.from("file-now"));
  check("5e file named like an existing folder lands at 'Z (2)'",
    e2.ok === true && e2.path.endsWith("/Z (2)") && fs.statSync(e1.path).isDirectory() && fs.readFileSync(e2.path).toString() === "file-now",
    e2.error ?? `${e1.path} | ${e2.path}`);

  // 5f folder landing where a FILE already is (lstat sees it, suffixes instead of replacing).
  const f1 = await uploadFile("Y", Buffer.from("was-a-file"));
  const f2 = await uploadFolder("Y", [file("now/a.txt", "a")]);
  check("5f folder named like an existing file lands at 'Y (2)' as a folder",
    f2.ok === true && f2.path.endsWith("/Y (2)") && fs.statSync(f2.path).isDirectory()
    && fs.readFileSync(f1.path).toString() === "was-a-file"
    && fs.readFileSync(path.join(f2.path, "now/a.txt")).toString() === "a",
    f2.error ?? `${f1.path} | ${f2.path}`);

  // 5g suffix chain walks up the numbering (fresh workspace: 5a already made x.txt + x (2).txt).
  register({});
  await uploadFile("x.txt", Buffer.from("1"));
  await uploadFile("x.txt", Buffer.from("2"));
  const g3 = await uploadFile("x.txt", Buffer.from("3"));
  check("5g third 'x.txt' becomes 'x (3).txt'", g3.path.endsWith("/x (3).txt"), g3.path);

  // 5h top-level dotfiles keep their dot (audit finding 5): ".env" and "env"
  // are distinct names now — no collision, no "(2)".
  register({});
  const h1 = await uploadFile(".env", Buffer.from("A=1"));
  const h2 = await uploadFile("env", Buffer.from("A=2"));
  check("5h '.env' saves as '.env' and 'env' stays 'env' — no collision",
    h1.path.endsWith("/.env") && h2.path.endsWith("/env") && !ls().some((n) => n.includes("(")), `${h1.path} | ${h2.path}`);

  // 5i safeName battery — each upload in its own workspace so mapping is exact.
  const cases = [
    ["empty name", "", "upload"],
    ["'.'", ".", "upload"],
    ["'..'", "..", "upload"],
    ["'...'", "...", "upload"],
    ["path separator in name", "a/b.txt", "b.txt"],
    ["backslash path", "..\\..\\c.txt", "c.txt"],
    ["SMB-illegal characters", "a<b>c:d|e?f*g[h]i`j.txt", "a_b_c_d_e_f_g_h_i_j.txt"],
    ["control character", "ctrl\u0001char.txt", "ctrl_char.txt"],
    ["trailing dot+space", "trail. ", "trail"],
    ["leading space kept", " lead", " lead"],
    ["stem over 60 truncated", "n".repeat(70) + ".txt", "n".repeat(60) + ".txt"],
    ["extension over 20 truncated", "f." + "z".repeat(30), "f." + "z".repeat(19)],
    ["unicode + quotes + spaces kept", "é 日本 & 'q' #1.pdf", "é 日本 & 'q' #1.pdf"],
    ["very long name", "x".repeat(255), "x".repeat(60)],
  ];
  for (const [label, name, want] of cases) {
    register({});
    const r = await uploadFile(name, Buffer.from("c"));
    const got = r.ok ? path.basename(r.path) : `ERR ${r.error}`;
    check(`5i safeName ${label}: ${JSON.stringify(name)} -> ${JSON.stringify(want)}`, got === want, got);
  }

  // 5j the numbering loop's bound.
  register({});
  fs.mkdirSync(up, { recursive: true });
  for (let n = 1; n <= 1000; n += 1) fs.writeFileSync(path.join(up, n === 1 ? "x.txt" : `x (${n}).txt`), "pre");
  const j = await uploadFile("x.txt", Buffer.from("late"));
  check("5j after 999 collisions: 'Too many uploads share that name'",
    j.ok === false && j.error === "Too many uploads share that name", j.error);

  // 5k sanitization collision: two distinct raw paths that sanitize identically.
  register({});
  const k = await uploadFolder("collide", [file("a\u0001b", "1"), file("a_b", "2")]);
  check("5k 'a\\u0001b' and 'a_b' collide after sanitizing -> named error",
    k.ok === false && /two files named a_b/.test(k.error), k.error);

  // 5l case-only difference survives on a case-sensitive filesystem.
  register({});
  const l1 = await uploadFile("README", Buffer.from("u"));
  const l2 = await uploadFile("readme", Buffer.from("l"));
  check("5l 'README' and 'readme' stay distinct (case-sensitive fs)",
    l1.path.endsWith("/README") && l2.path.endsWith("/readme") && !ls().some((n) => n.includes("(")),
    `${l1.path} | ${l2.path}`);
}

// --- flow 6: resume after disconnect ---------------------------------------------
{
  register({});
  const files = [file("a.txt", "aaaaa"), file("b/c.txt", "bbbb"), file("d.bin", "cccccc")]; // 15 bytes total
  const begin = await m.begin({ name: "res", files: files.map((f) => ({ path: f.name, size: f.content.length })), agentId: "main" });
  check("6a begin ok", begin.ok === true, begin.error);
  const data = Buffer.concat(files.map((f) => f.content));
  const cA = await m.chunk({ id: begin.id, offset: 0, data: b64(data.subarray(0, 8)) });
  check("6b first chunk ok", cA.ok === true && cA.received === 8, JSON.stringify(cA));
  const cA2 = await m.chunk({ id: begin.id, offset: 0, data: b64(data.subarray(0, 8)) });
  check("6c LOST REPLY: resent chunk is idempotent, not double-written",
    cA2.ok === true && cA2.received === 8, JSON.stringify(cA2));
  const cB = await m.chunk({ id: begin.id, offset: 8, data: b64(data.subarray(8)) });
  check("6d next chunk continues at the right offset", cB.ok === true && cB.received === 15, JSON.stringify(cB));
  const fin = await m.finish({ id: begin.id });
  check("6e finish returns the published path", fin.ok === true && fin.path.endsWith("/res"), fin.error ?? fin.path);
  check("6f resumed contents identical to the source",
    sameTree(path.join(up, "res"), (() => { const d = fs.mkdtempSync(path.join(tmp, "src-")); for (const f of files) { const p = path.join(d, f.name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, f.content); } return d; })()));
  const fin2 = await m.finish({ id: begin.id });
  check("6g finish can be repeated (same path)", fin2.ok === true && fin2.path === fin.path, fin2.error ?? fin2.path);

  // Out-of-order and bad chunks.
  const b2 = await m.begin({ name: "oo", files: [{ path: "a", size: 4 }, { path: "b", size: 4 }], agentId: "main" });
  await m.chunk({ id: b2.id, offset: 0, data: b64(Buffer.from("aaaa")) });
  const bad = await m.chunk({ id: b2.id, offset: 2, data: b64(Buffer.from("xxx")) });
  check("6h chunk at the wrong offset refused (2+3 bytes != received 4)", bad.ok === false && bad.error === "Chunk is out of order", bad.error);
  const past = await m.chunk({ id: b2.id, offset: 4, data: b64(Buffer.from("0123456789")) });
  check("6i chunk past the end refused", past.ok === false && past.error === "Chunk is out of order", past.error);
  const zeroChunk = await m.chunk({ id: b2.id, offset: 4, data: "" });
  check("6j zero-byte chunk refused", zeroChunk.ok === false && zeroChunk.error === "Chunk is out of order", zeroChunk.error);
  const neg = await m.chunk({ id: b2.id, offset: -1, data: b64(Buffer.from("x")) });
  check("6l negative offset refused", neg.ok === false && neg.error === "Chunk is out of order", neg.error);
  const early = await m.finish({ id: b2.id });
  check("6k finish before all bytes: 'The upload is incomplete'",
    early.ok === false && early.error === "The upload is incomplete", early.error);
  const zombie = await m.chunk({ id: b2.id, offset: 0, data: b64(Buffer.from("aaaa")) });
  check("6k2 a failed finish discards the upload — no zombie holding a slot (finding 6)",
    zombie.ok === false && /expired or was cancelled/.test(zombie.error), zombie.error);
  await m.cancel({ id: b2.id });

  // Expired / cancelled uploads.
  const gone = await m.chunk({ id: "no-such-id", offset: 0, data: "AA==" });
  check("6m unknown upload id: 'expired or was cancelled. Start it again.'",
    gone.ok === false && gone.error === "This upload expired or was cancelled. Start it again.", gone.error);
  const b3 = await m.begin({ name: "cx", size: 4, agentId: "main" });
  await m.chunk({ id: b3.id, offset: 0, data: b64(Buffer.from("AAAA")) });
  const cx = await m.cancel({ id: b3.id });
  check("6n cancel ok and removes the part", cx.ok === true && !ls().some((n) => n.startsWith(".")), JSON.stringify(ls()));
  const afterCx = await m.chunk({ id: b3.id, offset: 0, data: b64(Buffer.from("AAAA")) });
  check("6o chunk after cancel: expired message (browser starts over)",
    afterCx.ok === false && /expired or was cancelled/.test(afterCx.error), afterCx.error);
  const cx2 = await m.cancel({ id: "no-such-id" });
  check("6p cancel of an unknown id is a harmless no-op", cx2.ok === true);

  // MAX_ACTIVE backstop.
  register({});
  const ids = [];
  for (let i = 0; i < 4; i += 1) { const r = await m.begin({ name: `par${i}`, size: 1, agentId: "main" }); ids.push(r.id); }
  check("6q four concurrent uploads accepted", ids.every(Boolean));
  const fifth = await m.begin({ name: "par4", size: 1, agentId: "main" });
  check("6r fifth concurrent upload refused", fifth.ok === false && fifth.error === "Too many uploads are running. Try again shortly.", fifth.error);
  await m.chunk({ id: ids[0], offset: 0, data: b64(Buffer.from("A")) }); // complete it; a failed finish discards too (finding 6)
  await m.finish({ id: ids[0] });
  const sixth = await m.begin({ name: "par5", size: 1, agentId: "main" });
  check("6s freeing a slot lets the next begin through", sixth.ok === true, sixth.error);
  for (const id of [...ids.slice(1), sixth.id]) await m.cancel({ id });

  // CHUNK_FILES backstop (hostile client: one chunk spanning more files than a chunk may touch).
  register({});
  const many = await m.begin({ name: "many", files: Array.from({ length: 201 }, (_, i) => ({ path: `f${i}`, size: 1 })), agentId: "main" });
  const wide = await m.chunk({ id: many.id, offset: 0, data: b64(Buffer.alloc(201, 97)) });
  check("6t chunk touching 201 files refused ('Invalid chunk')", wide.ok === false && wide.error === "Invalid chunk", wide.error);
  const exact = await m.begin({ name: "exact", files: Array.from({ length: 200 }, (_, i) => ({ path: `f${i}`, size: 1 })), agentId: "main" });
  const atLimit = await m.chunk({ id: exact.id, offset: 0, data: b64(Buffer.alloc(200, 97)) });
  check("6u chunk touching exactly 200 files accepted", atLimit.ok === true, atLimit.error);
  const longData = await m.chunk({ id: exact.id, offset: 200, data: "A".repeat(Math.ceil(CHUNK / 3) * 4 + 1) });
  check("6v oversized base64 payload refused", longData.ok === false && longData.error === "Invalid chunk", longData.error);
  await m.cancel({ id: exact.id }); await m.cancel({ id: many.id });

  // Stranded parts: only old UUID-named parts are swept on begin.
  register({});
  fs.mkdirSync(up, { recursive: true }); // begin creates it; the probe plants parts before any begin
  const stale = path.join(up, ".11111111-2222-3333-4444-555555555555.part");
  const fresh = path.join(up, ".99999999-9999-4999-8999-999999999999.part");
  const odd = path.join(up, ".not-a-uuid.part");
  for (const d of [stale, fresh, odd]) fs.mkdirSync(d);
  const old = new Date(Date.now() - 48 * 3600 * 1000);
  fs.utimesSync(stale, old, old);
  const sweep = await m.begin({ name: "swept", size: 1, agentId: "main" });
  check("6w stale (>24h) UUID part swept on begin", sweep.ok === true && !fs.existsSync(stale), sweep.error);
  check("6x fresh UUID part and non-UUID part kept", fs.existsSync(fresh) && fs.existsSync(odd), JSON.stringify(ls()));
  await m.cancel({ id: sweep.id });

  // Idempotent resend accepts different bytes at the same offset (hostile-client note).
  register({});
  const ib = await m.begin({ name: "idem", size: 2, agentId: "main" });
  await m.chunk({ id: ib.id, offset: 0, data: b64(Buffer.from("ab")) });
  const diff = await m.chunk({ id: ib.id, offset: 0, data: b64(Buffer.from("XY")) });
  const idf = await m.finish({ id: ib.id });
  check("6y resend at received boundary is accepted without rewriting (same-offset new bytes ignored)",
    diff.ok === true && diff.received === 2 && idf.ok && fs.readFileSync(idf.path).toString() === "ab", idf.error ?? "");

  // Zero-byte single file and empty file list.
  register({});
  const empty = await m.begin({ name: "empty", size: 0, agentId: "main" });
  check("6z zero-byte single file accepted (finding 3: one rule for files and folder members)", empty.ok === true, empty.error);
  const ef = await m.finish({ id: empty.id });
  check("6z2 finish saves it as an empty file (the part is created in finish, not by a chunk)",
    ef.ok === true && ef.path.endsWith("/empty") && fs.statSync(ef.path).size === 0, ef.error ?? ef.path);
  const nofiles = await m.begin({ name: "nofiles", files: [], agentId: "main" });
  check("6aa empty file list refused: 'The folder has no files'",
    nofiles.ok === false && nofiles.error === "The folder has no files", nofiles.error);

  // Agent id validation.
  register({});
  const badAgent = await m.begin({ name: "ba", size: 1, agentId: "Not An Id" });
  check("6bb malformed agentId refused", badAgent.ok === false && badAgent.error === "Unknown agent", badAgent.error);
  const longAgent = await m.begin({ name: "la", size: 1, agentId: "a".repeat(65) });
  check("6cc 65-char agentId refused", longAgent.ok === false && longAgent.error === "Unknown agent", longAgent.error);
}

console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);
