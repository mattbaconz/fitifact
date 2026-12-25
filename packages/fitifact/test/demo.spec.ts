import { expect, test } from "@playwright/test";

// Tracing reads pictures back through blob addresses, which the strict policy blocks and reports.
test.use({ trace: "off" });
test.beforeEach(({ page }) => page.goto("/demo/"));

for (const [sample, plain, fitted] of [
  ["A photo in iPhone format", "Refused", "Accepted"],
  ["A 12-megapixel photo", "Refused", "Accepted"],
  ["One that already fits", "Accepted", "Accepted"],
]) {
  test(`${sample}: ${plain} without Fitifact, ${fitted} with it`, async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
    await page.getByRole("button", { name: sample }).click();
    const verdict = (form: string) => page.getByRole("form", { name: form }).locator("output");
    await expect(verdict("With Fitifact")).toHaveText(fitted, { timeout: 30_000 });
    await expect(verdict("Without Fitifact")).toHaveText(plain);
    // A photo that fits is left alone, so there is nothing to tell the visitor.
    await expect(page.locator(".fitifact-status p")).toHaveCount(plain === fitted ? 0 : 1);
    expect(errors).toEqual([]);
  });
}

test("the message gives sizes only when the photo got smaller", async ({ page }) => {
  const message = page.locator(".fitifact-status p");
  await page.getByRole("button", { name: "iPhone format" }).click();
  await expect(message).toContainText("Lowered the quality to stay under 2 MB. ", { timeout: 30_000 });
  await page.getByRole("button", { name: "12-megapixel" }).click();
  await expect(message).toContainText(/to stay under 2 MB: \d.* MB is now 1\.\d+ MB\./, { timeout: 30_000 });
});

test("the forms differ only by the lines that the page highlights", async ({ page }) => {
  const [plain, fitted] = await page.locator("form").evaluateAll((forms) =>
    forms.map((form) => ({
      box: form.querySelector(".box")!.outerHTML,
      code: form.querySelector("pre")!.textContent!.replace(/\s+/g, " ").trim(),
    })),
  );
  const added = ' data-fitifact="" data-max-bytes="2000000"';
  expect(fitted.box).toContain(added);
  expect(fitted.box.replace(added, "")).toBe(plain.box);
  const input = '<input type="file" name="photo" accept="image/jpeg,image/png"';
  expect(plain.code).toBe(`${input}>`);
  expect(fitted.code).toBe(`${input} data-fitifact data-max-bytes="2000000"> import "fitifact/auto";`);
});
