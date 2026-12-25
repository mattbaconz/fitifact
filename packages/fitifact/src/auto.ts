/**
 * Makes marked upload boxes fit photos by themselves:
 *
 *   <input type="file" accept="image/jpeg,image/png" data-fitifact data-max-bytes="2000000">
 *
 * The page's own code sees one choice of files, as if the visitor had picked photos that fit. What
 * changed is written under the box, with a button that brings the original back.
 */
import { offerEveryPhoto } from "./accept";
import { fitOrKeep, type FittedFile } from "./fitted.js";

export type { FittedFile };

/** Sent before a photo is changed. `preventDefault()` keeps the original. */
export type PlanEvent = CustomEvent<{ file: File; changes: string[] }>;
/** Sent once the box has its files. `preventDefault()` hides the message, for a page with its own. */
export type ResultEvent = CustomEvent<{ files: FittedFile[] }>;

declare global {
  interface HTMLElementEventMap {
    "fitifact-plan": PlanEvent;
    "fitifact-result": ResultEvent;
  }
}

/** Boxes whose photos are still being changed, marked `aria-busy`. Choosing again stops the work. */
const running = new Map<HTMLInputElement, AbortController>();
/** Forms that were sent in the meantime, with the button that sent them. */
const waiting = new Map<HTMLFormElement, HTMLElement | null>();
const messages = new WeakMap<HTMLInputElement, { box: HTMLElement; content: Node[] }>();
/** Set while the page hears about files that are already dealt with. */
let telling = false;

// Two copies of this file on one page would answer each other's events forever.
const LOADED = Symbol.for("fitifact/auto");
if (typeof window !== "undefined" && !(LOADED in window)) {
  Object.assign(window, { [LOADED]: true });
  // While capturing on the window, so this comes before the page's own code.
  addEventListener("click", (event) => marked(event) && offerEveryPhoto(marked(event)!), true);
  addEventListener("input", hold, true);
  addEventListener("change", hold, true);
  addEventListener("submit", holdForm, true);
  // This one comes after the page's own code, which can call a reset off.
  addEventListener("reset", forget);
}

function marked({ target }: Event): HTMLInputElement | null {
  return target instanceof HTMLInputElement && target.matches("[type=file][data-fitifact]") ? target : null;
}

function hold(event: Event) {
  const input = marked(event);
  if (!input || telling) return;
  event.stopImmediatePropagation();
  if (event.type === "change") void fitInto(input, [...(input.files ?? [])]);
}

async function fitInto(input: HTMLInputElement, chosen: File[]) {
  running.get(input)?.abort();
  const work = new AbortController();
  running.set(input, work);
  input.setAttribute("aria-busy", "true");
  const many = chosen.length > 1;
  say(input, []);
  const slow = setTimeout(() => say(input, [many ? "Making the photos fit…" : "Making the photo fit…"]), 200);
  const files: FittedFile[] = [];
  try {
    // One at a time. A phone has no memory for several large photos at once.
    for (const original of chosen) files.push(await fitted(input, original, work.signal));
    work.signal.throwIfAborted();
  } catch {
    return; // Only a newer choice or a reset ends up here, and that has been dealt with.
  } finally {
    clearTimeout(slow);
  }
  finish(input);

  deliver(input, files.map(({ file }) => file));
  const detail = { files };
  const show = input.dispatchEvent(
    new CustomEvent("fitifact-result", { bubbles: true, cancelable: true, detail }),
  );
  if (show) say(input, ...messageFor(input, files));
  else say(input, []);
  release();
}

function finish(input: HTMLInputElement) {
  running.delete(input);
  input.removeAttribute("aria-busy");
}

function fitted(input: HTMLInputElement, original: File, signal: AbortSignal): Promise<FittedFile> {
  const { maxBytes, maxWidth, maxHeight } = input.dataset;
  const limit = (text: string | undefined) => (text ? Number(text) : undefined);
  return fitOrKeep(original, {
    accept: input.accept,
    maxBytes: limit(maxBytes),
    maxWidth: limit(maxWidth),
    maxHeight: limit(maxHeight),
    signal,
    onPlan: (changes) =>
      input.dispatchEvent(
        new CustomEvent("fitifact-plan", { bubbles: true, cancelable: true, detail: { file: original, changes } }),
      ),
  });
}

/** Puts the files in the box and tells the page, the way a browser does after a choice. */
function deliver(input: HTMLInputElement, files: File[]) {
  const choice = new DataTransfer();
  for (const file of files) choice.items.add(file);
  input.files = choice.files;
  telling = true;
  try {
    input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  } finally {
    telling = false;
  }
}

const busy = (form: HTMLFormElement) => [...running.keys()].some((input) => input.form === form);

function holdForm(event: SubmitEvent) {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || !busy(form)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  waiting.set(form, event.submitter);
}

/**
 * Sends the forms that were waiting for their photos. The page's own checks run as they always do.
 * It looks at every form, because a page may take the box out of its form in the meantime.
 */
function release() {
  for (const [form, button] of waiting) {
    if (busy(form)) continue;
    waiting.delete(form);
    form.requestSubmit((button as HTMLButtonElement | null)?.form === form ? button : null);
  }
}

function forget({ target, defaultPrevented }: Event) {
  if (defaultPrevented || !(target instanceof HTMLFormElement)) return;
  waiting.delete(target);
  for (const input of target.elements) {
    if (!(input instanceof HTMLInputElement) || !(running.has(input) || messages.has(input))) continue;
    running.get(input)?.abort();
    finish(input);
    say(input, []);
  }
}

function messageFor(input: HTMLInputElement, files: FittedFile[]): [lines: string[], button?: HTMLElement] {
  const many = files.length > 1;
  const lines = files
    .filter(({ changes, problem }) => changes.length || problem)
    .map(({ original, changes, problem }) =>
      [...(many ? [`${original.name}:`] : []), ...(problem ? [problem.message] : changes)].join(" "),
    );
  if (files.every(({ file, original }) => file === original)) return [lines];

  const button = document.createElement("button");
  button.type = "button";
  button.className = "fitifact-undo";
  let using: "file" | "original" = "original";
  const flip = () => {
    using = using === "file" ? "original" : "file";
    const other = using === "file" ? "original" : "photo that fits";
    button.textContent = `Use the ${many ? other.replace(/^(original|photo)/, "$1s").replace("fits", "fit") : other}`;
  };
  flip();
  const back = many ? "These are the originals, just as you chose them." : "This is the original, just as you chose it.";
  button.addEventListener("click", () => {
    flip();
    deliver(input, files.map((file) => file[using]));
    say(input, using === "file" ? lines : [back], button);
  });
  return [lines, button];
}

/** Plain text after the box. How it looks is up to the page: `.fitifact-status`, `.fitifact-undo`. */
function say(input: HTMLInputElement, lines: string[], button?: HTMLElement) {
  const words = lines.map((line) => {
    const paragraph = document.createElement("p");
    paragraph.textContent = line;
    return paragraph;
  });
  const content = button ? [...words, button] : words;

  const message = messages.get(input);
  if (message?.box.isConnected) {
    message.content = content;
    if (button && button.parentNode === message.box) {
      // The button stays in place, because taking it out would take the keyboard's focus away.
      for (const paragraph of message.box.querySelectorAll("p")) paragraph.remove();
      button.before(...words);
    } else {
      message.box.replaceChildren(...content);
    }
  } else if (content.length) {
    const box = document.createElement("div");
    box.className = "fitifact-status";
    box.setAttribute("role", "status");
    // Not inside a label, where a click on the text would open the picker again.
    (input.closest("label") ?? input).after(box);
    const added = { box, content };
    messages.set(input, added);
    // Screen readers announce what is added to a status line, not one that arrives with its text.
    setTimeout(() => box.replaceChildren(...added.content), 50);
  }
}
