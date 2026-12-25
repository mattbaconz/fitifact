import { stat } from "node:fs/promises";
import { card, cardOn, changes, dropOn, expect, fixture, form, photo, PHOTO, press, received, test } from "./extension";

test("a photo that fits reaches the page untouched, and no card shows up", async ({ page, visit, switchOn }) => {
  await visit(form("JPG or PNG, max 2 MB"));
  await switchOn();
  const file = await photo(page, "me.jpg", 400, 300);
  let shown = 0;
  await page.exposeFunction("cardShown", () => shown++);
  await page.evaluate(() => {
    const look = () => {
      const frame = document.querySelector("iframe");
      if (frame && getComputedStyle(frame).visibility === "visible") void (window as unknown as { cardShown(): void }).cardShown();
      requestAnimationFrame(look);
    };
    look();
  });
  await page.locator(PHOTO).setInputFiles(file);
  await expect.poll(() => received(page), { timeout: 30_000 }).toHaveLength(1);
  expect((await received(page))[0]).toEqual([expect.objectContaining({ name: "me.jpg", type: "image/jpeg", width: 400, height: 300 })]);
  expect(await page.evaluate(() => (window as unknown as { events: string[] }).events)).toEqual(["input", "change"]);
  await expect(card(page)).toHaveCount(0);
  expect(shown).toBe(0);
});

test("a photo over the limit waits, gets fitted, and lands in the box", async ({ page, visit, switchOn }) => {
  await visit(form("JPG or PNG, max 500 KB"));
  await switchOn();
  await page.locator(PHOTO).setInputFiles(await photo(page, "me.jpg", 1600, 1200));
  const panel = cardOn(page);
  await expect(panel.getByRole("heading")).toHaveText("Too big for this upload", { timeout: 30_000 });
  await expect(panel.getByRole("definition").first()).toHaveText(/^JPEG or PNG, at most 500 KB/);
  await expect(panel.getByText("“JPG or PNG, max 500 KB”")).toBeVisible();
  await expect(changes(panel)).toHaveText([/^[\d.]+ [KM]B→under 500 KB$/]);
  await expect(panel.getByText("Gets it under 500 KB, by lowering the quality")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Fit photo" })).toBeFocused();
  expect(await received(page), "the page must wait for the answer").toEqual([]);

  await panel.getByRole("button", { name: "Fit photo" }).press("Enter");
  await expect(panel.getByRole("heading")).toHaveText("Fits this upload now", { timeout: 60_000 });
  await expect(panel.getByText("Verified: the new photo matches these rules.")).toBeVisible();
  const [[fitted]] = await received(page);
  expect(fitted).toMatchObject({ name: "me.jpg", type: "image/jpeg", width: 1600, height: 1200 });
  expect(fitted.size).toBeLessThanOrEqual(500_000);
  expect(fitted.size).toBeGreaterThan(400_000);
  expect(await page.evaluate(() => (window as unknown as { events: string[] }).events)).toEqual(["input", "change"]);
  await press(panel, "Done");
  await expect(card(page)).toHaveCount(0);
});

test("the original goes on when the person wants it, and Cancel leaves the box empty", async ({ page, visit, switchOn }) => {
  await visit(form("Max 500 KB"));
  await switchOn();
  const file = await photo(page, "me.jpg", 1600, 1200);
  const panel = cardOn(page);
  await page.locator(PHOTO).setInputFiles(file);
  await press(panel, "Cancel");
  await expect(card(page)).toHaveCount(0);
  expect(await page.locator(PHOTO).evaluate((input: HTMLInputElement) => input.value)).toBe("");
  expect(await received(page)).toEqual([]);

  await page.locator(PHOTO).setInputFiles(file);
  await press(panel, "Use original");
  await expect(card(page)).toHaveCount(0);
  const [[original]] = await received(page);
  expect(original.size).toBeGreaterThan(500_000);
});

test("an iPhone photo can be picked where only JPEG is taken, and arrives as one", async ({ page, visit, switchOn }) => {
  await visit(form("JPG only", 'accept=".jpg,.jpeg"'));
  await switchOn();
  await page.locator(PHOTO).evaluate((input: HTMLInputElement) => input.addEventListener("click", () => Object.assign(window, { offered: input.accept })));
  const choosing = page.waitForEvent("filechooser");
  await page.locator(PHOTO).click();
  const chooser = await choosing;
  const offered = await page.evaluate(() => (window as unknown as { offered: string }).offered.split(","));
  expect(offered).toEqual(expect.arrayContaining([".jpg", ".heic", "image/png"]));
  expect(offered, "an SVG would go through unread").not.toContain("image/*");
  expect(await page.locator(PHOTO).getAttribute("accept"), "the page's own list comes back").toBe(".jpg,.jpeg");
  await chooser.setFiles(fixture("iphone-layout.heic"));
  const panel = cardOn(page);
  await expect(panel.getByRole("heading")).toHaveText("Doesn't fit this upload", { timeout: 30_000 });
  await expect(changes(panel)).toHaveText(["HEIC→JPEG"]);
  await press(panel, "Fit photo");
  await expect.poll(() => received(page), { timeout: 30_000 }).toHaveLength(1);
  const [[fitted]] = await received(page);
  expect(fitted).toMatchObject({ name: "iphone-layout.jpg", type: "image/jpeg" });
  expect(fitted.width).toBeGreaterThan(0);
});

test("a photo of the wrong shape is cropped where the person says", async ({ page, visit, switchOn }) => {
  await visit(form("Your photo must be 600 x 600 pixels, JPG, 20 KB to 200 KB"));
  await switchOn();
  await page.locator(PHOTO).setInputFiles(await photo(page, "wide.jpg", 1600, 900));
  const panel = cardOn(page);
  await expect(panel.getByRole("heading")).toHaveText("Doesn't fit this upload", { timeout: 30_000 });
  const slider = panel.getByRole("slider", { name: "Horizontal crop position" });
  await expect(slider).toBeFocused();
  await expect(slider).toHaveValue("50");
  // The whole question fits a small laptop's window: what is wrong, the photo, and the answers.
  for (const part of [panel.getByRole("heading"), slider, panel.getByRole("button", { name: "Crop and fit" })]) {
    await expect(part).toBeInViewport({ ratio: 1 });
  }
  await expect(changes(panel).first()).toHaveText("1600 × 900→600 × 600 pixels");
  await expect(panel.getByText("Drag to choose what stays. The shaded edges get cut off.")).toBeVisible();
  await slider.fill("100");
  await press(panel, "Crop and fit");
  await expect(panel.getByText("Cut off the shaded edges.")).toBeVisible({ timeout: 60_000 });
  await expect(changes(panel).first()).toHaveText("1600 × 900→600 × 600 pixels");
  await expect.poll(() => received(page), { timeout: 60_000 }).toHaveLength(1);
  const [[fitted]] = await received(page);
  expect(fitted).toMatchObject({ name: "wide.jpg", type: "image/jpeg", width: 600, height: 600 });
  expect(fitted.size).toBeGreaterThanOrEqual(20_000);
  expect(fitted.size).toBeLessThanOrEqual(200_000);
  // The drawing gets redder to the right, so the right end of it has the reddest left edge.
  const red = await page.evaluate(async () => {
    const paint = new OffscreenCanvas(600, 600).getContext("2d")!;
    paint.drawImage(await createImageBitmap((window as unknown as { got: File[][] }).got[0][0]), 0, 0);
    return paint.getImageData(4, 300, 1, 1).data[0];
  });
  expect(red).toBeGreaterThan(85);
});

test("of several photos, only those that need it change, and each keeps its place", async ({ page, visit, switchOn }) => {
  await visit(form("JPG or PNG, max 500 KB", 'accept="image/jpeg,image/png" multiple'));
  await switchOn();
  const small = await photo(page, "two.jpg", 400, 300);
  await page.locator(PHOTO).setInputFiles([await photo(page, "one.jpg", 1600, 1200), small, await photo(page, "three.jpg", 1400, 1400)]);
  const panel = cardOn(page);
  await expect(panel.getByRole("heading")).toHaveText("2 of 3 photos don't fit this upload", { timeout: 30_000 });
  await expect(panel.getByRole("button", { name: "Use originals" })).toBeVisible();
  await press(panel, "Fit 2 photos");
  await expect(panel.getByRole("heading")).toHaveText("These photos fit this upload now", { timeout: 60_000 });
  const [files] = await received(page);
  expect(files.map(({ name, width, height }) => [name, width, height]), "no name on another photo").toEqual([
    ["one.jpg", 1600, 1200],
    ["two.jpg", 400, 300],
    ["three.jpg", 1400, 1400],
  ]);
  for (const { size } of files) expect(size).toBeLessThanOrEqual(500_000);
  expect(files[1].size, "the photo that fits stays as it is").toBe((await stat(small)).size);
});

test("a photo that fits doesn't stand in for the one before it", async ({ page, visit, switchOn }) => {
  await visit(form("JPG or PNG, max 500 KB", "multiple"));
  await switchOn();
  const small = await photo(page, "small.jpg", 400, 300);
  await page.locator(PHOTO).setInputFiles([await photo(page, "large.jpg", 1600, 1200), small]);
  await press(cardOn(page), "Fit photo");
  await expect.poll(() => received(page), { timeout: 60_000 }).toHaveLength(1);
  const [[large, other]] = await received(page);
  expect(large).toMatchObject({ name: "large.jpg", width: 1600, height: 1200 });
  expect(large.size).toBeLessThanOrEqual(500_000);
  expect(other).toMatchObject({ name: "small.jpg", width: 400, size: (await stat(small)).size });
});

test("photos that need a crop are asked about one by one", async ({ page, visit, switchOn }) => {
  await visit(form("600 x 600 pixels", "multiple"));
  await switchOn();
  await page.locator(PHOTO).setInputFiles([await photo(page, "wide.jpg", 1600, 900), await photo(page, "tall.jpg", 900, 1600)]);
  const panel = cardOn(page);
  await expect(panel.getByText("1 of 2")).toBeVisible({ timeout: 30_000 });
  await press(panel, "Crop and fit");
  await expect(panel.getByText("2 of 2")).toBeVisible({ timeout: 60_000 });
  await expect(panel.getByRole("slider", { name: "Vertical crop position" })).toBeVisible();
  await press(panel, "Use original");
  await expect.poll(() => received(page), { timeout: 30_000 }).toHaveLength(1);
  expect((await received(page))[0]).toEqual([
    expect.objectContaining({ name: "wide.jpg", width: 600, height: 600 }),
    expect.objectContaining({ name: "tall.jpg", width: 900, height: 1600 }),
  ]);
});

test("a photo that can't be fitted has a card of its own, so it goes along only when the person says so", async ({ page, visit, switchOn }) => {
  await visit(form("JPG only, max 500 KB", 'accept="image/jpeg" multiple'));
  await switchOn();
  await page
    .locator(PHOTO)
    .setInputFiles([await photo(page, "large.jpg", 1600, 1200), fixture("transparent-png.png"), await photo(page, "other.webp", 400, 300, "image/webp")]);
  const panel = cardOn(page);
  await expect(panel.getByRole("heading")).toHaveText("These 2 photos don't fit this upload", { timeout: 30_000 });
  await press(panel, "Fit 2 photos");
  await expect(panel.getByRole("heading")).toHaveText("Can't fit this photo", { timeout: 60_000 });
  await expect(panel.getByText("2 of 2")).toBeVisible();
  await expect(panel.getByText("transparent-png.png")).toBeVisible();
  expect(await received(page), "nothing goes anywhere before the last answer").toEqual([]);
  await press(panel, "Use original");
  await expect.poll(() => received(page)).toHaveLength(1);
  expect((await received(page))[0].map(({ name, type }) => [name, type])).toEqual([
    ["large.jpg", "image/jpeg"],
    ["transparent-png.png", "image/png"],
    ["other.jpg", "image/jpeg"],
  ]);
});

test("a photo with the wrong ending gets another name and nothing else", async ({ page, visit, switchOn }) => {
  await visit(form("", 'accept=".jpg"'));
  await switchOn();
  const file = await photo(page, "me.jpeg", 400, 300);
  await page.locator(PHOTO).setInputFiles(file);
  const panel = cardOn(page);
  await expect(panel.getByText("It already is JPEG, so only its name changes.")).toBeVisible({ timeout: 30_000 });
  await expect(changes(panel)).toHaveText(["me.jpeg→me.jpg"]);
  await expect(panel.getByText("The list of file types in this upload box")).toBeVisible();
  await press(panel, "Rename photo");
  await expect(panel.getByText("Renamed. It already was JPEG.")).toBeVisible();
  const [[renamed]] = await received(page);
  expect(renamed).toMatchObject({ name: "me.jpg", type: "image/jpeg", size: (await stat(file)).size });
});

test("a photo that can't be made to fit says why, and the original is the only one to send", async ({ page, visit, switchOn }) => {
  await visit(form("JPG, 100 KB to 500 KB"));
  await switchOn();
  await page.locator(PHOTO).setInputFiles(await photo(page, "tiny.jpg", 160, 120));
  const panel = cardOn(page);
  await expect(panel.getByRole("heading")).toHaveText("Can't fit this photo", { timeout: 30_000 });
  await expect(panel.getByText(/minimum size, and Fitifact does not pad files\./)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Fit photo" })).toBeHidden();
  await press(panel, "Use original");
  await expect.poll(() => received(page)).toHaveLength(1);
  expect((await received(page))[0]).toEqual([expect.objectContaining({ name: "tiny.jpg", width: 160 })]);
});

test("an animation loses its other frames only when the person agrees", async ({ page, visit, switchOn }) => {
  await visit(form("JPG only", 'accept="image/jpeg"'));
  await switchOn();
  await page.locator(PHOTO).setInputFiles(fixture("animated-gif.gif"));
  const panel = cardOn(page);
  await expect(panel.getByText("Keeps only the first frame or page. The others are left out.")).toBeVisible({ timeout: 30_000 });
  await expect(changes(panel)).toHaveText(["GIF→JPEG"]);
  await press(panel, "Keep only the first frame");
  await expect.poll(() => received(page), { timeout: 30_000 }).toHaveLength(1);
  expect((await received(page))[0]).toEqual([expect.objectContaining({ name: "animated-gif.jpg", type: "image/jpeg" })]);
});

test("where a page says nothing, the person can say what it takes", async ({ page, visit, toolbar }) => {
  await visit(form("A nice one, please.", ""));
  const popup = await toolbar();
  await popup.waitFor("The page doesn't say what it takes.");
  await popup.click("Set the rule");
  const panel = cardOn(page);
  const words = panel.getByRole("textbox", { name: "What the upload takes" });
  await expect(panel.getByRole("heading")).toHaveText("What does this upload take?");
  await expect(words).toBeFocused();
  await words.fill("something nice");
  await words.press("Enter");
  await expect(panel.getByText(/^Fitifact couldn't read a rule in that\./)).toBeVisible();
  await words.fill("JPG, max 500 KB");
  await words.press("Enter");
  await expect(panel.getByRole("heading")).toHaveText("Got it");
  await press(panel, "Done");
  await expect(card(page)).toHaveCount(0);

  const file = await photo(page, "me.jpg", 1600, 1200);
  await page.locator(PHOTO).setInputFiles(file);
  await expect(panel.getByRole("heading")).toHaveText("Too big for this upload", { timeout: 30_000 });
  await expect(panel.getByRole("definition").nth(1)).toHaveText("you");
  // The rule was wrong after all. With a better one the photo fits, so it goes on as it is.
  await press(panel, "Edit the rule");
  await expect(words).toHaveValue("JPEG, at most 500 KB");
  await words.fill("JPG, max 5 MB");
  await press(panel, "Use this rule");
  await expect.poll(() => received(page), { timeout: 30_000 }).toHaveLength(1);
  expect((await received(page))[0][0].size).toBe((await stat(file)).size);
  const again = await toolbar();
  const text = await again.waitFor("Set by you");
  expect(text).toContain("Takes JPEG, at most 5 MB");
  expect(text).toContain("Change the rule");
});

test("the toolbar fits a photo that is in the box already, and switches off again", async ({ page, visit, toolbar }) => {
  await visit(form("JPG or PNG, max 500 KB"));
  const file = await photo(page, "me.jpg", 1600, 1200);
  await page.locator(PHOTO).setInputFiles(file);
  await expect.poll(() => received(page), { message: "off until the person switches it on" }).toHaveLength(1);
  const popup = await toolbar();
  const text = await popup.waitFor("Takes JPEG or PNG, at most 500 KB");
  expect(text).toContain("Profile photo");
  expect(text).toContain("“JPG or PNG, max 500 KB”");
  await popup.click("Fit me.jpg");
  const panel = cardOn(page);
  await expect(panel.getByRole("heading")).toHaveText("Too big for this upload", { timeout: 30_000 });
  await expect(panel.getByRole("button", { name: "Leave it" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Use original" })).toBeHidden();
  await press(panel, "Fit photo");
  await expect.poll(() => received(page), { timeout: 60_000 }).toHaveLength(2);
  expect((await received(page))[1][0].size).toBeLessThanOrEqual(500_000);

  const again = await toolbar();
  await again.waitFor("On for this page");
  await again.click("Check photos on this page");
  await again.waitFor("Off for this page");
  await again.close();
  await page.locator(PHOTO).setInputFiles(file);
  await expect.poll(() => received(page)).toHaveLength(3);
  expect((await received(page))[2][0].size).toBe((await stat(file)).size);
});

/** A page that says nothing up front, and turns down what is over 500 KB. */
const picky = (complaint: string, rule = "") => `${form(rule, 'accept="image/*"')}
<p id="error" role="alert"></p>
<script>
  input.addEventListener("change", () => {
    const large = input.files[0]?.size > 500000;
    document.getElementById("error").textContent = large ? ${JSON.stringify(complaint)} : "";
    if (large) input.value = "";
  });
</script>`;

test("when a page turns a photo down and names its limit, Fitifact offers one that fits", async ({ page, visit, switchOn }) => {
  await visit(picky("Your file must be smaller than 500 KB."));
  await switchOn();
  await page.locator(PHOTO).setInputFiles(await photo(page, "me.jpg", 1600, 1200));
  const panel = cardOn(page);
  await expect(panel.getByRole("heading")).toHaveText("The page turned this photo down", { timeout: 30_000 });
  await expect(panel.getByText("“Your file must be smaller than 500 KB.”")).toBeVisible();
  await expect(card(page), "a card that nobody asked for leaves the keyboard alone").not.toBeFocused();
  await press(panel, "Fit photo");
  await expect.poll(() => received(page), { timeout: 60_000 }).toHaveLength(2);
  expect((await received(page))[1][0].size).toBeLessThanOrEqual(500_000);
  await expect(page.locator("#error")).toBeEmpty();
  expect(await page.locator(PHOTO).evaluate((input: HTMLInputElement) => input.files!.length)).toBe(1);
});

test("when a page only says that a photo is too large, the guess is called one", async ({ page, visit, switchOn }) => {
  await visit(picky("Upload failed: this file is too large", "JPG or PNG"));
  await switchOn();
  await page.locator(PHOTO).setInputFiles(await photo(page, "me.jpg", 1600, 1200));
  const panel = cardOn(page);
  await expect(panel.getByText("It doesn't say what it takes instead. This is a guess, so change it if you know better.")).toBeVisible({ timeout: 30_000 });
  const words = panel.getByRole("textbox", { name: "What the upload takes" });
  await expect(words, "the guess adds to what the page did say").toHaveValue(/^JPEG or PNG, at most [\d.]+ (?:MB|KB)$/);
  await words.fill("max 500 KB");
  await press(panel, "Use this rule");
  await press(panel, "Fit photo");
  await expect.poll(() => received(page), { timeout: 60_000 }).toHaveLength(2);
  expect((await received(page))[1][0].size).toBeLessThanOrEqual(500_000);
});

test("when a page turns one of several photos down, the others stay as they were fitted", async ({ page, visit, switchOn }) => {
  await visit(`${form("JPG or PNG, max 1 MB", "multiple")}
<p id="error" role="alert"></p>
<script>
  input.addEventListener("change", () => {
    const large = [...input.files].some(({ size }) => size > 500000);
    document.getElementById("error").textContent = large ? "Each photo must be smaller than 500 KB." : "";
  });
</script>`);
  await switchOn();
  await page.locator(PHOTO).setInputFiles([await photo(page, "one.webp", 400, 300, "image/webp"), await photo(page, "two.jpg", 2000, 1500)]);
  const panel = cardOn(page).last();
  await press(panel, "Fit 2 photos");
  await expect(panel.getByRole("heading")).toHaveText("The page turned this photo down", { timeout: 60_000 });
  await press(panel, "Fit photo");
  await expect.poll(() => received(page), { timeout: 60_000 }).toHaveLength(2);
  const [[one, two], again] = await received(page);
  expect(one).toMatchObject({ name: "one.jpg", type: "image/jpeg", width: 400 });
  expect(two).toMatchObject({ name: "two.jpg", width: 2000 });
  expect(two.size).toBeGreaterThan(500_000);
  expect(again).toEqual([one, expect.objectContaining({ name: "two.jpg", type: "image/jpeg", width: 2000 })]);
  expect(again[1].size).toBeLessThanOrEqual(500_000);
});

test("one photo that the person leaves as it is doesn't end the question about the next", async ({ page, visit, switchOn }) => {
  await visit(`${form("", 'accept="image/*" multiple')}
<p id="error" role="alert"></p>
<script>
  input.addEventListener("change", () => {
    document.getElementById("error").textContent = got.length === 1 ? "Photos must be 600 x 600 pixels." : "";
  });
</script>`);
  await switchOn();
  await page.locator(PHOTO).setInputFiles([await photo(page, "wide.jpg", 1600, 900), await photo(page, "tall.jpg", 900, 1600)]);
  const panel = cardOn(page);
  await expect(panel.getByText("1 of 2")).toBeVisible({ timeout: 30_000 });
  await press(panel, "Leave it");
  await expect(panel.getByText("2 of 2")).toBeVisible();
  await press(panel, "Crop and fit");
  await expect.poll(() => received(page), { timeout: 60_000 }).toHaveLength(2);
  expect((await received(page))[1].map(({ name, width, height }) => [name, width, height])).toEqual([
    ["wide.jpg", 1600, 900],
    ["tall.jpg", 600, 600],
  ]);
});

for (const [as, own, limit] of [
  ["numbers", "Image is too large (1600x1200).", "Maximum dimensions are 800x800."],
  // phpBB's own words.
  ["words", "The submitted avatar is 1600 pixels wide and 1200 pixels high.", "Avatars must be at least 20 pixels wide and 20 pixels high, but no larger than 800 pixels wide and 800 pixels high."],
]) {
  test(`a page that names the photo's own size next to its limit, in ${as}`, async ({ page, visit, switchOn }) => {
    await visit(picky(`${own} ${limit}`));
    await switchOn();
    await page.locator(PHOTO).setInputFiles(await photo(page, "me.jpg", 1600, 1200));
    const panel = cardOn(page);
    await expect(panel.getByRole("definition").first()).toHaveText(/at most 800 × 800 pixels/, { timeout: 30_000 });
    await expect(panel.getByText(`“${limit}”`)).toBeVisible();
    await press(panel, "Fit photo");
    await expect.poll(() => received(page), { timeout: 60_000 }).toHaveLength(2);
    expect((await received(page))[1]).toEqual([expect.objectContaining({ width: 800, height: 600 })]);
  });
}

test("a page that says it took the photo gets no card for that", async ({ page, visit, switchOn }) => {
  await visit(`${form("", 'accept="image/*"')}<div id="toasts"></div>
<script>
  input.addEventListener("change", () => {
    // The second one is Drupal's, which doesn't turn a large picture down.
    document.getElementById("toasts").innerHTML = \`<div class="toast">Photo saved, 400 x 400 pixels</div>
      <div class="messages">The image was resized to fit within the maximum allowed dimensions of 800x800 pixels.</div>\`;
  });
</script>`);
  await switchOn();
  await page.locator(PHOTO).setInputFiles(await photo(page, "me.jpg", 1600, 1200));
  await expect(page.getByText("Photo saved")).toBeVisible();
  // It looks into what the page says after 700 ms.
  await page.waitForTimeout(2000);
  await expect(card(page)).toHaveCount(0);
});

test("when the page takes the card away, the same photo can be picked again", async ({ page, visit, switchOn }) => {
  await visit(form("Max 500 KB"));
  await switchOn();
  await page.locator(PHOTO).setInputFiles(await photo(page, "me.jpg", 1600, 1200));
  await expect(cardOn(page).getByRole("heading")).toHaveText("Too big for this upload", { timeout: 30_000 });
  await card(page).evaluate((frame) => frame.remove());
  // A box that still held the photo would hear of no change.
  await expect.poll(() => page.locator(PHOTO).evaluate((input: HTMLInputElement) => input.value)).toBe("");
  expect(await received(page)).toEqual([]);
});

const ZONE = `<!doctype html><title>Drop</title>
<div id="zone" style="width:320px;padding:40px;border:1px dashed">Drop your photo here<br>JPG, max 500 KB</div>
<script>
  window.got = [];
  const zone = document.getElementById("zone");
  zone.addEventListener("dragover", (event) => event.preventDefault());
  zone.addEventListener("drop", (event) => { event.preventDefault(); got.push([...event.dataTransfer.files]); });
</script>`;

test("a dropped photo waits, gets fitted, and is dropped again", async ({ page, visit, toolbar }) => {
  await visit(ZONE);
  const popup = await toolbar();
  await popup.waitFor("No upload box here yet.");
  await popup.close();
  await dropOn(page, "#zone", await photo(page, "me.jpg", 1600, 1200));
  const panel = cardOn(page);
  await expect(panel.getByRole("heading")).toHaveText("Too big for this upload", { timeout: 30_000 });
  expect(await received(page)).toEqual([]);
  await press(panel, "Fit photo");
  await expect.poll(() => received(page), { timeout: 60_000 }).toHaveLength(1);
  const [[dropped]] = await received(page);
  expect(dropped).toMatchObject({ name: "me.jpg", type: "image/jpeg", width: 1600 });
  expect(dropped.size).toBeLessThanOrEqual(500_000);
});

test("photos dropped one after the other all reach the page, and a folder goes straight there", async ({ page, visit, switchOn }) => {
  await visit(ZONE);
  await switchOn();
  const names = async () => (await received(page)).map((files) => files.map(({ name }) => name));
  const one = await photo(page, "one.jpg", 1600, 1200);
  await dropOn(page, "#zone", fixture("."), one);
  await expect.poll(names).toEqual([["image", "one.jpg"]]);
  await expect(card(page)).toHaveCount(0);

  const panel = cardOn(page).last();
  await dropOn(page, "#zone", one);
  await expect(panel.getByText("one.jpg")).toBeVisible({ timeout: 30_000 });
  await dropOn(page, "#zone", await photo(page, "two.jpg", 1400, 1400));
  await press(panel, "Use original");
  await expect(panel.getByText("two.jpg")).toBeVisible({ timeout: 30_000 });
  await press(panel, "Use original");
  await expect.poll(names).toEqual([["image", "one.jpg"], ["one.jpg"], ["two.jpg"]]);
});

test("a drop is judged by the words around it, not by those around the last click", async ({ page, visit, switchOn }) => {
  await visit(`<!doctype html><title>Documents</title>
<section><h2>Passport photo</h2><label id="passport">Choose a photo <input type="file" accept="image/jpeg" hidden></label><p>JPG only, max 100 KB</p></section>
<section id="zone" style="border:1px dashed;padding:40px"><h2>Other documents</h2><p>Drop files here</p><input id="files" type="file" multiple></section>
<script>
  window.got = [];
  const zone = document.getElementById("zone");
  const files = document.getElementById("files");
  zone.addEventListener("dragover", (event) => event.preventDefault());
  zone.addEventListener("drop", (event) => {
    event.preventDefault();
    files.files = event.dataTransfer.files;
    files.dispatchEvent(new Event("change", { bubbles: true }));
  });
  files.addEventListener("change", () => got.push([...files.files]));
</script>`);
  await switchOn();
  const choosing = page.waitForEvent("filechooser");
  await page.locator("#passport").click();
  await choosing;
  const file = await photo(page, "me.jpg", 1600, 1200);
  await dropOn(page, "#zone", file);
  await expect.poll(() => received(page)).toHaveLength(1);
  expect((await received(page))[0][0].size).toBe((await stat(file)).size);
  await expect(card(page)).toHaveCount(0);
});

test("a photo dropped right on a file input lands in it", async ({ page, visit, switchOn }) => {
  await visit(form("JPG or PNG, max 500 KB"));
  await switchOn();
  await dropOn(page, PHOTO, await photo(page, "me.jpg", 1600, 1200));
  await press(cardOn(page), "Fit photo");
  await expect.poll(() => received(page), { timeout: 60_000 }).toHaveLength(1);
  expect((await received(page))[0][0].size).toBeLessThanOrEqual(500_000);
  expect(await page.locator(PHOTO).evaluate((input: HTMLInputElement) => input.files!.length)).toBe(1);
});
