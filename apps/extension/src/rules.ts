// Turns what a page says about its upload box into one rule. The engine reads the words; this file
// says them in the way the engine knows, leaves out what is advice or about something else, and puts
// the answers together. What a page doesn't say stays open: no rule is ever made up.
import { formatsFor, tokensOf, type Format } from "../../../packages/fitifact/src/accept";
import { listOf } from "../../../packages/fitifact/src/words";
import type { Constraint, RequirementParse } from "../../../web/src/types";
import { sentencesOf } from "./nearby";

export interface Range {
  min?: number;
  max?: number;
}

/** What an upload takes. An empty list or range means nothing says. */
export interface Rule {
  formats: Format[];
  bytes: Range;
  width: Range;
  height: Range;
}

/** The engine's own reader. It answers null to a text it refuses, such as limits that contradict. */
export type Compile = (text: string) => Promise<RequirementParse | null>;

const ALL = formatsFor([]);
const SIDES = ["bytes", "width", "height"] as const;
const FIELD = { bytes: "file.bytes", width: "image.width", height: "image.height" } as const;

const nothing = (): Rule => ({ formats: [], bytes: {}, width: {}, height: {} });

export function isOpen(rule: Rule): boolean {
  return !rule.formats.length && SIDES.every((side) => rule[side].min === undefined && rule[side].max === undefined);
}

/** Both rules at once. Where they contradict, the first one is the closer one and stays. */
export function meet(first: Rule, second: Rule): Rule {
  const both = first.formats.filter((format) => second.formats.includes(format));
  const formats = !first.formats.length ? second.formats : both.length ? both : first.formats;
  const range = (side: (typeof SIDES)[number]): Range => {
    const [a, b] = [first[side], second[side]];
    const min = Math.max(a.min ?? 0, b.min ?? 0) || undefined;
    const max = Math.min(a.max ?? Infinity, b.max ?? Infinity);
    if (min !== undefined && min > max) return a;
    return { ...(min !== undefined && { min }), ...(max !== Infinity && { max }) };
  };
  return { formats, bytes: range("bytes"), width: range("width"), height: range("height") };
}

export function sameRule(a: Rule, b: Rule): boolean {
  return (
    [...a.formats].sort().join() === [...b.formats].sort().join() &&
    SIDES.every((side) => a[side].min === b[side].min && a[side].max === b[side].max)
  );
}

/** The rule as the constraints that both plan the change and judge the result. */
export function constraintsOf(rule: Rule): string {
  const hard: Constraint[] = [];
  if (rule.formats.length) hard.push({ id: "image-format", field: "image.format", op: "in", value: rule.formats });
  for (const side of SIDES) {
    const { min, max } = rule[side];
    const field = FIELD[side];
    if (side !== "bytes" && min !== undefined && min === max) {
      hard.push({ id: side, field, op: "eq", value: min });
      continue;
    }
    if (min !== undefined) hard.push({ id: `min-${side}`, field, op: "gte", value: min });
    if (max !== undefined) hard.push({ id: `max-${side}`, field, op: "lte", value: max });
  }
  return JSON.stringify({
    schema: "fitifact.constraints/v1",
    hard,
    preferences: { preserve_audio: true, preserve_resolution: true },
  });
}

/** The rule in words that read back as exactly the same rule. */
export function wordsOf({ formats, bytes, width, height }: Rule): string {
  const limits = ({ min, max }: Range, say: (value: number) => string) => [
    ...(min !== undefined && max !== undefined ? [`between ${say(min)} and ${say(max)}`] : []),
    ...(min !== undefined && max === undefined ? [`at least ${say(min)}`] : []),
    ...(min === undefined && max !== undefined ? [`at most ${say(max)}`] : []),
  ];
  const exact = ({ min, max }: Range) => min !== undefined && min === max;
  const alike =
    exact(width) === exact(height) &&
    (width.min === undefined) === (height.min === undefined) &&
    (width.max === undefined) === (height.max === undefined);
  const side = (name: string, range: Range) =>
    exact(range) ? [`${name} ${range.min} pixels`] : limits(range, String).map((words) => `${name} ${words} pixels`);
  const pixels = !alike
    ? [...side("width", width), ...side("height", height)]
    : exact(width)
      ? [`${width.min}×${height.min} pixels`]
      : [
          ...(width.min !== undefined ? [`at least ${width.min}×${height.min} pixels`] : []),
          ...(width.max !== undefined ? [`at most ${width.max}×${height.max} pixels`] : []),
        ];
  return [...(formats.length ? [listOf(formats)] : []), ...limits(bytes, sizeWords), ...pixels].join(", ");
}

/** The same words for people. A page that counts in 1024s calls its unit MB too. */
export function plainWords(rule: Rule): string {
  return wordsOf(rule).replace(/([KM])iB/g, "$1B").replace(/(\d)×(\d)/g, "$1 × $2");
}

function sizeWords(bytes: number): string {
  for (const [unit, name, step] of [
    [1_000_000, "MB", 0.5],
    [1_048_576, "MiB", 0.5],
    [1000, "KB", 1],
    [1024, "KiB", 1],
  ] as const) {
    if (bytes >= unit && (bytes / unit) % step === 0) return `${bytes / unit} ${name}`;
  }
  return `${bytes} bytes`;
}

/**
 * One rule from a box's `accept` list and the words around it, closest first, with the words that
 * set it.
 */
export async function readRule(
  accept: string,
  lines: readonly string[],
  compile: Compile,
): Promise<{ rule: Rule; quotes: string[] }> {
  const listed = formatsFor(tokensOf(accept));
  let rule: Rule = { ...nothing(), formats: listed.length === ALL.length ? [] : listed };
  const quotes: string[] = [];
  for (const line of lines) {
    const next = meet(rule, await readLine(line, compile));
    if (sameRule(next, rule)) continue;
    rule = next;
    quotes.push(line);
  }
  return { rule, quotes };
}

/** A box's whole rule. What the person typed wins over the words of the page. */
export async function ruleFor(
  box: { accept: string; lines: readonly string[]; typed?: string },
  compile: Compile,
): Promise<{ rule: Rule; quotes: string[] }> {
  if (box.typed === undefined) return readRule(box.accept, box.lines, compile);
  const own = await readRule("", [box.typed], compile);
  const listed = await readRule(box.accept, [], compile);
  return { rule: meet(own.rule, listed.rule), quotes: [] };
}

const PHOTO = "(?:jpe?g|jpe|png|webp|gif|hei[cf]|tiff?|bmp)";
const FORMAT = new RegExp(`(?<![\\p{L}\\p{N}])${PHOTO}s?(?!\\p{L})`, "iu");
const FORMATS = new RegExp(FORMAT.source, "giu");
/** What stands between two formats of one list, in the languages upload forms come in. */
const BETWEEN = "(?:[\\s,;·•|/&+.*\"'`()\\[\\]]|image/|\\s(?:and|or|und|oder|et|ou|y|o|e|of|en|och|eller|i|lub|и|или|ve|veya)\\s)+";
const LIST = new RegExp(`(${FORMAT.source})${BETWEEN}(?=${PHOTO}s?(?!\\p{L}))`, "giu");
const FILE_NAME =
  /[^\s"'“”«»‹›()[\]<>:|/\\]*[\p{L}\p{N}_)-]\.(?:jpe?g|png|webp|gif|hei[cf]|tiff?|bmp|pdf|mp4|mov|svg|docx?)(?![\p{L}\p{N}])/giu;
/** "JPG · 2.4 MB" on a chosen file's own row. */
const FILE_FACTS = new RegExp(`^[^\\p{L}\\p{N}]*(?:image/)?${PHOTO}[^\\p{L}\\p{N}]*\\d[\\d.,]*\\s*[kmg]i?b[^\\p{L}\\p{N}]*$`, "iu");
const PIXELS = /\d\s*(?:px|pixels?)|\d\s*[x×*]\s*\d/i;
const SIZE = /(\d+(?:\.\d+)?)\s*(?:[km]i?b|bytes?)(?![\p{L}])/giu;
/** What the page does itself: "will be resized to 400 x 400", "Convert PNG to JPG". */
const ASIDE =
  /\b(?:download|export|convert)|\b(?:we|we'll|will|automatically|gets?|is|are)\b.{0,40}\b(?:transform|resiz|cropp?|scal|compress|sav)(?:e|ed|es|ing)?\b/i;
const DEMAND = /\b(?:must|should|please|sure|ensure|needs?|required?|before)\b/i;
const ADVICE =
  /\b(?:recommend\w*|ideal\w*|prefer\w*|suggest\w*|optimal\w*|(?:works?|looks?|are|is|for)\s+(?:the\s+)?best|best\s+(?:results?|quality|size|format))\b/i;
const ADVICE_NOTE = /([^,;()]*)\(\s*(?:\w+\s+)?(?:recommended|preferred|optional|ideal|best)\s*\)/gi;
const HARD_AGAIN =
  /^[\s,;|•()–—-]*(?:(?:and|but)\s+)?(?:max|up to|limit|must|under\b|at most|less than|(?:file\s+)?size|no(?:t)? (?:larger|bigger|more|exceed)|should not|cannot|can't)/i;
const OTHER_MEDIA = /(?<!\p{L})(?:videos?|movies?|audio|music|mp4|mov|webm|mp3|wav|pdfs?|r[ée]sum[ée]s?|cv|docx?|xlsx?|csv|zip)(?!\p{L})/iu;
const PHOTO_WORD = new RegExp(`(?<!\\p{L})(?:photos?|photographs?|pictures?|images?|files?|selfie|avatar|logo|scan|${PHOTO}s?)(?!\\p{L})`, "iu");

/** "Photos and GIFs" takes every photo. "GIF image" and "Photos: GIF only" don't. */
const EVERY_PHOTO = /(?<!(?:gif|webp)s?\s+)(?<!\p{L})(?:photos?|photographs?|pictures?|images?|videos?)(?!\p{L})/iu;
const SETS_FORMAT = /(?<!\p{L})(?:only|must|as|formats?|types?|extensions?|accept\p{L}*|allow\p{L}*)(?!\p{L})|:/iu;

/** Limits and units as other languages write them, in the engine's words. */
const TRANSLATED: Array<[RegExp, string]> = [
  [/(\d),(?=\d{1,2}\s*[kmкм]i?[bobб]?(?!\p{L}))/giu, "$1."],
  [/(\d)\s*[kк](?:o|б)(?!\p{L})/giu, "$1 KB"],
  [/(\d)\s*[mм](?:o|б)(?!\p{L})/giu, "$1 MB"],
  [/(\d)\s*(?:octets?|байт\p{L}*)(?!\p{L})/giu, "$1 bytes"],
  [/(?<!\p{L})(?:m[aá]xim(?!um(?!\p{L})|i[sz])\p{L}*|m[aá]x[i]?(?!\p{L})\.?|massim\p{L}*|maks(?!\p{L})\.?|maks[iy]m\p{L}*|höchstens|не более|максим\p{L}*|en fazla|tối đa|(?:الحد )?الأقصى|अधिकतम)/giu, " maximum "],
  [/(?<!\p{L})(?:m[ií]nim(?!um(?!\p{L})|i[sz])\p{L}*|m[ií]n(?!\p{L})\.?|mind(?:estens|\.)|au moins|al menos|pelo menos|almeno|не менее|миним\p{L}*|co najmniej|en az|tối thiểu|(?:الحد )?الأدنى|न्यूनतम)/giu, " minimum "],
  [/(?<!\p{L})(?:bis zu|jusqu.à|hasta|até|fino a|do|до)(?=\s*\d)/giu, "up to"],
  [/最大|最多|上限|不超过|不超過|최대|สูงสุด|ไม่เกิน/gu, " maximum "],
  [/最小|最低|至少|최소/gu, " minimum "],
  [/(\d\s*\p{Script=Latin}+)\s*(?:以下|以内|以內|이하|まで)/gu, "$1 or less"],
  [/(\d\s*\p{Script=Latin}+)\s*(?:以上|이상)/gu, "$1 or more"],
];

async function readLine(line: string, compile: Compile): Promise<Rule> {
  const whole = line
    .normalize("NFKC")
    .replace(/、/g, ", ")
    .replace(/(?<=\p{Lo})(?=[\p{Script=Latin}\d])|(?<=[\p{Script=Latin}\d])(?=\p{Lo})/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
  const text = whole.replace(FILE_NAME, " ");
  if (FILE_FACTS.test(text)) return nothing();
  const named = text !== whole;
  let rule = nothing();
  for (const sentence of sentencesOf(text)) {
    const next = await readSentence(sentence, compile);
    // "photo.jpg (4032 × 3024)" is what a file has, not what the box asks for.
    if (named) for (const side of ["width", "height"] as const) if (next[side].min === next[side].max) next[side] = {};
    rule = meet(rule, next);
  }
  return rule;
}

async function readSentence(sentence: string, compile: Compile): Promise<Rule> {
  // "Convert HEIC to JPG first" takes the JPG.
  let text = aboutPhotos(onlyDemands(sentence)).replace(/\bconvert\b.*?\bto\b/i, "");
  for (const [theirs, ours] of TRANSLATED) text = text.replace(theirs, ours);
  // phpBB: "Maximum dimensions; width: 90 pixels, height: 90 pixels, file size: 6.00 KiB."
  const [heading, word] = /^\s*(max\p{L}*|min\p{L}*) dimensions;/iu.exec(text) ?? [];
  if (heading) text = text.slice(heading.length).replace(/\b(?=(?:width|height|file size):)/gi, `${word} `);
  text = text
    .replace(/\banimated\s+(?=gif)/giu, "")
    // "min 10KB max 100KB"
    .replace(/(\d\s*(?:[km]i?b|bytes?|px|pixels?))\s+(?=(?:max|min)(?:imum)?[\s:.]*\d)/giu, "$1, ")
    // "must not exceed 2MB and 1024x1024 pixels"
    .replace(/((?:exceed|max(?:imum)?|up to|at most)\s+\d[\d.]*\s*[km]i?b\s+and\s+)(?=\d+\s*[x×])/giu, "$1maximum ")
    .replace(LIST, "$1 or ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return nothing();
  let rule = await engine(text, compile);
  const sized = () => SIDES.some((side) => rule[side].min !== undefined || rule[side].max !== undefined);
  if (!sized()) rule = meet(rule, await engine(asRule(text), compile));
  if (rule.bytes.min === undefined && rule.bytes.max === undefined) {
    // "JPG, PNG (2 MB)": one round size next to what is accepted is the limit. "2.4 MB" is a file's.
    const sizes = [...text.matchAll(SIZE)];
    if (sizes.length === 1 && Number(sizes[0][1]) % 0.5 === 0 && rule.formats.length && !/\bminimum\b|\bat least\b/i.test(text)) {
      rule = meet(rule, await engine(`at most ${sizes[0][0]}`, compile));
    }
  }
  if (/^(?:gif|heif|webp)$/.test(rule.formats.join()) && EVERY_PHOTO.test(text) && !SETS_FORMAT.test(text)) rule.formats = [];
  return rule;
}

/**
 * Leaves out what the page only recommends, or does itself: "Recommended size 1200 x 630 px, max
 * 2 MB", "Photos must be under 5 MB and will be resized to 400 x 400".
 */
function onlyDemands(sentence: string): string {
  const text = sentence.replace(ADVICE_NOTE, (_, before: string) => (PIXELS.test(before) ? "" : before));
  const clauses = text.split(/(?<=[,;|•()–—]|\s-(?=\s))|(?=\s(?:and|but)\s)/);
  const at = clauses.findIndex((clause) => ADVICE.test(clause) || (ASIDE.test(clause) && !DEMAND.test(clause)));
  if (at < 0) return text;
  const hard = clauses.findIndex((clause, index) => index > at && HARD_AGAIN.test(clause));
  const before = clauses.slice(0, at).join("");
  // "JPG, PNG recommended" is one list, so none of it is a rule.
  return (FORMAT.test(clauses[at]) ? before.replace(FORMATS, "") : before) + (hard < 0 ? "" : clauses.slice(hard).join(""));
}

/** Leaves out what is said about videos and documents: "Photos up to 5 MB, videos up to 100 MB". */
function aboutPhotos(sentence: string): string {
  let photo = false;
  let other = false;
  return sentence
    .split(/(?<=[,;|•]|\s-(?=\s))/)
    .filter((piece) => {
      if (PHOTO_WORD.test(piece)) {
        photo = true;
        other = false;
      } else if (OTHER_MEDIA.test(piece)) {
        // The PDF in "JPG, PDF, max 5 MB" is part of the list. The limit after it still counts.
        other = !photo || !/^\P{L}*(?:(?:or|and)\s+)?\p{L}+\P{L}*$/u.test(piece);
        return false;
      }
      return !other;
    })
    .join("");
}

/**
 * "File is larger than 2 MB" may ask or complain, so the engine leaves it open. Next to an upload box
 * it complains, unless it says "a photo that is larger than". No box asks for at least a megabyte.
 */
function asRule(text: string): string {
  return text.replace(
    /(\b(?:that|which)\s+)?\b(?:is|are|was|were)\s+(?:(larger|bigger|greater|more|heavier|wider|taller|higher|over|above)|smaller|less|fewer|under|below|lower|narrower|shorter)(?:\s+than)?\s+(?=(\d[\d.,]*)\s*(\p{L}*))/giu,
    (_, that: string | undefined, big: string | undefined, amount: string, unit: string) => {
      const value = Number(amount.replace(/,/g, "")) * ({ b: 1, k: 1000, m: 1_000_000 }[unit.toLowerCase()[0]] ?? 0);
      const floor = value < 1_000_000 && Boolean(that) === Boolean(big);
      return floor ? "at least " : "at most ";
    },
  );
}

/** The formats a text names, plural or not. */
function formatsIn(text: string): Format[] {
  return (text.match(FORMATS) ?? []).flatMap((name) => formatsFor([`.${name.toLowerCase().replace(/s$/, "")}`]));
}

/** What the engine reads in one text, as a rule. */
async function engine(text: string, compile: Compile): Promise<Rule> {
  const rule = nothing();
  // The engine reads no HEIC in written rules, so another format the text doesn't name stands in.
  const heic = /(?<![\p{L}\p{N}])hei[cf]s?(?!\p{L})/giu;
  const taken = formatsIn(text);
  const standIn = (["bmp", "tiff", "gif", "webp", "png", "jpeg"] as const).find((name) => !taken.includes(name));
  const said = standIn ? text.replace(heic, standIn) : text;
  const formats = (names: string[]) => {
    const found = names.map((name) => (said !== text && name === standIn ? "heif" : name));
    return ALL.filter((format) => found.includes(format));
  };
  const parsed = await compile(said);
  if (!parsed) return rule;
  for (const { field, op, value } of parsed.constraints?.hard ?? []) {
    if (field === "image.format") rule.formats = formats([value].flat().map(String));
    for (const side of SIDES) {
      // The 2 x 5 of "max 2 x 5 files" is no picture's size.
      if (field !== FIELD[side] || (side !== "bytes" && Number(value) < 16)) continue;
      if (op !== "lte") rule[side].min = Math.max(rule[side].min ?? 0, Number(value));
      if (op !== "gte") rule[side].max = Math.min(rule[side].max ?? Infinity, Number(value));
    }
  }
  // Two boxes in one line: "Photo (20 KB - 50 KB) and Signature (10 KB - 20 KB)".
  if (rule.bytes.min !== undefined && rule.bytes.min === rule.bytes.max) rule.bytes = {};
  // Inches or centimetres: "Size: 16x24".
  if (!/px|pixel/i.test(text) && (rule.width.max ?? 100) < 100 && (rule.height.max ?? 100) < 100 && rule.width.max !== rule.height.max) {
    rule.width = {};
    rule.height = {};
  }
  if (rule.formats.length) return rule;
  const named = (message: string) => {
    const texts = parsed.ambiguities.filter((ambiguity) => ambiguity.message.includes(message)).map(({ text }) => text);
    return formats(formatsIn(texts.join(" ")));
  };
  // "PNG up to 2 MB, JPG up to 5 MB" takes both. "GIF is not supported" leaves every other one open.
  const refused = named("isn't accepted");
  rule.formats = refused.length ? ALL.filter((format) => !refused.includes(format)) : named("either format is accepted");
  return rule;
}
