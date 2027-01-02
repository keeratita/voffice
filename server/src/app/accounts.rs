//! Account store backed by the SQL `Db` layer. The username is the durable
//! identity (bans and claims bind to it), while the display name stays mutable
//! so renames never evade bans or orphan pods. Passwords are argon2id-hashed
//! with a random salt; only the hash is persisted.

use std::path::Path;
use std::sync::{Arc, OnceLock};

use argon2::password_hash::rand_core::OsRng;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use serde::{Deserialize, Serialize};

use crate::db::{CreateOutcome, CreateWithVerificationOutcome, Db, EmailVerificationTokenCreated};
use crate::messages::accounts as msg;
use crate::session::hue_of;

pub use crate::domain::identity::{
    normalize_email, normalize_username, validate_password, EMAIL_MAX, PASSWORD_MAX, PASSWORD_MIN,
    USERNAME_MAX, USERNAME_MIN,
};

pub const EMAIL_VERIFICATION_TTL_SECS: i64 = 24 * 3600;

#[derive(Debug)]
pub enum AccountError {
    Load(String),
    Taken,
    EmailTaken,
    InviteInvalid,
    Hash,
}

impl std::fmt::Display for AccountError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Load(detail) => f.write_str(&msg::load_error(detail)),
            Self::Taken => f.write_str(msg::USERNAME_TAKEN),
            Self::EmailTaken => f.write_str(msg::EMAIL_TAKEN),
            Self::InviteInvalid => f.write_str(msg::INVITE_INVALID),
            Self::Hash => f.write_str(msg::PASSWORD_HASH_FAILED),
        }
    }
}

impl std::error::Error for AccountError {}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountRow {
    /// the login name — the durable identity key (bans, claims, admin)
    pub username: String,
    /// the name shown in the Space — mutable, ≤ 15 glyphs
    #[serde(rename = "displayName")]
    pub display_name: String,
    /// Signup-generated hue — persisted so rename/login never changes it.
    #[serde(default)]
    pub hue: String,
    /// argon2id PHC string
    #[serde(rename = "passwordHash")]
    pub password_hash: String,
    #[serde(rename = "isAdmin")]
    pub is_admin: bool,
    /// Versioned character look profile.
    #[serde(rename = "lookVersion", default = "default_look_version")]
    pub look_version: u32,
    #[serde(rename = "look", default = "default_look_json")]
    pub look_json: String,
    #[serde(rename = "createdAt")]
    pub created_at: u64,
    /// Lowercased, trimmed email address; `None` for legacy/unpaired accounts.
    #[serde(default)]
    pub email: Option<String>,
    /// Epoch seconds when `email` was verified; `None` while pending or unset.
    #[serde(rename = "emailVerifiedAt", default)]
    pub email_verified_at: Option<i64>,
}

impl AccountRow {
    pub fn is_email_verified(&self) -> bool {
        self.email.is_some() && self.email_verified_at.is_some()
    }

    /// True for newly registered accounts that hold an email awaiting verification.
    /// Legacy `email IS NULL` accounts stay allowed to sign in.
    pub fn requires_email_verification(&self) -> bool {
        self.email.is_some() && self.email_verified_at.is_none()
    }
}

pub fn default_look_version() -> u32 {
    1
}

pub fn default_look_json() -> String {
    "{}".to_string()
}

/// Account table backed by the configured SQL backend via the owning writer thread.
/// Reads/writes go through `Db`; the Argon2 dummy hash provides constant-cost
/// timing parity for unknown usernames.
#[derive(Clone)]
pub struct AccountStore {
    db: Db,
    /// Constant-cost dummy Argon2 hash for unknown usernames/timing parity.
    dummy_hash: Arc<OnceLock<String>>,
}

impl AccountStore {
    pub fn load(dir: &Path) -> Result<Self, AccountError> {
        let db = Db::open(dir).map_err(|e| AccountError::Load(e.to_string()))?;
        Ok(Self::from_db(db))
    }

    pub fn from_db(db: Db) -> Self {
        AccountStore {
            db,
            dummy_hash: Arc::new(OnceLock::new()),
        }
    }

    pub fn db(&self) -> &Db {
        &self.db
    }

    pub fn get(&self, username: &str) -> Option<AccountRow> {
        match self.db.get_account(username) {
            Ok(row) => row,
            Err(e) => {
                tracing::error!(err = %e, "account read failed");
                None
            }
        }
    }

    pub fn get_by_email(&self, email: &str) -> Option<AccountRow> {
        match self.db.get_account_by_email(email) {
            Ok(row) => row,
            Err(e) => {
                tracing::error!(err = %e, "account email read failed");
                None
            }
        }
    }

    pub fn has_admin(&self) -> bool {
        self.db.accounts_has_admin().unwrap_or_else(|e| {
            tracing::error!(err = %e, "admin count read failed");
            false
        })
    }

    pub fn count(&self) -> usize {
        self.db.account_count().unwrap_or_else(|e| {
            tracing::error!(err = %e, "account count failed");
            0
        })
    }

    fn build_row(
        &self,
        username: &str,
        password: &str,
        display_name: &str,
        is_admin: bool,
        email: Option<String>,
        email_verified_at: Option<i64>,
    ) -> Result<AccountRow, AccountError> {
        Ok(AccountRow {
            username: username.to_string(),
            display_name: display_name.to_string(),
            hue: hue_of(display_name),
            password_hash: hash_password(password)?,
            is_admin,
            look_version: default_look_version(),
            look_json: default_look_json(),
            created_at: now_secs(),
            email,
            email_verified_at,
        })
    }

    /// Create an account; `Taken` when the username exists.
    pub fn create(
        &self,
        username: &str,
        password: &str,
        display_name: &str,
        is_admin: bool,
    ) -> Result<AccountRow, AccountError> {
        let row = self.build_row(username, password, display_name, is_admin, None, None)?;
        match self
            .db
            .create_account(row.clone())
            .map_err(|e| AccountError::Load(e.to_string()))?
        {
            CreateOutcome::Created => Ok(row),
            CreateOutcome::EmailTaken => Err(AccountError::EmailTaken),
            CreateOutcome::Taken | CreateOutcome::InviteInvalid => Err(AccountError::Taken),
        }
    }

    /// Atomically consume an invitation and create the account (single-use /
    /// usage-limited invitations never burn a use on a taken username or email).
    pub fn create_with_invite(
        &self,
        invite: &str,
        username: &str,
        password: &str,
        display_name: &str,
        is_admin: bool,
    ) -> Result<AccountRow, AccountError> {
        let row = self.build_row(username, password, display_name, is_admin, None, None)?;
        match self
            .db
            .create_account_with_invite(row.clone(), invite.to_string())
            .map_err(|e| AccountError::Load(e.to_string()))?
        {
            CreateOutcome::Created => Ok(row),
            CreateOutcome::Taken => Err(AccountError::Taken),
            CreateOutcome::EmailTaken => Err(AccountError::EmailTaken),
            CreateOutcome::InviteInvalid => Err(AccountError::InviteInvalid),
        }
    }

    /// Atomically consume an invitation, create an unverified account bound to
    /// `email`, and mint a 24h single-use verification token.
    pub fn create_with_invite_and_email(
        &self,
        invite: &str,
        username: &str,
        email: &str,
        password: &str,
        display_name: &str,
        is_admin: bool,
    ) -> Result<(AccountRow, EmailVerificationTokenCreated), AccountError> {
        let row = self.build_row(
            username,
            password,
            display_name,
            is_admin,
            Some(email.to_string()),
            None,
        )?;
        match self
            .db
            .create_account_with_invite_and_verification(
                row.clone(),
                invite.to_string(),
                EMAIL_VERIFICATION_TTL_SECS,
            )
            .map_err(|e| AccountError::Load(e.to_string()))?
        {
            CreateWithVerificationOutcome::Created(token) => Ok((row, token)),
            CreateWithVerificationOutcome::Taken => Err(AccountError::Taken),
            CreateWithVerificationOutcome::EmailTaken => Err(AccountError::EmailTaken),
            CreateWithVerificationOutcome::InviteInvalid => Err(AccountError::InviteInvalid),
        }
    }

    /// Seed/update the standalone environment invitation (unlimited use).
    pub fn ensure_env_invite(&self, token: &str) -> Result<(), AccountError> {
        self.db
            .ensure_env_invite(token)
            .map_err(|e| AccountError::Load(e.to_string()))
    }

    pub fn invite_valid(&self, invite: &str) -> bool {
        self.db.validate_invite(invite).unwrap_or_else(|e| {
            tracing::error!(err = %e, "invite validation failed");
            false
        })
    }

    /// Verify a password against the stored hash. `None` for an unknown
    /// username or a wrong password — the caller can't tell which (no
    /// user-enumeration via timing or error text).
    pub fn verify(&self, username: &str, password: &str) -> Option<AccountRow> {
        // Always run one Argon2 verification so unknown usernames cost the
        // same as wrong passwords (no timing-based account enumeration).
        let row = self.get(username);
        let hash: &str = match &row {
            Some(r) => &r.password_hash,
            None => self
                .dummy_hash
                .get_or_init(|| hash_password("timing-parity-dummy-password").unwrap_or_default()),
        };
        let matches = verify_password(password, hash);
        if matches {
            row
        } else {
            None
        }
    }

    /// Update the display name; returns the new row.
    pub fn rename(&self, username: &str, display_name: &str) -> Option<AccountRow> {
        match self.db.update_account_name(username, display_name) {
            Ok(true) => self.get(username),
            Ok(false) => None,
            Err(e) => {
                tracing::error!(err = %e, "account rename failed");
                None
            }
        }
    }

    /// Replace the password (the caller verified the old one).
    pub fn change_password(&self, username: &str, new_password: &str) -> bool {
        let hash = match hash_password(new_password) {
            Ok(h) => h,
            Err(_) => return false,
        };
        self.db
            .update_account_password(username, &hash)
            .unwrap_or_else(|e| {
                tracing::error!(err = %e, "account password update failed");
                false
            })
    }

    /// Upsert the admin account (first-boot seeding and the `seed-admin`
    /// CLI share this path). Never demotes an existing admin; preserves any
    /// existing email when `email` is omitted, and marks an explicitly supplied
    /// operator email verified immediately.
    pub fn seed_admin(
        &self,
        username: &str,
        password: &str,
        display_name: &str,
    ) -> Result<(), AccountError> {
        self.seed_admin_with_email(username, password, display_name, None)
    }

    pub fn seed_admin_with_email(
        &self,
        username: &str,
        password: &str,
        display_name: &str,
        email: Option<&str>,
    ) -> Result<(), AccountError> {
        let verified_at = email.map(|_| now_secs() as i64);
        let email = email.map(str::to_string);
        let existing = self.get(username);
        let row = match existing {
            Some(mut row) => {
                row.is_admin = true;
                row.password_hash = hash_password(password)?;
                row.display_name = display_name.to_string();
                if row.hue.is_empty() {
                    row.hue = hue_of(&row.display_name);
                }
                if email.is_some() {
                    row.email = email;
                    row.email_verified_at = verified_at;
                }
                row
            }
            None => AccountRow {
                username: username.to_string(),
                display_name: display_name.to_string(),
                hue: hue_of(display_name),
                password_hash: hash_password(password)?,
                is_admin: true,
                look_version: default_look_version(),
                look_json: default_look_json(),
                created_at: now_secs(),
                email,
                email_verified_at: verified_at,
            },
        };
        self.db
            .upsert_account(row)
            .map_err(|e| AccountError::Load(e.to_string()))
    }
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn hash_password(password: &str) -> Result<String, AccountError> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|_| AccountError::Hash)
}

fn verify_password(password: &str, hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn tmpdir(tag: &str) -> PathBuf {
        tempfile::Builder::new()
            .prefix(&format!("voffice-accounts-{tag}-"))
            .tempdir()
            .unwrap()
            .keep()
    }

    #[test]
    fn create_verify_roundtrip() {
        let store = AccountStore::load(&tmpdir("rt")).unwrap();
        store
            .create("maya", "correct horse", "Maya", false)
            .unwrap();
        assert!(store.verify("maya", "correct horse").is_some());
        assert!(store.verify("maya", "wrong").is_none());
        assert!(store.verify("nobody", "correct horse").is_none());
    }

    #[test]
    fn rename_preserves_persisted_hue_and_legacy_rows_backfill() {
        let dir = tmpdir("hue");
        let store = AccountStore::load(&dir).unwrap();
        let created = store.create("maya", "pw-123456", "Maya", false).unwrap();
        assert_eq!(created.hue, hue_of("Maya"));
        let renamed = store.rename("maya", "Maya R.").unwrap();
        assert_eq!(renamed.hue, created.hue, "rename keeps signup hue");
        let reopened = AccountStore::load(&dir).unwrap();
        assert_eq!(reopened.get("maya").unwrap().hue, created.hue);

        // legacy accounts.json rows did not carry hue — load derives once
        let legacy = tmpdir("hue-legacy");
        let raw = serde_json::json!([
            { "username": "old", "displayName": "Old Name", "passwordHash": "x", "isAdmin": false, "createdAt": 1 }
        ]);
        std::fs::write(legacy.join("accounts.json"), raw.to_string()).unwrap();
        let store = AccountStore::load(&legacy).unwrap();
        assert_eq!(store.get("old").unwrap().hue, hue_of("Old Name"));
    }

    #[test]
    fn username_is_unique() {
        let store = AccountStore::load(&tmpdir("uniq")).unwrap();
        store.create("maya", "pw-123456", "Maya", false).unwrap();
        assert!(matches!(
            store.create("maya", "pw-123456", "Maya", false),
            Err(AccountError::Taken)
        ));
    }

    #[test]
    fn rename_and_password_change() {
        let store = AccountStore::load(&tmpdir("rn")).unwrap();
        store.create("maya", "pw-123456", "Maya", false).unwrap();
        let row = store.rename("maya", "Maya R.").unwrap();
        assert_eq!(row.display_name, "Maya R.");
        assert!(store.change_password("maya", "new-pw-123456"));
        assert!(store.verify("maya", "new-pw-123456").is_some());
        assert!(store.verify("maya", "pw-123456").is_none());
    }

    #[test]
    fn seed_admin_upserts() {
        let store = AccountStore::load(&tmpdir("seed")).unwrap();
        store.seed_admin("root", "pw-123456", "Root").unwrap();
        assert!(store.has_admin());
        let row = store.get("root").unwrap();
        assert!(row.is_admin);
        // re-seed with a new password — still one account, still admin
        store.seed_admin("root", "pw-654321", "Root").unwrap();
        assert!(store.verify("root", "pw-654321").is_some());
        assert_eq!(store.count(), 1);
        // optional email marks admin verified and is preserved on password-only re-seed
        store
            .seed_admin_with_email("root", "pw-654321", "Root", Some("root@example.co"))
            .unwrap();
        let with_email = store.get("root").unwrap();
        assert_eq!(with_email.email.as_deref(), Some("root@example.co"));
        assert!(with_email.is_email_verified());
        store.seed_admin("root", "pw-999999", "Root").unwrap();
        let preserved = store.get("root").unwrap();
        assert_eq!(preserved.email.as_deref(), Some("root@example.co"));
        assert!(preserved.is_email_verified());
    }

    #[test]
    fn persisted_across_reload() {
        let d = tmpdir("persist");
        {
            let store = AccountStore::load(&d).unwrap();
            store.create("maya", "pw-123456", "Maya", false).unwrap();
        }
        let again = AccountStore::load(&d).unwrap();
        assert!(again.verify("maya", "pw-123456").is_some());
    }

    #[test]
    fn username_rules() {
        assert_eq!(normalize_username("  Maya ").unwrap(), "maya");
        assert_eq!(normalize_username("a.b_c-1").unwrap(), "a.b_c-1");
        assert!(normalize_username("ab").is_err()); // too short
        assert!(normalize_username("a".repeat(16).as_str()).is_err()); // too long
        assert!(normalize_username(".abc").is_err()); // must start alnum
        assert!(normalize_username("maya!").is_err()); // special char
        assert!(normalize_username("mäya").is_err()); // non-ascii
    }

    #[test]
    fn password_rules() {
        assert!(validate_password("12345678").is_ok());
        assert!(validate_password("123456789012345").is_ok());
        assert!(validate_password(&"p".repeat(128)).is_ok()); // 128 — the cap
        assert!(validate_password("short").is_err());
        assert!(validate_password(&"p".repeat(129)).is_err()); // 129 — over
    }
}
