/** Photos for the browser tests: small ones from the repo's fixtures, large ones drawn on the spot. */
import type { Page } from "@playwright/test";
import type * as Fitifact from "../src/index";

declare global {
  interface Window {
    fitifact: typeof Fitifact;
    file(name: string, type?: string, from?: string): Promise<File>;
    drawn(name: string, type: string, width: number, height: number): Promise<File>;
  }
}

export async function open(page: Page, path = "test/pages/blank.html") {
  await page.addInitScript(() => {
    window.file = async (name, type = "", from = name) =>
      new File([await (await fetch(`/fixtures/${from}`)).blob()], name, { type });
    // Sky over leaves: half smooth and half detailed, so it compresses like a photo.
    window.drawn = async (name, type, width, height) => {
      const canvas = new OffscreenCanvas(width, height);
      const paint = canvas.getContext("2d")!;
      const picture = paint.createImageData(width, height);
      let seed = 7;
      for (let at = 0, y = 0; y < height; y++) {
        for (let x = 0; x < width; x++, at += 4) {
          seed = (seed * 1103515245 + 12345) & 0x7fffffff;
          const leaf = y > height / 2 ? (seed >> 16) % 70 : (seed >> 16) % 4;
          picture.data[at] = 60 + leaf + (x * 60) / width;
          picture.data[at + 1] = 110 + leaf;
          picture.data[at + 2] = 190 - (y * 120) / height + leaf / 2;
          picture.data[at + 3] = 255;
        }
      }
      paint.putImageData(picture, 0, 0);
      return new File([await canvas.convertToBlob({ type, quality: 0.95 })], name, { type });
    };
  });
  await page.goto(path);
  await page.waitForFunction(() => window.fitifact);
}
