//! Durable governance and invite persistence: bans, claims, co-moderators,
//! audit trail and the invitation lifecycle, all on the shared SQL layer.

use super::{
    hash_token, now_secs, random_token, Db, InviteCreated, InviteRow, ModeratorRow,
    AUDIT_RETENTION_SECS,
};
use crate::persistence::{BanRow, ClaimRow, StoreError, SPACE_ID};

impl Db {
    pub fn load_bans(&self) -> Result<Vec<BanRow>, StoreError> {
        self.read(|session| async move {
            let rows = session
                .fetch_all(
                    "SELECT space_id, username, name, hue, banned_at FROM bans WHERE space_id = ? ORDER BY username",
                    &[SPACE_ID.into()],
                )
                .await?;
            rows.into_iter()
                .map(|row| {
                    Ok(BanRow {
                        space_id: row.text(0)?,
                        username: row.text(1)?,
                        name: row.text(2)?,
                        hue: row.text(3)?,
                        banned_at: row.i64(4)?.max(0) as u64,
                    })
                })
                .collect()
        })
    }

    pub fn load_claims(&self) -> Result<Vec<ClaimRow>, StoreError> {
        self.read(|session| async move {
            let rows = session
                .fetch_all(
                    "SELECT space_id, region_id, username, name, hue, claimed_at, locked FROM claims WHERE space_id = ? ORDER BY region_id",
                    &[SPACE_ID.into()],
                )
                .await?;
            rows.into_iter()
                .map(|row| {
                    Ok(ClaimRow {
                        space_id: row.text(0)?,
                        region_id: row.text(1)?,
                        username: row.text(2)?,
                        name: row.text(3)?,
                        hue: row.text(4)?,
                        claimed_at: row.i64(5)?.max(0) as u64,
                        locked: row.bool(6)?,
                    })
                })
                .collect()
        })
    }

    /// Insert an audit row without retention sweep (deterministic tests /
    /// migration helper).
    #[doc(hidden)]
    pub fn insert_audit_at(
        &self,
        ts: i64,
        actor: &str,
        action: &str,
        target: &str,
        detail: &str,
    ) -> Result<(), StoreError> {
        let (actor, action, target, detail) = (
            actor.to_string(),
            action.to_string(),
            target.to_string(),
            detail.to_string(),
        );
        self.write(move |session| async move {
            session
                .execute(
                    "INSERT INTO audit (ts, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)",
                    &[
                        ts.into(),
                        actor.into(),
                        action.into(),
                        target.into(),
                        detail.into(),
                    ],
                )
                .await?;
            Ok(())
        })
    }

    /// Purge rows strictly older than `now - 90 days` (exact boundary stays).
    #[doc(hidden)]
    pub fn purge_audit_at(&self, now: i64) -> Result<usize, StoreError> {
        self.write(move |session| async move {
            let removed = session
                .execute(
                    "DELETE FROM audit WHERE ts < ?",
                    &[(now - AUDIT_RETENTION_SECS).into()],
                )
                .await?;
            Ok(removed as usize)
        })
    }

    /// Incremental claim upsert safe across concurrent multi-Space / multi-node writers.
    pub fn upsert_claim(&self, row: ClaimRow) -> Result<(), StoreError> {
        if let Some(err) = self.take_injected_failure() {
            return Err(err);
        }
        self.write(move |session| async move {
            let existing = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM claims WHERE space_id = ? AND region_id = ?",
                    &[row.space_id.clone().into(), row.region_id.clone().into()],
                )
                .await?
                .map(|r| r.i64(0))
                .transpose()?
                .unwrap_or(0);
            if existing > 0 {
                session
                    .execute(
                        "UPDATE claims SET username = ?, name = ?, hue = ?, claimed_at = ?, locked = ?
                         WHERE space_id = ? AND region_id = ?",
                        &[
                            row.username.into(),
                            row.name.into(),
                            row.hue.into(),
                            (row.claimed_at as i64).into(),
                            i64::from(row.locked).into(),
                            row.space_id.into(),
                            row.region_id.into(),
                        ],
                    )
                    .await?;
            } else {
                session
                    .execute(
                        "INSERT INTO claims (space_id, region_id, username, name, hue, claimed_at, locked)
                         VALUES (?, ?, ?, ?, ?, ?, ?)",
                        &[
                            row.space_id.into(),
                            row.region_id.into(),
                            row.username.into(),
                            row.name.into(),
                            row.hue.into(),
                            (row.claimed_at as i64).into(),
                            i64::from(row.locked).into(),
                        ],
                    )
                    .await?;
            }
            Ok(())
        })
    }

    pub fn delete_claim(&self, space_id: &str, region_id: &str) -> Result<(), StoreError> {
        if let Some(err) = self.take_injected_failure() {
            return Err(err);
        }
        let space_id = space_id.to_string();
        let region_id = region_id.to_string();
        self.write(move |session| async move {
            session
                .execute(
                    "DELETE FROM claims WHERE space_id = ? AND region_id = ?",
                    &[space_id.into(), region_id.into()],
                )
                .await?;
            Ok(())
        })
    }

    /// Incremental ban upsert safe across concurrent multi-Space / multi-node writers.
    pub fn upsert_ban(&self, row: BanRow) -> Result<(), StoreError> {
        if let Some(err) = self.take_injected_failure() {
            return Err(err);
        }
        self.write(move |session| async move {
            let existing = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM bans WHERE space_id = ? AND username = ?",
                    &[row.space_id.clone().into(), row.username.clone().into()],
                )
                .await?
                .map(|r| r.i64(0))
                .transpose()?
                .unwrap_or(0);
            if existing > 0 {
                session
                    .execute(
                        "UPDATE bans SET name = ?, hue = ?, banned_at = ? WHERE space_id = ? AND username = ?",
                        &[
                            row.name.into(),
                            row.hue.into(),
                            (row.banned_at as i64).into(),
                            row.space_id.into(),
                            row.username.into(),
                        ],
                    )
                    .await?;
            } else {
                session
                    .execute(
                        "INSERT INTO bans (space_id, username, name, hue, banned_at) VALUES (?, ?, ?, ?, ?)",
                        &[
                            row.space_id.into(),
                            row.username.into(),
                            row.name.into(),
                            row.hue.into(),
                            (row.banned_at as i64).into(),
                        ],
                    )
                    .await?;
            }
            Ok(())
        })
    }

    pub fn delete_ban(&self, space_id: &str, username: &str) -> Result<(), StoreError> {
        if let Some(err) = self.take_injected_failure() {
            return Err(err);
        }
        let space_id = space_id.to_string();
        let username = username.to_string();
        self.write(move |session| async move {
            session
                .execute(
                    "DELETE FROM bans WHERE space_id = ? AND username = ?",
                    &[space_id.into(), username.into()],
                )
                .await?;
            Ok(())
        })
    }

    pub fn replace_bans(&self, rows: Vec<BanRow>) -> Result<(), StoreError> {
        if let Some(err) = self.take_injected_failure() {
            return Err(err);
        }
        self.write(move |session| async move {
            session
                .execute("DELETE FROM bans WHERE space_id = ?", &[SPACE_ID.into()])
                .await?;
            for row in rows {
                session
                    .execute(
                        "INSERT INTO bans (space_id, username, name, hue, banned_at) VALUES (?, ?, ?, ?, ?)",
                        &[
                            row.space_id.into(),
                            row.username.into(),
                            row.name.into(),
                            row.hue.into(),
                            (row.banned_at as i64).into(),
                        ],
                    )
                    .await?;
            }
            Ok(())
        })
    }

    pub fn load_moderators(&self) -> Result<Vec<ModeratorRow>, StoreError> {
        self.read(|session| async move {
            let rows = session
                .fetch_all(
                    "SELECT username, granted_at, granted_by FROM moderators WHERE space_id = ? ORDER BY username",
                    &[SPACE_ID.into()],
                )
                .await?;
            rows.into_iter()
                .map(|row| {
                    Ok(ModeratorRow {
                        username: row.text(0)?,
                        granted_at: row.i64(1)?,
                        granted_by: row.text(2)?,
                    })
                })
                .collect()
        })
    }

    /// Persist a moderator grant (idempotent upsert, bounded username size).
    pub fn grant_moderator(
        &self,
        username: &str,
        granted_by: &str,
        granted_at: i64,
    ) -> Result<(), StoreError> {
        if username.is_empty() || username.len() > 64 || granted_by.len() > 64 {
            return Err(StoreError::Load(
                crate::messages::db::INVALID_MODERATOR_GRANT.into(),
            ));
        }
        let username = username.to_string();
        let granted_by = granted_by.to_string();
        self.write(move |session| async move {
            let existing = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM moderators WHERE space_id = ? AND username = ?",
                    &[SPACE_ID.into(), username.clone().into()],
                )
                .await?
                .map(|r| r.i64(0))
                .transpose()?
                .unwrap_or(0);
            if existing > 0 {
                session
                    .execute(
                        "UPDATE moderators SET granted_at = ?, granted_by = ? WHERE space_id = ? AND username = ?",
                        &[
                            granted_at.into(),
                            granted_by.into(),
                            SPACE_ID.into(),
                            username.into(),
                        ],
                    )
                    .await?;
            } else {
                session
                    .execute(
                        "INSERT INTO moderators (space_id, username, granted_at, granted_by) VALUES (?, ?, ?, ?)",
                        &[
                            SPACE_ID.into(),
                            username.into(),
                            granted_at.into(),
                            granted_by.into(),
                        ],
                    )
                    .await?;
            }
            Ok(())
        })
    }

    pub fn revoke_moderator(&self, username: &str) -> Result<bool, StoreError> {
        let username = username.to_string();
        self.write(move |session| async move {
            let n = session
                .execute(
                    "DELETE FROM moderators WHERE space_id = ? AND username = ?",
                    &[SPACE_ID.into(), username.into()],
                )
                .await?;
            Ok(n > 0)
        })
    }

    pub fn replace_claims(&self, rows: Vec<ClaimRow>) -> Result<(), StoreError> {
        if let Some(err) = self.take_injected_failure() {
            return Err(err);
        }
        self.write(move |session| async move {
            session
                .execute("DELETE FROM claims WHERE space_id = ?", &[SPACE_ID.into()])
                .await?;
            for row in rows {
                session
                    .execute(
                        "INSERT INTO claims (space_id, region_id, username, name, hue, claimed_at, locked)
                         VALUES (?, ?, ?, ?, ?, ?, ?)",
                        &[
                            row.space_id.into(),
                            row.region_id.into(),
                            row.username.into(),
                            row.name.into(),
                            row.hue.into(),
                            (row.claimed_at as i64).into(),
                            i64::from(row.locked).into(),
                        ],
                    )
                    .await?;
            }
            Ok(())
        })
    }

    // Invites.

    /// Seed/update the standalone env invitation (unlimited legacy-compatible
    /// invite). Admin-minted invites use `create_invite`.
    pub fn ensure_env_invite(&self, raw_token: &str) -> Result<(), StoreError> {
        let hash = hash_token(raw_token);
        let now = now_secs();
        self.write(move |session| async move {
            let existing = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM invites WHERE id = 'env-bootstrap'",
                    &[],
                )
                .await?
                .map(|r| r.i64(0))
                .transpose()?
                .unwrap_or(0);
            if existing > 0 {
                session
                    .execute(
                        "UPDATE invites SET token_hash = ? WHERE id = 'env-bootstrap'",
                        &[hash.into()],
                    )
                    .await?;
            } else {
                session
                    .execute(
                        "INSERT INTO invites (id, token_hash, label, created_at, expires_at, max_uses, uses, revoked_at, created_by, kind, allowed_region_ids)
                         VALUES ('env-bootstrap', ?, 'environment invite', ?, NULL, NULL, 0, NULL, 'env', 'invite', '[]')",
                        &[hash.into(), now.into()],
                    )
                    .await?;
            }
            Ok(())
        })
    }

    pub fn validate_invite(&self, raw_token: &str) -> Result<bool, StoreError> {
        let hash = hash_token(raw_token);
        let now = now_secs();
        self.read(move |session| async move {
            let rec = session
                .fetch_optional(
                    "SELECT max_uses, uses, expires_at, revoked_at, kind FROM invites WHERE token_hash = ?",
                    &[hash.into()],
                )
                .await?;
            let Some(rec) = rec else { return Ok(false) };
            let (max_uses, uses, expires_at, revoked_at, kind) = (
                rec.opt_i64(0)?,
                rec.i64(1)?,
                rec.opt_i64(2)?,
                rec.opt_i64(3)?,
                rec.text(4)?,
            );
            Ok(kind == "invite"
                && revoked_at.is_none()
                && !expires_at.map(|e| now >= e).unwrap_or(false)
                && !max_uses.map(|m| uses >= m).unwrap_or(false))
        })
    }

    pub fn create_invite(
        &self,
        label: &str,
        created_by: &str,
        expires_at: i64,
        max_uses: i64,
    ) -> Result<InviteCreated, StoreError> {
        let token = random_token(24);
        let hash = hash_token(&token);
        let id = crate::session::new_id();
        let id_for_insert = id.clone();
        let label = label.to_string();
        let label_for_insert = label.clone();
        let created_by = created_by.to_string();
        let now = now_secs();
        self.write(move |session| async move {
            session
                .execute(
                    "INSERT INTO invites (id, token_hash, label, created_at, expires_at, max_uses, uses, revoked_at, created_by, kind, allowed_region_ids)
                     VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?, 'invite', '[]')",
                    &[
                        id_for_insert.into(),
                        hash.into(),
                        label_for_insert.into(),
                        now.into(),
                        expires_at.into(),
                        max_uses.into(),
                        created_by.into(),
                    ],
                )
                .await?;
            Ok(())
        })?;
        Ok(InviteCreated {
            id,
            token,
            label,
            expires_at,
            max_uses,
        })
    }

    pub fn list_invites(&self) -> Result<Vec<InviteRow>, StoreError> {
        self.read(|session| async move {
            let rows = session
                .fetch_all(
                    "SELECT id, label, created_at, expires_at, max_uses, uses, revoked_at, created_by, kind, allowed_region_ids
                     FROM invites ORDER BY created_at DESC, id DESC",
                    &[],
                )
                .await?;
            rows.into_iter()
                .map(|row| {
                    Ok(InviteRow {
                        id: row.text(0)?,
                        label: row.text(1)?,
                        created_at: row.i64(2)?,
                        expires_at: row.opt_i64(3)?,
                        max_uses: row.opt_i64(4)?,
                        uses: row.i64(5)?,
                        revoked_at: row.opt_i64(6)?,
                        created_by: row.text(7)?,
                        kind: row.text(8)?,
                        allowed_region_ids: row.text(9)?,
                    })
                })
                .collect()
        })
    }

    pub fn revoke_invite(&self, id: &str) -> Result<bool, StoreError> {
        self.revoke_invite_cascade(id).map(|(revoked, _)| revoked)
    }

    /// Revoke an invitation and, in the same transaction, delete any guest
    /// sessions minted from a `guest_pass` so pass revocation cannot leave live
    /// guest credentials behind. Returns the impacted synthetic guest handles
    /// for immediate cache/live-connection teardown.
    pub fn revoke_invite_cascade(&self, id: &str) -> Result<(bool, Vec<String>), StoreError> {
        let id = id.to_string();
        let now = now_secs();
        self.write(move |session| async move {
            session
                .execute(
                    "UPDATE invites SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
                    &[now.into(), id.clone().into()],
                )
                .await?;
            let exists = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM invites WHERE id = ?",
                    &[id.clone().into()],
                )
                .await?
                .map(|r| r.i64(0))
                .transpose()?
                .unwrap_or(0);
            if exists == 0 {
                return Ok((false, Vec::new()));
            }
            let rows = session
                .fetch_all(
                    "SELECT DISTINCT username FROM sessions WHERE guest_pass_id = ?",
                    &[id.clone().into()],
                )
                .await?;
            let usernames: Vec<String> = rows
                .into_iter()
                .map(|row| row.text(0))
                .collect::<Result<_, _>>()?;
            session
                .execute("DELETE FROM sessions WHERE guest_pass_id = ?", &[id.into()])
                .await?;
            Ok((true, usernames))
        })
    }

    pub fn invite_usage(&self, id: &str) -> Result<Vec<(String, i64)>, StoreError> {
        let id = id.to_string();
        self.read(move |session| async move {
            let hash = session
                .fetch_optional(
                    "SELECT token_hash FROM invites WHERE id = ?",
                    &[id.into()],
                )
                .await?
                .map(|row| row.text(0))
                .transpose()?;
            let Some(hash) = hash else { return Ok(Vec::new()) };
            let rows = session
                .fetch_all(
                    "SELECT username, used_at FROM invite_uses WHERE token_hash = ? ORDER BY used_at, id",
                    &[hash.into()],
                )
                .await?;
            rows.into_iter()
                .map(|row| Ok((row.text(0)?, row.i64(1)?)))
                .collect()
        })
    }

    // Audit.

    pub fn audit(
        &self,
        actor: &str,
        action: &str,
        target: &str,
        detail: &str,
    ) -> Result<(), StoreError> {
        let (actor, action, target, detail) = (
            actor.to_string(),
            action.to_string(),
            target.to_string(),
            detail.to_string(),
        );
        self.write(move |session| async move {
            let now = now_secs();
            session
                .execute(
                    "INSERT INTO audit (ts, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)",
                    &[
                        now.into(),
                        actor.into(),
                        action.into(),
                        target.into(),
                        detail.into(),
                    ],
                )
                .await?;
            session
                .execute(
                    "DELETE FROM audit WHERE ts < ?",
                    &[(now - AUDIT_RETENTION_SECS).into()],
                )
                .await?;
            Ok(())
        })
    }

    pub fn recent_audit(&self, limit: usize) -> Result<Vec<super::AuditRow>, StoreError> {
        let limit = limit.min(500) as i64;
        self.read(move |session| async move {
            let rows = session
                .fetch_all(
                    "SELECT ts, actor, action, target, detail FROM audit ORDER BY id DESC LIMIT ?",
                    &[limit.into()],
                )
                .await?;
            rows.into_iter()
                .map(|row| {
                    Ok(super::AuditRow {
                        ts: row.i64(0)?,
                        actor: row.text(1)?,
                        action: row.text(2)?,
                        target: row.text(3)?,
                        detail: row.text(4)?,
                    })
                })
                .collect()
        })
    }
}
