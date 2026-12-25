//! Converts decoded pixels to sRGB. Outputs carry no color profile, so pixels from a wider one,
//! such as an iPhone's Display P3, would otherwise look washed out.

use image::DynamicImage;
use moxcms::{ColorProfile, DataColorSpace, Layout, TransformExecutor, TransformOptions};

/// Colors spread over the cube. A profile that moves all of them by at most one step is sRGB in
/// practice, and most of the profiles in ordinary photos are.
const PROBES: [u8; 24] = [
    255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 128, 64, 64, 200, 128, 32, 64, 160, 128, 128, 128, 230,
    200, 180,
];

#[derive(Debug)]
pub(crate) struct ToSrgb(ColorProfile);

/// Whether the profile describes gray or ink instead of screen colors.
/// ponytail: the plan only says so. Convert these too if people send many of them.
pub(crate) fn is_gray_or_print(icc: &[u8]) -> bool {
    ColorProfile::new_from_slice(icc)
        .is_ok_and(|profile| profile.color_space != DataColorSpace::Rgb)
}

impl ToSrgb {
    /// `None` when the pixels can stay as they are: the profile already looks like sRGB, or it
    /// does not fit them and sRGB is what every viewer assumes.
    pub(crate) fn new(icc: &[u8], image: &DynamicImage) -> Option<Self> {
        let rgb = matches!(
            image,
            DynamicImage::ImageRgb8(_)
                | DynamicImage::ImageRgba8(_)
                | DynamicImage::ImageRgb16(_)
                | DynamicImage::ImageRgba16(_)
        );
        let profile = ColorProfile::new_from_slice(icc).ok()?;
        if !rgb || profile.color_space != DataColorSpace::Rgb {
            return None;
        }
        let mut moved = [0_u8; PROBES.len()];
        profile
            .create_transform_8bit(
                Layout::Rgb,
                &ColorProfile::new_srgb(),
                Layout::Rgb,
                TransformOptions::default(),
            )
            .ok()?
            .transform(&PROBES, &mut moved)
            .ok()?;
        PROBES
            .iter()
            .zip(moved)
            .any(|(before, after)| before.abs_diff(after) > 1)
            .then_some(Self(profile))
    }

    /// Whether every pixel was converted.
    pub(crate) fn apply(&self, image: &mut DynamicImage) -> bool {
        let srgb = ColorProfile::new_srgb();
        let options = TransformOptions::default();
        match image {
            DynamicImage::ImageRgb8(pixels) => self
                .0
                .create_transform_8bit(Layout::Rgb, &srgb, Layout::Rgb, options)
                .is_ok_and(|to_srgb| in_rows(&*to_srgb, pixels, 3)),
            DynamicImage::ImageRgba8(pixels) => self
                .0
                .create_transform_8bit(Layout::Rgba, &srgb, Layout::Rgba, options)
                .is_ok_and(|to_srgb| in_rows(&*to_srgb, pixels, 4)),
            DynamicImage::ImageRgb16(pixels) => self
                .0
                .create_transform_16bit(Layout::Rgb, &srgb, Layout::Rgb, options)
                .is_ok_and(|to_srgb| in_rows(&*to_srgb, pixels, 3)),
            DynamicImage::ImageRgba16(pixels) => self
                .0
                .create_transform_16bit(Layout::Rgba, &srgb, Layout::Rgba, options)
                .is_ok_and(|to_srgb| in_rows(&*to_srgb, pixels, 4)),
            _ => false,
        }
    }
}

/// Converts a slice at a time, so a large photo never needs a second full copy in memory.
fn in_rows<V: Copy + Default>(
    to_srgb: &dyn TransformExecutor<V>,
    pixels: &mut [V],
    channels: usize,
) -> bool {
    let mut converted = vec![V::default(); 4_096 * channels];
    pixels.chunks_mut(converted.len()).all(|row| {
        let converted = &mut converted[..row.len()];
        let done = to_srgb.transform(row, converted).is_ok();
        row.copy_from_slice(converted);
        done
    })
}
