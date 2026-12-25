// The words next to an upload box, and what the page says after it got a file. This is all that
// Fitifact reads of a page, and only where the person switched it on. It takes what they can see,
// plus what the box says about itself, and keeps the lines that may hold a rule. rules.ts decides
// what those lines mean.
import { formatsFor, tokensOf } from "../../../packages/fitifact/src/accept";

/** An ancestor with more text than this is the page, not the box. */
const PAGE = 1500;
/** With something found, only a card this small still belongs to the box. */
const CARD = 300;
const MOST_LINES = 12;
const LONGEST_LINE = 300;

const LETTER = "\\p{Script=Latin}\\p{Script=Cyrillic}\\d";
const FORMAT = "(?:jpe?g|jpe|png|webp|gif|hei[cf]|tiff?|bmp)s?";
const AMOUNT = `\\d[\\d.,]*\\s*(?:[kmкм]i?(?:b|o|б|bytes?)?|kilobytes?|megabytes?|bytes?|octets?|байт\\p{L}*|px|pixels?)(?![${LETTER}])`;
const PAIR = "\\d+\\s*(?:px\\s*)?[x×*]\\s*\\d+";
/** A photo format, a size, or a number of pixels. */
const FACT = new RegExp(`${AMOUNT}|${PAIR}|(?<![${LETTER}])${FORMAT}(?![${LETTER}])`, "iu");
/** Nothing but such facts, as in the second column of "Max size | 2 MB". */
const ONLY_FACTS = new RegExp(`^(?:${AMOUNT}|${PAIR}|${FORMAT}|image/|(?<=\\s)(?:and|or|to)(?=\\s)|[^\\p{L}\\d])+$`, "iu");

const FILE_INPUT = "input[type=file]";
const FIELD =
  "input:not([type=hidden],[type=button],[type=submit],[type=reset],[type=image],[type=checkbox],[type=radio]),select,textarea";

/** Splits at the ends of sentences. The full stop of "max. 5 MB" ends none. */
export function sentencesOf(text: string): string[] {
  return text.split(/(?<=[.!?;。])(?<!\b(?:max|min|mind|máx|mín|maks|approx|incl|e\.g|i\.e)\.|\bdimensions;)\s+/i);
}

/** The file inputs in it, also those inside open shadow roots. */
export function fileInputs(within: Node): HTMLInputElement[] {
  const found: HTMLInputElement[] = [];
  const walk = document.createTreeWalker(within, NodeFilter.SHOW_ELEMENT);
  for (let node: Node | null = within; node; node = walk.nextNode()) {
    if (node instanceof HTMLInputElement && node.type === "file") found.push(node);
    else if (node instanceof Element && node.shadowRoot) found.push(...fileInputs(node.shadowRoot));
  }
  return found;
}

export function takesPhotos(input: HTMLInputElement): boolean {
  return input.type === "file" && !input.webkitdirectory && formatsFor(tokensOf(input.accept)).length > 0;
}

/** What to call a box: its label, its own name, or nothing better than "Upload box". */
export function nameOf(input: HTMLInputElement): string {
  const names = [input.labels?.[0]?.innerText, input.ariaLabel, input.title, input.name.replace(/[_-]+/g, " ")];
  const name = names.map((text) => text?.trim().split("\n")[0].trim()).find(Boolean) ?? "Upload box";
  return name.length > 60 ? `${name.slice(0, 59)}…` : name;
}

/**
 * The lines that may set a rule, closest first. `from` is what the person clicked or dropped on.
 * Some pages keep their file input far away from the area they show.
 */
export function wordsNear(input: HTMLInputElement | null, from: Node | null = null): string[] {
  const lines = new Set<string>();
  const add = (text: string, skip = (_line: string) => false) => {
    for (const line of linesOf(text)) if (lines.size < MOST_LINES && !skip(line)) lines.add(line);
  };
  if (input) add(ownWords(input).join("\n"));

  const read = (box: ParentNode & Node, branch: Node): boolean => {
    const others = [...box.querySelectorAll<HTMLInputElement>(FILE_INPUT)].filter((other) => other !== input);
    const shared = others.length > 0 && box !== branch;
    const page = (box.textContent?.length ?? 0) > 20 * PAGE || textOf(box).length > PAGE;
    if (others.length && !shared) return !page;
    const text = shared || page ? besides(box, branch, page) : textOf(box);
    if (lines.size && text.length > CARD) return false;
    add(text, input && shared ? (line) => isAbout(others, input, line) : undefined);
    return !page && !(box instanceof Element && box.matches("dialog,[role=dialog],[aria-modal=true]"));
  };
  for (const start of [from, input]) {
    if (!start || start === document.body || (start === input && lines.size > 0 && from)) continue;
    let branch: Node = start;
    for (let box: Node | null = start; box && box !== document.body && box !== document; box = outside(box)) {
      if (!("querySelectorAll" in box) || !read(box as ParentNode & Node, branch)) break;
      branch = box;
    }
  }
  if (!lines.size) {
    const branch = [...document.body.childNodes].find((child) => holds(child, input) || holds(child, from));
    read(document.body, branch ?? document.body);
  }
  return [...lines];
}

/** What the box says about itself, seen or not: a screen reader reads its description out. */
function ownWords(input: HTMLInputElement): string[] {
  const root = input.getRootNode() as Document | ShadowRoot;
  const described = ["aria-labelledby", "aria-describedby"].flatMap((name) =>
    (input.getAttribute(name) ?? "").split(/\s+/).map((id) => (id ? (root.getElementById(id)?.innerText ?? "") : "")),
  );
  const settings = [...input.attributes].flatMap(({ name, value }) => {
    if (!/^data-.*(?:size|bytes|type|format|ext|accept|mime|(?:min|max).*(?:width|height|dimension))/.test(name)) return [];
    const words = name.slice(5).replace(/([a-z])(size|width|height)/g, "$1 $2").replace(/[-_]+/g, " ");
    return [`${words}: ${asAmount(name, value)}`];
  });
  // PHP's own way to announce the largest upload, in bytes.
  const announced = input.form?.querySelector<HTMLInputElement>("input[type=hidden][name=MAX_FILE_SIZE]")?.value;
  return [
    ...[...(input.labels ?? [])].map(textOf),
    ...described,
    input.ariaLabel ?? "",
    input.title,
    ...settings,
    ...(announced ? [`max file size: ${announced} bytes`] : []),
  ];
}

/** "3M" says its unit. A bare number is bytes when the setting says so, or when nothing else fits. */
function asAmount(name: string, value: string): string {
  if (/^\d+[km]$/i.test(value)) return `${value}B`;
  if (!/^\d+$/.test(value)) return value;
  if (/width|height/.test(name)) return `${value} pixels`;
  if (!/size|bytes/.test(name)) return value;
  return `${value} ${/[km]b/.exec(name)?.[0] ?? (/bytes/.test(name) || Number(value) >= 1_000_000 ? "bytes" : "")}`;
}

function linesOf(text: string): string[] {
  const lines: string[] = [];
  let above = "";
  let list = false;
  for (const raw of text.split(/\n+/)) {
    const line = raw.replace(/\s*\t\s*/g, ": ").replace(/\s+/g, " ").trim();
    if (!line) continue;
    const plain = line.normalize("NFKC");
    const fact = FACT.test(plain);
    const only = fact && ONLY_FACTS.test(plain);
    if (only && list) {
      // "JPG", "PNG" and "WebP" as three little labels are one list.
      lines.push(`${lines.pop()}, ${line}`);
    } else if (only && above && above.length <= 60 && !FACT.test(above.normalize("NFKC"))) {
      lines.push(`${above.replace(/\s*:$/, "")}: ${line}`);
    } else if (fact) {
      lines.push(...sentencesOf(line).filter((part) => FACT.test(part.normalize("NFKC"))));
    }
    list = only;
    above = line;
  }
  return lines.map((line) => line.slice(0, LONGEST_LINE));
}

/** The text a person sees in it. */
function textOf(node: Node): string {
  if (node instanceof Text) return node.data;
  if (node instanceof HTMLElement) return node.checkVisibility() ? node.innerText : "";
  return node instanceof ShadowRoot ? [...node.childNodes].map(textOf).join("\n") : "";
}

export function outside(node: Node): Node | null {
  return node instanceof ShadowRoot ? node.host : node.parentNode;
}

function holds(node: Node, other: Node | null): boolean {
  return other !== null && node.contains(other);
}

/**
 * What a parent with several fields says about one of them: the words after it, or the words before
 * it when that is where this page writes them. What stands above all fields may be about each.
 */
function besides(parent: ParentNode & Node, branch: Node, page: boolean): string {
  const gaps = [""];
  let own = 0;
  for (const child of parent.childNodes) {
    if (child !== branch && !(child instanceof Element && (child.matches(FIELD) || child.querySelector(FIELD)))) {
      gaps[gaps.length - 1] += `\n${textOf(child)}`;
      continue;
    }
    // Fields without a word between them share what follows.
    if (gaps.length === 1 || gaps[gaps.length - 1].trim()) gaps.push("");
    if (child === branch) own = gaps.length - 1;
  }
  if (!own) return "";
  const after = page ? FACT.test(gaps[own].slice(0, 2 * CARD)) : FACT.test(gaps[gaps.length - 1]) || !FACT.test(gaps[0]);
  if (page) return after ? gaps[own].slice(0, 2 * CARD) : gaps[own - 1].slice(-2 * CARD);
  return after ? `${gaps[own]}\n${gaps[0]}` : `${gaps[own - 1]}\n${gaps[0]}`;
}

/** Whether a line names another box of the form and not this one: "Signature: JPG, 10 to 20 KB". */
function isAbout(others: readonly HTMLInputElement[], input: HTMLInputElement, line: string): boolean {
  const wordsIn = (text: string) => text.toLowerCase().match(/\p{L}{4,}/gu) ?? [];
  const wordsFor = (box: HTMLInputElement) => wordsIn(`${nameOf(box)} ${box.name.replace(/[_-]/g, " ")} ${box.id.replace(/[_-]/g, " ")}`);
  const alike = (one: string) => (other: string) => one.startsWith(other) || other.startsWith(one);
  const mine = wordsFor(input);
  const theirs = others.flatMap(wordsFor).filter((word) => !mine.some(alike(word)));
  const said = wordsIn(line);
  return said.some((word) => theirs.some(alike(word))) && !said.some((word) => mine.some(alike(word)));
}

/** "File too large", which leaves open what would be small enough. */
export const TOO_LARGE =
  /too (?:large|big|heavy)|exceed|over the (?:size |maximum |upload )?limit|demasiado (?:grande|pesad)|muy (?:grande|pesad)|trop (?:gros|grand|lourd|volumineux)|zu gro(?:ß|ss)|troppo grande|(?:muito|demasiado) grande|te groot|za duży|слишком большо|过大|太大|大きすぎ|너무 큽/iu;
/** "Unsupported file type", which leaves open what the page would take. */
export const WRONG_TYPE =
  /(?:unsupported|invalid|wrong|incorrect|disallowed)\s+(?:\w+\s+)?(?:type|format|extension|image|file)|(?:type|format|extension)s?\b.{0,30}(?:not|n[’']t)\s+(?:\w+\s+)?(?:support|allow|accept|valid|permit)|(?:formato|tipo).{0,20}no (?:es )?(?:válido|permitido|compatible)|format.{0,20}(?:non|nicht|niet).{0,12}(?:valide|pris|autoris|unterstützt|ondersteund|erlaubt)|不支持.{0,12}(?:格式|类型)|(?:格式|类型).{0,8}(?:不支持|不正确|错误)/iu;
/** What a page writes when it turns a file down, rather than when it shows one. */
const COMPLAINT =
  /\b(?:errors?|invalid|not|only|must|should|please|can[’']?t|cannot|could|(?:is|are|was|were)n[’']t|allowed|accepted|supported|exceeds?|too|than|limit(?:ed)?|max|maximum|min|minimum|at (?:most|least)|up to|under|below|between|reject(?:ed)?|fail(?:ed)?|requires?|required)\b|m[áa]x|m[íi]n|maks|zu gro|trop|troppo|demasiado|muito|te groot|erlaubt|zulässig|autoris|permit|consentit|toegestaan|допуст|слишком|超|不能|不支持|以下|以内|너무|초과/iu;
/** What a page writes when it took the file: "Photo saved, 400 x 400 pixels". */
const TAKEN = /(?<!\bbe\s)\b(?:uploaded|saved|added|updated|attached|resized|cropped|converted|compressed|success\w*|complete)\b/i;
/** What it did to a file that it took: "The image was resized to fit the maximum of 800x800 pixels". */
const CHANGED = /\b(?:was|were|been)\s+(?:\w+ly\s+)?(?:resized|scaled|cropped|compressed|converted|optimi[sz]ed)\b/i;
/** Where pages put their complaints. */
const ALARM = [
  "[role=alert]",
  "[role=alertdialog]",
  "[aria-live=assertive]",
  ...["error", "invalid", "warn", "alert", "danger", "fail", "reject", "toast", "snackbar", "notification"].map((name) => `[class*=${name} i]`),
].join();

/** What the page says against a file in the parts of it that changed after it got one. */
export function complaintsIn(changed: Iterable<Element>, input: HTMLInputElement | null): string[] {
  const lines = new Set<string>();
  const add = (text: string, alarm: boolean) => {
    const facts = linesOf(text).filter((line) => !ONLY_FACTS.test(line.normalize("NFKC")) && (COMPLAINT.test(line) || (alarm && !TAKEN.test(line))));
    const vague = sentencesOf(text.replace(/\s+/g, " ").trim()).filter((line) => line.length <= LONGEST_LINE && (TOO_LARGE.test(line) || WRONG_TYPE.test(line)));
    for (const line of [...facts, ...vague]) if (lines.size < MOST_LINES && !CHANGED.test(line)) lines.add(line);
  };
  // This one shows in a bubble of the browser, not on the page.
  if (input?.validity.customError) add(input.validationMessage, true);
  for (const element of changed) {
    const words = element.textContent ?? "";
    if (!element.isConnected || !(FACT.test(words) || TOO_LARGE.test(words) || WRONG_TYPE.test(words))) continue;
    if (element.closest(ALARM)) {
      if (words.length <= 2 * PAGE) add(textOf(element), true);
      continue;
    }
    // The next step of a form talks about its own box.
    const other = fileInputs(element).some((box) => box !== input);
    if (!other && words.length <= 2 * PAGE) add(textOf(element), false);
    for (const alarm of element.querySelectorAll(ALARM)) if (alarm.textContent!.length <= 2 * PAGE) add(textOf(alarm), true);
  }
  return [...lines];
}
