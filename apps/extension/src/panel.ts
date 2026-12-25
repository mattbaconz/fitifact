// The panel: framed over an upload page with the files the content script held, videos for the three
// supported sites and photos for any, or opened in a tab from the popup to fit one chosen video and
// download it.
import { aura, type Mood } from "../../../web/src/lib/aura";
import { formatBytes } from "../../../web/src/lib/constraints";
import {
  inspectMediaLine,
  type DesktopAdaptResult,
  type DesktopArtifact,
  type MediaPlanReport,
} from "../../../web/src/lib/desktop-engine";
import { FAMILY_LABEL, DISCORD_CAPS, type DestinationFamily, type DiscordCap } from "../../../web/src/lib/destinations";
import { errorCopy } from "../../../web/src/lib/error-copy";
import { describeKept, describeMediaActions, describeProblemsFromChecks } from "../../../web/src/lib/explain";
import { ageLabel, capLabel, daysSince, isStale, registryProfile } from "../../../web/src/lib/registry";
import { outputDetails } from "../../../web/src/lib/share";
import type { ConstraintSet } from "../../../web/src/types";
import { ImageWorkerClient, WorkerFailure, type ProgressUpdate } from "../../../web/src/worker/client";
import { does, fitPhotos, stageOf, type Fitted, type Outcome, type PhotoHold } from "./photos";
import { pictureOf, standIn } from "./pictures";
import { fillPlans, loadPlan, savePlan, SITES, videoCap, videoProfile } from "./sites";

const byId = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as Element as T;
const ui = {
  sheet: byId("sheet"),
  aura: byId<HTMLCanvasElement>("aura"),
  count: byId("count"),
  photo: byId("photo"),
  pictures: byId("pictures"),
  position: byId<HTMLInputElement>("position"),
  progress: byId<SVGElement>("progress"),
  badge: byId<SVGPathElement>("badge"),
  status: byId("status"),
  title: byId("title"),
  name: byId("name"),
  facts: byId("facts"),
  pairs: byId("pairs"),
  list: byId("list"),
  detail: byId("detail"),
  choose: byId("choose"),
  destination: byId<HTMLSelectElement>("destination"),
  pick: byId<HTMLButtonElement>("pick"),
  file: byId<HTMLInputElement>("file"),
  rule: byId<HTMLFormElement>("rule"),
  words: byId<HTMLInputElement>("words"),
  warning: byId("warning"),
  fit: byId<HTMLButtonElement>("fit"),
  download: byId<HTMLAnchorElement>("download"),
  original: byId<HTMLButtonElement>("original"),
  cancel: byId<HTMLButtonElement>("cancel"),
  rows: byId("rows"),
  edit: byId<HTMLButtonElement>("edit"),
  plan: byId<HTMLSelectElement>("plan"),
  note: byId("note"),
};

interface Held {
  port: MessagePort;
  files: File[];
  /** Indices of the files over the cap when they were picked. */
  over: number[];
  family: DestinationFamily;
  photos: PhotoHold | null;
}

/** Something as it was, and as it will be. */
export type Pair = [string, string];

/** A photo's size, and the share of it that stays: of its width, or of its height. */
export interface Crop {
  width: number;
  height: number;
  across: boolean;
  kept: number;
}

export interface View {
  title: string;
  /** What the light around the photo says. It asks, unless this says otherwise. */
  mood?: Mood;
  /** The photos over the headline, or the video. Without either, Fitifact's mark stands there. */
  photos?: readonly Blob[];
  video?: Blob;
  /** "2 of 3", where each photo has a card of its own. */
  count?: string;
  name?: string;
  facts?: string;
  /** What changes. */
  pairs?: Pair[];
  /** Several files by name, each with what changes. */
  list?: Pair[];
  detail?: string;
  progress?: number;
  /** Lets the person move the part that stays over the photo. */
  crop?: Crop;
  /** Shows the field for a typed rule, with this in it. */
  rule?: string;
  /** Why that rule can't be used. */
  warning?: string;
  /** Where the rule comes from. */
  rows?: Pair[];
  /** Offers to change the rule, which has to be the first row. */
  edit?: boolean;
  /** What else is worth knowing, below all the rest. */
  note?: string;
  /** The fit button's label; shown only when there is a plan to run. */
  fit?: string;
  /** Offers the original, by its usual name or another. */
  original?: boolean | string;
  /** The quiet action's label; null hides it. */
  cancel?: string | null;
  download?: File;
  /** Offer the Discord plan choice, which can change the cap. */
  plan?: boolean;
  /** The card comes up on its own, so the keyboard stays where the person has it. */
  quiet?: boolean;
}

export type Choice = "fit" | "original" | "cancel" | "replan" | "edit";

/** The light is never alone in saying how it went. */
const BADGE: Partial<Record<Mood, string>> = {
  fits: "M5 12.5l4.2 4.2L19 7.5",
  stuck: "M12 5.5v8M12 18.2h.01",
};

const client = new ImageWorkerClient();
let held: Held | null = null;
let family: DestinationFamily = "discord";
let choose: ((choice: Choice) => void) | null = null;
let working = false;
let downloadUrl: string | null = null;
let light: ReturnType<typeof aura> | undefined;
/** The photo that is being cropped, and how. */
let cropped: unknown[] = [];
/** The files whose pictures stand on the card, or are about to. */
let pictured: readonly Blob[] = [];
let drawing = Promise.resolve();
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
/** The frame stays out of sight until there is something to show. */
let seen = false;
let soon: ReturnType<typeof setTimeout> | undefined;

function setText(element: HTMLElement, value: string | undefined) {
  element.textContent = value ?? "";
  element.hidden = !value;
}

function make(tag: string, ...parts: Array<string | Node>): HTMLElement {
  const element = document.createElement(tag);
  element.append(...parts);
  return element;
}

function setPairs(element: HTMLElement, pairs: readonly Pair[] | undefined, line: (...pair: Pair) => HTMLElement) {
  element.replaceChildren(...(pairs ?? []).map((pair) => line(...pair)));
  element.hidden = !pairs?.length;
}

function arrow(): HTMLElement {
  return Object.assign(make("span", "→"), { role: "img", ariaLabel: "to" });
}

/** Puts the pictures in their place once they are drawn, unless the card shows others by then. */
function picture({ photos, video, crop }: View) {
  const files = video ? [video] : (photos ?? []);
  if (files.length === pictured.length && files.every((file, index) => file === pictured[index])) return;
  pictured = files;
  drawing = Promise.all(files.slice(0, 3).map((file) => pictureOf(file, Boolean(video)))).then((drawn) => {
    if (pictured !== files) return;
    const pictures = drawn.flatMap((one) => one ?? (crop ? standIn(crop.width, crop.height) : []));
    if (seen && !reduced.matches && !ui.pictures.childElementCount) {
      ui.pictures.animate([{ opacity: 0, scale: 0.94 }, {}], { duration: 400, easing: "ease-out" });
    }
    ui.pictures.replaceChildren(...pictures);
    if (files.length > 3) ui.pictures.dataset.more = `+${files.length - 3}`;
    else delete ui.pictures.dataset.more;
    light?.light(pictures);
  });
}

/** Where the keyboard starts in the view that shows now. */
let start: HTMLElement | null = null;

function show(view: View) {
  clearTimeout(soon);
  const { mood = "asks", progress, crop } = view;
  light ??= aura(ui.aura, ui.photo);
  light.set(mood);
  ui.sheet.dataset.mood = mood;
  if (BADGE[mood]) ui.badge.setAttribute("d", BADGE[mood]);
  picture(view);

  if (seen && ui.title.textContent !== view.title) {
    // On a short window the card scrolls, and what is new should start at its heading.
    scrollTo(0, 0);
    for (const part of reduced.matches ? [] : ui.status.children) {
      // The name stands beside the mark, and stays there.
      if (part !== ui.name) part.animate([{ opacity: 0, translate: "0 5px" }, {}], { duration: 260, easing: "ease-out" });
    }
  }
  ui.title.textContent = view.title;
  if ("count" in view) setText(ui.count, view.count);
  setText(ui.name, view.name);
  ui.name.title = view.name ?? "";
  setText(ui.facts, view.facts);
  setPairs(ui.pairs, view.pairs, (before, after) => make("li", make("span", before), arrow(), make("span", after)));
  setPairs(ui.list, view.list, (name, change) => make("li", make("span", name), make("span", change)));
  setText(ui.detail, view.detail);
  setPairs(ui.rows, view.rows, (label, value) => make("div", make("dt", label), " ", make("dd", value)));
  // Next to the rule that it changes, which is always the first row.
  ui.rows.querySelector("dd")?.append(" ", ui.edit);
  ui.edit.hidden = !view.edit;
  setText(ui.note, view.note);

  ui.progress.ariaHidden = String(progress === undefined);
  ui.progress.ariaValueNow = String(progress ?? 0);
  ui.progress.style.strokeDashoffset = String(100 - (mood === "fits" ? 100 : (progress ?? 0)));
  ui.position.hidden = !crop;
  ui.position.disabled = progress !== undefined;
  if (crop) {
    const next = [view.photos?.[0], crop.across, crop.kept];
    if (next.some((part, index) => part !== cropped[index])) ui.position.value = "50";
    cropped = next;
    ui.position.style.setProperty("--kept", `${crop.kept * 100}%`);
    ui.position.classList.toggle("down", !crop.across);
    ui.position.ariaLabel = `${crop.across ? "Horizontal" : "Vertical"} crop position`;
  }
  ui.rule.hidden = view.rule === undefined;
  if (view.rule !== undefined) ui.words.value = view.rule;
  setText(ui.warning, view.warning);
  ui.words.ariaInvalid = String(Boolean(view.warning));

  ui.fit.hidden = !view.fit;
  ui.fit.textContent = view.fit ?? "";
  ui.original.hidden = !view.original || !held;
  ui.original.textContent = typeof view.original === "string" ? view.original : "Use original";
  ui.cancel.hidden = view.cancel === null;
  ui.cancel.textContent = view.cancel ?? "Cancel";
  ui.plan.hidden = !view.plan || family !== "discord";
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  downloadUrl = view.download ? URL.createObjectURL(view.download) : null;
  ui.download.hidden = !view.download;
  if (view.download && downloadUrl) {
    ui.download.href = downloadUrl;
    ui.download.download = view.download.name;
    ui.download.textContent = `Download ${view.download.name}`;
  }
  if (!view.quiet) {
    start = view.rule !== undefined ? ui.words : crop && !progress ? ui.position : view.fit ? ui.fit : view.download ? ui.download : null;
    // Focusing something in here would take the keyboard from the page, which hands it over when it should.
    if (document.hasFocus()) start?.focus({ preventScroll: true });
  }
  if (view.warning) ui.warning.scrollIntoView({ block: "nearest" });
  held?.port.postMessage({ type: "glow", on: mood === "fits" });
  if (seen) return;
  seen = true;
  // The photo should be there when the card comes up, unless it takes long to draw.
  void Promise.race([drawing, new Promise((resolve) => setTimeout(resolve, 400))]).then(() => {
    const ground = getComputedStyle(document.documentElement).backgroundColor;
    held?.port.postMessage({ type: "show", focus: !view.quiet, height: ui.sheet.offsetHeight, ground });
  });
}

function showSoon(view: View) {
  clearTimeout(soon);
  soon = setTimeout(() => show(view), seen ? 0 : 700);
}

function ask(): Promise<Choice> {
  working = false;
  return new Promise((resolve) => {
    choose = (choice) => {
      choose = null;
      resolve(choice);
    };
  });
}

/** The cap, and a remark when it may be out of date. */
function capNote(profileId: string, destination: string, cap: string): string {
  const profile = registryProfile(profileId);
  if (!profile || !isStale(profile)) return cap;
  return `${cap} Fitifact last checked that ${ageLabel(daysSince(profile.last_verified))}, so check before you rely on it.`;
}

function failureMessage(caught: unknown): string {
  if (caught instanceof WorkerFailure) return errorCopy(caught.report.code, caught.report.message);
  return caught instanceof Error ? caught.message : "Local processing failed.";
}

/**
 * Inspects, plans, and (if the person agrees) fits one video. Returns the file the page should
 * get: the validated output, or the original when it already fits or the person keeps it.
 */
async function fitOne(file: File): Promise<File | "cancel"> {
  const destination = FAMILY_LABEL[family];
  const checking: View = { title: `Checking for ${destination}`, mood: "checks", video: file, name: file.name };
  const fitting: View = { ...checking, title: `Fitting for ${destination}`, mood: "works" };
  const onProgress = (view: View) => (update: ProgressUpdate) => show({ ...view, detail: stageOf(update), progress: update.percent });
  working = true;
  show({ ...checking, detail: formatBytes(file.size), progress: 4 });
  try {
    const { report: artifact } = await client.mediaInspect<DesktopArtifact>(file, onProgress(checking));
    for (;;) {
      working = true;
      const plan: DiscordCap = family === "discord" ? await loadPlan() : "free";
      const cap = videoCap(family, plan);
      // A plan change can make the held file fit as it is; then the page gets it untouched.
      if (held && file.size <= cap) return file;
      const profileId = videoProfile(family, plan);
      const { report: constraints } = await client.compileProfile<ConstraintSet>(profileId);
      const constraintsJson = JSON.stringify(constraints);
      const { report: planned } = await client.mediaPlan<MediaPlanReport>(constraintsJson, onProgress(checking));
      if (planned.outcome.kind === "compatible") return file;
      const where = family === "discord" ? `${destination} ${DISCORD_CAPS[plan].label}` : destination;
      const note = capNote(profileId, destination, `${where} takes videos up to ${capLabel(cap)}.`);
      const refusal =
        planned.browser?.status === "refused"
          ? planned.browser.reason
          : planned.outcome.kind === "cannot_satisfy"
            ? planned.outcome.blocking?.map((item) => item.message).join(" ") ||
              `No change Fitifact can make gets this under ${destination}'s rules.`
            : null;
      // The size is the headline. Any other rule that fails comes in words.
      const alsoFails = describeProblemsFromChecks({
        ...planned.report,
        compatible: true,
        checks: planned.report.checks.filter((check) => check.field !== "file.bytes"),
      });
      const card: View = { title: "", video: file, name: file.name, note, original: true, plan: true };
      if (refusal) {
        const facts = inspectMediaLine(artifact, formatBytes(file.size));
        show({ ...card, title: `Can't fit this for ${destination} here`, mood: "stuck", facts, detail: refusal });
      } else {
        const kept = new Intl.ListFormat("en").format(describeKept(null, planned.outcome.plan?.preserved ?? [])).toLowerCase();
        show({
          ...card,
          title: `Too big for ${destination}`,
          pairs: [[formatBytes(file.size), `up to ${capLabel(cap)}`]],
          detail: [...alsoFails, ...describeMediaActions(planned.outcome.plan?.steps).map(does), ...(kept ? [`Keeps the ${kept}`] : [])]
            .map((line) => `${line}.`)
            .join(" "),
          fit: `Fit for ${destination}`,
        });
      }
      const choice = await ask();
      if (choice === "replan") continue;
      if (choice !== "fit") return choice === "original" ? file : "cancel";
      working = true;
      show({ ...fitting, detail: "Starting", progress: 10 });
      const name = outputDetails("mp4", file.name, false).name;
      const { report, output } = await client.mediaAdapt<DesktopAdaptResult>(constraintsJson, name, onProgress(fitting));
      if (report.status === "compatible") return file;
      // Only an output the engine re-inspected and validated ever leaves this panel.
      if (report.status === "adapted" && report.validation?.status === "pass" && report.validation.checks.compatible && output) {
        return new File([output], name, { type: "video/mp4" });
      }
      throw new WorkerFailure("validation_failure", {
        schema: "fitifact.error/v1",
        code: report.error?.code ?? "VALIDATION_FAILED",
        message: report.error?.message ?? "The new file didn't pass every check, so Fitifact kept nothing.",
      });
    }
  } catch (caught) {
    if (caught instanceof WorkerFailure && caught.state === "cancelled") return "cancel";
    show({ title: "Could not fit this video", mood: "stuck", video: file, name: file.name, detail: failureMessage(caught), original: true });
    return (await ask()) === "original" ? file : "cancel";
  }
}

function close() {
  held?.port.postMessage({ type: "close" });
}

async function fitHeldPhotos(files: File[], photos: PhotoHold): Promise<Outcome | "cancel"> {
  working = true;
  try {
    return await fitPhotos(files, photos, {
      client,
      show,
      showSoon,
      ask,
      words: () => ui.words.value,
      position: () => Number(ui.position.value),
      remember: (words) => held?.port.postMessage({ type: "rule", words }),
    });
  } catch (caught) {
    // The page has these files already, so there is nothing to decide.
    if (photos.said || (caught instanceof WorkerFailure && caught.state === "cancelled")) return "cancel";
    show({
      title: "Couldn't check this",
      mood: "stuck",
      photos: photos.which.map((index) => files[index]),
      detail: failureMessage(caught),
      original: !photos.asked,
    });
    return (await ask()) === "original" ? { files, fitted: [], follow: false } : "cancel";
  }
}

/** After a second look: what became of the photos that the page may have taken the first time. */
const REST = {
  again: "Your other photos were added again, so check that none is there twice.",
  left: "Your other photos weren't added again, so check that they are there.",
};

async function fitHeld(hold: Held) {
  let files = [...hold.files];
  const fitted: Array<[File, File]> = [];
  for (const [step, index] of hold.over.entries()) {
    setText(ui.count, hold.over.length > 1 ? `${step + 1} of ${hold.over.length}` : undefined);
    const result = await fitOne(files[index]);
    if (result === "cancel") return close();
    if (result !== files[index]) fitted.push([files[index], result]);
    files[index] = result;
  }
  let changed: Fitted[] = [];
  let follow = false;
  if (hold.photos) {
    const outcome = await fitHeldPhotos(files, hold.photos);
    if (outcome === "cancel") return close();
    ({ files, fitted: changed, follow } = outcome);
  }
  const delivered = new Promise<{ ok: boolean; rest?: keyof typeof REST }>((resolve) => {
    hold.port.onmessage = ({ data }) => resolve({ ok: Boolean(data?.ok), rest: data?.rest });
  });
  hold.port.postMessage({ type: "deliver", files: files.map((file, index) => (file === hold.files[index] ? null : file)), follow });
  const { ok, rest } = await delivered;
  const all = [...fitted.map(([before, after]) => ({ before, after })), ...changed];
  if (!all.length && ok) return close();
  setText(ui.count, undefined);
  if (!all.length) {
    const one = files.length === 1;
    return show({
      title: `The page may not have your ${one ? "file" : "files"}`,
      mood: "stuck",
      photos: hold.photos?.which.map((index) => files[index]),
      detail: one ? "Add it again if it doesn't show up." : "Add them again if they don't show up.",
      cancel: "Done",
      quiet: true,
    });
  }
  const sizes = all.map(({ before, after }): Pair => [after.name, `${formatBytes(before.size)} → ${formatBytes(after.size)}`]);
  const several = all.length > 1;
  const lost = several ? "The page may not have them. Add them again." : "The page may not have it. Download it and add it again.";
  const card: View = {
    title: "",
    mood: "fits",
    name: several ? undefined : all[0].after.name,
    list: several ? sizes : undefined,
    download: ok || several ? undefined : all[0].after,
    cancel: "Done",
  };
  if (changed.length) {
    const one = changed.length === 1;
    show({
      ...card,
      title: one ? "Fits this upload now" : "These photos fit this upload now",
      photos: changed.map(({ after }) => after),
      pairs: several ? undefined : changed[0].pairs,
      detail: [`Verified: the new ${one ? "photo matches" : "photos match"} these rules.`, ok ? "Added to the page." : lost, ...(rest ? [REST[rest]] : [])].join(" "),
      note: one ? changed[0].changes.join(" ") : undefined,
    });
    // With something left to do, it stays until the person closes it.
    if (ok && !rest) setTimeout(close, 6000);
    return;
  }
  const [[before, after]] = fitted;
  show({
    ...card,
    title: `Fits ${FAMILY_LABEL[family]} now`,
    video: after,
    pairs: several ? undefined : [[formatBytes(before.size), formatBytes(after.size)]],
    detail: `Verified: the new file matches the destination rules. ${ok ? "Added to your message." : lost}`,
  });
  if (ok) setTimeout(close, 5000);
}

function chooser() {
  ui.choose.hidden = false;
  show({
    title: "Fit a video",
    detail: "Choose one or drop it here. Fitifact changes only what the destination needs.",
    cancel: null,
    plan: true,
  });
}

async function fitChosen(file: File) {
  if (working || choose || ui.choose.hidden) return;
  ui.choose.hidden = true;
  family = ui.destination.value as DestinationFamily;
  const result = await fitOne(file);
  working = false;
  if (result === "cancel") return chooser();
  const destination = FAMILY_LABEL[family];
  show(
    result === file
      ? {
          title: `Already fits ${destination}`,
          mood: "fits",
          video: file,
          name: file.name,
          detail: "Verified: this file already matches the destination. Nothing was changed.",
          cancel: "Fit another",
        }
      : {
          title: `Fits ${destination} now`,
          mood: "fits",
          video: result,
          name: result.name,
          pairs: [[formatBytes(file.size), formatBytes(result.size)]],
          detail: "Verified: the new file matches the destination rules.",
          download: result,
          cancel: "Fit another",
        },
  );
}

ui.fit.addEventListener("click", () => choose?.("fit"));
ui.original.addEventListener("click", () => choose?.("original"));
ui.edit.addEventListener("click", () => choose?.("edit"));
ui.rule.addEventListener("submit", (event) => {
  event.preventDefault();
  choose?.("fit");
});
ui.cancel.addEventListener("click", () => {
  if (choose) return choose("cancel");
  if (held) return close();
  if (working) return client.cancel();
  chooser();
});
ui.plan.addEventListener("change", async () => {
  await savePlan(ui.plan.value as DiscordCap);
  choose?.("replan");
});

// The page focuses the card when it shows it, and that takes the focus off whatever had it in here.
addEventListener("focus", () => {
  if (document.activeElement === document.body) start?.focus({ preventScroll: true });
});
// The page can take the card away, along with the dialog that it stands in.
addEventListener("pagehide", close);
// Framed: tell the content script how tall the card is.
new ResizeObserver(() => held?.port.postMessage({ type: "size", height: ui.sheet.getBoundingClientRect().height })).observe(ui.sheet);

const indices = (value: unknown, count: number): number[] =>
  Array.isArray(value) ? value.filter((index): index is number => Number.isInteger(index) && index >= 0 && index < count) : [];

/** The page itself can write to this frame too, so every part of a message is checked. */
function photosFrom(value: unknown, files: readonly File[]): PhotoHold | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Partial<Record<keyof PhotoHold, unknown>>;
  const text = (part: unknown, longest: number) => (typeof part === "string" ? part.slice(0, longest) : undefined);
  const texts = (part: unknown) => (Array.isArray(part) ? part.slice(0, 20).flatMap((line) => text(line, 300) ?? []) : []);
  const given = Array.isArray(data.given) && data.given.length === files.length && data.given.every((file) => file instanceof File);
  return {
    which: indices(data.which, files.length),
    accept: text(data.accept, 2000) ?? "",
    lines: texts(data.lines),
    typed: text(data.typed, 200),
    ...(given && { given: data.given as File[], said: texts(data.said) }),
    asked: data.asked === "fit" || data.asked === "rule" ? data.asked : undefined,
    name: text(data.name, 80),
  };
}

if (window.parent !== window) {
  document.documentElement.classList.add("framed");
  window.addEventListener("message", (event: MessageEvent) => {
    // Only the page that this frame sits on can hand it files.
    if (held || event.source !== window.parent) return;
    const data = event.data as { type?: string; files?: unknown; over?: unknown; photos?: unknown; short?: unknown };
    const port = event.ports[0];
    if (data?.type !== "fitifact.hold" || !port || !Array.isArray(data.files)) return;
    if (!data.files.every((file) => file instanceof File)) return;
    const files = data.files as File[];
    // Videos have rules on the three supported sites only. Photos bring theirs along.
    const origin = URL.canParse(event.origin) ? new URL(event.origin) : null;
    const site = origin?.protocol === "https:" ? SITES[origin.hostname] : undefined;
    family = site?.family ?? family;
    // The frame is as tall as the card, so only the page knows how much room there is.
    document.documentElement.classList.toggle("short", data.short === true);
    held = { port, files, over: site ? indices(data.over, files.length) : [], family, photos: photosFrom(data.photos, files) };
    port.postMessage({ type: "ready" });
    void fitHeld(held);
  });
} else {
  document.documentElement.classList.add("page");
  ui.destination.replaceChildren(
    ...[...new Set(Object.values(SITES).map((site) => site.family))].map((value) => new Option(FAMILY_LABEL[value], value)),
  );
  ui.destination.addEventListener("change", () => {
    family = ui.destination.value as DestinationFamily;
    chooser();
  });
  ui.pick.addEventListener("click", () => ui.file.click());
  ui.file.addEventListener("change", () => {
    const file = ui.file.files?.[0];
    ui.file.value = "";
    if (file) void fitChosen(file);
  });
  const over = (on: boolean) => document.documentElement.classList.toggle("drop", on && !ui.choose.hidden);
  document.addEventListener("dragover", (event) => {
    event.preventDefault();
    over(true);
  });
  document.addEventListener("dragleave", (event) => over(Boolean(event.relatedTarget)));
  document.addEventListener("drop", (event) => {
    event.preventDefault();
    over(false);
    const file = event.dataTransfer?.files[0];
    if (file) void fitChosen(file);
  });
  chooser();
}

void fillPlans(ui.plan);
