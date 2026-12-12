import { createRequire } from "node:module"; import fs from "node:fs"; import net from "node:net"; import path from "node:path"; import { createHash } from "node:crypto";
const [, , W, WS, OC] = process.argv; const { chromium } = createRequire(OC + "/package.json")("playwright-core");
let failed = 0; const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(ok ? "PASS" : "FAIL", name, extra); };
const up = path.join(WS, "uploads"); const ls = () => (fs.existsSync(up) ? fs.readdirSync(up).sort() : []);
const tree = (root) => { const out = {}; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out[path.relative(root, p)] = createHash("sha256").update(fs.readFileSync(p)).digest("hex"); } }; walk(root); return out; };
const same = (a, b) => { const x = tree(a), y = tree(b), ks = new Set([...Object.keys(x), ...Object.keys(y)]); const diff = [...ks].filter((k) => x[k] !== y[k]); return { ok: diff.length === 0, note: `${Object.keys(x).length} files${diff.length ? " DIFF " + diff.slice(0, 5) : ""}` }; };
const socks = new Set(); net.createServer((c) => { const u = net.connect(18998, "127.0.0.1"); socks.add(c); c.pipe(u); u.pipe(c); const k = () => { c.destroy(); u.destroy(); socks.delete(c); }; c.on("error", k).on("close", k); u.on("error", k).on("close", k); }).listen(18996, "127.0.0.1");
const ctx = await chromium.launchPersistentContext(W + "/brave", { executablePath: "/opt/brave.com/brave/brave", headless: true, viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2, colorScheme: "dark" });
const p = ctx.pages()[0]; p.on("pageerror", (e) => console.log("[pageerror]", e.message.slice(0, 200)));
let rpcSocket; p.on("websocket", (w) => { rpcSocket = w; });
await p.goto("http://127.0.0.1:18996/chat/main#token=testtoken-local-only"); await p.waitForTimeout(9000);
const btn = { file: p.getByRole("button", { name: "Upload large file" }).first(), folder: p.getByRole("button", { name: "Upload folder" }).first() };
check("both buttons", (await btn.file.count()) === 1 && (await btn.folder.count()) === 1);
check("default add-files control replaced", (await p.evaluate(() => [...document.querySelectorAll(".agent-chat__attach-menu")].filter((e) => e.offsetParent !== null).length)) === 0);
const bb = await btn.file.boundingBox(); await p.screenshot({ path: W + "/buttons.png", clip: { x: bb.x - 50, y: bb.y - 45, width: 330, height: 85 } });
const box = p.locator("textarea, [contenteditable=true]").first(); const draft = () => box.evaluate((e) => e.value ?? e.innerText); const body = () => p.evaluate(() => document.body.innerText);
const start = async (kind, name) => { await box.fill("look at this"); const [fc] = await Promise.all([p.waitForEvent("filechooser"), btn[kind].click()]); await fc.setFiles(path.join(W, "files", name)); return Date.now(); };
const done = async (s, ms = 150000) => { while (Date.now() - s < ms) { const d = await draft(); if (/Uploaded (file|folder):/.test(d)) return d; const b = await body(); if (/Couldn.t finish/.test(b)) return "REFUSED " + (b.match(/The (?:folder|file) (?:is|has)[^\n]*/)?.[0] ?? b.slice(-300)); await p.waitForTimeout(200); } return "TIMEOUT " + (await body()).slice(-300); };
const moving = async () => { for (let i = 0; i < 300; i++) { if (/ MB \((?!0%)\d+%\)/.test(await body())) return; await p.waitForTimeout(50); } };
const dismiss = async () => { const d = p.getByRole("button", { name: "Dismiss" }).first(); if (await d.count()) await d.click(); await p.waitForTimeout(300); };
const folder = async (name, saved) => { const s = await start("folder", name); if (name.startsWith("My") && !saved.includes("(2)")) { await moving(); await p.screenshot({ path: W + "/progress.png", clip: { x: 350, y: 560, width: 850, height: 240 } }); check("other button disabled while uploading", await btn.file.isDisabled()); } const d = await done(s); const t = ((Date.now() - s) / 1000).toFixed(1) + "s"; const ok = d.includes("Uploaded folder: " + path.join(up, saved) + " ("); check("folder " + name, ok, t + " " + JSON.stringify(d)); if (ok) { const r = same(path.join(W, "files", name), path.join(up, saved)); check("  contents identical", r.ok, r.note); } };
await folder("My Project [v2]", "My Project _v2_");
check("file button enabled again", !(await btn.file.isDisabled()));
await folder("My Project [v2]", "My Project _v2_ (2)");
await folder("only-empty", "only-empty");
for (const [name, want] of [["toobig", "The folder is 270 MB, over the 250 MB limit"], ["toomany", "The folder has 10,001 files, over the 10,000 limit"]]) { const d = await done(await start("folder", name)); check(name + " refused", d.includes(want), d.slice(0, 160)); await dismiss(); }
let s = await start("folder", "medium"); await moving(); const during = ls().filter((n) => n.startsWith(".")); await p.getByRole("button", { name: /^Cancel/ }).first().click(); await p.waitForTimeout(5000);
check("cancel removes partial folder", during.length === 1 && !ls().some((n) => n.startsWith(".") || n === "medium"), JSON.stringify(ls()));
s = await start("folder", "medium"); await moving(); const cut = socks.size; for (const c of socks) c.destroy(); let d = await done(s);
check("resumes after dropped connection", d.includes("Uploaded folder:"), `cut ${cut}, ${((Date.now() - s) / 1000).toFixed(1)}s ${JSON.stringify(d.slice(0, 160))}`); if (d.includes("Uploaded")) { const r = same(W + "/files/medium", up + "/medium"); check("  contents identical", r.ok, r.note); }
s = await start("file", "single.bin"); d = await done(s); check("single file still works", d.includes("Uploaded file: " + up + "/single.bin") && fs.readFileSync(W + "/files/single.bin").equals(fs.readFileSync(up + "/single.bin")), JSON.stringify(d));
// Drag anywhere: overlay on dragenter, dropped files ride the same pipeline.
const drag = (kind, list) => p.evaluate(({ kind, list }) => {
  const dt = new DataTransfer();
  for (const [name, text] of list) dt.items.add(new File([text], name));
  window.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: dt }));
}, { kind, list });
await drag("dragenter", [["dropped.txt", "hello drop"]]);
check("overlay shows while dragging", await p.evaluate(() => document.querySelector(".dropzone-overlay")?.hidden === false));
await drag("dragleave", [["dropped.txt", "hello drop"]]);
check("overlay hides again", await p.evaluate(() => document.querySelector(".dropzone-overlay")?.hidden === true));
await drag("drop", [["dropped.txt", "hello drop"], ["second.txt", "x"]]);
let droppedDraft = "";
for (let i = 0; i < 300; i++) { droppedDraft = await draft(); if (/second\.txt/.test(droppedDraft) && /dropped\.txt/.test(droppedDraft)) break; await p.waitForTimeout(200); }
check("dropped files land in the draft", droppedDraft.includes("Uploaded file: " + up + "/dropped.txt") && droppedDraft.includes("Uploaded file: " + up + "/second.txt"), JSON.stringify(droppedDraft.slice(-200)));
check("  contents identical", fs.readFileSync(up + "/dropped.txt", "utf8") === "hello drop" && fs.readFileSync(up + "/second.txt", "utf8") === "x");
await p.evaluate(() => { const dt = new DataTransfer(); dt.items.add(new File([new ArrayBuffer(260 * 1048576)], "huge.bin")); window.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt })); });
let toastText = "";
for (let i = 0; i < 150; i++) { toastText = await p.evaluate(() => document.querySelector(".dropzone-toast")?.hidden === false ? document.querySelector(".dropzone-toast").innerText : ""); if (toastText) break; await p.waitForTimeout(200); }
check("over-cap drop rejected by name", /huge\.bin/.test(toastText) && /250 MB limit/.test(toastText), JSON.stringify(toastText.slice(0, 160)));
await p.locator(".dropzone-toast").getByRole("button", { name: "Dismiss" }).click(); await p.waitForTimeout(300);
check("rejection toast dismissible", (await p.evaluate(() => document.querySelector(".dropzone-toast")?.hidden)) === true);
// A walk error (reader rejects mid-walk) must surface as a toast, not vanish silently.
// Patch the DataTransferItem prototype so the error entry wins whichever
// accessor the walk uses, and however the event's transfer wraps the items.
await p.evaluate(() => {
  const dt = new DataTransfer();
  dt.items.add(new File(["x"], "broken.txt"));
  const bad = { isDirectory: true, isFile: false, name: "broken", createReader: () => ({ readEntries: (_ok, err) => err(new Error("reader died")) }) };
  const proto = DataTransferItem.prototype;
  window.__dzSaved = { entry: proto.webkitGetAsEntry, fsEntry: proto.getAsFileSystemEntry, file: proto.getAsFile };
  proto.webkitGetAsEntry = () => bad;
  proto.getAsFileSystemEntry = () => bad;
  proto.getAsFile = () => null;
  window.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
});
let walkToast = "";
for (let i = 0; i < 150; i++) { walkToast = await p.evaluate(() => document.querySelector(".dropzone-toast")?.hidden === false ? document.querySelector(".dropzone-toast").innerText : ""); if (walkToast) break; await p.waitForTimeout(200); }
check("walk-error drop surfaces a toast", /broken/.test(walkToast) && /reader died/.test(walkToast), JSON.stringify(walkToast.slice(0, 160)));
await p.evaluate(() => {
  const s = window.__dzSaved;
  DataTransferItem.prototype.webkitGetAsEntry = s.entry;
  DataTransferItem.prototype.getAsFileSystemEntry = s.fsEntry;
  DataTransferItem.prototype.getAsFile = s.file;
  delete window.__dzSaved;
});
await dismiss();
check("nothing left over", !ls().some((n) => n.startsWith(".")), JSON.stringify(ls()));
await ctx.close();
// Hostile requests, straight at the plugin's handlers.
fs.mkdirSync(W + "/unit/node_modules", { recursive: true }); fs.symlinkSync(OC, W + "/unit/node_modules/openclaw"); fs.copyFileSync(path.join(import.meta.dirname, "../dist/index.js"), W + "/unit/i.mjs"); fs.mkdirSync(W + "/uws");
const plugin = (await import(W + "/unit/i.mjs")).default; const m = {}; plugin.register({ pluginConfig: { maxMb: 1 }, registerGatewayMethod: (n, h) => (m[n.split(".")[1]] = (params) => h({ params })), runtime: { config: { current: () => ({}) }, agent: { resolveAgentWorkspaceDir: () => W + "/uws" } } });
const begin = (files, name = "x") => m.begin({ name, files, agentId: "main" });
for (const bad of ["../evil", "a/../../evil", "/etc/x", "a//b", ".", "..", "", "a/", null, 5, "x".repeat(256)]) { const r = await begin([{ path: bad, size: 1 }]); check("rejects path " + JSON.stringify(bad)?.slice(0, 24), r.ok === false, r.error?.slice(0, 70)); }
for (const size of [-1, 1.5, NaN, "9", undefined, 2 ** 60]) check("rejects size " + size, (await begin([{ path: "a", size }])).ok === false);
check("sizes cannot cancel out", (await begin([{ path: "a", size: 5e6 }, { path: "b", size: -5e6 }])).ok === false); check("rejects duplicates", (await begin([{ path: "a", size: 1 }, { path: "a", size: 1 }])).ok === false); check("rejects empty list", (await begin([])).ok === false); check("rejects null entry", (await begin([null])).ok === false);
const zero = await m.begin({ name: "zero-byte", size: 0, agentId: "main" });
const zeroDone = zero.ok ? await m.finish({ id: zero.id }) : zero;
check("zero-byte single file accepted and saved empty", zero.ok && zeroDone.ok && zeroDone.path === W + "/uws/uploads/zero-byte" && fs.statSync(zeroDone.path).size === 0, zero.error ?? zeroDone.error ?? zeroDone.path);
let r = await begin([{ path: "..\\..\\w.txt", size: 2 }, { path: "Icon\r", size: 0 }], "../../up"); const id = r.id; await m.chunk({ id, offset: 0, data: Buffer.from("ab").toString("base64") }); const again = await m.chunk({ id, offset: 0, data: Buffer.from("ab").toString("base64") }); check("repeated chunk is harmless", again.ok && again.received === 2); r = await m.finish({ id }); check("backslash and control names stay inside", r.path === W + "/uws/uploads/up" && fs.readdirSync(r.path).sort().join() === ".._.._w.txt,Icon_", JSON.stringify(fs.readdirSync(r.path))); check("finish can be repeated", (await m.finish({ id })).path === r.path);
r = await begin([{ path: "a/b[c]:d.txt", size: 1 }, { path: "e.txt", size: 1 }], "scrub"); await m.chunk({ id: r.id, offset: 0, data: Buffer.from("ae").toString("base64") }); const scrubbed = await m.finish({ id: r.id }); check("folder members get the same segment scrub as top-level names", scrubbed.ok === true && fs.readdirSync(path.join(scrubbed.path, "a")).join() === "b_c__d.txt" && fs.statSync(path.join(scrubbed.path, "e.txt")).size === 1, scrubbed.error ?? "");
r = await m.begin({ name: ".env", size: 3, agentId: "main" }); await m.chunk({ id: r.id, offset: 0, data: Buffer.from("A=1").toString("base64") }); const dot = await m.finish({ id: r.id }); check("top-level dotfiles keep their dot", dot.ok === true && path.basename(dot.path) === ".env" && fs.readFileSync(dot.path).toString() === "A=1", dot.error ?? dot.path);
r = await begin([{ path: "a", size: 1 }, { path: "a/b", size: 1 }], "clash"); const c = await m.chunk({ id: r.id, offset: 0, data: Buffer.from("ab").toString("base64") }); check("failed write cleans up", c.ok === false && !fs.readdirSync(W + "/uws/uploads").some((n) => /^\.[0-9a-f-]{36}\.part$/u.test(n)), c.error?.slice(0, 80));
plugin.register({ pluginConfig: { maxFiles: 2 }, registerGatewayMethod: (n, h) => (m[n.split(".")[1]] = (params) => h({ params })), runtime: { config: { current: () => ({}) }, agent: { resolveAgentWorkspaceDir: () => W + "/uws" } } });
check("rejects over maxFiles", (await begin([{ path: "a", size: 1 }, { path: "b", size: 1 }, { path: "c", size: 1 }])).ok === false); check("accepts at maxFiles", (await begin([{ path: "a", size: 1 }, { path: "b", size: 1 }])).ok === true);
console.log(failed ? `${failed} FAILED` : "ALL PASSED"); process.exit(failed ? 1 : 0);
