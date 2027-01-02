//! External-database integration tests, gated by explicit test
//! environment variables so the default `cargo test` suite stays offline:
//!
//!   VOFFICE_TEST_DB_POSTGRES_URL=postgres://user@127.0.0.1:5432/voffice_test_pg
//!   VOFFICE_TEST_DB_MYSQL_URL=mysql://user@127.0.0.1:3306/voffice_test
//!
//! The referenced database is wiped before each lifecycle run; URLs whose
//! database name does not contain `voffice_test` are refused.

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use voffice_server::accounts::AccountRow;
use voffice_server::db::{
    attachment_dir, canonical_dm_thread_key, hash_token, now_secs, ChatHistoryQuery,
    ChatHistoryRow, CreateBookingOutcome, CreateOutcome, DatabaseBackend, DatabaseSettings, Db,
    DbConfig, MapRow,
};
use voffice_server::persistence::{BanRow, ClaimRow};
use voffice_server::session::hue_of;

static RUN_SEQ: AtomicU64 = AtomicU64::new(1);

fn unique_now_ms() -> i64 {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    secs.saturating_mul(1000) + (RUN_SEQ.fetch_add(1, Ordering::Relaxed) as i64 % 1000)
}

fn is_test_scoped_url(url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(url.trim()) else {
        return false;
    };
    if !matches!(
        parsed.scheme().to_ascii_lowercase().as_str(),
        "postgres" | "postgresql" | "mysql" | "mariadb"
    ) {
        return false;
    }
    let db_name = parsed
        .path_segments()
        .and_then(|mut segments| segments.rfind(|segment| !segment.is_empty()))
        .unwrap_or("");
    !db_name.is_empty()
        && db_name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        && db_name.to_ascii_lowercase().contains("voffice_test")
}

fn reset_external_database(url: &str) {
    assert!(
        is_test_scoped_url(url),
        "refusing to wipe non-test database URL (database name must contain voffice_test)"
    );
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("test runtime");
    rt.block_on(async {
        sqlx::any::install_default_drivers();
        let pool = sqlx::any::AnyPoolOptions::new()
            .max_connections(1)
            .connect(url)
            .await
            .expect("connect test database for reset");
        for table in [
            "email_verification_tokens",
            "bookings",
            "reset_tokens",
            "dm_threads",
            "maps",
            "attachments",
            "chat_reactions",
            "chat_history",
            "moderators",
            "invite_uses",
            "invites",
            "audit",
            "claims",
            "bans",
            "sessions",
            "accounts",
            "meta",
            "schema_migrations",
        ] {
            let sql = format!("DROP TABLE IF EXISTS {table}");
            sqlx::raw_sql(sqlx::AssertSqlSafe(sql))
                .execute(&pool)
                .await
                .unwrap_or_else(|e| panic!("drop {table}: {e}"));
        }
        pool.close().await;
    });
}

fn account(user: &str) -> AccountRow {
    AccountRow {
        username: user.into(),
        display_name: user.into(),
        hue: hue_of(user),
        password_hash: format!("hash-{user}"),
        is_admin: false,
        look_version: 1,
        look_json: "{}".into(),
        created_at: 100,
        email: None,
        email_verified_at: None,
    }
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

fn exercise_backend(db: &Db, backend: DatabaseBackend, dir: &Path) {
    assert_eq!(db.backend(), backend);
    let now = now_secs();
    let now_ms = unique_now_ms();

    // Accounts, invitations and atomic invite consumption.
    let invite = db.create_invite("team", "root", now + 3600, 2).unwrap();
    assert!(db.validate_invite(&invite.token).unwrap());
    let mut maya = account("maya");
    maya.created_at = now as u64;
    assert_eq!(
        db.create_account_with_invite(maya.clone(), invite.token.clone())
            .unwrap(),
        CreateOutcome::Created
    );
    assert_eq!(
        db.create_account_with_invite(maya, invite.token.clone())
            .unwrap(),
        CreateOutcome::Taken
    );
    assert_eq!(db.invite_usage(&invite.id).unwrap().len(), 1);
    let mut robin = account("robin");
    robin.created_at = now as u64;
    assert_eq!(
        db.create_account_with_invite(robin, invite.token.clone())
            .unwrap(),
        CreateOutcome::Created
    );
    assert!(!db.validate_invite(&invite.token).unwrap());
    assert_eq!(db.account_count().unwrap(), 2);
    assert!(!db.accounts_has_admin().unwrap());

    let mut root = account("root");
    root.is_admin = true;
    root.created_at = now as u64;
    assert_eq!(db.create_account(root).unwrap(), CreateOutcome::Created);
    assert!(db.accounts_has_admin().unwrap());
    assert_eq!(
        db.create_account(account("root")).unwrap(),
        CreateOutcome::Taken
    );

    // Nullable unique email + single-use verification tokens.
    let mut emailed = account("emailed");
    emailed.email = Some("emailed@example.co".into());
    emailed.created_at = now as u64;
    let verify_tok = match db
        .create_account_with_invite_and_verification(
            emailed.clone(),
            db.create_invite("email-test", "root", now + 3600, 2)
                .unwrap()
                .token,
            3600,
        )
        .unwrap()
    {
        voffice_server::db::CreateWithVerificationOutcome::Created(tok) => tok,
        other => panic!("expected Created, got {other:?}"),
    };
    assert_eq!(
        db.get_account_by_email("emailed@example.co")
            .unwrap()
            .unwrap()
            .username,
        "emailed"
    );
    let mut dupe_email = account("dupe_email");
    dupe_email.email = Some("emailed@example.co".into());
    assert_eq!(
        db.create_account(dupe_email).unwrap(),
        CreateOutcome::EmailTaken
    );
    assert!(matches!(
        db.redeem_email_verification_token(&verify_tok.token)
            .unwrap(),
        voffice_server::db::EmailVerifyOutcome::Verified { changed: false, .. }
    ));
    assert!(matches!(
        db.redeem_email_verification_token(&verify_tok.token)
            .unwrap(),
        voffice_server::db::EmailVerifyOutcome::Invalid
    ));

    assert_eq!(
        db.get_account("maya").unwrap().unwrap().display_name,
        "maya"
    );
    assert!(db.update_account_name("maya", "Maya R.").unwrap());
    assert!(db.update_account_password("maya", "new-hash").unwrap());
    assert!(db
        .update_account_look("maya", 2, r#"{"style":"c1"}"#)
        .unwrap());
    assert_eq!(db.get_account("maya").unwrap().unwrap().look_version, 2);
    assert!(db.update_account_style("maya", "c2").unwrap());
    let maya_row = db.get_account("maya").unwrap().unwrap();
    assert_eq!(maya_row.display_name, "Maya R.");
    assert_eq!(maya_row.password_hash, "new-hash");
    assert_eq!(maya_row.look_version, 1);
    assert!(maya_row.look_json.contains("\"style\":\"c2\""));

    let mut seeded = account("seeded");
    seeded.is_admin = true;
    db.upsert_account(seeded.clone()).unwrap();
    seeded.display_name = "Seeded Two".into();
    seeded.look_json = r#"{"look":"b"}"#.into();
    db.upsert_account(seeded.clone()).unwrap();
    let seeded_row = db.get_account("seeded").unwrap().unwrap();
    assert_eq!(seeded_row.display_name, "Seeded Two");
    assert!(seeded_row.is_admin);
    assert_eq!(seeded_row.hue, hue_of("seeded"));

    let summaries = db
        .list_member_summaries("maya", Some("ROB"), 10, 0)
        .unwrap();
    // Escaped LIKE is case-insensitive: robin matches "ROB".
    assert_eq!(summaries.len(), 1);
    assert_eq!(summaries[0].username, "robin");
    assert_eq!(db.load_accounts().unwrap().len(), 5);

    // Sessions: insert, lookup, rename propagation, revoke/revoke-all.
    let token_hash = hash_token("extern-session");
    db.insert_session(
        &token_hash,
        "maya",
        "Maya R.",
        &hue_of("maya"),
        false,
        now,
        now + 3600,
    )
    .unwrap();
    let session = db.get_session(&token_hash).unwrap().unwrap();
    assert_eq!(
        (session.0.as_str(), session.1.as_str()),
        ("maya", "Maya R.")
    );
    db.rename_sessions("maya", "Maya Renamed").unwrap();
    assert_eq!(
        db.get_session(&token_hash).unwrap().unwrap().1,
        "Maya Renamed"
    );
    assert!(db.revoke_session(&token_hash).unwrap());
    assert!(db.get_session(&token_hash).unwrap().is_none());
    db.insert_session(
        &hash_token("s2"),
        "robin",
        "robin",
        &hue_of("robin"),
        false,
        now,
        now + 3600,
    )
    .unwrap();
    assert_eq!(db.revoke_all_sessions("robin").unwrap(), 1);

    // Bans, claims, moderators and audit.
    db.replace_bans(vec![BanRow {
        space_id: "voffice-v1".into(),
        username: "mallory".into(),
        name: "Mallory".into(),
        hue: "h".into(),
        banned_at: 10,
    }])
    .unwrap();
    assert_eq!(db.load_bans().unwrap().len(), 1);
    db.replace_claims(vec![ClaimRow {
        space_id: "voffice-v1".into(),
        region_id: "pod1".into(),
        username: "maya".into(),
        name: "Maya R.".into(),
        hue: "h".into(),
        claimed_at: 11,
        locked: true,
    }])
    .unwrap();
    let claims = db.load_claims().unwrap();
    assert_eq!(claims.len(), 1);
    assert!(claims[0].locked);
    db.replace_claims(vec![]).unwrap();
    assert!(db.load_claims().unwrap().is_empty());
    db.grant_moderator("maya", "root", 50).unwrap();
    db.grant_moderator("maya", "root", 51).unwrap();
    assert_eq!(db.load_moderators().unwrap()[0].granted_at, 51);
    assert!(db.revoke_moderator("maya").unwrap());
    assert!(!db.revoke_moderator("maya").unwrap());
    db.audit("root", "ban", "mallory", "reason").unwrap();
    db.insert_audit_at(now - 100 * 24 * 3600, "root", "old", "x", "")
        .unwrap();
    let purged = db.purge_audit_at(now).unwrap();
    assert!(purged >= 1);
    let audits = db.recent_audit(10).unwrap();
    assert!(audits.iter().any(|a| a.action == "ban"));

    // Persistent Messages: DM ACL, bounded history, search, reactions.
    assert!(!db
        .ensure_dm_thread("bad", &["a".into(), "b".into()], "a", now)
        .unwrap());
    let thread = canonical_dm_thread_key("bob", "maya");
    assert!(db
        .ensure_dm_thread(&thread, &["bob".into(), "maya".into()], "maya", now)
        .unwrap());
    assert!(!db
        .ensure_dm_thread(&thread, &["maya".into(), "eve".into()], "eve", now)
        .unwrap());
    assert!(db.is_dm_thread_member(&thread, "maya").unwrap());
    assert!(!db.is_dm_thread_member(&thread, "eve").unwrap());
    assert_eq!(db.dm_thread_members(&thread).unwrap().len(), 2);

    // Attachment on disk deduplicates and unlinks after message delete.
    let payload = b"external-backend-image-bytes".to_vec();
    let att = db
        .store_attachment("maya", "image/png", 64, 64, &payload, now_ms)
        .unwrap()
        .expect("stored attachment");
    assert_eq!(db.get_attachment(&att.id).unwrap().unwrap().bytes, payload);

    let mut first = history_row("dm", &thread, "e-1", now_ms, "hello 100% _world");
    first.attachment = Some(att.clone());
    first.reply_to = "e-0".into();
    assert!(db.append_chat_history(first.clone(), now_ms).unwrap());
    assert!(!db.append_chat_history(first, now_ms).unwrap());
    assert!(db
        .append_chat_history(
            history_row("dm", &thread, "e-2", now_ms + 1, "second"),
            now_ms
        )
        .unwrap());
    assert!(db
        .append_chat_history(
            history_row("dm", &thread, "e-3", now_ms + 2, "third"),
            now_ms
        )
        .unwrap());
    assert_eq!(db.chat_history_count("dm", &thread).unwrap(), 3);
    let page = db
        .load_chat_history(ChatHistoryQuery {
            channel: "dm".into(),
            room: thread.clone(),
            before_ts: 0,
            before_seq: 0,
            limit: 2,
            now_ms: now_ms + 10,
        })
        .unwrap();
    assert_eq!(page.items.len(), 2);
    assert!(page.has_more);
    assert_eq!(page.items[0].message_id, "e-2");
    let page2 = db
        .load_chat_history(ChatHistoryQuery {
            channel: "dm".into(),
            room: thread.clone(),
            before_ts: page.next_before_ts as i64,
            before_seq: page.next_before_seq as i64,
            limit: 2,
            now_ms: now_ms + 10,
        })
        .unwrap();
    assert_eq!(page2.items.len(), 1);
    assert_eq!(page2.items[0].message_id, "e-1");
    assert_eq!(page2.items[0].reply_to, "e-0");
    assert_eq!(
        page2.items[0].attachment.as_ref().map(|a| a.id.as_str()),
        Some(att.id.as_str())
    );
    let search = db
        .search_chat_history("dm", &thread, "100%", 10, now_ms + 10)
        .unwrap();
    assert_eq!(search.items.len(), 1);
    assert_eq!(search.items[0].message_id, "e-1");
    let threads = db.list_dm_threads("maya", now_ms + 10).unwrap();
    assert_eq!(threads.len(), 1);
    assert!(threads[0].last_has_attachment || threads[0].last_text == "third");
    let access = db.attachment_access(&att.id).unwrap().unwrap();
    assert_eq!(access.owner_username, "maya");
    assert_eq!(access.channel, "dm");

    assert_eq!(
        db.add_chat_reaction("dm", &thread, "e-1", "👍", "maya", "Maya", "h", now_ms + 5)
            .unwrap(),
        Some(1)
    );
    assert_eq!(
        db.add_chat_reaction("dm", &thread, "e-1", "👍", "bob", "Bob", "h", now_ms + 6)
            .unwrap(),
        Some(2)
    );
    let reacts = db
        .load_chat_reactions("dm", &thread, &["e-1".into()], "bob")
        .unwrap();
    let view = reacts.get("e-1").unwrap();
    assert_eq!((view[0].count, view[0].mine), (2, true));
    assert_eq!(
        db.remove_chat_reaction("dm", &thread, "e-1", "👍", "maya")
            .unwrap(),
        1
    );
    assert!(db
        .update_chat_history_text("dm", &thread, "e-2", "maya", "edited text", now_ms + 8)
        .unwrap());
    let found = db.find_chat_history_messages("e-2").unwrap();
    assert_eq!(found[0].text, "edited text");
    assert!(db
        .delete_chat_history_message("dm", &thread, "e-1", "maya")
        .unwrap());
    assert!(db.get_attachment(&att.id).unwrap().is_none());
    // attachment disk file was unlinked after delete
    assert!(!attachment_dir(dir).join(payload_sha(&payload)).exists());

    // Empty stable ids remain non-unique (SQLite/Postgres partial unique and
    // MySQL generated-nullable key parity) so duplicate blank ids insert.
    let blank_thread = canonical_dm_thread_key("bob", "robin");
    assert!(db
        .append_chat_history(
            history_row("dm", &blank_thread, "", now_ms + 20, "blank one"),
            now_ms + 20
        )
        .unwrap());
    assert!(db
        .append_chat_history(
            history_row("dm", &blank_thread, "", now_ms + 21, "blank two"),
            now_ms + 21
        )
        .unwrap());
    assert_eq!(db.chat_history_count("dm", &blank_thread).unwrap(), 2);

    // Scope guards still apply on external SQL.
    assert!(!db
        .append_chat_history(history_row("region", "pod1", "r", now_ms, "x"), now_ms)
        .unwrap());
    assert!(!db
        .append_chat_history(history_row("everyone", "", "r", now_ms, "x"), now_ms)
        .unwrap());

    // Map revisions.
    let map = MapRow {
        map_id: "default".into(),
        revision: 1,
        name: "vOffice".into(),
        profile: "custom".into(),
        spec_json: r#"{"schema":"voffice-layout/3"}"#.into(),
        map_doc_json: r#"{"size":{"w":10,"h":10}}"#.into(),
        fixtures_json: "{}".into(),
        is_active: true,
        updated_at: now,
        updated_by: "root".into(),
    };
    db.save_active_map(&map).unwrap();
    assert_eq!(db.load_active_map().unwrap().unwrap().revision, 1);
    let mut map2 = map.clone();
    map2.revision = 2;
    db.save_active_map(&map2).unwrap();
    assert_eq!(db.load_active_map().unwrap().unwrap().revision, 2);
    assert_eq!(db.list_maps().unwrap().len(), 1);

    // Desk bookings: overlap prevention/cancel/sweep.
    let start = now + 600;
    let end = start + 3600;
    assert_eq!(
        db.create_booking("desk-1", "maya", start, end, "maya")
            .unwrap(),
        CreateBookingOutcome::Created
    );
    assert_eq!(
        db.create_booking("desk-1", "robin", start + 60, end + 60, "robin")
            .unwrap(),
        CreateBookingOutcome::Conflict
    );
    assert_eq!(
        db.create_booking("desk-2", "maya", start + 60, end + 60, "maya")
            .unwrap(),
        CreateBookingOutcome::Conflict
    );
    let active = db
        .list_active_bookings(now, 300, &["maya".to_string()])
        .unwrap();
    assert_eq!(active.len(), 1);
    let cancelled = db
        .cancel_booking(&active[0].id, "maya", false)
        .unwrap()
        .unwrap();
    assert_eq!(cancelled.status, "cancelled");
    assert_eq!(
        db.create_booking("desk-1", "robin", start, end, "robin")
            .unwrap(),
        CreateBookingOutcome::Created
    );
    let active2 = db
        .list_active_bookings(now, 300, &["robin".to_string()])
        .unwrap();
    assert_eq!(active2.len(), 1);
    let swept = db.sweep_bookings(end + 1, 300, &[]).unwrap();
    assert!(swept >= 1);
    let completed = db.get_booking(&active2[0].id).unwrap().unwrap();
    assert_eq!(completed.status, "completed");

    // Reset tokens and guest passes.
    let reset = db.create_reset_token("maya", "root", 900).unwrap().unwrap();
    let redeemed = db
        .redeem_reset_token(&reset.token, "hash-after-reset")
        .unwrap()
        .unwrap();
    assert_eq!(redeemed.password_hash, "hash-after-reset");
    assert!(db
        .redeem_reset_token(&reset.token, "again")
        .unwrap()
        .is_none());

    let pass = db
        .create_guest_pass("Guest", "root", now + 1800, 1, &["west_lounge".to_string()])
        .unwrap();
    let guest = db
        .redeem_guest_pass(&pass.token, "Guest", "hsl(1,55%,45%)")
        .unwrap()
        .unwrap();
    assert_eq!(guest.allowed_region_ids, vec!["west_lounge".to_string()]);
    assert_eq!(
        db.guest_pass_scope(&pass.id).unwrap(),
        Some(vec!["west_lounge".to_string()])
    );
    assert!(db
        .redeem_guest_pass(&pass.token, "Guest 2", "h")
        .unwrap()
        .is_none());
    let guest_hash = hash_token(&guest.session_id);
    assert!(db.get_session(&guest_hash).unwrap().is_some());
    let (revoked, evicted) = db.revoke_invite_cascade(&pass.id).unwrap();
    assert!(revoked);
    assert_eq!(evicted.len(), 1);
    assert!(db.get_session(&guest_hash).unwrap().is_none());
    assert_eq!(db.guest_pass_scope(&pass.id).unwrap(), None);
    assert!(db.revoke_invite(&pass.id).unwrap());
}

fn payload_sha(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Simulate a crash after MySQL migration 10 executed some auto-committing
/// DDL but before recording its schema_migrations row: re-running from the
/// deleted record must tolerate duplicate columns/indexes/drops and succeed.
fn replay_mysql_migration_ten(url: &str) {
    assert!(
        is_test_scoped_url(url),
        "replay test requires test-scoped DB"
    );
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("test runtime");
    rt.block_on(async {
        sqlx::any::install_default_drivers();
        let pool = sqlx::any::AnyPoolOptions::new()
            .max_connections(1)
            .connect(url)
            .await
            .expect("connect for replay reset");
        sqlx::raw_sql(sqlx::AssertSqlSafe(
            "DELETE FROM schema_migrations WHERE version >= 10".to_string(),
        ))
        .execute(&pool)
        .await
        .expect("delete v10 migration record");
        pool.close().await;
    });
}

/// Seed legacy region/everyone/DM rows sharing a message id with distinct
/// bound attachments, then re-run migration cleanup statements against this
/// real dialect. v6 (pure DELETE) is replayed on all external backends; v8
/// (which includes DDL) is replayed only on MySQL where replay tolerates it.
fn exercise_seeded_migration_purges(
    url: &str,
    backend: DatabaseBackend,
    dir: &Path,
    settings: &DatabaseSettings,
) {
    let now_ms = unique_now_ms();
    let (att_region, att_everyone, att_dm) = {
        let db = Db::open_from_settings(dir, DbConfig::default(), settings).unwrap();
        let region = db
            .store_attachment("alice", "image/png", 8, 8, b"legacy-region", now_ms)
            .unwrap()
            .unwrap();
        let everyone = db
            .store_attachment("alice", "image/jpeg", 8, 8, b"legacy-everyone", now_ms)
            .unwrap()
            .unwrap();
        let dm = db
            .store_attachment("alice", "image/webp", 8, 8, b"legacy-dm", now_ms)
            .unwrap()
            .unwrap();
        (region.id, everyone.id, dm.id)
    };
    let run_sql = |statements: Vec<String>| {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            sqlx::any::install_default_drivers();
            let pool = sqlx::any::AnyPoolOptions::new()
                .max_connections(1)
                .connect(url)
                .await
                .expect("connect test database for seeded migration");
            for sql in statements {
                sqlx::raw_sql(sqlx::AssertSqlSafe(sql))
                    .execute(&pool)
                    .await
                    .expect("seeded migration SQL");
            }
            pool.close().await;
        });
    };
    let seed_statements = |replay_version: i64| {
        let mut statements = Vec::new();
        if replay_version == 6 {
            for (channel, room, att) in [
                ("region", "pod1", &att_region),
                ("everyone", "", &att_everyone),
                ("dm", "dm:legacy:seed", &att_dm),
            ] {
                statements.push(format!(
                    "INSERT INTO chat_history (space_id, channel, room_id, message_id, ts, name, hue, text, username, edited_ts, attachment_id) VALUES ('voffice-v1', '{channel}', '{room}', 'legacy-dup', {now_ms}, 'Alice', 'h', 'legacy', 'alice', 0, '{att}')"
                ));
            }
            statements.push(format!(
                "UPDATE attachments SET message_id = 'legacy-dup' WHERE id IN ('{att_region}', '{att_everyone}', '{att_dm}')"
            ));
        }
        statements.push(format!(
            "DELETE FROM schema_migrations WHERE version = {replay_version}"
        ));
        statements
    };
    run_sql(seed_statements(6));
    {
        let db = Db::open_from_settings(dir, DbConfig::default(), settings)
            .expect("reopen to replay v6 purge");
        assert!(
            db.get_attachment(&att_region).unwrap().is_none(),
            "v6 must delete the legacy region attachment on {backend}"
        );
        assert!(
            db.get_attachment(&att_everyone).unwrap().is_some(),
            "v6 must preserve the everyone attachment on {backend}"
        );
        assert!(
            db.get_attachment(&att_dm).unwrap().is_some(),
            "v6 must preserve the cross-channel DM attachment on {backend}"
        );
    }
    if backend == DatabaseBackend::MySql {
        run_sql(seed_statements(8));
        let db = Db::open_from_settings(dir, DbConfig::default(), settings)
            .expect("reopen to replay v8 purge on MySQL");
        assert!(
            db.get_attachment(&att_everyone).unwrap().is_none(),
            "v8 must delete the legacy everyone attachment"
        );
        assert!(
            db.get_attachment(&att_dm).unwrap().is_some(),
            "v8 must preserve the DM attachment sharing message_id"
        );
        assert_eq!(
            db.chat_history_count("dm", "dm:legacy:seed").unwrap(),
            1,
            "v8 must preserve the DM row"
        );
    }
}

fn run_external_backend(env_var: &str, backend: DatabaseBackend) {
    let Ok(url) = std::env::var(env_var) else {
        eprintln!("{env_var} not set; skipping {backend} integration test");
        return;
    };
    if url.trim().is_empty() {
        eprintln!("{env_var} empty; skipping {backend} integration test");
        return;
    }
    reset_external_database(&url);
    let settings = DatabaseSettings::new(backend, Some(url.clone()));
    let dir = tempfile::Builder::new()
        .prefix("voffice-external-db-")
        .tempdir()
        .unwrap();
    // Legacy JSON import must never run for external SQL backends.
    std::fs::write(
        dir.path().join("accounts.json"),
        r#"[{"username":"legacy-json","displayName":"Legacy","passwordHash":"phc","isAdmin":true,"createdAt":1}]"#,
    )
    .unwrap();
    std::fs::write(dir.path().join("bans.json"), "[]").unwrap();
    std::fs::write(dir.path().join("claims.json"), "[]").unwrap();
    {
        let db = Db::open_from_settings(dir.path(), DbConfig::default(), &settings).unwrap();
        assert!(
            db.get_account("legacy-json").unwrap().is_none(),
            "external SQL must not import local legacy JSON"
        );
        assert!(
            !dir.path().join("pre-sqlite-backup").exists(),
            "external SQL must not create SQLite import backups"
        );
        exercise_backend(&db, backend, dir.path());
    }
    if backend == DatabaseBackend::MySql {
        replay_mysql_migration_ten(&url);
        let reopened = Db::open_from_settings(dir.path(), DbConfig::default(), &settings).expect(
            "MySQL migration 10/11 replay must tolerate already-applied auto-committed DDL",
        );
        assert!(reopened.account_count().unwrap() >= 1);
        assert!(reopened.load_active_map().unwrap().is_some());
    }
    exercise_seeded_migration_purges(&url, backend, dir.path(), &settings);
}

#[test]
fn postgres_backend_full_persistence_lifecycle() {
    run_external_backend("VOFFICE_TEST_DB_POSTGRES_URL", DatabaseBackend::Postgres);
}

#[test]
fn mysql_backend_full_persistence_lifecycle() {
    run_external_backend("VOFFICE_TEST_DB_MYSQL_URL", DatabaseBackend::MySql);
}

#[test]
fn external_backend_url_must_be_test_scoped() {
    assert!(!is_test_scoped_url("postgres://user@localhost/production"));
    assert!(!is_test_scoped_url(
        "postgres://user@localhost/production?application_name=voffice_test"
    ));
    assert!(!is_test_scoped_url(
        "postgres://voffice_test@localhost/production"
    ));
    assert!(!is_test_scoped_url(
        "postgres://voffice_test.example.com/production"
    ));
    assert!(!is_test_scoped_url(
        "postgres://user@localhost/voffice_test_pg/extra"
    ));
    assert!(!is_test_scoped_url("mysql://user@localhost/voffice%5Ftest"));
    assert!(!is_test_scoped_url("postgres://user@localhost/"));
    assert!(!is_test_scoped_url("sqlite:///tmp/voffice_test.db"));
    assert!(is_test_scoped_url(
        "postgres://user@localhost:5432/voffice_test_pg"
    ));
    assert!(is_test_scoped_url(
        "mysql://user@127.0.0.1:3306/My_VOFFICE_TEST_db"
    ));
}

#[test]
#[should_panic(expected = "refusing to wipe")]
fn reset_external_database_refuses_non_test_url_before_connecting() {
    reset_external_database("postgres://user@localhost/production?application_name=voffice_test");
}

#[test]
#[should_panic(expected = "replay test requires test-scoped DB")]
fn mysql_replay_helper_refuses_non_test_url() {
    replay_mysql_migration_ten("mysql://user@localhost/production");
}
