import { describe, expect, it } from "vitest";
import { formatsFor, nameAs, takesNameOf, tokensOf } from "../src/accept";
import { fit, FitError } from "../src/index";
import { sizeIn } from "../src/words";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const file = (name: string, type: string, bytes: BlobPart = JPEG) =>
  new File([bytes], name, { type, lastModified: 1_700_000_000_000 });

describe("reading accept", () => {
  it("knows formats by type and by ending", () => {
    expect(formatsFor(tokensOf("image/jpeg, .PNG"))).toEqual(["jpeg", "png"]);
    expect(formatsFor(tokensOf("image/*"))).toContain("heif");
    expect(formatsFor(tokensOf(""))).toHaveLength(7);
    expect(formatsFor(tokensOf(".pdf"))).toEqual([]);
  });

  it("matches a file by name or type, as an upload page does", () => {
    const tokens = tokensOf(".jpg,image/png");
    expect(takesNameOf(file("A.JPG", ""), tokens)).toBe(true);
    expect(takesNameOf(file("a.jpeg", "image/jpeg"), tokens)).toBe(false);
    expect(takesNameOf(file("a", "image/png"), tokens)).toBe(true);
  });

  it("knows the other names of a type, but only the way pages use them", () => {
    const tokens = tokensOf("image/jpg,image/x-png");
    expect(takesNameOf(file("a.jpg", "image/jpeg"), tokens)).toBe(true);
    expect(takesNameOf(file("a.png", "image/png"), tokens)).toBe(true);
    expect(takesNameOf(file("a.jpg", "image/jpg"), tokensOf("image/jpeg"))).toBe(false);
  });

  it("names a file in the spelling the upload asks for", () => {
    expect(nameAs("jpeg", "IMG_1.HEIC", tokensOf("image/jpeg"))).toBe("IMG_1.jpg");
    expect(nameAs("jpeg", "my.photo.heic", tokensOf(".jpeg"))).toBe("my.photo.jpeg");
    expect(nameAs("jpeg", "photo", [])).toBe("photo.jpg");
  });
});

describe("sizes", () => {
  it("never shows a file over the limit as the limit", () => {
    expect(sizeIn(2_000_000)(2_000_001)).toBe("2.01 MB");
    expect(sizeIn(2_000_000)(1_999_999)).toBe("1.99 MB");
    expect(sizeIn(2 * 1024 * 1024)(2 * 1024 * 1024)).toBe("2 MB");
    expect(sizeIn(500_000)(499_999)).toBe("499 KB");
    expect(sizeIn(2_300_000)(2_300_000)).toBe("2.3 MB");
  });
});

// There are no workers here, so each of these fails if it so much as reaches for the engine.
describe("files that need no engine", () => {
  it("returns the same file when it already fits", async () => {
    const photo = file("a.jpg", "image/jpeg");
    const result = await fit(photo, { accept: "image/jpeg", maxBytes: 100 });
    expect(result.file).toBe(photo);
    expect(result).toMatchObject({ status: "unchanged", changes: [] });
    expect(result.checks).toEqual([
      { rule: "format", needs: "JPEG", before: "JPEG", after: "JPEG" },
      { rule: "size", needs: "at most 100 KB".replace("100", "1"), before: "1 KB", after: "1 KB" },
    ]);
  });

  it("corrects a wrong name without touching the picture", async () => {
    const plans: string[][] = [];
    const result = await fit(file("a.png", "image/png"), {
      accept: "image/jpeg",
      onPlan: (changes) => void plans.push(changes),
    });
    expect(result.file).toMatchObject({ name: "a.jpg", type: "image/jpeg", lastModified: 1_700_000_000_000 });
    expect(new Uint8Array(await result.file.arrayBuffer())).toEqual(JPEG);
    expect(result.changes).toEqual(["Renamed to a.jpg, because it already was JPEG."]);
    expect(plans).toEqual([result.changes]);
  });

  it("lets other files through only when the upload takes them", async () => {
    const pdf = file("a.pdf", "application/pdf", "%PDF-1.7");
    expect((await fit(pdf, { accept: "image/*,.pdf" })).file).toBe(pdf);
    await expect(fit(pdf, { accept: "image/*" })).rejects.toMatchObject({ code: "not-a-photo" });
    await expect(fit(pdf, { accept: ".pdf", maxBytes: 3 })).rejects.toMatchObject({ code: "not-a-photo" });
  });

  it("leaves a camera's raw photo to an upload that asks for one", async () => {
    const raw = file("a.dng", "", new Uint8Array([0x49, 0x49, 0x2a, 0]));
    for (const accept of [".dng", ".jpg,.dng"]) expect((await fit(raw, { accept })).file).toBe(raw);
    await expect(fit(raw, { accept: ".dng", maxWidth: 100 })).rejects.toMatchObject({ code: "not-a-photo" });
  });

  it("does not vouch for a picture it can't measure", async () => {
    const drawing = file("a.svg", "image/svg+xml", "<svg/>");
    expect((await fit(drawing, { accept: "image/*" })).file).toBe(drawing);
    await expect(fit(drawing, { accept: "image/*", maxWidth: 100 })).rejects.toBeInstanceOf(FitError);
  });

  it("names a limit that makes no sense", async () => {
    await expect(fit(file("a.jpg", "image/jpeg"), { maxBytes: Number.NaN })).rejects.toThrow("maxBytes");
  });
});
