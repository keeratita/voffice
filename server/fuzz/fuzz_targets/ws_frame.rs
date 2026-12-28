#![no_main]

use libfuzzer_sys::fuzz_target;
use voffice_contract::{Frame, FrameError, MAX_FRAME_BYTES};

fuzz_target!(|data: &[u8]| {
    // Transport-edge no-panic replay: same bounded parser path the WS pump
    // uses after checking max_message_size/max_frame_size.
    if data.len() > MAX_FRAME_BYTES {
        assert_eq!(Frame::parse(data), Err(FrameError::TooLarge));
        return;
    }
    let result = Frame::parse(data);
    if let Ok(frame) = result {
        // A valid envelope must round-trip safely regardless of payload shape.
        let text = serde_json::to_string(&frame).expect("frame serializes");
        assert!(Frame::parse(text.as_bytes()).is_ok());
    }
    // Byte-level truncations/prefixes are adversarial WS fragments.
    let end = data.len().min(4096);
    for cut in [0, end / 3, (end * 2) / 3, end] {
        let _ = Frame::parse(&data[..cut]);
    }
});
