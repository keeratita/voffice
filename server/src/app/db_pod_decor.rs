//! Per-pod decoration persistence (migration v12): loads all pod decor rows
//! for the active Space (regardless of claim state so decor survives release
//! and ban) and upserts/deletes individual pods using the shared dialect-safe
//! SQL session API.

use super::db_sql::SqlRow;
use super::{Db, StoreError};
use crate::persistence::SPACE_ID;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PodDecorRow {
    pub region_id: String,
    pub updated_by: String,
    pub revision: u64,
    pub decor_json: String,
    pub updated_at: i64,
}

fn pod_decor_from_row(row: &SqlRow) -> Result<PodDecorRow, StoreError> {
    Ok(PodDecorRow {
        region_id: row.text(0)?,
        updated_by: row.text(1)?,
        revision: row.i64(2)?.max(0) as u64,
        decor_json: row.text(3)?,
        updated_at: row.i64(4)?,
    })
}

impl Db {
    pub fn load_pod_decor(&self) -> Result<Vec<PodDecorRow>, StoreError> {
        self.read(|session| async move {
            let rows = session
                .fetch_all(
                    "SELECT region_id, updated_by, revision, decor_json, updated_at
                     FROM pod_decor WHERE space_id = ? ORDER BY region_id",
                    &[SPACE_ID.into()],
                )
                .await?;
            rows.iter().map(pod_decor_from_row).collect()
        })
    }

    pub fn upsert_pod_decor(&self, row: &PodDecorRow) -> Result<(), StoreError> {
        let row = row.clone();
        self.write(move |session| async move {
            let existing = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM pod_decor WHERE space_id = ? AND region_id = ?",
                    &[SPACE_ID.into(), row.region_id.clone().into()],
                )
                .await?
                .map(|r| r.i64(0))
                .transpose()?
                .unwrap_or(0);
            if existing > 0 {
                session
                    .execute(
                        "UPDATE pod_decor
                         SET updated_by = ?, revision = ?, decor_json = ?, updated_at = ?
                         WHERE space_id = ? AND region_id = ?",
                        &[
                            row.updated_by.into(),
                            (row.revision as i64).into(),
                            row.decor_json.into(),
                            row.updated_at.into(),
                            SPACE_ID.into(),
                            row.region_id.into(),
                        ],
                    )
                    .await?;
            } else {
                session
                    .execute(
                        "INSERT INTO pod_decor (space_id, region_id, updated_by, revision, decor_json, updated_at)
                         VALUES (?, ?, ?, ?, ?, ?)",
                        &[
                            SPACE_ID.into(),
                            row.region_id.into(),
                            row.updated_by.into(),
                            (row.revision as i64).into(),
                            row.decor_json.into(),
                            row.updated_at.into(),
                        ],
                    )
                    .await?;
            }
            Ok(())
        })
    }

    pub fn delete_pod_decor(&self, region_id: &str) -> Result<(), StoreError> {
        let region_id = region_id.to_string();
        self.write(move |session| async move {
            session
                .execute(
                    "DELETE FROM pod_decor WHERE space_id = ? AND region_id = ?",
                    &[SPACE_ID.into(), region_id.into()],
                )
                .await?;
            Ok(())
        })
    }
}
