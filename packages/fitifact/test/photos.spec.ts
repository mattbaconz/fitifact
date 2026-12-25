import { expect, test } from "@playwright/test";
import { open } from "./photos";

const PHOTO_FORM = { accept: "image/jpeg,image/png", maxBytes: 2_000_000 };

test("a photo that fits comes back untouched, and the engine is never fetched", async ({ page }) => {
  const fetched: string[] = [];
  await open(page);
  page.on("request", (request) => fetched.push(new URL(request.url()).pathname));
  const same = await page.evaluate(async (rules) => {
    const photo = await window.file("still-webp.webp", "image/webp");
    const { file, status } = await window.fitifact.fit(photo, { ...rules, accept: "image/webp" });
    return { same: file === photo, status };
  }, PHOTO_FORM);
  expect(same).toEqual({ same: true, status: "unchanged" });
  expect(fetched).toEqual(["/fixtures/still-webp.webp"]);
});

test("an iPhone photo becomes a JPEG in its own colors", async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async (rules) => {
    const average = async (from: string) => {
      const photo = await window.file("IMG_0001.HEIC", "", from);
      const plans: string[][] = [];
      const { file, status, changes, checks } = await window.fitifact.fit(photo, {
        ...rules,
        onPlan: (planned) => void plans.push(planned),
      });
      const picture = await createImageBitmap(file);
      const paint = new OffscreenCanvas(picture.width, picture.height).getContext("2d")!;
      paint.drawImage(picture, 0, 0);
      const { data } = paint.getImageData(0, 0, picture.width, picture.height);
      const color = [0, 1, 2].map((channel) => {
        let sum = 0;
        for (let at = channel; at < data.length; at += 4) sum += data[at];
        return Math.round((sum * 4) / data.length);
      });
      const { name, type, size } = file;
      return { name, type, size, width: picture.width, status, changes, checks, plans, color };
    };
    return { iphone: await average("display-p3.heic"), plain: await average("synthetic-single.heic") };
  }, PHOTO_FORM);
  expect(result.iphone).toMatchObject({ name: "IMG_0001.jpg", type: "image/jpeg", width: 16, status: "fitted" });
  expect(result.iphone.plans[0][0]).toBe("Convert it from HEIC to JPEG.");
  expect(result.iphone.changes[0]).toBe("Converted from HEIC to JPEG.");
  expect(result.iphone.changes.join(" ")).toContain("Converted its colors to sRGB");
  expect(result.iphone.checks[0]).toEqual({ rule: "format", needs: "JPEG or PNG", before: "HEIC", after: "JPEG" });
  // The same pixels without the profile are read as sRGB, so the colors have to differ.
  expect(result.iphone.color).not.toEqual(result.plain.color);
});

test("a photo over the limit keeps its pixels and lands under the limit", async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async (rules) => {
    const photo = await window.drawn("beach.jpg", "image/jpeg", 4032, 3024);
    const { file, changes, checks } = await window.fitifact.fit(photo, rules);
    const { width, height } = await createImageBitmap(file);
    return { before: photo.size, after: file.size, width, height, changes, checks };
  }, PHOTO_FORM);
  expect(result.before).toBeGreaterThan(PHOTO_FORM.maxBytes);
  expect(result.after).toBeLessThanOrEqual(PHOTO_FORM.maxBytes);
  expect(result.after).toBeGreaterThan(PHOTO_FORM.maxBytes * 0.8);
  expect(result).toMatchObject({ width: 4032, height: 3024 });
  expect(result.changes[0]).toContain("Lowered the quality to stay under 2 MB");
  expect(result.checks.map(({ rule }) => rule)).toEqual(["format", "size"]);
});

test("a photo with too many pixels is resized in proportion", async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const photo = await window.drawn("wide.png", "image/png", 1200, 500);
    const { file, changes, checks } = await window.fitifact.fit(photo, { accept: "image/*", maxWidth: 600 });
    const { width, height } = await createImageBitmap(file);
    return { type: file.type, width, height, changes, checks };
  });
  expect(result).toMatchObject({ type: "image/png", width: 600, height: 250 });
  expect(result.changes[0]).toBe("Resized from 1200 × 500 pixels to 600 × 250 pixels.");
  expect(result.checks.at(-1)).toEqual({
    rule: "width",
    needs: "at most 600 pixels",
    before: "1200 pixels",
    after: "600 pixels",
  });
});

test("a limit that leaves half a pixel over still only resizes", async ({ page }) => {
  await open(page);
  const sizes = await page.evaluate(async () => {
    const fitted = async (width: number, height: number, limit: { maxWidth?: number; maxHeight?: number }) => {
      const photo = await window.drawn("beach.jpg", "image/jpeg", width, height);
      const { file } = await window.fitifact.fit(photo, { accept: "image/jpeg", ...limit });
      const picture = await createImageBitmap(file);
      return `${picture.width} x ${picture.height}`;
    };
    return [
      await fitted(3024, 4032, { maxWidth: 1000 }),
      await fitted(4000, 2250, { maxWidth: 1080 }),
      await fitted(1921, 1080, { maxWidth: 1280 }),
      await fitted(1600, 1067, { maxHeight: 800 }),
    ];
  });
  expect(sizes).toEqual(["1000 x 1333", "1080 x 608", "1280 x 720", "1200 x 800"]);
});

test("a large screenshot becomes a sharp JPEG instead of a small PNG", async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const shot = await window.drawn("shot.png", "image/png", 1000, 600);
    const { file } = await window.fitifact.fit(shot, { accept: "image/png,image/jpeg", maxBytes: 400_000 });
    return { size: shot.size, name: file.name, width: (await createImageBitmap(file)).width };
  });
  expect(result.size).toBeGreaterThan(400_000);
  expect(result).toMatchObject({ name: "shot.jpg", width: 1000 });
});

test("an animation that fits stays as it is, and one that doesn't is refused", async ({ page }) => {
  await open(page);
  const results = await page.evaluate(async () => {
    const file = await window.file("animated-gif.gif", "image/gif");
    const left = (rules: object) =>
      window.fitifact.fit(file, rules).then((result) => result.file === file && result.status, ({ code }) => code);
    return [
      await left({ accept: "image/gif", maxWidth: 500 }),
      await left({ accept: "image/*", maxHeight: 500 }),
      await left({ accept: "image/*", maxWidth: 1 }),
    ];
  });
  expect(results).toEqual(["unchanged", "unchanged", "animated"]);
});

test("a photo that can't fit is refused in plain words", async ({ page }) => {
  await open(page);
  const cases = [
    ["transparent-png.png", { accept: "image/jpeg" }, "cannot-fit", "see-through"],
    ["animated-gif.gif", { accept: "image/jpeg" }, "animated", "several pictures"],
    ["malformed-image.jpg", { accept: "image/png" }, "unreadable", "could not be read"],
    ["oversized-pixels.png", { accept: "image/jpeg" }, "too-large", "25 megapixels"],
    ["still-webp.webp", { accept: "image/gif" }, "cannot-fit", "takes only GIF"],
    ["still-webp.webp", { accept: ".pdf" }, "cannot-fit", "does not take photos"],
  ] as const;
  for (const [name, rules, code, words] of cases) {
    const problem = await page.evaluate(
      async ([name, rules]) => {
        const refused = window.fitifact.fit(await window.file(name), rules);
        return refused.then(() => null, ({ code, message }) => ({ code, message }));
      },
      [name, rules] as const,
    );
    expect(problem, name).toMatchObject({ code, message: expect.stringContaining(words) });
  }
});

test("a portrait iPhone photo comes out upright, and says that its HDR data is gone", async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const photo = await window.file("IMG_0001.HEIC", "", "iphone-layout.heic");
    const { file, changes } = await window.fitifact.fit(photo, { accept: "image/jpeg" });
    const { width, height } = await createImageBitmap(file);
    return { width, height, changes };
  });
  expect(result).toMatchObject({ width: 12, height: 32 });
  expect(result.changes).toContain("Left out the second picture inside it, such as HDR data.");
});

test("nothing happens after a no, and an abort stops the work", async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const photo = await window.file("IMG_0001.HEIC", "", "display-p3.heic");
    const accept = "image/jpeg";
    const code = (work: Promise<unknown>) => work.then(() => "done", (error) => error.code ?? error);
    const stop = new AbortController();
    const stopped = code(
      window.fitifact.fit(photo, { accept, signal: stop.signal, onPlan: () => stop.abort("left the page") }),
    );
    const reading = new AbortController();
    const unread = code(window.fitifact.fit(photo, { accept, signal: reading.signal }));
    reading.abort("another photo");
    return {
      declined: await code(window.fitifact.fit(photo, { accept, onPlan: () => false })),
      stopped: await stopped,
      unread: await unread,
      early: await code(window.fitifact.fit(photo, { accept, signal: AbortSignal.abort("too late") })),
    };
  });
  expect(result).toEqual({
    declined: "declined",
    stopped: "left the page",
    unread: "another photo",
    early: "too late",
  });
});

test("says so when the engine can't load", async ({ page }) => {
  await page.route("**/*.wasm", (route) => route.abort());
  await open(page);
  const codeFor = () =>
    page.evaluate(async () => {
      const photo = await window.file("still-webp.webp", "image/webp");
      return window.fitifact.fit(photo, { accept: "image/jpeg" }).catch((error) => error.code);
    });
  expect(await codeFor()).toBe("unavailable");
  await page.route("**/photo-worker.js", (route) => route.abort());
  expect(await codeFor()).toBe("unavailable");
});

test("the limits it names are the engine's", async ({ page }) => {
  await open(page);
  const { MAX_PHOTO_BYTES, MAX_PHOTO_PIXELS } = await page.evaluate(() => ({ ...window.fitifact }));
  const engine = await import("../../../web/src/wasm/fitifact_wasm.js");
  const { readFileSync } = await import("node:fs");
  engine.initSync({ module: readFileSync(new URL("../dist/fitifact_wasm_bg.wasm", import.meta.url)) });
  expect(JSON.parse(engine.image_limits())).toMatchObject({
    max_encoded_bytes: MAX_PHOTO_BYTES,
    max_decoded_pixels: MAX_PHOTO_PIXELS,
  });
});
