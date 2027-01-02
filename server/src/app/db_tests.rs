use super::*;
use crate::accounts::AccountRow;
use crate::persistence::{self, BanRow, ClaimRow, SPACE_ID};
use crate::session::hue_of;

fn tmpdir(tag: &str) -> PathBuf {
    tempfile::Builder::new()
        .prefix(&format!("voffice-db-{tag}-"))
        .tempdir()
        .unwrap()
        .keep()
}

fn account(user: &str) -> AccountRow {
    AccountRow {
        username: user.into(),
        display_name: user.into(),
        hue: hue_of(user),
        password_hash: "hash".into(),
        is_admin: false,
        look_version: 1,
        look_json: "{}".into(),
        created_at: 100,
        email: None,
        email_verified_at: None,
    }
}

#[test]
fn moderators_are_durable_bounded_and_revocable() {
    let dir = tmpdir("moderators");
    {
        let db = Db::open(&dir).unwrap();
        db.grant_moderator("maya", "root", 100).unwrap();
        db.grant_moderator("maya", "root", 101).unwrap();
        db.grant_moderator("bob", "root", 102).unwrap();
        let rows = db.load_moderators().unwrap();
        assert_eq!(
            rows,
            vec![
                ModeratorRow {
                    username: "bob".into(),
                    granted_at: 102,
                    granted_by: "root".into(),
                },
                ModeratorRow {
                    username: "maya".into(),
                    granted_at: 101,
                    granted_by: "root".into(),
                },
            ]
        );
        assert!(db.revoke_moderator("maya").unwrap());
        assert!(!db.revoke_moderator("maya").unwrap());
        assert!(db.grant_moderator("", "root", 1).is_err());
        assert!(db.grant_moderator(&"x".repeat(65), "root", 1).is_err());
    }
    // Re-open: grants survive restart, revocations stick.
    let db = Db::open(&dir).unwrap();
    let rows = db.load_moderators().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].username, "bob");
}

#[test]
fn migrations_and_settings_are_durable() {
    let dir = tmpdir("mig");
    let db = Db::open(&dir).unwrap();
    let mode = db
        .read(|s| async move {
            Ok(s.fetch_optional("PRAGMA journal_mode", &[])
                .await?
                .map(|row| row.text(0))
                .transpose()?
                .unwrap_or_default())
        })
        .unwrap();
    assert_eq!(mode.to_lowercase(), "wal");
    let versions: Vec<i64> = db
        .read(|s| async move {
            let rows = s
                .fetch_all(
                    "SELECT version FROM schema_migrations ORDER BY version",
                    &[],
                )
                .await?;
            rows.into_iter().map(|row| row.i64(0)).collect()
        })
        .unwrap();
    assert_eq!(
        versions,
        vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]
    );
    db.audit("root", "ban", "alice", "reason").unwrap();
    let audit = db.recent_audit(10).unwrap();
    assert_eq!(audit.len(), 1);
    assert_eq!(audit[0].action, "ban");
    assert_eq!(audit[0].target, "alice");
}

#[test]
fn migration_fourteen_supports_nullable_unique_email_and_single_use_tokens() {
    let dir = tmpdir("mig14-email");
    let db = Db::open(&dir).unwrap();
    let row = |u: &str, email: Option<&str>| crate::accounts::AccountRow {
        username: u.into(),
        display_name: u.into(),
        hue: "h".into(),
        password_hash: "phc".into(),
        is_admin: false,
        look_version: 1,
        look_json: "{}".into(),
        created_at: now_secs() as u64,
        email: email.map(str::to_string),
        email_verified_at: None,
    };
    // Multiple legacy accounts with NULL email coexist peacefully.
    assert_eq!(
        db.create_account(row("legacy1", None)).unwrap(),
        CreateOutcome::Created
    );
    assert_eq!(
        db.create_account(row("legacy2", None)).unwrap(),
        CreateOutcome::Created
    );
    assert_eq!(
        db.create_account(row("maya", Some("maya@example.co")))
            .unwrap(),
        CreateOutcome::Created
    );
    assert_eq!(
        db.create_account(row("dupe", Some("maya@example.co")))
            .unwrap(),
        CreateOutcome::EmailTaken
    );
    // Single-use verification token marks email verified and clears old reset tokens.
    let reset = db.create_reset_token("maya", "root", 900).unwrap().unwrap();
    let tok = db
        .create_email_verification_token("maya", "maya2@example.co", 3600)
        .unwrap()
        .unwrap();
    assert_eq!(
        db.pending_email_for("maya").unwrap().as_deref(),
        Some("maya2@example.co")
    );
    match db.redeem_email_verification_token(&tok.token).unwrap() {
        EmailVerifyOutcome::Verified { account, changed } => {
            assert!(changed);
            assert_eq!(account.email.as_deref(), Some("maya2@example.co"));
            assert!(account.email_verified_at.is_some());
        }
        other => panic!("expected verified, got {other:?}"),
    }
    assert!(matches!(
        db.redeem_email_verification_token(&tok.token).unwrap(),
        EmailVerifyOutcome::Invalid
    ));
    assert!(db
        .redeem_reset_token(&reset.token, "new-hash")
        .unwrap()
        .is_none());
}

#[test]
fn import_creates_backup_and_is_idempotent() {
    let dir = tmpdir("import");
    std::fs::write(
        dir.join("accounts.json"),
        r#"[{"username":"maya","displayName":"Maya","passwordHash":"phc","isAdmin":false,"createdAt":1}]"#,
    )
    .unwrap();
    std::fs::write(
        dir.join("bans.json"),
        r#"[{"name":"Old","hue":"h","bannedAt":2}]"#,
    )
    .unwrap();
    std::fs::write(dir.join("claims.json"), "[]").unwrap();
    {
        let db = Db::open(&dir).unwrap();
        let row = db.get_account("maya").unwrap().unwrap();
        assert_eq!(row.hue, hue_of("Maya"));
        assert_eq!(row.look_version, 1);
        let bans = db.load_bans().unwrap();
        assert_eq!(bans.len(), 1);
        assert_eq!(bans[0].username, "Old");
        // safety backup holds the pre-import bytes
        assert_eq!(
            std::fs::read(dir.join("pre-sqlite-backup/accounts.json")).unwrap(),
            std::fs::read(dir.join("accounts.json")).unwrap()
        );
    }
    // edits survive; a second open reuses SQLite and does not re-import JSON
    let db2 = Db::open(&dir).unwrap();
    db2.create_account(account("lee")).unwrap();
    let db3 = Db::open(&dir).unwrap();
    assert_eq!(db3.account_count().unwrap(), 2);
}

#[test]
fn foreign_space_rows_are_ignored_on_load_and_preserved_on_replace() {
    let dir = tmpdir("foreign-space");
    let db = Db::open(&dir).unwrap();
    db.write(|s| async move {
        s.execute(
            "INSERT INTO bans (space_id, username, name, hue, banned_at) VALUES ('other', 'mallory', 'Mallory', 'h', 1)",
            &[],
        )
        .await?;
        s.execute(
            "INSERT INTO claims (space_id, region_id, username, name, hue, claimed_at) VALUES ('other', 'podX', 'mallory', 'Mallory', 'h', 1)",
            &[],
        )
        .await?;
        Ok(())
    })
    .unwrap();
    assert!(db.load_bans().unwrap().is_empty());
    assert!(db.load_claims().unwrap().is_empty());
    db.replace_claims(vec![ClaimRow {
        space_id: SPACE_ID.into(),
        username: "maya".into(),
        name: "Maya".into(),
        hue: "h".into(),
        region_id: "pod1".into(),
        claimed_at: 2,
        locked: false,
    }])
    .unwrap();
    db.replace_bans(vec![BanRow {
        space_id: SPACE_ID.into(),
        username: "eve".into(),
        name: "Eve".into(),
        hue: "h".into(),
        banned_at: 3,
    }])
    .unwrap();
    assert_eq!(db.load_claims().unwrap().len(), 1);
    assert_eq!(db.load_bans().unwrap().len(), 1);
    let foreign_claims: i64 = db
        .read(|s| async move {
            Ok(
                s.fetch_optional("SELECT COUNT(*) FROM claims WHERE space_id = 'other'", &[])
                    .await?
                    .map(|row| row.i64(0))
                    .transpose()?
                    .unwrap_or(0),
            )
        })
        .unwrap();
    let foreign_bans: i64 = db
        .read(|s| async move {
            Ok(
                s.fetch_optional("SELECT COUNT(*) FROM bans WHERE space_id = 'other'", &[])
                    .await?
                    .map(|row| row.i64(0))
                    .transpose()?
                    .unwrap_or(0),
            )
        })
        .unwrap();
    assert_eq!(foreign_claims, 1, "replace only touches the current space");
    assert_eq!(foreign_bans, 1);
}

#[test]
fn corrupt_json_fails_closed() {
    let dir = tmpdir("corrupt");
    std::fs::write(dir.join("accounts.json"), "{bad").unwrap();
    assert!(matches!(Db::open(&dir), Err(StoreError::Load(_))));
}

#[test]
fn session_rows_roundtrip_and_hash_only() {
    let dir = tmpdir("sess");
    let db = Db::open(&dir).unwrap();
    let raw = "raw-session-token";
    db.insert_session(
        &hash_token(raw),
        "maya",
        "Maya",
        "hsl(1,55%,45%)",
        false,
        100,
        200,
    )
    .unwrap();
    let found = db.get_session(&hash_token(raw)).unwrap().unwrap();
    assert_eq!(found.0, "maya");
    assert!(
        db.get_session(raw).unwrap().is_none(),
        "raw token is not stored"
    );
    let hash = hash_token(raw);
    let stored = db
        .read(move |s| async move {
            let count = s
                .fetch_optional(
                    "SELECT COUNT(*) FROM sessions WHERE token_hash = ? AND token_hash = ?",
                    &[hash.clone().into(), hash.into()],
                )
                .await?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(0);
            Ok(count > 0)
        })
        .unwrap();
    assert!(stored);
    assert!(db.revoke_session(&hash_token(raw)).unwrap());
    assert!(db.get_session(&hash_token(raw)).unwrap().is_none());
}

#[test]
fn invite_lifecycle_and_atomic_signup_consume() {
    let dir = tmpdir("invites");
    let db = Db::open(&dir).unwrap();
    let now = now_secs();
    let created = db.create_invite("team", "root", now + 3600, 1).unwrap();
    assert!(db.validate_invite(&created.token).unwrap());
    let mut row = account("maya");
    row.created_at = now as u64;
    assert_eq!(
        db.create_account_with_invite(row.clone(), created.token.clone())
            .unwrap(),
        CreateOutcome::Created
    );
    assert!(
        !db.validate_invite(&created.token).unwrap(),
        "single use exhausted"
    );
    let mut row2 = account("lee");
    row2.created_at = now as u64;
    assert_eq!(
        db.create_account_with_invite(row2.clone(), created.token.clone())
            .unwrap(),
        CreateOutcome::InviteInvalid
    );
    let mut row3 = account("maya");
    row3.created_at = now as u64;
    assert_eq!(
        db.create_account_with_invite(row3, created.token.clone())
            .unwrap(),
        CreateOutcome::InviteInvalid
    );
    let row = account("may2");
    assert_eq!(
        db.create_account_with_invite(row, "nonexistent".into())
            .unwrap(),
        CreateOutcome::InviteInvalid
    );

    let unlimited = db.create_invite("team2", "root", now + 3600, 5).unwrap();
    let mut dup = account("maya");
    dup.created_at = now as u64;
    assert_eq!(
        db.create_account_with_invite(dup, unlimited.token.clone())
            .unwrap(),
        CreateOutcome::Taken
    );
    // use not consumed on taken: still 4 available
    let usage = db.invite_usage(&unlimited.id).unwrap();
    assert!(usage.is_empty());
    assert!(db.revoke_invite(&unlimited.id).unwrap());
    assert!(!db.validate_invite(&unlimited.token).unwrap());
}

#[test]
fn legacy_persistence_load_reads_sqlite_and_old_json() {
    let dir = tmpdir("persistlegacy");
    // old corrupt JSON still fail-closed through persistence:load
    let corrupt = tmpdir("persistcorrupt");
    std::fs::write(corrupt.join("bans.json"), "{not json").unwrap();
    assert!(matches!(
        persistence::load(&corrupt),
        Err(StoreError::Load(_))
    ));
    // writing bans via old helper then loading imports it
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(persistence::write_json(
        dir.clone(),
        "bans.json",
        &vec![BanRow {
            space_id: SPACE_ID.into(),
            username: "x".into(),
            name: "X".into(),
            hue: "h".into(),
            banned_at: 1,
        }],
    ))
    .unwrap();
    let s = persistence::load(&dir).unwrap();
    assert_eq!(s.bans.len(), 1);
}
fn history_row(channel: &str, room: &str, id: &str, ts: i64, text: &str) -> ChatHistoryRow {
    ChatHistoryRow {
        seq: 0,
        channel: channel.into(),
        room: room.into(),
        message_id: id.into(),
        ts,
        name: "Maya".into(),
        hue: "hsl(30,55%,45%)".into(),
        text: text.into(),
        username: "maya".into(),
        edited_ts: 0,
        attachment: None,
        reply_to: String::new(),
    }
}

#[test]
fn chat_history_paginates_with_ts_seq_cursor_and_dedupes_ids() {
    let dir = tmpdir("history-page");
    let db = Db::open(&dir).unwrap();
    let now = 1_800_000_040_000i64;
    let thread = "dm:bob:maya";
    // 25 rows, deliberately sharing timestamps in pairs to exercise the
    // seq tie-breaker: ts equals for rows 0/1, 2/3...
    for i in 0..25i64 {
        let ts = now - 40_000 + (i / 2) * 2_000;
        let ok = db
            .append_chat_history(
                history_row("dm", thread, &format!("m-{i}"), ts, &format!("msg {i}")),
                now,
            )
            .unwrap();
        assert!(ok, "row {i} inserted");
    }
    assert_eq!(db.chat_history_count("dm", thread).unwrap(), 25);
    // Duplicate stable id is ignored (retries never multiply history).
    let dup = db
        .append_chat_history(history_row("dm", thread, "m-10", now, "again"), now)
        .unwrap();
    assert!(!dup);
    assert_eq!(db.chat_history_count("dm", thread).unwrap(), 25);

    // Page 1: newest 10 (m-15..m-24), ascending, more remains.
    let p1 = db
        .load_chat_history(ChatHistoryQuery {
            channel: "dm".into(),
            room: thread.into(),
            before_ts: 0,
            before_seq: 0,
            limit: 10,
            now_ms: now,
        })
        .unwrap();
    let ids = |page: &ChatHistoryPage| {
        page.items
            .iter()
            .map(|r| r.message_id.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(
        ids(&p1),
        (15..25).map(|i| format!("m-{i}")).collect::<Vec<_>>()
    );
    assert!(p1.has_more);
    assert!(p1.next_before_ts > 0 && p1.next_before_seq > 0);
    // Page 2 via cursor: m-5..m-14, ascending.
    let p2 = db
        .load_chat_history(ChatHistoryQuery {
            channel: "dm".into(),
            room: thread.into(),
            before_ts: p1.next_before_ts as i64,
            before_seq: p1.next_before_seq as i64,
            limit: 10,
            now_ms: now,
        })
        .unwrap();
    assert_eq!(
        ids(&p2),
        (5..15).map(|i| format!("m-{i}")).collect::<Vec<_>>()
    );
    assert!(p2.has_more);
    // Page 3: oldest 5, no more cursor.
    let p3 = db
        .load_chat_history(ChatHistoryQuery {
            channel: "dm".into(),
            room: thread.into(),
            before_ts: p2.next_before_ts as i64,
            before_seq: p2.next_before_seq as i64,
            limit: 10,
            now_ms: now,
        })
        .unwrap();
    assert_eq!(
        ids(&p3),
        (0..5).map(|i| format!("m-{i}")).collect::<Vec<_>>()
    );
    assert!(!p3.has_more);
    assert_eq!((p3.next_before_ts, p3.next_before_seq), (0, 0));
}

#[test]
fn chat_history_enforces_retention_and_per_channel_row_caps() {
    let dir = tmpdir("history-caps");
    let db = Db::open(&dir).unwrap();
    let now = 1_800_000_100_000i64;
    let thread = "dm:bob:maya";
    let old_ts = now - CHAT_HISTORY_RETENTION_MS - 1;
    // Persisted before its clock advanced (as at its original insert).
    assert!(db
        .append_chat_history(history_row("dm", thread, "old", old_ts, "old"), old_ts)
        .unwrap());
    // Reads use the wall-clock retention cutoff, even before the next write.
    let visible = db
        .load_chat_history(ChatHistoryQuery {
            channel: "dm".into(),
            room: thread.into(),
            before_ts: 0,
            before_seq: 0,
            limit: 10,
            now_ms: now,
        })
        .unwrap();
    assert!(visible.items.is_empty(), "expired rows are filtered");
    assert_eq!(db.chat_history_count("dm", thread).unwrap(), 1);
    // Next append prunes the expired row physically.
    assert!(db
        .append_chat_history(history_row("dm", thread, "new", now, "new"), now)
        .unwrap());
    assert_eq!(db.chat_history_count("dm", thread).unwrap(), 1);

    // Per-channel cap keeps the newest 300 rows in this DM thread.
    for i in 0..(CHAT_HISTORY_MAX_PER_CHANNEL + 12) {
        let ts = now + i * 10;
        assert!(db
            .append_chat_history(
                history_row("dm", thread, &format!("r-{i}"), ts, &format!("r{i}")),
                ts,
            )
            .unwrap());
    }
    assert_eq!(
        db.chat_history_count("dm", thread).unwrap() as i64,
        CHAT_HISTORY_MAX_PER_CHANNEL
    );
    let mut before_ts = 0i64;
    let mut before_seq = 0i64;
    let mut all_ids: Vec<String> = Vec::new();
    loop {
        let page = db
            .load_chat_history(ChatHistoryQuery {
                channel: "dm".into(),
                room: thread.into(),
                before_ts,
                before_seq,
                limit: 100,
                now_ms: now + 10_000,
            })
            .unwrap();
        all_ids.extend(page.items.iter().map(|r| r.message_id.clone()));
        if !page.has_more {
            break;
        }
        before_ts = page.next_before_ts as i64;
        before_seq = page.next_before_seq as i64;
    }
    assert_eq!(all_ids.len() as i64, CHAT_HISTORY_MAX_PER_CHANNEL);
    assert!(
        all_ids.contains(&"r-12".to_string()),
        "oldest retained row present"
    );
    assert!(
        !all_ids.contains(&"r-11".to_string()),
        "rows past the cap were pruned"
    );
    assert!(all_ids.contains(&format!("r-{}", CHAT_HISTORY_MAX_PER_CHANNEL + 11)));
    // Static guards: Everyone/Nearby/Region, invalid DM keys, and oversized
    // text are refused without reaching SQLite.
    assert!(!db
        .append_chat_history(history_row("everyone", "", "e0", now, "x"), now)
        .unwrap());
    assert!(!db
        .append_chat_history(history_row("nearby", "", "n1", now, "x"), now)
        .unwrap());
    assert!(!db
        .append_chat_history(history_row("region", "pod1", "r0", now, "x"), now)
        .unwrap());
    assert!(!db
        .append_chat_history(
            history_row(
                "dm",
                thread,
                "big",
                now,
                &"x".repeat(CHAT_HISTORY_MAX_TEXT_BYTES + 1)
            ),
            now
        )
        .unwrap());
    assert!(!db
        .append_chat_history(history_row("dm", "bad-key", "e1", now, "x"), now)
        .unwrap());
}

#[test]
fn chat_history_global_cap_and_prune_keep_newest_rows() {
    let dir = tmpdir("history-total");
    let db = Db::open(&dir).unwrap();
    let now = 1_800_000_200_000i64;
    let total = CHAT_HISTORY_MAX_TOTAL + 15;
    db.write(move |session| async move {
        for i in 0..total {
            session
                .execute(
                    "INSERT INTO chat_history
                       (space_id, channel, room_id, message_id, ts, name, hue, text)
                     VALUES (?, 'dm', 'dm:bob:maya', ?, ?, ?, ?, ?)",
                    &[
                        SPACE_ID.into(),
                        format!("bulk-{i}").into(),
                        (now - total * 10 + i * 10).into(),
                        "Maya".into(),
                        "h".into(),
                        format!("m{i}").into(),
                    ],
                )
                .await?;
        }
        Ok(())
    })
    .unwrap();
    let pruned = db.prune_chat_history(now).unwrap();
    assert_eq!(pruned, 15, "global cap deletes the oldest overflow");
    let (count, oldest) = db
        .read(|session| async move {
            let count = session
                .fetch_optional("SELECT COUNT(*) FROM chat_history", &[])
                .await?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(0);
            let oldest = session
                .fetch_optional(
                    "SELECT message_id FROM chat_history ORDER BY ts ASC, id ASC LIMIT 1",
                    &[],
                )
                .await?
                .map(|row| row.text(0))
                .transpose()?
                .unwrap_or_default();
            Ok((count, oldest))
        })
        .unwrap();
    assert_eq!(count, CHAT_HISTORY_MAX_TOTAL);
    // Oldest surviving row is bulk-15 (the 15 oldest were pruned).
    assert_eq!(oldest, "bulk-15");
}

#[test]
fn chat_polish_ownership_reactions_search_and_attachment_bounds() {
    let dir = tmpdir("chat-polish");
    let db = Db::open(&dir).unwrap();
    let now = 7702000i64;
    let old = 4000000i64;
    let thread = "dm:bob:maya";

    // Store + validate attachment ownership and orphan expiry.
    let img = db
        .store_attachment("maya", "image/png", 640, 480, &[11, 22, 33], now)
        .unwrap()
        .expect("stored");
    assert!(db
        .validate_attachment(&img.id, "maya", now)
        .unwrap()
        .is_some());
    assert!(db
        .validate_attachment(&img.id, "bob", now)
        .unwrap()
        .is_none());
    let stale = db
        .store_attachment("maya", "image/webp", 32, 32, &[44, 55], old)
        .unwrap()
        .expect("stored old");
    assert!(db
        .validate_attachment(&stale.id, "maya", now)
        .unwrap()
        .is_none());
    // Next store sweeps the stale orphan.
    let _clean = db
        .store_attachment("maya", "image/jpeg", 32, 32, &[66], now)
        .unwrap()
        .expect("stored");
    assert!(db.get_attachment(&stale.id).unwrap().is_none());

    assert!(db
        .ensure_dm_thread(thread, &["bob".into(), "maya".into()], "maya", now)
        .unwrap());
    // Outsider cannot hijack an existing group DM thread key.
    assert!(db
        .ensure_dm_thread("group:g1", &["alice".into(), "bob".into()], "alice", now)
        .unwrap());
    assert!(!db
        .ensure_dm_thread(
            "group:g1",
            &["alice".into(), "bob".into(), "eve".into()],
            "eve",
            now
        )
        .unwrap());
    assert!(!db.is_dm_thread_member("group:g1", "eve").unwrap());
    assert!(db.is_dm_thread_member("group:g1", "alice").unwrap());

    let mut row = history_row("dm", thread, "m-title", 7000, "hello 100% _world");
    row.attachment = Some(img.clone());
    row.reply_to = "m-root".into();
    assert!(db.append_chat_history(row.clone(), now).unwrap());
    assert!(
        !db.append_chat_history(row.clone(), now).unwrap(),
        "duplicate id rejected"
    );
    // The same unbound attachment cannot be bound to another note.
    let mut row2 = history_row("dm", thread, "m-two", 7001, "second");
    row2.username = "bob".into();
    row2.attachment = Some(img.clone());
    assert!(!db.append_chat_history(row2, now).unwrap());

    let loaded = db
        .load_chat_history(ChatHistoryQuery {
            channel: "dm".into(),
            room: thread.into(),
            before_ts: 0,
            before_seq: 0,
            limit: 10,
            now_ms: now,
        })
        .unwrap();
    assert_eq!(loaded.items.len(), 1);
    assert_eq!(loaded.items[0].attachment.as_ref().unwrap().id, img.id);
    assert_eq!(loaded.items[0].username, "maya");
    assert_eq!(loaded.items[0].reply_to, "m-root");

    let threads = db.list_dm_threads("maya", now).unwrap();
    assert_eq!(threads.len(), 1);
    assert_eq!(threads[0].thread_key, thread);
    assert!(threads[0].last_has_attachment);

    // Ownership-enforced edit/delete.
    assert!(!db
        .update_chat_history_text("dm", thread, "m-title", "bob", "nope", 7100)
        .unwrap());
    assert!(db
        .update_chat_history_text("dm", thread, "m-title", "maya", "edited 100%", 7100)
        .unwrap());
    let found = db.find_chat_history_messages("m-title").unwrap();
    assert_eq!(found[0].text, "edited 100%");
    assert_eq!(found[0].edited_ts, 7100);

    // Reactions: unique per username + emoji, counts + personalized mine.
    assert_eq!(
        db.add_chat_reaction("dm", thread, "m-title", "👍", "maya", "Maya", "h", 7200)
            .unwrap(),
        Some(1)
    );
    assert_eq!(
        db.add_chat_reaction("dm", thread, "m-title", "👍", "maya", "Maya", "h", 7201)
            .unwrap(),
        Some(1),
        "duplicate add idempotent"
    );
    assert_eq!(
        db.add_chat_reaction("dm", thread, "m-title", "👍", "bob", "Bob", "h", 7202)
            .unwrap(),
        Some(2)
    );
    let rs = db
        .load_chat_reactions("dm", thread, &["m-title".into()], "bob")
        .unwrap();
    let list = rs.get("m-title").unwrap();
    assert_eq!((list[0].count, list[0].mine), (2, true));
    assert_eq!(
        db.remove_chat_reaction("dm", thread, "m-title", "👍", "bob")
            .unwrap(),
        1
    );
    assert_eq!(
        db.add_chat_reaction("dm", thread, "missing", "👍", "bob", "Bob", "h", 7203)
            .unwrap(),
        None
    );

    // Search escapes LIKE wildcards and honors truncation.
    let mut second = history_row("dm", thread, "m-second", 7002, "another 100% note");
    second.username = "maya".into();
    assert!(db.append_chat_history(second, now).unwrap());
    let hits = db
        .search_chat_history("dm", thread, "100%", 10, now)
        .unwrap();
    assert_eq!(hits.items.len(), 2);
    let one = db
        .search_chat_history("dm", thread, "100%", 1, now)
        .unwrap();
    assert!(one.truncated);
    let none = db
        .search_chat_history("dm", thread, "hello_w", 10, now)
        .unwrap();
    assert!(none.items.is_empty(), "underscore/percent stay literal");

    // Delete requires the author, removes reactions + bound attachment.
    assert!(!db
        .delete_chat_history_message("dm", thread, "m-title", "bob")
        .unwrap());
    assert!(db
        .delete_chat_history_message("dm", thread, "m-title", "maya")
        .unwrap());
    assert!(db.get_attachment(&img.id).unwrap().is_none());
    assert!(!db
        .load_chat_reactions("dm", thread, &["m-title".into()], "maya")
        .unwrap()
        .contains_key("m-title"));

    // Region & Everyone rows are never durable.
    assert!(!db
        .append_chat_history(
            history_row("region", "pod8", "m-room", 7003, "room note"),
            now
        )
        .unwrap());
    assert!(!db
        .append_chat_history(
            history_row("everyone", "", "m-world", 7004, "world note"),
            now
        )
        .unwrap());
    assert_eq!(db.chat_history_count("region", "pod8").unwrap(), 0);
}

#[test]
fn migration_six_and_eight_purge_legacy_region_and_everyone_history() {
    let dir = tmpdir("mig6-region-purge");
    {
        // Build a real pre-v6 DB (migrations 1..=5), insert legacy rows, then
        // let Db:open apply migrations 6, 7, 8 and 9 cleanly.
        let db = Db::open_at_migration_for_test(&dir, 5).unwrap();
        db.write(|session| async move {
            session
                .execute(
                    "INSERT INTO chat_history
                       (space_id, channel, room_id, message_id, ts, name, hue, text)
                     VALUES (?, 'region', 'pod1', 'legacy-r', 1, 'Maya', 'h', 'secret')",
                    &[SPACE_ID.into()],
                )
                .await?;
            session
                .execute(
                    "INSERT INTO chat_history
                       (space_id, channel, room_id, message_id, ts, name, hue, text)
                     VALUES (?, 'everyone', '', 'legacy-e', 2, 'Maya', 'h', 'open')",
                    &[SPACE_ID.into()],
                )
                .await?;
            session
                .execute(
                    "INSERT INTO chat_reactions
                       (space_id, channel, room_id, message_id, emoji, username, name, hue, ts)
                     VALUES (?, 'region', 'pod1', 'legacy-r', '👍', 'maya', 'Maya', 'h', 3)",
                    &[SPACE_ID.into()],
                )
                .await?;
            session
                .execute(
                    "INSERT INTO chat_reactions
                       (space_id, channel, room_id, message_id, emoji, username, name, hue, ts)
                     VALUES (?, 'everyone', '', 'legacy-e', '👍', 'maya', 'Maya', 'h', 4)",
                    &[SPACE_ID.into()],
                )
                .await?;
            for (id, msg) in [("att-r", "legacy-r"), ("att-e", "legacy-e")] {
                session
                    .execute(
                        "INSERT INTO attachments
                           (id, space_id, owner_username, mime, width, height, size, bytes, created_at, message_id)
                         VALUES (?, ?, 'maya', 'image/png', 1, 1, 1, ?, 5, ?)",
                        &[
                            id.into(),
                            SPACE_ID.into(),
                            vec![0u8].into(),
                            msg.into(),
                        ],
                    )
                    .await?;
            }
            Ok(())
        })
        .unwrap();
    }
    let db = Db::open(&dir).unwrap();
    assert_eq!(db.chat_history_count("everyone", "").unwrap(), 0);
    assert_eq!(db.chat_history_count("region", "pod1").unwrap(), 0);
    let reactions = db
        .read(|session| async move {
            Ok(session
                .fetch_optional(
                    "SELECT COUNT(*) FROM chat_reactions WHERE channel IN ('region', 'everyone')",
                    &[],
                )
                .await?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(0))
        })
        .unwrap();
    assert_eq!(reactions, 0);
    assert!(db.get_attachment("att-r").unwrap().is_none());
    assert!(db.get_attachment("att-e").unwrap().is_none());
}

#[test]
fn maps_table_roundtrips_active_map_and_rejects_duplicates_by_id() {
    let dir = tmpdir("maps-table");
    let db = Db::open(&dir).unwrap();
    assert!(db.load_active_map().unwrap().is_none());
    assert!(db.load_map_revision("default", 1).unwrap().is_none());

    let mut row = MapRow {
        map_id: "default".into(),
        revision: 1,
        name: "vOffice".into(),
        profile: "custom".into(),
        spec_json: r#"{"schema":"voffice-layout/3"}"#.into(),
        map_doc_json: r#"{"size":{"w":10,"h":10}}"#.into(),
        fixtures_json: r#"{"schema":"voffice-layout-fixtures/3"}"#.into(),
        is_active: true,
        updated_at: 100,
        updated_by: "root".into(),
    };
    db.save_active_map(&row).unwrap();
    let loaded = db.load_active_map().unwrap().unwrap();
    assert_eq!(loaded, row);
    assert_eq!(
        db.load_active_map_meta().unwrap(),
        Some(("default".to_string(), 1))
    );
    assert_eq!(db.load_map_revision("default", 1).unwrap().unwrap(), row);
    assert_eq!(db.list_maps().unwrap(), vec![row.clone()]);

    // Publishing a new revision for the single active map replaces the row
    // atomically (PK space_id,map_id) and bumps metadata.
    row.revision = 2;
    row.name = "Studio Annex".into();
    row.updated_at = 200;
    db.save_active_map(&row).unwrap();
    let loaded = db.load_active_map().unwrap().unwrap();
    assert_eq!(loaded.revision, 2);
    assert_eq!(
        db.load_active_map_meta().unwrap(),
        Some(("default".to_string(), 2))
    );
    assert_eq!(loaded.name, "Studio Annex");
    assert_eq!(db.list_maps().unwrap().len(), 1);

    // Re-opening the store keeps the active custom revision.
    let reopened = Db::open(&dir).unwrap();
    let loaded = reopened.load_active_map().unwrap().unwrap();
    assert_eq!(loaded.revision, 2);
    assert_eq!(loaded.profile, "custom");
    assert_eq!(loaded.fixtures_json, row.fixtures_json);
}

#[test]
fn attachments_live_on_disk_deduplicate_and_unlink_on_delete() {
    let dir = tmpdir("disk-attachments");
    let db = Db::open(&dir).unwrap();
    let now = 1_800_000_500_000i64;
    let payload = b"fake-png-bytes-for-dedup-test".to_vec();

    let a1 = db
        .store_attachment("alice", "image/png", 10, 10, &payload, now)
        .unwrap()
        .unwrap();
    let a2 = db
        .store_attachment("bob", "image/png", 10, 10, &payload, now)
        .unwrap()
        .unwrap();

    // The database keeps metadata + sha256 only (bytes blob is empty).
    let (blob_len, sha): (i64, String) = db
        .read({
            let id = a1.id.clone();
            move |session| async move {
                let row = session
                    .fetch_optional(
                        "SELECT bytes, sha256 FROM attachments WHERE id = ?",
                        &[id.into()],
                    )
                    .await?
                    .expect("attachment row");
                Ok((row.bytes(0)?.len() as i64, row.text(1)?))
            }
        })
        .unwrap();
    assert_eq!(blob_len, 0);
    assert_eq!(sha.len(), 64);
    let disk_path = attachment_dir(&dir).join(&sha);
    assert!(disk_path.is_file());
    assert_eq!(db.get_attachment(&a1.id).unwrap().unwrap().bytes, payload);

    // Bind both to DM messages; deleting one keeps the shared disk file alive.
    db.append_chat_history(
        ChatHistoryRow {
            seq: 0,
            channel: "dm".into(),
            room: "dm:alice:bob".into(),
            message_id: "dm-a1".into(),
            ts: now,
            name: "Alice".into(),
            hue: "h".into(),
            text: "".into(),
            username: "alice".into(),
            edited_ts: 0,
            attachment: Some(a1.clone()),
            reply_to: String::new(),
        },
        now,
    )
    .unwrap();
    db.append_chat_history(
        ChatHistoryRow {
            seq: 0,
            channel: "dm".into(),
            room: "dm:alice:bob".into(),
            message_id: "dm-a2".into(),
            ts: now + 1,
            name: "Bob".into(),
            hue: "h".into(),
            text: "".into(),
            username: "bob".into(),
            edited_ts: 0,
            attachment: Some(a2.clone()),
            reply_to: String::new(),
        },
        now + 1,
    )
    .unwrap();

    assert!(db
        .delete_chat_history_message("dm", "dm:alice:bob", "dm-a1", "alice")
        .unwrap());
    assert!(disk_path.is_file(), "shared blob stays while refcount > 0");
    assert_eq!(db.get_attachment(&a2.id).unwrap().unwrap().bytes, payload);

    assert!(db
        .delete_chat_history_message("dm", "dm:alice:bob", "dm-a2", "bob")
        .unwrap());
    assert!(!disk_path.exists(), "blob unlinked once refcount hits 0");
}

#[test]
fn explicit_sqlite_url_opens_with_0600_file_permissions() {
    let dir = tmpdir("explicit-uri");
    let db_path = dir.join("custom-voffice.sqlite3");
    let settings = DatabaseSettings::new(
        DatabaseBackend::Sqlite,
        Some(format!("sqlite://{}", db_path.display())),
    );
    let db = Db::open_from_settings(&dir, DbConfig::default(), &settings).unwrap();
    assert_eq!(db.backend(), DatabaseBackend::Sqlite);
    db.create_account(account("uri")).unwrap();
    assert_eq!(db.account_count().unwrap(), 1);
    assert!(db_path.is_file());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&db_path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }
}

#[test]
fn read_pool_serves_concurrent_reads_and_sees_committed_writes() {
    let dir = tmpdir("read-pool");
    let db = Db::open_with_config(
        &dir,
        DbConfig {
            read_pool_size: 4,
            ..DbConfig::default()
        },
    )
    .unwrap();
    db.create_account(AccountRow {
        username: "alice".into(),
        display_name: "Alice".into(),
        hue: "h".into(),
        password_hash: "hash".into(),
        is_admin: false,
        look_version: 1,
        look_json: "{}".into(),
        created_at: 1,
        email: None,
        email_verified_at: None,
    })
    .unwrap();
    let handles: Vec<_> = (0..8)
        .map(|_| {
            let db = db.clone();
            std::thread::spawn(move || {
                let row = db.get_account("alice").unwrap().unwrap();
                assert_eq!(row.display_name, "Alice");
            })
        })
        .collect();
    for h in handles {
        h.join().unwrap();
    }
}

#[test]
fn failed_write_transaction_rolls_back_and_connection_recovers() {
    let dir = tmpdir("tx-rollback");
    let db = Db::open(&dir).unwrap();
    // First statement succeeds, second hits a primary-key constraint inside
    // the same transaction. The wrapper must roll back the first insert.
    let failed = db.write(|session| async move {
        session
            .execute(
                "INSERT INTO meta (key, value) VALUES ('tx-rollback', 'first')",
                &[],
            )
            .await?;
        session
            .execute(
                "INSERT INTO meta (key, value) VALUES ('tx-rollback', 'second')",
                &[],
            )
            .await?;
        Ok(())
    });
    assert!(failed.is_err());
    let leftover = db
        .read(|session| async move {
            session
                .fetch_optional("SELECT value FROM meta WHERE key = 'tx-rollback'", &[])
                .await?
                .map(|row| row.text(0))
                .transpose()
        })
        .unwrap();
    assert_eq!(
        leftover, None,
        "failed transaction must not commit partial writes"
    );

    // The writer connection must remain usable for subsequent transactions.
    db.write(|session| async move {
        session
            .execute(
                "INSERT INTO meta (key, value) VALUES ('tx-rollback-ok', 'yes')",
                &[],
            )
            .await?;
        Ok(())
    })
    .unwrap();
    let committed = db
        .read(|session| async move {
            session
                .fetch_optional("SELECT value FROM meta WHERE key = 'tx-rollback-ok'", &[])
                .await?
                .map(|row| row.text(0))
                .transpose()
        })
        .unwrap();
    assert_eq!(committed.as_deref(), Some("yes"));
}

#[test]
fn attachment_identity_is_scoped_by_owning_chat_row_not_message_id() {
    let dir = tmpdir("att-cross-room");
    let db = Db::open(&dir).unwrap();
    let now = 1_800_031_045_071i64;
    let p1 = b"cross-room-image-one".to_vec();
    let p2 = b"cross-room-image-two".to_vec();
    let p3 = b"cross-room-image-three".to_vec();
    let sha = |bytes: &[u8]| -> String {
        use sha2::{Digest, Sha256};
        Sha256::digest(bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    };

    let att1 = db
        .store_attachment("alice", "image/png", 10, 10, &p1, now)
        .unwrap()
        .unwrap();
    let att2 = db
        .store_attachment("alice", "image/jpeg", 12, 12, &p2, now)
        .unwrap()
        .unwrap();
    let att3 = db
        .store_attachment("alice", "image/webp", 14, 14, &p3, now)
        .unwrap()
        .unwrap();

    // Message ids are unique per thread, not globally: bind the same id in
    // two different DM rooms.
    let mut r1 = history_row("dm", "dm:alice:bob", "dup-msg", now, "one");
    r1.username = "alice".into();
    r1.name = "Alice".into();
    r1.attachment = Some(att1.clone());
    assert!(db.append_chat_history(r1, now + 10).unwrap());

    let mut r2 = history_row("dm", "dm:alice:cara", "dup-msg", now + 1, "two");
    r2.username = "alice".into();
    r2.attachment = Some(att2.clone());
    assert!(db.append_chat_history(r2, now + 20).unwrap());

    let access1 = db.attachment_access(&att1.id).unwrap().unwrap();
    assert_eq!(access1.channel, "dm");
    assert_eq!(access1.room_id, "dm:alice:bob");
    let access2 = db.attachment_access(&att2.id).unwrap().unwrap();
    assert_eq!(access2.channel, "dm");
    assert_eq!(access2.room_id, "dm:alice:cara");

    // Deleting the duplicate message id from room 1 must remove only the
    // attachment owned by that chat row.
    assert!(db
        .delete_chat_history_message("dm", "dm:alice:bob", "dup-msg", "alice")
        .unwrap());
    assert!(db.get_attachment(&att1.id).unwrap().is_none());
    assert_eq!(
        db.get_attachment(&att2.id).unwrap().unwrap().bytes,
        p2,
        "other room's identically named message keeps its attachment"
    );
    assert!(db.attachment_access(&att2.id).unwrap().is_some());
    assert_eq!(db.chat_history_count("dm", "dm:alice:bob").unwrap(), 0);
    assert_eq!(db.chat_history_count("dm", "dm:alice:cara").unwrap(), 1);

    // Sweeps that find orphaned attachments must also scope by attachment_id.
    let mut r3 = history_row("dm", "dm:alice:dave", "msg-3", now + 2, "three");
    r3.username = "alice".into();
    r3.attachment = Some(att3.clone());
    assert!(db.append_chat_history(r3, now + 30).unwrap());
    db.test_execute_sql("DELETE FROM chat_history WHERE room_id = 'dm:alice:dave'")
        .unwrap();
    db.prune_chat_history(now + 31).unwrap();
    assert!(db.get_attachment(&att3.id).unwrap().is_none());
    assert!(!attachment_dir(&dir).join(sha(&p3)).exists());
    assert_eq!(
        db.get_attachment(&att2.id).unwrap().unwrap().bytes,
        p2,
        "orphan sweep cannot remove another room's attachment"
    );
}

#[test]
fn pre_v9_blob_fallback_and_missing_sha_file_fail_closed() {
    let dir = tmpdir("att-legacy");
    let db = Db::open(&dir).unwrap();
    let sha_missing = "a".repeat(64);
    let sha_missing_for_sql = sha_missing.clone();
    db.write(move |session| async move {
        session
            .execute(
                "INSERT INTO attachments
                   (id, space_id, owner_username, mime, width, height, size, bytes, created_at, message_id, sha256)
                 VALUES ('legacy-blob', ?, 'alice', 'image/png', 1, 1, 3, ?, 10, 'legacy-msg', '')",
                &[SPACE_ID.into(), vec![1u8, 2, 3].into()],
            )
            .await?;
        session
            .execute(
                "INSERT INTO attachments
                   (id, space_id, owner_username, mime, width, height, size, bytes, created_at, message_id, sha256)
                 VALUES ('missing-file', ?, 'alice', 'image/png', 1, 1, 4, ?, 10, '', ?)",
                &[
                    SPACE_ID.into(),
                    vec![9u8, 9, 9, 9].into(),
                    sha_missing_for_sql.into(),
                ],
            )
            .await?;
        Ok(())
    })
    .unwrap();
    assert_eq!(
        db.get_attachment("legacy-blob").unwrap().unwrap().bytes,
        vec![1, 2, 3],
        "pre-v9 rows with inline BLOB bytes still serve"
    );
    assert!(
        db.get_attachment("missing-file").unwrap().is_none(),
        "content-addressed rows must not fall back to stale blob bytes"
    );
}

#[test]
fn booking_lookup_has_no_sweep_side_effect() {
    let dir = tmpdir("booking-find");
    let db = Db::open(&dir).unwrap();
    let now = 1_037_076_084_094i64;
    let stale = db
        .create_booking("desk-1", "bob", now - 1200, now - 600, "bob")
        .unwrap();
    assert_eq!(stale, CreateBookingOutcome::Created);
    let stale_id = db
        .find_confirmed_booking("desk-1", "bob", now - 1200, now - 600)
        .unwrap()
        .expect("stale row visible before sweep")
        .id;

    db.create_booking("desk-2", "maya", now + 3600, now + 7200, "maya")
        .unwrap();
    let found = db
        .find_confirmed_booking("desk-2", "maya", now + 3600, now + 7200)
        .unwrap()
        .expect("find returns created booking");
    assert_eq!(found.target_id, "desk-2");
    let stale_after = db.get_booking(&stale_id).unwrap().unwrap();
    assert_eq!(
        stale_after.status, "confirmed",
        "find_confirmed_booking must not sweep unrelated bookings"
    );

    // Contrast: list_active_bookings intentionally performs the read sweep.
    db.list_active_bookings(now, 300, &[]).unwrap();
    let swept = db.get_booking(&stale_id).unwrap().unwrap();
    assert_ne!(swept.status, "confirmed");
}

#[test]
fn guest_pass_scope_is_strict_for_malformed_expired_and_revoked_passes() {
    let dir = tmpdir("guest-scope");
    let db = Db::open(&dir).unwrap();
    let now = now_secs();
    let pass = db
        .create_guest_pass("Guest", "root", now + 1800, 2, &["pod1".to_string()])
        .unwrap();
    assert_eq!(
        db.guest_pass_scope(&pass.id).unwrap(),
        Some(vec!["pod1".to_string()])
    );
    let guest = db
        .redeem_guest_pass(&pass.token, "Guest", "hsl(1,55%,45%)")
        .unwrap()
        .unwrap();
    assert!(
        !guest.username.contains(&guest.session_id),
        "public guest handle must not embed the bearer session id"
    );
    let guest_prefix = format!("guest:{}:", pass.id);
    let nonce = guest.username.strip_prefix(&guest_prefix).unwrap();
    assert_eq!(nonce.len(), 16, "guest nonce uses 16 hex chars");
    assert!(nonce.chars().all(|c| c.is_ascii_hexdigit()));
    assert!(!guest.session_id.starts_with(nonce));

    // Malformed scope JSON must be an error (fail closed), not an empty scope.
    let pass_id = pass.id.clone();
    db.write(move |session| async move {
        session
            .execute(
                "UPDATE invites SET allowed_region_ids = ? WHERE id = ?",
                &["not-json".into(), pass_id.into()],
            )
            .await?;
        Ok(())
    })
    .unwrap();
    assert!(db.guest_pass_scope(&pass.id).is_err());

    // Redemption also fails closed and rolls back its session insert/use.
    let pass2 = db
        .create_guest_pass("Guest", "root", now + 1800, 1, &[])
        .unwrap();
    let pass2_id = pass2.id.clone();
    db.write(move |session| async move {
        session
            .execute(
                "UPDATE invites SET allowed_region_ids = ? WHERE id = ?",
                &["{broken".into(), pass2_id.into()],
            )
            .await?;
        Ok(())
    })
    .unwrap();
    assert!(db.redeem_guest_pass(&pass2.token, "Guest", "h").is_err());
    assert_eq!(db.invite_usage(&pass2.id).unwrap().len(), 0);

    // Revoked and expired passes yield None (not unrestricted/empty scope).
    assert!(db.revoke_invite(&pass.id).unwrap());
    assert_eq!(db.guest_pass_scope(&pass.id).unwrap(), None);
    let pass3 = db
        .create_guest_pass("Guest", "root", now + 1800, 1, &[])
        .unwrap();
    let pass3_id = pass3.id.clone();
    db.write(move |session| async move {
        session
            .execute(
                "UPDATE invites SET expires_at = ? WHERE id = ?",
                &[now.saturating_sub(1).into(), pass3_id.into()],
            )
            .await?;
        Ok(())
    })
    .unwrap();
    assert_eq!(db.guest_pass_scope(&pass3.id).unwrap(), None);
}

#[test]
fn legacy_region_purge_does_not_delete_cross_room_attachment_with_same_message_id() {
    let dir = tmpdir("mig-cross-room");
    {
        let db = Db::open_at_migration_for_test(&dir, 5).unwrap();
        // v5 schema predates sha256 message sweep; two rooms share message id
        // "dup" but bind distinct attachment rows through attachment_id.
        db.write(|session| async move {
            for (room, channel, att) in [
                ("pod1", "region", "att-region"),
                ("dm:alice:bob", "dm", "att-dm"),
            ] {
                session
                    .execute(
                        "INSERT INTO chat_history
                           (space_id, channel, room_id, message_id, ts, name, hue, text,
                            username, edited_ts, attachment_id)
                         VALUES (?, ?, ?, 'dup', 10, 'Alice', 'h', 'hi', 'alice', 0, ?)",
                        &[SPACE_ID.into(), channel.into(), room.into(), att.into()],
                    )
                    .await?;
                session
                    .execute(
                        "INSERT INTO attachments
                           (id, space_id, owner_username, mime, width, height, size, bytes, created_at, message_id)
                         VALUES (?, ?, 'alice', 'image/png', 1, 1, 1, ?, 10, 'dup')",
                        &[att.into(), SPACE_ID.into(), vec![0u8].into()],
                    )
                    .await?;
            }
            Ok(())
        })
        .unwrap();
    }
    let db = Db::open(&dir).unwrap();
    assert!(db.get_attachment("att-region").unwrap().is_none());
    assert!(
        db.get_attachment("att-dm").unwrap().is_some(),
        "migration v6 must preserve a DM attachment sharing the legacy message id"
    );
    assert_eq!(db.chat_history_count("region", "pod1").unwrap(), 0);
    assert_eq!(db.chat_history_count("dm", "dm:alice:bob").unwrap(), 1);
}

#[test]
fn sqlite_pragmas_apply_to_read_pool_and_write_pool() {
    let dir = tmpdir("sqlite-pragmas");
    let db = Db::open(&dir).unwrap();
    let read_busy: i64 = db
        .read(|session| async move {
            Ok(session
                .fetch_optional("PRAGMA busy_timeout", &[])
                .await?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(0))
        })
        .unwrap();
    assert_eq!(read_busy, 10_000);
    let (journal, sync): (String, i64) = db
        .write(|session| async move {
            let journal = session
                .fetch_optional("PRAGMA journal_mode", &[])
                .await?
                .map(|row| row.text(0))
                .transpose()?
                .unwrap_or_default();
            let sync = session
                .fetch_optional("PRAGMA synchronous", &[])
                .await?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(-1);
            Ok((journal, sync))
        })
        .unwrap();
    assert_eq!(journal.to_ascii_lowercase(), "wal");
    assert_eq!(sync, 1, "synchronous=NORMAL");
}

#[test]
fn import_runs_when_unrelated_meta_row_exists() {
    let dir = tmpdir("import-marker-key");
    {
        let db = Db::open(&dir).unwrap();
        db.write(|session| async move {
            session
                .execute("DELETE FROM meta WHERE key = 'json_imported'", &[])
                .await?;
            session
                .execute(
                    "INSERT INTO meta (key, value) VALUES ('unrelated', '1')",
                    &[],
                )
                .await?;
            Ok(())
        })
        .unwrap();
    }
    std::fs::write(
        dir.join("accounts.json"),
        r#"[{"username":"maya","displayName":"Maya","passwordHash":"phc","isAdmin":false,"createdAt":1}]"#,
    )
    .unwrap();
    std::fs::write(dir.join("bans.json"), "[]").unwrap();
    std::fs::write(dir.join("claims.json"), "[]").unwrap();
    let db = Db::open(&dir).unwrap();
    assert_eq!(
        db.get_account("maya").unwrap().unwrap().display_name,
        "Maya"
    );
    let marked = db
        .read(|session| async move {
            session
                .fetch_optional("SELECT value FROM meta WHERE key = 'json_imported'", &[])
                .await?
                .map(|row| row.text(0))
                .transpose()
        })
        .unwrap();
    assert!(marked.is_some());
}

#[test]
fn legacy_everyone_purge_preserves_cross_channel_attachment() {
    let dir = tmpdir("mig8-cross-room");
    {
        let db = Db::open_at_migration_for_test(&dir, 7).unwrap();
        db.write(|session| async move {
            for (room, channel, att) in [
                ("", "everyone", "att-everyone"),
                ("dm:alice:bob", "dm", "att-dm"),
            ] {
                session
                    .execute(
                        "INSERT INTO chat_history
                           (space_id, channel, room_id, message_id, ts, name, hue, text,
                            username, edited_ts, attachment_id)
                         VALUES (?, ?, ?, 'dup-msg', 10, 'Alice', 'h', 'hi', 'alice', 0, ?)",
                        &[SPACE_ID.into(), channel.into(), room.into(), att.into()],
                    )
                    .await?;
                session
                    .execute(
                        "INSERT INTO attachments
                           (id, space_id, owner_username, mime, width, height, size, bytes, created_at, message_id)
                         VALUES (?, ?, 'alice', 'image/png', 1, 1, 1, ?, 10, 'dup-mssg')",
                        &[att.into(), SPACE_ID.into(), vec![0u8].into()],
                    )
                    .await?;
            }
            session
                .execute(
                    "UPDATE attachments SET message_id = 'dup-msg' WHERE space_id = ?",
                    &[SPACE_ID.into()],
                )
                .await?;
            Ok(())
        })
        .unwrap();
    }
    let db = Db::open(&dir).unwrap();
    assert!(db.get_attachment("att-everyone").unwrap().is_none());
    assert!(
        db.get_attachment("att-dm").unwrap().is_some(),
        "migration v8 must preserve a DM attachment sharing the legacy message id"
    );
    assert_eq!(db.chat_history_count("everyone", "").unwrap(), 0);
    assert_eq!(db.chat_history_count("dm", "dm:alice:bob").unwrap(), 1);
}

#[test]
fn purge_chat_history_room_preserves_dm_attachment_with_same_message_id() {
    let dir = tmpdir("purge-room-att");
    let db = Db::open(&dir).unwrap();
    let now = 1_800_040_050_060i64;
    let region_payload = b"region-image-payload".to_vec();
    let dm_payload = b"dm-image-payload".to_vec();
    let att_region = db
        .store_attachment("alice", "image/png", 10, 10, &region_payload, now)
        .unwrap()
        .unwrap();
    let att_dm = db
        .store_attachment("alice", "image/jpeg", 10, 10, &dm_payload, now)
        .unwrap()
        .unwrap();
    let mut dm_row = history_row("dm", "dm:alice:bob", "same-id", now + 1, "dm");
    dm_row.username = "alice".into();
    dm_row.attachment = Some(att_dm.clone());
    assert!(db.append_chat_history(dm_row, now + 10).unwrap());
    let att_region_id = att_region.id.clone();
    db.write(move |session| async move {
        session
            .execute(
                "INSERT INTO chat_history
                   (space_id, channel, room_id, message_id, ts, name, hue, text,
                    username, edited_ts, attachment_id)
                 VALUES (?, 'region', 'pod1', 'same-id', ?, 'Alice', 'h', 'here', 'alice', 0, ?)",
                &[SPACE_ID.into(), (now + 2).into(), att_region_id.into()],
            )
            .await?;
        Ok(())
    })
    .unwrap();
    let removed = db.purge_chat_history_room("pod1").unwrap();
    assert_eq!(removed, 1);
    assert!(db.get_attachment(&att_region.id).unwrap().is_none());
    assert_eq!(
        db.get_attachment(&att_dm.id).unwrap().unwrap().bytes,
        dm_payload
    );
    assert_eq!(db.chat_history_count("region", "pod1").unwrap(), 0);
    assert_eq!(db.chat_history_count("dm", "dm:alice:bob").unwrap(), 1);
}

#[test]
fn list_dm_threads_orders_by_retained_message_activity_then_key() {
    let dir = tmpdir("dm-inbox-order");
    let db = Db::open(&dir).unwrap();
    let now = 1_800_060_070_080i64;
    let old_thread = "dm:alice:bob";
    let tie_a = "dm:alice:tiea";
    let tie_b = "dm:alice:tieb";

    // Oldest-created thread whose recent message makes it the most active.
    assert!(db
        .ensure_dm_thread(
            old_thread,
            &["alice".into(), "bob".into()],
            "alice",
            now - 1_000_000
        )
        .unwrap());
    // Two equal-activity threads to exercise the thread_key tie-breaker.
    for (key, user) in [(tie_b, "tieb"), (tie_a, "tiea")] {
        assert!(db
            .ensure_dm_thread(key, &["alice".into(), user.into()], "alice", now - 500_000)
            .unwrap());
    }
    // 48 newer-created inactive threads (+2 tied) make 50 newer-created
    // threads total: a naive SQL `ORDER BY created_at DESC LIMIT 50` drops
    // old_thread from the selection before the Rust activity sort sees it.
    for i in 0..48 {
        let user = format!("user{i:02}");
        let key = format!("dm:alice:{user}");
        assert!(db
            .ensure_dm_thread(
                &key,
                &["alice".into(), user],
                "alice",
                now - 100_000 + i as i64
            )
            .unwrap());
    }

    let mut old_msg = history_row("dm", old_thread, "active-1", now - 1, "active");
    old_msg.username = "alice".into();
    assert!(db.append_chat_history(old_msg, now).unwrap());
    for (key, id) in [(tie_a, "tie-a"), (tie_b, "tie-b")] {
        let mut msg = history_row("dm", key, id, now - 2, "tied");
        msg.username = "alice".into();
        assert!(db.append_chat_history(msg, now).unwrap());
    }

    let threads = db.list_dm_threads("alice", now).unwrap();
    assert_eq!(threads.len(), 50, "inbox remains bounded to the newest 50");
    let keys: Vec<&str> = threads.iter().map(|t| t.thread_key.as_str()).collect();
    assert_eq!(
        &keys[..3],
        &[old_thread, tie_a, tie_b],
        "activity ordering must outrank creation order and break ties by key"
    );
    assert_eq!(threads[0].last_ts, (now - 1) as u64);
    assert_eq!(threads[1].last_ts, threads[2].last_ts);

    // Expired messages contribute no activity; creation time is the fallback.
    // Use a separate account so the 50-thread inbox bound does not hide it.
    let day_ms = 24 * 3600 * 1000i64;
    let ancient_thread = "dm:carol:dave";
    assert!(db
        .ensure_dm_thread(
            ancient_thread,
            &["carol".into(), "dave".into()],
            "carol",
            now - 50 * day_ms
        )
        .unwrap());
    let mut stale = history_row("dm", ancient_thread, "d1", now - 40 * day_ms, "expired");
    stale.username = "carol".into();
    assert!(db.append_chat_history(stale, now).unwrap());
    // append_chat_history's retention sweep may remove the expired row; the
    // thread summary must still use created_at (now - 50d), not a stale ts.
    let threads = db.list_dm_threads("carol", now).unwrap();
    let ancient = threads
        .iter()
        .find(|t| t.thread_key == ancient_thread)
        .unwrap();
    assert_eq!(ancient.last_ts, (now - 50 * day_ms) as u64);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn db_facade_safe_under_multithread_runtime() {
    let dir = tmpdir("multithread-db");
    let db = Db::open(&dir).unwrap();
    db.write(|session| async move {
        session
            .execute("INSERT INTO meta (key, value) VALUES ('mt', 'ok')", &[])
            .await?;
        Ok(())
    })
    .unwrap();
    let value = db
        .read(|session| async move {
            session
                .fetch_optional("SELECT value FROM meta WHERE key = 'mt'", &[])
                .await?
                .map(|row| row.text(0))
                .transpose()
        })
        .unwrap();
    assert_eq!(value.as_deref(), Some("ok"));
}

#[test]
fn pod_decor_round_trips_and_deletes() {
    let dir = tmpdir("pod-decor-db");
    let db = Db::open(&dir).unwrap();
    assert!(db.load_pod_decor().unwrap().is_empty());
    let first = PodDecorRow {
        region_id: "pod1".into(),
        updated_by: "alice".into(),
        revision: 1,
        decor_json: r#"{"v":1,"floorTheme":"sage"}"#.into(),
        updated_at: 100,
    };
    db.upsert_pod_decor(&first).unwrap();
    assert_eq!(db.load_pod_decor().unwrap(), vec![first]);
    let updated = PodDecorRow {
        region_id: "pod1".into(),
        updated_by: "bob".into(),
        revision: 2,
        decor_json: r#"{"v":1,"floorTheme":"coral"}"#.into(),
        updated_at: 200,
    };
    db.upsert_pod_decor(&updated).unwrap();
    assert_eq!(db.load_pod_decor().unwrap(), vec![updated]);
    db.delete_pod_decor("pod1").unwrap();
    assert!(db.load_pod_decor().unwrap().is_empty());
}
