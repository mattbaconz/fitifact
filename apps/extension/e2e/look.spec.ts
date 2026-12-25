import { card, cardOn, expect, form, photo, PHOTO, press, received, test } from "./extension";

test("the crop follows the pointer and the arrow keys, and up is toward the photo's top", async ({ page, visit, switchOn }) => {
  await visit(form("Your photo must be 600 x 600 pixels, JPG, 20 KB to 200 KB"));
  await switchOn();
  await page.locator(PHOTO).setInputFiles(await photo(page, "tall.jpg", 900, 1600));
  const panel = cardOn(page);
  const slider = panel.getByRole("slider", { name: "Vertical crop position" });
  await expect(slider).toBeFocused({ timeout: 30_000 });
  await slider.press("ArrowUp");
  expect(Number(await slider.inputValue())).toBeLessThan(50);
  await slider.press("ArrowDown");
  await expect(slider).toHaveValue("50");
  const { x, y, width, height } = (await slider.boundingBox())!;
  await expect(async () => {
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2, y - 20, { steps: 8 });
    await page.mouse.up();
    await expect(slider).toHaveValue("0", { timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  await press(panel, "Crop and fit");
  await expect.poll(() => received(page), { timeout: 60_000 }).toHaveLength(1);
  // The drawing gets greener toward its bottom, so its top has the least green.
  const green = await page.evaluate(async () => {
    const paint = new OffscreenCanvas(600, 600).getContext("2d")!;
    paint.drawImage(await createImageBitmap((window as unknown as { got: File[][] }).got[0][0]), 0, 0);
    return paint.getImageData(300, 4, 1, 1).data[1];
  });
  expect(green).toBeLessThan(50);
});

test("on a phone-sized window nothing sticks out, and no button covers a warning", async ({ page, visit, switchOn }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await visit(form("Your photo must be 600 x 600 pixels, JPG, 20 KB to 200 KB"));
  await switchOn();
  await page.locator(PHOTO).setInputFiles(await photo(page, "wide.jpg", 1600, 900));
  const panel = cardOn(page);
  await expect(panel.getByRole("button", { name: "Crop and fit" })).toBeInViewport({ ratio: 1, timeout: 30_000 });
  const outside = () =>
    panel.locator("#sheet").evaluate((sheet) => {
      const words = document.createRange();
      return [...sheet.querySelectorAll("*")].filter((part) => {
        words.selectNodeContents(part);
        return Math.max(words.getBoundingClientRect().right, part.getBoundingClientRect().right) > innerWidth;
      }).length;
    });
  expect(await outside()).toBe(0);
  await press(panel, "Edit the rule");
  await panel.getByRole("textbox", { name: "What the upload takes" }).fill("something nice, please");
  await press(panel, "Use this rule");
  const warning = panel.getByText(/^Fitifact couldn't read a rule in that\./);
  await expect(warning).toBeInViewport({ ratio: 1 });
  expect(await outside()).toBe(0);
  const [words, button] = await Promise.all([warning.boundingBox(), panel.getByRole("button", { name: "Use this rule" }).boundingBox()]);
  expect(words!.y + words!.height).toBeLessThanOrEqual(button!.y);
});

test("the file's name keeps its place while the card changes", async ({ page, visit, switchOn }) => {
  await visit(form("JPG or PNG, max 2 MB"));
  await switchOn();
  await page.locator(PHOTO).setInputFiles(await photo(page, "big.jpg", 4000, 3000));
  const panel = cardOn(page);
  await expect(panel.getByRole("heading")).toHaveText("Too big for this upload", { timeout: 30_000 });
  await panel.locator("#name").evaluate((name) => {
    const places = ((window as unknown as { places: Set<number> }).places = new Set());
    const look = () => {
      places.add(Math.round(name.getBoundingClientRect().top));
      requestAnimationFrame(look);
    };
    look();
  });
  await press(panel, "Fit photo");
  await expect(panel.getByRole("heading")).toHaveText("Fits this upload now", { timeout: 60_000 });
  await page.waitForTimeout(400);
  expect(await panel.locator("#name").evaluate(() => [...(window as unknown as { places: Set<number> }).places])).toHaveLength(1);
});

test("the light stands still for someone who wants less motion", async ({ page, visit, switchOn }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await visit(form("JPG or PNG, max 500 KB"));
  await switchOn();
  await page.locator(PHOTO).setInputFiles(await photo(page, "me.jpg", 1600, 1200));
  await expect(cardOn(page).getByRole("button", { name: "Fit photo" })).toBeVisible({ timeout: 30_000 });
  await expect(async () => {
    const before = await card(page).screenshot();
    await page.waitForTimeout(500);
    expect(before.equals(await card(page).screenshot())).toBe(true);
  }).toPass({ timeout: 30_000 });
});

test("the page can't tell a photo's colors from what it sees of the card", async ({ page, visit, switchOn }) => {
  await visit(form("JPG or PNG, max 500 KB"));
  await switchOn();
  const frames: string[] = [];
  for (const blue of [0, 200]) {
    await page.locator(PHOTO).setInputFiles(await photo(page, "me.jpg", 1600, 1200, "image/jpeg", blue));
    const panel = cardOn(page);
    await press(panel, "Fit photo");
    await expect(panel.getByRole("heading")).toHaveText("Fits this upload now", { timeout: 60_000 });
    // The card's own light goes past its edge once the photo fits.
    await expect(card(page)).toHaveAttribute("style", /90px/);
    frames.push((await card(page).getAttribute("style"))!);
    await press(panel, "Done");
    await expect(card(page)).toHaveCount(0);
  }
  expect(frames[1]).toBe(frames[0]);
});

test("the popup keeps a long file name inside, and its switch says whether it is on", async ({ page, visit, toolbar }) => {
  const name = `${"a-very-long-name-".repeat(5)}.jpg`;
  await visit(form("JPG or PNG, max 500 KB"));
  await page.locator(PHOTO).setInputFiles(await photo(page, name, 1600, 1200));
  await expect.poll(() => received(page)).toHaveLength(1);
  const popup = await toolbar();
  await popup.waitFor(`Fit ${name}`);
  const look = "[document.documentElement.scrollWidth <= innerWidth, document.querySelector('[role=switch]').ariaChecked]";
  expect(await popup.evaluate(look)).toEqual([true, "true"]);
  await popup.click("Check photos on this page");
  await popup.waitFor("Off for this page");
  expect(await popup.evaluate(look)).toEqual([true, "false"]);
});
