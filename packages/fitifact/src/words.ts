/** What a visitor reads about a change: before it is made, after it, and when it can't be made. */
import type { AdaptReport, ErrorReport, PlanReport } from "../../../web/src/types";
import { labelOf, type Format } from "./accept";
import type { FitErrorCode } from "./index";

const MEBIBYTE = 1_048_576;

/** Sizes in the unit the limit was set in, so a limit of 2 × 1024 × 1024 reads as "2 MB". */
export function sizeIn(limit: number | undefined): (bytes: number) => string {
  const unit = limit !== undefined && limit % MEBIBYTE === 0 ? MEBIBYTE : 1_000_000;
  return (bytes) => {
    // A file just over the limit must not read as being the limit.
    const round = limit !== undefined && bytes > limit ? Math.ceil : Math.floor;
    // Multiplied first. 2,300,000 / 1,000,000 * 100 comes out just below 230.
    if (bytes >= unit) return `${round((bytes * 100) / unit) / 100} MB`;
    return `${Math.max(1, round((bytes * (unit === MEBIBYTE ? 1024 : 1000)) / unit))} KB`;
  };
}

/** "under 2 MB", or "between 10 KB and 2 MB" */
export function sizeRange(least: number | undefined, most: number | undefined): string {
  const size = sizeIn(most);
  if (most === undefined) return `over ${size(least!)}`;
  return least ? `between ${size(least)} and ${size(most)}` : `under ${size(most)}`;
}

const HIDDEN_DETAILS = "hidden details, such as where it was taken";

/** What will happen, once the visitor or the page agrees. */
export function planned({ inspection, plan }: PlanReport, maxBytes?: number): string[] {
  const { target } = plan;
  const lines: string[] = [];
  if (plan.source_format !== target.format) {
    lines.push(`Convert it from ${labelOf(plan.source_format as Format)} to ${labelOf(target.format)}.`);
  }
  if (plan.source_width !== target.width || plan.source_height !== target.height) {
    lines.push(`Resize it from ${pixels(plan.source_width, plan.source_height)} to ${pixels(target.width, target.height)}.`);
  }
  const least = target.min_bytes ?? undefined;
  if (maxBytes !== undefined || least !== undefined) {
    const fits = inspection.byte_length <= (maxBytes ?? Infinity) && inspection.byte_length >= (least ?? 0);
    const ways = [
      ...(target.format === "jpeg" ? ["the quality"] : []),
      ...(target.proportional_reduction_allowed ? ["the number of pixels"] : []),
    ];
    const how = maxBytes === undefined || !ways.length ? "" : `, by lowering ${ways.join(", then ")}${ways[1] ? " if that is not enough" : ""}`;
    lines.push(`${fits ? "Keep" : "Get"} it ${sizeRange(least, maxBytes)}${how}.`);
  }
  return [...lines, ...side(inspection, 0), `Leave out any ${HIDDEN_DETAILS}.`];
}

/** What did happen, measured on the new file. */
export function done(report: AdaptReport, maxBytes?: number): string[] {
  const { source, output_artifact: output, plan, stats } = report;
  const size = sizeIn(maxBytes);
  const lines: string[] = [];
  if (plan.source_format !== plan.target.format) {
    lines.push(`Converted from ${labelOf(plan.source_format as Format)} to ${labelOf(plan.target.format)}.`);
  }
  const width = output.image?.width ?? plan.target.width;
  const height = output.image?.height ?? plan.target.height;
  if (width !== plan.source_width || height !== plan.source_height) {
    lines.push(`Resized from ${pixels(plan.source_width, plan.source_height)} to ${pixels(width, height)}.`);
  }
  // A JPEG often takes more room than the HEIC it came from, even at a lower quality.
  const smaller = output.byte_length < source.byte_length;
  const sizes = smaller ? `: ${size(source.byte_length)} is now ${size(output.byte_length)}` : "";
  if (maxBytes !== undefined && stats.jpeg_quality !== null && stats.jpeg_quality < 95) {
    lines.push(`Lowered the quality to stay under ${size(maxBytes)}${sizes}.`);
  } else if (maxBytes !== undefined && source.byte_length > maxBytes) {
    lines.push(`Got under ${size(maxBytes)}${sizes}.`);
  }
  return [...lines, ...side(source, 1), `Left out any ${HIDDEN_DETAILS}.`];
}

function pixels(width: number, height: number): string {
  return `${width} × ${height} pixels`;
}

/** What the engine warns about, as something that will be done and something that was. */
const SIDE_EFFECTS: Array<[sign: RegExp, planned: string, done: string]> = [
  [/color profile/, "Convert its colors to sRGB, the standard for the web.", "Converted its colors to sRGB, the standard for the web."],
  [/second picture/, "Leave out the second picture inside it, such as HDR data.", "Left out the second picture inside it, such as HDR data."],
];

function side(artifact: PlanReport["inspection"], tense: 0 | 1): string[] {
  const { warnings = [] } = (artifact as { inspection?: { warnings?: string[] } }).inspection ?? {};
  // A warning without wording here is shown in the engine's own words, never dropped.
  return warnings.map((warning) => SIDE_EFFECTS.find(([sign]) => sign.test(warning))?.[tense === 0 ? 1 : 2] ?? warning);
}

export const REASONS: Record<FitErrorCode, string> = {
  "not-a-photo": "This file is not a photo that can be changed to fit.",
  unreadable: "This photo could not be read. It may be damaged, or not saved on this device yet.",
  "too-large": "This photo is too big to change in a browser. The most it can take is 32 MB and 25 megapixels.",
  animated: "This file holds several pictures, such as an animation. Changing it would keep only one of them.",
  "cannot-fit": "This photo can't be made to fit.",
  declined: "The photo was left as it is.",
  unavailable: "The tool that changes photos could not load.",
  failed: "Something went wrong while changing this photo.",
};

/** Turns the engine's reason for refusing a photo into one a visitor can use. */
export function refusal(
  { code, message }: Pick<ErrorReport, "code" | "message">,
  allowed: Format[],
  maxBytes?: number,
): [FitErrorCode, string?] {
  if (code in REASONS) return [code as FitErrorCode];
  if (/_LIMIT$/.test(code) || /_too_large:/.test(message)) return ["too-large"];
  if (/multi[-_]image|animation|first_frame/.test(message)) return ["animated"];
  if (/transparency/.test(message)) {
    return ["cannot-fit", `This picture has see-through areas, and ${listOf(allowed)} can't keep them.`];
  }
  if (/byte_target/.test(message) && maxBytes !== undefined) {
    return ["cannot-fit", `This photo can't get under ${sizeIn(maxBytes)(maxBytes)} and still look right.`];
  }
  if (/output_format/.test(message)) return ["cannot-fit", wrongFormats(allowed)];
  if (/preview_only/.test(message)) {
    return ["unreadable", "This looks like a camera's raw file, which can't be read here. Export it as a JPEG first."];
  }
  if (code === "INPUT_INVALID" || code === "INSPECTION_UNSUPPORTED") return ["unreadable"];
  return [code === "NO_VALID_PLAN" ? "cannot-fit" : "failed"];
}

export function wrongFormats(allowed: Format[]): string {
  if (allowed.length === 0) return "This upload does not take photos.";
  return `This upload takes only ${listOf(allowed)}, and a photo can't be changed to that here.`;
}

/** "JPEG, PNG, or WebP" */
export function listOf(formats: Format[]): string {
  return new Intl.ListFormat("en", { type: "disjunction" }).format(formats.map(labelOf));
}
