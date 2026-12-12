import type { ControlUiHost } from "openclaw/plugin-sdk/control-ui";
import { collectDropped, pathLine, rejectionText, withPath, type Dropped } from "./pure.js";
import { begin, call, messageOf, send, summary, type Job } from "./upload.js";

/*
 * The drag-anywhere overlay drop-zone (ADR 0003): files and folders dropped
 * anywhere over the chat walk recursively, unfiltered, and feed the same
 * chunked-upload pipeline as the buttons. The path lands in the draft; the drop
 * never sends by itself. Cap overflow becomes a dismissible Rejection toast
 * naming the rejected items — nothing is truncated silently.
 */

type Band = { root: HTMLElement; title: HTMLElement; detail: HTMLElement; cancel: HTMLElement; dismiss: HTMLElement };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

function band(className: string): Band {
  // The host's standard composer-status component, the same one the standard
  // upload status uses; only the floating placement class is ours.
  const root = element("div", `agent-chat__composer-status dropzone-band ${className}`);
  const inner = element("div", "agent-chat__composer-status-band");
  const title = element("strong", "dropzone-band__title");
  const detail = element("span", "dropzone-band__detail agent-chat__composer-status-text");
  const cancel = element("button", "btn btn--sm dropzone-band__cancel");
  cancel.type = "button";
  cancel.textContent = "Cancel";
  const dismiss = element("button", "btn btn--sm dropzone-band__dismiss");
  dismiss.type = "button";
  dismiss.textContent = "Dismiss";
  inner.append(title, detail, cancel, dismiss);
  root.append(inner);
  return { root, title, detail, cancel, dismiss };
}

/**
 * The chat editor of either page. Only the textarea is supported today; the
 * untested contenteditable branch was deleted together with its off-by-one
 * trailing-newline math (audit finding 7) — re-add it with a test when the
 * host swaps editors.
 */
export function findEditor(): HTMLTextAreaElement | null {
  const roots = [
    document.querySelector(".agent-chat__composer-footer"),
    document.querySelector(".new-session-page__composer"),
    document.body,
  ];
  for (const root of roots) {
    if (!root) continue;
    const area = root instanceof HTMLTextAreaElement ? root : root.querySelector("textarea");
    if (area instanceof HTMLTextAreaElement && !area.disabled && !area.readOnly) return area;
  }
  return null;
}

/**
 * Append `line` to the draft the way a paste would, so the host records it and
 * undo can take it back. Returns false when the editor cannot take text yet.
 */
export function insertIntoDraft(editor: HTMLTextAreaElement, line: string): boolean {
  const kept = editor.value.trimEnd().length;
  const added = withPath(editor.value, line).slice(kept);
  if (!added) return false;
  editor.setSelectionRange(kept, editor.value.length);
  editor.setRangeText(added, kept, editor.value.length, "end");
  editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: added }));
  return true;
}

export function installDropZone(host: ControlUiHost): () => void {
  const retired = new AbortController();
  const signal = retired.signal;

  const overlay = element("div", "dropzone-overlay");
  overlay.textContent = "Drop files or folders to upload";
  overlay.hidden = true;
  document.body.append(overlay);

  const progress = band("dropzone-band");
  progress.root.hidden = true;
  document.body.append(progress.root);

  const toast = band("dropzone-band dropzone-toast");
  toast.root.hidden = true;
  document.body.append(toast.root);

  const queue: Dropped[] = [];
  const rejected: { name: string; reason: string }[] = [];
  let current: { job: Job; abort: AbortController } | undefined;
  let running = false;
  let dragDepth = 0;

  const agentId = () => host.agents.selectedId ?? host.agents.defaultId ?? "main";

  const renderProgress = () => {
    const busy = current !== undefined || queue.length > 0;
    progress.root.hidden = !busy;
    if (!busy) return;
    const job = current?.job;
    progress.title.textContent = job ? `Uploading ${job.name}` : "Starting…";
    progress.detail.textContent = job ? summary(job) : `${queue.length} in the queue`;
    progress.cancel.hidden = false;
    progress.dismiss.hidden = true;
  };

  const renderToast = () => {
    toast.root.hidden = rejected.length === 0;
    if (rejected.length === 0) return;
    toast.title.textContent = "Some drops were rejected";
    toast.detail.textContent = rejectionText(rejected);
    toast.cancel.hidden = true;
    toast.dismiss.hidden = false;
  };

  const insert = (job: Job, editor: HTMLTextAreaElement | null, saved: string) =>
    editor !== null && insertIntoDraft(editor, pathLine(job.kind, saved, job.ends.length, job.data.size));

  const process = async () => {
    if (running) return;
    running = true;
    while (queue.length > 0 && !signal.aborted) {
      const dropped = queue.shift()!;
      const abort = new AbortController();
      const combined = AbortSignal.any([abort.signal, signal]);
      let job: Job | undefined;
      try {
        job = await begin(host, { kind: dropped.kind, name: dropped.name, items: dropped.files }, agentId());
        current = { job, abort };
        renderProgress();
        const saved = await send(host, job, combined, renderProgress);
        current = undefined;
        renderProgress(); // The band must not linger on "Uploading … 100%" during the wait.
        // Pin the editor now: a navigation during the wait must not deliver
        // the path line to another page's composer.
        const editor = findEditor();
        // The page may be busy; deliver the path once the editor can take text.
        while (!insert(job, editor, saved)) {
          await new Promise((done) => setTimeout(done, 400));
          combined.throwIfAborted();
        }
      } catch (error) {
        current = undefined;
        // A cancel is not a rejection; a real error names the item in the toast.
        if (!abort.signal.aborted && !signal.aborted) {
          rejected.push({ name: dropped.name, reason: messageOf(error) });
          if (job) await call(host, "cancel", { id: job.id }).catch(() => undefined);
        }
      }
      renderProgress();
      renderToast();
    }
    running = false;
    renderProgress();
    renderToast();
  };

  /** Cancel the running upload and whatever is queued behind it. */
  const cancelAll = () => {
    queue.length = 0;
    current?.abort.abort();
    current = undefined;
    renderProgress();
  };

  progress.cancel.addEventListener("click", cancelAll, { signal });
  toast.dismiss.addEventListener("click", () => {
    rejected.length = 0;
    renderToast();
  }, { signal });

  const hasFiles = (event: DragEvent) => event.dataTransfer !== null && [...event.dataTransfer.types].includes("Files");

  window.addEventListener("dragenter", (event) => {
    if (!(event instanceof DragEvent) || !hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    overlay.hidden = false;
  }, { capture: true, signal });

  window.addEventListener("dragover", (event) => {
    if (!(event instanceof DragEvent) || !hasFiles(event)) return;
    event.preventDefault();
  }, { capture: true, signal });

  window.addEventListener("dragleave", (event) => {
    if (!(event instanceof DragEvent) || !hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) overlay.hidden = true;
  }, { capture: true, signal });

  window.addEventListener("drop", (event) => {
    if (!(event instanceof DragEvent) || !hasFiles(event)) return;
    const transfer = event.dataTransfer;
    if (!transfer) return;
    event.preventDefault();
    dragDepth = 0;
    overlay.hidden = true;
    // The walk can reject mid-way (a reader error); name the dropped items so
    // the rejection toast has something to point at.
    const names: string[] = [];
    for (let i = 0; i < transfer.items.length; i += 1) {
      const item = transfer.items[i];
      const name = item?.webkitGetAsEntry()?.name ?? item?.getAsFile()?.name;
      if (name) names.push(name);
    }
    const label = names.join(", ") || "dropped items";
    void collectDropped(transfer)
      .then((dropped) => {
        if (signal.aborted || dropped.length === 0) return;
        queue.push(...dropped);
        renderProgress();
        void process();
      })
      .catch((error) => {
        if (signal.aborted) return;
        rejected.push({ name: label, reason: messageOf(error) });
        renderToast();
      });
  }, { capture: true, signal });

  const retire = () => {
    retired.abort();
    overlay.remove();
    progress.root.remove();
    toast.root.remove();
  };
  host.signal.addEventListener("abort", retire, { once: true });
  return retire;
}
