use fitifact_wasm::{
    Photo, adapt_bytes, compile_constraints, compile_profile, compile_requirements, image_limits,
    inspect_bytes, plan_bytes, plan_rgba, sample_animated_gif, sample_bmp_rgb, sample_gif_rgb,
    sample_jpeg_rgb, sample_png_rgb, sample_tiff_rgb, validate_bytes,
};

fn parse(json: &str) -> serde_json::Value {
    serde_json::from_str(json).expect(json)
}

fn constraints(format: &str, width: u32, height: u32) -> String {
    serde_json::json!({
        "schema": "fitifact.constraints/v1",
        "hard": [
            {"id":"format", "field":"image.format", "op":"in", "value":[format]},
            {"id":"width", "field":"image.width", "op":"eq", "value":width},
            {"id":"height", "field":"image.height", "op":"eq", "value":height}
        ],
        "preferences": {"preserve_audio":true, "preserve_resolution":true}
    })
    .to_string()
}

#[test]
fn compile_profile_uses_bundled_yaml() {
    let report = parse(&compile_profile("discord/image-upload"));
    assert_eq!(report["schema"], "fitifact.constraints/v1");
    assert!(
        report["hard"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["field"] == "image.format")
    );
    let nitro = parse(&compile_profile("discord/video-upload-nitro-basic"));
    assert!(
        nitro["hard"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["field"] == "file.bytes" && item["value"] == 50_000_000)
    );
    let missing = parse(&compile_profile("no-such/profile"));
    assert_eq!(missing["schema"], "fitifact.error/v1");
}

#[test]
fn requirements_compile_to_the_core_contract() {
    let report = parse(&compile_requirements("JPEG, exactly 1200 x 630, max 2 MB"));
    assert_eq!(report["schema"], "fitifact.requirements/v1");
    assert_eq!(report["constraints"]["schema"], "fitifact.constraints/v1");
    assert_eq!(report["constraints"]["hard"].as_array().unwrap().len(), 4);
    assert!(report["ambiguities"].as_array().unwrap().is_empty());
}

#[test]
fn complete_consumer_intersection_crosses_the_wasm_contract() {
    let report = parse(&compile_requirements(
        "JPEG or PNG, min 640 x 480, max 1920 x 1080, max 2 MB",
    ));
    let hard = report["constraints"]["hard"].as_array().unwrap();
    assert_eq!(hard.len(), 6);
    assert!(hard.iter().any(|constraint| {
        constraint["field"] == "image.format"
            && constraint["value"] == serde_json::json!(["jpeg", "png"])
    }));
    for (field, op, value) in [
        ("image.width", "gte", 640),
        ("image.height", "gte", 480),
        ("image.width", "lte", 1920),
        ("image.height", "lte", 1080),
        ("file.bytes", "lte", 2_000_000),
    ] {
        assert!(hard.iter().any(|constraint| {
            constraint["field"] == field && constraint["op"] == op && constraint["value"] == value
        }));
    }
}

#[test]
fn browser_resource_limits_are_derived_from_the_core() {
    let limits = parse(&image_limits());
    assert_eq!(limits["schema"], "fitifact.image-limits/v1");
    assert_eq!(limits["max_encoded_bytes"], fitifact::MAX_IMAGE_INPUT_BYTES);
    assert_eq!(limits["max_decoded_pixels"], fitifact::MAX_IMAGE_PIXELS);
}

#[test]
fn malformed_editable_constraints_return_a_structured_error() {
    let report = parse(&compile_constraints(
        r#"{"schema":"fitifact.constraints/v1","hard":[],"preferences":{}}"#,
    ));
    assert_eq!(report["schema"], "fitifact.error/v1");
    assert_eq!(report["code"], "INPUT_INVALID");
}

#[test]
fn custom_constraints_drive_inspect_plan_adapt_and_validate() {
    let source = sample_png_rgb(16, 8);
    let target = constraints("jpeg", 8, 4);
    let planned = parse(&plan_bytes(&source, &target));
    assert_eq!(planned["schema"], "fitifact.web-plan/v1");
    assert_eq!(planned["plan"]["schema"], "fitifact.image-adapt-plan/v1");
    assert_eq!(planned["plan"]["plan"]["schema"], "fitifact.plan/v1");
    assert_eq!(
        planned["plan"]["plan"]["steps"][0]["operation"],
        "image.adapt"
    );
    assert_eq!(planned["inspection"]["image"]["format"], "png");
    assert_eq!(planned["report"]["compatible"], false);
    assert_eq!(planned["plan"]["target"]["width"], 8);
    assert_eq!(planned["plan"]["target"]["format"], "jpeg");

    let adapted = adapt_bytes(&source, &target, r#"{"crop":null,"crop_consent":false}"#);
    let report = parse(&adapted.report_json);
    assert_eq!(report["status"], "adapted");
    let output = adapted.output.expect("adapted bytes");
    assert_eq!(parse(&inspect_bytes(&output))["image"]["format"], "jpeg");
    assert_eq!(parse(&validate_bytes(&output, &target))["compatible"], true);
}

#[test]
fn no_op_returns_no_duplicate_output_buffer() {
    let source = sample_jpeg_rgb(8, 8);
    let target = constraints("jpeg", 8, 8);
    let adapted = adapt_bytes(&source, &target, r#"{"crop":null,"crop_consent":false}"#);
    assert_eq!(parse(&adapted.report_json)["status"], "compatible");
    assert!(adapted.output.is_none());
}

#[test]
fn changed_aspect_requires_explicit_crop_rectangle_and_consent() {
    let source = sample_png_rgb(12, 8);
    let target = constraints("png", 8, 8);
    let planned = parse(&plan_bytes(&source, &target));
    assert_eq!(planned["plan"]["target"]["crop"]["required"], true);

    let blocked = adapt_bytes(&source, &target, r#"{"crop":null,"crop_consent":false}"#);
    assert_eq!(parse(&blocked.report_json)["code"], "SECURITY_BLOCKED");

    let adapted = adapt_bytes(
        &source,
        &target,
        r#"{"crop":{"x":0.16666666666666666,"y":0.0,"width":0.6666666666666666,"height":1.0},"crop_consent":true}"#,
    );
    assert_eq!(parse(&adapted.report_json)["status"], "adapted");
    assert!(adapted.output.is_some());
}

const NO_CONSENT: &str = r#"{"crop":null,"crop_consent":false}"#;

#[test]
fn a_heic_is_judged_as_the_file_the_person_chose_not_as_its_decoded_copy() {
    let rgba: Vec<u8> = (0..64 * 48_u32)
        .flat_map(|i| {
            [
                (i * 37 % 256) as u8,
                (i * 91 % 256) as u8,
                (i * 53 % 256) as u8,
                255,
            ]
        })
        .collect();
    let heic_bytes = 900;
    let limit = |hard: serde_json::Value| {
        serde_json::json!({"schema":"fitifact.constraints/v1","hard":hard}).to_string()
    };

    // A destination that takes any file under a size keeps the original, whatever a PNG copy weighs.
    let any_file = limit(serde_json::json!([
        {"id":"bytes","field":"file.bytes","op":"lte","value":1_000}
    ]));
    let planned_rgba = plan_rgba(rgba.clone(), 64, 48, heic_bytes, None, false, &any_file);
    let planned = parse(&planned_rgba.report_json);
    assert_eq!(planned["report"]["compatible"], true);
    assert_eq!(planned["inspection"]["byte_length"], heic_bytes);
    assert_eq!(planned["inspection"]["image"]["format"], "heif");
    let preview = planned_rgba.preview.expect("encoded PNG preview");
    assert_eq!(&preview[..8], b"\x89PNG\r\n\x1a\n");
    let kept = Photo::from_rgba(rgba.clone(), 64, 48, heic_bytes, None, false)
        .adapt(&any_file, NO_CONSENT);
    assert_eq!(parse(&kept.report_json)["status"], "compatible");
    assert!(kept.output.is_none(), "the original file is the result");

    // A destination without HEIC in its list never accepts the original, however large its limit.
    let jpeg_or_png = limit(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["jpeg","png"]},
        {"id":"bytes","field":"file.bytes","op":"lte","value":1_000_000}
    ]));
    let planned =
        parse(&plan_rgba(rgba.clone(), 64, 48, heic_bytes, None, false, &jpeg_or_png).report_json);
    assert_eq!(planned["report"]["compatible"], false);
    assert_eq!(planned["plan"]["target"]["format"], "jpeg");
    let adapted = Photo::from_rgba(rgba.clone(), 64, 48, heic_bytes, None, false)
        .adapt(&jpeg_or_png, NO_CONSENT);
    let report = parse(&adapted.report_json);
    assert_eq!(report["status"], "adapted");
    assert_eq!(report["output_artifact"]["image"]["width"], 64);
    let output = adapted.output.expect("JPEG output");
    assert_eq!(&output[..3], b"\xff\xd8\xff");
    assert_eq!(
        parse(&validate_bytes(&output, &jpeg_or_png))["compatible"],
        true
    );

    // A PNG is larger than the HEIC it came from, so fitting it may need a smaller picture.
    let png_only = limit(serde_json::json!([
        {"id":"format","field":"image.format","op":"in","value":["png"]},
        {"id":"bytes","field":"file.bytes","op":"lte","value":3_000}
    ]));
    let adapted = Photo::from_rgba(rgba.clone(), 64, 48, heic_bytes, None, false)
        .adapt(&png_only, NO_CONSENT);
    let report = parse(&adapted.report_json);
    assert_eq!(report["status"], "adapted", "{report}");
    assert!(adapted.output.expect("PNG output").len() <= 3_000);
}

#[test]
fn decoded_rgba_rejects_length_mismatch_and_resource_limit() {
    let target = constraints("png", 1, 1);
    let mismatch = Photo::from_rgba(vec![0; 3], 1, 1, 900, None, false)
        .adapt(&target, r#"{"crop":null,"crop_consent":false}"#);
    assert_eq!(parse(&mismatch.report_json)["code"], "INPUT_INVALID");

    let over_limit = Photo::from_rgba(Vec::new(), 6_251, 4_000, 900, None, false)
        .adapt(&target, r#"{"crop":null,"crop_consent":false}"#);
    assert_eq!(parse(&over_limit.report_json)["code"], "INSPECTION_LIMIT");
}

#[test]
fn opaque_decoded_rgba_can_target_jpeg_but_real_alpha_is_preserved_and_refused() {
    let target = constraints("jpeg", 2, 1);
    let opaque = vec![255_u8, 0, 0, 255, 0, 255, 0, 255];
    let planned = parse(&plan_rgba(opaque.clone(), 2, 1, 900, None, false, &target).report_json);
    assert_eq!(planned["plan"]["target"]["format"], "jpeg");
    let adapted = Photo::from_rgba(opaque, 2, 1, 900, None, false)
        .adapt(&target, r#"{"crop":null,"crop_consent":false}"#);
    assert_eq!(parse(&adapted.report_json)["status"], "adapted");
    assert_eq!(&adapted.output.expect("JPEG output")[..3], b"\xff\xd8\xff");

    let translucent = vec![255_u8, 0, 0, 128, 0, 255, 0, 255];
    let blocked = parse(&plan_rgba(translucent, 2, 1, 900, None, false, &target).report_json);
    assert_eq!(blocked["code"], "NO_VALID_PLAN");
}

#[test]
fn one_open_photo_plans_and_adapts() {
    let target = constraints("jpeg", 8, 4);
    let photo = Photo::open(&sample_png_rgb(16, 8));
    assert_eq!(
        parse(&photo.plan(&target))["plan"]["target"]["format"],
        "jpeg"
    );
    let adapted = photo.adapt(&target, NO_CONSENT);
    assert_eq!(parse(&adapted.report_json)["status"], "adapted");
    assert_eq!(&adapted.output.expect("JPEG output")[..3], b"\xff\xd8\xff");

    // A file that cannot be opened says why at either step.
    let broken = Photo::open(b"not a picture");
    assert_eq!(parse(&broken.plan(&target))["schema"], "fitifact.error/v1");
    let broken = broken.adapt(&target, NO_CONSENT);
    assert_eq!(parse(&broken.report_json)["schema"], "fitifact.error/v1");
}

#[test]
fn an_animation_that_fits_is_said_to_fit_although_it_cannot_be_planned_for() {
    let target = |width: u32| {
        serde_json::json!({
            "schema": "fitifact.constraints/v1",
            "hard": [
                {"id":"format", "field":"image.format", "op":"in", "value":["gif"]},
                {"id":"width", "field":"image.width", "op":"lte", "value":width}
            ],
            "preferences": {"preserve_audio":true, "preserve_resolution":true}
        })
        .to_string()
    };
    let photo = Photo::open(&sample_animated_gif(16, 12));
    let roomy = parse(&photo.check(&target(500)));
    assert_eq!(roomy["report"]["compatible"], true);
    assert_eq!(roomy["inspection"]["image"]["format"], "gif");
    assert!(parse(&photo.plan(&target(500)))["code"].is_string());
    let tight = parse(&photo.check(&target(1)));
    assert_eq!(tight["report"]["compatible"], false);
    let broken = parse(&Photo::open(b"GIF89a").check(&target(500)));
    assert!(broken["code"].is_string());
}

#[test]
fn a_heic_photo_in_iphone_colors_comes_out_in_srgb() {
    // What sRGB's pure red is called in Display P3.
    let p3_red = [234_u8, 51, 35, 255].repeat(16 * 16);
    let icc = moxcms::ColorProfile::new_display_p3().encode().unwrap();
    let photo = Photo::from_rgba(p3_red, 16, 16, 900, Some(icc), false);
    let target = constraints("png", 16, 16);
    let planned = parse(&photo.plan(&target));
    assert!(planned["plan"]["warnings"].to_string().contains("sRGB"));
    let adapted = photo.adapt(&target, NO_CONSENT);
    let report = parse(&adapted.report_json);
    assert!(report["disclosures"].to_string().contains("sRGB"));
    let output = image::load_from_memory(&adapted.output.expect("PNG output")).unwrap();
    let [red, green, blue] = output.to_rgb8().get_pixel(8, 8).0;
    assert!(
        red >= 253 && green <= 3 && blue <= 3,
        "{red} {green} {blue}"
    );
}

#[test]
fn a_heic_with_more_pictures_says_what_a_changed_copy_leaves_out() {
    let open = |extra| Photo::from_rgba(vec![255; 16 * 16 * 4], 16, 16, 900, None, extra);
    let target = constraints("jpeg", 16, 16);
    for extra in [true, false] {
        let planned = parse(&open(extra).plan(&target));
        let warnings = planned["plan"]["warnings"].to_string();
        assert_eq!(warnings.contains("second picture"), extra, "{warnings}");
        let report = parse(&open(extra).adapt(&target, NO_CONSENT).report_json);
        let disclosures = report["disclosures"].to_string();
        assert_eq!(disclosures.contains("second picture"), extra);
    }
}

#[test]
fn video_bytes_stay_explicitly_unsupported() {
    let mut bytes = vec![0_u8; 12];
    bytes[4..8].copy_from_slice(b"ftyp");
    bytes[8..12].copy_from_slice(b"isom");
    let inspected = parse(&inspect_bytes(&bytes));
    assert_eq!(inspected["schema"], "fitifact.error/v1");
    assert_eq!(inspected["code"], "INSPECTION_UNSUPPORTED");
}

#[test]
fn crate_surface_never_constructs_a_media_runtime() {
    let lib = include_str!("../src/lib.rs");
    assert!(!lib.contains("FfmpegProvider"));
    assert!(!lib.to_ascii_lowercase().contains("ffmpeg.wasm"));
}

#[test]
fn tiff_bmp_gif_and_webp_cross_the_wasm_boundary() {
    let jpeg = serde_json::json!({
        "schema": "fitifact.constraints/v1",
        "hard": [{"id":"format","field":"image.format","op":"in","value":["jpeg"]}],
        "preferences": {"preserve_audio":true, "preserve_resolution":true}
    })
    .to_string();
    for source in [
        sample_tiff_rgb(8, 8),
        sample_bmp_rgb(8, 8),
        sample_gif_rgb(8, 8),
    ] {
        let adapted = adapt_bytes(&source, &jpeg, r#"{"crop":null,"crop_consent":false}"#);
        assert_eq!(parse(&adapted.report_json)["status"], "adapted");
        assert_eq!(
            parse(&inspect_bytes(&adapted.output.expect("jpeg output")))["image"]["format"],
            "jpeg"
        );
    }

    let webp_target = serde_json::json!({
        "schema": "fitifact.constraints/v1",
        "hard": [{"id":"format","field":"image.format","op":"in","value":["webp"]}],
        "preferences": {"preserve_audio":true, "preserve_resolution":true}
    })
    .to_string();
    let webp_out = adapt_bytes(
        &sample_png_rgb(8, 8),
        &webp_target,
        r#"{"crop":null,"crop_consent":false}"#,
    );
    assert_eq!(parse(&webp_out.report_json)["status"], "adapted");
    assert_eq!(
        parse(&inspect_bytes(&webp_out.output.expect("webp output")))["image"]["format"],
        "webp"
    );

    let animated = sample_animated_gif(8, 8);
    let blocked = adapt_bytes(&animated, &jpeg, r#"{"crop":null,"crop_consent":false}"#);
    assert_eq!(parse(&blocked.report_json)["code"], "SECURITY_BLOCKED");
    let consented = adapt_bytes(
        &animated,
        &jpeg,
        r#"{"crop":null,"crop_consent":false,"first_frame_consent":true}"#,
    );
    assert_eq!(parse(&consented.report_json)["status"], "adapted");
}

#[test]
fn webp_tokens_compile_through_wasm_requirements() {
    let report = parse(&compile_requirements("JPG, PNG, or WebP, max 2 MB"));
    let hard = report["constraints"]["hard"].as_array().unwrap();
    assert!(hard.iter().any(|constraint| {
        constraint["field"] == "image.format"
            && constraint["value"] == serde_json::json!(["jpeg", "png", "webp"])
    }));
}
