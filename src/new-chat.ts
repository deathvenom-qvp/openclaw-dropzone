import type { ControlUiHost } from "openclaw/plugin-sdk/control-ui";
import { nameOf, pathLine, withPath, type Kind } from "./pure.js";
import { begin, call, messageOf, pick, pickedFrom, send, summary, type Job } from "./upload.js";

/*
 * OpenClaw shows composer actions only in existing chats. The New Chat page has
 * its own composer with no plugin slot, so this adds the same two buttons to its
 * toolbar. It relies on the page's class names: if those change, the buttons go
 * missing there and nothing else breaks. test/new-chat.mjs is the regression
 * guard for that (ADR 0003 keeps it).
 */
const COMPOSER = ".new-session-page__composer";
const TOOLBAR = ".agent-chat__composer-lead";
const INPUT = "textarea.new-session-page__message";
const SEND = ".new-session-page__start-submit";

const LABELS: Record<Kind, string> = { file: "Upload large file", folder: "Upload folder" };
const KINDS = Object.keys(LABELS) as Kind[];

/** The host's standard icons (lucide paperclip / folder), stroked like the host's. */
const ICONS: Record<Kind, string> = {
  file:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>',
  folder:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
};

/** The page's one upload. It outlives the page, and the activation that started it. */
let current: { job: Job; abort: AbortController; saved?: string } | undefined;
let starting = false;
let notice: { title: string; text: string; failed: boolean } | undefined;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

/** Type into the page's editor the way a user would, so it saves the draft. */
function insert(job: Job, saved: string): boolean {
  const input = document.querySelector<HTMLTextAreaElement>(`${COMPOSER} ${INPUT}`);
  if (!input || input.disabled || input.readOnly) return false;
  const kept = input.value.trimEnd().length;
  const added = withPath(input.value, pathLine(job.kind, saved, job.ends.length, job.data.size)).slice(kept);
  input.setSelectionRange(kept, input.value.length);
  input.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, inputType: "insertFromPaste", data: added }));
  input.setRangeText(added, kept, input.value.length, "end");
  input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: added }));
  return true;
}

export function installNewChat(host: ControlUiHost): () => void {
  const retired = new AbortController();
  const buttons = new Map<Kind, HTMLButtonElement>();
  const group = element("div", "dropzone-new-chat");
  const status = element("div", "agent-chat__composer-status dropzone-status");
  const title = element("strong", "");
  const detail = element("span", "agent-chat__composer-status-text");
  const dismiss = element("button", "btn btn--sm");
  dismiss.type = "button";
  const band = element("div", "agent-chat__composer-status-band");
  band.append(title, detail, dismiss);
  status.append(band);

  const render = () => {
    for (const [kind, button] of buttons) {
      const running = current?.job.kind === kind;
      button.setAttribute("aria-pressed", String(running));
      button.title = running ? "Cancel upload" : LABELS[kind];
      button.disabled = starting || (current !== undefined && !running);
    }
    status.hidden = !current && !notice;
    status.dataset.tone = notice?.failed ? "danger" : "info";
    title.textContent = notice?.title ?? (current ? `Uploading ${current.job.name}` : "");
    detail.textContent = notice?.text ?? (current ? summary(current.job) : "");
    dismiss.textContent = current ? "Cancel" : "Dismiss";
  };

  const follow = async () => {
    const upload = current;
    if (!upload) return;
    const signal = AbortSignal.any([upload.abort.signal, retired.signal]);
    try {
      upload.saved ??= await send(host, upload.job, signal, render);
      // The page may be closed or busy. Deliver the path once it can take text.
      while (!insert(upload.job, upload.saved)) {
        await new Promise((done) => setTimeout(done, 400));
        signal.throwIfAborted();
      }
      current = undefined;
      notice = undefined;
    } catch (error) {
      // The next activation continues this upload.
      if (retired.signal.aborted && !upload.abort.signal.aborted) return;
      current = undefined;
      notice = upload.abort.signal.aborted ? undefined : { title: `Couldn't upload ${upload.job.name}`, text: messageOf(error), failed: true };
      render();
      await call(host, "cancel", { id: upload.job.id }).catch(() => undefined);
    }
    render();
  };

  const click = async (kind: Kind) => {
    if (current) return current.abort.abort();
    const files = await pick(kind);
    if (files.length === 0 || current || starting || retired.signal.aborted) return;
    notice = undefined;
    starting = true;
    render();
    try {
      const job = await begin(host, pickedFrom(kind, files), host.agents.selectedId ?? host.agents.defaultId ?? "main");
      current = { job, abort: new AbortController() };
    } catch (error) {
      notice = { title: `Couldn't upload ${nameOf(kind, files)}`, text: messageOf(error), failed: true };
    } finally {
      starting = false;
    }
    render();
    await follow();
  };

  for (const kind of KINDS) {
    const button = element("button", "agent-chat__input-btn agent-chat__composer-action");
    button.type = "button";
    button.setAttribute("aria-label", LABELS[kind]);
    button.innerHTML = ICONS[kind];
    button.addEventListener("click", () => void click(kind));
    buttons.set(kind, button);
    group.append(button);
  }
  dismiss.addEventListener("click", () => {
    current?.abort.abort();
    notice = undefined;
    render();
  });

  /** Sending now would start the chat without the upload's path, so hold it. */
  const hold = (event: Event) => {
    if (!current || !(event.target instanceof Element) || !event.target.closest(COMPOSER)) return;
    if (event instanceof KeyboardEvent) {
      if (event.key !== "Enter" || event.isComposing || !event.target.matches(INPUT)) return;
      // An open suggestion menu uses Enter to pick an item.
      if (event.target.getAttribute("aria-haspopup") === "listbox") return;
      const enterSends = /(^| )Enter( |$)/u.test(event.target.getAttribute("aria-keyshortcuts") ?? "Enter");
      if (!event.ctrlKey && !event.metaKey && (event.shiftKey || !enterSends)) return;
    } else if (!event.target.closest(SEND)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const held = { title: "Still uploading", text: "Send when it finishes, or cancel it.", failed: false };
    notice = held;
    render();
    setTimeout(() => {
      if (notice === held) notice = undefined;
      render();
    }, 2500);
  };
  window.addEventListener("keydown", hold, { capture: true, signal: retired.signal });
  window.addEventListener("click", hold, { capture: true, signal: retired.signal });

  const place = () => {
    const composer = document.querySelector(COMPOSER);
    const toolbar = composer?.querySelector(TOOLBAR);
    if (!composer || !toolbar) return;
    if (group.parentElement !== toolbar) toolbar.append(group);
    if (status.parentElement !== composer) composer.prepend(status);
  };
  const observer = new MutationObserver(place);
  observer.observe(document.body, { childList: true, subtree: true });
  render();
  place();
  void follow();

  const retire = () => {
    retired.abort();
    observer.disconnect();
    group.remove();
    status.remove();
  };
  host.signal.addEventListener("abort", retire, { once: true });
  return retire;
}
