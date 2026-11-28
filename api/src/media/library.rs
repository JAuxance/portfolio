//! Bringing files that are already on disk into the media library.

use super::store::{self, MediaKind, Stored};
use crate::db;
use sqlx::PgPool;
use std::path::Path;

/// Registers every stored-looking file of `directory` that the library does
/// not know yet — v1's uploads, after the cutover. Returns how many were added.
pub async fn ingest(pool: &PgPool, directory: &Path) -> anyhow::Result<usize> {
    let mut added = 0;
    let mut entries = tokio::fs::read_dir(directory).await?;
    while let Some(entry) = entries.next_entry().await? {
        let Some(file_name) = entry.file_name().to_str().map(str::to_owned) else { continue };
        if !store::is_served_name(&file_name) {
            continue;
        }
        let metadata = entry.metadata().await?;
        if !metadata.is_file() || metadata.len() == 0 {
            continue;
        }
        let is_image = file_name.ends_with(".webp");
        let path = entry.path();
        // Pixel size is a nicety for the library: a file that cannot be measured is still registered.
        let size = if is_image {
            tokio::task::spawn_blocking(move || image::image_dimensions(path).ok()).await?
        } else {
            None
        };
        let stored = Stored {
            file_name,
            kind: if is_image { MediaKind::Image } else { MediaKind::Video },
            bytes: metadata.len(),
            width: size.map(|(width, _)| width),
            height: size.map(|(_, height)| height),
        };
        if db::media::insert(pool, &stored, None).await?.is_some() {
            added += 1;
        }
    }
    Ok(added)
}
