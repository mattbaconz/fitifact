// Holds what a page is about to upload until the panel has looked at it: a video over a supported
// site's cap, and photos on any page where the person switched Fitifact on from the toolbar. The page
// then gets what the panel returns: a validated fit, or the original.
import { formatsFor, offerEveryPhoto, tokensOf } from "../../../packages/fitifact/src/accept";
import { complaintsIn, fileInputs, nameOf, outside, takesPhotos, wordsNear } from "./nearby";
import type { PhotoHold } from "./photos";
import type { contentSites } from "./sites";

declare const __FITIFACT_SITES__: ReturnType<typeof contentSites>;

/** An upload box as the popup lists it. */
export interface Box {
  name: string;
  accept: string;
  lines: string[];
  /** The rule the person typed for it. */
  typed?: string;
  /** The photo it holds now. */
  photo?: string;
}

/** What the popup can do on the page. It calls these through chrome.scripting. */
export interface PageControls {
  /** Looks at photos from now on, and lists the page's boxes. */
  on(): Box[];
  off(): void;
  /** Opens the card for a listed box: to fit the photo it holds, or to type what it takes. */
  open(index: number, asked: "fit" | "rule"): void;
}

declare global {
  var fitifact: PageControls | undefined;
}

const site = __FITIFACT_SITES__[location.hostname];
const panelUrl = chrome.runtime.getURL("panel.html");
let plan = "free";
/** Photos are left alone until the person switches Fitifact on for this page. */
let on = false;

const VIDEO_NAME = /\.(mp4|m4v|mov|mkv|webm)$/i;

/** Which files look like video over the cap. A hint, not a verdict: the panel reads the bytes. */
function overCap(files: readonly File[]): number[] {
  if (!site) return [];
  const cap = site.caps[plan] ?? site.caps.free;
  return files.flatMap((file, index) =>
    (file.type.startsWith("video/") || (!file.type && VIDEO_NAME.test(file.name))) && file.size > cap ? [index] : [],
  );
}

/** Files on their way to the page. */
interface Upload {
  files: File[];
  /** Which of them are videos over this site's cap. */
  over: number[];
  /** Which are photos, and what the page says about the box. Null where photos are left alone. */
  photos: PhotoHold | null;
  /** The file input they were chosen in, or what they were dropped on. */
  box: Node;
  input: HTMLInputElement | null;
  /** Hands files to the page. False when the page may have nothing left that takes them. */
  give: (files: File[]) => boolean;
  /** Leaves the page without files. */
  abandon: () => void;
}

/** What people typed about a box, for as long as the page stays open. */
const typed = new WeakMap<Node, string>();
/** What the person last clicked. A page can keep its file input far away from its button. */
let clicked: Node | null = null;
let clickedAt = -Infinity;
/** What the page has in each box. A choice that gets cancelled leaves that in place. */
const had = new WeakMap<HTMLInputElement, File[]>();
const keep = (input: HTMLInputElement) => had.set(input, [...(input.files ?? [])]);

function photosIn(files: readonly File[], input: HTMLInputElement | null, box: Node, from: Node | null): PhotoHold | null {
  if (!on || (input && !takesPhotos(input))) return null;
  const which = files.flatMap(({ name, type }, index) => {
    const tokens = [type.toLowerCase(), /\.[^.]*$/.exec(name.toLowerCase())?.[0] ?? ""];
    return formatsFor(tokens).length ? [index] : [];
  });
  return { which, accept: input?.accept ?? "", lines: wordsNear(input, from), typed: typed.get(input ?? box) };
}

/** Whether the page has to wait. It doesn't when nothing says what the box takes. */
function isHeld({ over, photos }: Upload): boolean {
  if (!chrome.runtime?.id) return false; // Fitifact was updated or removed while this page was open.
  if (over.length) return true;
  if (!photos?.which.length) return false;
  return Boolean(photos.typed || photos.lines.length || formatsFor(tokensOf(photos.accept)).length < formatsFor([]).length);
}

function chosenIn(input: HTMLInputElement, from: Node | null): Upload {
  const files = [...(input.files ?? [])];
  const others = new Set(fileInputs(document));
  return {
    files,
    over: site?.videoInputsOnly && !/video/i.test(input.accept) ? [] : overCap(files),
    photos: photosIn(files, input, input, from),
    box: input,
    input,
    give: (fitted) => put(fitted, input, others),
    abandon: () => {
      // The same as closing the browser's own picker: the box keeps what it had.
      input.files = transfer(had.get(input) ?? []).files;
      input.dispatchEvent(new Event("cancel", { bubbles: true }));
    },
  };
}

function droppedOn(target: Node, event: DragEvent): Upload {
  const files = [...(event.dataTransfer?.files ?? [])];
  const input = inputFor(target);
  const others = new Set(fileInputs(document));
  const path = event.composedPath().filter((node): node is Node => node instanceof Node);
  const { clientX, clientY, screenX, screenY } = event;
  // An overlay that was only there for the drop may be gone by now. What stood around it hears the rest.
  const send = (type: string, dataTransfer: DataTransfer) =>
    (path.find((node) => node.isConnected) ?? target).dispatchEvent(
      new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX, clientY, screenX, screenY, dataTransfer }),
    );
  return {
    files,
    over: overCap(files),
    photos: photosIn(files, input, target, target),
    box: target,
    input,
    give: (fitted) => {
      const left = replay(() => send("drop", transfer(fitted)));
      // A bare file input takes a drop by itself, but not one made by a script.
      if (left && target instanceof HTMLInputElement && target.type === "file") return put(fitted, target, others);
      // A page that takes a drop cancels it, or the browser would open the file.
      return !left;
    },
    // Until it hears otherwise, the page may show that it waits for a drop.
    abandon: () => void send("dragleave", new DataTransfer()),
  };
}

/** The file input that a drop belongs to: the closest one, unless several are as close. */
function inputFor(target: Node): HTMLInputElement | null {
  for (let node: Node | null = target; node; node = outside(node)) {
    const inputs = fileInputs(node);
    if (inputs.length) return inputs.length === 1 ? inputs[0] : null;
  }
  return null;
}

/**
 * Puts files in an input and tells the page, the way a browser does after a choice. `others` are the
 * inputs that were there when the choice was made.
 */
function put(files: File[], input: HTMLInputElement, others: ReadonlySet<HTMLInputElement>): boolean {
  // Some pages swap their input for a new one after every choice. A box that was there before, or one
  // of fewer than before, is for something else.
  const like = (other: HTMLInputElement) => (["id", "name", "className", "accept"] as const).every((key) => other[key] === input[key]);
  const now = input.isConnected ? [] : fileInputs(document).filter(like);
  const fresh = now.filter((other) => !others.has(other));
  const box = fresh.length === 1 && now.length >= [...others].filter(like).length ? fresh[0] : input;
  if (files.length !== box.files?.length || files.some((file, index) => file !== box.files![index])) {
    box.files = transfer(box.multiple ? files : files.slice(0, 1)).files;
  }
  keep(box);
  // The page may take the box away once it has the files, so this has to be asked first.
  const there = box.isConnected;
  replay(() => {
    box.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    return box.dispatchEvent(new Event("change", { bubbles: true }));
  });
  return there;
}

function transfer(files: readonly File[]): DataTransfer {
  const data = new DataTransfer();
  for (const file of files) data.items.add(file);
  return data;
}

let replaying = false;

function replay(dispatch: () => boolean): boolean {
  replaying = true;
  try {
    return dispatch();
  } finally {
    replaying = false;
  }
}

function watch() {
  const chosen = (event: Event): Upload | null => {
    const input = event.composedPath()[0];
    if (replaying || !(input instanceof HTMLInputElement) || input.type !== "file" || !input.files?.length) return null;
    return chosenIn(input, clicked);
  };

  const onChange = (event: Event) => {
    const upload = chosen(event);
    if (!upload) return;
    if (!isHeld(upload)) {
      // It takes the place of a choice that still waits for its answer.
      supersede(upload.box);
      keep(upload.input!);
      return follow(upload, upload.files);
    }
    event.stopImmediatePropagation();
    hold(upload);
  };

  // `input` fires just before `change`; the page reads neither until the panel answers.
  window.addEventListener("input", (event) => {
    const upload = chosen(event);
    if (!upload) return;
    if (isHeld(upload)) event.stopImmediatePropagation();
    // `change` stays inside a shadow root, so there it has to be met on its way in.
    const root = upload.input!.getRootNode();
    if (root instanceof ShadowRoot) root.addEventListener("change", onChange, { capture: true, once: true });
  }, true);

  window.addEventListener("change", onChange, true);

  window.addEventListener("drop", (event) => {
    const target = event.composedPath()[0];
    if (replaying || !(target instanceof Node) || !event.dataTransfer?.files.length) return;
    // What the person clicked before that has nothing to do with it.
    clicked = target;
    // No script can hand on a folder, so a drop with one in it goes straight to the page.
    if ([...event.dataTransfer.items].some((item) => item.webkitGetAsEntry()?.isDirectory)) return;
    const upload = droppedOn(target, event);
    if (!isHeld(upload)) return follow(upload, upload.files);
    event.preventDefault();
    event.stopImmediatePropagation();
    hold(upload);
  }, true);

  window.addEventListener("click", (event) => {
    const target = event.composedPath()[0];
    // A click on a label reaches the label's input as well, right away. The label is what was clicked.
    const passedOn = target instanceof HTMLInputElement && target.type === "file" && event.timeStamp - clickedAt < 50;
    if (event.isTrusted && target instanceof Node && !passedOn) {
      clicked = target;
      clickedAt = event.timeStamp;
    }
    if (!(target instanceof HTMLInputElement) || target.type !== "file") return;
    if (!asks(target)) keep(target);
    // Once Fitifact was updated or removed, nobody would look at what a wider picker lets through.
    if (on && chrome.runtime?.id && takesPhotos(target)) offerEveryPhoto(target);
  }, true);
}

interface Card {
  upload: Upload;
  frame: HTMLIFrameElement;
  /** The page has had these files before, so without the card nothing is lost. */
  again: boolean;
  /** The page has its files. What the card still shows is only good to know. */
  done: boolean;
  end: (replaced?: boolean) => void;
}

/** The card that asks something now. The others wait for it. */
let open: Card | null = null;
let waiting: Array<[upload: Upload, more?: Partial<PhotoHold>]> = [];

/** Whether a choice in this box still waits for its answer. The page knows nothing of it yet. */
function asks(box: Node): boolean {
  return Boolean(open && !open.done && !open.again && open.upload.box === box) || waiting.some(([other, more]) => other.box === box && !more);
}

/** A new choice in a box takes the place of the one before it. */
function supersede(box: Node) {
  waiting = waiting.filter(([other]) => other.box !== box);
  if (open && !open.done && open.upload.box === box) open.end(true);
}

/** Shows files to the panel. The page gets what it returns, once. */
function hold(upload: Upload, more?: Partial<PhotoHold>) {
  // A page can take the card away or hide it, along with the dialog it stands in.
  if (open && !open.frame.checkVisibility()) open.end();
  // A new drop adds to the one before it.
  if (upload.box === upload.input) supersede(upload.box);
  else if (open?.again && !open.done && open.upload.box === upload.box) open.end(true);
  if (open && !open.done) waiting.push([upload, more]);
  else openCard(upload, more);
}

const HIDDEN = { visibility: "hidden", "pointer-events": "none", opacity: "0", translate: "0 -10px" };
const SHOWN = { visibility: "visible", "pointer-events": "auto", opacity: "1", translate: "0 0" };
/** The page can read what is set on the frame, so only Fitifact's own color may stand here, never the photo's. */
const SHADOW = "0 24px 60px rgb(0 0 0 / 0.3)";
const GLOW = `0 0 0 1px rgb(110 200 152 / 0.45), 0 0 90px -12px rgb(110 200 152 / 0.6), ${SHADOW}`;
const LOOK = {
  all: "initial",
  position: "fixed",
  inset: "16px 16px auto auto",
  "z-index": "2147483647",
  width: "min(400px, calc(100vw - 32px))",
  height: "220px",
  "max-height": "calc(100vh - 32px)",
  "border-radius": "20px",
  "box-shadow": SHADOW,
  "color-scheme": "normal",
};

function style(frame: HTMLIFrameElement, look: Record<string, string>) {
  // The page's own rules for frames must not reach the card.
  for (const [name, value] of Object.entries(look)) frame.style.setProperty(name, value, "important");
}

/** The card takes no click right after it comes up, since that one was meant for the page. */
function moving(more: string[] = []) {
  const moves = ["opacity 140ms ease", "translate 280ms cubic-bezier(0.2, 0.7, 0.2, 1)", "box-shadow 600ms ease", ...more];
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  return { transition: [...(still ? [] : moves), "pointer-events 0s 200ms allow-discrete"].join(", ") };
}

const DIALOG = "dialog:modal,[role=dialog],[role=alertdialog],[aria-modal=true]";

/** How long the panel may take to say that it is there. A page must never wait for one that isn't. */
const LONGEST_SILENCE = 10_000;

function openCard(upload: Upload, more?: Partial<PhotoHold>) {
  const frame = document.createElement("iframe");
  const { port1: port, port2 } = new MessageChannel();
  const last = open;
  const focused = document.activeElement;
  let ended = false;
  let gave = false;
  // Someone who types by the time it shows keeps the keyboard, or their next space would press a button.
  let types = false;
  addEventListener("keydown", () => { types = true; }, { capture: true, once: true });

  const card: Card = {
    upload,
    frame,
    // On a second look, and when the popup asks.
    again: Boolean(more),
    done: false,
    end(replaced = false) {
      if (ended) return;
      ended = true;
      clearTimeout(silence);
      port.close();
      if (document.activeElement === frame && focused instanceof HTMLElement) focused.focus({ preventScroll: true });
      // Fade out, then remove, so the click that closed the card finishes inside it first.
      style(frame, { opacity: "0", "pointer-events": "none", "transition-delay": "0s" });
      setTimeout(() => frame.remove(), 160);
      if (!gave && !more && !replaced) upload.abandon();
      if (open !== card) return;
      open = null;
      const next = waiting.shift();
      if (next) openCard(...next);
    },
  };
  open = card;

  const deliver = (files: File[]) => {
    gave = true;
    card.done = true;
    return upload.give(files);
  };
  const silence = setTimeout(() => {
    if (!more) deliver(upload.files);
    card.end();
  }, LONGEST_SILENCE);

  port.onmessage = ({ data }) => {
    if (data?.type === "ready") clearTimeout(silence);
    else if (data?.type === "size") style(frame, { height: `${Math.ceil(Number(data.height))}px` });
    else if (data?.type === "show") {
      const left = document.activeElement !== focused;
      last?.end();
      // It comes up at its full height, and only grows or shrinks after that. The frame can grow before
      // the card in it is drawn, and the page must not show through until then.
      style(frame, { height: `${Math.ceil(Number(data.height))}px`, background: String(data.ground) });
      frame.getBoundingClientRect();
      style(frame, { ...SHOWN, ...moving(["height 280ms cubic-bezier(0.2, 0.7, 0.2, 1)"]) });
      if (data.focus && !left && !types) frame.focus();
    } else if (data?.type === "glow") style(frame, { "box-shadow": data.on ? GLOW : SHADOW });
    else if (data?.type === "rule") typed.set(upload.input ?? upload.box, String(data.words));
    else if (data?.type === "deliver" && !gave) {
      // On a second look, a photo that stays as it is may have been fitted on the first.
      const files = (more?.given ?? upload.files).map((file, index) => (data.files as Array<File | null>)[index] ?? file);
      // On a second look the page may have the others. A box that still holds them needs them all again.
      const { box, input } = upload;
      const news = files.filter((_, index) => data.files[index]);
      const rest = !more?.given || news.length === files.length ? undefined : box === input && input?.isConnected && input.files?.length ? "again" : "left";
      // The page may answer while it takes them, so this listens first.
      if (data.follow) follow(upload, files);
      port.postMessage({ type: "delivered", ok: deliver(rest === "left" ? news : files), rest });
    } else if (data?.type === "close") card.end();
  };

  frame.addEventListener("load", () => {
    const { files, over, photos } = upload;
    frame.contentWindow?.postMessage(
      { type: "fitifact.hold", files, over: more ? [] : over, photos: photos && { ...photos, ...more }, short: innerHeight < 700 },
      // The address in `src` is a passing one, which Chrome swaps for the extension's own.
      `chrome-extension://${chrome.runtime.id}`,
      [port2],
    );
  }, { once: true });
  frame.src = panelUrl;
  frame.title = "Fitifact";
  // Without this, a page that asks for cross-origin isolation can't show the card.
  Object.assign(frame, { credentialless: true });
  style(frame, { ...LOOK, ...HIDDEN, ...moving() });

  // A modal dialog makes what stands outside it inert, or takes the keyboard back from it.
  let around: Node | null = upload.box;
  while (around && !(around instanceof Element && around.matches(DIALOG))) around = outside(around);
  around?.addEventListener("close", () => card.end(), { once: true });
  ((around as Element | null) ?? document.documentElement).append(frame);
  frame.popover = "manual";
  frame.showPopover();
}

/** How long a page may take to turn a photo down, and how often it is worth looking into. */
const LONGEST_ANSWER = 60_000;
const MOST_LOOKS = 3;
let unfollow = () => {};

/** Reads what the page changes after it got photos, in case it turns them down. */
function follow(upload: Upload, files: File[]) {
  unfollow();
  if (!on || !upload.photos?.which.length) return;
  const known = new Set(upload.photos.lines);
  const changed = new Set<Element>();
  let looks = MOST_LOOKS;

  // Not every page changes something first, so the first look comes on its own.
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => read(), 700);
  const read = () => {
    timer = undefined;
    if (open && !open.done) {
      timer = setTimeout(read, 700);
      return;
    }
    const said = complaintsIn(changed, upload.input).filter((line) => !known.has(line));
    changed.clear();
    if (!said.length || !chrome.runtime?.id) return;
    for (const line of said) known.add(line);
    if (--looks === 0) unfollow();
    hold(upload, { said, given: files });
  };
  const observer = new MutationObserver((records) => {
    for (const { type, target, addedNodes } of records) {
      for (const node of type === "childList" ? addedNodes : [target]) {
        const element = node instanceof Element ? node : node.parentElement;
        if (element && !(element instanceof HTMLIFrameElement)) changed.add(element);
      }
    }
    if (changed.size) timer ??= setTimeout(read, 700);
  });
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class", "style", "hidden", "open", "aria-invalid"],
  });
  const over = setTimeout(() => unfollow(), LONGEST_ANSWER);
  unfollow = () => {
    observer.disconnect();
    clearTimeout(over);
    clearTimeout(timer);
    unfollow = () => {};
  };
}

// Chrome runs this file again each time the popup opens. The first one goes on.
if (!globalThis.fitifact) {
  let listed: HTMLInputElement[] = [];
  globalThis.fitifact = {
    on() {
      on = true;
      listed = fileInputs(document).filter(takesPhotos);
      return listed.map((input) => {
        const { files, photos } = chosenIn(input, null);
        const { which, accept, lines, typed } = photos!;
        return { name: nameOf(input), accept, lines, typed, photo: files[which[0]]?.name };
      });
    },
    off() {
      on = false;
      unfollow();
    },
    open(index, asked) {
      const input = listed[index];
      if (!input) return;
      // A photo that still waits for its answer has that card. Another one would lose the photo.
      if (asks(input)) open?.frame.focus();
      else hold(chosenIn(input, null), { asked, name: nameOf(input) });
    },
  };
  if (site) {
    void chrome.storage.local.get("discordPlan").then(({ discordPlan }) => {
      if (typeof discordPlan === "string") plan = discordPlan;
    });
    chrome.storage.onChanged.addListener((changes) => {
      if (changes.discordPlan) plan = String(changes.discordPlan.newValue ?? "free");
    });
  }
  watch();
}
