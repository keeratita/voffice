//! Pure identity/admission validation rules: login names,
//! password length, display-name allowlist and grapheme cap. No IO/crypto here
//! (Argon2 hashing lives in the app account service).

use std::str;

use crate::messages::{
    MSG_EMAIL_INVALID, MSG_EMAIL_REQUIRED, MSG_NAME_CHARS, MSG_NAME_REQUIRED, MSG_NAME_TOO_LONG,
    MSG_PASSWORD_LONG, MSG_PASSWORD_SHORT, MSG_USERNAME_RULES,
};

pub use voffice_contract::limits::{
    EMAIL_MAX, NAME_MAX_GLYPHS, PASSWORD_MAX, PASSWORD_MIN, USERNAME_MAX, USERNAME_MIN,
};

/// Login-name rules: 3–15 chars, `a-z0-9._-`, must start alphanumeric,
/// normalized to lowercase (case-insensitive logins).
pub fn normalize_username(raw: &str) -> Result<String, &'static str> {
    let u = raw.trim().to_lowercase();
    let mut chars = u.chars();
    let first = chars.next();
    let ok = u.len() >= USERNAME_MIN
        && u.len() <= USERNAME_MAX
        && first.map(|c| c.is_ascii_alphanumeric()).unwrap_or(false)
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if !ok {
        return Err(MSG_USERNAME_RULES);
    }
    Ok(u)
}

pub fn validate_password(password: &str) -> Result<(), &'static str> {
    let n = password.chars().count();
    if n < PASSWORD_MIN {
        return Err(MSG_PASSWORD_SHORT);
    }
    if n > PASSWORD_MAX {
        return Err(MSG_PASSWORD_LONG);
    }
    Ok(())
}

/// Unicode format characters (Cf) — invisible but identity-bearing: a name
/// with a trailing zero-width space renders identically to the plain name
/// while being a different identity key (bans, claims, moderation bind to
/// the exact string). Bidi overrides (U+202A–U+202E) can also make a name
/// *look* like someone else's. Reject the common ranges.
fn is_format_char(c: char) -> bool {
    matches!(c,
        '\u{00AD}' | '\u{200B}'..='\u{200F}' | '\u{2028}'..='\u{202E}'
        | '\u{2060}'..='\u{206F}' | '\u{FEFF}' | '\u{FFF9}'..='\u{FFFB}'
        | '\u{1D173}'..='\u{1D17A}')
}

/// Display-name allowlist: letters (any script), digits, space, and a
/// small punctuation set. Everything else — including the characters
/// that could carry markup (`< > & "`), the admin-list separator (`|`),
/// and emoji — is refused.
fn is_allowed_name_char(c: char) -> bool {
    c.is_alphanumeric() || c == ' ' || matches!(c, '-' | '_' | '.' | '\'')
}

/// Validate a display name: trimmed, 1..=15 glyphs, allowlisted chars.
pub fn normalize_display_name(raw: &str) -> Result<String, &'static str> {
    let name = raw.trim();
    let count = name.chars().count();
    if count == 0 {
        return Err(MSG_NAME_REQUIRED);
    }
    if count > NAME_MAX_GLYPHS {
        return Err(MSG_NAME_TOO_LONG);
    }
    if name
        .chars()
        .any(|c| c.is_control() || is_format_char(c) || !is_allowed_name_char(c))
    {
        return Err(MSG_NAME_CHARS);
    }
    Ok(name.to_string())
}

/// Normalize and validate an email address: trimmed, lowercased, bounded to
/// RFC 5321's 254-byte ceiling, ASCII safe syntax without control/format chars
/// or header separators.
pub fn normalize_email(raw: &str) -> Result<String, &'static str> {
    let email = raw.trim().to_lowercase();
    if email.is_empty() {
        return Err(MSG_EMAIL_REQUIRED);
    }
    if email.len() > EMAIL_MAX || !email.is_ascii() {
        return Err(MSG_EMAIL_INVALID);
    }
    if email.chars().any(|c| {
        c.is_control()
            || c.is_whitespace()
            || is_format_char(c)
            || matches!(c, '<' | '>' | '"' | '\'' | ',' | ';' | '\\' | '(' | ')')
    }) {
        return Err(MSG_EMAIL_INVALID);
    }
    let Some((local, domain)) = email.split_once('@') else {
        return Err(MSG_EMAIL_INVALID);
    };
    if domain.contains('@')
        || local.is_empty()
        || local.len() > 64
        || local.starts_with('.')
        || local.ends_with('.')
        || local.contains("..")
    {
        return Err(MSG_EMAIL_INVALID);
    }
    if domain.is_empty()
        || domain.starts_with('.')
        || domain.ends_with('.')
        || !domain.contains('.')
    {
        return Err(MSG_EMAIL_INVALID);
    }
    let labels: Vec<&str> = domain.split('.').collect();
    if labels.iter().any(|label| {
        label.is_empty()
            || label.len() > 63
            || label.starts_with('-')
            || label.ends_with('-')
            || !label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    }) {
        return Err(MSG_EMAIL_INVALID);
    }
    let tld = labels.last().copied().unwrap_or("");
    if tld.len() < 2 || !tld.bytes().all(|b| b.is_ascii_alphabetic()) {
        return Err(MSG_EMAIL_INVALID);
    }
    Ok(email)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_names_normalize_and_validate() {
        assert_eq!(normalize_username("  Maya ").unwrap(), "maya");
        assert!(normalize_username("ab").is_err());
        assert!(normalize_username(".abc").is_err());
        assert!(normalize_username("mäya").is_err());
    }

    #[test]
    fn passwords_are_8_to_128_chars_any_unicode() {
        assert!(validate_password("1234567").is_err());
        assert!(validate_password("12345678").is_ok());
        assert!(validate_password(&"š".repeat(128)).is_ok());
        assert!(validate_password(&"š".repeat(129)).is_err());
        assert!(validate_password("spaces & unicode allowed 👍").is_ok());
    }

    #[test]
    fn display_names_reject_invisible_and_markup_chars() {
        assert_eq!(normalize_display_name("  Maya R. ").unwrap(), "Maya R.");
        assert!(normalize_display_name("").is_err());
        assert!(normalize_display_name("Maya\u{200b}").is_err());
        assert!(normalize_display_name("Maya<3").is_err());
        assert!(normalize_display_name("Maya😀").is_err());
        assert!(normalize_display_name("Mäya").is_ok());
        // Exact 15-glyph ceiling is inclusive; 16 is rejected.
        assert_eq!(
            normalize_display_name("123456789012345").unwrap(),
            "123456789012345"
        );
        assert!(normalize_display_name("1234567890123456").is_err());
        assert!(normalize_display_name(&"é".repeat(15)).is_ok());
        assert!(normalize_display_name(&"é".repeat(16)).is_err());
    }

    #[test]
    fn login_name_length_boundaries_are_exact() {
        assert!(normalize_username("ab").is_err());
        assert_eq!(normalize_username("abc").unwrap(), "abc");
        let max = "a".repeat(13);
        let fifteen = format!("a.{max}");
        assert_eq!(fifteen.len(), 15);
        assert_eq!(normalize_username(&fifteen).unwrap(), fifteen);
        assert!(normalize_username(&format!("{fifteen}b")).is_err());
        assert!(normalize_username("Maya.R_-9").is_ok());
        assert!(normalize_username("a b").is_err());
        assert!(normalize_username("a/b").is_err());
    }

    #[test]
    fn emails_normalize_and_validate() {
        assert_eq!(
            normalize_email("  Alice.Dev+1@Example.CO  ").unwrap(),
            "alice.dev+1@example.co"
        );
        assert!(normalize_email("").is_err());
        assert!(normalize_email("not-an-email").is_err());
        assert!(normalize_email("a@b@c.com").is_err());
        assert!(normalize_email("@example.com").is_err());
        assert!(normalize_email("alice@").is_err());
        assert!(normalize_email("alice@localhost").is_err());
        assert!(normalize_email("alice@-example.com").is_err());
        assert!(normalize_email("alice@example.c").is_err());
        assert!(normalize_email("alice..bob@example.com").is_err());
        assert!(normalize_email("alice\r\nbcc@example.com").is_err());
        assert!(normalize_email(&format!("{}@example.com", "a".repeat(65))).is_err());
        assert!(normalize_email(&format!("{}@example.com", "a".repeat(250))).is_err());
    }
}
