// Upload boxes in the places where real pages keep them.
import { card, cardOn, expect, photo, press, received, test } from "./extension";

const KEEP = `<script>
  window.got = [];
  const input = document.querySelector("input[type=file]");
  input?.addEventListener("change", () => got.push([...input.files]));
</script>`;

test("a box in a modal dialog: the card stands in it, and takes clicks and keys", async ({ page, visit, switchOn }) => {
  await visit(`<!doctype html><title>Dialog</title>
<dialog id="dialog"><label>Profile photo <input type="file"></label><p>JPG, max 500 KB</p></dialog>${KEEP}
<script>document.getElementById("dialog").showModal();</script>`);
  await switchOn();
  await page.locator("input").setInputFiles(await photo(page, "me.jpg", 1600, 1200));
  const panel = cardOn(page);
  await press(panel, "Edit the rule");
  const words = panel.getByRole("textbox", { name: "What the upload takes" });
  await words.fill("");
  await words.pressSequentially("JPG, max 300 KB");
  await words.press("Enter");
  await press(panel, "Fit photo");
  await expect.poll(() => received(page), { timeout: 60_000 }).toHaveLength(1);
  expect((await received(page))[0][0].size).toBeLessThanOrEqual(300_000);
});

// Most component libraries build their dialogs this way: a plain element that takes the keyboard back
// from everything outside it, on a page that can't be clicked meanwhile.
test("a box in a dialog that traps the keyboard", async ({ page, visit, switchOn }) => {
  await visit(`<!doctype html><title>Trap</title>
<main id="main"><button>Behind</button></main>
<div id="layer" style="position:fixed;inset:0;background:#0008">
  <div id="dialog" role="dialog" aria-modal="true" tabindex="-1" style="overflow:hidden;width:360px;transform:translate(40px,40px);background:#fff">
    <label>Profile photo <input type="file"></label><p>JPG, max 500 KB</p>
  </div>
</div>${KEEP}
<script>
  const dialog = document.getElementById("dialog");
  document.getElementById("main").inert = true;
  document.addEventListener("focusin", (event) => { if (dialog.isConnected && !dialog.contains(event.target)) dialog.focus(); });
  setInterval(() => { if (dialog.isConnected && !dialog.contains(document.activeElement)) dialog.focus(); }, 50);
</script>`);
  await switchOn();
  const file = await photo(page, "me.jpg", 1600, 1200);
  await page.locator("input").setInputFiles(file);
  const panel = cardOn(page);
  await press(panel, "Edit the rule");
  const words = panel.getByRole("textbox", { name: "What the upload takes" });
  await words.fill("");
  await words.pressSequentially("JPG, max 300 KB", { delay: 20 });
  await words.press("Enter");
  await press(panel, "Fit photo");
  await expect.poll(() => received(page), { timeout: 60_000 }).toHaveLength(1);
  expect((await received(page))[0][0].size).toBeLessThanOrEqual(300_000);
  await press(panel, "Done");
  await expect(card(page)).toHaveCount(0);

  // The page hides its dialog while the card asks something. The next choice must get a card again.
  await page.locator("input").setInputFiles(file);
  await expect(panel.getByRole("button", { name: "Fit photo" })).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => {
    document.getElementById("layer")!.style.display = "none";
    document.getElementById("main")!.inert = false;
    document.getElementById("main")!.insertAdjacentHTML("beforeend", '<label>Cover <input id="cover" type="file"></label> JPG, max 500 KB');
  });
  await page.locator("#cover").setInputFiles(file);
  // This one stands outside the dialog.
  const next = page.frameLocator('html > iframe[src^="chrome-extension://"]');
  await expect(next.getByRole("heading")).toHaveText("Too big for this upload", { timeout: 30_000 });
});

test("a box in a component with a shadow root", async ({ page, visit, switchOn }) => {
  await visit(`<!doctype html><title>Component</title><photo-box></photo-box>
<script>
  window.got = [];
  customElements.define("photo-box", class extends HTMLElement {
    connectedCallback() {
      const root = this.attachShadow({ mode: "open" });
      root.innerHTML = '<label>Photo <input type="file"></label><p>JPG, max 500 KB</p>';
      root.querySelector("input").addEventListener("change", (event) => got.push([...event.target.files]));
    }
  });
</script>`);
  await switchOn();
  await page.locator("photo-box input").setInputFiles(await photo(page, "me.jpg", 1600, 1200));
  await press(cardOn(page), "Fit photo");
  await expect.poll(() => received(page), { timeout: 60_000 }).toHaveLength(1);
  expect((await received(page))[0][0].size).toBeLessThanOrEqual(500_000);
});

test("two boxes in one form, each with its own rule", async ({ page, visit, toolbar }) => {
  await visit(`<!doctype html><title>Application</title><form>
<h1>Application form</h1>
<label for="photo">Passport photo</label> <input id="photo" name="photo" type="file"> <small>JPG, 20 KB to 200 KB, 350 x 450 pixels</small>
<label for="sign">Signature</label> <input id="sign" name="signature" type="file"> <small>JPG, 10 KB to 20 KB</small>
</form><script>
  window.got = [];
  for (const input of document.querySelectorAll("input")) input.addEventListener("change", () => got.push([...input.files]));
</script>`);
  const popup = await toolbar();
  const text = await popup.waitFor("Signature");
  expect(text).toContain("Takes JPEG, between 20 KB and 200 KB, 350 × 450 pixels");
  expect(text).toContain("Takes JPEG, between 10 KB and 20 KB");
  await popup.close();
  await page.locator("#sign").setInputFiles(await photo(page, "sign.jpg", 800, 300));
  const panel = cardOn(page);
  await expect(panel.getByRole("definition").first()).toHaveText(/^JPEG, between 10 KB and 20 KB/, { timeout: 30_000 });
  await press(panel, "Fit photo");
  await expect.poll(() => received(page), { timeout: 60_000 }).toHaveLength(1);
  const [[sign]] = await received(page);
  expect(sign.size).toBeGreaterThanOrEqual(10_000);
  expect(sign.size).toBeLessThanOrEqual(20_000);
});

test("a page with a strict content policy and cross-origin isolation", async ({ page, visit, switchOn }) => {
  await visit(`<!doctype html><title>Strict</title><label>Photo <input type="file"></label><p>JPG, max 500 KB</p>${KEEP}`, {
    headers: {
      "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; frame-src 'none'",
      "cross-origin-embedder-policy": "require-corp",
      "cross-origin-opener-policy": "same-origin",
    },
  });
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await switchOn();
  await page.locator("input").setInputFiles(await photo(page, "me.jpg", 1600, 1200));
  await press(cardOn(page), "Fit photo");
  await expect.poll(() => received(page), { timeout: 60_000 }).toHaveLength(1);
  expect((await received(page))[0][0].size).toBeLessThanOrEqual(500_000);
});
