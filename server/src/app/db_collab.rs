//! Collaboration persistence helpers: password-reset tokens, guest-pass
//! claiming, and scheduled desk bookings on the shared SQL backend.

use super::db_sql::SqlRow;
use super::{account_from_sql_row, hash_token, now_secs, random_token, Db, ACCOUNT_SELECT_COLUMNS};
use crate::accounts::AccountRow;
use crate::config::SESSION_TTL;
use crate::messages::ERR_FORBIDDEN;
use crate::persistence::{StoreError, SPACE_ID};
use crate::session::guest_username;

type GuestPassTuple = (
    String,
    Option<i64>,
    Option<i64>,
    i64,
    Option<i64>,
    String,
    String,
);

#[derive(Debug, Clone)]
pub struct GuestSessionIssued {
    /// Plaintext opaque session cookie value (returned once via Set-Cookie).
    pub session_id: String,
    /// Synthetic colon-bearing guest handle (`guest:<pass_id>:<nonce>`).
    pub username: String,
    pub name: String,
    pub hue: String,
    pub expires_at: i64,
    /// Empty = whole office; otherwise logical Region IDs the guest may enter.
    pub allowed_region_ids: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct ResetTokenCreated {
    pub token: String,
    pub expires_at: i64,
}

#[derive(Debug, Clone)]
pub struct EmailVerificationTokenCreated {
    pub token: String,
    pub expires_at: i64,
}

#[derive(Debug, Clone)]
pub enum EmailVerifyOutcome {
    Verified { account: AccountRow, changed: bool },
    Invalid,
    EmailTaken,
}

impl Db {
    /// Mint a single-use password-reset token for an existing account. Any
    /// previous outstanding tokens for that account are invalidated so only
    /// the newest link works; only the SHA-256 hash is stored.
    pub fn create_reset_token(
        &self,
        username: &str,
        created_by: &str,
        ttl_secs: i64,
    ) -> Result<Option<ResetTokenCreated>, StoreError> {
        let token = random_token(24);
        let hash = hash_token(&token);
        let username = username.to_string();
        let created_by = created_by.to_string();
        let now = now_secs();
        let expires_at = now.saturating_add(ttl_secs);
        let created = self.write(move |session| async move {
            let exists = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM accounts WHERE username = ?",
                    &[username.clone().into()],
                )
                .await?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(0);
            if exists == 0 {
                return Ok(false);
            }
            session
                .execute(
                    "DELETE FROM reset_tokens WHERE expires_at <= ? OR used_at IS NOT NULL OR username = ?",
                    &[now.into(), username.clone().into()],
                )
                .await?;
            session
                .execute(
                    "INSERT INTO reset_tokens (token_hash, username, created_at, expires_at, used_at, created_by)
                     VALUES (?, ?, ?, ?, NULL, ?)",
                    &[
                        hash.into(),
                        username.into(),
                        now.into(),
                        expires_at.into(),
                        created_by.into(),
                    ],
                )
                .await?;
            Ok(true)
        })?;
        if created {
            Ok(Some(ResetTokenCreated { token, expires_at }))
        } else {
            Ok(None)
        }
    }

    /// Atomically consume a valid unused reset token and update the account's
    /// password hash. Returns the updated account row or `None` when the token
    /// is unknown, expired, or already used. Sibling tokens are invalidated.
    /// Resolve the account tied to a reset token (used to fail closed when a
    /// redemption times out with an indeterminate outcome).
    pub fn reset_token_username(&self, raw_token: &str) -> Result<Option<String>, StoreError> {
        let token_hash = hash_token(raw_token);
        self.read(move |session| async move {
            session
                .fetch_optional(
                    "SELECT username FROM reset_tokens WHERE token_hash = ? LIMIT 1",
                    &[token_hash.into()],
                )
                .await?
                .map(|row| row.text(0))
                .transpose()
        })
    }

    pub fn redeem_reset_token(
        &self,
        raw_token: &str,
        new_password_hash: &str,
    ) -> Result<Option<AccountRow>, StoreError> {
        let token_hash = hash_token(raw_token);
        let new_hash = new_password_hash.to_string();
        let now = now_secs();
        self.write(move |session| async move {
            let username = session
                .fetch_optional(
                    "SELECT username FROM reset_tokens
                     WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?",
                    &[token_hash.clone().into(), now.into()],
                )
                .await?
                .map(|row| row.text(0))
                .transpose()?;
            let Some(username) = username else {
                return Ok(None);
            };
            let account_sql =
                format!("SELECT {ACCOUNT_SELECT_COLUMNS} FROM accounts WHERE username = ?");
            let account_row = session
                .fetch_optional(&account_sql, &[username.clone().into()])
                .await?;
            let Some(mut account) = account_row.as_ref().map(account_from_sql_row).transpose()?
            else {
                return Ok(None);
            };
            let consumed = session
                .execute(
                    "UPDATE reset_tokens SET used_at = ?
                     WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?",
                    &[now.into(), token_hash.clone().into(), now.into()],
                )
                .await?;
            if consumed != 1 {
                return Ok(None);
            }
            session
                .execute(
                    "UPDATE accounts SET password_hash = ? WHERE username = ?",
                    &[new_hash.clone().into(), username.clone().into()],
                )
                .await?;
            session
                .execute(
                    "DELETE FROM reset_tokens WHERE username = ? AND token_hash <> ?",
                    &[username.into(), token_hash.into()],
                )
                .await?;
            account.password_hash = new_hash;
            Ok(Some(account))
        })
    }

    /// Mint a single-use email verification token for an existing account.
    /// Any previous tokens for that account are invalidated so only the newest
    /// link works; only the peppered SHA-256 hash is persisted.
    pub fn create_email_verification_token(
        &self,
        username: &str,
        email: &str,
        ttl_secs: i64,
    ) -> Result<Option<EmailVerificationTokenCreated>, StoreError> {
        let token = random_token(24);
        let hash = hash_token(&token);
        let username = username.to_string();
        let email = email.to_string();
        let now = now_secs();
        let expires_at = now.saturating_add(ttl_secs);
        let created = self.write(move |session| async move {
            let exists = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM accounts WHERE username = ?",
                    &[username.clone().into()],
                )
                .await?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(0);
            if exists == 0 {
                return Ok(false);
            }
            session
                .execute(
                    "DELETE FROM email_verification_tokens WHERE expires_at <= ? OR used_at IS NOT NULL OR username = ?",
                    &[now.into(), username.clone().into()],
                )
                .await?;
            session
                .execute(
                    "INSERT INTO email_verification_tokens (token_hash, username, email, created_at, expires_at, used_at)
                     VALUES (?, ?, ?, ?, ?, NULL)",
                    &[
                        hash.into(),
                        username.into(),
                        email.into(),
                        now.into(),
                        expires_at.into(),
                    ],
                )
                .await?;
            Ok(true)
        })?;
        if created {
            Ok(Some(EmailVerificationTokenCreated { token, expires_at }))
        } else {
            Ok(None)
        }
    }

    /// Active unexpired pending verification email for an account, if any.
    pub fn pending_email_for(&self, username: &str) -> Result<Option<String>, StoreError> {
        let username = username.to_string();
        let now = now_secs();
        self.read(move |session| async move {
            session
                .fetch_optional(
                    "SELECT email FROM email_verification_tokens
                     WHERE username = ? AND used_at IS NULL AND expires_at > ?
                     ORDER BY created_at DESC LIMIT 1",
                    &[username.into(), now.into()],
                )
                .await?
                .map(|row| row.text(0))
                .transpose()
        })
    }

    /// Atomically consume a valid single-use verification token, verify email
    /// uniqueness against other accounts, and commit `email` + `email_verified_at`.
    /// When the email changes, outstanding password-reset tokens are cleared.
    pub fn redeem_email_verification_token(
        &self,
        raw_token: &str,
    ) -> Result<EmailVerifyOutcome, StoreError> {
        let token_hash = hash_token(raw_token);
        let now = now_secs();
        self.write(move |session| async move {
            let token_row = session
                .fetch_optional(
                    "SELECT username, email FROM email_verification_tokens
                     WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?",
                    &[token_hash.clone().into(), now.into()],
                )
                .await?;
            let Some(token_row) = token_row else {
                return Ok(EmailVerifyOutcome::Invalid);
            };
            let username = token_row.text(0)?;
            let email = token_row.text(1)?;
            let account_sql =
                format!("SELECT {ACCOUNT_SELECT_COLUMNS} FROM accounts WHERE username = ?");
            let account_row = session
                .fetch_optional(&account_sql, &[username.clone().into()])
                .await?;
            let Some(mut account) = account_row.as_ref().map(account_from_sql_row).transpose()?
            else {
                return Ok(EmailVerifyOutcome::Invalid);
            };
            let conflict = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM accounts WHERE email = ? AND username <> ?",
                    &[email.clone().into(), username.clone().into()],
                )
                .await?
                .map(|r| r.i64(0))
                .transpose()?
                .unwrap_or(0);
            if conflict > 0 {
                return Ok(EmailVerifyOutcome::EmailTaken);
            }
            let consumed = session
                .execute(
                    "UPDATE email_verification_tokens SET used_at = ?
                     WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?",
                    &[now.into(), token_hash.clone().into(), now.into()],
                )
                .await?;
            if consumed != 1 {
                return Ok(EmailVerifyOutcome::Invalid);
            }
            let changed = account.email.as_deref() != Some(email.as_str());
            session
                .execute(
                    "UPDATE accounts SET email = ?, email_verified_at = ? WHERE username = ?",
                    &[email.clone().into(), now.into(), username.clone().into()],
                )
                .await?;
            session
                .execute(
                    "DELETE FROM email_verification_tokens WHERE username = ? AND token_hash <> ?",
                    &[username.clone().into(), token_hash.into()],
                )
                .await?;
            if changed {
                session
                    .execute(
                        "DELETE FROM reset_tokens WHERE username = ?",
                        &[username.into()],
                    )
                    .await?;
            }
            account.email = Some(email);
            account.email_verified_at = Some(now);
            Ok(EmailVerifyOutcome::Verified { account, changed })
        })
    }

    /// Mint a Keeper-issued guest pass row in `invites` (kind = guest_pass).
    /// TTL is validated by the HTTP layer (1–24h); the token is stored hashed.
    pub fn create_guest_pass(
        &self,
        label: &str,
        created_by: &str,
        expires_at: i64,
        max_uses: i64,
        allowed_region_ids: &[String],
    ) -> Result<super::InviteCreated, StoreError> {
        let token = random_token(24);
        let hash = hash_token(&token);
        let id = new_id_for_collab();
        let insert_id = id.clone();
        let label = label.to_string();
        let insert_label = label.clone();
        let created_by = created_by.to_string();
        let allowed_json =
            serde_json::to_string(allowed_region_ids).unwrap_or_else(|_| "[]".to_string());
        let now = now_secs();
        self.write(move |session| async move {
            session
                .execute(
                    "INSERT INTO invites (id, token_hash, label, created_at, expires_at, max_uses, uses, revoked_at, created_by, kind, allowed_region_ids)
                     VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?, 'guest_pass', ?)",
                    &[
                        insert_id.into(),
                        hash.into(),
                        insert_label.into(),
                        now.into(),
                        expires_at.into(),
                        max_uses.into(),
                        created_by.into(),
                        allowed_json.into(),
                    ],
                )
                .await?;
            Ok(())
        })?;
        Ok(super::InviteCreated {
            id,
            token,
            label,
            expires_at,
            max_uses,
        })
    }

    /// Atomically consume one use of a guest pass and mint a guest session
    /// (marked with `guest_pass_id` so Keeper revocation can drop it live).
    /// Returns the raw session id cookie once, plus the pass's geofence.
    pub fn redeem_guest_pass(
        &self,
        raw_token: &str,
        name: &str,
        hue: &str,
    ) -> Result<Option<GuestSessionIssued>, StoreError> {
        let token_hash = hash_token(raw_token);
        let name = name.to_string();
        let hue = hue.to_string();
        let now = now_secs();
        self.write(move |session| async move {
            let row = session
                .fetch_optional(
                    "SELECT id, expires_at, max_uses, uses, revoked_at, kind, allowed_region_ids
                     FROM invites WHERE token_hash = ?",
                    &[token_hash.clone().into()],
                )
                .await?;
            let Some(row) = row else { return Ok(None) };
            let tuple: GuestPassTuple = (
                row.text(0)?,
                row.opt_i64(1)?,
                row.opt_i64(2)?,
                row.i64(3)?,
                row.opt_i64(4)?,
                row.text(5)?,
                row.text(6)?,
            );
            let (pass_id, expires_at, max_uses, uses, revoked_at, kind, allowed_json) = tuple;
            if kind != "guest_pass"
                || revoked_at.is_some()
                || expires_at.map(|e| now >= e).unwrap_or(true)
                || max_uses.map(|m| uses >= m).unwrap_or(false)
            {
                return Ok(None);
            }
            let pass_expiry = expires_at.unwrap_or(now + 3600);
            let session_expires = pass_expiry.min(now + SESSION_TTL.as_secs() as i64);
            let session_id = new_id_for_collab();
            // Never embed the bearer cookie value in the public guest handle.
            let username = guest_username(&pass_id, &crate::session::new_id());
            session
                .execute(
                    "INSERT INTO sessions (token_hash, username, display_name, hue, is_admin, created_at, expires_at, guest_pass_id)
                     VALUES (?, ?, ?, ?, 0, ?, ?, ?)",
                    &[
                        hash_token(&session_id).into(),
                        username.clone().into(),
                        name.clone().into(),
                        hue.clone().into(),
                        now.into(),
                        session_expires.into(),
                        pass_id.clone().into(),
                    ],
                )
                .await?;
            let updated = session
                .execute(
                    "UPDATE invites SET uses = uses + 1
                     WHERE id = ? AND revoked_at IS NULL AND expires_at > ?
                       AND (max_uses IS NULL OR uses < max_uses)",
                    &[pass_id.clone().into(), now.into()],
                )
                .await?;
            if updated != 1 {
                return Err(StoreError::Db(
                    crate::messages::db::GUEST_PASS_REDEEM_RACE.into(),
                ));
            }
            session
                .execute(
                    "INSERT INTO invite_uses (token_hash, username, used_at) VALUES (?, ?, ?)",
                    &[token_hash.into(), username.clone().into(), now.into()],
                )
                .await?;
            let allowed_region_ids: Vec<String> = serde_json::from_str(&allowed_json)
                .map_err(|_| StoreError::Db(crate::messages::db::GUEST_PASS_REGION_SCOPE_INVALID.into()))?;
            Ok(Some(GuestSessionIssued {
                session_id,
                username,
                name,
                hue,
                expires_at: session_expires,
                allowed_region_ids,
            }))
        })
    }

    /// Strict guest-pass scope used at join time: returns `None` for a
    /// missing/revoked/expired pass, `Some(vec![])` for an unrestricted pass,
    /// and errors (never defaults) when stored scope JSON is malformed.
    pub fn guest_pass_scope(&self, pass_id: &str) -> Result<Option<Vec<String>>, StoreError> {
        let pass_id = pass_id.to_string();
        let now = now_secs();
        self.read(move |session| async move {
            let row = session
                .fetch_optional(
                    "SELECT allowed_region_ids, expires_at, revoked_at
                     FROM invites WHERE id = ? AND kind = 'guest_pass'",
                    &[pass_id.into()],
                )
                .await?;
            let Some(row) = row else { return Ok(None) };
            if row.opt_i64(2)?.is_some() {
                return Ok(None);
            }
            let expires_at = row.opt_i64(1)?;
            if expires_at.map(|e| now >= e).unwrap_or(true) {
                return Ok(None);
            }
            let raw = row.opt_text(0)?.unwrap_or_default();
            let allowed: Vec<String> = serde_json::from_str(&raw).map_err(|_| {
                StoreError::Db(crate::messages::db::GUEST_PASS_REGION_SCOPE_INVALID.into())
            })?;
            Ok(Some(allowed))
        })
    }

    /// Distinct synthetic guest handles tied to a pass (read-side helper used
    /// to fail closed if the revoking write times out indeterminately).
    pub fn guest_session_usernames(&self, pass_id: &str) -> Result<Vec<String>, StoreError> {
        let pass_id = pass_id.to_string();
        self.read(move |session| async move {
            let rows = session
                .fetch_all(
                    "SELECT DISTINCT username FROM sessions WHERE guest_pass_id = ?",
                    &[pass_id.into()],
                )
                .await?;
            rows.into_iter()
                .map(|row| row.text(0))
                .collect::<Result<_, _>>()
        })
    }
}

/// Fresh opaque id helper for guest sessions/passes (16 random bytes hex).
fn new_id_for_collab() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookingRow {
    pub id: String,
    pub space_id: String,
    pub map_id: String,
    pub target_kind: String,
    pub target_id: String,
    pub username: String,
    pub start_ts: i64,
    pub end_ts: i64,
    pub status: String,
    pub created_at: i64,
    pub created_by: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CreateBookingOutcome {
    Created,
    Conflict,
}

fn booking_from_row(row: &SqlRow) -> Result<BookingRow, StoreError> {
    Ok(BookingRow {
        id: row.text(0)?,
        space_id: row.text(1)?,
        map_id: row.text(2)?,
        target_kind: row.text(3)?,
        target_id: row.text(4)?,
        username: row.text(5)?,
        start_ts: row.i64(6)?,
        end_ts: row.i64(7)?,
        status: row.text(8)?,
        created_at: row.i64(9)?,
        created_by: row.text(10)?,
        updated_at: row.i64(11)?,
    })
}

const BOOKING_SELECT: &str =
    "SELECT id, space_id, map_id, target_kind, target_id, username, start_ts, end_ts, status, created_at, created_by, updated_at FROM bookings";

impl Db {
    /// Atomically insert a confirmed desk booking after checking interval
    /// overlaps: same target overlapping window, or the same member
    /// double-booked across desks. Cancelled/no-show bookings do not reserve
    /// the slot.
    #[allow(clippy::too_many_arguments)]
    pub fn create_booking(
        &self,
        target_id: &str,
        username: &str,
        start_ts: i64,
        end_ts: i64,
        created_by: &str,
    ) -> Result<CreateBookingOutcome, StoreError> {
        let id = new_id_for_collab();
        let target_id = target_id.to_string();
        let username = username.to_string();
        let created_by = created_by.to_string();
        let now = now_secs();
        self.write(move |session| async move {
            let target_conflict = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM bookings
                     WHERE space_id = ? AND map_id = 'default' AND target_kind = 'desk'
                       AND target_id = ? AND status = 'confirmed'
                       AND start_ts < ? AND end_ts > ?",
                    &[
                        SPACE_ID.into(),
                        target_id.clone().into(),
                        end_ts.into(),
                        start_ts.into(),
                    ],
                )
                .await?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(0);
            if target_conflict > 0 {
                return Ok(CreateBookingOutcome::Conflict);
            }
            let user_conflict = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM bookings
                     WHERE space_id = ? AND username = ? AND status = 'confirmed'
                       AND start_ts < ? AND end_ts > ?",
                    &[
                        SPACE_ID.into(),
                        username.clone().into(),
                        end_ts.into(),
                        start_ts.into(),
                    ],
                )
                .await?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(0);
            if user_conflict > 0 {
                return Ok(CreateBookingOutcome::Conflict);
            }
            session
                .execute(
                    "INSERT INTO bookings
                       (id, space_id, map_id, target_kind, target_id, username, start_ts, end_ts, status, created_at, created_by, updated_at)
                     VALUES (?, ?, 'default', 'desk', ?, ?, ?, ?, 'confirmed', ?, ?, ?)",
                    &[
                        id.into(),
                        SPACE_ID.into(),
                        target_id.into(),
                        username.into(),
                        start_ts.into(),
                        end_ts.into(),
                        now.into(),
                        created_by.into(),
                        now.into(),
                    ],
                )
                .await?;
            Ok(CreateBookingOutcome::Created)
        })
    }

    pub fn get_booking(&self, id: &str) -> Result<Option<BookingRow>, StoreError> {
        let id = id.to_string();
        self.read(move |session| async move {
            let sql = format!("{BOOKING_SELECT} WHERE id = ?");
            let row = session.fetch_optional(&sql, &[id.into()]).await?;
            row.as_ref().map(booking_from_row).transpose()
        })
    }

    /// Side-effect-free lookup used right after creation (no no-show sweep).
    pub fn find_confirmed_booking(
        &self,
        target_id: &str,
        username: &str,
        start_ts: i64,
        end_ts: i64,
    ) -> Result<Option<BookingRow>, StoreError> {
        let target_id = target_id.to_string();
        let username = username.to_string();
        self.read(move |session| async move {
            let sql = format!(
                "{BOOKING_SELECT}
                 WHERE space_id = ? AND target_id = ? AND username = ?
                   AND start_ts = ? AND end_ts = ? AND status = 'confirmed'
                 ORDER BY created_at DESC, id DESC LIMIT 1"
            );
            let row = session
                .fetch_optional(
                    &sql,
                    &[
                        SPACE_ID.into(),
                        target_id.into(),
                        username.into(),
                        start_ts.into(),
                        end_ts.into(),
                    ],
                )
                .await?;
            row.as_ref().map(booking_from_row).transpose()
        })
    }

    /// Confirmed bookings that are active now or upcoming, earliest first.
    /// Also applies the read-side sweep so stale statuses never leak.
    pub fn list_active_bookings(
        &self,
        now: i64,
        no_show_grace_secs: i64,
        online: &[String],
    ) -> Result<Vec<BookingRow>, StoreError> {
        let _ = self.sweep_bookings(now, no_show_grace_secs, online)?;
        self.read(move |session| async move {
            let sql = format!(
                "{BOOKING_SELECT} WHERE space_id = ? AND end_ts > ? AND status = 'confirmed' ORDER BY start_ts ASC, id ASC"
            );
            let rows = session
                .fetch_all(&sql, &[SPACE_ID.into(), now.into()])
                .await?;
            rows.iter().map(booking_from_row).collect()
        })
    }

    /// Cancel an owned (or keeper-override) confirmed booking.
    pub fn cancel_booking(
        &self,
        id: &str,
        actor: &str,
        keep_override: bool,
    ) -> Result<Option<BookingRow>, StoreError> {
        let id = id.to_string();
        let actor = actor.to_string();
        let now = now_secs();
        self.write(move |session| async move {
            let sql = format!("{BOOKING_SELECT} WHERE id = ?");
            let row = session.fetch_optional(&sql, &[id.clone().into()]).await?;
            let Some(row) = row else { return Ok(None) };
            let mut row = booking_from_row(&row)?;
            if row.status != "confirmed" {
                return Ok(Some(row));
            }
            if row.username != actor && !keep_override {
                row.status = ERR_FORBIDDEN.into();
                return Ok(Some(row));
            }
            session
                .execute(
                    "UPDATE bookings SET status = 'cancelled', updated_at = ?
                     WHERE id = ? AND status = 'confirmed'",
                    &[now.into(), id.into()],
                )
                .await?;
            row.status = "cancelled".into();
            row.updated_at = now;
            Ok(Some(row))
        })
    }

    /// No-show + end-of-slot release sweep. A confirmed booking becomes
    /// `no_show` when its start grace elapses while the owner is not online in
    /// the office (releasing the slot for re-booking) and `completed` at end.
    pub fn sweep_bookings(
        &self,
        now: i64,
        no_show_grace_secs: i64,
        online: &[String],
    ) -> Result<usize, StoreError> {
        let online_set: std::collections::HashSet<String> = online.iter().cloned().collect();
        self.write(move |session| async move {
            let changed = session
                .execute(
                    "UPDATE bookings SET status = 'completed', updated_at = ?
                     WHERE space_id = ? AND status = 'confirmed' AND end_ts <= ?",
                    &[now.into(), SPACE_ID.into(), now.into()],
                )
                .await?;
            let deadline = now.saturating_sub(no_show_grace_secs);
            let rows = session
                .fetch_all(
                    "SELECT id, username FROM bookings
                     WHERE space_id = ? AND status = 'confirmed' AND start_ts <= ? AND end_ts > ?",
                    &[SPACE_ID.into(), deadline.into(), now.into()],
                )
                .await?;
            let mut ids_to_release = Vec::new();
            for row in rows {
                let id = row.text(0)?;
                let username = row.text(1)?;
                if !online_set.contains(&username) {
                    ids_to_release.push(id);
                }
            }
            for id in &ids_to_release {
                session
                    .execute(
                        "UPDATE bookings SET status = 'no_show', updated_at = ?
                         WHERE id = ? AND status = 'confirmed'",
                        &[now.into(), id.clone().into()],
                    )
                    .await?;
            }
            Ok((changed as usize) + ids_to_release.len())
        })
    }

    /// Batch display-name lookup to avoid N+1 account reads on list endpoints.
    pub fn display_names_for(
        &self,
        usernames: &[String],
    ) -> Result<std::collections::HashMap<String, String>, StoreError> {
        let mut unique = std::collections::HashSet::with_capacity(usernames.len());
        let list: Vec<String> = usernames
            .iter()
            .filter(|u| !u.is_empty() && unique.insert((*u).clone()))
            .cloned()
            .collect();
        if list.is_empty() {
            return Ok(std::collections::HashMap::new());
        }
        self.read(move |session| async move {
            let mut out = std::collections::HashMap::with_capacity(list.len());
            for chunk in list.chunks(200) {
                let placeholders = std::iter::repeat_n("?", chunk.len())
                    .collect::<Vec<_>>()
                    .join(", ");
                let sql = format!(
                    "SELECT username, display_name FROM accounts WHERE username IN ({placeholders})"
                );
                let params: Vec<_> = chunk.iter().cloned().map(Into::into).collect();
                let rows = session.fetch_all(&sql, &params).await?;
                for row in rows {
                    out.insert(row.text(0)?, row.text(1)?);
                }
            }
            Ok(out)
        })
    }
}
