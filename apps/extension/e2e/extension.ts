// What every browser test here needs: Chrome with the built extension, pages that stand in for real
// sites, photos to pick, and Fitifact's toolbar button.
import { test as base, chromium, expect, type BrowserContext, type CDPSession, type FrameLocator, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import path from "node:path";

export { expect } from "@playwright/test";

export const dist = path.resolve("dist");
export const fixture = (name: string) => path.resolve("../../fixtures/image", name);

interface Site {
  body: string;
  headers?: Record<string, string>;
}

/** Where a page of a test lives, unless the test says otherwise. No such site exists. */
const SOMEWHERE = "https://upload.example/";

interface Chrome {
  context: BrowserContext;
  /** Commands to the browser itself, for what Playwright has no words for. */
  cdp: CDPSession;
  id: string;
}

export const test = base.extend<{
  sites: Map<string, Site>;
  chrome: Chrome;
  context: BrowserContext;
  page: Page;
  /** Opens a page made of this HTML. */
  visit: (body: string, site?: { at?: string; headers?: Record<string, string> }) => Promise<Page>;
  /** Clicks Fitifact's toolbar button on the page in front and returns the popup. */
  toolbar: () => Promise<Popup>;
  /** Switches Fitifact on for the page in front. */
  switchOn: () => Promise<void>;
}>({
  sites: async ({}, use) => use(new Map()),
  chrome: async ({ sites }, use) => {
    const context = await chromium.launchPersistentContext("", {
      // Chrome itself no longer takes --load-extension, so the tests load it the way a developer would.
      channel: process.env.CI ? "chromium" : "chrome",
      acceptDownloads: true,
      args: ["--enable-unsafe-extension-debugging"],
      ignoreDefaultArgs: ["--disable-extensions"],
    });
    const cdp = await context.browser()!.newBrowserCDPSession();
    const { id } = await send<{ id: string }>(cdp, "Extensions.loadUnpacked", { path: dist });
    // Nothing reaches a real site. Any request outside the extension and the test's pages is a privacy failure.
    const offsite: string[] = [];
    await context.route((url) => url.protocol !== "chrome-extension:", (route) => {
      const url = new URL(route.request().url());
      const site = sites.get(`${url.origin}${url.pathname}`) ?? sites.get(`${url.origin}/`);
      if (!site) {
        offsite.push(url.href);
        return route.abort();
      }
      return route.request().resourceType() === "document"
        ? route.fulfill({ contentType: "text/html", body: site.body, headers: site.headers })
        : route.fulfill({ status: 404, body: "" });
    });
    await use({ context, cdp, id });
    await context.close();
    if (offsite.length) throw new Error(`Requests outside the extension and the test's pages: ${offsite.join(", ")}`);
  },
  context: async ({ chrome }, use) => use(chrome.context),
  page: async ({ context }, use) => use(context.pages()[0] ?? (await context.newPage())),
  visit: async ({ page, sites }, use) =>
    use(async (body, { at = SOMEWHERE, headers } = {}) => {
      sites.set(at, { body, headers });
      await page.goto(at);
      return page;
    }),
  toolbar: async ({ chrome: { cdp, id }, page }, use) =>
    use(async () => {
      await page.bringToFront();
      const { targetInfos: tabs } = await send<Targets>(cdp, "Target.getTargets", { filter: [{ type: "tab" }] });
      const tab = tabs.find(({ url }) => url === page.url());
      await send(cdp, "Extensions.triggerAction", { id, targetId: tab!.targetId });
      return Popup.attach(cdp, `chrome-extension://${id}/popup.html`);
    }),
  switchOn: async ({ toolbar }, use) =>
    use(async () => {
      const popup = await toolbar();
      await popup.waitFor("On for this page");
      await popup.close();
    }),
});

type Targets = { targetInfos: Array<{ targetId: string; type: string; url: string }> };

function send<T = unknown>(cdp: CDPSession, method: string, params: object): Promise<T> {
  return cdp.send(method as "Target.getTargets", params) as unknown as Promise<T>;
}

/** The toolbar popup. Playwright doesn't show it as a page, so this talks to it through the browser. */
export class Popup {
  private last = 0;

  private constructor(
    private cdp: CDPSession,
    private sessionId: string,
  ) {}

  static async attach(cdp: CDPSession, url: string): Promise<Popup> {
    for (let tries = 0; tries < 50; tries++) {
      const { targetInfos } = await send<Targets>(cdp, "Target.getTargets", {});
      const target = targetInfos.find((info) => info.url === url && info.type === "page");
      if (target) {
        const { sessionId } = await send<{ sessionId: string }>(cdp, "Target.attachToTarget", { targetId: target.targetId, flatten: false });
        return new Popup(cdp, sessionId);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("The popup didn't open");
  }

  private async send<T>(method: string, params: object): Promise<T> {
    const id = ++this.last;
    const answer = new Promise<T>((resolve, reject) => {
      const listen = ({ sessionId, message }: { sessionId: string; message: string }) => {
        const reply = JSON.parse(message) as { id?: number; result: T; error?: { message: string } };
        if (sessionId !== this.sessionId || reply.id !== id) return;
        this.cdp.off("Target.receivedMessageFromTarget", listen);
        if (reply.error) reject(new Error(reply.error.message));
        else resolve(reply.result);
      };
      this.cdp.on("Target.receivedMessageFromTarget", listen);
    });
    await send(this.cdp, "Target.sendMessageToTarget", { sessionId: this.sessionId, message: JSON.stringify({ id, method, params }) });
    return answer;
  }

  async evaluate<T>(expression: string): Promise<T> {
    const { result, exceptionDetails } = await this.send<{ result: { value: T }; exceptionDetails?: { text: string } }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.text);
    return result.value;
  }

  text(): Promise<string> {
    return this.evaluate("document.body?.innerText ?? \"\"");
  }

  async waitFor(words: string): Promise<string> {
    let text = "";
    for (let tries = 0; tries < 100; tries++) {
      text = await this.text();
      if (text.includes(words)) return text;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`The popup never said "${words}". It says:\n${text}`);
  }

  async click(name: string): Promise<void> {
    const find = `[...document.querySelectorAll("button")].find((button) => button.checkVisibility() && [button.ariaLabel, button.innerText.trim()].includes(${JSON.stringify(name)}))`;
    if (!(await this.evaluate<boolean>(`Boolean(${find})`))) throw new Error(`The popup has no button "${name}":\n${await this.text()}`);
    // A click can close the popup before it answers.
    void this.evaluate(`${find}.click()`).catch(() => {});
  }

  async close(): Promise<void> {
    void this.evaluate("window.close()").catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  async screenshot(file: string): Promise<void> {
    const { data } = await this.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
    await writeFile(file, Buffer.from(data, "base64"));
  }
}

export interface Got {
  name: string;
  type: string;
  size: number;
  width?: number;
  height?: number;
}

/** What the page's own code has received so far, and what is really in each file. */
export const received = (page: Page): Promise<Got[][]> =>
  page.evaluate(() =>
    Promise.all(
      (window as unknown as { got: File[][] }).got.map((files) =>
        Promise.all(
          files.map(async (file) => {
            const picture = await createImageBitmap(file).catch(() => undefined);
            return { name: file.name, type: file.type, size: file.size, width: picture?.width, height: picture?.height };
          }),
        ),
      ),
    ),
  );

/** A profile form that keeps what its own code receives. */
export const form = (rule: string, input = 'accept="image/jpeg,image/png"') => `<!doctype html><title>Profile</title>
<h1>Your profile</h1>
<label for="photo">Profile photo</label>
<input id="photo" type="file" ${input}>
<p>${rule}</p>
<script>
  window.got = [];
  window.events = [];
  const input = document.getElementById("photo");
  for (const type of ["input", "change"]) input.addEventListener(type, () => events.push(type));
  input.addEventListener("change", () => got.push([...input.files]));
</script>`;

export const PHOTO = "#photo";

/** Drops files on a part of the page, the way a person does from a folder. */
export async function dropOn(page: Page, selector: string, ...files: string[]): Promise<void> {
  const box = (await page.locator(selector).boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const cdp = await page.context().newCDPSession(page);
  for (const type of ["dragEnter", "dragOver", "dragOver", "drop"] as const) {
    await cdp.send("Input.dispatchDragEvent", { type, ...at, data: { items: [], files, dragOperationsMask: 1 } });
  }
  await cdp.detach();
}

/** The frame that Fitifact's card stands in, there or not. */
export const card = (page: Page) => page.locator('iframe[src^="chrome-extension://"]');

/** Fitifact's card on the page. */
export const cardOn = (page: Page): FrameLocator => page.frameLocator('iframe[src^="chrome-extension://"]');

/** What the card says will change, one line each: "4.6 MB→under 2 MB". */
export const changes = (panel: FrameLocator) => panel.locator("#pairs li");

/**
 * Clicks a button on the card. Chrome sends a click by the last picture it drew, so one that comes
 * right after the card does is lost. On a busy machine that takes longer, so this waits until the
 * button feels the mouse.
 */
export async function press(panel: FrameLocator, name: string): Promise<void> {
  const button = panel.getByRole("button", { name });
  await expect(async () => {
    await button.hover({ timeout: 30_000 });
    expect(await button.evaluate((element) => element.matches(":hover")), `"${name}" feels the mouse`).toBe(true);
  }).toPass({ timeout: 60_000 });
  await button.click();
}

/** Saves a drawn photo with enough detail in it to take up real space, and returns its path. */
export async function photo(page: Page, name: string, width: number, height: number, type = "image/jpeg", blue = 120): Promise<string> {
  const base64 = await page.evaluate(
    async ({ width, height, type, blue }) => {
      const canvas = new OffscreenCanvas(width, height);
      const paint = canvas.getContext("2d")!;
      const picture = paint.createImageData(width, height);
      let seed = 7;
      for (let at = 0; at < picture.data.length; at += 4) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        const x = (at / 4) % width;
        const y = Math.floor(at / 4 / width);
        const grain = (seed >> 16) % 48;
        picture.data[at] = (x / width) * 200 + grain;
        picture.data[at + 1] = (y / height) * 200 + grain;
        picture.data[at + 2] = blue + grain;
        picture.data[at + 3] = 255;
      }
      paint.putImageData(picture, 0, 0);
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type, quality: 0.95 })).arrayBuffer());
      let text = "";
      for (let at = 0; at < bytes.length; at += 32768) text += String.fromCharCode(...bytes.subarray(at, at + 32768));
      return btoa(text);
    },
    { width, height, type, blue },
  );
  const file = test.info().outputPath(name);
  await writeFile(file, Buffer.from(base64, "base64"));
  return file;
}
