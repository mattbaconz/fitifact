use fitifact::constraints::{ConstraintValue, Field, Operator};
use fitifact::requirements::{REQUIREMENTS_SCHEMA, parse_image_requirements};

#[test]
fn parses_supported_image_language_with_normalized_constraints_and_spans() {
    let input = "JPEG or PNG, under 1.5 MiB, exactly 1200×630 pixels, minimum height 600; keep faces centered";
    let parsed = parse_image_requirements(input).unwrap();
    assert_eq!(
        serde_json::to_value(&parsed).unwrap()["schema"],
        REQUIREMENTS_SCHEMA
    );
    let constraints = parsed.constraints.unwrap();
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageFormat
            && constraint.value == ConstraintValue::List(vec!["jpeg".into(), "png".into()])
    }));
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::FileBytes
            && constraint.value == ConstraintValue::Integer(1_572_864)
    }));
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageWidth
            && constraint.op == Operator::Eq
            && constraint.value == ConstraintValue::Integer(1200)
    }));
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageHeight
            && constraint.op == Operator::Gte
            && constraint.value == ConstraintValue::Integer(600)
    }));
    assert!(parsed.source_spans.iter().all(|span| {
        input[span.start..span.end] == span.text && !span.constraint_ids.is_empty()
    }));
    assert_eq!(parsed.unresolved.len(), 1);
    assert_eq!(parsed.unresolved[0].text, "keep faces centered");
}

#[test]
fn format_alternatives_do_not_swallow_intervening_dimension_evidence() {
    let input = "JPEG, exactly 1200×630, or PNG";
    let parsed = parse_image_requirements(input).unwrap();
    let constraints = parsed.constraints.unwrap();
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageFormat
            && constraint.value == ConstraintValue::List(vec!["jpeg".into(), "png".into()])
    }));
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageWidth
            && constraint.op == Operator::Eq
            && constraint.value == ConstraintValue::Integer(1200)
    }));
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageHeight
            && constraint.op == Operator::Eq
            && constraint.value == ConstraintValue::Integer(630)
    }));
    assert!(parsed.ambiguities.is_empty());
    assert!(parsed.unresolved.is_empty());
    assert!(parsed.source_spans.iter().all(|span| {
        span.text == "JPEG" || span.text == "PNG" || span.text == "exactly 1200×630"
    }));
}

#[test]
fn words_containing_or_are_not_format_alternative_connectors() {
    let parsed = parse_image_requirements("JPEG for PNG").unwrap();
    assert!(parsed.constraints.is_none());
    assert_eq!(parsed.ambiguities.len(), 1);
    assert_eq!(parsed.unresolved[0].text, "for");
}

#[test]
fn jpg_is_canonicalized_and_decimal_bytes_are_exact() {
    let parsed = parse_image_requirements("JPG; maximum file size 2.25 MB").unwrap();
    let constraints = parsed.constraints.unwrap();
    assert_eq!(
        constraints
            .hard
            .iter()
            .find(|constraint| constraint.field == Field::ImageFormat)
            .unwrap()
            .value,
        ConstraintValue::List(vec!["jpeg".into()])
    );
    assert_eq!(
        constraints
            .hard
            .iter()
            .find(|constraint| constraint.field == Field::FileBytes)
            .unwrap()
            .value,
        ConstraintValue::Integer(2_250_000)
    );
}

#[test]
fn adjacent_short_size_and_dimension_rules_do_not_overlap() {
    let parsed = parse_image_requirements("JPEG, max 2 MB, max 2000 x 2000").unwrap();
    let constraints = parsed.constraints.unwrap();
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::FileBytes
            && constraint.value == ConstraintValue::Integer(2_000_000)
    }));
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageWidth
            && constraint.op == Operator::Lte
            && constraint.value == ConstraintValue::Integer(2000)
    }));
    assert!(parsed.unresolved.is_empty());
}

#[test]
fn min_and_max_dimension_language_compiles_to_ranges() {
    let parsed = parse_image_requirements(
        "width at least 640 px, width no more than 1920 pixels, at most 1080 high",
    )
    .unwrap();
    let constraints = parsed.constraints.unwrap();
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageWidth && constraint.op == Operator::Gte
    }));
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageWidth && constraint.op == Operator::Lte
    }));
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageHeight && constraint.op == Operator::Lte
    }));
}

#[test]
fn symbolic_minimum_and_maximum_dimensions_are_deterministic() {
    let parsed = parse_image_requirements("width >= 640, height <= 1080").unwrap();
    let constraints = parsed.constraints.unwrap();
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageWidth && constraint.op == Operator::Gte
    }));
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageHeight && constraint.op == Operator::Lte
    }));
    assert!(parsed.unresolved.is_empty());
}

#[test]
fn ambiguous_formats_and_unsupported_rules_are_never_silently_inferred() {
    let parsed = parse_image_requirements("JPEG and PNG with a transparent background").unwrap();
    assert_eq!(parsed.ambiguities.len(), 1);
    assert!(parsed.constraints.is_none());
    assert_eq!(parsed.unresolved[0].text, "with a transparent background");
}

#[test]
fn malformed_or_contradictory_numeric_targets_are_rejected() {
    assert!(parse_image_requirements("maximum 0×800").is_err());
    assert!(parse_image_requirements("max 0.0000001 MB").is_err());
    assert!(parse_image_requirements("minimum width 1200, maximum width 1000").is_err());
}

#[test]
fn recognizable_malformed_numeric_language_is_rejected_not_unresolved() {
    for input in [
        "maximum width 12.5",
        "maximum width - 12",
        "height at most nope",
        "exactly 12.5×630",
        "exactly - 1200×630",
        "exactly 1200×630.5",
        "max 1.2.3 MiB",
        "max 1,5 MiB",
        "max .5 MB",
        "max - 1 MB",
        "max 1.5 bytes",
    ] {
        let error = parse_image_requirements(input).unwrap_err();
        assert_eq!(error.code, fitifact::ErrorCode::InputInvalid, "{input}");
    }
}

#[test]
fn unsupported_prose_with_an_x_suffix_remains_unresolved() {
    let parsed = parse_image_requirements("make it 2x faster").unwrap();
    assert!(parsed.constraints.is_none());
    assert!(parsed.source_spans.is_empty());
    assert_eq!(parsed.unresolved[0].text, "make it 2x faster");
}

#[test]
fn dimension_qualified_incomplete_exact_pair_is_rejected() {
    let error = parse_image_requirements("exactly 2x").unwrap_err();
    assert_eq!(error.code, fitifact::ErrorCode::InputInvalid);
}

#[test]
fn no_supported_rule_returns_only_unresolved_text() {
    let parsed = parse_image_requirements("make it beautiful").unwrap();
    assert!(parsed.constraints.is_none());
    assert!(parsed.source_spans.is_empty());
    assert_eq!(parsed.unresolved[0].text, "make it beautiful");
}

#[test]
fn rejection_messages_compile_without_a_review_click() {
    let square =
        parse_image_requirements("Photo must be JPG. Maximum 500KB. 600×600 pixels.").unwrap();
    assert!(square.ambiguities.is_empty());
    let constraints = square.constraints.unwrap();
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageFormat
            && constraint.value == ConstraintValue::List(vec!["jpeg".into()])
    }));
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::FileBytes
            && constraint.value == ConstraintValue::Integer(500_000)
    }));
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageWidth
            && constraint.op == Operator::Eq
            && constraint.value == ConstraintValue::Integer(600)
    }));
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageHeight
            && constraint.op == Operator::Eq
            && constraint.value == ConstraintValue::Integer(600)
    }));

    let alternatives =
        parse_image_requirements("Unsupported file. Image must be JPEG or PNG. Max 2 MB.").unwrap();
    assert!(alternatives.ambiguities.is_empty());
    let constraints = alternatives.constraints.unwrap();
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageFormat
            && constraint.value == ConstraintValue::List(vec!["jpeg".into(), "png".into()])
    }));
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::FileBytes
            && constraint.value == ConstraintValue::Integer(2_000_000)
    }));
}

#[test]
fn webp_gif_tiff_and_bmp_tokens_compile_as_format_alternatives() {
    let parsed = parse_image_requirements("JPG, PNG, or WebP, max 2 MB").unwrap();
    let constraints = parsed.constraints.unwrap();
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageFormat
            && constraint.value
                == ConstraintValue::List(vec!["jpeg".into(), "png".into(), "webp".into()])
    }));
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::FileBytes
            && constraint.value == ConstraintValue::Integer(2_000_000)
    }));

    let extra = parse_image_requirements("GIF, TIFF, or BMP").unwrap();
    let formats = extra
        .constraints
        .unwrap()
        .hard
        .into_iter()
        .find(|constraint| constraint.field == Field::ImageFormat)
        .unwrap()
        .value;
    assert_eq!(
        formats,
        ConstraintValue::List(vec!["bmp".into(), "gif".into(), "tiff".into()])
    );
}

fn byte_rules(input: &str) -> Vec<(Operator, u64)> {
    let parsed = parse_image_requirements(input).unwrap();
    assert!(
        parsed.unresolved.is_empty(),
        "{input}: {:?}",
        parsed.unresolved
    );
    let mut rules: Vec<_> = parsed
        .constraints
        .unwrap()
        .hard
        .into_iter()
        .filter(|constraint| constraint.field == Field::FileBytes)
        .map(|constraint| match constraint.value {
            ConstraintValue::Integer(value) => (constraint.op, value),
            other => panic!("unexpected byte value {other:?}"),
        })
        .collect();
    rules.sort_by_key(|(_, value)| *value);
    rules
}

#[test]
fn byte_floors_and_windows_compile_to_gte_and_lte() {
    let window = vec![(Operator::Gte, 20_000), (Operator::Lte, 50_000)];
    for input in [
        "JPEG 20-50 KB",
        "JPEG 20 KB to 50 KB",
        "JPEG between 20 and 50 KB",
        "JPEG from 20 to 50 KB",
        "JPEG, min 20 KB, max 50 KB",
        "JPEG, at least 20 KB, no more than 50 KB",
        "JPEG, 20 KB minimum, 50 KB maximum",
    ] {
        assert_eq!(byte_rules(input), window, "{input}");
    }
    assert_eq!(
        byte_rules("PNG, no less than 1 MB"),
        vec![(Operator::Gte, 1_000_000)]
    );
}

#[test]
fn a_dimension_minimum_does_not_turn_a_byte_ceiling_into_a_floor() {
    let parsed = parse_image_requirements("min width 600 px, 50 KB max").unwrap();
    let constraints = parsed.constraints.unwrap();
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::FileBytes
            && constraint.op == Operator::Lte
            && constraint.value == ConstraintValue::Integer(50_000)
    }));
    assert!(constraints.hard.iter().any(|constraint| {
        constraint.field == Field::ImageWidth && constraint.op == Operator::Gte
    }));
}

#[test]
fn a_dimension_before_a_dash_is_not_a_byte_range() {
    let parsed = parse_image_requirements("1200x630 \u{2013} 2 MB max").unwrap();
    let constraints = parsed.constraints.unwrap();
    let bytes: Vec<_> = constraints
        .hard
        .iter()
        .filter(|constraint| constraint.field == Field::FileBytes)
        .collect();
    assert_eq!(bytes.len(), 1);
    assert_eq!(bytes[0].op, Operator::Lte);
    assert_eq!(bytes[0].value, ConstraintValue::Integer(2_000_000));
}

#[test]
fn an_inverted_byte_window_is_rejected() {
    assert!(parse_image_requirements("JPEG 50-20 KB").is_err());
}

/// The hard constraints of `text` as "field op value" lines, for compact comparisons.
fn rules(text: &str) -> Vec<String> {
    let parsed = parse_image_requirements(text).expect(text);
    assert!(
        parsed.ambiguities.is_empty(),
        "{text}: {:?}",
        parsed.ambiguities
    );
    let value = serde_json::to_value(parsed.constraints).unwrap();
    value["hard"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|rule| {
            format!(
                "{} {} {}",
                rule["field"].as_str().unwrap(),
                rule["op"].as_str().unwrap(),
                rule["value"]
            )
        })
        .collect()
}

#[test]
fn accepted_type_lists_from_upload_forms_mean_alternatives() {
    for text in [
        "Upload failed. Accepted file types: JPG, PNG.",
        "File type not supported. Please upload JPG, PNG",
        "Allowed types: png jpg jpeg.",
        "Accepted formats: .jpg, .jpeg, .png",
        "JPEG and PNG formats are accepted",
        "Accepted: JPG, PDF, PNG",
        "Only JPG, JPEG & PNG files are allowed",
    ] {
        assert_eq!(rules(text), [r#"image.format in ["jpeg","png"]"#], "{text}");
    }
}

#[test]
fn refused_type_lists_stay_ambiguous() {
    for text in [
        "PNG, WebP not supported",
        "Invalid file types: PNG, WebP",
        "JPG, not PNG",
        "You can't upload PNG, WebP",
        "Send JPG only, PNG files are too big",
    ] {
        let parsed = parse_image_requirements(text).unwrap();
        assert_eq!(parsed.ambiguities.len(), 1, "{text}");
        assert!(parsed.constraints.is_none(), "{text}");
    }
}

#[test]
fn everyday_limit_wording_is_a_limit() {
    for text in [
        "less than 240 KB",
        "Photo must be smaller than 240 KB",
        "less than or equal to 240 KB",
        "up to 240 KB",
        "below 240 KB",
        "File size must not exceed 240 KB",
        "File can't exceed 240 KB",
        "must never exceed 240 KB",
        "Animation: no, under 240 KB",
        "The file exceeds 240 KB",
        "must not be larger than 240 KB",
        "no bigger than 240 KB",
        "not more than 240 KB",
        "240 KB or less",
        "240 KB or smaller",
        "< 240 KB",
    ] {
        assert_eq!(rules(text), ["file.bytes lte 240000"], "{text}");
    }
    for text in [
        "not less than 10 KB",
        "must not be smaller than 10 KB",
        "must not be below 10 KB",
        "must never be under 10 KB",
        "cannot be under 10 KB",
        "10 KB or more",
    ] {
        assert_eq!(rules(text), ["file.bytes gte 10000"], "{text}");
    }
    assert_eq!(
        rules("must not be below 20 KB and must not exceed 50 KB"),
        ["file.bytes gte 20000", "file.bytes lte 50000"]
    );
}

#[test]
fn a_refused_size_turns_around_and_a_complaint_sets_no_limit() {
    for text in [
        "Files larger than 2 MB will be rejected",
        "Files over 2 MB are not accepted",
        "Photos bigger than 2 MB won't be uploaded",
        "We don't accept files larger than 2 MB",
        "Do not upload files over 2 MB",
        "No files larger than 2 MB",
        "not over 2 MB",
        "Your photo could not be uploaded because it is larger than 2 MB",
        "Make sure your file is smaller than 2 MB",
        "Please check that the image is under 2 MB",
        "Use files under 2 MB or they will be rejected",
        "Files must be smaller than 2 MB or they will be rejected",
        "Your file is larger than the limit of 2 MB",
        "Maximum file size is less than 2 MB",
    ] {
        assert_eq!(rules(text), ["file.bytes lte 2000000"], "{text}");
    }
    for text in [
        "Photos smaller than 20 KB will be rejected",
        "Files under 20 KB are not accepted",
        "Do not upload photos smaller than 20 KB",
        "Photo must be larger than 20 KB",
        "Make sure your file is larger than 20 KB",
        "Your photo is smaller than the minimum of 20 KB",
        "Your photo can't be uploaded because it is smaller than 20 KB",
    ] {
        assert_eq!(rules(text), ["file.bytes gte 20000"], "{text}");
    }
    for text in [
        "Images smaller than 300x300 or larger than 2000x2000 will be rejected",
        "must not be smaller than 300x300 or larger than 2,000 x 2,000 px",
        "must be larger than 300x300 and smaller than 2000x2000",
    ] {
        assert_eq!(
            rules(text),
            [
                "image.width gte 300",
                "image.height gte 300",
                "image.width lte 2000",
                "image.height lte 2000",
            ],
            "{text}"
        );
    }
    assert_eq!(
        rules("Images less than 600 px wide are rejected"),
        ["image.width gte 600"]
    );
    // It may ask for a smaller file or complain about a small one.
    for text in [
        "File is smaller than 20 KB",
        "Photo size is under 20 KB",
        "Invalid file size: less than 20 KB",
        "Your photo is larger than 2 MB",
        "Check if your photo is larger than 2 MB",
        "Image is smaller than 300x300",
        "The image is under 300x300 pixels",
        "Your image is less than 300 px wide",
    ] {
        let parsed = parse_image_requirements(text).unwrap();
        assert!(parsed.constraints.is_none(), "{text}");
        assert!(!parsed.unresolved.is_empty(), "{text}");
    }
}

#[test]
fn a_dimension_limit_is_never_read_as_an_exact_size() {
    for text in [
        "up to 600 x 600",
        "less than 600x600 px",
        "no larger than 600x600",
        "must not exceed 600x600 pixels",
        "600x600 px or smaller",
    ] {
        assert_eq!(
            rules(text),
            ["image.width lte 600", "image.height lte 600"],
            "{text}"
        );
    }
    assert_eq!(
        rules("600x600 or larger"),
        ["image.width gte 600", "image.height gte 600"]
    );
    assert_eq!(
        rules("must not be under 600x600"),
        ["image.width gte 600", "image.height gte 600"]
    );
    assert_eq!(rules("width up to 600 px"), ["image.width lte 600"]);
    assert_eq!(rules("less than 600 px wide"), ["image.width lte 600"]);
    // A floor in a rule, a ceiling in a rejection: left unresolved instead of guessed.
    for text in [
        "larger than 600x600",
        "larger than 5 MB",
        "must exceed 5 MB",
    ] {
        let parsed = parse_image_requirements(text).unwrap();
        assert!(parsed.constraints.is_none(), "{text}");
        assert!(!parsed.unresolved.is_empty(), "{text}");
    }
}

#[test]
fn upload_box_wording_is_a_limit() {
    for (text, bytes) in [
        // A refusal names the file's own size first, and that is never the limit.
        (
            "The file is too big (4.2 MB). Max filesize: 2 MB.",
            2_000_000,
        ),
        ("File is too big (3.05MiB). Max filesize: 1MiB.", 1_048_576),
        ("Your photo is 8 MB\nMaximum is 5 MB", 5_000_000),
        ("5MB file size limit", 5_000_000),
        ("5 MB upload limit", 5_000_000),
        ("10MB per file max", 10_000_000),
        ("Up to 5 files, 10 MB each", 10_000_000),
        ("JPG or PNG, 10MB per image", 10_000_000),
        ("10 MB/file", 10_000_000),
        ("10 MB per second", 0),
        ("Uploads are limited to 8MB", 8_000_000),
        ("upto 5 MB", 5_000_000),
        ("File size should be within 100 KB", 100_000),
        ("Max size of 800K", 800_000),
        ("Max file size: 2M", 2_000_000),
        ("Maximum size is 2 megabytes", 2_000_000),
        ("up to 1 megabyte", 1_000_000),
        ("no more than 500 kilobytes", 500_000),
        ("The file must not exceed 5242880 bytes", 5_242_880),
        ("5 MB file, max 800x400", 0),
    ] {
        let limits: Vec<_> = rules(text)
            .into_iter()
            .filter(|rule| rule.starts_with("file.bytes"))
            .collect();
        let expected: Vec<_> = (bytes > 0)
            .then(|| format!("file.bytes lte {bytes}"))
            .into_iter()
            .collect();
        assert_eq!(limits, expected, "{text}");
    }
    // The next rule's own qualifier does not swallow the size before it.
    assert_eq!(
        rules("up to 5 MB max 800x400"),
        [
            "image.width lte 800",
            "image.height lte 400",
            "file.bytes lte 5000000"
        ]
    );
    // K and M are sizes only where the text speaks of a size, and 4K and 8K are resolutions.
    for text in ["max 4K", "max size 4K", "max 10M pixels", "at most 3 m"] {
        assert!(rules(text).is_empty(), "{text}");
    }
}

#[test]
fn pixel_sizes_are_read_the_way_forms_write_them() {
    let exact = ["image.width eq 200", "image.height eq 230"];
    for text in [
        "Width: 200px Height: 230px",
        "width 200 pixels, height 230 pixels",
        "Width: 200, Height: 230",
        "Height: 230px, width: 200px",
        "200px wide and 230px high",
        "200px wide x 230px tall",
        "200px width 230px height",
        "200 px in width and 230 px in height",
        "200px x 230px",
        "200 px × 230 px",
        "200*230 px",
        "200 by 230 pixels",
        "200 (width) x 230 (height)",
        "230px (H) x 200px (W)",
        "Height x width: 230 x 200",
        "Image must be 200x230.",
        "JPG - 200x230 px",
        "- 200x230 px\n- one photo",
    ] {
        let mut read = rules(text);
        read.retain(|rule| !rule.starts_with("image.format"));
        read.sort_by_key(|rule| rule.starts_with("image.height"));
        assert_eq!(read, exact, "{text}");
    }
    let range = [
        "image.width gte 600",
        "image.width lte 1200",
        "image.height gte 600",
        "image.height lte 1200",
    ];
    for text in [
        "between 600x600 and 1200x1200 pixels",
        "from 600x600 to 1200x1200 px",
        "600x600 - 1200x1200",
        "600x600px to 1200x1200px",
        "min. 600x600, max. 1200x1200",
        "600x600 min, 1200x1200 max",
        "600x600 px min. 1200x1200 px max.",
        "width between 600 and 1200 pixels, height between 600 and 1200 pixels",
        "Width: 600-1200px, Height: 600-1200px",
        "600 to 1200 pixels wide, 600 to 1200 pixels high",
        "width and height at least 600 px and at most 1200 px",
    ] {
        let mut read = rules(text);
        read.sort_by_key(|rule| (rule.starts_with("image.height"), rule.contains("lte")));
        assert_eq!(read, range, "{text}");
    }
    assert_eq!(
        rules("Dimensions up to 1,200 x 1,000 px"),
        ["image.width lte 1200", "image.height lte 1000"]
    );
    assert_eq!(rules("height 600 px or more"), ["image.height gte 600"]);
}

#[test]
fn a_pixel_limit_reaches_its_number_past_the_words_between() {
    for text in [
        "max width 1920px, height 1080px",
        "Width: 1920px max, Height: 1080px max",
        "Maximum dimensions: width 1920px, height 1080px",
        "at most 1920 px wide and 1080 px high",
        "1920x1080 max",
        "1920x1080 px (maximum)",
        "Maximum size: 1920x1080",
        "Max. resolution 1920 x 1080 pixels",
        "The maximum allowed image size is 1920x1080 pixels.",
        "Must not exceed a size of 1920x1080",
        "Max width x height: 1920 x 1080",
        "≤ 1920x1080",
        "Your image is 4032x3024, the maximum is 1920x1080",
        "Maximum acceptable dimensions are 1920 x 1080 pixels",
        "Max. accepted resolution 1920 x 1080 pixels",
        "Maximum accepted dimensions (width x height): 1920 x 1080",
        "Maximum accepted dimensions\n1920 x 1080",
        "Size limit 1920x1080 px",
        "Images are limited to 1920x1080 px",
        "Within 1920x1080 pixels",
    ] {
        assert_eq!(
            rules(text),
            ["image.width lte 1920", "image.height lte 1080"],
            "{text}"
        );
    }
    for text in [
        "Width and height must be at least 600 px",
        "Minimum width & height: 600px",
        "min width/height 600",
        "Min size 600x600",
        "Minimum acceptable dimensions are 600 x 600 pixels.",
        "Minimum size of your profile picture: 600x600",
    ] {
        assert_eq!(
            rules(text),
            ["image.width gte 600", "image.height gte 600"],
            "{text}"
        );
    }
    assert_eq!(
        rules("Width: 600px, max height: 800px"),
        ["image.width eq 600", "image.height lte 800"]
    );
    for text in ["Max 5 photos of 600x600 px", "Max one photo of 600x600 px"] {
        assert_eq!(
            rules(text),
            ["image.width eq 600", "image.height eq 600"],
            "{text}"
        );
    }
    assert_eq!(
        rules("600x600 px max file size 5 MB"),
        [
            "image.width eq 600",
            "image.height eq 600",
            "file.bytes lte 5000000"
        ]
    );
    assert_eq!(
        rules("5 MB max. 600x600 px min."),
        [
            "image.width gte 600",
            "image.height gte 600",
            "file.bytes lte 5000000"
        ]
    );
}

#[test]
fn a_print_a_shape_or_a_count_is_not_a_pixel_size() {
    for text in [
        "2 x 2 inches",
        "2x2 inch",
        "35x45mm",
        "35 x 45 mm",
        "3.5 x 4.5 cm",
        "3.5cm x 4.5cm",
        "at least 35x45 mm",
        "max width 3.5 cm",
        "Width: 35 mm",
        "35 to 45 mm wide",
        "3x4",
        "35x45",
        "4x6 print",
        "16x9",
        "max 2 x 5 MB files",
        "at least 3 high quality photos",
        "up to 20 high-resolution images",
        "width: 100%",
        "> 600x600",
        "The maximum width of your photo does not matter",
    ] {
        let parsed = parse_image_requirements(text).expect(text);
        assert!(
            parsed.constraints.is_none(),
            "{text}: {:?}",
            parsed.constraints
        );
        assert!(!parsed.unresolved.is_empty(), "{text}");
    }
    assert_eq!(
        rules("Passport photo 3.5 x 4.5 cm, JPG, max 100 KB"),
        [r#"image.format in ["jpeg"]"#, "file.bytes lte 100000"]
    );
    assert_eq!(
        rules("2 x 2 inches (600x600 pixels)"),
        ["image.width eq 600", "image.height eq 600"]
    );
    for text in ["Favicon 16x16", "Icon 32x32 or a smaller file"] {
        assert_eq!(rules(text).len(), 2, "{text}");
    }
}

#[test]
fn a_size_limit_never_borrows_a_count_or_another_clause() {
    for (text, rule) in [
        ("Max 1,024 KB", "file.bytes lte 1024000"),
        ("at most 5,242,880 bytes", "file.bytes lte 5242880"),
        ("- JPG or PNG\n- 5 MB max", "file.bytes lte 5000000"),
        ("PNG - 5 MB max", "file.bytes lte 5000000"),
        ("Max size (in MB): 5 MB", "file.bytes lte 5000000"),
        (
            "Maximum allowed size for a single file is 5 MB",
            "file.bytes lte 5000000",
        ),
        ("600x600,500 KB max", "file.bytes lte 500000"),
        ("Max 20-50 KB", "file.bytes gte 20000"),
        ("at least one photo, 5 MB each", "file.bytes lte 5000000"),
    ] {
        assert!(
            rules(text).contains(&rule.to_string()),
            "{text}: {:?}",
            rules(text)
        );
    }
    assert!(rules("Max 3 files, 5 MB").is_empty());
}

#[test]
fn a_size_limit_next_to_a_type_list_refuses_no_type() {
    for text in [
        "JPG, PNG, not larger than 5 MB",
        "JPG, PNG files must not exceed 5 MB",
        "JPG or PNG, no more than 5 MB",
        "JPG, PNG no bigger than 5 MB",
    ] {
        assert_eq!(
            rules(text),
            [
                r#"image.format in ["jpeg","png"]"#,
                "file.bytes lte 5000000"
            ],
            "{text}"
        );
    }
}

#[test]
fn a_refused_type_is_not_the_one_to_send() {
    for text in [
        "GIF files are not allowed",
        "GIF not supported",
        "GIF images aren't accepted",
        "Unsupported format: GIF",
        "Invalid file type: GIF",
        "We don't support GIF",
        "We don't accept GIF or BMP files",
        "GIF and WebP are not supported",
        "No GIF files",
        "No GIFs or WebP",
        "Any image except GIF",
    ] {
        let parsed = parse_image_requirements(text).unwrap();
        assert_eq!(parsed.ambiguities.len(), 1, "{text}");
        assert!(parsed.constraints.is_none(), "{text}");
    }
    let parsed = parse_image_requirements("PNG is not supported").unwrap();
    assert_eq!(
        parsed.ambiguities[0].message,
        "This says \"PNG\" isn't accepted, but not what is. Write the formats you can send, for example: JPG."
    );
    for text in [
        "Invalid file type, please upload a JPG",
        "Unsupported file type: please use JPG",
        "This is not a valid JPG",
        "The file is not a JPG",
        "JPG, not larger than 5 MB",
        "JPG only, no exceptions",
        "PDF not accepted, JPG only",
        "Files other than JPG will be rejected",
        "We don't accept files other than JPG",
        "All files except JPG are rejected",
        "Nothing except JPG is accepted",
        "JPG only. GIF is not supported.",
    ] {
        assert!(
            rules(text).contains(&r#"image.format in ["jpeg"]"#.to_string()),
            "{text}"
        );
    }
    assert_eq!(
        rules("JPG or PNG only. GIF is not supported."),
        [r#"image.format in ["jpeg","png"]"#]
    );
    assert_eq!(
        rules("Upload JPEGs or PNGs"),
        [r#"image.format in ["jpeg","png"]"#]
    );
}
