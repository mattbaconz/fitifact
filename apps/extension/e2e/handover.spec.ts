// How a file gets to the page once the person has answered: once, into the box that they chose, and
// never into another one. Pages change around their boxes while a card asks, and the card must not
// say that a file arrived when it may not have.
import type { Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { card, cardOn, dist, dropOn, expect, form, photo, PHOTO, press, received, test } from "./extension";

const names = async (page: Page) => (await received(page)).map((files) => files.map(({ name }) => name));

/** What the box holds now, which is what its form would send. */
const held = (page: Page) => page.locator(PHOTO).evaluate((input: HTMLInputElement) => [...input.files!].map(({ name }) => name));

/** Picks a file the way a person does, with a click on the box. */
async function pick(page: Page, selector: string, ...files: string[]) {
  const choosing = page.waitForEvent("filechooser");
  await page.locator(selector).click();
  await (await choosing).setFiles(files);
}

test("a drop on a cover that is gone by the answer reaches the page, and no other box", async ({ page, visit, switchOn }) => {
  await visit(`<!doctype html><title>Chat</title>
<label>Profile picture <input id="profile" type="file" accept="image/*"></label>
<div id="talk" style="height:300px">Drag photos anywhere to send them.</div>
<script>
  window.got = [];
  window.pictures = [];
  profile.addEventListener("change", () => pictures.push(profile.files[0].name));
  const cover = document.createElement("div");
  cover.style.cssText = "position:fixed;inset:0;background:#fffc";
  cover.innerHTML = "<p>Drop your photos here<br>JPG or PNG, up to 500 KB</p>";
  addEventListener("dragover", (event) => {
    event.preventDefault();
    if (!cover.isConnected) document.body.append(cover);
  });
  // It never hears of a drop that Fitifact holds, so it takes its cover away by itself.
  new MutationObserver(() => cover.remove()).observe(document.documentElement, { childList: true });
  addEventListener("drop", (event) => {
    event.preventDefault();
    got.push([...event.dataTransfer.files]);
    cover.remove();
  });
</script>`);
  await switchOn();
  await dropOn(page, "#talk", await photo(page, "small.jpg", 400, 300));
  await expect.poll(() => names(page), { timeout: 30_000 }).toEqual([["small.jpg"]]);
  await dropOn(page, "#talk", await photo(page, "large.jpg", 1600, 1200));
  const panel = cardOn(page).last();
  await press(panel, "Fit photo");
  await expect(panel.getByText("Added to the page.")).toBeVisible({ timeout: 60_000 });
  const [, [large]] = await received(page);
  expect(large).toMatchObject({ name: "large.jpg", width: 1600 });
  expect(large.size).toBeLessThanOrEqual(500_000);
  expect(await page.evaluate(() => (window as unknown as { pictures: string[] }).pictures)).toEqual([]);
});

/** Two boxes with nothing to tell them apart. Each choice draws both again, and one with an error has no box. */
const SLOTS = `<!doctype html><title>Documents</title><div id="slots"></div>
<script>
  window.got = [];
  window.into = [];
  const draw = (wrong) => {
    slots.innerHTML = ["Front", "Back"]
      .map((name) => "<section id=" + name + "><h2>" + name + "</h2>" + (name === wrong
        ? '<p class="error">File is too large. Maximum size is 500 KB.</p>'
        : '<label>Choose a photo <input type="file" accept="image/*"></label>') + "</section>")
      .join("");
  };
  draw();
  document.addEventListener("change", ({ target }) => {
    const { id } = target.closest("section");
    into.push(id);
    got.push([...target.files]);
    draw(target.files[0].size > 500000 ? id : undefined);
  });
</script>`;

test("a photo whose box is gone doesn't land in the one next to it, and can be downloaded", async ({ page, visit, switchOn }) => {
  await visit(SLOTS);
  await switchOn();
  await page.locator("#Front input").setInputFiles(await photo(page, "front.jpg", 1600, 1200));
  const panel = cardOn(page);
  await expect(panel.getByRole("heading")).toHaveText("The page turned this photo down", { timeout: 30_000 });
  await press(panel, "Fit photo");
  await expect(panel.getByRole("heading")).toHaveText("Fits this upload now", { timeout: 60_000 });
  await expect(panel.getByText("The page may not have it. Download it and add it again.")).toBeVisible();
  await expect(panel.getByRole("link", { name: "Download front.jpg" })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { into: string[] }).into)).toEqual(["Front"]);
  expect(await page.locator("#Back input").evaluate((input: HTMLInputElement) => input.files!.length)).toBe(0);
});

test("a box that the page swaps for a new one with every choice gets the photo, and the card says so", async ({ page, visit, switchOn }) => {
  await visit(`<!doctype html><title>Swap</title><div id="box"></div><p id="error" role="alert"></p>
<script>
  window.got = [];
  const draw = () => { box.innerHTML = '<label>Photo <input type="file" accept="image/*"></label>'; };
  draw();
  box.addEventListener("change", ({ target }) => {
    const [file] = target.files;
    got.push([file]);
    error.textContent = file.size > 500000 ? "File is too large. Maximum size is 500 KB." : "";
    draw();
  });
</script>`);
  await switchOn();
  await page.locator("input").setInputFiles(await photo(page, "me.jpg", 1600, 1200));
  const panel = cardOn(page);
  await press(panel, "Fit photo");
  await expect(panel.getByText("Added to the page.")).toBeVisible({ timeout: 60_000 });
  const [, [fitted]] = await received(page);
  expect(fitted.size).toBeLessThanOrEqual(500_000);
});

test("when the box is gone, the card says that the page may not have the original either", async ({ page, visit, switchOn }) => {
  await visit(form("Max 500 KB"));
  await switchOn();
  await page.locator(PHOTO).setInputFiles(await photo(page, "me.jpg", 1600, 1200));
  const panel = cardOn(page);
  await expect(panel.getByRole("button", { name: "Use original" })).toBeVisible({ timeout: 30_000 });
  await page.locator(PHOTO).evaluate((input) => input.remove());
  await press(panel, "Use original");
  await expect(panel.getByRole("heading")).toHaveText("The page may not have your file");
  await press(panel, "Done");
  await expect(card(page)).toHaveCount(0);
});

test("a new choice takes the place of a photo that still waits, also when it is no photo", async ({ page, visit, switchOn }) => {
  await visit(form("JPG, PNG, or TXT, max 500 KB", 'accept=".jpg,.png,.txt"'));
  await switchOn();
  await page.locator(PHOTO).setInputFiles(await photo(page, "me.jpg", 1600, 1200));
  await expect(cardOn(page).getByRole("button", { name: "Fit photo" })).toBeVisible({ timeout: 30_000 });
  const notes = test.info().outputPath("notes.txt");
  await writeFile(notes, "No photo at all");
  await page.locator(PHOTO).setInputFiles(notes);
  await expect(card(page)).toHaveCount(0);
  expect(await names(page)).toEqual([["notes.txt"]]);
  expect(await held(page)).toEqual(["notes.txt"]);
});

test("a card that comes up under the pointer doesn't take a click that was meant for the page", async ({ page, visit, switchOn }) => {
  await visit(`${form("Max 500 KB")}
<script>
  new MutationObserver((changes) => {
    const shown = changes.find(({ target }) => target.style.visibility === "visible");
    if (shown) window.first ??= getComputedStyle(shown.target).pointerEvents;
  }).observe(document.documentElement, { subtree: true, attributeFilter: ["style"] });
</script>`);
  await switchOn();
  await page.locator(PHOTO).setInputFiles(await photo(page, "me.jpg", 1600, 1200));
  // It does take this one, which comes later.
  await press(cardOn(page), "Use original");
  await expect(card(page)).toHaveCount(0);
  expect(await names(page)).toEqual([["me.jpg"]]);
  expect(await page.evaluate(() => (window as unknown as { first: string }).first)).toBe("none");
});

for (const [how, add] of [
  ["picks a photo and goes on to another field", async (page: Page, file: string) => {
    await page.locator(PHOTO).setInputFiles(file);
    await page.locator("#caption").focus();
  }],
  ["drops a photo and types on where they were", async (page: Page, file: string) => {
    await page.locator("#caption").focus();
    await dropOn(page, PHOTO, file);
  }],
] as const) {
  test(`the card leaves the keyboard to someone who ${how}`, async ({ page, visit, switchOn }) => {
    await visit(`${form("Max 500 KB")}<input id="caption">`);
    await switchOn();
    await add(page, await photo(page, "me.jpg", 1600, 1200));
    await page.keyboard.type("At the");
    await expect(card(page)).toBeVisible({ timeout: 30_000 });
    await page.keyboard.type(" beach with Sam");
    await expect(page.locator("#caption")).toHaveValue("At the beach with Sam");
    await expect(cardOn(page).getByRole("heading")).toHaveText("Too big for this upload");
    expect(await names(page)).toEqual([]);
  });
}

test("the toolbar doesn't ask a second time about a photo that waits", async ({ page, visit, toolbar, switchOn }) => {
  await visit(form("JPG or PNG, max 500 KB"));
  await switchOn();
  await page.locator(PHOTO).setInputFiles(await photo(page, "me.jpg", 1600, 1200));
  const panel = cardOn(page);
  await expect(panel.getByRole("button", { name: "Use original" })).toBeVisible({ timeout: 30_000 });
  const popup = await toolbar();
  await popup.waitFor("Fit me.jpg");
  await popup.click("Fit me.jpg");
  // Time enough for another card to come up.
  await page.waitForTimeout(1500);
  await expect(card(page)).toHaveCount(1);
  await press(panel, "Use original");
  await expect(card(page)).toHaveCount(0);
  expect(await names(page)).toEqual([["me.jpg"]]);
});

test("a drop zone that only reads entries, as for folders, gets the photo too", async ({ page, visit, switchOn }) => {
  await visit(`<!doctype html><title>Entries</title>
<div id="zone" style="width:320px;padding:40px;border:1px dashed">Drop photos or folders here<br>JPG or PNG, max 500 KB</div>
<script>
  window.got = [];
  zone.addEventListener("dragover", (event) => event.preventDefault());
  zone.addEventListener("drop", (event) => {
    event.preventDefault();
    for (const item of event.dataTransfer.items) item.webkitGetAsEntry()?.file((file) => got.push([file]));
  });
</script>`);
  await switchOn();
  await dropOn(page, "#zone", await photo(page, "small.jpg", 400, 300));
  await expect.poll(() => names(page), { timeout: 30_000 }).toEqual([["small.jpg"]]);
  await dropOn(page, "#zone", await photo(page, "large.jpg", 1600, 1200));
  await press(cardOn(page).last(), "Fit photo");
  await expect.poll(() => names(page), { timeout: 60_000 }).toEqual([["small.jpg"], ["large.jpg"]]);
  expect((await received(page))[1][0].size).toBeLessThanOrEqual(500_000);
});

test("a page that adds every choice to its own list gets no photo twice", async ({ page, visit, switchOn }) => {
  await visit(`<!doctype html><title>Album</title>
<label>Photos <input id="photo" type="file" accept="image/*" multiple></label><ul id="list"></ul>
<script>
  window.got = [];
  photo.addEventListener("change", () => {
    const files = [...photo.files];
    got.push(files);
    for (const { name, size } of files) {
      const row = document.createElement("li");
      row.className = size > 500000 ? "error" : "";
      row.textContent = size > 500000 ? name + " is too large. The maximum is 500 KB." : name;
      list.append(row);
    }
    photo.value = "";
  });
</script>`);
  await switchOn();
  await page.locator(PHOTO).setInputFiles([await photo(page, "small.jpg", 400, 300), await photo(page, "large.jpg", 1600, 1200)]);
  const panel = cardOn(page);
  await press(panel, "Fit photo");
  await expect(panel.getByText("Added to the page. Your other photos weren't added again, so check that they are there.")).toBeVisible({ timeout: 60_000 });
  expect(await names(page)).toEqual([["small.jpg", "large.jpg"], ["large.jpg"]]);
  await expect(page.getByRole("listitem")).toHaveText(["small.jpg", "large.jpg is too large. The maximum is 500 KB.", "large.jpg"]);
});

test("Cancel leaves the box what it had, as closing the browser's own picker does", async ({ page, visit, switchOn }) => {
  await visit(form("Max 500 KB"));
  await page.locator(PHOTO).evaluate((input) => input.addEventListener("cancel", () => (window as unknown as { events: string[] }).events.push("cancel")));
  await switchOn();
  await pick(page, PHOTO, await photo(page, "small.jpg", 400, 300));
  await expect.poll(() => names(page), { timeout: 30_000 }).toEqual([["small.jpg"]]);
  const panel = cardOn(page).last();
  await pick(page, PHOTO, await photo(page, "large.jpg", 1600, 1200));
  await expect(panel.getByText("large.jpg")).toBeVisible({ timeout: 30_000 });
  // The page never had this one either.
  await pick(page, PHOTO, await photo(page, "other.jpg", 1400, 1400));
  await expect(panel.getByText("other.jpg")).toBeVisible({ timeout: 30_000 });
  await press(panel, "Cancel");
  await expect(card(page)).toHaveCount(0);
  expect(await held(page)).toEqual(["small.jpg"]);
  expect(await names(page)).toEqual([["small.jpg"]]);
  expect(await page.evaluate(() => (window as unknown as { events: string[] }).events)).toEqual(["input", "change", "cancel"]);
});

test("what an update leaves behind in an open page doesn't touch its boxes", async ({ chrome: { cdp }, page, visit, switchOn }) => {
  await visit(form("JPG only", 'accept=".jpg"'));
  await switchOn();
  await cdp.send("Extensions.loadUnpacked" as "Target.getTargets", { path: dist } as object);
  await switchOn();
  await pick(page, PHOTO, await photo(page, "me.jpg", 400, 300));
  await expect.poll(() => names(page), { timeout: 30_000 }).toEqual([["me.jpg"]]);
  expect(await page.locator(PHOTO).getAttribute("accept"), "the page's own list comes back").toBe(".jpg");
});
