// Photos on their way into an upload box, on any site. The rule comes from the page's own words or
// from the person. The engine judges, plans, and checks the result. A photo that already fits goes on
// untouched, without a word, and nothing is changed before the person agrees.
import { formatsFor, labelOf, nameAs, takesNameOf, tokensOf, typeOf, type Format } from "../../../packages/fitifact/src/accept";
import { done, planned, REASONS, refusal, sizeIn, sizeRange } from "../../../packages/fitifact/src/words";
import { cropAxis, cropForAspect } from "../../../web/src/lib/crop";
import { errorCopy } from "../../../web/src/lib/error-copy";
import { inspectLine } from "../../../web/src/lib/explain";
import type { AdaptReport, CompatibilityReport, InspectReport, PlanReport, RequirementParse } from "../../../web/src/types";
import { WorkerFailure, type ImageWorkerClient, type ProgressUpdate } from "../../../web/src/worker/client";
import { TOO_LARGE, WRONG_TYPE } from "./nearby";
import type { Choice, Crop, Pair, View } from "./panel";
import { constraintsOf, isOpen, meet, plainWords, readRule, ruleFor, type Compile, type Rule } from "./rules";

/** What the content script knows about the photos that it holds. */
export interface PhotoHold {
  /** Which of the files are photos. */
  which: number[];
  /** The box's own `accept` list. */
  accept: string;
  /** The words of the page that may set a rule, closest first. */
  lines: string[];
  /** The rule that the person typed for this box. It takes the place of the page's words. */
  typed?: string;
  /** What the page said once it had the files, and the files that it had. */
  said?: string[];
  given?: File[];
  /** The popup asks: to fit the photo in the box, or to type what the box takes. */
  asked?: "fit" | "rule";
  name?: string;
}

/** The card that the photos are shown on. */
export interface PhotoPanel {
  client: ImageWorkerClient;
  show(view: View): void;
  /** For news that is only worth showing when it takes a while. */
  showSoon(view: View): void;
  ask(): Promise<Choice>;
  /** What stands in the rule field, and where the crop slider stands. */
  words(): string;
  position(): number;
  /** Keeps the typed rule with its box. */
  remember(words: string): void;
}

export interface Fitted {
  before: File;
  after: File;
  pairs: Pair[];
  /** What the pairs don't say. */
  changes: string[];
}

export interface Outcome {
  /** Every file for the page, each in its place. */
  files: File[];
  fitted: Fitted[];
  /** Whether to hear what the page says next. Not once the person chose their original. */
  follow: boolean;
}

/** One photo, held against the rule. */
interface Look {
  photo: File;
  fits: boolean;
  facts?: string;
  /** What the browser shows of a photo that it can't show itself. */
  preview?: Blob;
  /** The fields that break the rule. */
  fails: string[];
  /** All it needs is another name. */
  renamed?: File;
  plan?: PlanReport;
  /** Why it can't be made to fit. */
  refused?: string;
}

const EXAMPLE = "JPG, max 2 MB, 600 x 600 pixels";
/** What to try when a page says "too large" and no more. */
const STEPS = [10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05].map((megabytes) => megabytes * 1_000_000);

/** The engine's reader of rules. It refuses a text that it can't use, and that is an answer too. */
export function compiler(client: ImageWorkerClient): Compile {
  return async (text) => {
    try {
      return (await client.compile<RequirementParse>(text)).report;
    } catch (caught) {
      if (caught instanceof WorkerFailure && /^(?:INPUT_INVALID|REQUIREMENTS_CONFLICT)$/.test(caught.report.code)) return null;
      throw caught;
    }
  };
}

/** Returns the files for the page, or "cancel" when there is nothing to give it. */
export async function fitPhotos(held: readonly File[], hold: PhotoHold, panel: PhotoPanel): Promise<Outcome | "cancel"> {
  const { client, show, showSoon, ask } = panel;
  const compile = compiler(client);
  const tokens = tokensOf(hold.accept);
  const files = [...held];
  let photos = hold.which.map((index) => files[index]);
  /** The page has its files already. Then the original is no choice, but what happens if nothing does. */
  const settled = Boolean(hold.said || hold.asked);
  const leave = settled ? "Leave it" : undefined;
  /** The photo whose plan the worker holds. It keeps one at a time, so opening another ends this. */
  let loaded: Look | null = null;

  // A second look that finds nothing to ask must not show up at all.
  if (photos.length && !hold.said) {
    const one = photos.length === 1;
    showSoon({ title: one ? "Checking your photo" : "Checking your photos", mood: "checks", photos, name: one ? photos[0].name : undefined });
  }
  let { rule, quotes } = await ruleFor(hold, compile);
  let byHand = hold.typed !== undefined;
  let form: Partial<View> | null = hold.asked === "rule" || (hold.asked && isOpen(rule)) ? {} : null;

  if (hold.said) {
    const given = hold.which.map((index) => hold.given![index]);
    const said = await withoutOwnSize(hold.said, given);
    const now = await readRule("", said, compile);
    if (isOpen(now.rule)) {
      const guess = guessFrom(hold.said, given, rule.formats);
      if (guess === null) return "cancel";
      // It only adds to what is known already, and the field shows all of that.
      const known = guess ? meet((await readRule("", [guess], compile)).rule, rule) : rule;
      form = {
        title: "The page turned this photo down",
        rows: [["The page says", quoted(hold.said)]],
        detail: `It doesn't say what it takes instead. ${guess ? "This is a guess, so change it if you know better." : "Type it here if you know it."}`,
        rule: isOpen(known) ? "" : plainWords(known),
      };
    } else {
      const refused: File[] = [];
      for (const index of hold.which) if (!(await meets(hold.given![index], now.rule))) refused.push(files[index]);
      if (!refused.length) return "cancel";
      photos = refused;
      rule = meet(now.rule, rule);
      quotes = now.quotes.map((line) => hold.said![said.indexOf(line)]);
      byHand = false;
    }
  }

  for (let changed = false; ; ) {
    if (form) {
      const typed = await askForRule(form, changed);
      if (!typed && !changed) return "cancel";
      form = null;
      if (typed) {
        rule = typed;
        quotes = [];
        byHand = true;
      }
    }
    if (!photos.length) {
      show({ title: "Got it", rows: about(), detail: "Fitifact checks the next photo that you pick or drop here.", cancel: "Done" });
      await ask();
      return "cancel";
    }
    if (isOpen(rule)) return { files, fitted: [], follow: true };

    const looks: Look[] = [];
    for (const photo of photos) looks.push(await look(photo));
    const broken = looks.filter(({ fits }) => !fits);
    let answer: Outcome | Choice = { files, fitted: [], follow: true };
    if (broken.length) {
      answer = await offer(broken, looks.length);
    } else if (settled) {
      const one = looks.length === 1;
      show({
        title: one ? "This photo fits" : "These photos fit",
        mood: "fits",
        photos: looks.map(shown),
        name: one ? photos[0].name : undefined,
        facts: one ? looks[0].facts : undefined,
        detail: `Verified: ${one ? "it already matches" : "they already match"} these rules. Nothing was changed.`,
        rows: about(),
        edit: true,
        cancel: "Done",
      });
      answer = await ask();
    }
    if (typeof answer === "object") return answer;
    if (answer !== "edit") return "cancel";
    form = {};
    changed = true;
  }

  /** Asks for the rule in words, until there is one that the engine reads. */
  async function askForRule(view: Partial<View>, back: boolean): Promise<Rule | null> {
    const own = isOpen(rule) ? "" : plainWords(rule);
    let words = view.rule ?? own;
    let warning: string | undefined;
    for (;;) {
      show({
        title: "What does this upload take?",
        photos,
        name: photos.length > 1 ? undefined : (photos[0]?.name ?? hold.name),
        detail: `Write it the way a page would, such as: ${EXAMPLE}.`,
        ...view,
        rule: words,
        warning,
        fit: "Use this rule",
        cancel: back ? "Back" : leave,
        quiet: Boolean(hold.said),
      });
      if ((await ask()) !== "fit") return null;
      words = panel.words().trim();
      if (words && words === own) return rule;
      const typed = await ruleFor({ accept: "", lines: [], typed: words }, compile);
      if (!isOpen(typed.rule)) {
        panel.remember(words);
        return (await ruleFor({ accept: hold.accept, lines: [], typed: words }, compile)).rule;
      }
      warning = `Fitifact couldn't read a rule in that. Write it like: ${EXAMPLE}.`;
    }
  }

  function load(photo: File) {
    loaded = null;
    return client.inspect<InspectReport>(photo);
  }

  async function planFor(one: Look): Promise<PlanReport> {
    const { report } = await client.plan<PlanReport>(constraintsOf(rule));
    loaded = one;
    return report;
  }

  async function meets(photo: File, limits: Rule): Promise<boolean> {
    try {
      await load(photo);
      return (await client.check<CompatibilityReport>(constraintsOf(limits))).report.compatible;
    } catch (caught) {
      if (caught instanceof WorkerFailure && caught.state === "cancelled") throw caught;
      return true; // Nothing can be said about a photo that can't be read.
    }
  }

  /** "Image is too large (1600x1200). Maximum dimensions are 800x800." names the photo's own size, which is no rule. */
  async function withoutOwnSize(lines: string[], given: readonly File[]): Promise<string[]> {
    if (!lines.some((line) => /\d\s*(?:px\s*)?[x×*]\s*\d|\d\s*(?:px|pixels?)\s+wide/i.test(line))) return lines;
    let left = lines;
    for (const photo of given) {
      try {
        const { image } = (await load(photo)).report.artifact;
        if (!image?.width || !image.height) continue;
        const pair = (a: number, b: number) => `${a}\\s*(?:px|pixels?)?(?:\\s*[x×*]\\s*|\\s+wide\\s+(?:and|by)\\s+)${b}`;
        const own = new RegExp(`(?<![\\d.,])(?:${pair(image.width, image.height)}|${pair(image.height, image.width)})(?!\\d)(?:\\s*(?:px|pixels?)(?!\\p{L}))?(?:\\s+(?:high|tall))?`, "giu");
        left = left.map((line) => line.replace(own, " "));
      } catch (caught) {
        if (!(caught instanceof WorkerFailure) || caught.state === "cancelled") throw caught;
      }
    }
    return left;
  }

  async function look(photo: File): Promise<Look> {
    const seen: Look = { photo, fits: true, fails: [] };
    try {
      const { report, preview } = await load(photo);
      const { image, byte_length } = report.artifact;
      seen.facts = inspectLine(image?.format, image?.width, image?.height, byte_length);
      if (preview) seen.preview = new Blob([preview], { type: "image/png" });
      const { checks, compatible } = (await client.check<CompatibilityReport>(constraintsOf(rule))).report;
      if (compatible) {
        const named = takesNameOf(photo, tokens);
        return named ? seen : { ...seen, fits: false, renamed: relabeled(photo, photo, image?.format as Format) };
      }
      seen.fits = false;
      seen.fails = checks.filter(({ result }) => result !== "pass").map(({ field }) => field);
      seen.plan = await planFor(seen);
    } catch (caught) {
      if (!(caught instanceof WorkerFailure) || caught.state === "cancelled") throw caught;
      // Nobody asked about a photo that can't be read, unless its size or type alone breaks the rule.
      const kinds = formatsFor([photo.type.toLowerCase(), /\.[^.]*$/.exec(photo.name.toLowerCase())?.[0] ?? ""]);
      const known = rule.formats.length > 0 && !kinds.some((kind) => rule.formats.includes(kind));
      if (seen.fits && !settled && !known && photo.size <= (rule.bytes.max ?? Infinity)) return seen;
      return { ...seen, fits: false, refused: whyNot(caught) };
    }
    return seen;
  }

  /** Shows what would change, and does it once the person agrees. */
  async function offer(broken: Look[], total: number): Promise<Outcome | Choice> {
    // What can't be fitted, and what would lose a part of itself, gets its own question.
    const alone = ({ plan, refused }: Look) => Boolean(refused || plan?.plan.target.crop.required || plan?.plan.target.first_frame.required);
    const together = broken.filter((one) => !alone(one));
    const cards = [...(together.length ? [together] : []), ...broken.filter(alone).map((one) => [one])];
    // On a second look, leaving one photo as it is doesn't answer for the others.
    const goesOn = (choice: Choice) => choice === "original" || (settled && choice === "cancel");
    const fitted: Fitted[] = [];
    let follow = true;
    for (const [step, group] of cards.entries()) {
      const count = cards.length > 1 ? `${step + 1} of ${cards.length}` : undefined;
      show({ ...(group.length > 1 ? cardForSeveral(group, cards.length > 1 ? group.length : total) : cardForOne(group[0])), count });
      const choice = await ask();
      if (goesOn(choice)) follow = false;
      else if (choice !== "fit") return choice;
      else {
        for (const [index, one] of group.entries()) {
          try {
            fitted.push(await change(one, group.length > 1 ? `Fitting photo ${index + 1} of ${group.length}` : "Fitting this photo"));
          } catch (caught) {
            if (!(caught instanceof WorkerFailure) || caught.state === "cancelled") throw caught;
            show({ ...cardForOne({ ...one, refused: whyNot(caught) }), count });
            const next = await ask();
            if (!goesOn(next)) return next;
            follow = false;
          }
        }
      }
    }
    if (settled && !fitted.length) return "cancel";
    for (const { before, after } of fitted) files[files.indexOf(before)] = after;
    return { files, fitted, follow };
  }

  async function change(one: Look, title: string): Promise<Fitted> {
    const { photo, renamed, plan } = one;
    if (renamed) {
      const changes = [`Renamed. It already was ${labelOf(formatOf(renamed))}.`];
      return { before: photo, after: renamed, pairs: [[photo.name, renamed.name]], changes };
    }
    const { source_width, source_height, target } = plan!.plan;
    const crop = target.crop.required
      ? cropForAspect(source_width, source_height, target.width, target.height, panel.position())
      : null;
    const working: View = { title, mood: "works", photos: [shown(one)], name: photo.name, crop: cropOf(plan!) };
    show({ ...working, progress: 10 });
    if (loaded !== one) {
      // ponytail: each photo of a group is opened twice, because the worker keeps only one.
      await load(photo);
      await planFor(one);
    }
    const { report, output } = await client.adapt<AdaptReport>(constraintsOf(rule), crop, target.first_frame.required, (update) =>
      show({ ...working, detail: stageOf(update), progress: update.percent }),
    );
    // Only a new file that was made from this photo, and that the engine opened again and checked, leaves this card.
    if (report.status !== "adapted" || !report.report.compatible || !output || report.source.byte_length !== photo.size) {
      throw new WorkerFailure("validation_failure", {
        schema: "fitifact.error/v1",
        code: "VALIDATION_FAILED",
        message: "The new photo didn't pass every check, so Fitifact kept nothing.",
      });
    }
    const { image } = report.output_artifact;
    const size = sizeIn(rule.bytes.max);
    return {
      before: photo,
      after: relabeled(output, photo, image?.format as Format),
      pairs: [...pairsOf(plan!, image?.width ?? undefined, image?.height ?? undefined), [size(photo.size), size(output.byteLength)]],
      changes: [
        ...(target.first_frame.required ? ["Kept only the first frame or page."] : []),
        ...(crop ? ["Cut off the shaded edges."] : []),
        // The sizes stand in a pair.
        ...unpaired(done(afterCrop(report), rule.bytes.max)).map((line) => line.replace(/: .+ is now .+\.$/, ".")),
      ],
    };
  }

  function relabeled(content: BlobPart, photo: File, format: Format): File {
    return new File([content], nameAs(format, photo.name, tokens), { type: typeOf(format), lastModified: photo.lastModified });
  }

  /** The rule, and who set it. */
  function about(): Pair[] {
    const source: Pair = quotes.length
      ? ["The page says", quoted(quotes)]
      : ["Set by", byHand ? "you" : "the list of file types in this upload box"];
    return [["It takes", plainWords(rule)], source];
  }

  function cardForOne(one: Look): View {
    const { photo, facts, fails, renamed, plan, refused } = one;
    const { crop, first_frame } = plan?.plan.target ?? {};
    const card: View = {
      title: "Can't fit this photo",
      photos: [shown(one)],
      name: photo.name,
      rows: about(),
      original: !settled,
      edit: true,
      cancel: leave,
      quiet: Boolean(hold.said),
    };
    if (hold.said) card.title = "The page turned this photo down";
    if (refused) return { ...card, mood: "stuck", facts, detail: refused };
    // The engine never makes a file larger, so one with the wrong size was over the limit.
    if (!hold.said) card.title = fails.join() === "file.bytes" ? "Too big for this upload" : "Doesn't fit this upload";
    if (renamed) {
      const detail = `It already is ${labelOf(formatOf(renamed))}, so only its name changes.`;
      return { ...card, pairs: [[photo.name, renamed.name]], detail, fit: "Rename photo" };
    }
    return {
      ...card,
      pairs: [...pairsOf(plan!), ...sizeOf(plan!)],
      detail: changesOf(plan!).join(" "),
      crop: cropOf(plan!),
      fit: first_frame?.required ? "Keep only the first frame" : crop?.required ? "Crop and fit" : "Fit photo",
    };
  }

  function cardForSeveral(group: Look[], total: number): View {
    const all = [...new Set(group.flatMap(({ plan }) => (plan ? changesOf(plan) : [])))];
    // One photo gets under the limit and another stays under it, in the same way.
    const changes = all.filter((line) => !(line.startsWith("Keeps it") && all.includes(line.replace("Keeps", "Gets"))));
    return {
      title: hold.said
        ? "The page turned these photos down"
        : `${group.length === total ? `These ${total}` : `${group.length} of ${total}`} photos don't fit this upload`,
      photos: group.map(shown),
      list: group.map((one) => [one.photo.name, inShort(one)]),
      detail: changes.join(" ").replace(/\bit\b(?! that| is)/g, "each"),
      rows: about(),
      fit: `Fit ${group.length} photos`,
      original: settled ? false : "Use originals",
      edit: true,
      cancel: leave && "Leave them",
      quiet: Boolean(hold.said),
    };
  }

  /** What a plan changes, apart from what its pairs say. */
  function changesOf(plan: PlanReport): string[] {
    const { target } = plan.plan;
    return [
      ...(target.crop.required ? ["Drag to choose what stays. The shaded edges get cut off."] : []),
      ...(target.first_frame.required ? ["Keeps only the first frame or page. The others are left out."] : []),
      ...unpaired(planned(afterCrop(plan), rule.bytes.max)).map(does),
      ...(target.upscale_warnings.length ? ["It gets larger, which can't add detail."] : []),
    ];
  }

  /** The file's size, when that has to change. */
  function sizeOf({ inspection: { byte_length }, plan }: PlanReport): Pair[] {
    const { max } = rule.bytes;
    const least = plan.target.min_bytes ?? undefined;
    if (byte_length <= (max ?? Infinity) && byte_length >= (least ?? 0)) return [];
    // Short enough for its column.
    return [[sizeIn(max)(byte_length), sizeRange(least, max).replace(/^between (.+) and /, "$1 to ")]];
  }

  function inShort({ renamed, plan }: Look): string {
    if (renamed) return renamed.name;
    return [...pairsOf(plan!), ...sizeOf(plan!)].map(([, after]) => after).join(" · ");
  }

  function whyNot({ report }: WorkerFailure): string {
    const [reason, words] = refusal(report, rule.formats.length ? rule.formats : formatsFor([]), rule.bytes.max);
    // The engine says more about a smallest size than the package, which never sets one.
    if (reason === "cannot-fit" && (!words || /pad files/.test(report.message))) return errorCopy(report.code, report.message);
    return words ?? REASONS[reason];
  }
}

/** What stands on the card for a photo. */
function shown({ photo, preview }: Look): Blob {
  return preview ?? photo;
}

/** The photo's type and pixels, as they were and as they will be. */
function pairsOf({ plan }: PlanReport, width = plan.target.width, height = plan.target.height): Pair[] {
  const { source_format, source_width, source_height, target } = plan;
  const pairs: Pair[] = [];
  if (source_format !== target.format) pairs.push([labelOf(source_format as Format), labelOf(target.format)]);
  if (source_width !== width || source_height !== height) {
    pairs.push([`${source_width} × ${source_height}`, `${width} × ${height} pixels`]);
  }
  return pairs;
}

/** Leaves out the sentences that a pair says already. */
function unpaired(lines: string[]): string[] {
  return lines.filter((line) => !/^(?:Convert it|Converted|Resize it|Resized) from |^Got under /.test(line));
}

/** "Keep the same sound" is a plan. On the card it says what the button does. */
export function does(line: string): string {
  return line.replace(/(?<=^|\. )(?:Change|Convert|Get|Keep|Leave|Re-encode|Scale)\b/g, "$&s");
}

/** The worker's steps, in the card's words. The others are plain already. */
const STAGES: Record<string, string> = {
  "Loading the destination profile": "Reading the rules",
  "Inspecting and planning minimum changes": "Finding the smallest change",
  "Applying the approved plan locally": "Making the new file",
  "Inspecting the new file": "Checking the new file",
  "Proving each stream is what the plan said": "Checking the new file",
};

export function stageOf({ stage }: ProgressUpdate): string {
  return STAGES[stage] ?? stage;
}

function cropOf({ plan: { source_width: width, source_height: height, target } }: PlanReport): Crop | undefined {
  if (!target.crop.required) return undefined;
  const kept = cropForAspect(width, height, target.width, target.height, 0);
  const across = cropAxis(width, height, target.width, target.height) === "horizontal";
  return { width, height, across, kept: across ? kept.width : kept.height };
}

/** The same report, for what a crop leaves of the photo. Any resizing starts from there. */
function afterCrop<T extends Pick<PlanReport, "plan">>(report: T): T {
  const { source_width, source_height, target } = report.plan;
  if (!target.crop.required) return report;
  const { width, height } = cropForAspect(source_width, source_height, target.width, target.height, 0);
  return {
    ...report,
    plan: { ...report.plan, source_width: Math.round(source_width * width), source_height: Math.round(source_height * height) },
  };
}

function formatOf(file: File): Format {
  return formatsFor([file.type])[0];
}

/** The page's own words, as quotes. */
export function quoted(lines: readonly string[]): string {
  return lines
    .slice(0, 3)
    .map((line) => `“${line.length > 160 ? `${line.slice(0, 159)}…` : line}”`)
    .join(" ");
}

/** What may help when a page only says "too large" or "wrong type". Null when nothing here can. */
function guessFrom(said: readonly string[], given: readonly File[], taken: readonly Format[]): string | null {
  const large = said.filter((line) => TOO_LARGE.test(line));
  if (large.length) {
    // "Dimensions too large" is about pixels, and any number of them would be made up.
    if (large.every((line) => /dimension|width|height|resolution|pixel/i.test(line))) return "";
    const step = STEPS.find((size) => given.some((file) => file.size > size * 1.05));
    return step ? `max ${step >= 1_000_000 ? `${step / 1_000_000} MB` : `${step / 1000} KB`}` : null;
  }
  if (taken.length && !taken.includes("jpeg")) return null;
  return said.some((line) => WRONG_TYPE.test(line)) && given.some((file) => formatOf(file) !== "jpeg") ? "JPEG" : null;
}
