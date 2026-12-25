use std::io::Cursor;

use fitifact::adapt::AdaptationStatus;
use fitifact::artifact::ImageFormat;
use fitifact::constraints::{ConstraintSet, compile_from_json};
use fitifact::error::ErrorCode;
use fitifact::image::{
    artifact_from_bytes, sample_animated_gif, sample_bmp_rgb, sample_gif_rgb, sample_jpeg_rgb,
    sample_png_rgb, sample_tiff_rgb, sample_webp_rgb,
};
use fitifact::image_adapt::{
    AtomicCancellation, ImageAdaptOptions, ImageAdaptProvider, ImageProviderOutput, NeverCancelled,
    NormalizedCropRectangle, execute_image_adaptation, execute_image_adaptation_with_provider,
    plan_image_adaptation,
};
use image::codecs::jpeg::JpegEncoder;
use image::{
    ColorType, DynamicImage, ImageBuffer, ImageEncoder, ImageFormat as EncoderFormat, Rgba,
};

fn constraints(hard: serde_json::Value) -> ConstraintSet {
    compile_from_json(
        &serde_json::json!({
            "schema": "fitifact.constraints/v1",
            "hard": hard
        })
        .to_string(),
    )
    .unwrap()
}

fn format_target(format: &str) -> ConstraintSet {
    constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":[format]}
    ]))
}

fn plan_for(bytes: &[u8], target: &ConstraintSet) -> fitifact::ImageAdaptPlan {
    let artifact = artifact_from_bytes(None, bytes).unwrap();
    plan_image_adaptation(&artifact, target).unwrap()
}

#[test]
fn image_envelope_embeds_a_deserializable_canonical_plan_v1() {
    let source = fitifact::sample_png_rgb(16, 8);
    let plan = plan_for(&source, &format_target("jpeg"));
    let value = serde_json::to_value(&plan).unwrap();
    assert_eq!(value["schema"], "fitifact.image-adapt-plan/v1");
    assert_eq!(value["plan"]["schema"], "fitifact.plan/v1");
    assert_eq!(value["plan"]["steps"][0]["operation"], "image.adapt");
    assert_eq!(
        value["plan"]["steps"][0]["target"]["image"]["source_format"],
        "png"
    );
    assert_eq!(
        value["plan"]["steps"][0]["target"]["image"]["output"]["format"],
        "jpeg"
    );

    let canonical: fitifact::Plan = serde_json::from_value(value["plan"].clone()).unwrap();
    assert_eq!(
        canonical.steps[0].operation,
        fitifact::TransformId::ImageAdapt
    );
    assert!(canonical.steps[0].target.image.is_some());
    let round_trip: fitifact::ImageAdaptPlan = serde_json::from_value(value).unwrap();
    assert_eq!(round_trip, plan);
}

#[test]
fn compatible_jpeg_is_a_true_noop() {
    let input = sample_jpeg_rgb(32, 24);
    let target = format_target("jpeg");
    let plan = plan_for(&input, &target);
    assert!(plan.noop);
    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap();
    assert_eq!(result.status, AdaptationStatus::Compatible);
    assert!(result.output.is_none());
    assert_eq!(result.stats.jpeg_encodes, 0);
}

#[test]
fn png_to_jpeg_is_format_only_and_discloses_metadata_stripping() {
    let input = sample_png_rgb(40, 30);
    let target = format_target("jpeg");
    let plan = plan_for(&input, &target);
    assert!(!plan.noop);
    assert_eq!((plan.target.width, plan.target.height), (40, 30));
    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap();
    assert_eq!(
        result.output_artifact.image.unwrap().format,
        Some(ImageFormat::Jpeg)
    );
    assert_eq!(result.stats.jpeg_encodes, 1);
    assert!(
        result
            .disclosures
            .iter()
            .any(|text| text.contains("metadata"))
    );
}

#[test]
fn still_webp_to_jpeg_executes_without_ffmpeg() {
    let input = sample_webp_rgb(16, 12);
    let target = format_target("jpeg");
    let plan = plan_for(&input, &target);
    assert_eq!(plan.source_format, ImageFormat::Webp);
    assert_eq!(plan.target.format, ImageFormat::Jpeg);
    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap();
    assert_eq!(
        result.output_artifact.image.unwrap().format,
        Some(ImageFormat::Jpeg)
    );
    assert_eq!(result.stats.jpeg_encodes, 1);
}

#[test]
fn resize_only_preserves_png_and_aspect_ratio() {
    let input = sample_png_rgb(120, 60);
    let target = constraints(serde_json::json!([
        {"id":"max-width","field":"image.width","op":"lte","value":60},
        {"id":"max-height","field":"image.height","op":"lte","value":60}
    ]));
    let plan = plan_for(&input, &target);
    assert_eq!(plan.target.format, ImageFormat::Png);
    assert_eq!((plan.target.width, plan.target.height), (60, 30));
    assert!(!plan.target.crop.required);
    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap();
    let facts = result.output_artifact.image.unwrap();
    assert_eq!((facts.width, facts.height), (Some(60), Some(30)));
    assert_eq!(facts.format, Some(ImageFormat::Png));
}

#[test]
fn a_size_limit_that_does_not_divide_evenly_scales_instead_of_cropping() {
    let limit = |field: &str, op: &str, value: u32| serde_json::json!({"id": format!("{field}-{op}"), "field": field, "op": op, "value": value});
    let (width, height) = ("image.width", "image.height");
    for (source, hard, expected) in [
        ((400, 225), vec![limit(width, "lte", 108)], (108, 61)),
        ((302, 403), vec![limit(width, "lte", 100)], (100, 133)),
        ((160, 107), vec![limit(height, "lte", 80)], (120, 80)),
        ((302, 403), vec![limit(width, "eq", 100)], (100, 133)),
        ((302, 403), vec![limit(height, "eq", 100)], (75, 100)),
        ((302, 403), vec![limit(width, "gte", 500)], (500, 667)),
        (
            (302, 403),
            vec![limit(width, "lte", 100), limit(height, "lte", 100)],
            (75, 100),
        ),
    ] {
        let input = noisy_png(source.0, source.1);
        let target = constraints(serde_json::json!(hard));
        let plan = plan_for(&input, &target);
        assert!(!plan.target.crop.required, "{source:?} {hard:?}");
        let result = execute_image_adaptation(
            &input,
            &target,
            &plan,
            &ImageAdaptOptions::default(),
            &NeverCancelled,
        )
        .unwrap_or_else(|error| panic!("{source:?} {hard:?}: {error}"));
        let facts = result.output_artifact.image.unwrap();
        assert_eq!(facts.width.zip(facts.height), Some(expected), "{source:?}");
    }

    // The byte limit then shrinks a side that was already rounded once.
    for (source, divisor) in [((403, 302), 20), ((257, 101), 9), ((320, 201), 40)] {
        let input = noisy_png(source.0, source.1);
        let bytes = input.len() / divisor;
        let target = constraints(serde_json::json!([
            {"id":"format","field":"image.format","op":"in","value":["jpeg"]},
            limit(width, "lte", source.0 * 3 / 4),
            {"id":"bytes","field":"file.bytes","op":"lte","value":bytes}
        ]));
        let result = execute_image_adaptation(
            &input,
            &target,
            &plan_for(&input, &target),
            &ImageAdaptOptions::default(),
            &NeverCancelled,
        )
        .unwrap_or_else(|error| panic!("{source:?} /{divisor}: {error}"));
        assert!(result.stats.dimension_reductions >= 1, "{source:?}");
        assert!(result.output.unwrap().len() <= bytes);
    }

    // Wide enough and low enough at once: this photo only gets there by losing a part.
    let target = constraints(serde_json::json!([
        limit(width, "gte", 300),
        limit(height, "lte", 100)
    ]));
    assert!(plan_for(&noisy_png(302, 403), &target).target.crop.required);
}

#[test]
fn near_equal_aspect_change_requires_and_honors_crop_consent() {
    let input = sample_png_rgb(100, 100);
    let target = constraints(serde_json::json!([
        {"id":"width","field":"image.width","op":"eq","value":100},
        {"id":"height","field":"image.height","op":"eq","value":101}
    ]));
    let plan = plan_for(&input, &target);
    assert!(plan.target.crop.required);

    let missing = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap_err();
    assert_eq!(missing.code, ErrorCode::SecurityBlocked);

    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions {
            crop: Some(NormalizedCropRectangle {
                x: 0.0,
                y: 0.0,
                width: 0.99,
                height: 1.0,
            }),
            crop_consent: true,
            ..Default::default()
        },
        &NeverCancelled,
    )
    .unwrap();
    let facts = result.output_artifact.image.unwrap();
    assert_eq!(facts.width.zip(facts.height), Some((100, 101)));
}

#[test]
fn jpeg_byte_fitting_respects_ceiling_quality_floor_and_encode_cap() {
    let input = noisy_jpeg(256, 256, 95);
    let limit = input.len() as u64 * 3 / 4;
    let target = constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["jpeg"]},
        {"id":"bytes","field":"file.bytes","op":"lte","value":limit}
    ]));
    let plan = plan_for(&input, &target);
    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap();
    assert!(result.output.as_ref().unwrap().len() as u64 <= limit);
    assert!((1..=7).contains(&result.stats.jpeg_encodes));
    assert!(result.stats.jpeg_quality.unwrap() >= 50);
}

#[test]
fn lossless_png_fitting_uses_no_more_than_three_proportional_reductions() {
    let input = noisy_png(256, 256);
    let limit = input.len() as u64 / 3;
    let target = constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["png"]},
        {"id":"bytes","field":"file.bytes","op":"lte","value":limit}
    ]));
    let plan = plan_for(&input, &target);
    assert!(plan.target.proportional_reduction_allowed);
    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap();
    assert!(result.output.as_ref().unwrap().len() as u64 <= limit);
    assert!((1..=3).contains(&result.stats.dimension_reductions));
}

#[test]
fn a_large_screenshot_keeps_its_pixels_by_becoming_a_jpeg_when_it_may() {
    let fit = |source: &[u8], formats: serde_json::Value| {
        let target = constraints(serde_json::json!([
            {"id":"format","field":"image.format","op":"in","value":formats},
            {"id":"bytes","field":"file.bytes","op":"lte","value":source.len() / 2}
        ]));
        let plan = plan_for(source, &target);
        execute_image_adaptation(
            source,
            &target,
            &plan,
            &ImageAdaptOptions::default(),
            &NeverCancelled,
        )
        .unwrap()
    };
    let shown = |result: &fitifact::ImageAdaptExecution| {
        let image = result.output_artifact.image.clone().unwrap();
        (image.format.unwrap(), image.width.unwrap())
    };
    let opaque = noisy_png(200, 120);
    let either = fit(&opaque, serde_json::json!(["png", "jpeg"]));
    assert_eq!(shown(&either), (ImageFormat::Jpeg, 200));
    let png_only = shown(&fit(&opaque, serde_json::json!(["png"])));
    assert_eq!(png_only.0, ImageFormat::Png);
    assert!(png_only.1 < 200);
    let transparent = shown(&fit(
        &rgba_png(200, 120),
        serde_json::json!(["png", "jpeg"]),
    ));
    assert_eq!(transparent.0, ImageFormat::Png);
}

#[test]
fn proportional_fitting_accepts_shapes_that_do_not_divide_evenly() {
    // A phone photo and common screen shapes: the reduced side has to round to a whole pixel.
    for (width, height) in [(403, 302), (302, 403), (320, 200), (341, 192), (257, 101)] {
        let input = noisy_png(width, height);
        for (format, divisor) in [("png", 3), ("png", 9), ("webp", 3), ("jpeg", 40)] {
            let limit = input.len() as u64 / divisor;
            let target = constraints(serde_json::json!([
                {"id":"format","field":"image.format","op":"in","value":[format]},
                {"id":"bytes","field":"file.bytes","op":"lte","value":limit}
            ]));
            let plan = plan_for(&input, &target);
            let result = execute_image_adaptation(
                &input,
                &target,
                &plan,
                &ImageAdaptOptions::default(),
                &NeverCancelled,
            )
            .unwrap_or_else(|error| panic!("{width}x{height} {format} /{divisor}: {error}"));
            assert!(result.output.unwrap().len() as u64 <= limit);
        }
    }
}

#[test]
fn a_small_photo_that_grows_as_png_still_fits_the_limit() {
    let source = noisy_png(400, 300);
    let photo = image::load_from_memory(&source).unwrap().to_rgb8();
    let mut input = Vec::new();
    JpegEncoder::new_with_quality(&mut input, 60)
        .encode(photo.as_raw(), 400, 300, ColorType::Rgb8.into())
        .unwrap();
    let limit = input.len() as u64 + 1_000;
    let target = constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["png"]},
        {"id":"bytes","field":"file.bytes","op":"lte","value":limit}
    ]));
    let plan = plan_for(&input, &target);
    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap();
    assert!(result.output.unwrap().len() as u64 <= limit);
    assert!(result.stats.dimension_reductions >= 1);
}

#[test]
fn a_small_drawing_that_grows_as_a_jpeg_still_fits_the_limit() {
    // Flat areas cost a PNG almost nothing, and a JPEG about two bytes for every 8 x 8 pixels.
    let input = small_png(1_600, 800);
    let limit = 20_000;
    assert!(input.len() < limit);
    let target = constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["jpeg"]},
        {"id":"bytes","field":"file.bytes","op":"lte","value":limit}
    ]));
    let result = execute_image_adaptation(
        &input,
        &target,
        &plan_for(&input, &target),
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap();
    assert!(result.output.unwrap().len() <= limit);
    assert!(result.stats.dimension_reductions >= 1);
}

#[test]
fn upscale_is_explicitly_warned() {
    let input = sample_png_rgb(40, 20);
    let target = constraints(serde_json::json!([
        {"id":"width","field":"image.width","op":"eq","value":80},
        {"id":"height","field":"image.height","op":"eq","value":40}
    ]));
    let plan = plan_for(&input, &target);
    assert_eq!((plan.target.width, plan.target.height), (80, 40));
    assert_eq!(plan.target.upscale_warnings.len(), 1);
}

#[test]
fn combined_format_resize_and_byte_adaptation_validates_real_output() {
    let input = sample_png_rgb(240, 120);
    let target = constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["jpeg"]},
        {"id":"width","field":"image.width","op":"lte","value":100},
        {"id":"bytes","field":"file.bytes","op":"lte","value":4000}
    ]));
    let plan = plan_for(&input, &target);
    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap();
    assert!(result.report.compatible);
    assert_eq!(
        result.output_artifact.image.as_ref().unwrap().width,
        Some(100)
    );
    assert!(result.output.as_ref().unwrap().len() <= 4000);
}

#[test]
fn exact_aspect_change_requires_approved_normalized_crop() {
    let input = sample_png_rgb(100, 50);
    let target = constraints(serde_json::json!([
        {"id":"width","field":"image.width","op":"eq","value":50},
        {"id":"height","field":"image.height","op":"eq","value":50}
    ]));
    let plan = plan_for(&input, &target);
    assert!(plan.target.crop.required);
    let missing = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap_err();
    assert_eq!(missing.code, ErrorCode::SecurityBlocked);

    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions {
            crop: Some(NormalizedCropRectangle {
                x: 0.25,
                y: 0.0,
                width: 0.5,
                height: 1.0,
            }),
            crop_consent: true,
            ..Default::default()
        },
        &NeverCancelled,
    )
    .unwrap();
    let facts = result.output_artifact.image.unwrap();
    assert_eq!((facts.width, facts.height), (Some(50), Some(50)));
}

#[test]
fn tiny_two_to_one_source_cannot_be_distorted_to_square_without_crop_consent() {
    let input = sample_png_rgb(2, 1);
    let target = constraints(serde_json::json!([
        {"id":"width","field":"image.width","op":"eq","value":1},
        {"id":"height","field":"image.height","op":"eq","value":1}
    ]));
    let plan = plan_for(&input, &target);
    assert!(plan.target.crop.required);
    let error = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap_err();
    assert_eq!(error.code, ErrorCode::SecurityBlocked);

    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions {
            crop: Some(NormalizedCropRectangle {
                x: 0.0,
                y: 0.0,
                width: 0.5,
                height: 1.0,
            }),
            crop_consent: true,
            ..Default::default()
        },
        &NeverCancelled,
    )
    .unwrap();
    let facts = result.output_artifact.image.unwrap();
    assert_eq!(facts.width.zip(facts.height), Some((1, 1)));
}

#[test]
fn small_but_material_aspect_changes_also_require_crop() {
    let input = sample_png_rgb(3, 2);
    let target = constraints(serde_json::json!([
        {"id":"width","field":"image.width","op":"eq","value":2},
        {"id":"height","field":"image.height","op":"eq","value":1}
    ]));
    let plan = plan_for(&input, &target);
    assert!(plan.target.crop.required);
}

#[test]
fn planner_and_renderer_reject_targets_over_twenty_five_megapixels() {
    let input = sample_png_rgb(2, 1);
    let target = constraints(serde_json::json!([
        {"id":"width","field":"image.width","op":"eq","value":6251},
        {"id":"height","field":"image.height","op":"eq","value":4000}
    ]));
    let artifact = artifact_from_bytes(None, &input).unwrap();
    assert_eq!(
        plan_image_adaptation(&artifact, &target).unwrap_err().code,
        ErrorCode::InspectionLimit
    );

    let safe_target = format_target("jpeg");
    let mut forged = plan_for(&input, &safe_target);
    forged.target.width = 6251;
    forged.target.height = 4000;
    let error = fitifact::BuiltinImageProvider
        .render(
            &input,
            &forged,
            &ImageAdaptOptions::default(),
            &NeverCancelled,
        )
        .unwrap_err();
    assert_eq!(error.code, ErrorCode::InspectionLimit);
}

#[test]
fn impossible_exact_byte_target_is_refused() {
    let input = noisy_jpeg(128, 128, 95);
    let target = constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["jpeg"]},
        {"id":"width","field":"image.width","op":"eq","value":128},
        {"id":"height","field":"image.height","op":"eq","value":128},
        {"id":"bytes","field":"file.bytes","op":"lte","value":100}
    ]));
    let plan = plan_for(&input, &target);
    let error = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap_err();
    assert_eq!(error.code, ErrorCode::NoValidPlan);
    assert!(error.message.contains("impossible"));
}

#[test]
fn alpha_is_preserved_through_png_and_never_flattened_implicitly() {
    let input = rgba_png(32, 32);
    let jpeg_error = plan_image_adaptation(
        &artifact_from_bytes(None, &input).unwrap(),
        &format_target("jpeg"),
    )
    .unwrap_err();
    assert_eq!(jpeg_error.code, ErrorCode::NoValidPlan);
    assert!(jpeg_error.message.contains("transparency"));

    let target = constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["png"]},
        {"id":"width","field":"image.width","op":"lte","value":16}
    ]));
    let plan = plan_for(&input, &target);
    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap();
    assert_eq!(result.output_artifact.image.unwrap().alpha, Some(true));
}

#[test]
fn an_approved_crop_may_leave_out_everything_transparent() {
    let image = ImageBuffer::from_fn(160, 80, |x, y| {
        let alpha = if (40..120).contains(&x) { 255 } else { 0 };
        Rgba([x as u8, y as u8, 100, alpha])
    });
    let mut input = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(image)
        .write_to(&mut input, EncoderFormat::Png)
        .unwrap();
    let input = input.into_inner();
    let target = constraints(serde_json::json!([
        {"id":"width","field":"image.width","op":"eq","value":80},
        {"id":"height","field":"image.height","op":"eq","value":80}
    ]));
    let result = execute_image_adaptation(
        &input,
        &target,
        &plan_for(&input, &target),
        &ImageAdaptOptions {
            crop: Some(NormalizedCropRectangle {
                x: 0.25,
                y: 0.0,
                width: 0.5,
                height: 1.0,
            }),
            crop_consent: true,
            ..Default::default()
        },
        &NeverCancelled,
    )
    .unwrap();
    assert_eq!(result.output_artifact.image.unwrap().alpha, Some(false));
}

#[test]
fn exif_orientation_is_applied_then_removed_on_adaptation() {
    let input = jpeg_with_orientation_6(20, 10);
    let artifact = artifact_from_bytes(None, &input).unwrap();
    let facts = artifact.image.as_ref().unwrap();
    assert_eq!((facts.width, facts.height), (Some(10), Some(20)));
    let target = format_target("png");
    let plan = plan_image_adaptation(&artifact, &target).unwrap();
    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap();
    let output = result.output.unwrap();
    assert!(!output.windows(6).any(|window| window == b"Exif\0\0"));
    let facts = result.output_artifact.image.unwrap();
    assert_eq!((facts.width, facts.height), (Some(10), Some(20)));
}

#[test]
fn exact_byte_boundary_noops_and_one_byte_under_invokes_fitting() {
    let input = noisy_jpeg(64, 64, 90);
    let exact = constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["jpeg"]},
        {"id":"bytes","field":"file.bytes","op":"lte","value":input.len()}
    ]));
    assert!(plan_for(&input, &exact).noop);
    let under = constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["jpeg"]},
        {"id":"bytes","field":"file.bytes","op":"lte","value":input.len() - 1}
    ]));
    assert!(!plan_for(&input, &under).noop);
}

#[test]
fn cancellation_is_visible_at_the_execution_boundary() {
    let input = sample_png_rgb(64, 64);
    let target = format_target("jpeg");
    let plan = plan_for(&input, &target);
    let cancellation = AtomicCancellation::default();
    cancellation.cancel();
    let error = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &cancellation,
    )
    .unwrap_err();
    assert_eq!(error.code, ErrorCode::ExecutionCancelled);
}

#[test]
fn animation_and_multi_image_inputs_are_identified_as_unsupported() {
    let animated = apng_header(sample_png_rgb(8, 8));
    let artifact = artifact_from_bytes(None, &animated).unwrap();
    assert_eq!(
        plan_image_adaptation(&artifact, &format_target("png"))
            .unwrap_err()
            .code,
        ErrorCode::NoValidPlan
    );

    // A 3D pair, and an index too damaged to tell what else the file holds.
    let stereo = jpeg_with_picture_index(&[0x02_0002, 0x02_0002]);
    let unreadable = jpeg_with_segment(&sample_jpeg_rgb(8, 8), 0xe2, b"MPF\0");
    for multi in [stereo, unreadable] {
        let error = artifact_from_bytes(None, &multi).unwrap_err();
        assert_eq!(error.code, ErrorCode::InspectionUnsupported);
        assert!(error.message.contains("multi-image"));
    }
}

#[test]
fn a_phone_photo_with_hdr_data_or_a_preview_is_one_photo_and_says_so() {
    let png = format_target("png");
    let note = |lines: &[String]| lines.iter().any(|line| line.contains("second picture"));
    // An Ultra HDR gain map, and a camera's large preview.
    for extra in [0x00_0000, 0x01_0002] {
        let photo = jpeg_with_picture_index(&[0x03_0000, extra]);
        assert!(plan_for(&photo, &format_target("jpeg")).warnings.is_empty());
        let plan = plan_for(&photo, &png);
        assert!(note(&plan.warnings), "{:?}", plan.warnings);
        let result = execute_image_adaptation(
            &photo,
            &png,
            &plan,
            &ImageAdaptOptions::default(),
            &NeverCancelled,
        )
        .unwrap();
        assert!(note(&result.disclosures), "{:?}", result.disclosures);
    }
    let alone = jpeg_with_picture_index(&[0x03_0000]);
    assert!(!note(&plan_for(&alone, &png).warnings));
}

#[test]
fn colors_outside_srgb_are_converted_and_disclosed() {
    // What sRGB's pure red is called in Display P3, the profile iPhone photos carry.
    let p3 = [234, 51, 35];
    let note = |lines: &[String]| lines.iter().any(|line| line.contains("sRGB"));
    let display_p3 = moxcms::ColorProfile::new_display_p3().encode().unwrap();
    let srgb = moxcms::ColorProfile::new_srgb().encode().unwrap();
    for (icc, expected, converted) in [(display_p3, [255, 0, 0], true), (srgb, p3, false)] {
        let photo = flat_jpeg_with_profile(p3, icc);
        for format in ["png", "webp", "jpeg"] {
            let target = constraints(serde_json::json!([
                {"id":"format","field":"image.format","op":"in","value":[format]},
                {"id":"width","field":"image.width","op":"lte","value":16}
            ]));
            let plan = plan_for(&photo, &target);
            assert_eq!(note(&plan.warnings), converted);
            let result = execute_image_adaptation(
                &photo,
                &target,
                &plan,
                &ImageAdaptOptions::default(),
                &NeverCancelled,
            )
            .unwrap();
            assert_eq!(note(&result.disclosures), converted);
            let output = image::load_from_memory(&result.output.unwrap()).unwrap();
            let actual = output.to_rgb8().get_pixel(8, 8).0;
            assert!(
                actual
                    .iter()
                    .zip(expected)
                    .all(|(a, b): (&u8, u8)| a.abs_diff(b) <= 4),
                "{format}: {actual:?} should be {expected:?}"
            );
        }
    }
}

#[test]
fn colors_made_for_gray_or_print_are_disclosed() {
    let gray = moxcms::ColorProfile::new_gray_with_gamma(1.8);
    let photo = flat_jpeg_with_profile([90, 90, 90], gray.encode().unwrap());
    let plan = plan_for(&photo, &format_target("png"));
    assert!(plan.warnings.iter().any(|line| line.contains("gray")));
}

#[test]
fn a_large_photo_lands_just_under_its_limit_in_few_encodes() {
    // Flat sky over noise, so a sample that misses either half predicts badly.
    let picture = image::RgbImage::from_fn(1_200, 800, |x, y| {
        let noise = (x.wrapping_mul(2_654_435_761) ^ y.wrapping_mul(40_503)).rotate_left(13);
        if y < 300 {
            image::Rgb([90, 140, (200 + x / 40) as u8])
        } else {
            image::Rgb([
                (noise % 97) as u8,
                (noise / 97 % 89) as u8,
                (x / 8 + noise % 31) as u8,
            ])
        }
    });
    let picture = DynamicImage::ImageRgb8(picture);
    let mut source = Cursor::new(Vec::new());
    picture.write_to(&mut source, EncoderFormat::Png).unwrap();
    let source = source.into_inner();
    for quality in [90, 70, 55] {
        let limit = jpeg_size(&picture, quality);
        let target = constraints(serde_json::json!([
            {"id":"format","field":"image.format","op":"in","value":["jpeg"]},
            {"id":"bytes","field":"file.bytes","op":"lte","value":limit}
        ]));
        let result = execute_image_adaptation(
            &source,
            &target,
            &plan_for(&source, &target),
            &ImageAdaptOptions::default(),
            &NeverCancelled,
        )
        .unwrap();
        let size = result.output.unwrap().len() as u64;
        assert!(
            size <= limit && size * 100 >= limit * 88,
            "{size} of {limit}"
        );
        assert!(result.stats.jpeg_encodes <= 2, "{:?}", result.stats);
        assert_eq!(result.stats.dimension_reductions, 0);
    }
}

#[test]
fn an_output_may_be_larger_than_the_files_that_can_be_opened() {
    // A 25-megapixel photo as a PNG. This one is a small PNG made large by what follows it.
    struct LargeProvider;
    impl ImageAdaptProvider for LargeProvider {
        fn render(
            &self,
            _input: &[u8],
            _plan: &fitifact::ImageAdaptPlan,
            _options: &ImageAdaptOptions,
            _cancellation: &dyn fitifact::CancellationSignal,
        ) -> fitifact::error::Result<ImageProviderOutput> {
            let mut bytes = sample_png_rgb(32, 32);
            bytes.resize(fitifact::image::MAX_IMAGE_INPUT_BYTES + 1, 0);
            Ok(ImageProviderOutput {
                bytes,
                stats: Default::default(),
            })
        }
    }

    let input = sample_jpeg_rgb(32, 32);
    let target = format_target("png");
    let result = execute_image_adaptation_with_provider(
        &input,
        &target,
        &plan_for(&input, &target),
        &ImageAdaptOptions::default(),
        &NeverCancelled,
        &LargeProvider,
    )
    .unwrap();
    assert!(result.report.compatible);
    let too_large = vec![0xff; fitifact::image::MAX_IMAGE_INPUT_BYTES + 1];
    assert_eq!(
        artifact_from_bytes(None, &too_large).unwrap_err().code,
        ErrorCode::InspectionLimit
    );
}

#[test]
fn provider_success_is_not_accepted_without_post_validation() {
    struct WrongProvider(Vec<u8>);
    impl ImageAdaptProvider for WrongProvider {
        fn render(
            &self,
            _input: &[u8],
            _plan: &fitifact::ImageAdaptPlan,
            _options: &ImageAdaptOptions,
            _cancellation: &dyn fitifact::CancellationSignal,
        ) -> fitifact::error::Result<ImageProviderOutput> {
            Ok(ImageProviderOutput {
                bytes: self.0.clone(),
                stats: Default::default(),
            })
        }
    }

    let input = sample_jpeg_rgb(32, 32);
    let target = format_target("png");
    let plan = plan_for(&input, &target);
    let error = execute_image_adaptation_with_provider(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
        &WrongProvider(input.clone()),
    )
    .unwrap_err();
    assert_eq!(error.code, ErrorCode::ValidationFailed);
}

#[test]
fn post_validation_rejects_provider_output_that_keeps_metadata() {
    struct MetadataProvider(Vec<u8>);
    impl ImageAdaptProvider for MetadataProvider {
        fn render(
            &self,
            _input: &[u8],
            _plan: &fitifact::ImageAdaptPlan,
            _options: &ImageAdaptOptions,
            _cancellation: &dyn fitifact::CancellationSignal,
        ) -> fitifact::error::Result<ImageProviderOutput> {
            Ok(ImageProviderOutput {
                bytes: self.0.clone(),
                stats: Default::default(),
            })
        }
    }

    let input = jpeg_with_orientation_6(20, 10);
    let target = constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["jpeg"]},
        {"id":"width","field":"image.width","op":"eq","value":20},
        {"id":"height","field":"image.height","op":"eq","value":40}
    ]));
    let plan = plan_for(&input, &target);
    let metadata_output = jpeg_with_orientation_6(40, 20);
    let error = execute_image_adaptation_with_provider(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
        &MetadataProvider(metadata_output),
    )
    .unwrap_err();
    assert_eq!(error.code, ErrorCode::ValidationFailed);
}

/// A JPEG whose index lists pictures of these kinds, starting with the photo itself.
fn jpeg_with_picture_index(kinds: &[u32]) -> Vec<u8> {
    let mut index = b"MPF\0MM\0*\0\0\0\x08\0\x01\xb0\x02\0\x07".to_vec();
    index.extend_from_slice(&(16 * kinds.len() as u32).to_be_bytes());
    index.extend_from_slice(&[0, 0, 0, 26, 0, 0, 0, 0]);
    for kind in kinds {
        index.extend_from_slice(&kind.to_be_bytes());
        index.extend_from_slice(&[0; 12]);
    }
    jpeg_with_segment(&sample_jpeg_rgb(16, 16), 0xe2, &index)
}

fn jpeg_with_segment(jpeg: &[u8], marker: u8, payload: &[u8]) -> Vec<u8> {
    let length = u16::try_from(payload.len() + 2).unwrap();
    [
        &jpeg[..2],
        &[0xff, marker],
        &length.to_be_bytes(),
        payload,
        &jpeg[2..],
    ]
    .concat()
}

/// One flat color, compressed as well as a drawing program does it.
fn small_png(width: u32, height: u32) -> Vec<u8> {
    use image::codecs::png::{CompressionType, FilterType, PngEncoder};
    let mut png = Vec::new();
    DynamicImage::ImageRgb8(ImageBuffer::from_pixel(
        width,
        height,
        image::Rgb([200, 40, 40]),
    ))
    .write_with_encoder(PngEncoder::new_with_quality(
        &mut png,
        CompressionType::Best,
        FilterType::NoFilter,
    ))
    .unwrap();
    png
}

fn flat_jpeg_with_profile(color: [u8; 3], icc: Vec<u8>) -> Vec<u8> {
    let mut output = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut output, 95);
    encoder.set_icc_profile(icc).unwrap();
    encoder
        .encode(&color.repeat(32 * 32), 32, 32, ColorType::Rgb8.into())
        .unwrap();
    output
}

fn noisy_jpeg(width: u32, height: u32, quality: u8) -> Vec<u8> {
    let mut rgb = Vec::with_capacity((width * height * 3) as usize);
    for y in 0..height {
        for x in 0..width {
            rgb.extend_from_slice(&[
                ((x * 37 + y * 17) % 256) as u8,
                ((x * 11 + y * 53) % 256) as u8,
                ((x * 97 + y * 7) % 256) as u8,
            ]);
        }
    }
    let mut output = Vec::new();
    JpegEncoder::new_with_quality(&mut output, quality)
        .encode(&rgb, width, height, ColorType::Rgb8.into())
        .unwrap();
    output
}

fn rgba_png(width: u32, height: u32) -> Vec<u8> {
    let image = ImageBuffer::from_fn(width, height, |x, y| {
        Rgba([x as u8, y as u8, 100, ((x + y) % 255) as u8])
    });
    let mut output = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(image)
        .write_to(&mut output, EncoderFormat::Png)
        .unwrap();
    output.into_inner()
}

fn noisy_png(width: u32, height: u32) -> Vec<u8> {
    let image = ImageBuffer::from_fn(width, height, |x, y| {
        image::Rgb([
            ((x * 37 + y * 17) % 256) as u8,
            ((x * 11 + y * 53) % 256) as u8,
            ((x * 97 + y * 7) % 256) as u8,
        ])
    });
    let mut output = Cursor::new(Vec::new());
    DynamicImage::ImageRgb8(image)
        .write_to(&mut output, EncoderFormat::Png)
        .unwrap();
    output.into_inner()
}

fn apng_header(png: Vec<u8>) -> Vec<u8> {
    let insert_at = 8 + 12 + 13;
    let mut chunk = Vec::new();
    chunk.extend_from_slice(&8_u32.to_be_bytes());
    chunk.extend_from_slice(b"acTL");
    chunk.extend_from_slice(&1_u32.to_be_bytes());
    chunk.extend_from_slice(&0_u32.to_be_bytes());
    chunk.extend_from_slice(&png_crc32(&chunk[4..]).to_be_bytes());
    let mut output = Vec::with_capacity(png.len() + chunk.len());
    output.extend_from_slice(&png[..insert_at]);
    output.extend_from_slice(&chunk);
    output.extend_from_slice(&png[insert_at..]);
    output
}

fn png_crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffff_u32;
    for byte in bytes {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = if crc & 1 == 1 {
                (crc >> 1) ^ 0xedb8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

fn jpeg_with_orientation_6(width: u32, height: u32) -> Vec<u8> {
    let mut exif = b"Exif\0\0MM\0*\0\0\0\x08".to_vec();
    exif.extend_from_slice(&[0, 1]);
    exif.extend_from_slice(&[0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0]);
    exif.extend_from_slice(&[0, 0, 0, 0]);
    jpeg_with_segment(&sample_jpeg_rgb(width, height), 0xe1, &exif)
}

#[test]
fn tiff_bmp_and_still_gif_adapt_to_jpeg() {
    for input in [
        sample_tiff_rgb(16, 12),
        sample_bmp_rgb(16, 12),
        sample_gif_rgb(16, 12),
    ] {
        let target = format_target("jpeg");
        let plan = plan_for(&input, &target);
        assert!(!plan.noop);
        assert!(!plan.target.first_frame.required);
        let result = execute_image_adaptation(
            &input,
            &target,
            &plan,
            &ImageAdaptOptions::default(),
            &NeverCancelled,
        )
        .unwrap();
        assert_eq!(result.status, AdaptationStatus::Adapted);
        assert_eq!(
            result.output_artifact.image.unwrap().format,
            Some(ImageFormat::Jpeg)
        );
    }
}

#[test]
fn animated_gif_requires_first_frame_consent_then_adapts() {
    let input = sample_animated_gif(12, 8);
    let target = format_target("jpeg");
    let artifact = artifact_from_bytes(None, &input).unwrap();
    assert_eq!(artifact.image.as_ref().unwrap().animated, Some(true));
    let plan = plan_image_adaptation(&artifact, &target).unwrap();
    assert!(plan.target.first_frame.required);
    assert!(!plan.noop);

    let blocked = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap_err();
    assert_eq!(blocked.code, ErrorCode::SecurityBlocked);
    assert!(blocked.message.contains("first_frame_consent"));

    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions {
            first_frame_consent: true,
            ..Default::default()
        },
        &NeverCancelled,
    )
    .unwrap();
    assert_eq!(result.status, AdaptationStatus::Adapted);
    let facts = result.output_artifact.image.unwrap();
    assert_eq!(facts.format, Some(ImageFormat::Jpeg));
    assert_eq!(facts.animated, Some(false));
    assert!(
        result
            .disclosures
            .iter()
            .any(|text| text.contains("first frame"))
    );
}

#[test]
fn confirmed_webp_target_can_emit_webp() {
    let input = sample_png_rgb(16, 12);
    let target = format_target("webp");
    let plan = plan_for(&input, &target);
    assert_eq!(plan.target.format, ImageFormat::Webp);
    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap();
    assert_eq!(
        result.output_artifact.image.unwrap().format,
        Some(ImageFormat::Webp)
    );
}

#[test]
fn a_webp_that_has_to_change_under_a_byte_limit_becomes_a_jpeg_when_it_may() {
    // Written lossless, even a smaller picture can outgrow the lossy WebP it came from.
    let target = |formats: &[&str], bytes: Option<u32>| {
        let mut hard = vec![
            serde_json::json!({"id":"format","field":"image.format","op":"in","value":formats}),
            serde_json::json!({"id":"width","field":"image.width","op":"lte","value":32}),
        ];
        hard.extend(bytes.map(
            |bytes| serde_json::json!({"id":"bytes","field":"file.bytes","op":"lte","value":bytes}),
        ));
        constraints(serde_json::json!(hard))
    };
    let any = ["jpeg", "png", "webp"];
    // Resized, this one is 32 x 24 pixels: 2,304 bytes before any compression.
    let photo = sample_webp_rgb(64, 48);
    for (formats, bytes, expected) in [
        (&any[..], Some(2_000), ImageFormat::Jpeg),
        (&any[..], Some(3_000), ImageFormat::Webp),
        (&any[..], None, ImageFormat::Webp),
        (&["png", "webp"][..], Some(2_000), ImageFormat::Webp),
    ] {
        let plan = plan_for(&photo, &target(formats, bytes));
        assert_eq!(plan.target.format, expected, "{formats:?} {bytes:?}");
    }
    assert!(plan_for(&sample_webp_rgb(16, 12), &target(&any, Some(2_000))).noop);

    // So can a PNG that has to be enlarged.
    let input = sample_png_rgb(32, 24);
    let target = constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":any},
        {"id":"width","field":"image.width","op":"gte","value":64},
        {"id":"bytes","field":"file.bytes","op":"lte","value":2_000}
    ]));
    assert!(input.len() < 2_000);
    assert_eq!(plan_for(&input, &target).target.format, ImageFormat::Jpeg);
}

#[test]
fn a_still_picture_that_already_fits_is_a_noop_in_any_format() {
    let clear = ImageBuffer::from_fn(16, 12, |x, _| {
        Rgba([200, 40, 40, if x < 8 { 0 } else { 255 }])
    });
    let mut clear_gif = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(clear)
        .write_to(&mut clear_gif, EncoderFormat::Gif)
        .unwrap();
    for (input, formats, format) in [
        (sample_gif_rgb(16, 12), vec!["gif"], ImageFormat::Gif),
        (
            clear_gif.into_inner(),
            vec!["gif", "jpeg"],
            ImageFormat::Gif,
        ),
        (sample_bmp_rgb(16, 12), vec!["bmp"], ImageFormat::Bmp),
        (sample_tiff_rgb(16, 12), vec!["tiff"], ImageFormat::Tiff),
    ] {
        let target = constraints(serde_json::json!([
            {"id":"format","field":"image.format","op":"in","value":formats},
            {"id":"width","field":"image.width","op":"lte","value":1000}
        ]));
        let artifact = artifact_from_bytes(None, &input).unwrap();
        let plan = plan_image_adaptation(&artifact, &target)
            .unwrap_or_else(|error| panic!("{formats:?}: {error}"));
        assert!(plan.noop, "{formats:?}");
        assert_eq!(plan.target.format, format);
    }
}

#[test]
fn jpeg_png_or_webp_keeps_jpeg_when_the_source_already_is_jpeg() {
    let input = sample_jpeg_rgb(16, 12);
    let target = constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["jpeg","png","webp"]}
    ]));
    let plan = plan_for(&input, &target);
    assert!(plan.noop);
    assert_eq!(plan.target.format, ImageFormat::Jpeg);
}

fn jpeg_size(image: &DynamicImage, quality: u8) -> u64 {
    let rgb = image.to_rgb8();
    let mut output = Vec::new();
    JpegEncoder::new_with_quality(&mut output, quality)
        .encode(
            rgb.as_raw(),
            rgb.width(),
            rgb.height(),
            ColorType::Rgb8.into(),
        )
        .unwrap();
    output.len() as u64
}

#[test]
fn jpeg_byte_window_between_ladder_steps_is_found_not_skipped() {
    let input = noisy_jpeg(256, 256, 95);
    let decoded = image::load_from_memory(&input).unwrap();
    let (at_80, at_65) = (jpeg_size(&decoded, 80), jpeg_size(&decoded, 65));
    let third = (at_80 - at_65) / 3;
    let (floor, ceiling) = (at_65 + third, at_80 - third);
    let target = constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["jpeg"]},
        {"id":"min","field":"file.bytes","op":"gte","value":floor},
        {"id":"max","field":"file.bytes","op":"lte","value":ceiling}
    ]));
    let plan = plan_for(&input, &target);
    assert_eq!(plan.target.min_bytes, Some(floor));
    assert_eq!(plan.target.max_bytes, Some(ceiling));
    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap();
    let size = result.output.as_ref().unwrap().len() as u64;
    assert!(
        (floor..=ceiling).contains(&size),
        "{size} outside {floor}..={ceiling}"
    );
    let quality = result.stats.jpeg_quality.unwrap();
    assert!(quality > 65 && quality < 80, "quality {quality}");
}

#[test]
fn a_source_below_the_byte_floor_is_refused_not_padded() {
    let input = noisy_jpeg(64, 64, 80);
    let target = constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["jpeg"]},
        {"id":"min","field":"file.bytes","op":"gte","value":input.len() as u64 + 1}
    ]));
    let artifact = artifact_from_bytes(None, &input).unwrap();
    let error = plan_image_adaptation(&artifact, &target).unwrap_err();
    assert_eq!(error.code, ErrorCode::NoValidPlan);
    assert!(error.message.contains("does not pad"));
}

#[test]
fn a_small_source_that_has_to_change_anyway_is_judged_by_its_output() {
    // A signature as a PNG, for a form that takes a JPEG of 3 to 20 KB.
    let input = small_png(400, 400);
    assert!(input.len() < 3_000);
    let target = constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["jpeg"]},
        {"id":"min","field":"file.bytes","op":"gte","value":3_000},
        {"id":"max","field":"file.bytes","op":"lte","value":20_000}
    ]));
    let artifact = artifact_from_bytes(None, &input).unwrap();
    let plan = plan_image_adaptation(&artifact, &target).unwrap();
    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap();
    assert!((3_000..=20_000).contains(&result.output.unwrap().len()));
}

#[test]
fn a_floor_the_jpeg_cannot_reach_is_refused_after_encoding() {
    // The PNG source is above the floor, but even quality 95 JPEG falls below it.
    let input = noisy_png(96, 96);
    let target = constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["jpeg"]},
        {"id":"min","field":"file.bytes","op":"gte","value":input.len() as u64}
    ]));
    let plan = plan_for(&input, &target);
    let error = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap_err();
    assert_eq!(error.code, ErrorCode::NoValidPlan);
    assert!(error.message.contains("does not pad"));
    assert!(error.message.contains("even at the best JPEG quality"));
}

#[test]
fn base64_ceiling_fits_the_encoded_payload() {
    let input = noisy_jpeg(256, 256, 95);
    let limit = input.len() as u64;
    let target = constraints(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["jpeg"]},
        {"id":"b64","field":"file.base64_bytes","op":"lte","value":limit}
    ]));
    let plan = plan_for(&input, &target);
    assert!(!plan.noop, "raw bytes pass but the base64 text does not");
    let result = execute_image_adaptation(
        &input,
        &target,
        &plan,
        &ImageAdaptOptions::default(),
        &NeverCancelled,
    )
    .unwrap();
    let encoded = (result.output.as_ref().unwrap().len() as u64).div_ceil(3) * 4;
    assert!(encoded <= limit);
    assert!(result.report.compatible);
}
