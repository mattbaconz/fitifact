import { expect, test } from "@playwright/test";
import type { Download, Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { requestLog, videoTools, whenQuiet } from "./support";

const media = path.resolve("../fixtures/media");
/** Every refusal of a browser encode ends by pointing to the desktop app. */
const DESKTOP_POINTER = /Open it in the Fitifact desktop app\.$/;

async function dropVideo(page: Page, name: string, container: RegExp) {
  await page.locator("input[type=file]").setInputFiles(path.join(media, name));
  await expect(page.locator(".file-row")).toContainText(container, { timeout: 30_000 });
  await page.locator(".destination-chips").getByRole("button", { name: /Web video/ }).click();
}

async function saved(download: Download) {
  const savedPath = await download.path();
  expect(savedPath).not.toBeNull();
  return readFile(savedPath!);
}

/** Aims a dropped video at hard constraints pasted as JSON, the custom target for video. */
async function customTarget(page: Page, name: string, container: RegExp, hard: object[]) {
  await page.locator("input[type=file]").setInputFiles(path.join(media, name));
  await expect(page.locator(".file-row")).toContainText(container, { timeout: 30_000 });
  const summary = page.locator(".requirements-disclosure > summary");
  if ((await summary.isVisible()) && (await page.locator(".requirements-disclosure").getAttribute("open")) === null) {
    await summary.click();
  }
  await page.getByRole("button", { name: "Custom", exact: true }).click();
  await page
    .getByLabel("Rejection message or requirements")
    .fill(JSON.stringify({ schema: "fitifact.constraints/v1", hard }));
}

/**
 * The plan once the engine has judged this browser: ready to run, or refused in plain words
 * with the desktop link. Which one depends on the encoders the browser ships.
 */
async function planOutcome(page: Page): Promise<"ready" | "refused"> {
  const ready = page.getByRole("heading", { name: "Minimum changes ready" });
  const refused = page.getByText(DESKTOP_POINTER);
  await expect(ready.or(refused).first()).toBeVisible({ timeout: 60_000 });
  if (await ready.isVisible()) {
    test.info().annotations.push({ type: "browser-encode", description: "ready" });
    return "ready";
  }
  await expect(page.getByRole("link", { name: "Get the desktop app" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Adapt and download" })).toHaveCount(0);
  test.info().annotations.push({ type: "browser-encode", description: (await refused.first().textContent()) ?? "" });
  return "refused";
}

/** Runs the plan and returns the downloaded MP4 once the engine has validated it. */
async function adaptAndVerify(page: Page) {
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 120_000 }),
    page.getByRole("button", { name: "Adapt and download" }).click(),
  ]);
  await expect(page.getByRole("heading", { name: "Adapted and verified" })).toBeVisible();
  await expect(page.locator(".checklist tbody tr.fail")).toHaveCount(0);
  expect(download.suggestedFilename()).toMatch(/\.mp4$/);
  const output = await saved(download);
  expect(output.toString("latin1", 4, 8)).toBe("ftyp");
  expect(output.includes("avc1")).toBe(true);
  return output;
}

/**
 * Chromium on Windows decodes and encodes H.264 and AAC through Media Foundation, so there the
 * encode must run. Elsewhere (Playwright's Linux Chromium ships no proprietary codecs) the
 * engine's measurement decides, and both outcomes are checked in full.
 */
const mustEncode = (browserName: string) => browserName === "chromium" && process.platform === "win32";

const H264_AAC_MP4 = [
  { id: "container", field: "media.container", op: "in", value: ["mp4"] },
  { id: "video-codec", field: "media.video.codec", op: "in", value: ["h264"] },
  { id: "audio-codec", field: "media.audio.codec", op: "in", value: ["aac"] },
];

test("a video that already fits is reported compatible and left untouched", async ({ page }) => {
  await page.goto("/");
  await dropVideo(page, "compatible-h264-aac.mp4", /MP4/);
  await expect(page.getByRole("heading", { name: "Already compatible. Nothing changed." })).toBeVisible();
  const original = page.getByRole("link", { name: "Use original" });
  await expect(original).toHaveAttribute("download", "compatible-h264-aac.mp4");
  const [download] = await Promise.all([page.waitForEvent("download"), original.click()]);
  expect((await saved(download)).equals(await readFile(path.join(media, "compatible-h264-aac.mp4")))).toBe(true);
});

for (const [name, container] of [
  ["remux-h264-aac.mov", /MOV/],
  ["remux-h264-aac.mkv", /MKV/],
] as const) {
  test(`${name} is copied into a validated MP4 without re-encoding`, async ({ page }) => {
    await page.goto("/");
    await dropVideo(page, name, container);
    await expect(page.getByRole("heading", { name: "Minimum changes ready" })).toBeVisible();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Adapt and download" }).click(),
    ]);
    await expect(page.getByRole("heading", { name: "Adapted and verified" })).toBeVisible();
    expect(download.suggestedFilename()).toMatch(/\.mp4$/);
    const output = await saved(download);
    expect(output.toString("latin1", 4, 8)).toBe("ftyp");
    await expect(page.locator(".checklist tbody tr.fail")).toHaveCount(0);
  });
}

test("H.264 over its byte limit runs the bitrate ladder and validates in Chromium", async ({ page, browserName }) => {
  test.slow(); // a real encode, possibly more than one
  await page.goto("/");
  const limit = 40_000;
  await customTarget(page, "ladder-h264-aac.mp4", /MP4/, [
    ...H264_AAC_MP4,
    { id: "bytes", field: "file.bytes", op: "lte", value: limit },
  ]);
  const outcome = await planOutcome(page);
  if (mustEncode(browserName)) expect(outcome).toBe("ready");
  if (outcome === "refused") return;
  const output = await adaptAndVerify(page);
  expect(output.byteLength).toBeLessThanOrEqual(limit);
  expect(output.includes("mp4a")).toBe(true);
});

/** How many samples each track of an MP4 holds, read from its `stsz` boxes. */
function sampleCounts(mp4: Buffer) {
  const counts: number[] = [];
  for (let at = mp4.indexOf("stsz"); at !== -1; at = mp4.indexOf("stsz", at + 4)) counts.push(mp4.readUInt32BE(at + 12));
  return counts;
}

test("60 fps H.264 over its byte limit is encoded at 30 fps with smaller sound in Chromium", async ({ page, browserName }) => {
  test.slow();
  await page.goto("/");
  // One second of 640x360 with 145 kbit/s sound. Under this limit the picture's floor holds only
  // at 30 fps, and only beside sound encoded smaller. Chromium lands near 35 KB.
  const limit = 37_000;
  await customTarget(page, "framerate-h264-aac.mp4", /MP4/, [
    ...H264_AAC_MP4,
    { id: "bytes", field: "file.bytes", op: "lte", value: limit },
  ]);
  const outcome = await planOutcome(page);
  if (mustEncode(browserName)) expect(outcome).toBe("ready");
  if (outcome === "refused") return;
  const notes = page.locator(".output-notes");
  await expect(notes).toContainText("Frame rate lowered to 30 fps so the file can fit.");
  await expect(notes).toContainText("Sound re-encoded at 96 kbit/s to leave room for the picture.");
  const output = await adaptAndVerify(page);
  expect(output.byteLength).toBeLessThanOrEqual(limit);
  expect(output.includes("mp4a")).toBe(true);
  const samples = sampleCounts(output);
  expect(samples.some((count) => count >= 29 && count <= 31)).toBe(true); // the picture, at 30 fps
  expect(samples).not.toContain(60);
});

test("H.264 over a width limit is scaled to fit and validates in Chromium", async ({ page, browserName }) => {
  test.slow();
  await page.goto("/");
  await customTarget(page, "compatible-h264-aac.mp4", /MP4/, [
    ...H264_AAC_MP4,
    { id: "width", field: "media.video.width", op: "lte", value: 96 },
  ]);
  const outcome = await planOutcome(page);
  if (mustEncode(browserName)) expect(outcome).toBe("ready");
  if (outcome === "refused") return;
  await adaptAndVerify(page);
  await expect(page.locator(".checklist")).toContainText("96");
});

for (const [name, container] of [
  ["mismatch-hevc-aac.mp4", /MP4/],
  ["transcode-vp9-opus.webm", /WEBM/],
] as const) {
  test(`${name} becomes validated H.264 MP4 or is refused in plain words`, async ({ page }) => {
    test.slow();
    await page.goto("/");
    await dropVideo(page, name, container);
    if ((await planOutcome(page)) === "ready") await adaptAndVerify(page);
  });
}

test("a video under its byte limit whose encode cannot fit is told what to do", async ({ page }) => {
  await page.goto("/");
  // 12.7 KB of VP9 and Opus over 0.6 s: under this limit as it is, but H.264 at its floor beside
  // 96 kbit/s AAC needs about 13.4 KB.
  await customTarget(page, "transcode-vp9-opus.webm", /WEBM/, [
    ...H264_AAC_MP4,
    { id: "bytes", field: "file.bytes", op: "lte", value: 12_700 },
  ]);
  await expect(
    page.getByText(/^This file is under the size limit, but it has to be re-encoded.+Trim it, or pick a destination that allows a larger file\.$/),
  ).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("button", { name: "Adapt and download" })).toHaveCount(0);
});

test("HDR video is refused before any encoder starts", async ({ page }) => {
  await page.goto("/");
  await dropVideo(page, "refusal-hdr10-hevc-aac.mp4", /MP4/);
  await expect(page.getByText(/This video is HDR/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("link", { name: "Get the desktop app" })).toBeVisible();
});

test("a video stream the browser would drop is refused, not lost", async ({ page }) => {
  await page.goto("/");
  await dropVideo(page, "unsupported-extra-video.mp4", /MP4/);
  await expect(page.getByText("Fitifact won’t produce a file that breaks a requirement.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Adapt and download" })).toHaveCount(0);
});

/** Tells the page the visitor asked to save data, which skips loading the tools ahead of a file. */
async function saveData(page: Page) {
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, "connection", { configurable: true, get: () => ({ saveData: true }) }),
  );
}

/** Playwright's WebKit offline mode also blocks reading the chosen file's blob (NotReadableError). */
const WEBKIT_OFFLINE = "Playwright's WebKit offline emulation fails reads of the chosen file itself.";

test("once the page loads, a video still fits with the network off", async ({ page, context, browserName }) => {
  test.skip(browserName === "firefox", "Firefox does not report module imports inside a worker as page requests.");
  test.skip(browserName === "webkit", WEBKIT_OFFLINE);
  const requested = requestLog(page);
  const quiet = whenQuiet(page);
  await page.goto("/");
  await expect.poll(() => videoTools(requested), { timeout: 30_000 }).toBe(true);
  await quiet();
  await context.setOffline(true);
  await dropVideo(page, "remux-h264-aac.mov", /MOV/);
  await expect(page.getByRole("heading", { name: "Minimum changes ready" })).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Adapt and download" }).click(),
  ]);
  await expect(page.getByRole("heading", { name: "Adapted and verified" })).toBeVisible();
  await expect(page.locator(".checklist tbody tr.fail")).toHaveCount(0);
  expect((await saved(download)).toString("latin1", 4, 8)).toBe("ftyp");
});

test("with Save-Data on, the video tools load only for a video", async ({ page, browserName }) => {
  test.skip(browserName === "firefox", "Firefox does not report module imports inside a worker as page requests.");
  await saveData(page);
  const requested = requestLog(page);
  await page.goto("/");
  await page.locator("input[type=file]").setInputFiles(path.resolve("../fixtures/image/compatible-jpeg.jpg"));
  await page.locator(".destination-chips").getByRole("button", { name: /Web image/ }).click();
  await expect(page.getByRole("heading", { name: /Already compatible|Minimum changes ready/ })).toBeVisible();
  expect(videoTools(requested)).toBe(false);
  await dropVideo(page, "compatible-h264-aac.mp4", /MP4/);
  await expect(page.getByRole("heading", { name: "Already compatible. Nothing changed." })).toBeVisible();
  expect(videoTools(requested)).toBe(true);
});

test("a video after a photo keeps its place, or asks where it goes", async ({ page }) => {
  const file = page.locator("input[type=file]");
  const photo = path.resolve("../fixtures/image/compatible-jpeg.jpg");
  const clip = path.join(media, "compatible-h264-aac.mp4");
  const place = page.locator(".requirements-disclosure > summary");
  const chips = page.locator(".destination-card .destination-chips");
  await page.goto("/");
  await file.setInputFiles(photo);
  await chips.getByRole("button", { name: /Discord/ }).click();
  await expect(place).toHaveText(/^Discord\s*JPG or PNG or WebP/);
  await file.setInputFiles(clip);
  await expect(place).toHaveText(/^Discord\s*Discord free video/);
  await expect(page.getByRole("heading", { name: "Already compatible. Nothing changed." })).toBeVisible();
  await file.setInputFiles(photo);
  await expect(place).toHaveText(/^Discord\s*JPG or PNG or WebP/);
  await place.click();
  await chips.getByRole("button", { name: /Web image/ }).click();
  await expect(place).toHaveText(/^Web image/);
  await file.setInputFiles(clip);
  await expect(page.getByRole("heading", { name: "Where does it need to work?" })).toBeVisible();
  await expect(chips.getByRole("button", { name: /Web image/ })).toBeDisabled();
});

test("a file dropped offline before the tools load says the device is offline", async ({ page, context, browserName }) => {
  test.skip(browserName === "webkit", WEBKIT_OFFLINE);
  await saveData(page);
  await page.goto("/");
  await context.setOffline(true);
  await page.locator("input[type=file]").setInputFiles(path.join(media, "remux-h264-aac.mov"));
  await expect(page.getByText(/^This device is offline, and Fitifact hadn't finished loading its tools\./).first()).toBeVisible({
    timeout: 30_000,
  });
});

test("video tools that fail to load get a plain refusal", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Only Chromium routes a worker's module imports.");
  await page.context().route(/\/assets\/media-[\w-]+\.js$/, (route) => route.abort());
  await page.goto("/");
  await page.locator("input[type=file]").setInputFiles(path.join(media, "remux-h264-aac.mov"));
  await expect(
    page.getByText("This browser couldn't load the web app's video tools. Open the video in the Fitifact desktop app.").first(),
  ).toBeVisible({ timeout: 30_000 });
});
