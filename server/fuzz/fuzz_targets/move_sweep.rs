#![no_main]

use libfuzzer_sys::fuzz_target;
use voffice_contract::Frame;
use voffice_server::domain::collision::swept_blocked;

fuzz_target!(|data: &[u8]| {
    // Replay arbitrary move frames against the swept collision helper. Finite
    // coordinates must never panic, and the helper must remain deterministic.
    if let Ok(frame) = Frame::parse(data) {
        if let Ok(move_payload) = frame.payload::<voffice_contract::MovePayload>() {
            let x = move_payload.x;
            let y = move_payload.y;
            if x.is_finite() && y.is_finite() {
                let wall = |px: f64, py: f64| (px - 500.0).abs() < 1.0 && py.abs() < 100_000.0;
                let a = swept_blocked(0.0, 0.0, x, y, 5.0, wall);
                let b = swept_blocked(0.0, 0.0, x, y, 5.0, wall);
                assert_eq!(a, b);
                // Even degenerate step sizes terminate.
                let _ = swept_blocked(0.0, 0.0, x, y, 0.0, wall);
            }
        }
    }
    // Raw-byte fallback: derive two bounded endpoints and sweep with a thin
    // moving wall; no input may hang or panic.
    if data.len() >= 16 {
        let a = f64::from_le_bytes(data[0..8].try_into().unwrap());
        let b = f64::from_le_bytes(data[8..16].try_into().unwrap());
        if a.is_finite() && b.is_finite() {
            let x = (a % 4000.0).clamp(-4000.0, 4000.0);
            let y = (b % 2000.0).clamp(-2000.0, 2000.0);
            let _ = swept_blocked(0.0, 0.0, x, y, 5.0, |px, py| {
                px.abs() < 0.5 && py.is_finite()
            });
        }
    }
});
