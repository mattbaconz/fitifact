import { expect, test, type Page } from "@playwright/test";
import { open } from "./photos";

declare global {
  interface Window {
    drag(zone: string, steps: string[], files: File[]): void;
    /** A page's own way to get files out of a drop. */
    read?(event: DragEvent): Promise<File[]>;
  }
}

const show = async (page: Page, options: object = {}) => {
  await page.addInitScript(() => {
    window.drag = (zone, steps, files) => {
      const dataTransfer = new DataTransfer();
      for (const file of files) dataTransfer.items.add(file);
      const target = document.querySelector(`#${zone}`)!;
      for (const step of steps) {
        const init = { bubbles: true, cancelable: true };
        // Not every browser lets a script make a paste that holds files, so this one gets them afterwards.
        target.dispatchEvent(
          step === "paste"
            ? Object.defineProperty(new Event(step, init), "clipboardData", { value: dataTransfer })
            : new DragEvent(step, { ...init, dataTransfer }),
        );
      }
    };
  });
  await open(page, `test/pages/dropzone.html?options=${encodeURIComponent(JSON.stringify(options))}`);
  await expect(page.locator("#fitted input")).toBeAttached();
};
/** These start with a file's path. react-dropzone begins a dropped one with "./" in Chrome, and with "/" in Firefox and Safari. */
const answers = (page: Page, zone = "fitted") => page.locator(`#${zone} li`);

test("a picked iPhone photo is refused by react-dropzone and accepted after changing one import", async ({ page }) => {
  await show(page);
  const buffer = await (await page.request.get("/fixtures/display-p3.heic")).body();
  for (const zone of ["plain", "fitted"]) {
    await page.locator(`#${zone} input`).setInputFiles({ name: "IMG_1.HEIC", mimeType: "image/heic", buffer });
  }
  await expect(answers(page, "plain")).toHaveText("Refused ./IMG_1.HEIC: file-invalid-type. ");
  await expect(answers(page)).toHaveText("Accepted ./IMG_1.jpg. Converted from HEIC to JPEG.");
  expect(await page.evaluate(() => window.heard)).toEqual(["plain", "fitted IMG_1.jpg"]);
});

test("so are a dropped 12-megapixel photo and a pasted screenshot", async ({ page }) => {
  await show(page);
  await page.evaluate(async () => {
    const photo = await window.drawn("beach.jpg", "image/jpeg", 4032, 3024);
    for (const zone of ["plain", "fitted"]) window.drag(zone, ["dragenter", "drop"], [photo]);
  });
  await expect(answers(page, "plain")).toHaveText(/^Refused \.?\/beach\.jpg: file-too-large\./);
  await expect(page.locator("#fitted b")).toHaveText("Working");
  await expect(answers(page)).toHaveText(/^Accepted \.?\/beach\.jpg\. Lowered the quality/, { timeout: 20_000 });
  await expect(page.locator("#fitted b")).toBeEmpty();

  await page.evaluate(async () => {
    const shot = await window.drawn("image.png", "image/png", 1920, 1080);
    for (const zone of ["plain", "fitted"]) window.drag(zone, ["paste"], [shot]);
  });
  await expect(answers(page, "plain")).toHaveText("Refused ./image.png: file-too-large. ");
  await expect(answers(page)).toHaveText(/^Accepted \.\/image\.jpg\. Converted from PNG to JPEG/, { timeout: 20_000 });
});

test("the drop zone says yes while a photo is still being dragged, and no to other files", async ({ page }) => {
  await show(page);
  const states = () => page.locator("i").allTextContents();
  for (const [type, expected] of [
    ["image/heic", ["isDragReject", "isDragAccept"]],
    ["image/jpeg", ["isDragAccept", "isDragAccept"]],
    ["application/pdf", ["isDragReject", "isDragReject"]],
  ] as const) {
    await page.evaluate((type) => {
      for (const zone of ["plain", "fitted"]) window.drag(zone, ["dragenter"], [new File(["1"], "a", { type })]);
    }, type);
    await expect.poll(states, type).toEqual(expected);
    await page.evaluate(() => {
      for (const zone of ["plain", "fitted"]) window.drag(zone, ["dragleave"], [new File(["1"], "a")]);
    });
    await expect.poll(states).toEqual(["", ""]);
  }
});

test("a photo that can't fit gets react-dropzone's own refusal, and the reason is there to show", async ({ page }) => {
  await show(page);
  await page.evaluate(async () => window.drag("fitted", ["drop"], [await window.file("animated-gif.gif", "image/gif")]));
  await expect(answers(page)).toHaveText(/^Refused \.?\/animated-gif\.gif: file-invalid-type\. .*several pictures/);
});

test("newer files replace the ones still being changed", async ({ page }) => {
  await show(page);
  const drop = (pause: number) =>
    page.evaluate(async (pause) => {
      const slow = await window.drawn("slow.jpg", "image/jpeg", 4032, 3024);
      const quick = await window.file("quick.heic", "", "display-p3.heic");
      window.drag("fitted", ["drop"], [slow]);
      if (pause) await new Promise((resolve) => setTimeout(resolve, pause));
      window.drag("fitted", ["drop"], [quick]);
    }, pause);
  await drop(100);
  await expect(answers(page)).toHaveText(/^Accepted \.?\/quick\.jpg/);
  await drop(0);
  await page.waitForTimeout(4_000); // Longer than the slow photos would have taken.
  expect(await page.evaluate(() => window.heard)).toEqual(["fitted quick.jpg", "fitted quick.jpg"]);
});

test("an older choice that was slow to read doesn't stop a newer photo", async ({ page }) => {
  await page.addInitScript(() => {
    window.read = async ({ dataTransfer }) => {
      const files = [...dataTransfer!.files];
      if (files[0]?.name === "old.png") await new Promise((resolve) => setTimeout(resolve, 300));
      return files;
    };
  });
  await show(page);
  await page.evaluate(async () => {
    const newer = await window.drawn("new.jpg", "image/jpeg", 4032, 3024);
    window.drag("fitted", ["drop"], [await window.file("old.png", "image/png", "mismatch-png.png")]);
    window.drag("fitted", ["drop"], [newer]);
  });
  await expect(answers(page)).toHaveText(/^Accepted new\.jpg/, { timeout: 20_000 });
  expect(await page.evaluate(() => window.heard)).toEqual(["fitted new.jpg"]);
});

test("too many photos are refused as that, before any of them is changed", async ({ page }) => {
  const engines: string[] = [];
  page.on("request", (request) => void (request.url().endsWith(".wasm") && engines.push(request.url())));
  await show(page, { maxFiles: 2 });
  const drop = (names: string[]) =>
    page.evaluate(async (names) => {
      const files = names.map((name) => window.file(name, "", "display-p3.heic"));
      window.drag("fitted", ["drop"], await Promise.all(files));
    }, names);
  await drop(["one.heic", "two.heic", "three.heic"]);
  await expect(answers(page)).toHaveText([/^Refused .*too-many-files/, /^Refused .*too-many-files/, /^Refused .*too-many-files/]);
  expect(engines).toEqual([]);
  await drop(["one.heic", "two.heic"]);
  await expect(answers(page)).toHaveText([/^Accepted .*one\.jpg/, /^Accepted .*two\.jpg/]);
});

test("pixel limits are kept, and a photo that can't meet them is refused", async ({ page }) => {
  await show(page, { maxWidth: 4, accept: { "image/*": [] } });
  await page.evaluate(async () => {
    const files = [await window.file("a.webp", "image/webp", "still-webp.webp"), await window.file("animated-gif.gif", "image/gif")];
    window.drag("fitted", ["drop"], files);
  });
  await expect(answers(page)).toHaveText([/^Accepted \.?\/a\.webp\. Resized from .* to 4 ×/, /^Refused .*gif: animated\./]);
});

test("the picker offers every photo during the click only", async ({ page, browserName }) => {
  await show(page);
  const accepts = await page.evaluate(async () => {
    const input = document.querySelector<HTMLInputElement>("#fitted input")!;
    const before = input.accept;
    let during = "";
    input.click = () => {
      input.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      during = input.accept;
    };
    document.querySelector<HTMLElement>("#fitted")!.click();
    await new Promise((resolve) => setTimeout(resolve, 10));
    return { before, during, after: input.accept };
  });
  const own = "image/jpeg,.jpg,.jpeg,image/png";
  const wide = browserName === "webkit" ? own : expect.stringMatching(/^image\/jpeg,\.jpg,\.jpeg,image\/png,(?!.*(?:\*|svg|avif)).*\.heic/);
  expect(accepts).toEqual({ before: own, during: wide, after: own });
});
