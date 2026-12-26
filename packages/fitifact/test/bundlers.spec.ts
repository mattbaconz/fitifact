import { expect, test } from "@playwright/test";

// `npm run build:bundlers` makes these. Each page came out of a different bundler.
for (const bundler of ["vite", "webpack", "next"]) {
  test(`works in a site built with ${bundler}`, async ({ page }) => {
    const problems: string[] = [];
    page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
    page.on("pageerror", (error) => problems.push(error.message));
    const buffer = await (await page.request.get("/fixtures/display-p3.heic")).body();
    const photo = { name: "IMG_1.HEIC", mimeType: "image/heic", buffer };

    await page.goto(`/test/bundlers/out/${bundler}/index.html`);
    await page.locator("#zone").setInputFiles(photo);
    await expect(page.locator("#zone-says")).toHaveText("IMG_1.jpg: Converted from HEIC to JPEG.");
    await page.locator("#box").setInputFiles(photo);
    await expect(page.locator("#box-says")).toHaveText("IMG_1.jpg");
    await expect(page.locator(".fitifact-status")).toContainText("Converted from HEIC to JPEG.");
    expect(problems).toEqual([]);
  });
}
