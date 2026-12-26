import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  decodeSingleHeic,
  decodedRgbaLength,
  HeicDecodeFailure,
  requireSingleHeicImage,
} from "./heic-decoder";
import { productStateForError } from "./protocol";

describe("HEIC decoded resource limits", () => {
  it("derives the allocation from the core-provided pixel limit", () => {
    expect(decodedRgbaLength(3, 2, 6)).toBe(24);
    expect(() => decodedRgbaLength(3, 2, 5)).toThrowError(
      expect.objectContaining({ code: "INSPECTION_LIMIT" }) as HeicDecodeFailure,
    );
  });

  it("maps an actual decoded-limit failure to the resource-limit product state", () => {
    try {
      decodedRgbaLength(6_000, 4_001, 24_000_000);
      throw new Error("expected decoded limit failure");
    } catch (error) {
      expect(error).toBeInstanceOf(HeicDecodeFailure);
      const failure = error as HeicDecodeFailure;
      expect(failure.code).toBe("INSPECTION_LIMIT");
      expect(productStateForError({ code: failure.code })).toBe("resource_limit");
    }
  });

  it("decodes the owned single-image HEIC fixture through the approved decoder", async () => {
    const fixture = fileURLToPath(
      new URL("../../../fixtures/image/synthetic-single.heic", import.meta.url),
    );
    const decoded = await decodeSingleHeic(new Uint8Array(await readFile(fixture)), 24_000_000);
    expect(decoded.width).toBe(16);
    expect(decoded.height).toBe(12);
    expect(decoded.rgba).toHaveLength(16 * 12 * 4);
    expect(new Set(decoded.rgba)).not.toEqual(new Set([0]));
    expect(decoded.icc).toBeUndefined();
    expect(decoded.extraPictures).toBe(false);
  });

  it("opens a photo laid out like an iPhone's: tiled, turned, with a preview, HDR and depth", async () => {
    const read = async (name: string) =>
      new Uint8Array(await readFile(fileURLToPath(new URL(`../../../fixtures/image/${name}`, import.meta.url))));
    const tile = await decodeSingleHeic(await read("synthetic-single.heic"), 24_000_000);
    const photo = await decodeSingleHeic(await read("iphone-layout.heic"), 24_000_000);
    expect(photo).toMatchObject({ width: 12, height: 32, extraPictures: true });
    // Two tiles side by side, then a quarter turn clockwise: the first tile ends up on top.
    const pixel = ({ rgba, width }: typeof photo, x: number, y: number) =>
      [...rgba.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
    for (const [x, y] of [[0, 0], [11, 0], [0, 15], [11, 15], [4, 9]]) {
      expect(pixel(photo, x, y)).toEqual(pixel(tile, y, 11 - x));
      expect(pixel(photo, x, y + 16)).toEqual(pixel(tile, y, 11 - x));
    }
  });

  it("reads the color profile of an iPhone-like photo", async () => {
    const fixture = fileURLToPath(new URL("../../../fixtures/image/display-p3.heic", import.meta.url));
    const { icc } = await decodeSingleHeic(new Uint8Array(await readFile(fixture)), 24_000_000);
    expect(new TextDecoder().decode(icc?.subarray(36, 40))).toBe("acsp");
    expect(new TextDecoder("utf-16be").decode(icc)).toContain("Display P3");
  });

  it("rejects zero and multiple top-level images and frees every returned handle", () => {
    expect(() => requireSingleHeicImage([])).toThrowError(
      "The HEIC file did not contain a decodable image.",
    );
    const first = { free: vi.fn() };
    const second = { free: vi.fn() };
    expect(() => requireSingleHeicImage([first, second])).toThrowError(
      "Animated or multi-image HEIC files are not supported.",
    );
    expect(first.free).toHaveBeenCalledOnce();
    expect(second.free).toHaveBeenCalledOnce();
  });
});
