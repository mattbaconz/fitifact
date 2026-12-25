use std::fs;
use std::io::Cursor;
use std::path::PathBuf;

use fitifact::image::{
    sample_animated_gif, sample_bmp_rgb, sample_gif_rgb, sample_jpeg_rgb, sample_png_rgb,
    sample_tiff_rgb,
};
use image::{DynamicImage, ImageFormat, Rgb, RgbImage, Rgba, RgbaImage};
use moxcms::ColorProfile;

fn main() {
    let output = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/image");
    fs::create_dir_all(&output).expect("create fixture directory");

    write(&output, "compatible-jpeg.jpg", sample_jpeg_rgb(8, 8));
    write(&output, "mismatch-png.png", sample_png_rgb(8, 8));

    let transparent = RgbaImage::from_fn(64, 64, |x, y| {
        let alpha = ((x + y) * 2).min(255) as u8;
        Rgba([32, 112, 78, alpha])
    });
    write_png(
        &output,
        "transparent-png.png",
        DynamicImage::ImageRgba8(transparent),
    );

    let crop_grid = RgbImage::from_fn(640, 360, |x, y| {
        if x % 80 < 3 || y % 60 < 3 {
            Rgb([24, 31, 27])
        } else if x < 160 {
            Rgb([204, 91, 69])
        } else if x >= 480 {
            Rgb([218, 166, 64])
        } else {
            Rgb([58, 132, 92])
        }
    });
    write_png(&output, "crop-grid.png", DynamicImage::ImageRgb8(crop_grid));

    let oversized = RgbImage::from_pixel(6_251, 4_000, Rgb([40, 96, 70]));
    write_png(
        &output,
        "oversized-pixels.png",
        DynamicImage::ImageRgb8(oversized),
    );

    write(
        &output,
        "malformed-image.jpg",
        b"\xff\xd8\xff\xe0\0\x10JFIF\0fitifact-truncated".to_vec(),
    );

    let mut webp = Cursor::new(Vec::new());
    DynamicImage::ImageRgb8(RgbImage::from_pixel(8, 8, Rgb([200, 40, 40])))
        .write_to(&mut webp, ImageFormat::WebP)
        .expect("encode WebP fixture");
    write(&output, "still-webp.webp", webp.into_inner());

    write(&output, "still-bmp.bmp", sample_bmp_rgb(8, 8));
    write(&output, "still-tiff.tiff", sample_tiff_rgb(8, 8));
    write(&output, "still-gif.gif", sample_gif_rgb(8, 8));
    write(&output, "animated-gif.gif", sample_animated_gif(8, 8));

    let heic = fs::read(output.join("synthetic-single.heic")).expect("read HEIC fixture");
    write(&output, "iphone-layout.heic", in_iphone_layout(&heic));
    write(&output, "display-p3.heic", in_display_p3(heic));
}

/// The same picture twice, laid out like a portrait photo from an iPhone with iOS 18: hidden tiles
/// make up one picture that is shown turned, next to a preview, Exif details, an HDR gain map with
/// the tone map that uses it, and depth.
fn in_iphone_layout(heic: &[u8]) -> Vec<u8> {
    let part = |name: &[u8; 4]| {
        let name_at = heic.windows(4).position(|window| window == name);
        let start = name_at.expect("HEIC box") - 4;
        let size = u32::from_be_bytes(heic[start..start + 4].try_into().expect("four bytes"));
        &heic[start..start + size as usize]
    };
    let size = |width: u32, height: u32| {
        heic_box(
            b"ispe",
            &[&[0; 4], &width.to_be_bytes(), &height.to_be_bytes()],
        )
    };
    let extra = |name: &str| heic_box(b"auxC", &[&[0; 4], name.as_bytes(), b"\0"]);
    let properties = [
        part(b"hvcC").to_vec(),
        size(16, 12),
        size(32, 12),
        heic_box(b"irot", &[&[3]]),
        extra("urn:com:apple:photo:2020:aux:hdrgainmap"),
        extra("urn:mpeg:hevc:2015:auxid:2"),
    ];
    // Properties are numbered from 1. With 0x80 a reader has to understand them.
    const CODED: u8 = 0x81;
    const TILE: u8 = 2;
    const WHOLE: u8 = 3;
    const TURNED: u8 = 0x84;
    const GAIN: u8 = 5;
    const DEPTH: u8 = 6;
    let pixels = &part(b"mdat")[8..];
    let one_row_of_two = [0, 0, 0, 1, 0, 32, 0, 12];
    // Kind, whether it is hidden, data, properties. Items are numbered from 1 as well.
    type Item<'a> = (&'a [u8; 4], u8, &'a [u8], &'a [u8]);
    let items: [Item; 8] = [
        (b"hvc1", 1, pixels, &[CODED, TILE]),
        (b"hvc1", 1, pixels, &[CODED, TILE]),
        (b"grid", 0, &one_row_of_two, &[WHOLE, TURNED]),
        (b"hvc1", 0, pixels, &[CODED, TILE, TURNED]),
        (b"Exif", 1, b"\0\0\0\0Exif", &[]),
        (b"hvc1", 0, pixels, &[CODED, TILE, GAIN, TURNED]),
        (b"hvc1", 0, pixels, &[CODED, TILE, DEPTH, TURNED]),
        (b"tmap", 0, &[0; 62], &[WHOLE, TURNED]),
    ];
    let links: [(&[u8; 4], u8, &[u8]); 6] = [
        (b"dimg", 3, &[1, 2]),
        (b"thmb", 4, &[3]),
        (b"cdsc", 5, &[3]),
        (b"auxl", 6, &[3]),
        (b"auxl", 7, &[3]),
        (b"dimg", 8, &[3, 6]),
    ];
    let count = items.len() as u8;
    let numbered = || (1..).zip(&items);
    let names = numbered().flat_map(|(id, (kind, hidden, _, _))| {
        heic_box(b"infe", &[&[2, 0, 0, *hidden, 0, id, 0, 0], *kind, b"\0"])
    });
    let names = heic_box(
        b"iinf",
        &[&[0, 0, 0, 0, 0, count], &names.collect::<Vec<_>>()],
    );
    let links = links.iter().flat_map(|(kind, from, to)| {
        let to = to.iter().flat_map(|id| [0, *id]).collect::<Vec<_>>();
        heic_box(kind, &[&[0, *from, 0, (to.len() / 2) as u8], &to])
    });
    let links = heic_box(b"iref", &[&[0; 4], &links.collect::<Vec<_>>()]);
    let described = numbered().flat_map(|(id, (_, _, _, properties))| {
        [&[0, id, properties.len() as u8], *properties].concat()
    });
    let described = heic_box(
        b"ipma",
        &[
            &[0, 0, 0, 0, 0, 0, 0, count],
            &described.collect::<Vec<_>>(),
        ],
    );
    let described = heic_box(
        b"iprp",
        &[&heic_box(b"ipco", &[&properties.concat()]), &described],
    );
    // Readers choose one of these: with the tone map, or the plain picture.
    let choice = heic_box(
        b"altr",
        &[&[0, 0, 0, 0, 0, 0, 0, 100, 0, 0, 0, 2, 0, 0, 0, 8, 0, 0, 0, 3]],
    );
    let meta = |mut at: usize| {
        let places = numbered().flat_map(|(id, (_, _, data, _))| {
            let place = [at as u32, data.len() as u32].map(u32::to_be_bytes);
            at += data.len();
            [&[0, id, 0, 0, 0, 1][..], &place[0], &place[1]].concat()
        });
        let places = places.collect::<Vec<_>>();
        heic_box(
            b"meta",
            &[
                &[0; 4],
                &heic_box(b"hdlr", &[&[0; 8], b"pict", &[0; 13]]),
                &heic_box(b"pitm", &[&[0, 0, 0, 0, 0, 3]]),
                &heic_box(b"iloc", &[&[0, 0, 0, 0, 0x44, 0, 0, count], &places]),
                &names,
                &links,
                &described,
                &heic_box(b"grpl", &[&choice]),
            ],
        )
    };
    let brands = heic_box(b"ftyp", &[b"heic\0\0\0\0mif1MiHBheictmap"]);
    let data = items.map(|(_, _, data, _)| data).concat();
    let start = brands.len() + meta(0).len() + 8;
    [brands, meta(start), heic_box(b"mdat", &[&data])].concat()
}

fn heic_box(kind: &[u8; 4], parts: &[&[u8]]) -> Vec<u8> {
    let body = parts.concat();
    [&(body.len() as u32 + 8).to_be_bytes()[..], kind, &body].concat()
}

/// The same picture with the Display P3 profile that iPhones attach to their photos.
fn in_display_p3(mut heic: Vec<u8>) -> Vec<u8> {
    let mut profile = ColorProfile::new_display_p3()
        .encode()
        .expect("encode Display P3");
    // Its date, 2026-08-25 instead of now, so every run writes the same file.
    profile[24..36].copy_from_slice(&[7, 234, 0, 8, 0, 25, 0, 0, 0, 0, 0, 0]);
    let property = [
        &(profile.len() as u32 + 12).to_be_bytes()[..],
        b"colrprof",
        &profile,
    ]
    .concat();
    let find = |heic: &[u8], name: &[u8; 4]| {
        let name_at = heic.windows(4).position(|window| window == name);
        name_at.expect("HEIC box") - 4
    };
    let add = |heic: &mut [u8], at: usize, more: usize| {
        let number = u32::from_be_bytes(heic[at..at + 4].try_into().expect("four bytes"));
        heic[at..at + 4].copy_from_slice(&(number + more as u32).to_be_bytes());
    };
    // The picture gets its fifth property: one more association, then the property itself.
    let links = find(&heic, b"ipma");
    heic[links + 18] += 1;
    heic.insert(links + 23, 5);
    add(&mut heic, links, 1);
    heic.splice(links..links, property.iter().copied());
    let ipco = find(&heic, b"ipco");
    add(&mut heic, ipco, property.len());
    for parent in [b"iprp", b"meta"] {
        let at = find(&heic, parent);
        add(&mut heic, at, property.len() + 1);
    }
    // The compressed picture follows these boxes, so it moved.
    let location = find(&heic, b"iloc");
    add(&mut heic, location + 22, property.len() + 1);
    heic
}

fn write_png(output: &std::path::Path, name: &str, image: DynamicImage) {
    let mut bytes = Cursor::new(Vec::new());
    image
        .write_to(&mut bytes, ImageFormat::Png)
        .expect("encode PNG fixture");
    write(output, name, bytes.into_inner());
}

fn write(output: &std::path::Path, name: &str, bytes: Vec<u8>) {
    fs::write(output.join(name), bytes).expect("write fixture");
}
