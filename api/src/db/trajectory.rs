//! The trajectory: schooling so far and the steps planned next.
//! Stations have no draft state — the whole path is always public.

use super::{ReorderOutcome, same_ids};
use crate::domain::{Localized, StationState, TrajectoryStation, TrajectoryStationInput};
use chrono::{DateTime, Utc};
use sqlx::PgPool;
use uuid::Uuid;

struct StationRow {
    id: Uuid,
    year: String,
    institution_en: String,
    institution_fr: String,
    objective_en: String,
    objective_fr: String,
    state: String,
    position: i32,
    updated_at: DateTime<Utc>,
}

impl From<StationRow> for TrajectoryStation {
    fn from(row: StationRow) -> Self {
        TrajectoryStation {
            id: row.id,
            year: row.year,
            institution: Localized::new(row.institution_en, row.institution_fr),
            objective: Localized::new(row.objective_en, row.objective_fr),
            // The column has a CHECK constraint, so the fallback is never reached.
            state: StationState::parse(&row.state).unwrap_or(StationState::Planned),
            position: row.position,
            updated_at: row.updated_at,
        }
    }
}

pub async fn list(pool: &PgPool) -> sqlx::Result<Vec<TrajectoryStation>> {
    let rows = sqlx::query_as!(
        StationRow,
        "SELECT id, year, institution_en, institution_fr, objective_en, objective_fr, state, position, updated_at
         FROM app.trajectory_station ORDER BY position, updated_at"
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(TrajectoryStation::from).collect())
}

pub async fn find_by_id(pool: &PgPool, id: Uuid) -> sqlx::Result<Option<TrajectoryStation>> {
    let row = sqlx::query_as!(
        StationRow,
        "SELECT id, year, institution_en, institution_fr, objective_en, objective_fr, state, position, updated_at
         FROM app.trajectory_station WHERE id = $1",
        id
    )
    .fetch_optional(pool)
    .await?;
    Ok(row.map(TrajectoryStation::from))
}

pub async fn create(pool: &PgPool, input: &TrajectoryStationInput) -> sqlx::Result<Uuid> {
    sqlx::query_scalar!(
        "INSERT INTO app.trajectory_station
            (year, institution_en, institution_fr, objective_en, objective_fr, state, position)
         VALUES ($1, $2, $3, $4, $5, $6, (SELECT COALESCE(MAX(position), -1) + 1 FROM app.trajectory_station))
         RETURNING id",
        input.year,
        input.institution.en,
        input.institution.fr,
        input.objective.en,
        input.objective.fr,
        input.state.as_str(),
    )
    .fetch_one(pool)
    .await
}

pub async fn update(pool: &PgPool, id: Uuid, input: &TrajectoryStationInput) -> sqlx::Result<bool> {
    let result = sqlx::query!(
        "UPDATE app.trajectory_station SET year = $2, institution_en = $3, institution_fr = $4,
                objective_en = $5, objective_fr = $6, state = $7, updated_at = now()
         WHERE id = $1",
        id,
        input.year,
        input.institution.en,
        input.institution.fr,
        input.objective.en,
        input.objective.fr,
        input.state.as_str(),
    )
    .execute(pool)
    .await?;
    Ok(result.rows_affected() == 1)
}

pub async fn delete(pool: &PgPool, id: Uuid) -> sqlx::Result<bool> {
    Ok(sqlx::query!("DELETE FROM app.trajectory_station WHERE id = $1", id).execute(pool).await?.rows_affected() == 1)
}

pub async fn reorder(pool: &PgPool, ids: &[Uuid]) -> sqlx::Result<ReorderOutcome> {
    let mut tx = pool.begin().await?;
    let existing = sqlx::query_scalar!("SELECT id FROM app.trajectory_station FOR UPDATE").fetch_all(&mut *tx).await?;
    if !same_ids(ids, &existing) {
        return Ok(ReorderOutcome::Mismatch);
    }
    sqlx::query!(
        "UPDATE app.trajectory_station t SET position = o.ordinal::int - 1
         FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, ordinal) WHERE t.id = o.id",
        ids
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(ReorderOutcome::Done)
}
