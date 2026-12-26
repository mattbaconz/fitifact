import { describe, expect, it } from "vitest";
import { checkLabel, describeActions, describeKept, describeMediaActions, describeProblems, describeProblemsFromChecks, describeSizeRefusal, describeVerified, formatCheckValue, formatLabel, inspectLine, leftoverNote, measuredRows, understoodNote } from "./explain";
import type { PlanReport } from "../types";

function plan(overrides: Partial<PlanReport> & { checks?: PlanReport["report"]["checks"] }): PlanReport {
  return {
    schema: "fitifact.web-plan/v1",
    inspection: { schema: "fitifact.artifact/v1", byte_length: 4_800_000, family: "image", image: { format: "heif", width: 4032, height: 3024, alpha: false, animated: false } },
    report: {
      schema: "fitifact.check/v1",
      compatible: false,
      checks: overrides.checks ?? [
        { constraint_id: "format", field: "image.format", actual: "heif", required: "jpeg", result: "fail" },
        { constraint_id: "bytes", field: "file.bytes", actual: "4800000", required: "<= 2000000", result: "fail" },
        { constraint_id: "width", field: "image.width", actual: "4032", required: "600", result: "fail" },
      ],
    },
    plan: {
      schema: "fitifact.image-adapt-plan/v1",
      plan: { schema: "fitifact.plan/v1", planner_version: "test", steps: [{ operation: "image.adapt" }] },
      noop: false,
      source_format: "png",
      source_width: 4032,
      source_height: 3024,
      target: {
        format: "jpeg",
        width: 600,
        height: 600,
        max_bytes: 2_000_000,
        preservation: [],
        metadata: "strip",
        crop: { required: true, explicit_consent_required: true, target_aspect_width: 600, target_aspect_height: 600 },
        first_frame: { required: false, explicit_consent_required: false },
        quality_warnings: ["lossy"],
        upscale_warnings: [],
        proportional_reduction_allowed: true,
      },
      warnings: [],
    },
    ...overrides,
  };
}

describe("human plan copy", () => {
  it("names the four consumer problems without codec jargon", () => {
    expect(formatLabel("heic")).toBe("HEIC");
    expect(inspectLine("heic", 4032, 3024, 4_800_000)).toContain("HEIC");
    expect(describeProblems(plan({}))).toEqual([
      "HEIC isn't accepted",
      "The file is too large (4.80 MB vs ≤2.00 MB)",
      "The dimensions don't match",
    ]);
    expect(checkLabel("image.format")).toBe("Format");
    expect(checkLabel("file.bytes")).toBe("File size");
    expect(formatCheckValue("file.bytes", "2000000")).toBe("2.00 MB");
    expect(checkLabel("file.base64_bytes")).toBe("Base64 size");
    expect(formatCheckValue("file.base64_bytes", "<= 10000000")).toBe("≤10,000,000 characters");
    expect(leftoverNote(["File must be"])).toBe("Not used: File must be.");
    expect(
      understoodNote({
        schema: "fitifact.requirements/v1",
        constraints: {
          schema: "fitifact.constraints/v1",
          hard: [
            { id: "format", field: "image.format", op: "in", value: ["jpeg"] },
            { id: "bytes", field: "file.bytes", op: "lte", value: 2_000_000 },
          ],
          preferences: { preserve_audio: true, preserve_resolution: true },
        },
        source_spans: [],
        ambiguities: [],
        unresolved: [{ start: 0, end: 12, text: "please use a recent photo" }],
      }),
    ).toBe("Understood: JPEG, max 2.00 MB.");
  });

  it("lists only the mutations Fitifact will actually perform", () => {
    expect(describeActions(plan({}))).toEqual([
      "The destination needs JPEG",
      "Crop to the required shape. Choose framing",
      "Resize to 600×600",
      "Reduce quality only as much as required to stay under the size limit",
      "Metadata is removed during re-encoding",
    ]);
    expect(describeActions(plan({
      report: {
        schema: "fitifact.check/v1",
        compatible: false,
        checks: [
          { constraint_id: "format", field: "image.format", actual: "png", required: "jpeg", result: "fail" },
          { constraint_id: "bytes", field: "file.bytes", actual: "4000", required: "<= 2000000", result: "pass" },
        ],
      },
    }))).toEqual([
      "The destination needs JPEG",
      "Crop to the required shape. Choose framing",
      "Resize to 600×600",
      "Metadata is removed during re-encoding",
    ]);
  });

  it("says when a lossless picture had to shrink to fit the size limit", () => {
    const report = plan({});
    report.plan.source_format = "png";
    Object.assign(report.plan.target, {
      format: "png",
      width: 4032,
      height: 3024,
      crop: { ...report.plan.target.crop, required: false },
    });
    expect(describeActions(report)).toEqual([
      "Make the picture smaller only as much as required to stay under the size limit",
      "Metadata is removed during re-encoding",
    ]);
    expect(describeActions(report, true, { width: 1680, height: 1260 })).toEqual([
      "Resized to 1680×1260",
      "Metadata is removed during re-encoding",
    ]);
  });

  it("names kept facts and verified outcomes without codec jargon", () => {
    const report = plan({});
    report.plan.target.preservation = ["source_format", "alpha"];
    expect(describeKept(report)).toEqual(["Original format", "Transparency"]);
    expect(describeMediaActions([
      { operation: "media.remux" },
      { operation: "media.transcode_video", reasons: [{ message: "file.bytes exceeds the ceiling" }] },
      // The planner's own wording for a byte limit (plan.rs).
      { operation: "media.transcode_video", reasons: [{ message: "The target requires a smaller file." }] },
      { operation: "media.transcode_audio", reasons: [{ message: "The target requires a smaller file." }] },
    ])).toEqual([
      "Change the wrapper. Keep the same picture and sound",
      "Re-encode so the file fits the size limit",
      "Re-encode so the file fits the size limit",
      "Re-encode so the file fits the size limit",
    ]);
    expect(describeProblemsFromChecks({
      schema: "fitifact.check/v1",
      compatible: false,
      checks: [
        { constraint_id: "container", field: "media.container", actual: "webm", required: "mp4", result: "fail" },
        { constraint_id: "video", field: "media.video.codec", actual: "vp9", required: "h264", result: "fail" },
      ],
    })).toEqual([
      "This is WebM; the destination needs MP4",
      "The video won't play there as-is",
    ]);
    expect(describeVerified({
      compatible: true,
      adapted: false,
      checks: [{ constraint_id: "bytes", field: "file.bytes", actual: "1000", required: "<= 2000000", result: "pass" }],
    })).toMatch(/already matches/);
  });
});

describe("describeSizeRefusal", () => {
  it("shows only the planner's size advice, as a sentence", () => {
    expect(describeSizeRefusal([
      { code: "unsupported_codec", message: "no provider can encode vp9" },
      { code: "size_fitting_unsupported", message: "this file is under the size limit, but it has to be re-encoded. Trim it" },
    ])).toEqual(["This file is under the size limit, but it has to be re-encoded. Trim it."]);
    expect(describeSizeRefusal(undefined)).toEqual([]);
  });
});

describe("measuredRows", () => {
  const before = [
    { constraint_id: "format", field: "image.format", actual: "png", required: "jpeg", result: "fail" as const },
    { constraint_id: "bytes", field: "file.bytes", actual: "4096", required: "<= 2000000", result: "pass" as const },
  ];

  it("pairs each requirement with the measured source before any output exists", () => {
    expect(measuredRows(before)).toEqual([
      { id: "format", label: "Format", needs: "JPEG", before: "PNG", beforeResult: "fail", after: null, result: "fail" },
      { id: "bytes", label: "File size", needs: "≤2.00 MB", before: "4.1 KB", beforeResult: "pass", after: null, result: "pass" },
    ]);
  });

  it("reports the output's measurement and result once adapted", () => {
    const after = [
      { constraint_id: "format", field: "image.format", actual: "jpeg", required: "jpeg", result: "pass" as const },
      { constraint_id: "bytes", field: "file.bytes", actual: "18000", required: "<= 2000000", result: "pass" as const },
    ];
    const rows = measuredRows(before, after);
    expect(rows.map((row) => [row.before, row.beforeResult, row.after, row.result])).toEqual([
      ["PNG", "fail", "JPEG", "pass"],
      ["4.1 KB", "pass", "18.0 KB", "pass"],
    ]);
  });

  it("keeps an output-only requirement and marks a missing measurement as unknown", () => {
    const rows = measuredRows([], [{ constraint_id: "width", field: "image.width", actual: null, required: "600", result: "unknown" }]);
    expect(rows).toEqual([{ id: "width", label: "Width", needs: "600", before: "Unknown", beforeResult: "unknown", after: "Unknown", result: "unknown" }]);
  });
});

