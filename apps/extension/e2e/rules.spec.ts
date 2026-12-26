// What Fitifact makes of the words that upload boxes use, read by the real engine. The left side is
// how pages write it, the right side is the whole rule. An empty one means that nothing says a rule,
// and that matters as much: a made-up limit would hold a photo back for nothing.
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import type { RequirementParse } from "../../../web/src/types";
import { compile_requirements, initSync } from "../../../web/src/wasm/fitifact_wasm.js";
import { readRule, sameRule, wordsOf } from "../src/rules";

const PAGES: Record<string, Record<string, string>> = {
  "formats and limits": {
    "PNG, JPG, GIF up to 10MB": "JPEG, PNG, or GIF, at most 10 MB",
    "SVG, PNG, JPG or GIF (MAX. 800x400px)": "JPEG, PNG, or GIF, at most 800×400 pixels",
    "Supported formats: JPG, PNG. Max file size: 5MB": "JPEG or PNG, at most 5 MB",
    "JPG, PDF, max 5 MB": "JPEG, at most 5 MB",
    "HEIC or JPG": "JPEG or HEIC",
    "JPG, PNG (2 MB)": "JPEG or PNG, at most 2 MB",
    "Uploads are limited to 8MB": "at most 8 MB",
    "File size should be within 100 KB": "at most 100 KB",
    "Within 1000x1000 px": "at most 1000×1000 pixels",
    "JPGs and PNGs, 2 MB each": "JPEG or PNG, at most 2 MB",
    "JPGs, PDF, max 5 MB": "JPEG, at most 5 MB",
    "upto 5 MB": "at most 5 MB",
    "up to 5 files, 10 MB each": "at most 10 MB",
    "Max 3 photos, 5 MB each": "at most 5 MB",
    "Photos up to 5 MB, videos up to 100 MB": "at most 5 MB",
    "PNG up to 2 MB, JPG up to 5 MB": "JPEG or PNG, at most 2 MB",
    "File is larger than 1048576 bytes": "at most 1 MiB",
    "File is smaller than 20480 bytes": "at least 20 KiB",
    "min 10KB max 100KB": "between 10 KB and 100 KB",
    "Image must not exceed 2MB and 1024x1024 pixels": "at most 2 MB, at most 1024×1024 pixels",
    "Maximum dimensions; width: 90 pixels, height: 90 pixels, file size: 6.00 KiB.": "at most 6 KiB, at most 90×90 pixels",
    "GIF only": "GIF",
    "Image format: GIF": "GIF",
    "Images must be WebP": "WebP",
  },
  "formats it leaves out": {
    "HEIC not supported": "JPEG, PNG, WebP, GIF, TIFF, or BMP",
    "No GIFs or WebP": "JPEG, PNG, HEIC, TIFF, or BMP",
    "GIFs are not supported": "JPEG, PNG, WebP, HEIC, TIFF, or BMP",
    "No WebP": "JPEG, PNG, HEIC, GIF, TIFF, or BMP",
    "Static images only, no animated GIFs": "JPEG, PNG, WebP, HEIC, TIFF, or BMP",
    "Please convert HEIC photos to JPG or PNG first": "JPEG or PNG",
  },
  "exact sizes and ranges": {
    "Make sure your photo is cropped to 600x600": "600×600 pixels",
    "Your photo must be 600 x 600 pixels, JPG, 20 KB to 200 KB": "JPEG, between 20 KB and 200 KB, 600×600 pixels",
    "Minimum acceptable dimensions are 600 x 600 pixels. Maximum acceptable dimensions are 1200 x 1200 pixels.":
      "at least 600×600 pixels, at most 1200×1200 pixels",
    "Dimensions 200 x 230 pixels (preferred), Size of file should be between 20kb-50 kb": "between 20 KB and 50 KB",
  },
  "other languages": {
    "Max. 5 Mo": "at most 5 MB",
    "Tamaño máximo 2 MB": "at most 2 MB",
    "Taille maximale : 5 MB": "at most 5 MB",
    "Maximal 2 MB, nur JPG und PNG": "JPEG or PNG, at most 2 MB",
    "文件大小不超过2MB，支持JPG、PNG格式": "JPEG or PNG, at most 2 MB",
  },
  "advice, and what the page does itself": {
    "Recommended size: 1200 x 630 px": "",
    "Recommended size 1200x630px, max 2MB": "at most 2 MB",
    "PNG works best": "",
    "We recommend an image that is at least 400 x 400 px": "",
    "Your photo will be resized to 400x400": "",
    "Images are automatically cropped to 1200x630": "",
    "Images must be under 5 MB and will be resized to 400x400": "at most 5 MB",
    "Convert PNG to JPG": "",
  },
  "facts about a file": {
    "This file is 4 MB": "",
    "JPG · 2.4 MB": "",
    "photo.jpg (4032 × 3024)": "",
    "2 MB": "",
    "max 2 x 5 files": "",
  },
  "words that only look like a rule": {
    "Photos and GIFs up to 10 MB": "at most 10 MB",
    "Photo GIF Poll": "",
    "Photograph (20 KB - 50 KB) and Signature (10 KB - 20 KB) in JPG format": "JPEG",
    "Size: 16x24": "",
    "Size: 32x32": "32×32 pixels",
  },
};

async function compile(text: string): Promise<RequirementParse | null> {
  const answer = JSON.parse(compile_requirements(text)) as RequirementParse | { schema: "fitifact.error/v1" };
  return answer.schema === "fitifact.error/v1" ? null : answer;
}

test.beforeAll(() => {
  initSync({ module: readFileSync("../../web/src/wasm/fitifact_wasm_bg.wasm") });
});

for (const [group, lines] of Object.entries(PAGES)) {
  test(`reads ${group}`, async () => {
    for (const [line, words] of Object.entries(lines)) {
      const { rule } = await readRule("", [line], compile);
      expect.soft(wordsOf(rule), line).toBe(words);
      // People edit the rule in these words, so they have to mean the same again.
      if (words) expect.soft(sameRule((await readRule("", [words], compile)).rule, rule), `${words}, read again`).toBe(true);
    }
  });
}

test("puts the list of the box and the words around it together", async () => {
  const { rule, quotes } = await readRule(".jpg,.png,.heic", ["JPG or PNG", "Max 2 MB", "Max 2 MB per photo"], compile);
  expect(wordsOf(rule)).toBe("JPEG or PNG, at most 2 MB");
  expect(quotes, "only the words that set something").toEqual(["JPG or PNG", "Max 2 MB"]);
});
