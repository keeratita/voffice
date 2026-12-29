//! Map Editor revision persistence (migration v7): active map lookup/listing
//! and atomic single-active upsert on the shared SQL backend.

use super::db_sql::SqlRow;
use super::{Db, MapRow, StoreError};
use crate::persistence::SPACE_ID;

fn map_from_row(row: &SqlRow) -> Result<MapRow, StoreError> {
    Ok(MapRow {
        map_id: row.text(0)?,
        revision: row.i64(1)?,
        name: row.text(2)?,
        profile: row.text(3)?,
        spec_json: row.text(4)?,
        map_doc_json: row.text(5)?,
        fixtures_json: row.text(6)?,
        is_active: row.bool(7)?,
        updated_at: row.i64(8)?,
        updated_by: row.text(9)?,
    })
}

const MAP_SELECT: &str =
    "SELECT map_id, revision, name, profile, spec_json, map_doc_json, fixtures_json, is_active, updated_at, updated_by FROM maps";

impl Db {
    /// Cheap active-map identity lookup for HTTP cache revalidation: returns
    /// `(map_id, revision)` without loading the large JSON payload columns.
    pub fn load_active_map_meta(&self) -> Result<Option<(String, i64)>, StoreError> {
        self.read(|session| async move {
            let row = session
                .fetch_optional(
                    "SELECT map_id, revision FROM maps WHERE space_id = ? AND is_active = 1
                     ORDER BY CASE map_id WHEN 'default' THEN 0 ELSE 1 END, map_id
                     LIMIT 1",
                    &[SPACE_ID.into()],
                )
                .await?;
            row.as_ref()
                .map(|row| Ok((row.text(0)?, row.i64(1)?)))
                .transpose()
        })
    }

    pub fn load_active_map(&self) -> Result<Option<MapRow>, StoreError> {
        self.read(|session| async move {
            let sql = format!(
                "{MAP_SELECT} WHERE space_id = ? AND is_active = 1
                 ORDER BY CASE map_id WHEN 'default' THEN 0 ELSE 1 END, map_id
                 LIMIT 1"
            );
            let row = session.fetch_optional(&sql, &[SPACE_ID.into()]).await?;
            row.as_ref().map(map_from_row).transpose()
        })
    }

    pub fn load_map_revision(
        &self,
        map_id: &str,
        revision: i64,
    ) -> Result<Option<MapRow>, StoreError> {
        let map_id = map_id.to_string();
        self.read(move |session| async move {
            let sql = format!("{MAP_SELECT} WHERE space_id = ? AND map_id = ? AND revision = ?");
            let row = session
                .fetch_optional(&sql, &[SPACE_ID.into(), map_id.into(), revision.into()])
                .await?;
            row.as_ref().map(map_from_row).transpose()
        })
    }

    pub fn list_maps(&self) -> Result<Vec<MapRow>, StoreError> {
        self.read(|session| async move {
            let sql = format!("{MAP_SELECT} WHERE space_id = ? ORDER BY map_id");
            let rows = session.fetch_all(&sql, &[SPACE_ID.into()]).await?;
            rows.iter().map(map_from_row).collect()
        })
    }

    pub fn save_active_map(&self, row: &MapRow) -> Result<(), StoreError> {
        let row = row.clone();
        self.write(move |session| async move {
            session
                .execute(
                    "UPDATE maps SET is_active = 0 WHERE space_id = ? AND map_id <> ?",
                    &[SPACE_ID.into(), row.map_id.clone().into()],
                )
                .await?;
            let existing = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM maps WHERE space_id = ? AND map_id = ?",
                    &[SPACE_ID.into(), row.map_id.clone().into()],
                )
                .await?
                .map(|r| r.i64(0))
                .transpose()?
                .unwrap_or(0);
            if existing > 0 {
                session
                    .execute(
                        "UPDATE maps SET revision = ?, name = ?, profile = ?, spec_json = ?,
                           map_doc_json = ?, fixtures_json = ?, is_active = 1,
                           updated_at = ?, updated_by = ?
                         WHERE space_id = ? AND map_id = ?",
                        &[
                            row.revision.into(),
                            row.name.into(),
                            row.profile.into(),
                            row.spec_json.into(),
                            row.map_doc_json.into(),
                            row.fixtures_json.into(),
                            row.updated_at.into(),
                            row.updated_by.into(),
                            SPACE_ID.into(),
                            row.map_id.into(),
                        ],
                    )
                    .await?;
            } else {
                session
                    .execute(
                        "INSERT INTO maps
                           (space_id, map_id, revision, name, profile, spec_json, map_doc_json, fixtures_json, is_active, updated_at, updated_by)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
                        &[
                            SPACE_ID.into(),
                            row.map_id.into(),
                            row.revision.into(),
                            row.name.into(),
                            row.profile.into(),
                            row.spec_json.into(),
                            row.map_doc_json.into(),
                            row.fixtures_json.into(),
                            row.updated_at.into(),
                            row.updated_by.into(),
                        ],
                    )
                    .await?;
            }
            Ok(())
        })
    }
}
