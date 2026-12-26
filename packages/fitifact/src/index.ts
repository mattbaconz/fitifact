/** Makes a photo fit an upload's rules inside the browser, or says plainly why it can't. */
import type { AdaptReport, ErrorReport, PlanReport } from "../../../web/src/types";
import type { DecodedHeic } from "../../../web/src/worker/heic-decoder";
import { classifyInput, isStillImage } from "../../../web/src/worker/magic";
import { formatsFor, labelOf, nameAs, takesNameOf, tokensOf, typeOf, type Format } from "./accept";
import { done, listOf, planned, REASONS, refusal, sizeIn, wrongFormats } from "./words";

/** The rules of one upload. */
export interface FitRules {
  /** The file types it takes, written like the `accept` of a file input. Left out, it takes all. */
  accept?: string;
  /** The largest file it takes, in bytes. */
  maxBytes?: number;
  /** The most pixels it takes from left to right. */
  maxWidth?: number;
  /** The most pixels it takes from top to bottom. */
  maxHeight?: number;
}

export interface FitOptions extends FitRules {
  /** Gets what is about to change, one sentence each. Return false to keep the photo as it is. */
  onPlan?: (changes: string[], file: File) => unknown;
  /** Stops the work. `fit` then throws the signal's reason. */
  signal?: AbortSignal;
}

export interface FitResult {
  /** The very same file when it already fitted, otherwise a new one that was checked to fit. */
  file: File;
  status: "unchanged" | "fitted";
  /** What changed, one sentence each, ready to show to the visitor. */
  changes: string[];
  /** Every rule that was measured. The returned file passes all of them. */
  checks: FitCheck[];
}

export interface FitCheck {
  rule: "format" | "size" | "width" | "height";
  needs: string;
  before: string;
  after: string;
}

export type FitErrorCode =
  | "not-a-photo"
  | "unreadable"
  | "too-large"
  | "animated"
  | "cannot-fit"
  | "declined"
  | "unavailable"
  | "failed";

/** Why a file could not be made to fit. The message is written for the visitor. */
export class FitError extends Error {
  readonly code: FitErrorCode;

  constructor(code: FitErrorCode, message?: string, options?: ErrorOptions) {
    super(message ?? REASONS[code], options);
    this.name = "FitError";
    this.code = code;
  }
}

/** The engine's own limits. A test holds these two to what the engine reports. */
export const MAX_PHOTO_BYTES = 33_554_432;
export const MAX_PHOTO_PIXELS = 25_000_000;

/** Longer than the list of names that opens a HEIC file, which is what tells it from a video. */
const OPENING_BYTES = 4096;

interface Facts {
  format: Format;
  bytes: number;
  width?: number | null;
  height?: number | null;
}

/**
 * Returns the photo as it is when it already fits, otherwise a changed copy that the engine checked
 * against the same rules. It never crops, and it never drops frames. It throws a `FitError` when
 * there is no honest way to make the file fit.
 */
export async function fit(file: File, options: FitOptions = {}): Promise<FitResult> {
  const { maxBytes, maxWidth, maxHeight, onPlan, signal } = options;
  for (const [name, limit] of Object.entries({ maxBytes, maxWidth, maxHeight })) {
    if (limit !== undefined && !(Number.isSafeInteger(limit) && limit > 0)) {
      throw new TypeError(`fitifact: ${name} must be a whole number above zero, not ${limit}`);
    }
  }
  signal?.throwIfAborted();

  const tokens = tokensOf(options.accept);
  const allowed = formatsFor(tokens);
  const named = takesNameOf(file, tokens);

  // ponytail: a fresh engine for every photo, about 0.1 s each. Keep one running if whole albums
  // go through here.
  const running: Worker[] = [];
  let stop = () => {};
  const stopped = new Promise<never>((_, reject) => {
    stop = () => reject(signal?.reason);
  });
  signal?.addEventListener("abort", stop);
  try {
    return await Promise.race([judge(), stopped]);
  } finally {
    signal?.removeEventListener("abort", stop);
    for (const worker of running) worker.terminate();
  }

  async function judge(): Promise<FitResult> {
    const small = maxBytes === undefined || file.size <= maxBytes;
    const measured = maxWidth !== undefined || maxHeight !== undefined;
    const kind = classifyInput(await openingOf(file));
    signal?.throwIfAborted(); // A worker that starts after the end above would never be stopped.

    // An upload that asks for .dng files wants them as they are, although they open like a TIFF.
    const others = tokens.filter((token) => formatsFor([token]).length === 0);
    const asOther = others.length > 0 && takesNameOf(file, others);
    if (asOther || !isStillImage(kind)) {
      // Other files pass through when the upload takes them. A picture this can't measure does not.
      const picture = isStillImage(kind) || file.type.startsWith("image/");
      if (!named || !small || (measured && picture)) throw new FitError("not-a-photo");
      return { file, status: "unchanged", changes: [], checks: checked({ bytes: file.size }) };
    }

    const format = kind === "heic" ? "heif" : (kind as Format);
    if (allowed.includes(format) && small && !measured) return keep({ format, bytes: file.size });
    if (allowed.length === 0) throw new FitError("cannot-fit", wrongFormats(allowed));
    if (file.size > MAX_PHOTO_BYTES) throw new FitError("too-large");
    return change(format);
  }

  async function change(format: Format): Promise<FitResult> {
    const photo = talkTo(() => new Worker(new URL("./photo-worker.js", import.meta.url), { type: "module" }));
    photo.send({ engine: new URL("./fitifact_wasm_bg.wasm", import.meta.url).href });
    let pixels: DecodedHeic | undefined;
    if (format === "heif") {
      const heic = talkTo(() => new Worker(new URL("./heic-worker.js", import.meta.url), { type: "module" }));
      pixels = await heic.ask<DecodedHeic>({ file, maxPixels: MAX_PHOTO_PIXELS });
      heic.end();
    }
    const plan = await photo.ask<PlanReport | { fits: PlanReport["inspection"] }>(
      { file, pixels, constraints: constraints() },
      pixels ? [pixels.rgba.buffer] : [],
    );
    if ("fits" in plan) return keep(factsOf(plan.fits));
    const before = factsOf(plan.inspection);
    if (plan.plan.target.first_frame.required) throw new FitError("animated");
    await agreeTo(planned(plan, maxBytes));

    const { report, output } = await photo.ask<{ report: AdaptReport; output: Uint8Array<ArrayBuffer> }>({ go: true });
    const after = factsOf(report.output_artifact);
    return {
      file: relabeled(output, after.format),
      status: "fitted",
      changes: done(report, maxBytes),
      checks: checked(before, after),
    };
  }

  /** A photo that fits keeps every byte. At most, a name or type that is wrong gets corrected. */
  async function keep(facts: Facts): Promise<FitResult> {
    const checks = checked(facts);
    if (named) return { file, status: "unchanged", changes: [], checks };
    const copy = relabeled(file, facts.format);
    const label = labelOf(facts.format);
    const changes = [
      copy.name === file.name
        ? `Marked as ${label}, which it already was.`
        : `Renamed to ${copy.name}, because it already was ${label}.`,
    ];
    await agreeTo(changes);
    return { file: copy, status: "fitted", changes, checks };
  }

  async function agreeTo(changes: string[]) {
    if ((await onPlan?.(changes, file)) === false) throw new FitError("declined");
  }

  function relabeled(content: BlobPart, as: Format): File {
    return new File([content], nameAs(as, file.name, tokens), {
      type: typeOf(as),
      lastModified: file.lastModified,
    });
  }

  function constraints(): string {
    const hard = [
      { id: "format", field: "image.format", op: "in", value: allowed as string[] | number | undefined },
      { id: "size", field: "file.bytes", op: "lte", value: maxBytes },
      { id: "width", field: "image.width", op: "lte", value: maxWidth },
      { id: "height", field: "image.height", op: "lte", value: maxHeight },
    ].filter(({ value }) => value !== undefined);
    const preferences = { preserve_audio: true, preserve_resolution: true };
    return JSON.stringify({ schema: "fitifact.constraints/v1", hard, preferences });
  }

  function checked(before: Partial<Facts>, after = before): FitCheck[] {
    const size = sizeIn(maxBytes);
    const row = <T>(rule: FitCheck["rule"], needs: string, say: (value: T) => string, was?: T | null, is?: T | null) =>
      was == null || is == null ? [] : [{ rule, needs, before: say(was), after: say(is) }];
    const pixels = (count: number) => `${count} pixels`;
    return [
      ...(tokens.length ? row("format", listOf(allowed), labelOf, before.format, after.format) : []),
      ...(maxBytes ? row("size", `at most ${size(maxBytes)}`, size, before.bytes, after.bytes) : []),
      ...(maxWidth ? row("width", `at most ${pixels(maxWidth)}`, pixels, before.width, after.width) : []),
      ...(maxHeight ? row("height", `at most ${pixels(maxHeight)}`, pixels, before.height, after.height) : []),
    ];
  }

  function talkTo(start: () => Worker) {
    let worker: Worker;
    try {
      worker = start();
    } catch (cause) {
      throw new FitError("unavailable", undefined, { cause });
    }
    running.push(worker);
    const broken = new Promise<never>((_, reject) => {
      worker.onerror = (event) => {
        event.preventDefault();
        reject(new FitError("unavailable", undefined, { cause: event.message }));
      };
    });
    broken.catch(() => {}); // It can break before the first question. The question then reports it.
    return {
      send: (message: object) => worker.postMessage(message),
      ask: <T>(message: object, transfer: Transferable[] = []): Promise<T> =>
        Promise.race([
          broken,
          new Promise<T>((resolve, reject) => {
            worker.onmessage = ({ data }: MessageEvent<T | { problem: ErrorReport }>) => {
              if (!(data && typeof data === "object" && "problem" in data)) return resolve(data as T);
              const [code, message] = refusal(data.problem, allowed, maxBytes);
              reject(new FitError(code, message, { cause: data.problem.message }));
            };
            worker.postMessage(message, transfer);
          }),
        ]),
      end: () => worker.terminate(),
    };
  }
}

async function openingOf(file: File): Promise<Uint8Array> {
  try {
    return new Uint8Array(await file.slice(0, OPENING_BYTES).arrayBuffer());
  } catch (cause) {
    throw new FitError("unreadable", undefined, { cause });
  }
}

function factsOf({ image, byte_length }: PlanReport["inspection"]): Facts {
  return { format: image?.format as Format, bytes: byte_length, width: image?.width, height: image?.height };
}
