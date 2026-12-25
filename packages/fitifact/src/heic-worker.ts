/// <reference lib="webworker" />
/** Opens one HEIC photo. It has a worker of its own, so its memory is gone before the engine works. */
import { decodeSingleHeic } from "../../../web/src/worker/heic-decoder";
import { answer, inWords } from "./answer";

self.onmessage = ({ data: { file, maxPixels } }: MessageEvent<{ file: File; maxPixels: number }>) => {
  void answer(async () => {
    const bytes = await inWords("unreadable", file.arrayBuffer());
    const pixels = await decodeSingleHeic(new Uint8Array(bytes), maxPixels);
    return [pixels, [pixels.rgba.buffer as ArrayBuffer]];
  });
};
