/// <reference lib="webworker" />
/** Runs the Fitifact engine for one photo: shows the plan, waits, then changes the photo. */
import loadEngine, { Photo } from "../../../web/src/wasm/fitifact_wasm.js";
import type { DecodedHeic } from "../../../web/src/worker/heic-decoder";
import { answer, inWords } from "./answer";

type Message =
  | { engine: string }
  | { file: File; pixels?: DecodedHeic; constraints: string }
  | { go: true };

// Cropping and dropping frames need a visitor's consent, which nobody asks for here.
const NO_CONSENT = JSON.stringify({ crop: null, crop_consent: false, first_frame_consent: false });

let engine: Promise<unknown>;
let photo: Photo;
let constraints: string;

self.onmessage = ({ data }: MessageEvent<Message>) => {
  if ("engine" in data) {
    engine = loadEngine({ module_or_path: data.engine });
    engine.catch(() => {}); // The next message waits for it and reports the problem.
    return;
  }
  void answer(async () => {
    if ("go" in data) {
      const result = photo.adapt(constraints, NO_CONSENT);
      const report = JSON.parse(result.report_json);
      const output = result.take_output();
      return output ? [{ report, output }, [output.buffer]] : [report];
    }
    const { file, pixels } = data;
    const bytes = pixels ? undefined : await inWords("unreadable", file.arrayBuffer());
    await inWords("unavailable", engine);
    constraints = data.constraints;
    photo = pixels
      ? Photo.from_rgba(pixels.rgba, pixels.width, pixels.height, file.size, pixels.icc, pixels.extraPictures)
      : Photo.open(new Uint8Array(bytes!));
    // Asked apart from the plan. A picture can fit and still be one that can't be changed.
    const { inspection, report } = JSON.parse(photo.check(constraints));
    return [report?.compatible ? { fits: inspection } : JSON.parse(photo.plan(constraints))];
  });
};
