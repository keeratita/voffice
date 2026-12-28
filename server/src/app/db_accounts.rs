//! Account and session persistence methods on the shared SQL session layer.

use super::db_sql::SqlSession;
use super::{account_from_sql_row, hash_token, Db, InviteState, SessionTuple};
use crate::accounts::AccountRow;
use crate::persistence::{StoreError, SPACE_ID};

const SESSION_CAP: i64 = 10_000;

async fn delete_session_overflow(session: &SqlSession) -> Result<(), StoreError> {
    let count = session
        .fetch_optional("SELECT COUNT(*) FROM sessions", &[])
        .await?
        .map(|r| r.i64(0))
        .transpose()?
        .unwrap_or(0);
    if count <= SESSION_CAP {
        return Ok(());
    }
    let excess = count - SESSION_CAP;
    let rows = session
        .fetch_all(
            "SELECT token_hash FROM sessions ORDER BY created_at ASC, token_hash ASC LIMIT ?",
            &[excess.into()],
        )
        .await?;
    for row in rows {
        session
            .execute(
                "DELETE FROM sessions WHERE token_hash = ?",
                &[row.text(0)?.into()],
            )
            .await?;
    }
    Ok(())
}

impl Db {
    pub fn get_account(&self, username: &str) -> Result<Option<AccountRow>, StoreError> {
        let username = username.to_string();
        self.read(move |session| async move {
            let row = session
                .fetch_optional(
                    "SELECT username, display_name, hue, password_hash, is_admin, look_version, look_json, created_at
                     FROM accounts WHERE username = ?",
                    &[username.into()],
                )
                .await?;
            row.as_ref().map(account_from_sql_row).transpose()
        })
    }

    /// Lightweight projection for GET /members (never loads password hashes or
    /// look blobs, excludes persisted bans, and supports search/paging).
    pub fn list_member_summaries(
        &self,
        exclude_username: &str,
        query: Option<&str>,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<super::MemberSummaryRow>, StoreError> {
        let exclude = exclude_username.to_string();
        let pattern = query
            .map(str::trim)
            .filter(|q| !q.is_empty())
            .map(|q| format!("%{}%", super::escape_like(&q.to_lowercase())));
        let lim = limit.clamp(1, 1000) as i64;
        let off = offset as i64;
        self.read(move |session| async move {
            let rows = if let Some(pattern) = pattern {
                session
                    .fetch_all(
                        "SELECT a.username, a.display_name, a.hue
                         FROM accounts a
                         LEFT JOIN bans b ON b.space_id = ? AND b.username = a.username
                         WHERE a.username != ? AND b.username IS NULL
                           AND (LOWER(a.username) LIKE ? ESCAPE '!' OR LOWER(a.display_name) LIKE ? ESCAPE '!')
                         ORDER BY a.username
                         LIMIT ? OFFSET ?",
                        &[
                            SPACE_ID.into(),
                            exclude.into(),
                            pattern.clone().into(),
                            pattern.into(),
                            lim.into(),
                            off.into(),
                        ],
                    )
                    .await?
            } else {
                session
                    .fetch_all(
                        "SELECT a.username, a.display_name, a.hue
                         FROM accounts a
                         LEFT JOIN bans b ON b.space_id = ? AND b.username = a.username
                         WHERE a.username != ? AND b.username IS NULL
                         ORDER BY a.username
                         LIMIT ? OFFSET ?",
                        &[SPACE_ID.into(), exclude.into(), lim.into(), off.into()],
                    )
                    .await?
            };
            rows.into_iter()
                .map(|row| {
                    Ok(super::MemberSummaryRow {
                        username: row.text(0)?,
                        display_name: row.text(1)?,
                        hue: row.text(2)?,
                    })
                })
                .collect::<Result<Vec<_>, StoreError>>()
        })
    }

    pub fn load_accounts(&self) -> Result<Vec<AccountRow>, StoreError> {
        self.read(|session| async move {
            let rows = session
                .fetch_all(
                    "SELECT username, display_name, hue, password_hash, is_admin, look_version, look_json, created_at
                     FROM accounts ORDER BY username",
                    &[],
                )
                .await?;
            rows.iter().map(account_from_sql_row).collect()
        })
    }

    pub fn account_count(&self) -> Result<usize, StoreError> {
        self.read(|session| async move {
            let row = session
                .fetch_optional("SELECT COUNT(*) FROM accounts", &[])
                .await?;
            Ok(row.map(|r| r.i64(0)).transpose()?.unwrap_or(0).max(0) as usize)
        })
    }

    pub fn accounts_has_admin(&self) -> Result<bool, StoreError> {
        self.read(|session| async move {
            let row = session
                .fetch_optional("SELECT COUNT(*) FROM accounts WHERE is_admin = 1", &[])
                .await?;
            Ok(row.map(|r| r.i64(0)).transpose()?.unwrap_or(0) > 0)
        })
    }

    pub fn create_account(&self, row: AccountRow) -> Result<super::CreateOutcome, StoreError> {
        self.write(move |session| async move {
            let existing = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM accounts WHERE username = ?",
                    &[row.username.clone().into()],
                )
                .await?
                .map(|r| r.i64(0))
                .transpose()?
                .unwrap_or(0);
            if existing > 0 {
                return Ok(super::CreateOutcome::Taken);
            }
            session
                .execute(
                    "INSERT INTO accounts (username, display_name, hue, password_hash, is_admin, look_version, look_json, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    &[
                        row.username.into(),
                        row.display_name.into(),
                        row.hue.into(),
                        row.password_hash.into(),
                        (row.is_admin as i64).into(),
                        i64::from(row.look_version).into(),
                        row.look_json.into(),
                        (row.created_at as i64).into(),
                    ],
                )
                .await?;
            Ok(super::CreateOutcome::Created)
        })
    }

    /// Atomically validate/consume an invitation and create the account in one
    /// transaction (no use consumed on a taken username). Writes are serialized
    /// by the engine owner thread; transactions still back every write op.
    pub fn create_account_with_invite(
        &self,
        row: AccountRow,
        invite_token: String,
    ) -> Result<super::CreateOutcome, StoreError> {
        let token_hash = hash_token(&invite_token);
        self.write(move |session| async move {
            let invite = session
                .fetch_optional(
                    "SELECT max_uses, uses, expires_at, revoked_at, kind FROM invites WHERE token_hash = ?",
                    &[token_hash.clone().into()],
                )
                .await?;
            let Some(invite) = invite else {
                return Ok(super::CreateOutcome::InviteInvalid);
            };
            let state: InviteState = (
                invite.opt_i64(0)?,
                invite.i64(1)?,
                invite.opt_i64(2)?,
                invite.opt_i64(3)?,
                invite.text(4)?,
            );
            let (max_uses, uses, expires_at, revoked_at, kind) = state;
            let now = row.created_at as i64;
            if kind != "invite"
                || revoked_at.is_some()
                || expires_at.map(|e| now >= e).unwrap_or(false)
                || max_uses.map(|m| uses >= m).unwrap_or(false)
            {
                return Ok(super::CreateOutcome::InviteInvalid);
            }
            let existing = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM accounts WHERE username = ?",
                    &[row.username.clone().into()],
                )
                .await?
                .map(|r| r.i64(0))
                .transpose()?
                .unwrap_or(0);
            if existing > 0 {
                return Ok(super::CreateOutcome::Taken);
            }
            session
                .execute(
                    "INSERT INTO accounts (username, display_name, hue, password_hash, is_admin, look_version, look_json, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    &[
                        row.username.clone().into(),
                        row.display_name.into(),
                        row.hue.into(),
                        row.password_hash.into(),
                        (row.is_admin as i64).into(),
                        i64::from(row.look_version).into(),
                        row.look_json.into(),
                        now.into(),
                    ],
                )
                .await?;
            session
                .execute(
                    "UPDATE invites SET uses = uses + 1 WHERE token_hash = ?",
                    &[token_hash.clone().into()],
                )
                .await?;
            session
                .execute(
                    "INSERT INTO invite_uses (token_hash, username, used_at) VALUES (?, ?, ?)",
                    &[token_hash.into(), row.username.into(), now.into()],
                )
                .await?;
            Ok(super::CreateOutcome::Created)
        })
    }

    pub fn update_account_name(&self, username: &str, name: &str) -> Result<bool, StoreError> {
        let username = username.to_string();
        let name = name.to_string();
        self.write(move |session| async move {
            let existing = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM accounts WHERE username = ?",
                    &[username.clone().into()],
                )
                .await?
                .map(|r| r.i64(0))
                .transpose()?
                .unwrap_or(0);
            if existing == 0 {
                return Ok(false);
            }
            session
                .execute(
                    "UPDATE accounts SET display_name = ? WHERE username = ?",
                    &[name.into(), username.into()],
                )
                .await?;
            Ok(true)
        })
    }

    pub fn update_account_password(&self, username: &str, hash: &str) -> Result<bool, StoreError> {
        let username = username.to_string();
        let hash = hash.to_string();
        self.write(move |session| async move {
            let existing = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM accounts WHERE username = ?",
                    &[username.clone().into()],
                )
                .await?
                .map(|r| r.i64(0))
                .transpose()?
                .unwrap_or(0);
            if existing == 0 {
                return Ok(false);
            }
            session
                .execute(
                    "UPDATE accounts SET password_hash = ? WHERE username = ?",
                    &[hash.into(), username.into()],
                )
                .await?;
            Ok(true)
        })
    }

    pub fn upsert_account(&self, row: AccountRow) -> Result<(), StoreError> {
        self.write(move |session| async move {
            let existing = session
                .fetch_optional(
                    "SELECT hue FROM accounts WHERE username = ?",
                    &[row.username.clone().into()],
                )
                .await?;
            if let Some(existing) = existing {
                let old_hue = existing.text(0)?;
                let hue = if old_hue.is_empty() {
                    row.hue
                } else {
                    old_hue
                };
                session
                    .execute(
                        "UPDATE accounts SET
                           display_name = ?, hue = ?, password_hash = ?, is_admin = ?,
                           look_version = ?, look_json = ?
                         WHERE username = ?",
                        &[
                            row.display_name.into(),
                            hue.into(),
                            row.password_hash.into(),
                            (row.is_admin as i64).into(),
                            i64::from(row.look_version).into(),
                            row.look_json.into(),
                            row.username.into(),
                        ],
                    )
                    .await?;
            } else {
                session
                    .execute(
                        "INSERT INTO accounts (username, display_name, hue, password_hash, is_admin, look_version, look_json, created_at)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                        &[
                            row.username.into(),
                            row.display_name.into(),
                            row.hue.into(),
                            row.password_hash.into(),
                            (row.is_admin as i64).into(),
                            i64::from(row.look_version).into(),
                            row.look_json.into(),
                            (row.created_at as i64).into(),
                        ],
                    )
                    .await?;
            }
            Ok(())
        })
    }

    pub fn update_account_look(
        &self,
        username: &str,
        look_version: u32,
        look_json: &str,
    ) -> Result<bool, StoreError> {
        let username = username.to_string();
        let look_json = look_json.to_string();
        self.write(move |session| async move {
            let existing = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM accounts WHERE username = ?",
                    &[username.clone().into()],
                )
                .await?
                .map(|r| r.i64(0))
                .transpose()?
                .unwrap_or(0);
            if existing == 0 {
                return Ok(false);
            }
            session
                .execute(
                    "UPDATE accounts SET look_version = ?, look_json = ? WHERE username = ?",
                    &[
                        i64::from(look_version).into(),
                        look_json.into(),
                        username.into(),
                    ],
                )
                .await?;
            Ok(true)
        })
    }

    /// Persist the active Character style into the account's versioned look
    /// JSON, preserving any other additive look fields already stored.
    pub fn update_account_style(&self, username: &str, style: &str) -> Result<bool, StoreError> {
        let username = username.to_string();
        let style = style.to_string();
        self.write(move |session| async move {
            let existing = session
                .fetch_optional(
                    "SELECT look_json FROM accounts WHERE username = ?",
                    &[username.clone().into()],
                )
                .await?;
            let Some(existing) = existing else {
                return Ok(false);
            };
            let existing = existing.text(0)?;
            let mut value: serde_json::Value =
                serde_json::from_str(&existing).unwrap_or_else(|_| serde_json::json!({}));
            if !value.is_object() {
                value = serde_json::json!({});
            }
            if let Some(obj) = value.as_object_mut() {
                obj.insert("style".into(), serde_json::Value::String(style));
            }
            session
                .execute(
                    "UPDATE accounts SET look_version = 1, look_json = ? WHERE username = ?",
                    &[value.to_string().into(), username.into()],
                )
                .await?;
            Ok(true)
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn insert_session(
        &self,
        token_hash: &str,
        username: &str,
        display_name: &str,
        hue: &str,
        is_admin: bool,
        created_at: i64,
        expires_at: i64,
    ) -> Result<(), StoreError> {
        let (token_hash, username, display_name, hue) = (
            token_hash.to_string(),
            username.to_string(),
            display_name.to_string(),
            hue.to_string(),
        );
        self.write(move |session| async move {
            session
                .execute(
                    "INSERT INTO sessions (token_hash, username, display_name, hue, is_admin, created_at, expires_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?)",
                    &[
                        token_hash.into(),
                        username.into(),
                        display_name.into(),
                        hue.into(),
                        (is_admin as i64).into(),
                        created_at.into(),
                        expires_at.into(),
                    ],
                )
                .await?;
            session
                .execute(
                    "DELETE FROM sessions WHERE expires_at <= ?",
                    &[created_at.into()],
                )
                .await?;
            delete_session_overflow(&session).await?;
            Ok(())
        })
    }

    pub fn get_session(&self, token_hash: &str) -> Result<Option<SessionTuple>, StoreError> {
        let token_hash = token_hash.to_string();
        self.read(move |session| async move {
            let row = session
                .fetch_optional(
                    "SELECT username, display_name, hue, is_admin, created_at, expires_at
                     FROM sessions WHERE token_hash = ?",
                    &[token_hash.into()],
                )
                .await?;
            row.map(|row| {
                Ok::<SessionTuple, StoreError>((
                    row.text(0)?,
                    row.text(1)?,
                    row.text(2)?,
                    row.bool(3)?,
                    row.i64(4)?,
                    row.i64(5)?,
                ))
            })
            .transpose()
        })
    }

    pub fn revoke_session(&self, token_hash: &str) -> Result<bool, StoreError> {
        let token_hash = token_hash.to_string();
        self.write(move |session| async move {
            let n = session
                .execute(
                    "DELETE FROM sessions WHERE token_hash = ?",
                    &[token_hash.into()],
                )
                .await?;
            Ok(n > 0)
        })
    }

    pub fn revoke_all_sessions(&self, username: &str) -> Result<usize, StoreError> {
        let username = username.to_string();
        self.write(move |session| async move {
            let n = session
                .execute(
                    "DELETE FROM sessions WHERE username = ?",
                    &[username.into()],
                )
                .await?;
            Ok(n as usize)
        })
    }

    pub fn rename_sessions(&self, username: &str, new_name: &str) -> Result<usize, StoreError> {
        let username = username.to_string();
        let new_name = new_name.to_string();
        self.write(move |session| async move {
            let n = session
                .execute(
                    "UPDATE sessions SET display_name = ? WHERE username = ?",
                    &[new_name.into(), username.into()],
                )
                .await?;
            Ok(n as usize)
        })
    }
}
