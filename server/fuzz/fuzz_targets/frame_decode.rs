#![no_main]

use libfuzzer_sys::fuzz_target;
use voffice_contract::{Frame, FrameError, MAX_FRAME_BYTES};

fuzz_target!(|data: &[u8]| {
    // Frame::parse must reject/accept every input without panicking and keep
    // size/version invariants deterministic.
    let first = Frame::parse(data);
    let second = Frame::parse(data);
    match (&first, &second) {
        (Err(FrameError::TooLarge), Err(FrameError::TooLarge)) => {
            assert!(data.len() > MAX_FRAME_BYTES);
        }
        (Ok(a), Ok(b)) => assert_eq!(a, b),
        (Err(_), Err(_)) => {}
        _ => panic!("non-deterministic parse result"),
    }
    if !data.is_empty() && data.len() <= MAX_FRAME_BYTES {
        // Truncating valid frames must not panic either.
        let _ = Frame::parse(&data[..data.len() / 2]);
    }
});
