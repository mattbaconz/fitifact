use std::io::Cursor;
use std::path::Path;

use image::codecs::jpeg::JpegEncoder;
use image::{
    ColorType, DynamicImage, GenericImageView, ImageDecoder, ImageReader, RgbImage, RgbaImage,
};

use crate::artifact::{
    Artifact, ArtifactSchema, Completeness, Family, ImageFacts, ImageFormat, InspectionMeta,
};
use crate::error::{Error, ErrorCode, Result};
use crate::image_color::{ToSrgb, is_gray_or_print};
use crate::plan::{ExpectedFact, ExpectedValue, Plan};
use crate::runtime::{ExecutionContext, StreamHashes, TransformProvider};

const PNG_SIG: &[u8] = &[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
pub const MAX_IMAGE_INPUT_BYTES: usize = 32 * 1024 * 1024;
/// Room for the 5712 × 4284 photos an iPhone 15 or later takes by default.
pub const MAX_IMAGE_PIXELS: u64 = 25_000_000;

// These describe the file and what a changed copy loses, so they read the same in an inspection,
// a plan and a result.
pub(crate) const METADATA_NOTE: &str =
    "EXIF orientation will be applied and remaining metadata will be stripped.";
const EXTRA_PICTURE_NOTE: &str = "This photo also holds a second picture, such as HDR data or a preview. A changed copy keeps only the main picture.";
const OTHER_COLORS_NOTE: &str = "This photo's colors were made for gray or for print. A changed copy reads them as sRGB, so they may look slightly different.";
const COLOR_PROFILE_NOTE: &str = "This photo uses its own color profile. A changed copy is converted to sRGB, the standard for screens and the web.";

pub fn looks_like_image(bytes: &[u8]) -> bool {
    sniff_format(bytes).is_some()
}

pub fn sniff_format(bytes: &[u8]) -> Option<ImageFormat> {
    if bytes.starts_with(PNG_SIG) {
        return Some(ImageFormat::Png);
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some(ImageFormat::Jpeg);
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return Some(ImageFormat::Webp);
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some(ImageFormat::Gif);
    }
    if bytes.len() >= 4 && (bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*")) {
        return Some(ImageFormat::Tiff);
    }
    if bytes.len() >= 2 && bytes.starts_with(b"BM") {
        return Some(ImageFormat::Bmp);
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let brand = &bytes[8..12];
        if matches!(
            brand,
            b"heic" | b"heix" | b"hevc" | b"hevx" | b"mif1" | b"msf1" | b"heif"
        ) {
            return Some(ImageFormat::Heif);
        }
    }
    None
}

pub fn artifact_from_bytes(path: Option<&Path>, bytes: &[u8]) -> Result<Artifact> {
    open_image(path, bytes).map(|(artifact, _)| artifact)
}

/// Inspects a picture and hands back the pixels that took, so a caller that goes on to change it
/// does not decode it again. There are none for a format this crate cannot read.
pub fn open_image(path: Option<&Path>, bytes: &[u8]) -> Result<(Artifact, Option<DecodedImage>)> {
    enforce_encoded_limit(bytes.len())?;
    inspect_image(path, bytes)
}

/// Without the limit on encoded bytes, which is there for files from outside. A 25-megapixel photo
/// that was written as a PNG here can be larger.
pub(crate) fn inspect_image(
    path: Option<&Path>,
    bytes: &[u8],
) -> Result<(Artifact, Option<DecodedImage>)> {
    let Some(format) = sniff_format(bytes) else {
        return Err(unrecognized_input(bytes));
    };
    let extra_pictures = match format {
        ImageFormat::Jpeg => jpeg_extra_pictures(bytes),
        _ => ExtraPictures::None,
    };
    if extra_pictures == ExtraPictures::Separate {
        return Err(Error::new(
            ErrorCode::InspectionUnsupported,
            "image.multi_image_unsupported: multi-image JPEG/MPO inputs are unsupported",
        ));
    }
    if format == ImageFormat::Tiff && tiff_starts_with_a_preview(bytes) {
        return Err(Error::new(
            ErrorCode::InspectionUnsupported,
            "image.preview_only: this looks like a camera raw file, and only its small preview can be read. Export it as a JPEG first",
        ));
    }
    let animated = match format {
        ImageFormat::Png => Some(png_is_animated(bytes)),
        ImageFormat::Gif => Some(gif_frame_count(bytes) > 1),
        ImageFormat::Webp => Some(webp_is_animated(bytes)),
        _ => Some(false),
    };
    let page_count = (format == ImageFormat::Tiff).then(|| tiff_page_count(bytes));
    let decoded = match format {
        ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::Bmp | ImageFormat::Tiff => {
            Some(DecodedImage::from_bytes(bytes)?)
        }
        ImageFormat::Gif | ImageFormat::Webp => match DecodedImage::from_bytes(bytes) {
            Ok(frame) => Some(frame),
            Err(_) if animated == Some(true) => None,
            Err(error) => return Err(error),
        },
        _ => None,
    };
    let mut artifact = image_artifact(format, bytes.len() as u64, decoded.as_ref());
    artifact.path = path.map(Path::to_path_buf);
    if let Some(facts) = artifact.image.as_mut() {
        facts.animated = animated;
        facts.page_count = page_count;
    }
    if extra_pictures == ExtraPictures::Supporting {
        artifact.inspection.warnings.push(EXTRA_PICTURE_NOTE.into());
    }
    Ok((artifact, decoded))
}

/// The HEIC file someone chose, with the facts its decoded pixels give. Plans and checks use this
/// one; judging a decoded copy would report a format and a size the file never had. The decoder also
/// says whether the file holds `extra_pictures`, such as HDR data, which the pixels don't show.
pub fn heic_artifact(decoded: &DecodedImage, byte_length: u64, extra_pictures: bool) -> Artifact {
    let mut artifact = image_artifact(ImageFormat::Heif, byte_length, Some(decoded));
    if extra_pictures {
        artifact.inspection.warnings.push(EXTRA_PICTURE_NOTE.into());
    }
    artifact
}

fn image_artifact(
    format: ImageFormat,
    byte_length: u64,
    decoded: Option<&DecodedImage>,
) -> Artifact {
    let size = decoded.map(|image| image.pixels.dimensions());
    Artifact {
        schema: ArtifactSchema,
        path: None,
        family: Family::Image,
        byte_length,
        container: None,
        streams: Vec::new(),
        duration_ms: None,
        image: Some(ImageFacts {
            format: Some(format),
            width: size.map(|(width, _)| width),
            height: size.map(|(_, height)| height),
            alpha: decoded.map(|image| image_has_transparency(&image.pixels)),
            animated: Some(false),
            page_count: None,
        }),
        inspection: InspectionMeta {
            provider: "fitifact-image".into(),
            provider_version: Some(env!("CARGO_PKG_VERSION").into()),
            completeness: if decoded.is_some() {
                Completeness::Full
            } else {
                Completeness::Partial
            },
            warnings: decoded
                .and_then(|image| image.color_note)
                .map(String::from)
                .into_iter()
                .collect(),
        },
    }
}

/// A still picture's upright pixels, and how to bring them to sRGB when its file says they are
/// something else.
#[derive(Debug)]
pub struct DecodedImage {
    pub(crate) pixels: DynamicImage,
    to_srgb: Option<ToSrgb>,
    /// What a changed copy does to the colors, when that can be seen.
    color_note: Option<&'static str>,
}

impl DecodedImage {
    fn new(pixels: DynamicImage, icc: Option<Vec<u8>>) -> Self {
        let to_srgb = icc.as_ref().and_then(|icc| ToSrgb::new(icc, &pixels));
        let color_note = if to_srgb.is_some() {
            Some(COLOR_PROFILE_NOTE)
        } else {
            icc.filter(|icc| is_gray_or_print(icc))
                .map(|_| OTHER_COLORS_NOTE)
        };
        Self {
            pixels,
            to_srgb,
            color_note,
        }
    }

    /// Upright pixels from a decoder outside this crate, such as the one for HEIC.
    pub fn from_rgba(
        mut rgba: Vec<u8>,
        width: u32,
        height: u32,
        icc: Option<Vec<u8>>,
    ) -> Result<Self> {
        enforce_decoded_limit(width, height)?;
        let expected = u64::from(width) * u64::from(height) * 4;
        if rgba.len() as u64 != expected {
            return Err(Error::new(
                ErrorCode::InputInvalid,
                format!(
                    "image.rgba_length_mismatch: expected {expected} RGBA bytes, received {}",
                    rgba.len()
                ),
            ));
        }
        let opaque = rgba
            .iter()
            .skip(3)
            .step_by(4)
            .all(|alpha| *alpha == u8::MAX);
        if opaque {
            // In place: a phone photo's pixels take up to 100 MB, so a second copy is worth avoiding.
            let pixels = rgba.len() / 4;
            for pixel in 0..pixels {
                rgba.copy_within(pixel * 4..pixel * 4 + 3, pixel * 3);
            }
            rgba.truncate(pixels * 3);
        }
        let pixels = if opaque {
            RgbImage::from_raw(width, height, rgba).map(DynamicImage::ImageRgb8)
        } else {
            RgbaImage::from_raw(width, height, rgba).map(DynamicImage::ImageRgba8)
        };
        let pixels = pixels.expect("the length was checked against the dimensions");
        Ok(Self::new(pixels, icc))
    }

    /// The picture as a PNG, to show where its own format cannot be.
    pub fn into_png(self) -> Result<Vec<u8>> {
        let mut png = Cursor::new(Vec::new());
        self.into_srgb()?
            .write_to(&mut png, image::ImageFormat::Png)
            .map_err(|_| Error::new(ErrorCode::ExecutionFailed, "image.png_encode_failed"))?;
        Ok(png.into_inner())
    }

    pub(crate) fn into_srgb(self) -> Result<DynamicImage> {
        let Self {
            mut pixels,
            to_srgb,
            ..
        } = self;
        if to_srgb.is_some_and(|to_srgb| !to_srgb.apply(&mut pixels)) {
            return Err(Error::new(
                ErrorCode::ExecutionFailed,
                "image.color_conversion_failed: the photo's colors could not be converted to sRGB",
            ));
        }
        Ok(pixels)
    }

    pub(crate) fn from_bytes(bytes: &[u8]) -> Result<Self> {
        let reader = ImageReader::new(Cursor::new(bytes))
            .with_guessed_format()
            .map_err(|_| {
                Error::new(
                    ErrorCode::InputInvalid,
                    "the image header could not be parsed",
                )
            })?;
        let mut decoder = reader
            .into_decoder()
            .map_err(|_| Error::new(ErrorCode::InputInvalid, "the image could not be decoded"))?;
        let (width, height) = decoder.dimensions();
        enforce_decoded_limit(width, height)?;
        let orientation = decoder.orientation().map_err(|_| {
            Error::new(
                ErrorCode::InputInvalid,
                "the image orientation metadata could not be read",
            )
        })?;
        let icc = decoder.icc_profile().ok().flatten();
        let mut pixels = DynamicImage::from_decoder(decoder).map_err(|_| {
            Error::new(
                ErrorCode::ExecutionFailed,
                "the image source could not be decoded",
            )
        })?;
        pixels.apply_orientation(orientation);
        Ok(Self::new(pixels, icc))
    }
}

fn image_has_transparency(image: &DynamicImage) -> bool {
    match image {
        DynamicImage::ImageRgba8(buffer) => buffer.pixels().any(|pixel| pixel.0[3] < 255),
        DynamicImage::ImageRgba16(buffer) => buffer.pixels().any(|pixel| pixel.0[3] < u16::MAX),
        DynamicImage::ImageRgba32F(buffer) => buffer.pixels().any(|pixel| pixel.0[3] < 1.0),
        DynamicImage::ImageLumaA8(buffer) => buffer.pixels().any(|pixel| pixel.0[1] < 255),
        DynamicImage::ImageLumaA16(buffer) => buffer.pixels().any(|pixel| pixel.0[1] < u16::MAX),
        _ => false,
    }
}

pub fn enforce_encoded_limit(length: usize) -> Result<()> {
    if length > MAX_IMAGE_INPUT_BYTES {
        return Err(Error::new(
            ErrorCode::InspectionLimit,
            "image.input_too_large: encoded image exceeds the 32 MiB limit",
        ));
    }
    Ok(())
}

pub fn enforce_decoded_limit(width: u32, height: u32) -> Result<()> {
    let pixels = u64::from(width).saturating_mul(u64::from(height));
    if pixels > MAX_IMAGE_PIXELS {
        return Err(Error::new(
            ErrorCode::InspectionLimit,
            "image.decoded_too_large: decoded image exceeds the 25-megapixel limit",
        ));
    }
    Ok(())
}

fn png_is_animated(bytes: &[u8]) -> bool {
    png_chunks(bytes).any(|kind| kind == b"acTL")
}

/// The extended header has a flag for it. The letters "ANIM" can also turn up in a still picture.
fn webp_is_animated(bytes: &[u8]) -> bool {
    bytes.get(12..16) == Some(b"VP8X") && bytes.get(20).is_some_and(|flags| flags & 0x02 != 0)
}

fn gif_frame_count(bytes: &[u8]) -> u32 {
    if bytes.len() < 13 || !(bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        return 0;
    }
    let packed = bytes[10];
    let mut cursor = 13_usize;
    if packed & 0x80 != 0 {
        cursor += 3 * (1 << ((packed & 7) + 1));
    }
    let mut frames = 0_u32;
    while cursor < bytes.len() {
        match bytes[cursor] {
            0x3b => break,
            0x2c => {
                frames += 1;
                if cursor + 10 > bytes.len() {
                    break;
                }
                let local = bytes[cursor + 9];
                cursor += 10;
                if local & 0x80 != 0 {
                    cursor += 3 * (1 << ((local & 7) + 1));
                }
                cursor += 1;
                while cursor < bytes.len() {
                    let size = bytes[cursor] as usize;
                    cursor += 1;
                    if size == 0 {
                        break;
                    }
                    cursor = cursor.saturating_add(size);
                }
            }
            0x21 => {
                cursor += 2;
                while cursor < bytes.len() {
                    let size = bytes[cursor] as usize;
                    cursor += 1;
                    if size == 0 {
                        break;
                    }
                    cursor = cursor.saturating_add(size);
                }
            }
            _ => cursor += 1,
        }
    }
    frames
}

/// Reads integers from a TIFF structure, which starts by naming its byte order.
struct TiffReader<'a> {
    bytes: &'a [u8],
    little: bool,
}

impl<'a> TiffReader<'a> {
    fn new(bytes: &'a [u8]) -> Option<Self> {
        let little = bytes.starts_with(b"II*\0");
        (little || bytes.starts_with(b"MM\0*")).then_some(Self { bytes, little })
    }

    fn u16_at(&self, offset: usize) -> Option<u16> {
        let value = self.bytes.get(offset..offset.checked_add(2)?)?;
        let value = value.try_into().ok()?;
        Some(if self.little {
            u16::from_le_bytes(value)
        } else {
            u16::from_be_bytes(value)
        })
    }

    fn u32_at(&self, offset: usize) -> Option<u32> {
        let value = self.bytes.get(offset..offset.checked_add(4)?)?;
        let value = value.try_into().ok()?;
        Some(if self.little {
            u32::from_le_bytes(value)
        } else {
            u32::from_be_bytes(value)
        })
    }
}

fn tiff_page_count(bytes: &[u8]) -> u32 {
    let Some(tiff) = TiffReader::new(bytes) else {
        return 1;
    };
    let mut offset = tiff.u32_at(4).unwrap_or(0);
    let mut pages = 0_u32;
    while offset != 0 && pages < 64 {
        let start = offset as usize;
        let count = tiff.u16_at(start).unwrap_or(0) as usize;
        let next_at = start
            .saturating_add(2)
            .saturating_add(count.saturating_mul(12));
        pages += 1;
        offset = tiff.u32_at(next_at).unwrap_or(0);
    }
    pages.max(1)
}

/// Whether the first picture is marked as a reduced copy of another one in the file. Camera raw
/// files start like this, with a thumbnail that would otherwise pass for the photo.
fn tiff_starts_with_a_preview(bytes: &[u8]) -> bool {
    const NEW_SUBFILE_TYPE: u16 = 254;
    let first_flags = || {
        let tiff = TiffReader::new(bytes)?;
        let start = tiff.u32_at(4)? as usize;
        let entries = start.checked_add(2)?;
        (0..usize::from(tiff.u16_at(start)?))
            .filter_map(|entry| entries.checked_add(entry * 12))
            .find(|entry| tiff.u16_at(*entry) == Some(NEW_SUBFILE_TYPE))
            .and_then(|entry| tiff.u32_at(entry.checked_add(8)?))
    };
    first_flags().is_some_and(|flags| flags & 1 != 0)
}

fn looks_like_pdf(bytes: &[u8]) -> bool {
    bytes.starts_with(b"%PDF")
}

fn looks_like_zip(bytes: &[u8]) -> bool {
    bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06")
}

fn looks_like_office(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0xd0, 0xcf, 0x11, 0xe0]) || bytes.starts_with(b"{\\rtf")
}

fn looks_like_video(bytes: &[u8]) -> bool {
    if bytes.len() >= 4 && bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        return true;
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let brand = &bytes[8..12];
        if matches!(brand, b"M4A " | b"M4B " | b"M4P " | b"mp4a") {
            return false;
        }
        return !matches!(
            brand,
            b"heic" | b"heix" | b"hevc" | b"hevx" | b"mif1" | b"msf1" | b"heif" | b"avif" | b"avis"
        );
    }
    false
}

fn looks_like_audio(bytes: &[u8]) -> bool {
    if bytes.len() >= 3 && bytes.starts_with(b"ID3") {
        return true;
    }
    if bytes.len() >= 4 && (bytes.starts_with(b"fLaC") || bytes.starts_with(b"OggS")) {
        return true;
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WAVE" {
        return true;
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let brand = &bytes[8..12];
        if matches!(brand, b"M4A " | b"M4B " | b"M4P " | b"mp4a") {
            return true;
        }
    }
    bytes.len() >= 2 && bytes[0] == 0xff && bytes[1] & 0xe0 == 0xe0 && bytes[1] != 0xd8
}

pub fn unrecognized_input(bytes: &[u8]) -> Error {
    if looks_like_audio(bytes) {
        return Error::new(
            ErrorCode::InspectionUnsupported,
            "This is audio. The web app handles photos and video. Open sound files in the Fitifact desktop app.",
        );
    }
    if looks_like_video(bytes) {
        return Error::new(
            ErrorCode::InspectionUnsupported,
            "This video can't be opened in the web app. Open it in the Fitifact desktop app.",
        );
    }
    if looks_like_pdf(bytes) {
        return Error::new(
            ErrorCode::InspectionUnsupported,
            "This is a PDF. Fitifact adapts photos, video, and sound files, not documents.",
        );
    }
    if looks_like_office(bytes) {
        return Error::new(
            ErrorCode::InspectionUnsupported,
            "This is an Office document. Fitifact adapts photos, video, and sound files, not documents.",
        );
    }
    if looks_like_zip(bytes) {
        return Error::new(
            ErrorCode::InspectionUnsupported,
            "This is an archive or Office file. Fitifact adapts photos, video, and sound, not ZIP or documents.",
        );
    }
    Error::new(
        ErrorCode::InspectionUnsupported,
        "the input is not a recognized image",
    )
}

/// What a JPEG's picture index (CIPA DC-007, "MPF") lists beside the photo it opens with.
#[derive(Debug, PartialEq, Eq)]
enum ExtraPictures {
    None,
    /// HDR data or a preview, which are parts of one photo.
    Supporting,
    /// A panorama, a 3D pair or another set, or an index that cannot be read and may list one.
    Separate,
}

fn jpeg_extra_pictures(bytes: &[u8]) -> ExtraPictures {
    let index = jpeg_segments(bytes)
        .filter(|(marker, _)| *marker == 0xe2)
        .find_map(|(_, payload)| payload.strip_prefix(b"MPF\0"));
    let Some(index) = index else {
        return ExtraPictures::None;
    };
    match listed_picture_kinds(index).as_deref() {
        None | Some([]) => ExtraPictures::Separate,
        Some([_]) => ExtraPictures::None,
        Some(kinds) if kinds.iter().any(|kind| kind >> 16 == 2) => ExtraPictures::Separate,
        Some(_) => ExtraPictures::Supporting,
    }
}

fn listed_picture_kinds(index: &[u8]) -> Option<Vec<u32>> {
    const PICTURE_LIST: u16 = 0xb002;
    let tiff = TiffReader::new(index)?;
    let directory = tiff.u32_at(4)? as usize;
    let entry = (0..usize::from(tiff.u16_at(directory)?))
        .map(|number| directory.saturating_add(2 + 12 * number))
        .find(|at| tiff.u16_at(*at) == Some(PICTURE_LIST))?;
    let pictures = tiff.u32_at(entry.checked_add(4)?)? as usize / 16;
    let list = tiff.u32_at(entry.checked_add(8)?)? as usize;
    (0..pictures)
        .map(|number| {
            let attributes = tiff.u32_at(list.checked_add(number.checked_mul(16)?)?)?;
            Some(attributes & 0x00ff_ffff)
        })
        .collect()
}

pub(crate) fn contains_image_metadata(bytes: &[u8], format: &ImageFormat) -> bool {
    match format {
        ImageFormat::Jpeg => {
            jpeg_segments(bytes).any(|(marker, _)| matches!(marker, 0xe1 | 0xe2 | 0xed | 0xfe))
        }
        ImageFormat::Png => png_chunks(bytes)
            .any(|kind| matches!(kind, b"eXIf" | b"iCCP" | b"iTXt" | b"tEXt" | b"zTXt")),
        _ => false,
    }
}

fn jpeg_segments(bytes: &[u8]) -> impl Iterator<Item = (u8, &[u8])> {
    let mut segments = Vec::new();
    if !bytes.starts_with(&[0xff, 0xd8]) {
        return segments.into_iter();
    }
    let mut cursor = 2_usize;
    while cursor + 4 <= bytes.len() {
        if bytes[cursor] != 0xff {
            cursor += 1;
            continue;
        }
        while cursor < bytes.len() && bytes[cursor] == 0xff {
            cursor += 1;
        }
        if cursor >= bytes.len() {
            break;
        }
        let marker = bytes[cursor];
        cursor += 1;
        if matches!(marker, 0xd9 | 0xda) {
            break;
        }
        if matches!(marker, 0x01 | 0xd0..=0xd7) {
            continue;
        }
        if cursor + 2 > bytes.len() {
            break;
        }
        let length = usize::from(u16::from_be_bytes([bytes[cursor], bytes[cursor + 1]]));
        if length < 2 || cursor + length > bytes.len() {
            break;
        }
        segments.push((marker, &bytes[cursor + 2..cursor + length]));
        cursor += length;
    }
    segments.into_iter()
}

fn png_chunks(bytes: &[u8]) -> impl Iterator<Item = &[u8; 4]> {
    let mut chunks = Vec::new();
    let mut cursor = PNG_SIG.len();
    while bytes.starts_with(PNG_SIG) && cursor + 12 <= bytes.len() {
        let length = u32::from_be_bytes([
            bytes[cursor],
            bytes[cursor + 1],
            bytes[cursor + 2],
            bytes[cursor + 3],
        ]) as usize;
        let Some(end) = cursor
            .checked_add(12)
            .and_then(|value| value.checked_add(length))
        else {
            break;
        };
        if end > bytes.len() {
            break;
        }
        let kind: &[u8; 4] = bytes[cursor + 4..cursor + 8]
            .try_into()
            .expect("four-byte PNG chunk type");
        chunks.push(kind);
        cursor = end;
    }
    chunks.into_iter()
}

pub fn encode_jpeg_bytes(bytes: &[u8]) -> Result<Vec<u8>> {
    enforce_encoded_limit(bytes.len())?;
    let format = sniff_format(bytes).ok_or_else(|| {
        Error::new(
            ErrorCode::InputInvalid,
            "the input is not a recognized image",
        )
    })?;
    if format != ImageFormat::Png {
        return Err(Error::new(
            ErrorCode::InputInvalid,
            "v0.1 encodes only PNG sources to JPEG",
        ));
    }
    if png_is_animated(bytes) {
        return Err(Error::new(
            ErrorCode::InputInvalid,
            "v0.1 refuses animated PNG",
        ));
    }
    let image = DecodedImage::from_bytes(bytes)?.into_srgb()?;
    if image_has_transparency(&image) {
        return Err(Error::new(
            ErrorCode::NoValidPlan,
            "image.transparency_flattening_refused: PNG alpha cannot be flattened implicitly",
        ));
    }
    encode_dynamic_jpeg(&image)
}

fn encode_dynamic_jpeg(image: &DynamicImage) -> Result<Vec<u8>> {
    let rgb = image.to_rgb8();
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, 90)
        .encode(
            rgb.as_raw(),
            rgb.width(),
            rgb.height(),
            ColorType::Rgb8.into(),
        )
        .map_err(|_| Error::new(ErrorCode::ExecutionFailed, "JPEG encoding failed"))?;
    Ok(out)
}

#[derive(Debug, Default)]
pub struct ImageProvider;

impl TransformProvider for ImageProvider {
    fn execute(
        &self,
        input: &Path,
        output: &Path,
        plan: &Plan,
        _ctx: &ExecutionContext,
    ) -> Result<()> {
        crate::runtime::validate_plan_shape(plan)?;
        let step = plan
            .steps
            .first()
            .ok_or_else(|| Error::new(ErrorCode::InputInvalid, "the image plan has no steps"))?;
        if step.operation != crate::capability::TransformId::EncodeJpeg {
            return Err(Error::new(
                ErrorCode::InputInvalid,
                "the image provider only executes JPEG encode plans",
            ));
        }
        let input_length = std::fs::metadata(input)
            .map_err(|err| {
                Error::new(
                    ErrorCode::InputInvalid,
                    format!("cannot inspect image input metadata: {err}"),
                )
            })?
            .len();
        if input_length > MAX_IMAGE_INPUT_BYTES as u64 {
            return Err(Error::new(
                ErrorCode::InspectionLimit,
                "image.input_too_large: encoded image exceeds the 32 MiB limit",
            ));
        }
        let bytes = std::fs::read(input).map_err(|err| {
            Error::new(
                ErrorCode::InputInvalid,
                format!("cannot read image input: {err}"),
            )
        })?;
        let encoded = encode_jpeg_bytes(&bytes)?;
        std::fs::write(output, encoded).map_err(|err| {
            Error::new(
                ErrorCode::ExecutionFailed,
                format!("cannot write JPEG output: {err}"),
            )
        })?;
        Ok(())
    }

    fn stream_hashes(
        &self,
        _path: &Path,
        _artifact: &Artifact,
        _ctx: &ExecutionContext,
    ) -> Result<StreamHashes> {
        Ok(StreamHashes {
            algorithm: "none".into(),
            video: String::new(),
            audio: None,
        })
    }
}

pub fn jpeg_expected(width: u32, height: u32) -> Vec<ExpectedFact> {
    vec![
        ExpectedFact {
            field: crate::constraints::Field::ImageFormat,
            value: ExpectedValue::Text("jpeg".into()),
        },
        ExpectedFact {
            field: crate::constraints::Field::ImageWidth,
            value: ExpectedValue::Integer(u64::from(width)),
        },
        ExpectedFact {
            field: crate::constraints::Field::ImageHeight,
            value: ExpectedValue::Integer(u64::from(height)),
        },
    ]
}

pub fn sample_png_rgb(width: u32, height: u32) -> Vec<u8> {
    use image::{ImageFormat, Rgb, RgbImage};
    let img = RgbImage::from_pixel(width, height, Rgb([200, 40, 40]));
    let mut out = Cursor::new(Vec::new());
    DynamicImage::ImageRgb8(img)
        .write_to(&mut out, ImageFormat::Png)
        .expect("png encode");
    out.into_inner()
}

pub fn sample_jpeg_rgb(width: u32, height: u32) -> Vec<u8> {
    encode_dynamic_jpeg(&DynamicImage::ImageRgb8(image::RgbImage::from_pixel(
        width,
        height,
        image::Rgb([200, 40, 40]),
    )))
    .expect("jpeg encode")
}

pub fn sample_webp_rgb(width: u32, height: u32) -> Vec<u8> {
    encode_dynamic(width, height, image::ImageFormat::WebP)
}

pub fn sample_bmp_rgb(width: u32, height: u32) -> Vec<u8> {
    encode_dynamic(width, height, image::ImageFormat::Bmp)
}

pub fn sample_tiff_rgb(width: u32, height: u32) -> Vec<u8> {
    encode_dynamic(width, height, image::ImageFormat::Tiff)
}

pub fn sample_gif_rgb(width: u32, height: u32) -> Vec<u8> {
    encode_dynamic(width, height, image::ImageFormat::Gif)
}

pub fn sample_animated_gif(width: u32, height: u32) -> Vec<u8> {
    let mut pixels_a = Vec::with_capacity((width * height * 3) as usize);
    let mut pixels_b = Vec::with_capacity((width * height * 3) as usize);
    for _ in 0..width * height {
        pixels_a.extend_from_slice(&[200, 40, 40]);
        pixels_b.extend_from_slice(&[40, 80, 200]);
    }
    let mut out = Vec::new();
    {
        let mut encoder =
            gif::Encoder::new(&mut out, width as u16, height as u16, &[]).expect("gif encoder");
        encoder.set_repeat(gif::Repeat::Infinite).expect("gif loop");
        let frame_a = gif::Frame::from_rgb(width as u16, height as u16, &pixels_a);
        let frame_b = gif::Frame::from_rgb(width as u16, height as u16, &pixels_b);
        encoder.write_frame(&frame_a).expect("gif frame a");
        encoder.write_frame(&frame_b).expect("gif frame b");
    }
    out
}

fn encode_dynamic(width: u32, height: u32, format: image::ImageFormat) -> Vec<u8> {
    use image::{Rgb, RgbImage};
    let img = RgbImage::from_pixel(width, height, Rgb([200, 40, 40]));
    let mut out = Cursor::new(Vec::new());
    DynamicImage::ImageRgb8(img)
        .write_to(&mut out, format)
        .expect("image encode");
    out.into_inner()
}

pub fn animated_webp_header() -> Vec<u8> {
    let mut bytes = b"RIFF\0\0\0\0WEBPVP8X".to_vec();
    bytes.extend_from_slice(&[0x0a, 0, 0, 0, 0x12, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    bytes.extend_from_slice(b"ANIM");
    bytes.extend_from_slice(&[0, 0, 0, 0]);
    let payload = (bytes.len() - 8) as u32;
    bytes[4..8].copy_from_slice(&payload.to_le_bytes());
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_webp_that_says_so_is_animated() {
        assert!(webp_is_animated(&animated_webp_header()));
        let still = [&sample_webp_rgb(8, 8)[..], b"XMP ANIMAL"].concat();
        assert_eq!(
            artifact_from_bytes(None, &still)
                .unwrap()
                .image
                .unwrap()
                .animated,
            Some(false)
        );
    }

    #[test]
    fn a_raw_photo_is_not_taken_for_its_thumbnail() {
        let mut tiff = sample_tiff_rgb(16, 12);
        assert!(artifact_from_bytes(None, &tiff).is_ok());
        let entry = u32::from_le_bytes(tiff[4..8].try_into().unwrap()) as usize + 2;
        // NewSubfileType, one LONG: a reduced copy.
        tiff[entry..entry + 12].copy_from_slice(&[254, 0, 4, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
        let error = artifact_from_bytes(None, &tiff).unwrap_err();
        assert_eq!(error.code, ErrorCode::InspectionUnsupported);
        assert!(error.message.starts_with("image.preview_only:"));
    }

    #[test]
    fn sniffs_png_and_jpeg_magic_not_extension() {
        assert_eq!(sniff_format(PNG_SIG), Some(ImageFormat::Png));
        assert_eq!(
            sniff_format(&[0xFF, 0xD8, 0xFF, 0xE0]),
            Some(ImageFormat::Jpeg)
        );
        assert_eq!(sniff_format(b"BM\0\0"), Some(ImageFormat::Bmp));
        assert_eq!(sniff_format(b"not-an-image"), None);
    }

    #[test]
    fn unrecognized_magic_explains_video_pdf_and_zip() {
        let mut video = vec![0_u8; 12];
        video[4..8].copy_from_slice(b"ftyp");
        video[8..12].copy_from_slice(b"isom");
        assert!(unrecognized_input(&video).message.contains("video"));
        assert!(unrecognized_input(b"%PDF-1.7").message.contains("PDF"));
        assert!(
            unrecognized_input(&[0xd0, 0xcf, 0x11, 0xe0])
                .message
                .contains("Office")
        );
        assert!(
            unrecognized_input(b"PK\x03\x04rest")
                .message
                .contains("archive")
        );
        assert!(unrecognized_input(b"ID3\x04rest").message.contains("audio"));
        let mut wav = b"RIFF....WAVE".to_vec();
        wav[4..8].copy_from_slice(b"size");
        assert!(unrecognized_input(&wav).message.contains("audio"));
    }

    #[test]
    fn riff_without_webp_is_not_an_image() {
        let mut bytes = b"RIFF....XXXX".to_vec();
        bytes[4..8].copy_from_slice(b"size");
        assert_eq!(sniff_format(&bytes), None);
    }

    #[test]
    fn jpeg_noop_and_png_encode_round_trip() {
        let jpeg = sample_jpeg_rgb(8, 8);
        let png = sample_png_rgb(8, 8);
        let jpeg_art = artifact_from_bytes(None, &jpeg).unwrap();
        let png_art = artifact_from_bytes(None, &png).unwrap();
        assert_eq!(
            jpeg_art.image.as_ref().unwrap().format,
            Some(ImageFormat::Jpeg)
        );
        assert_eq!(
            png_art.image.as_ref().unwrap().format,
            Some(ImageFormat::Png)
        );
        let encoded = encode_jpeg_bytes(&png).unwrap();
        let out = artifact_from_bytes(None, &encoded).unwrap();
        assert_eq!(out.image.as_ref().unwrap().format, Some(ImageFormat::Jpeg));
        assert_eq!(out.image.as_ref().unwrap().width, Some(8));
        assert_eq!(out.image.as_ref().unwrap().height, Some(8));
    }
}
