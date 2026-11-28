//! The media library: upload, list, delete.

use crate::{
    db,
    domain::Media,
    error::{ApiError, ApiResult, ProblemSchema},
    media::store::{self, StoreError},
    state::AppState,
};
use axum::{
    Json,
    extract::{DefaultBodyLimit, Multipart, Path, State, multipart::MultipartError},
    http::StatusCode,
};
use tokio::io::AsyncWriteExt;
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};
use uuid::Uuid;

/// Multipart form of an upload (documentation only).
#[derive(ToSchema)]
#[allow(dead_code)]
pub struct UploadForm {
    /// The file: a JPEG, PNG, GIF or WebP image, or a WebM or MP4 video.
    #[schema(value_type = String, format = Binary)]
    file: Vec<u8>,
}

fn multipart_error(error: MultipartError) -> ApiError {
    if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
        ApiError::PayloadTooLarge
    } else {
        ApiError::BadRequest { code: "invalid_upload", detail: error.body_text() }
    }
}

fn internal(error: impl Into<anyhow::Error>) -> ApiError {
    ApiError::Internal(error.into())
}

/// Every file in the library, newest first.
#[utoipa::path(
    get,
    path = "/api/admin/media",
    operation_id = "listMedia",
    tag = "admin",
    responses((status = 200, body = Vec<Media>))
)]
pub async fn list(State(state): State<AppState>) -> ApiResult<Json<Vec<Media>>> {
    Ok(Json(db::media::list(&state.pool).await?))
}

/// Upload a file (multipart field `file`). Images are re-encoded to WebP, at
/// most 2400 pixels wide; videos are stored as they are.
#[utoipa::path(
    post,
    path = "/api/admin/media",
    operation_id = "uploadMedia",
    tag = "admin",
    request_body(content = UploadForm, content_type = "multipart/form-data"),
    responses(
        (status = 201, body = Media),
        (status = 400, description = "`missing_file` or `invalid_upload`", body = ProblemSchema),
        (status = 413, description = "`too_large`", body = ProblemSchema),
        (status = 415, description = "`unsupported_media`: not an image, WebM or MP4", body = ProblemSchema),
        (status = 422, description = "`unreadable_media`: the file could not be processed", body = ProblemSchema),
    )
)]
pub async fn upload(State(state): State<AppState>, mut multipart: Multipart) -> ApiResult<(StatusCode, Json<Media>)> {
    let directory = state.settings.uploads_dir.clone();
    tokio::fs::create_dir_all(&directory).await.map_err(internal)?;

    let mut field = loop {
        match multipart.next_field().await.map_err(multipart_error)? {
            Some(field) if field.name() == Some("file") => break field,
            Some(_) => continue,
            None => return Err(ApiError::BadRequest { code: "missing_file", detail: "no `file` field".to_owned() }),
        }
    };
    let original_name = field.file_name().map(|name| name.chars().take(200).collect::<String>());

    // Stream to disk: the upload is never held in memory.
    let temporary = store::temporary_path(&directory);
    let mut file = tokio::fs::File::create(&temporary).await.map_err(internal)?;
    let mut received: u64 = 0;
    let streamed: ApiResult<()> = async {
        while let Some(chunk) = field.chunk().await.map_err(multipart_error)? {
            received += chunk.len() as u64;
            if received > state.settings.max_upload_bytes {
                return Err(ApiError::PayloadTooLarge);
            }
            file.write_all(&chunk).await.map_err(internal)?;
        }
        file.flush().await.map_err(internal)
    }
    .await;
    drop(file);
    if let Err(error) = streamed {
        let _ = tokio::fs::remove_file(&temporary).await;
        return Err(error);
    }
    if received == 0 {
        let _ = tokio::fs::remove_file(&temporary).await;
        return Err(ApiError::BadRequest { code: "missing_file", detail: "the file is empty".to_owned() });
    }

    // Decoding and encoding images is CPU work: keep it off the async threads.
    let stored = tokio::task::spawn_blocking(move || store::finalize(&directory, &temporary))
        .await
        .map_err(internal)?
        .map_err(|error| match error {
            StoreError::Unsupported => ApiError::UnsupportedMedia,
            StoreError::Unprocessable(detail) => ApiError::Unprocessable { code: "unreadable_media", detail },
            StoreError::Io(error) => internal(error),
        })?;

    let media = db::media::insert(&state.pool, &stored, original_name.as_deref())
        .await?
        .ok_or_else(|| internal(anyhow::anyhow!("a freshly generated file name was already registered")))?;
    Ok((StatusCode::CREATED, Json(media)))
}

/// Delete a file. Refused while a project still uses it.
#[utoipa::path(
    delete,
    path = "/api/admin/media/{id}",
    operation_id = "deleteMedia",
    tag = "admin",
    params(("id" = Uuid, Path, description = "Media id")),
    responses(
        (status = 204, description = "Deleted"),
        (status = 404, body = ProblemSchema),
        (status = 409, description = "`media_in_use`: a project uses this file", body = ProblemSchema),
    )
)]
pub async fn delete(State(state): State<AppState>, Path(id): Path<Uuid>) -> ApiResult<StatusCode> {
    let media = db::media::find(&state.pool, id).await?.ok_or(ApiError::NotFound)?;
    if !db::media::projects_using(&state.pool, &media.file_name).await?.is_empty() {
        return Err(ApiError::Conflict("media_in_use"));
    }
    db::media::delete(&state.pool, id).await?;
    // The row is gone; a file that is already missing is not an error.
    match tokio::fs::remove_file(state.settings.uploads_dir.join(&media.file_name)).await {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => tracing::warn!(?error, file = %media.file_name, "could not delete a media file"),
    }
    Ok(StatusCode::NO_CONTENT)
}

pub fn router(max_upload_bytes: u64) -> OpenApiRouter<AppState> {
    // axum caps request bodies at 2 MB by default; uploads get their own limit
    // (with room for the multipart framing around the file).
    let body_limit = usize::try_from(max_upload_bytes).unwrap_or(usize::MAX).saturating_add(1024 * 1024);
    OpenApiRouter::new().routes(routes!(list, upload)).layer(DefaultBodyLimit::max(body_limit)).routes(routes!(delete))
}
