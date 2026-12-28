//! Optional Redis integration tests, gated by
//! `VOFFICE_TEST_REDIS_URL` so the default `cargo test` suite stays offline.
//! Each test uses a unique key prefix; entries expire with their TTLs.

use std::time::{SystemTime, UNIX_EPOCH};

use voffice_server::db::{hash_token, Db};
use voffice_server::limits::{LoginLimiter, LOGIN_WINDOW_MS};
use voffice_server::redis::{RedisClient, RedisSettings};
use voffice_server::session::Store;

fn redis_url() -> Option<String> {
    std::env::var("VOFFICE_TEST_REDIS_URL")
        .ok()
        .filter(|url| !url.trim().is_empty())
}

fn unique_prefix() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("voffice-test-{}-{nanos}:", std::process::id())
}

fn clients(url: &str, prefix: &str) -> (RedisClient, RedisClient) {
    let settings = RedisSettings::parse(url, prefix).unwrap();
    let a = RedisClient::connect(&settings).unwrap();
    let b = RedisClient::connect(&settings).unwrap();
    (a, b)
}

#[test]
fn redis_shared_sliding_window_rate_limit_enforces_across_instances() {
    let Some(url) = redis_url() else {
        eprintln!("VOFFICE_TEST_REDIS_URL not set; skipping Redis integration test");
        return;
    };
    let (client_a, client_b) = clients(&url, &unique_prefix());
    let inst_a = LoginLimiter::with_redis(client_a);
    let inst_b = LoginLimiter::with_redis(client_b);
    let now = 1_700_000_000_000u64;
    let key = "shared-login-key";
    assert!(inst_a.allow_at_with_cap(key, now, 3));
    assert!(inst_a.allow_at_with_cap(key, now + 1, 3));
    assert!(inst_a.allow_at_with_cap(key, now + 2, 3));
    // Instance B sees the same capped window even though it never recorded
    // those attempts locally.
    assert!(!inst_b.allow_at_with_cap(key, now + 3, 3));
    assert!(!inst_b.allow_at_with_cap(key, now + 4, 3));
    // Different key namespace is unaffected.
    assert!(inst_b.allow_at_with_cap("other-key", now + 3, 3));
    // Once every timestamp falls outside the window, the budget reopens.
    assert!(inst_b.allow_at_with_cap(key, now + LOGIN_WINDOW_MS + 5, 3));
}

#[test]
fn redis_shared_session_cache_and_invalidation() {
    let Some(url) = redis_url() else {
        eprintln!("VOFFICE_TEST_REDIS_URL not set; skipping Redis integration test");
        return;
    };
    let (client_a, client_b) = clients(&url, &unique_prefix());
    let dir = tempfile::Builder::new()
        .prefix("voffice-redis-session-")
        .tempdir()
        .unwrap();
    let db = Db::open(dir.path()).unwrap();
    let store_a = Store::from_db_with_redis(db.clone(), client_a.clone(), b"test-cache-secret");
    let store_b = Store::from_db_with_redis(db.clone(), client_b.clone(), b"test-cache-secret");

    let id = store_a.create("alice", "Alice", "h", false).unwrap();
    let hash = hash_token(&id);
    let redis_key = client_a.key(&format!("session:{hash}"));
    assert!(client_a.get(&redis_key).unwrap().is_some());
    assert_eq!(store_b.get(&id).unwrap().name, "Alice");

    // Removing the DB row without touching Redis leaves the shared cache hit:
    // proves instance B served the session from Redis, not SQLite.
    assert!(db.revoke_session(&hash).unwrap());
    assert!(store_b.get(&id).is_some());
    // Store revocation invalidates the cache (and DB when present) for every
    // instance; the DB row was already removed above, so the bool reflects DB
    // deletion only.
    let _ = store_a.revoke(&id);
    assert!(store_b.get(&id).is_none());
    assert!(client_a.get(&redis_key).unwrap().is_none());

    // Rename invalidates the username index so another instance re-reads SQL.
    let id2 = store_a.create("bob", "Bob", "h", false).unwrap();
    assert_eq!(store_b.get(&id2).unwrap().name, "Bob");
    store_a.rename("bob", "Bob Renamed");
    let bob_key = client_a.key(&format!("session:{}", hash_token(&id2)));
    assert!(client_a.get(&bob_key).unwrap().is_none());
    assert_eq!(store_b.get(&id2).unwrap().name, "Bob Renamed");

    // Revoke-all clears every cached session of the account.
    let id3 = store_a.create("bob", "Bob Renamed", "h", false).unwrap();
    assert!(store_b.get(&id3).is_some());
    store_a.revoke_all("bob");
    assert!(store_b.get(&id2).is_none());
    assert!(store_b.get(&id3).is_none());
}

#[test]
fn redis_client_roundtrips_resp_commands() {
    let Some(url) = redis_url() else {
        eprintln!("VOFFICE_TEST_REDIS_URL not set; skipping Redis integration test");
        return;
    };
    let (client, _) = clients(&url, &unique_prefix());
    client.ping().unwrap();
    let key = client.key("scratch");
    client.set_px(&key, "value", 5_000).unwrap();
    assert_eq!(client.get(&key).unwrap(), Some(b"value".to_vec()));
    let set_key = client.key("scratch-set");
    client.sadd(&set_key, "a").unwrap();
    client.sadd(&set_key, "b").unwrap();
    let members = client.smembers(&set_key).unwrap();
    assert_eq!(members.len(), 2);
    client.srem(&set_key, "a").unwrap();
    let members = client.smembers(&set_key).unwrap();
    assert_eq!(members, vec!["b".to_string()]);
    client.del_many(&[key.clone(), set_key]).unwrap();
    assert!(client.get(&key).unwrap().is_none());
}

#[test]
fn redis_session_cache_rejects_tampered_forged_and_old_epoch_entries() {
    let Some(url) = redis_url() else {
        eprintln!("VOFFICE_TEST_REDIS_URL not set; skipping Redis integration test");
        return;
    };
    let (client_a, client_b) = clients(&url, &unique_prefix());
    let dir = tempfile::Builder::new()
        .prefix("voffice-redis-session-tamper-")
        .tempdir()
        .unwrap();
    let db = Db::open(dir.path()).unwrap();
    let store = Store::from_db_with_redis(db.clone(), client_a.clone(), b"secret-a");

    let id = store.create("alice", "Alice", "h", false).unwrap();
    let hash = hash_token(&id);
    let key = client_a.key(&format!("session:{hash}"));
    let original = String::from_utf8(client_a.get(&key).unwrap().unwrap()).unwrap();
    assert!(original.starts_with("v1:"), "signed envelope expected");
    let tampered = format!("{original}x");
    client_a.set_px(&key, &tampered, 30_000).unwrap();
    assert_eq!(
        store.get(&id).unwrap().name,
        "Alice",
        "tampered cache entry is rejected and served from SQL"
    );
    let recovered = String::from_utf8(client_a.get(&key).unwrap().unwrap()).unwrap();
    assert!(recovered.starts_with("v1:"));
    assert_ne!(recovered, tampered, "read repairs the cache entry");

    // Unsigned/forged entries never authenticate, even with valid-looking JSON.
    let forged_id = "forged-session-cookie";
    let forged_key = client_b.key(&format!("session:{}", hash_token(forged_id)));
    client_b
        .set_px(
            &forged_key,
            r#"{"username":"mallory","name":"M","hue":"h","is_admin":true,"created_secs":1,"expires_secs":9999999999}"#,
            30_000,
        )
        .unwrap();
    assert!(client_b.get(&forged_key).unwrap().is_some());
    let other_secret = Store::from_db_with_redis(db.clone(), client_b.clone(), b"secret-b");
    assert!(
        other_secret.get(forged_id).is_none(),
        "forged payload has no valid keyed MAC"
    );

    // Producer-path redaction: capture a valid signed envelope, run the real
    // Store revoke/rename/revoke_all paths, then restore the old envelope to
    // simulate a missed Redis DEL. The bumped per-session/per-user epoch must
    // reject it (catching removal of the epoch bumps themselves).
    let rev_id = store.create("carol", "Carol", "h", false).unwrap();
    let rev_key = client_a.key(&format!("session:{}", hash_token(&rev_id)));
    let rev_hash_epoch_key = client_a.key(&format!("session-epoch:hash:{}", hash_token(&rev_id)));
    assert!(store.get(&rev_id).is_some());
    let captured_revoke = client_a.get(&rev_key).unwrap().unwrap();
    let before = client_a
        .get(&rev_hash_epoch_key)
        .unwrap()
        .unwrap_or_default();
    assert!(store.revoke(&rev_id));
    let after = client_a
        .get(&rev_hash_epoch_key)
        .unwrap()
        .unwrap_or_default();
    assert_ne!(before, after, "single-session revoke must bump key epoch");
    assert!(client_a.get(&rev_key).unwrap().is_none());
    client_a
        .set_px(&rev_key, &String::from_utf8_lossy(&captured_revoke), 30_000)
        .unwrap();
    assert!(
        store.get(&rev_id).is_none(),
        "restored pre-revoke envelope must be rejected by the new epoch"
    );

    let ren_id = store.create("dave", "Dave", "h", false).unwrap();
    let ren_key = client_a.key(&format!("session:{}", hash_token(&ren_id)));
    let ren_user_epoch_key = client_a.key("session-epoch:user:dave");
    assert_eq!(store.get(&ren_id).unwrap().name, "Dave");
    let captured_rename = client_a.get(&ren_key).unwrap().unwrap();
    let before_user_epoch = client_a
        .get(&ren_user_epoch_key)
        .unwrap()
        .unwrap_or_default();
    store.rename("dave", "Dave Renamed");
    let after_user_epoch = client_a
        .get(&ren_user_epoch_key)
        .unwrap()
        .unwrap_or_default();
    assert_ne!(
        before_user_epoch, after_user_epoch,
        "rename must bump the user epoch"
    );
    client_a
        .set_px(&ren_key, &String::from_utf8_lossy(&captured_rename), 30_000)
        .unwrap();
    assert_eq!(
        store.get(&ren_id).unwrap().name,
        "Dave Renamed",
        "restored pre-rename envelope must be rejected in favor of SQL"
    );

    let all_id = store.create("erin", "Erin", "h", false).unwrap();
    let all_key = client_a.key(&format!("session:{}", hash_token(&all_id)));
    assert!(store.get(&all_id).is_some());
    let captured_all = client_a.get(&all_key).unwrap().unwrap();
    let before_erin = client_a
        .get(&client_a.key("session-epoch:user:erin"))
        .unwrap()
        .unwrap_or_default();
    store.revoke_all("erin");
    let after_erin = client_a
        .get(&client_a.key("session-epoch:user:erin"))
        .unwrap()
        .unwrap_or_default();
    assert_ne!(before_erin, after_erin, "revoke-all must bump user epoch");
    assert!(db.revoke_session(&hash_token(&all_id)).is_ok());
    client_a
        .set_px(&all_key, &String::from_utf8_lossy(&captured_all), 30_000)
        .unwrap();
    assert!(
        store.get(&all_id).is_none(),
        "restored pre-revoke-all envelope must be rejected"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn redis_client_is_safe_from_multithread_runtime_workers() {
    let Some(url) = redis_url() else {
        eprintln!("VOFFICE_TEST_REDIS_URL not set; skipping Redis integration test");
        return;
    };
    let settings = RedisSettings::parse(&url, &unique_prefix()).unwrap();
    let client = tokio::task::spawn_blocking(move || RedisClient::connect(&settings))
        .await
        .unwrap()
        .unwrap();
    let key = client.key("mt");
    client.set_px(&key, "value", 5_000).unwrap();
    assert_eq!(client.get(&key).unwrap(), Some(b"value".to_vec()));
    client.del(&key).unwrap();
}

#[test]
fn redis_session_cache_clears_namespace_and_rejects_stale_epoch_writes() {
    let Some(url) = redis_url() else {
        eprintln!("VOFFICE_TEST_REDIS_URL not set; skipping Redis integration test");
        return;
    };
    let (client, _) = clients(&url, &unique_prefix());
    let dir = tempfile::Builder::new()
        .prefix("voffice-redis-epoch-write-")
        .tempdir()
        .unwrap();
    let db = Db::open(dir.path()).unwrap();
    let store = Store::from_db_with_redis(db.clone(), client.clone(), b"secret-epoch");
    let id = store.create("alice", "Alice", "h", false).unwrap();
    let hash = hash_token(&id);
    let key = client.key(&format!("session:{hash}"));
    assert!(client.get(&key).unwrap().is_some());

    // A write captured under old epochs must be refused after a revoke bumps
    // them, even if the DEL itself were missed.
    let entry_expect = String::from_utf8(client.get(&key).unwrap().unwrap()).unwrap();
    assert!(entry_expect.starts_with("v1:"));
    // Producing the old payload/signature is covered by producer tests; here
    // clear_session_cache must remove session/session-user/session-epoch keys
    // under the prefix while leaving unrelated keys untouched.
    let other_key = client.key("ratelimit:keep");
    client.set_px(&other_key, "keep", 5_000).unwrap();
    let cleared = client.clear_session_cache().unwrap();
    assert!(cleared >= 1);
    assert!(client.get(&key).unwrap().is_none());
    assert_eq!(client.get(&other_key).unwrap(), Some(b"keep".to_vec()));
    let recovered = store.get(&id).expect("SQL fallback after cache clear");
    assert_eq!(recovered.name, "Alice");
    assert!(client.get(&key).unwrap().is_some());
}
