//! Turning a received upload into its stored form.
//!
//! Same policy as v1: images are re-encoded to WebP (quality 82, at most 2400
//! pixels wide, EXIF orientation applied and metadata dropped), which also
//! neutralises malformed files; videos are kept as they are. Every stored file
//! gets a random server-chosen name.

use super::sniff::{self, ImageFormat, Kind, VideoFormat};
use image::{DynamicImage, ImageDecoder, ImageReader, Limits, imageops::FilterType};
use regex::Regex;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::LazyLock,
};

pub const MAX_IMAGE_WIDTH: u32 = 2400;
pub const WEBP_QUALITY: f32 = 82.0;
/// Largest picture accepted, per side. Guards the decoder against decompression bombs.
const MAX_SOURCE_SIDE: u32 = 16_384;

static SERVED_NAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[a-f0-9]{16}\.(webp|webm|mp4)$").expect("valid regex"));

/// Whether `name` is a name this store hands out — and therefore safe to join to the uploads directory.
pub fn is_served_name(name: &str) -> bool {
    SERVED_NAME.is_match(name)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaKind {
    Image,
    Video,
}

impl MediaKind {
    pub fn as_str(self) -> &'static str {
        match self {
            MediaKind::Image => "image",
            MediaKind::Video => "video",
        }
    }
}

/// A file now in the uploads directory.
#[derive(Debug, PartialEq, Eq)]
pub struct Stored {
    pub file_name: String,
    pub kind: MediaKind,
    pub bytes: u64,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    /// Not an image, WebM or MP4.
    #[error("unsupported file type")]
    Unsupported,
    /// A recognised type that could not be used; the message is meant for the author.
    #[error("{0}")]
    Unprocessable(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

fn random_name(extension: &str) -> String {
    let mut bytes = [0u8; 8];
    rand::fill(&mut bytes);
    format!("{}.{extension}", hex::encode(bytes))
}

/// An animated WebP announces itself in the flags of its `VP8X` header.
fn is_animated_webp(head: &[u8]) -> bool {
    head.len() > 20 && &head[12..16] == b"VP8X" && head[20] & 0x02 != 0
}

fn unprocessable(error: impl std::fmt::Display) -> StoreError {
    StoreError::Unprocessable(format!("this image could not be read ({error})"))
}

fn decode(path: &Path) -> Result<DynamicImage, StoreError> {
    let mut reader = ImageReader::open(path)?.with_guessed_format()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SOURCE_SIDE);
    limits.max_image_height = Some(MAX_SOURCE_SIDE);
    limits.max_alloc = Some(512 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(unprocessable)?;
    let orientation = decoder.orientation().map_err(unprocessable)?;
    let mut picture = DynamicImage::from_decoder(decoder).map_err(unprocessable)?;
    picture.apply_orientation(orientation);
    Ok(picture)
}

fn gif_is_animated(path: &Path) -> Result<bool, StoreError> {
    use image::AnimationDecoder;
    let file = std::io::BufReader::new(fs::File::open(path)?);
    let decoder = image::codecs::gif::GifDecoder::new(file).map_err(unprocessable)?;
    Ok(decoder.into_frames().take(2).count() > 1)
}

fn store_as_is(directory: &Path, temporary: &Path, extension: &str, kind: MediaKind) -> Result<Stored, StoreError> {
    let file_name = random_name(extension);
    fs::rename(temporary, directory.join(&file_name))?;
    let bytes = fs::metadata(directory.join(&file_name))?.len();
    Ok(Stored { file_name, kind, bytes, width: None, height: None })
}

fn store_image(directory: &Path, temporary: &Path) -> Result<Stored, StoreError> {
    let mut picture = decode(temporary)?;
    if picture.width() > MAX_IMAGE_WIDTH {
        picture = picture.resize(MAX_IMAGE_WIDTH, u32::MAX, FilterType::Lanczos3);
    }
    let rgba = picture.to_rgba8();
    let encoded = webp::Encoder::from_rgba(&rgba, rgba.width(), rgba.height()).encode(WEBP_QUALITY);
    let file_name = random_name("webp");
    fs::write(directory.join(&file_name), &*encoded)?;
    fs::remove_file(temporary)?;
    Ok(Stored {
        file_name,
        kind: MediaKind::Image,
        bytes: encoded.len() as u64,
        width: Some(rgba.width()),
        height: Some(rgba.height()),
    })
}

fn finalize_inner(directory: &Path, temporary: &Path) -> Result<Stored, StoreError> {
    let mut head = [0u8; 32];
    let read = fs::File::open(temporary)?.read(&mut head)?;
    match sniff::sniff(&head[..read]).ok_or(StoreError::Unsupported)? {
        Kind::Video(VideoFormat::WebM) => store_as_is(directory, temporary, "webm", MediaKind::Video),
        Kind::Video(VideoFormat::Mp4) => store_as_is(directory, temporary, "mp4", MediaKind::Video),
        Kind::Image(ImageFormat::Avif) => {
            Err(StoreError::Unprocessable("AVIF images are not supported yet: upload a JPEG, PNG or WebP".to_owned()))
        }
        Kind::Image(ImageFormat::Gif) if gif_is_animated(temporary)? => Err(StoreError::Unprocessable(
            "animated GIFs are not supported: upload a WebM or MP4 video, or an animated WebP".to_owned(),
        )),
        // Re-encoding would flatten the animation: keep the file, after checking it parses.
        Kind::Image(ImageFormat::WebP) if is_animated_webp(&head[..read]) => {
            let (width, height) = image::image_dimensions(temporary).map_err(unprocessable)?;
            let stored = store_as_is(directory, temporary, "webp", MediaKind::Image)?;
            Ok(Stored { width: Some(width), height: Some(height), ..stored })
        }
        Kind::Image(_) => store_image(directory, temporary),
    }
}

/// Moves a fully received upload from `temporary` into `directory` in its
/// stored form. Blocking (it decodes and encodes images): run it off the async
/// threads. The temporary file is gone afterwards, whatever the outcome.
pub fn finalize(directory: &Path, temporary: &Path) -> Result<Stored, StoreError> {
    let result = finalize_inner(directory, temporary);
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}

/// A path for an upload in progress. The leading dot keeps it from ever being served.
pub fn temporary_path(directory: &Path) -> PathBuf {
    let mut bytes = [0u8; 8];
    rand::fill(&mut bytes);
    directory.join(format!(".upload-{}", hex::encode(bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat as Encoding, Rgba, RgbaImage};

    fn scratch() -> PathBuf {
        let directory =
            std::env::temp_dir().join(format!("portfolio-store-test-{}", hex::encode(rand::random::<[u8; 8]>())));
        fs::create_dir_all(&directory).unwrap();
        directory
    }

    fn write_picture(directory: &Path, width: u32, height: u32, encoding: Encoding) -> PathBuf {
        let picture = RgbaImage::from_fn(width, height, |x, y| Rgba([(x % 256) as u8, (y % 256) as u8, 120, 255]));
        let path = temporary_path(directory);
        DynamicImage::ImageRgba8(picture).to_rgb8().save_with_format(&path, encoding).unwrap();
        path
    }

    #[test]
    fn served_names_are_strict() {
        assert!(is_served_name("0123456789abcdef.webp"));
        assert!(is_served_name("0123456789abcdef.mp4"));
        for bad in [
            "../secret.webp",
            "0123456789abcdef.png",
            "0123456789ABCDEF.webp",
            ".upload-0123456789abcdef",
            "a.webp",
            "",
        ] {
            assert!(!is_served_name(bad), "{bad:?}");
        }
    }

    #[test]
    fn pictures_become_webp_and_wide_ones_are_scaled_down() {
        let directory = scratch();
        let small = finalize(&directory, &write_picture(&directory, 320, 200, Encoding::Png)).unwrap();
        assert_eq!((small.kind, small.width, small.height), (MediaKind::Image, Some(320), Some(200)));
        assert!(is_served_name(&small.file_name) && small.file_name.ends_with(".webp"));
        let stored = fs::read(directory.join(&small.file_name)).unwrap();
        assert_eq!(stored.len() as u64, small.bytes);
        assert_eq!(&stored[..4], b"RIFF");
        assert_eq!(&stored[8..12], b"WEBP");

        let wide = finalize(&directory, &write_picture(&directory, 3000, 1500, Encoding::Jpeg)).unwrap();
        assert_eq!((wide.width, wide.height), (Some(2400), Some(1200)), "never wider than 2400, same proportions");

        // Only the two stored files remain: no temporary file is left behind.
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 2);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn videos_are_kept_byte_for_byte() {
        let directory = scratch();
        let mut bytes = vec![0x1a, 0x45, 0xdf, 0xa3];
        bytes.extend(std::iter::repeat_n(7u8, 5000));
        let path = temporary_path(&directory);
        fs::write(&path, &bytes).unwrap();
        let stored = finalize(&directory, &path).unwrap();
        assert_eq!((stored.kind, stored.bytes), (MediaKind::Video, 5004));
        assert!(stored.file_name.ends_with(".webm"));
        assert_eq!(fs::read(directory.join(&stored.file_name)).unwrap(), bytes);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn anything_else_is_refused_and_cleaned_up() {
        let directory = scratch();
        let text = temporary_path(&directory);
        fs::write(&text, b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>").unwrap();
        assert!(matches!(finalize(&directory, &text), Err(StoreError::Unsupported)));

        // Looks like a PNG, is not one.
        let fake = temporary_path(&directory);
        fs::write(&fake, [&[0x89, b'P', b'N', b'G'][..], &[0u8; 64]].concat()).unwrap();
        assert!(matches!(finalize(&directory, &fake), Err(StoreError::Unprocessable(_))));

        let avif = temporary_path(&directory);
        fs::write(&avif, [&b"\x00\x00\x00\x1cftypavif"[..], &[0u8; 64]].concat()).unwrap();
        assert!(
            matches!(finalize(&directory, &avif), Err(StoreError::Unprocessable(message)) if message.contains("AVIF"))
        );

        assert_eq!(fs::read_dir(&directory).unwrap().count(), 0, "refused uploads leave nothing behind");
        fs::remove_dir_all(directory).unwrap();
    }
}
