import { expect, test, type Page } from "@playwright/test";
import { open } from "./photos";

declare global {
  interface Window {
    heard: string[];
    sent: string[];
    choose(form: string, files: File[]): void;
  }
}

const REFUSED = "Only JPEG or PNG photos under 2 MB";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    // What a page's own drop area does with a hidden box.
    window.choose = (form, files) => {
      const input = document.querySelector<HTMLInputElement>(`#${form} input`)!;
      const choice = new DataTransfer();
      for (const file of files) choice.items.add(file);
      input.files = choice.files;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    };
  });
  await open(page, "test/pages/form.html");
});

const verdict = (page: Page, form = "fitted") => page.locator(`#${form} output`);
const status = (page: Page) => page.locator("#fitted .fitifact-status");
/** Chooses the small iPhone photo in the marked box. */
const chooseHeic = (page: Page) =>
  page.evaluate(async () => window.choose("fitted", [await window.file("IMG_1.HEIC", "", "display-p3.heic")]));

for (const [what, make, name] of [
  ["an iPhone photo", () => window.file("a.heic", "image/heic", "display-p3.heic"), "a.jpg"],
  ["a 12-megapixel photo", () => window.drawn("b.jpg", "image/jpeg", 4032, 3024), "b.jpg"],
  ["a large screenshot", () => window.drawn("c.png", "image/png", 1920, 1080), "c.jpg"],
] as const) {
  test(`${what} is refused without the attribute and accepted with it`, async ({ page }) => {
    await page.evaluate(`(async () => {
      const file = await (${make})();
      window.choose("plain", [file]);
      window.choose("fitted", [file]);
    })()`);
    await expect(verdict(page, "plain")).toHaveText(REFUSED);
    await expect(verdict(page)).toHaveText(`Accepted ${name}`, { timeout: 20_000 });
    // The page hears about one choice, as from a browser.
    expect(await page.evaluate(() => window.heard)).toEqual([
      "plain input",
      "plain change",
      "fitted input",
      "fitted change",
    ]);
  });
}

test("a file picked by hand goes through, and one that fits stays as it is", async ({ page }) => {
  const box = page.locator("#fitted input");
  await box.setInputFiles({ name: "IMG_1.HEIC", mimeType: "", buffer: await bytesOf(page, "display-p3.heic") });
  await expect(verdict(page)).toHaveText("Accepted IMG_1.jpg");
  await box.setInputFiles({ name: "ok.png", mimeType: "image/png", buffer: await bytesOf(page, "mismatch-png.png") });
  await expect(verdict(page)).toHaveText("Accepted ok.png");
  await expect(status(page)).toBeEmpty();
});

test("shows what changed, and one button switches between both photos", async ({ page }) => {
  await chooseHeic(page);
  await expect(status(page).locator("p")).toHaveText(/^Converted from HEIC to JPEG\. .*Left out any hidden details/);
  await expect(status(page)).toHaveRole("status");
  expect(await status(page).evaluate((box) => box.closest("label"))).toBeNull();

  await page.getByRole("button", { name: "Use the original" }).click();
  await expect(verdict(page)).toHaveText(REFUSED);
  await expect(status(page).locator("p")).toHaveText("This is the original, just as you chose it.");
  const back = page.getByRole("button", { name: "Use the photo that fits" });
  await expect(back).toBeFocused();
  await back.click();
  await expect(verdict(page)).toHaveText("Accepted IMG_1.jpg");
  await expect(status(page).locator("p")).toHaveText(/^Converted from HEIC to JPEG/);
  await expect(page.getByRole("button", { name: "Use the original" })).toBeVisible();
});

test("a photo that can't fit reaches the page as before, with the reason", async ({ page }) => {
  await page.evaluate(async () => window.choose("fitted", [await window.file("a.gif", "image/gif", "animated-gif.gif")]));
  await expect(status(page)).toContainText("several pictures");
  await expect(status(page).getByRole("button")).toHaveCount(0);
  await expect(verdict(page)).toHaveText(REFUSED);
});

test("several photos are handled in one go", async ({ page }) => {
  await page.evaluate(async () =>
    window.choose("fitted", [
      await window.file("one.HEIC", "", "display-p3.heic"),
      await window.file("two.png", "image/png", "mismatch-png.png"),
      await window.file("three.webp", "image/webp", "still-webp.webp"),
    ]),
  );
  await expect(verdict(page)).toHaveText("Accepted one.jpg, two.png, three.jpg");
  await expect(status(page).locator("p")).toHaveText([/^one\.HEIC: Converted/, /^three\.webp: Converted/]);
  await expect(page.getByRole("button", { name: "Use the originals" })).toBeVisible();
});

test("a form sent too early waits for its photo and is sent once", async ({ page }) => {
  const sentAtOnce = await page.evaluate(async () => {
    window.choose("fitted", [await window.file("IMG_1.HEIC", "", "display-p3.heic")]);
    const send = document.querySelector<HTMLButtonElement>("#fitted button")!;
    send.click();
    send.click();
    return [...window.sent];
  });
  expect(sentAtOnce).toEqual([]);
  await expect(verdict(page)).toHaveText("Accepted IMG_1.jpg");
  expect(await page.evaluate(() => window.sent)).toEqual(["fitted now IMG_1.jpg"]);
});

test("a form that waits is sent even if the page takes its box away", async ({ page }) => {
  await page.evaluate(async () => {
    window.choose("fitted", [await window.file("IMG_1.HEIC", "", "display-p3.heic")]);
    document.querySelector<HTMLButtonElement>("#fitted button")!.click();
    document.querySelector("#fitted label")!.remove();
  });
  await expect.poll(() => page.evaluate(() => window.sent)).toEqual(["fitted now"]);
});

test("a reset that the page calls off stops nothing", async ({ page }) => {
  await page.evaluate(async () => {
    const form = document.querySelector<HTMLFormElement>("#fitted")!;
    form.addEventListener("reset", (event) => event.preventDefault());
    window.choose("fitted", [await window.file("IMG_1.HEIC", "", "display-p3.heic")]);
    form.reset();
  });
  await expect(verdict(page)).toHaveText("Accepted IMG_1.jpg");
});

test("choosing again or clearing the form drops the first photo", async ({ page }) => {
  await page.evaluate(async () => {
    window.choose("fitted", [await window.drawn("slow.jpg", "image/jpeg", 4032, 3024)]);
    window.choose("fitted", [await window.file("quick.HEIC", "", "display-p3.heic")]);
  });
  await expect(verdict(page)).toHaveText("Accepted quick.jpg");
  await page.evaluate(async () => {
    window.heard.length = 0;
    window.choose("fitted", [await window.drawn("slow.jpg", "image/jpeg", 4032, 3024)]);
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
  await expect(status(page)).toHaveText("Making the photo fit…");
  await expect(page.locator("#fitted input")).toHaveAttribute("aria-busy", "true");
  await page.evaluate(() => document.querySelector<HTMLFormElement>("#fitted")!.reset());
  await expect(status(page)).toBeEmpty();
  await expect(page.locator("#fitted input")).not.toHaveAttribute("aria-busy");
  await page.waitForTimeout(2_500); // Longer than the photo would have taken.
  expect(await page.evaluate(() => window.heard)).toEqual([]);
  expect(await page.locator("#fitted input").evaluate((input: HTMLInputElement) => input.files!.length)).toBe(0);
});

test("so do a choice at the very same moment and a form cleared right away", async ({ page }) => {
  await page.evaluate(async () => {
    const slow = await window.drawn("slow.jpg", "image/jpeg", 4032, 3024);
    const quick = await window.file("quick.HEIC", "", "display-p3.heic");
    window.choose("fitted", [slow]);
    window.choose("fitted", [quick]);
  });
  await expect(verdict(page)).toHaveText("Accepted quick.jpg");
  await page.evaluate(async () => {
    window.choose("fitted", [await window.drawn("slow.jpg", "image/jpeg", 4032, 3024)]);
    document.querySelector<HTMLFormElement>("#fitted")!.reset();
  });
  await page.waitForTimeout(2_500); // Longer than either slow photo would have taken.
  expect(await page.evaluate(() => window.heard)).toEqual(["fitted input", "fitted change"]);
  expect(await page.locator("#fitted input").evaluate((input: HTMLInputElement) => input.files!.length)).toBe(0);
  await expect(page.locator("#fitted input")).not.toHaveAttribute("aria-busy");
});

test("a page can say no to a change, or show its own message", async ({ page }) => {
  await page.evaluate(() =>
    document.addEventListener("fitifact-plan", (event) => event.preventDefault(), { once: true }),
  );
  await chooseHeic(page);
  await expect(verdict(page)).toHaveText(REFUSED);
  // A slow photo has a message box by now. What counts is that it says nothing.
  await expect(status(page).locator("*")).toHaveCount(0);

  const seen = page.evaluate(
    () =>
      new Promise((resolve) => {
        const form = document.querySelector<HTMLFormElement>("#fitted")!;
        form.addEventListener("fitifact-result", (event) => {
          event.preventDefault();
          resolve(event.detail.files.map(({ original, file, checks }) => [original.name, file.name, checks.length]));
        });
      }),
  );
  await chooseHeic(page);
  expect(await seen).toEqual([["IMG_1.HEIC", "IMG_1.jpg", 2]]);
  await expect(verdict(page)).toHaveText("Accepted IMG_1.jpg");
  await expect(status(page).locator("*")).toHaveCount(0);
});

test("the picker offers every photo, only during the click and only for photos", async ({ page, browserName }) => {
  const accepts = await page.evaluate(async () => {
    const during: string[] = [];
    addEventListener("click", ({ target }) => {
      during.push((target as HTMLInputElement).accept);
      event!.preventDefault(); // Keeps a real picker from opening.
    });
    const [plain, fitted] = document.querySelectorAll<HTMLInputElement>("input[type=file]");
    plain.click();
    fitted.click();
    fitted.click(); // Twice before the page gets a turn, as a label and its box can do.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const after = fitted.accept;
    fitted.setAttribute("capture", "environment"); // Opens a phone's camera, so there is no picker.
    fitted.click();
    fitted.accept = ".pdf";
    fitted.click();
    return [...during, after];
  });
  const own = "image/jpeg,image/png";
  const wide = browserName === "webkit" ? own : expect.stringMatching(/^image\/jpeg,image\/png,(?!.*(?:\*|svg|avif)).*image\/webp.*\.heic/);
  expect(accepts).toEqual([own, wide, wide, own, ".pdf", own]);
});

test("a limit that makes no sense leaves the page as it was, and says so to its developer", async ({ page }) => {
  // Read inside the page, because Playwright doesn't pass on the words of an error in Firefox.
  const errors = await page.evaluateHandle(() => {
    const errors: string[] = [];
    console.error = (error) => errors.push(String(error));
    document.querySelector<HTMLInputElement>("#fitted input")!.dataset.maxBytes = "2MB";
    return errors;
  });
  await chooseHeic(page);
  await expect(verdict(page)).toHaveText(REFUSED);
  expect((await errors.jsonValue()).join()).toContain("maxBytes must be a whole number above zero");
});

test("a second copy of the script changes nothing", async ({ page }) => {
  await page.evaluate(() => import(`${location.origin}/dist/auto.js?again`));
  await chooseHeic(page);
  await expect(verdict(page)).toHaveText("Accepted IMG_1.jpg");
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.heard)).toEqual(["fitted input", "fitted change"]);
});

async function bytesOf(page: Page, name: string) {
  return (await page.request.get(`/fixtures/${name}`)).body();
}
