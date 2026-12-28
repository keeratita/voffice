//! Abuse / malformed-input no-panic corpus: deterministic
//! pseudo-random WS/contract frame bytes, oversized payloads, deep nesting
//! and boundary lengths must be rejected or ignored without panic.

use voffice_server::protocol::{Frame, FrameError, MAX_FRAME_BYTES};

fn lcg(state: &mut u64) -> u64 {
    *state = state
        .wrapping_mul(6364136223846793005)
        .wrapping_add(1442695040888963407);
    *state
}

#[test]
fn oversized_or_deeply_malformed_frames_are_rejected_without_panic() {
    let huge = vec![b'x'; MAX_FRAME_BYTES + 1];
    assert_eq!(Frame::parse(&huge), Err(FrameError::TooLarge));
    let mut oversized_json = b"{\"v\":1,\"t\":\"chat\",\"text\":\"".to_vec();
    oversized_json.extend(vec![b'a'; MAX_FRAME_BYTES]);
    oversized_json.extend(b"\"}");
    assert_eq!(Frame::parse(&oversized_json), Err(FrameError::TooLarge));
    // 10k-deep nested arrays must not overflow/panic (serde recursion error)
    let mut nested = vec![b'['; 10_000];
    nested.extend(vec![b']'; 10_000]);
    assert!(Frame::parse(&nested).is_err());
}

#[test]
fn deterministic_random_frame_corpus_never_panics() {
    let mut seed = 0x1234_5678_9abc_def0u64;
    for i in 0..8_000 {
        let len = (lcg(&mut seed) as usize) % 512;
        let mut bytes = Vec::with_capacity(len + 64);
        for _ in 0..len {
            bytes.push((lcg(&mut seed) & 0xff) as u8);
        }
        if i % 3 == 0 {
            // sometimes wrap random bytes in a plausible frame header
            let mut crafted = br#"{"v":1,"t":"move","x":"#.to_vec();
            crafted.extend(&bytes);
            crafted.extend(br#"","y":1}"#);
            bytes = crafted;
        } else if i % 5 == 0 {
            // valid JSON shapes with wrong/unknown/extra fields
            let shapes = [
                r#"{"v":1,"t":"move","x":1,"y":2,"extra":true}"#,
                r#"{"v":1,"t":"move","x":1e309,"y":2}"#,
                r#"{"v":1,"t":"chat","kind":"everyone","text":"ok"}"#,
                r#"{"v":1,"t":"scope","joined":[],"left":[],"version":0,"listen_only":true,"role":"listener"}"#,
                r#"{"v":1,"t":"__proto__","polluted":true}"#,
                r#"{"v":1,"t":"claim","region":"../../etc/passwd"}"#,
            ];
            bytes = shapes[i % shapes.len()].as_bytes().to_vec();
        }
        let result = std::panic::catch_unwind(|| Frame::parse(&bytes));
        assert!(result.is_ok(), "parser panicked on corpus sample {i}");
    }
}

#[test]
fn valid_frames_accept_unknown_additive_fields() {
    let f = Frame::parse(
        br#"{"v":1,"t":"presence","id":"p","name":"A","x":1,"y":2,"dir":"left",
             "run":false,"mic":true,"share":false,"hue":"h","futureField":{"a":1}}"#,
    )
    .unwrap();
    assert_eq!(f.kind, voffice_server::protocol::FrameKind::Presence);
    // unknown/removed top-level field shapes still parse as a frame; typed
    // payload extraction remains strict at the pipeline boundary.
    let f = Frame::parse(br#"{"v":1,"t":"move","x":1,"y":2,"dir":"right","run":true}"#).unwrap();
    assert!(f.payload::<voffice_server::protocol::MovePayload>().is_ok());
    assert!(f.payload::<voffice_server::protocol::MovePayload>().is_ok());
}
