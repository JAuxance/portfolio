//! Magic-byte detection. The multipart `Content-Type` is supplied by the client
//! (and often missing), so it is never trusted: the first bytes decide.
//! Same rules as v1 (`src/app/api/admin/upload/route.ts`).

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageFormat {
    Jpeg,
    Png,
    Gif,
    WebP,
    Avif,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoFormat {
    WebM,
    Mp4,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Image(ImageFormat),
    Video(VideoFormat),
}

impl VideoFormat {
    pub fn extension(self) -> &'static str {
        match self {
            VideoFormat::WebM => "webm",
            VideoFormat::Mp4 => "mp4",
        }
    }
}

/// Number of leading bytes [`sniff`] needs to give a definite answer.
pub const HEADER_LEN: usize = 16;

/// Identifies a file from its first bytes, or `None` when it is not a format we accept.
pub fn sniff(head: &[u8]) -> Option<Kind> {
    if head.len() < HEADER_LEN {
        return None;
    }
    if head.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some(Kind::Image(ImageFormat::Jpeg));
    }
    if head.starts_with(&[0x89, b'P', b'N', b'G']) {
        return Some(Kind::Image(ImageFormat::Png));
    }
    if head.starts_with(b"GIF8") {
        return Some(Kind::Image(ImageFormat::Gif));
    }
    // RIFF….WEBP (still or animated)
    if head.starts_with(b"RIFF") && &head[8..12] == b"WEBP" {
        return Some(Kind::Image(ImageFormat::WebP));
    }
    // Matroska / WebM: EBML header
    if head.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        return Some(Kind::Video(VideoFormat::WebM));
    }
    // ISO base media: `ftyp` at offset 4, then the major brand.
    if &head[4..8] == b"ftyp" {
        return Some(match &head[8..12] {
            b"avif" | b"avis" => Kind::Image(ImageFormat::Avif),
            _ => Kind::Video(VideoFormat::Mp4),
        });
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn padded(prefix: &[u8]) -> Vec<u8> {
        let mut bytes = prefix.to_vec();
        bytes.resize(HEADER_LEN.max(prefix.len()), 0);
        bytes
    }

    #[test]
    fn recognises_every_accepted_format() {
        let cases: [(&[u8], Kind); 8] = [
            (&[0xff, 0xd8, 0xff, 0xe0], Kind::Image(ImageFormat::Jpeg)),
            (&[0x89, b'P', b'N', b'G', 0x0d, 0x0a], Kind::Image(ImageFormat::Png)),
            (b"GIF89a", Kind::Image(ImageFormat::Gif)),
            (b"RIFF\x24\x00\x00\x00WEBPVP8 ", Kind::Image(ImageFormat::WebP)),
            (b"\x00\x00\x00\x1cftypavif", Kind::Image(ImageFormat::Avif)),
            (b"\x00\x00\x00\x1cftypavis", Kind::Image(ImageFormat::Avif)),
            (&[0x1a, 0x45, 0xdf, 0xa3, 0x9f], Kind::Video(VideoFormat::WebM)),
            (b"\x00\x00\x00\x20ftypisom", Kind::Video(VideoFormat::Mp4)),
        ];
        for (prefix, expected) in cases {
            assert_eq!(sniff(&padded(prefix)), Some(expected), "{prefix:?}");
        }
    }

    #[test]
    fn rejects_everything_else() {
        for prefix in [
            b"<svg xmlns=".as_slice(),
            b"<!DOCTYPE html>",
            b"#!/bin/sh\nrm -rf",
            b"PK\x03\x04",
            b"RIFF\x24\x00\x00\x00WAVEfmt ",
            b"%PDF-1.7",
        ] {
            assert_eq!(sniff(&padded(prefix)), None, "{prefix:?}");
        }
    }

    #[test]
    fn needs_a_full_header() {
        assert_eq!(sniff(&[0xff, 0xd8, 0xff]), None);
        assert_eq!(sniff(&[]), None);
    }
}
