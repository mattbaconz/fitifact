// Upload boxes made with the libraries that many sites use. Each library first turns a photo down by
// itself. With Fitifact on, it gets one that it takes, both chosen and dropped.
import type { Page } from "@playwright/test";
import path from "node:path";
import { build, type Rollup } from "vite";
import { cardOn, dropOn, expect, photo, press, received, test } from "./extension";

let html = "";

test.beforeAll(async () => {
  const [{ output }] = (await build({
    configFile: false,
    logLevel: "error",
    define: { "process.env.NODE_ENV": '"production"' },
    build: { write: false, lib: { entry: path.resolve("e2e/libraries/page.ts"), formats: ["iife"], name: "libraries" } },
  })) as Rollup.RollupOutput[];
  const script = output.flatMap((file) => (file.type === "chunk" ? file.code : [])).join("\n");
  const styles = output.flatMap((file) => (file.type === "asset" && file.fileName.endsWith(".css") ? String(file.source) : []));
  html = `<!doctype html><title>Library</title><style>${styles.join("\n")}</style><div id="app"></div>
<script>${script.replaceAll("</script", "<\\/script")}</script>`;
});

interface Library {
  /** Opens the part of the page with the upload box in it. */
  open?: (page: Page) => Promise<void>;
  /** What a person clicks to choose a photo, and where they drop one. */
  choose: (page: Page) => Promise<void>;
  zone: string;
}

const LIBRARIES: Record<string, Library> = {
  "react-dropzone": { choose: (page) => page.locator("#zone").click(), zone: "#zone" },
  dropzone: { choose: (page) => page.locator("#zone").click({ position: { x: 6, y: 6 } }), zone: "#zone" },
  filepond: { choose: (page) => page.locator("file-pond").getByRole("button", { name: "browse" }).click(), zone: "file-pond" },
  filepond4: { choose: (page) => page.locator(".filepond--label-action").click(), zone: ".filepond--root" },
  uppy: {
    open: (page) => page.locator("#open").click(),
    choose: (page) => page.locator(".uppy-Dashboard-browse").click(),
    zone: ".uppy-Dashboard-inner",
  },
};

/** Everything here lives at this address, and its `with` says which library it shows. */
const AT = "https://upload.example/";

const refused = (page: Page) => page.evaluate(() => (window as unknown as { refused: string[] }).refused);

for (const [name, { open, choose, zone }] of Object.entries(LIBRARIES)) {
  test(`${name} gets a photo that it takes`, async ({ page, sites, switchOn }) => {
    // Three pages with a whole library each, and two photos to fit.
    test.slow();
    sites.set(AT, { body: html });
    const start = async () => {
      await page.goto(`${AT}?with=${name}`);
      await open?.(page);
    };
    await start();
    const file = await photo(page, "me.jpg", 1600, 1200);
    await dropOn(page, zone, file);
    await expect.poll(() => refused(page), { message: "without Fitifact, the library turns the photo down" }).toHaveLength(1);
    expect(await received(page)).toEqual([]);

    for (const how of ["chosen", "dropped"]) {
      await start();
      await switchOn();
      if (how === "chosen") {
        const choosing = page.waitForEvent("filechooser");
        await choose(page);
        await (await choosing).setFiles(file);
      } else await dropOn(page, zone, file);
      const panel = cardOn(page);
      await expect(panel.getByRole("definition").first()).toHaveText(/^JPEG, at most 500 KB/, { timeout: 30_000 });
      await press(panel, "Fit photo");
      await expect.poll(() => received(page), { message: how, timeout: 60_000 }).toHaveLength(1);
      const [[fitted]] = await received(page);
      expect(fitted).toMatchObject({ name: "me.jpg", type: "image/jpeg", width: 1600 });
      expect(fitted.size).toBeLessThanOrEqual(500_000);
      expect(await refused(page)).toEqual([]);
    }
  });
}

test("a list that took one of two photos gets only the other one again", async ({ page, sites, switchOn }) => {
  sites.set(AT, { body: html });
  await page.goto(`${AT}?with=dropzone`);
  await page.evaluate(() => {
    // Nothing names a limit up front, and the message counts in 1024s, as this library does by default.
    const zone = document.querySelector<HTMLElement & { dropzone: { options: { filesizeBase: number } } }>("#zone")!;
    zone.querySelector(".dz-message")!.textContent = "Drop photos here";
    zone.dropzone.options.filesizeBase = 1024;
  });
  await switchOn();
  const choosing = page.waitForEvent("filechooser");
  await LIBRARIES.dropzone.choose(page);
  await (await choosing).setFiles([await photo(page, "small.jpg", 400, 300), await photo(page, "large.jpg", 1600, 1200)]);
  await press(cardOn(page), "Fit photo");
  await expect(cardOn(page).getByText("Added to the page. Your other photos weren't added again, so check that they are there.")).toBeVisible({ timeout: 60_000 });
  expect((await received(page)).map((files) => files.map(({ name }) => name))).toEqual([["small.jpg"], ["large.jpg"]]);
  expect(await refused(page)).toHaveLength(1);
});
