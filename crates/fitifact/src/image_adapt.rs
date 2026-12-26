use std::borrow::Cow;
use std::io::Cursor;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{ColorType, DynamicImage, GenericImageView, ImageFormat as EncoderFormat, RgbImage};
use serde::{Deserialize, Serialize};

use crate::adapt::AdaptationStatus;
use crate::artifact::{Artifact, Family, ImageFormat};
use crate::capability::TransformId;
use crate::check::{CompatibilityReport, check};
use crate::constraints::{ConstraintSet, ConstraintValue, Field, Operator};
use crate::contract::ImageAdaptPlanSchema;
use crate::error::{Error, ErrorCode, Result};
use crate::image::{
    DecodedImage, METADATA_NOTE, artifact_from_bytes, contains_image_metadata,
    enforce_decoded_limit, enforce_encoded_limit, inspect_image, open_image,
};
use crate::plan::{
    ExpectedFact, ExpectedValue, PLANNER_VERSION, Plan, PlanReason, PlanStep, PreservationClaim,
    StepTarget,
};

const BEST_JPEG_QUALITY: u8 = 95;
const LOWEST_JPEG_QUALITY: u8 = 50;
const MAX_JPEG_ENCODINGS: u8 = 12;
const MAX_DIMENSION_REDUCTIONS: u8 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImageMetadataBehavior {
    PreserveUnchanged,
    NormalizeOrientationAndStrip,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ImageAdaptOperation {
    #[serde(rename = "image.adapt")]
    ImageAdapt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImagePreservationClaim {
    SourceFormat,
    Dimensions,
    AspectRatio,
    Alpha,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImageCropRequirement {
    pub required: bool,
    pub explicit_consent_required: bool,
    pub target_aspect_width: u32,
    pub target_aspect_height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ImageFirstFrameRequirement {
    pub required: bool,
    pub explicit_consent_required: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImageAdaptTarget {
    pub format: ImageFormat,
    pub width: u32,
    pub height: u32,
    pub max_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_bytes: Option<u64>,
    pub preservation: Vec<ImagePreservationClaim>,
    pub metadata: ImageMetadataBehavior,
    pub quality_warnings: Vec<String>,
    pub upscale_warnings: Vec<String>,
    pub crop: ImageCropRequirement,
    #[serde(default)]
    pub first_frame: ImageFirstFrameRequirement,
    pub proportional_reduction_allowed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImageAdaptStepTarget {
    pub noop: bool,
    pub source_format: ImageFormat,
    pub source_width: u32,
    pub source_height: u32,
    pub output: ImageAdaptTarget,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImageAdaptPlan {
    pub schema: ImageAdaptPlanSchema,
    pub plan: Plan,
    pub operation: ImageAdaptOperation,
    pub noop: bool,
    pub source_format: ImageFormat,
    pub source_width: u32,
    pub source_height: u32,
    pub target: ImageAdaptTarget,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct NormalizedCropRectangle {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl NormalizedCropRectangle {
    pub fn validate(self) -> Result<Self> {
        let values = [self.x, self.y, self.width, self.height];
        if values.iter().any(|value| !value.is_finite())
            || self.x < 0.0
            || self.y < 0.0
            || self.width <= 0.0
            || self.height <= 0.0
            || self.x + self.width > 1.0 + f64::EPSILON
            || self.y + self.height > 1.0 + f64::EPSILON
        {
            return Err(Error::new(
                ErrorCode::InputInvalid,
                "image.crop_invalid: crop coordinates must be normalized inside the image",
            ));
        }
        Ok(self)
    }
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct ImageAdaptOptions {
    pub crop: Option<NormalizedCropRectangle>,
    #[serde(default)]
    pub crop_consent: bool,
    #[serde(default)]
    pub first_frame_consent: bool,
}

pub trait CancellationSignal: Send + Sync {
    fn is_cancelled(&self) -> bool;
}

#[derive(Debug, Default)]
pub struct NeverCancelled;

impl CancellationSignal for NeverCancelled {
    fn is_cancelled(&self) -> bool {
        false
    }
}

#[derive(Debug, Clone, Default)]
pub struct AtomicCancellation(Arc<AtomicBool>);

impl AtomicCancellation {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

impl CancellationSignal for AtomicCancellation {
    fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ImageExecutionStats {
    pub jpeg_encodes: u8,
    pub dimension_reductions: u8,
    pub jpeg_quality: Option<u8>,
}

#[derive(Debug, Clone)]
pub struct ImageProviderOutput {
    pub bytes: Vec<u8>,
    pub stats: ImageExecutionStats,
}

pub trait ImageAdaptProvider {
    fn render(
        &self,
        input: &[u8],
        plan: &ImageAdaptPlan,
        options: &ImageAdaptOptions,
        cancellation: &dyn CancellationSignal,
    ) -> Result<ImageProviderOutput>;
}

#[derive(Debug, Default)]
pub struct BuiltinImageProvider;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ImageAdaptExecution {
    pub status: AdaptationStatus,
    pub source: Artifact,
    pub output_artifact: Artifact,
    pub report: CompatibilityReport,
    pub plan: ImageAdaptPlan,
    pub stats: ImageExecutionStats,
    pub disclosures: Vec<String>,
    #[serde(skip)]
    pub output: Option<Vec<u8>>,
}

#[derive(Debug, Clone, Copy)]
struct DimensionRange {
    exact: Option<u32>,
    min: u32,
    max: u32,
}

impl Default for DimensionRange {
    fn default() -> Self {
        Self {
            exact: None,
            min: 1,
            max: u32::MAX,
        }
    }
}

pub fn plan_image_adaptation(
    artifact: &Artifact,
    constraints: &ConstraintSet,
) -> Result<ImageAdaptPlan> {
    if artifact.family != Family::Image {
        return Err(no_plan("image.source_required: the source is not an image"));
    }
    if constraints.hard.iter().any(|constraint| {
        matches!(
            constraint.field,
            Field::MediaContainer
                | Field::MediaVideoCodec
                | Field::MediaAudioCodec
                | Field::MediaVideoWidth
                | Field::MediaVideoHeight
                | Field::MediaVideoPixelFormat
                | Field::MediaVideoBitDepth
                | Field::MediaVideoColorRange
                | Field::MediaVideoColorSpace
                | Field::MediaVideoColorTransfer
                | Field::MediaVideoColorPrimaries
                | Field::MediaVideoHdr
        ) || (constraint.field == Field::FileFamily
            && constraint.value != ConstraintValue::Text("image".into()))
    }) {
        return Err(no_plan(
            "image.target_invalid: image adaptation cannot satisfy media requirements",
        ));
    }
    let facts = artifact
        .image
        .as_ref()
        .ok_or_else(|| no_plan("image.facts_missing: image facts are unavailable"))?;
    if facts.animated == Some(true) && matches!(facts.format, Some(ImageFormat::Png)) {
        return Err(no_plan(
            "image.animation_unsupported: animated PNG inputs are unsupported",
        ));
    }
    let source_format = facts
        .format
        .clone()
        .ok_or_else(|| no_plan("image.format_unknown: source format is unknown"))?;
    // This crate cannot read HEIC, so its size is known only when a caller decoded the pixels.
    let decoded_heic = source_format == ImageFormat::Heif && facts.width.is_some();
    if !is_adaptable_source(&source_format) && !decoded_heic {
        return Err(no_plan(
            "image.format_unsupported: only JPEG, PNG, still WebP, TIFF, BMP, and GIF inputs can be adapted",
        ));
    }
    let first_frame_required =
        facts.animated == Some(true) || facts.page_count.is_some_and(|count| count > 1);
    let source_width = facts
        .width
        .ok_or_else(|| no_plan("image.width_unknown: source width is unknown"))?;
    let source_height = facts
        .height
        .ok_or_else(|| no_plan("image.height_unknown: source height is unknown"))?;
    let source_alpha = facts.alpha.unwrap_or(false);
    let noop = check(artifact, constraints).compatible && !first_frame_required;
    let width_range = dimension_range(constraints, Field::ImageWidth)?;
    let height_range = dimension_range(constraints, Field::ImageHeight)?;
    let (target_width, target_height) =
        choose_dimensions(source_width, source_height, width_range, height_range);
    enforce_decoded_limit(target_width, target_height)?;
    let source_size = (source_width, source_height);
    let target_size = (target_width, target_height);
    let crop_required = if width_range.exact.is_some() && height_range.exact.is_some() {
        !same_aspect(source_width, source_height, target_width, target_height)
    } else {
        // Fitting one side rounds the other to a whole pixel, which does not make another shape.
        !aspect_kept(source_size, target_size, 1)
    };
    let max_bytes = crate::media_fit::file_bytes_limit(constraints);
    let target_format = if noop {
        source_format.clone()
    } else {
        // PNG and WebP are written lossless here. An enlarged picture, or a WebP that was lossy, then
        // takes more bytes than its source had, up to what its raw pixels take.
        let may_grow = source_format == ImageFormat::Webp || target_width > source_width;
        let raw_bytes = u64::from(target_width) * u64::from(target_height) * 3;
        let too_big = max_bytes
            .is_some_and(|limit| artifact.byte_length > limit || may_grow && raw_bytes > limit);
        let allowed = allowed_formats(constraints)?;
        choose_format(&source_format, source_alpha, too_big, &allowed)?
    };
    let min_bytes = crate::media_fit::file_bytes_floor(constraints);
    // With nothing else to change, another encode would only add bytes.
    let only_size_is_wrong = target_format == source_format && target_size == source_size;
    if only_size_is_wrong && min_bytes.is_some_and(|floor| artifact.byte_length < floor) {
        return Err(no_plan(
            "image.below_minimum_size: the file is smaller than this destination's minimum size, and Fitifact does not pad files",
        ));
    }
    let proportional_reduction_allowed = max_bytes.is_some()
        && width_range.exact.is_none()
        && height_range.exact.is_none()
        && width_range.min <= 1
        && height_range.min <= 1;

    let mut preservation = Vec::new();
    if target_format == source_format {
        preservation.push(ImagePreservationClaim::SourceFormat);
    }
    // A new encode can take more bytes than its source, and then the limit costs pixels.
    if target_size == source_size && (noop || !proportional_reduction_allowed) {
        preservation.push(ImagePreservationClaim::Dimensions);
    }
    if !crop_required {
        preservation.push(ImagePreservationClaim::AspectRatio);
    }
    // A crop may leave out everything that was transparent.
    if source_alpha
        && !crop_required
        && matches!(target_format, ImageFormat::Png | ImageFormat::Webp)
    {
        preservation.push(ImagePreservationClaim::Alpha);
    }

    let mut quality_warnings = Vec::new();
    if !noop && target_format == ImageFormat::Jpeg {
        quality_warnings.push(
            "JPEG output is lossy; fitting may lower quality from 95 to no less than 50.".into(),
        );
    }
    let mut upscale_warnings = Vec::new();
    if target_width > source_width || target_height > source_height {
        upscale_warnings.push(
            "The required dimensions upscale the image; this cannot add source detail.".into(),
        );
    }
    let metadata = if noop {
        ImageMetadataBehavior::PreserveUnchanged
    } else {
        ImageMetadataBehavior::NormalizeOrientationAndStrip
    };
    let mut warnings = quality_warnings.clone();
    warnings.extend(upscale_warnings.clone());
    if !noop {
        warnings.push(METADATA_NOTE.into());
        warnings.extend(artifact.inspection.warnings.iter().cloned());
    }
    if crop_required {
        warnings.push("Cropping requires an explicit crop rectangle and consent.".into());
    }
    if first_frame_required {
        warnings.push(
            "Only the first frame or page will be kept. Extra frames are discarded with consent."
                .into(),
        );
    }

    let target = ImageAdaptTarget {
        format: target_format.clone(),
        width: target_width,
        height: target_height,
        max_bytes,
        min_bytes,
        preservation,
        metadata,
        quality_warnings,
        upscale_warnings,
        crop: ImageCropRequirement {
            required: crop_required,
            explicit_consent_required: crop_required,
            target_aspect_width: target_width,
            target_aspect_height: target_height,
        },
        first_frame: ImageFirstFrameRequirement {
            required: first_frame_required,
            explicit_consent_required: first_frame_required,
        },
        proportional_reduction_allowed,
    };
    let canonical_preserved = target
        .preservation
        .contains(&ImagePreservationClaim::Dimensions)
        .then_some(PreservationClaim::ImageDimensions)
        .into_iter()
        .collect::<Vec<_>>();
    let canonical_plan = Plan {
        schema: crate::contract::PlanSchema,
        planner_version: PLANNER_VERSION.into(),
        steps: vec![PlanStep {
            id: "step-1".into(),
            operation: TransformId::ImageAdapt,
            target: StepTarget {
                image: Some(ImageAdaptStepTarget {
                    noop,
                    source_format: source_format.clone(),
                    source_width,
                    source_height,
                    output: target.clone(),
                }),
                ..StepTarget::default()
            },
            reasons: constraints
                .hard
                .iter()
                .map(|constraint| PlanReason {
                    constraint_id: constraint.id.clone(),
                    message: format!(
                        "The image output must satisfy {}.",
                        constraint.field.as_str()
                    ),
                })
                .collect(),
            expected: vec![
                ExpectedFact {
                    field: Field::ImageFormat,
                    value: ExpectedValue::Text(target_format.as_str().into()),
                },
                ExpectedFact {
                    field: Field::ImageWidth,
                    value: ExpectedValue::Integer(u64::from(target_width)),
                },
                ExpectedFact {
                    field: Field::ImageHeight,
                    value: ExpectedValue::Integer(u64::from(target_height)),
                },
            ],
            preservation: canonical_preserved.clone(),
            warnings: warnings.clone(),
        }],
        preserved: canonical_preserved,
        warnings: warnings.clone(),
    };

    Ok(ImageAdaptPlan {
        schema: ImageAdaptPlanSchema,
        plan: canonical_plan,
        operation: ImageAdaptOperation::ImageAdapt,
        noop,
        source_format,
        source_width,
        source_height,
        target,
        warnings,
    })
}

pub fn execute_image_adaptation(
    input: &[u8],
    constraints: &ConstraintSet,
    plan: &ImageAdaptPlan,
    options: &ImageAdaptOptions,
    cancellation: &dyn CancellationSignal,
) -> Result<ImageAdaptExecution> {
    cancelled(cancellation)?;
    let (source, decoded) = open_image(None, input)?;
    execute_decoded_image_adaptation(source, decoded, constraints, plan, options, cancellation)
}

pub fn execute_image_adaptation_with_provider(
    input: &[u8],
    constraints: &ConstraintSet,
    plan: &ImageAdaptPlan,
    options: &ImageAdaptOptions,
    cancellation: &dyn CancellationSignal,
    provider: &dyn ImageAdaptProvider,
) -> Result<ImageAdaptExecution> {
    cancelled(cancellation)?;
    let source = artifact_from_bytes(None, input)?;
    execute_from_source(source, constraints, plan, options, cancellation, || {
        provider.render(input, plan, options, cancellation)
    })
}

/// Adapts a picture that is already decoded. `source` describes the file the person chose, which
/// for HEIC is one this crate cannot decode itself.
pub fn execute_decoded_image_adaptation(
    source: Artifact,
    decoded: Option<DecodedImage>,
    constraints: &ConstraintSet,
    plan: &ImageAdaptPlan,
    options: &ImageAdaptOptions,
    cancellation: &dyn CancellationSignal,
) -> Result<ImageAdaptExecution> {
    execute_from_source(source, constraints, plan, options, cancellation, || {
        let decoded = decoded.ok_or_else(|| {
            Error::new(
                ErrorCode::ExecutionFailed,
                "image.pixels_missing: this image was not decoded",
            )
        })?;
        render(decoded, plan, options, cancellation)
    })
}

fn execute_from_source(
    source: Artifact,
    constraints: &ConstraintSet,
    plan: &ImageAdaptPlan,
    options: &ImageAdaptOptions,
    cancellation: &dyn CancellationSignal,
    render: impl FnOnce() -> Result<ImageProviderOutput>,
) -> Result<ImageAdaptExecution> {
    let expected = plan_image_adaptation(&source, constraints)?;
    if &expected != plan {
        return Err(Error::new(
            ErrorCode::InputInvalid,
            "image.plan_mismatch: plan does not match the inspected source and constraints",
        ));
    }
    if plan.noop {
        let report = check(&source, constraints);
        if !report.compatible {
            return Err(validation_failed());
        }
        return Ok(ImageAdaptExecution {
            status: AdaptationStatus::Compatible,
            source: source.clone(),
            output_artifact: source,
            report,
            plan: plan.clone(),
            stats: ImageExecutionStats::default(),
            disclosures: Vec::new(),
            output: None,
        });
    }
    validate_crop(plan, options)?;
    validate_first_frame(plan, options)?;
    let rendered = render()?;
    cancelled(cancellation)?;
    let (output_artifact, _) = inspect_image(None, &rendered.bytes)?;
    let report = check(&output_artifact, constraints);
    let output_facts = output_artifact
        .image
        .as_ref()
        .ok_or_else(validation_failed)?;
    let output_dimensions = output_facts.width.zip(output_facts.height);
    let source_size = (plan.source_width, plan.source_height);
    let resized = source_size != (plan.target.width, plan.target.height);
    let dimensions_match_target = plan.target.proportional_reduction_allowed
        || output_dimensions == Some((plan.target.width, plan.target.height));
    let preservation_holds = plan.target.preservation.iter().all(|claim| match claim {
        ImagePreservationClaim::SourceFormat => {
            output_facts.format.as_ref() == Some(&plan.source_format)
        }
        ImagePreservationClaim::Dimensions => output_dimensions == Some(source_size),
        ImagePreservationClaim::AspectRatio => output_dimensions.is_some_and(|output| {
            let resizes = rendered.stats.dimension_reductions + u8::from(resized);
            aspect_kept(source_size, output, resizes)
        }),
        ImagePreservationClaim::Alpha => output_facts.alpha == Some(true),
    });
    if !report.compatible
        || output_facts.format.as_ref() != Some(&plan.target.format)
        || !dimensions_match_target
        || !preservation_holds
        || output_facts.alpha == Some(true)
            && !matches!(plan.target.format, ImageFormat::Png | ImageFormat::Webp)
        || output_facts.animated == Some(true)
        || contains_image_metadata(&rendered.bytes, &plan.target.format)
        || rendered.stats.jpeg_encodes > MAX_JPEG_ENCODINGS
        || rendered.stats.dimension_reductions > MAX_DIMENSION_REDUCTIONS
    {
        return Err(validation_failed());
    }
    let mut disclosures = vec![
        "EXIF orientation was normalized before rendering.".into(),
        "Remaining source metadata was stripped from the output.".into(),
    ];
    if plan.target.first_frame.required {
        disclosures.push(
            "Only the first frame or page was kept. Extra frames were discarded with consent."
                .into(),
        );
    }
    disclosures.extend(source.inspection.warnings.iter().cloned());
    Ok(ImageAdaptExecution {
        status: AdaptationStatus::Adapted,
        source,
        output_artifact,
        report,
        plan: plan.clone(),
        stats: rendered.stats,
        disclosures,
        output: Some(rendered.bytes),
    })
}

impl ImageAdaptProvider for BuiltinImageProvider {
    fn render(
        &self,
        input: &[u8],
        plan: &ImageAdaptPlan,
        options: &ImageAdaptOptions,
        cancellation: &dyn CancellationSignal,
    ) -> Result<ImageProviderOutput> {
        enforce_encoded_limit(input.len())?;
        render(
            DecodedImage::from_bytes(input)?,
            plan,
            options,
            cancellation,
        )
    }
}

fn render(
    mut decoded: DecodedImage,
    plan: &ImageAdaptPlan,
    options: &ImageAdaptOptions,
    cancellation: &dyn CancellationSignal,
) -> Result<ImageProviderOutput> {
    cancelled(cancellation)?;
    enforce_decoded_limit(plan.target.width, plan.target.height)?;
    if plan.target.crop.required {
        let crop = options.crop.ok_or_else(|| {
            Error::new(
                ErrorCode::SecurityBlocked,
                "image.crop_consent_required: required crop rectangle is missing",
            )
        })?;
        decoded.pixels = crop_image(decoded.pixels, crop, &plan.target.crop)?;
    }
    let (width, height) = (plan.target.width, plan.target.height);
    if decoded.pixels.dimensions() != (width, height) {
        decoded.pixels = decoded
            .pixels
            .resize_exact(width, height, FilterType::Lanczos3);
    }
    cancelled(cancellation)?;
    let image = decoded.into_srgb()?;
    match plan.target.format {
        ImageFormat::Jpeg => encode_fitted_jpeg(image, plan, cancellation),
        ImageFormat::Png => encode_fitted_png(image, plan, cancellation),
        ImageFormat::Webp => encode_fitted_webp(image, plan, cancellation),
        _ => Err(no_plan(
            "image.output_format_unsupported: only JPEG, PNG, and WebP can be produced",
        )),
    }
}

fn encode_fitted_jpeg(
    image: DynamicImage,
    plan: &ImageAdaptPlan,
    cancellation: &dyn CancellationSignal,
) -> Result<ImageProviderOutput> {
    // Three encodes for each of the four sizes this may try.
    const TRIES_PER_SIZE: u8 = MAX_JPEG_ENCODINGS / (MAX_DIMENSION_REDUCTIONS + 1);
    let mut image = image.into_rgb8();
    let mut stats = ImageExecutionStats::default();
    let ceiling = plan.target.max_bytes;
    let floor = plan.target.min_bytes.unwrap_or(0);
    loop {
        let mut sizes = JpegSizes::of(&image);
        let mut too_big = None;
        let mut size = 0;
        for tries_left in (0..TRIES_PER_SIZE).rev() {
            cancelled(cancellation)?;
            let quality = match ceiling {
                Some(_) if tries_left == 0 => LOWEST_JPEG_QUALITY,
                Some(limit) => sizes.best_quality(limit, too_big)?,
                None => BEST_JPEG_QUALITY,
            };
            let bytes = encode_jpeg(&image, quality)?;
            stats.jpeg_encodes += 1;
            stats.jpeg_quality = Some(quality);
            size = bytes.len() as u64;
            if ceiling.is_none_or(|limit| size <= limit) {
                if size >= floor {
                    return Ok(ImageProviderOutput { bytes, stats });
                }
                return jpeg_into_window(&image, quality, too_big, plan, stats, cancellation);
            }
            too_big = Some(quality);
            if quality == LOWEST_JPEG_QUALITY {
                break;
            }
            sizes.correct(quality, size)?;
        }
        let limit = ceiling.unwrap_or(u64::MAX);
        let (width, height) = reduced_dimensions(image.dimensions(), size, limit);
        if stats.dimension_reductions == MAX_DIMENSION_REDUCTIONS
            || !plan.target.proportional_reduction_allowed
            || (width, height) == image.dimensions()
        {
            return Err(no_plan(
                "image.byte_target_impossible: JPEG cannot meet the byte ceiling at quality 50",
            ));
        }
        image = DynamicImage::ImageRgb8(image)
            .resize(width, height, FilterType::Lanczos3)
            .into_rgb8();
        stats.dimension_reductions += 1;
    }
}

/// Predicts a JPEG's size at any quality from a small part of the picture, so a phone photo takes
/// one or two full encodes instead of one for every quality tried.
struct JpegSizes<'a> {
    sample: Cow<'a, RgbImage>,
    /// How much larger the picture is than the sample.
    scale: f64,
    /// Aims under the limit, by as much as a sample can be wrong.
    margin: f64,
}

impl<'a> JpegSizes<'a> {
    fn of(image: &'a RgbImage) -> Self {
        // Whole 8-pixel blocks, which is how a JPEG is coded, sixteen at a time: every strip starts
        // with a jump in brightness that the picture does not have, so short ones predict too much.
        const STRIP: (u32, u32) = (128, 8);
        const STRIPS: u32 = 600;
        let (columns, rows) = (image.width() / STRIP.0, image.height() / STRIP.1);
        let strips = columns * rows;
        if strips <= STRIPS {
            return Self {
                sample: Cow::Borrowed(image),
                scale: 1.0,
                margin: 1.0,
            };
        }
        let mut sample = Vec::with_capacity((STRIPS * STRIP.0 * STRIP.1 * 3) as usize);
        for number in 0..STRIPS {
            // Spread evenly, with an offset that keeps them from lining up in columns.
            let offset = (f64::from(number) * 0.618_034).fract();
            let strip = (f64::from(number) + offset) * f64::from(strips) / f64::from(STRIPS);
            let strip = strip as u32;
            let (left, top) = (strip % columns * STRIP.0, strip / columns * STRIP.1);
            for y in top..top + STRIP.1 {
                let start = (y as usize * image.width() as usize + left as usize) * 3;
                sample.extend_from_slice(&image.as_raw()[start..start + STRIP.0 as usize * 3]);
            }
        }
        let sample = RgbImage::from_raw(STRIP.0, STRIPS * STRIP.1, sample)
            .expect("every strip has the same size");
        Self {
            scale: pixels(image) / pixels(&sample),
            sample: Cow::Owned(sample),
            margin: 0.98,
        }
    }

    fn predict(&self, quality: u8) -> Result<f64> {
        // The tables at the start of a JPEG do not grow with the picture.
        const HEADER: f64 = 600.0;
        let size = encode_jpeg(&self.sample, quality)?.len() as f64;
        Ok((size - HEADER) * self.scale + HEADER)
    }

    /// The best quality predicted to stay within `limit`, or the lowest one when none is.
    fn best_quality(&self, limit: u64, too_big: Option<u8>) -> Result<u8> {
        let limit = limit as f64 * self.margin;
        let mut low = LOWEST_JPEG_QUALITY;
        let mut high = too_big.unwrap_or(BEST_JPEG_QUALITY + 1);
        while high - low > 1 {
            let quality = low + (high - low) / 2;
            if self.predict(quality)? <= limit {
                low = quality;
            } else {
                high = quality;
            }
        }
        Ok(low)
    }

    /// Learns from a full encode, whose size the prediction got wrong.
    fn correct(&mut self, quality: u8, size: u64) -> Result<()> {
        self.scale *= size as f64 / self.predict(quality)?;
        Ok(())
    }
}

fn pixels(image: &RgbImage) -> f64 {
    f64::from(image.width()) * f64::from(image.height())
}

/// Bisects quality between `low` (under the byte floor) and `high` (over the ceiling, or
/// untested when `None`) for an encode inside the window. Refuses rather than pads.
fn jpeg_into_window(
    image: &RgbImage,
    mut low: u8,
    high: Option<u8>,
    plan: &ImageAdaptPlan,
    mut stats: ImageExecutionStats,
    cancellation: &dyn CancellationSignal,
) -> Result<ImageProviderOutput> {
    let floor = plan.target.min_bytes.unwrap_or(0);
    let untested_ceiling = high.is_none();
    let mut high = high.unwrap_or(BEST_JPEG_QUALITY + 1);
    while high - low > 1 && stats.jpeg_encodes < MAX_JPEG_ENCODINGS {
        cancelled(cancellation)?;
        let quality = low + (high - low) / 2;
        let bytes = encode_jpeg(image, quality)?;
        stats.jpeg_encodes += 1;
        stats.jpeg_quality = Some(quality);
        let size = bytes.len() as u64;
        if size < floor {
            low = quality;
        } else if plan.target.max_bytes.is_some_and(|limit| size > limit) {
            high = quality;
        } else {
            return Ok(ImageProviderOutput { bytes, stats });
        }
    }
    Err(no_plan(if untested_ceiling && high > BEST_JPEG_QUALITY {
        "image.byte_target_impossible: even at the best JPEG quality, a picture this small is under this destination's minimum size, and Fitifact does not pad files"
    } else {
        "image.byte_target_impossible: no JPEG quality lands inside the byte window, and Fitifact does not pad files"
    }))
}

fn encode_fitted_png(
    mut image: DynamicImage,
    plan: &ImageAdaptPlan,
    cancellation: &dyn CancellationSignal,
) -> Result<ImageProviderOutput> {
    let mut stats = ImageExecutionStats::default();
    let mut bytes = encode_png(&image)?;
    let limit = plan.target.max_bytes.unwrap_or(u64::MAX);
    while bytes.len() as u64 > limit
        && stats.dimension_reductions < MAX_DIMENSION_REDUCTIONS
        && plan.target.proportional_reduction_allowed
    {
        cancelled(cancellation)?;
        let (width, height) = reduced_dimensions(image.dimensions(), bytes.len() as u64, limit);
        if (width, height) == image.dimensions() {
            break;
        }
        image = image.resize(width, height, FilterType::Lanczos3);
        stats.dimension_reductions += 1;
        bytes = encode_png(&image)?;
    }
    if bytes.len() as u64 > limit {
        return Err(no_plan(
            "image.byte_target_impossible: lossless PNG cannot meet the byte ceiling",
        ));
    }
    if (bytes.len() as u64) < plan.target.min_bytes.unwrap_or(0) {
        return Err(no_plan(
            "image.byte_target_impossible: lossless PNG falls below the byte floor, and Fitifact does not pad files",
        ));
    }
    Ok(ImageProviderOutput { bytes, stats })
}

fn encode_fitted_webp(
    mut image: DynamicImage,
    plan: &ImageAdaptPlan,
    cancellation: &dyn CancellationSignal,
) -> Result<ImageProviderOutput> {
    let mut stats = ImageExecutionStats::default();
    let mut bytes = encode_webp(&image)?;
    let limit = plan.target.max_bytes.unwrap_or(u64::MAX);
    while bytes.len() as u64 > limit
        && stats.dimension_reductions < MAX_DIMENSION_REDUCTIONS
        && plan.target.proportional_reduction_allowed
    {
        cancelled(cancellation)?;
        let (width, height) = reduced_dimensions(image.dimensions(), bytes.len() as u64, limit);
        if (width, height) == image.dimensions() {
            break;
        }
        image = image.resize(width, height, FilterType::Lanczos3);
        stats.dimension_reductions += 1;
        bytes = encode_webp(&image)?;
    }
    if bytes.len() as u64 > limit {
        return Err(no_plan(
            "image.byte_target_impossible: WebP cannot meet the byte ceiling",
        ));
    }
    if (bytes.len() as u64) < plan.target.min_bytes.unwrap_or(0) {
        return Err(no_plan(
            "image.byte_target_impossible: WebP falls below the byte floor, and Fitifact does not pad files",
        ));
    }
    Ok(ImageProviderOutput { bytes, stats })
}

fn encode_jpeg(image: &RgbImage, quality: u8) -> Result<Vec<u8>> {
    let mut output = Vec::new();
    JpegEncoder::new_with_quality(&mut output, quality)
        .encode(
            image.as_raw(),
            image.width(),
            image.height(),
            ColorType::Rgb8.into(),
        )
        .map_err(|_| Error::new(ErrorCode::ExecutionFailed, "image.jpeg_encode_failed"))?;
    Ok(output)
}

fn encode_png(image: &DynamicImage) -> Result<Vec<u8>> {
    let mut output = Cursor::new(Vec::new());
    image
        .write_to(&mut output, EncoderFormat::Png)
        .map_err(|_| Error::new(ErrorCode::ExecutionFailed, "image.png_encode_failed"))?;
    Ok(output.into_inner())
}

fn encode_webp(image: &DynamicImage) -> Result<Vec<u8>> {
    let mut output = Cursor::new(Vec::new());
    image
        .write_to(&mut output, EncoderFormat::WebP)
        .map_err(|_| Error::new(ErrorCode::ExecutionFailed, "image.webp_encode_failed"))?;
    Ok(output.into_inner())
}

fn crop_image(
    image: DynamicImage,
    crop: NormalizedCropRectangle,
    requirement: &ImageCropRequirement,
) -> Result<DynamicImage> {
    let (source_width, source_height) = image.dimensions();
    let x = (crop.x * f64::from(source_width)).floor() as u32;
    let y = (crop.y * f64::from(source_height)).floor() as u32;
    let width = (crop.width * f64::from(source_width)).round().max(1.0) as u32;
    let height = (crop.height * f64::from(source_height)).round().max(1.0) as u32;
    let width = width.min(source_width.saturating_sub(x));
    let height = height.min(source_height.saturating_sub(y));
    if !crop_aspect_matches(
        width,
        height,
        requirement.target_aspect_width,
        requirement.target_aspect_height,
    ) {
        return Err(Error::new(
            ErrorCode::InputInvalid,
            "image.crop_aspect_mismatch: crop rectangle must match the target aspect ratio",
        ));
    }
    Ok(image.crop_imm(x, y, width, height))
}

fn validate_crop(plan: &ImageAdaptPlan, options: &ImageAdaptOptions) -> Result<()> {
    if let Some(crop) = options.crop {
        crop.validate()?;
    }
    if plan.target.crop.required && (!options.crop_consent || options.crop.is_none()) {
        return Err(Error::new(
            ErrorCode::SecurityBlocked,
            "image.crop_consent_required: required crop was not explicitly approved",
        ));
    }
    Ok(())
}

fn validate_first_frame(plan: &ImageAdaptPlan, options: &ImageAdaptOptions) -> Result<()> {
    if plan.target.first_frame.required && !options.first_frame_consent {
        return Err(Error::new(
            ErrorCode::SecurityBlocked,
            "image.first_frame_consent_required: extra frames or pages were not explicitly approved for discard",
        ));
    }
    Ok(())
}

fn is_adaptable_source(format: &ImageFormat) -> bool {
    matches!(
        format,
        ImageFormat::Jpeg
            | ImageFormat::Png
            | ImageFormat::Webp
            | ImageFormat::Tiff
            | ImageFormat::Bmp
            | ImageFormat::Gif
    )
}

fn is_producible(format: &ImageFormat) -> bool {
    matches!(
        format,
        ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::Webp
    )
}

fn allowed_formats(constraints: &ConstraintSet) -> Result<Option<Vec<ImageFormat>>> {
    let mut result: Option<Vec<ImageFormat>> = None;
    for constraint in &constraints.hard {
        if constraint.field != Field::ImageFormat {
            continue;
        }
        let values = constraint.value.as_text_list();
        let current: Vec<ImageFormat> = values
            .iter()
            .filter_map(|value| ImageFormat::parse_constraint(value))
            .collect();
        result = Some(match result {
            None => current,
            Some(existing) => existing
                .into_iter()
                .filter(|format| current.contains(format))
                .collect(),
        });
    }
    if result.as_ref().is_some_and(Vec::is_empty) {
        return Err(no_plan(
            "image.format_conflict: no output format is allowed",
        ));
    }
    Ok(result)
}

fn choose_format(
    source: &ImageFormat,
    source_alpha: bool,
    too_big: bool,
    allowed: &Option<Vec<ImageFormat>>,
) -> Result<ImageFormat> {
    let fallback = match source {
        ImageFormat::Jpeg | ImageFormat::Png => vec![source.clone()],
        _ => vec![ImageFormat::Jpeg, ImageFormat::Png],
    };
    let allowed = allowed.clone().unwrap_or(fallback);
    let producible: Vec<ImageFormat> = allowed.into_iter().filter(is_producible).collect();
    if producible.is_empty() {
        return Err(no_plan(
            "image.output_format_unsupported: only JPEG, PNG, and WebP can be produced",
        ));
    }
    // A lossless picture only gets smaller by losing pixels. A JPEG keeps a screenshot readable at the
    // same size.
    if too_big && !source_alpha && producible.contains(&ImageFormat::Jpeg) {
        return Ok(ImageFormat::Jpeg);
    }
    if producible.contains(source) {
        return Ok(source.clone());
    }
    if source_alpha {
        if producible.contains(&ImageFormat::Png) {
            return Ok(ImageFormat::Png);
        }
        if producible.contains(&ImageFormat::Webp) {
            return Ok(ImageFormat::Webp);
        }
        return Err(no_plan(
            "image.transparency_flattening_refused: alpha can only be preserved through PNG or WebP",
        ));
    }
    if producible.contains(&ImageFormat::Jpeg) {
        return Ok(ImageFormat::Jpeg);
    }
    if producible.contains(&ImageFormat::Png) {
        return Ok(ImageFormat::Png);
    }
    if producible.contains(&ImageFormat::Webp) {
        return Ok(ImageFormat::Webp);
    }
    Err(no_plan(
        "image.output_format_unsupported: only JPEG, PNG, and WebP can be produced",
    ))
}

fn dimension_range(constraints: &ConstraintSet, field: Field) -> Result<DimensionRange> {
    let mut range = DimensionRange::default();
    for constraint in &constraints.hard {
        if constraint.field != field {
            continue;
        }
        let value = u32::try_from(integer_value(&constraint.value).ok_or_else(|| {
            Error::new(ErrorCode::InputInvalid, "image.dimension_target_invalid")
        })?)
        .map_err(|_| Error::new(ErrorCode::InputInvalid, "image.dimension_target_overflow"))?;
        match constraint.op {
            Operator::Eq => range.exact = Some(value),
            Operator::Gte => range.min = range.min.max(value),
            Operator::Lte => range.max = range.max.min(value),
            Operator::In => {
                return Err(Error::new(
                    ErrorCode::InputInvalid,
                    "image.dimension_operator_invalid",
                ));
            }
        }
    }
    if let Some(exact) = range.exact {
        range.min = exact;
        range.max = exact;
    }
    Ok(range)
}

fn choose_dimensions(
    source_width: u32,
    source_height: u32,
    width: DimensionRange,
    height: DimensionRange,
) -> (u32, u32) {
    if let (Some(target_width), Some(target_height)) = (width.exact, height.exact) {
        return (target_width, target_height);
    }
    if let Some(target_width) = width.exact {
        let proportional = scaled(source_height, target_width, source_width);
        return (target_width, proportional.clamp(height.min, height.max));
    }
    if let Some(target_height) = height.exact {
        let proportional = scaled(source_width, target_height, source_height);
        return (proportional.clamp(width.min, width.max), target_height);
    }

    let lower = (f64::from(width.min) / f64::from(source_width))
        .max(f64::from(height.min) / f64::from(source_height));
    let upper = (f64::from(width.max) / f64::from(source_width))
        .min(f64::from(height.max) / f64::from(source_height));
    if lower <= upper {
        let scale = 1.0_f64.clamp(lower, upper);
        return (
            (f64::from(source_width) * scale).round().max(1.0) as u32,
            (f64::from(source_height) * scale).round().max(1.0) as u32,
        );
    }
    (
        source_width.clamp(width.min, width.max),
        source_height.clamp(height.min, height.max),
    )
}

fn reduced_dimensions(dimensions: (u32, u32), actual_bytes: u64, limit: u64) -> (u32, u32) {
    let ratio = ((limit as f64 / actual_bytes as f64).sqrt() * 0.95).min(0.9);
    (
        (f64::from(dimensions.0) * ratio).floor().max(1.0) as u32,
        (f64::from(dimensions.1) * ratio).floor().max(1.0) as u32,
    )
}

fn scaled(value: u32, numerator: u32, denominator: u32) -> u32 {
    ((u64::from(value) * u64::from(numerator) + u64::from(denominator) / 2)
        / u64::from(denominator))
    .max(1) as u32
}

fn same_aspect(first_width: u32, first_height: u32, second_width: u32, second_height: u32) -> bool {
    let left = u128::from(first_width) * u128::from(second_height);
    let right = u128::from(second_width) * u128::from(first_height);
    left == right
}

/// Whether proportional resizes kept the shape. Each one rounds a side to a whole pixel, which can
/// move it by up to half a pixel, so few shapes stay exact once the picture changes size.
fn aspect_kept(source: (u32, u32), output: (u32, u32), resizes: u8) -> bool {
    let left = u128::from(output.0) * u128::from(source.1);
    let right = u128::from(source.0) * u128::from(output.1);
    left.abs_diff(right) * 2 <= u128::from(source.0.max(source.1)) * u128::from(resizes)
}

fn crop_aspect_matches(
    crop_width: u32,
    crop_height: u32,
    target_width: u32,
    target_height: u32,
) -> bool {
    let left = u128::from(crop_width) * u128::from(target_height);
    let right = u128::from(target_width) * u128::from(crop_height);
    let difference = left.abs_diff(right);
    difference == 0 || difference * 2 < u128::from(target_width.max(target_height).max(1))
}

fn integer_value(value: &ConstraintValue) -> Option<u64> {
    match value {
        ConstraintValue::Integer(value) => Some(*value),
        _ => None,
    }
}

fn cancelled(signal: &dyn CancellationSignal) -> Result<()> {
    if signal.is_cancelled() {
        return Err(Error::new(
            ErrorCode::ExecutionCancelled,
            "image.execution_cancelled",
        ));
    }
    Ok(())
}

fn no_plan(message: &str) -> Error {
    Error::new(ErrorCode::NoValidPlan, message)
}

fn validation_failed() -> Error {
    Error::new(
        ErrorCode::ValidationFailed,
        "image.post_validation_failed: rendered output did not satisfy the original constraints",
    )
}
