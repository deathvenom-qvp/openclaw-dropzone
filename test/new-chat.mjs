// The New Chat page, where the plugin adds its own buttons.
import { createRequire } from "node:module"; import fs from "node:fs"; import net from "node:net"; import path from "node:path";
const [, , W, WS, OC] = process.argv; const { chromium } = createRequire(OC + "/package.json")("playwright-core");
let failed = 0; const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(ok ? "PASS" : "FAIL", "new chat:", name, extra); };
const up = path.join(WS, "uploads"); const ls = () => (fs.existsSync(up) ? fs.readdirSync(up).sort() : []);
const count = (root) => fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;
const socks = new Set(); const proxy = net.createServer((c) => { const u = net.connect(18998, "127.0.0.1"); socks.add(c); c.pipe(u); u.pipe(c); const k = () => { c.destroy(); u.destroy(); socks.delete(c); }; c.on("error", k).on("close", k); u.on("error", k).on("close", k); }).listen(18996, "127.0.0.1");
const ctx = await chromium.launchPersistentContext(W + "/brave-new", { executablePath: "/opt/brave.com/brave/brave", headless: true, viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2, colorScheme: "dark" });
const p = ctx.pages()[0]; p.on("pageerror", (e) => console.log("[pageerror]", e.message.slice(0, 200)));
const base = "http://127.0.0.1:18996";
const btn = { file: p.getByRole("button", { name: "Upload large file" }), folder: p.getByRole("button", { name: "Upload folder" }) };
const both = async () => { for (let i = 0; i < 60; i++) { if ((await btn.file.count()) === 1 && (await btn.folder.count()) === 1) return true; await p.waitForTimeout(250); } return false; };
const box = p.locator("textarea.new-session-page__message"); const draft = () => box.inputValue(); const status = p.locator(".big-upload-status");
const wait = async (test, ms = 90000) => { const s = Date.now(); while (Date.now() - s < ms) { if (await test()) return true; await p.waitForTimeout(100); } return false; };
const start = async (kind, name) => { const [fc] = await Promise.all([p.waitForEvent("filechooser"), btn[kind].click()]); await fc.setFiles(path.join(W, "files", name)); };
const moving = () => wait(async () => / MB \((?!0%)\d+%\)/.test(await status.innerText().catch(() => "")), 20000);
const onNew = async () => (await box.count()) === 1;

await p.goto(base + "/chat/main#token=testtoken-local-only"); check("buttons in an existing chat", await both());
await p.goto(base + "/new"); await wait(onNew, 15000); check("buttons on a fresh page load", await both(), p.url());
await p.screenshot({ path: W + "/new-desktop.png" });
await p.goto(base + "/chat/main"); await both(); await p.getByRole("link", { name: /new (session|chat)/i }).or(p.getByRole("button", { name: /new (session|chat)/i })).first().click();
check("buttons after clicking New Chat", (await wait(onNew, 15000)) && (await both()), p.url());

await box.fill("look at this"); await start("file", "single.bin"); await wait(async () => (await draft()).includes("Uploaded file:"));
const want = `look at this\n\nUploaded file: ${up}/single.bin`; check("file path added to the draft", (await draft()) === want, JSON.stringify(await draft()));
check("file identical", fs.readFileSync(W + "/files/single.bin").equals(fs.readFileSync(up + "/single.bin"))); check("status gone", !(await status.isVisible()));
await p.waitForTimeout(1500); await p.reload(); await wait(onNew, 15000); await both(); await p.waitForTimeout(1500); check("draft survives a reload", (await draft()) === want, JSON.stringify(await draft()));

await box.fill("hold"); await start("folder", "medium"); await moving(); await p.screenshot({ path: W + "/new-progress.png" });
check("other button disabled", await btn.file.isDisabled()); await box.press("Enter"); await p.waitForTimeout(300); const held = await status.innerText();
check("Enter does not send early", (await onNew()) && (await draft()) === "hold" && /Still uploading/.test(held), JSON.stringify(held));
await p.locator(".new-session-page__start-submit").click(); await p.waitForTimeout(500); check("Send does not send early", (await onNew()) && (await draft()) === "hold");
await box.press("Shift+Enter"); check("Shift+Enter still types a line", (await draft()) === "hold\n");
await status.getByRole("button", { name: "Cancel" }).click(); await p.waitForTimeout(4000); check("cancel removes the partial folder", !ls().some((n) => n.startsWith(".") || n === "medium") && !(await status.isVisible()), JSON.stringify(ls()));

await box.fill("drop"); await start("folder", "medium"); await moving(); const cut = socks.size; for (const c of socks) c.destroy();
const back = await wait(async () => (await onNew()) && (await draft()).includes("Uploaded folder:")); check("resumes after a dropped connection", back && (await draft()).startsWith("drop\n\n") && count(up + "/medium") === count(W + "/files/medium"), `cut ${cut} ${JSON.stringify(await draft())}`);

await box.fill("away"); await start("folder", "medium"); await moving(); await p.evaluate(() => history.back()); await wait(async () => !(await onNew()), 10000); const left = !(await onNew()); await p.waitForTimeout(1000);
await p.evaluate(() => history.forward()); check("continues after leaving the page", left && (await wait(async () => (await onNew()) && (await draft()).includes("medium (2)"))), `left ${left} ${JSON.stringify(await draft().catch(() => ""))}`);

await start("folder", "toobig"); check("over the limit is refused", await wait(async () => /270 MB, over the 250 MB limit/.test(await status.innerText()), 30000), JSON.stringify(await status.innerText())); await status.getByRole("button", { name: "Dismiss" }).click(); check("dismiss", !(await status.isVisible()));

await p.setViewportSize({ width: 390, height: 780 }); await p.waitForTimeout(800); await p.screenshot({ path: W + "/new-mobile.png" }); const bb = await btn.folder.boundingBox(); const sb = await p.locator(".new-session-page__start-submit").boundingBox(); check("fits on a phone-width page", !!bb && !!sb && bb.x + bb.width <= sb.x && sb.x + sb.width <= 390, JSON.stringify([bb, sb]));
await p.setViewportSize({ width: 1200, height: 800 }); await p.waitForTimeout(500);

await box.fill("please read"); await start("file", "single.bin"); await wait(async () => (await draft()).includes("Uploaded file:")); await box.press("Enter");
check("sends with the path", await wait(async () => !(await onNew()) && (await p.evaluate(() => document.body.innerText)).includes("single (2).bin"), 20000), p.url()); const opened = await wait(() => /\/chat\//.test(p.url()), 30000); await p.waitForTimeout(3000); check("one pair of buttons in the new chat", opened && (await both()) && (await p.locator(".big-upload-new-chat").count()) === 0 && (await p.evaluate(() => document.body.innerText)).includes("single (2).bin"), `${p.url()} ${await btn.file.count()} ${await btn.folder.count()}`); await p.screenshot({ path: W + "/new-sent.png" });
check("nothing left over", !ls().some((n) => n.startsWith(".")), JSON.stringify(ls()));
await ctx.close(); proxy.close(); for (const c of socks) c.destroy(); fs.rmSync(up, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : "ALL PASSED"); process.exit(failed ? 1 : 0);
