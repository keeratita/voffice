//! WebSocket raw-deflate JSON envelope codec. Transport compression policy
//! and framing live in the infrastructure layer; the Space actor outbox stays
//! a plain queue.

use std::io::{Read, Write};
use std::sync::Arc;

use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::Compression;

use crate::protocol::{BIN_OPCODE_DEFLATE_JSON, WS_DEFLATE_MIN_BYTES};

/// Compress a UTF-8 JSON wire frame into `[0x02][raw-deflate]` if it meets the
/// threshold and strictly shrinks; returns `None` otherwise so small or
/// incompressible frames stay plain text.
pub fn deflate_json_frame(raw: &[u8]) -> Option<Arc<[u8]>> {
    if raw.len() < WS_DEFLATE_MIN_BYTES {
        return None;
    }
    let mut out = Vec::with_capacity(raw.len() / 2 + 1);
    out.push(BIN_OPCODE_DEFLATE_JSON);
    let mut encoder = DeflateEncoder::new(out, Compression::fast());
    if encoder.write_all(raw).is_err() {
        return None;
    }
    let out = encoder.finish().ok()?;
    if out.len() < raw.len() {
        Some(Arc::from(out))
    } else {
        None
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InflateError {
    /// Corrupt or truncated deflate stream.
    Malformed,
    /// Stream expanded beyond the supplied output allowance.
    LimitExceeded,
}

/// Inflate result that also reports how many output bytes were produced on
/// failure, so callers can charge bounded decompression-work budgets fairly.
pub struct InflateOutcome {
    pub data: Option<Vec<u8>>,
    pub produced: usize,
    pub error: Option<InflateError>,
}

/// Inflate a raw-deflate JSON payload with a strict output cap so malformed or
/// adversarial inputs cannot expand past `max_bytes`.
pub fn inflate_json_bounded(compressed: &[u8], max_bytes: usize) -> InflateOutcome {
    let decoder = DeflateDecoder::new(compressed);
    let mut limited = decoder.take(max_bytes.saturating_add(1) as u64);
    let mut out = Vec::with_capacity(compressed.len().saturating_mul(2).min(max_bytes));
    let failed = limited.read_to_end(&mut out).is_err();
    let produced = out.len();
    let error = if failed {
        Some(InflateError::Malformed)
    } else if produced > max_bytes {
        Some(InflateError::LimitExceeded)
    } else {
        None
    };
    let data = if error.is_none() { Some(out) } else { None };
    InflateOutcome {
        data,
        produced,
        error,
    }
}

/// Convenience wrapper returning only the decoded bytes.
pub fn inflate_json_frame(compressed: &[u8], max_bytes: usize) -> Option<Vec<u8>> {
    inflate_json_bounded(compressed, max_bytes).data
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::MAX_FRAME_BYTES;

    #[test]
    fn ws_deflate_compresses_large_json_and_caps_inflation() {
        let small = br#"{"v":1,"t":"chat","text":"hi"}"#;
        assert!(deflate_json_frame(small).is_none());

        let large = format!(
            r#"{{"v":1,"t":"offer","from":"{}","target":"{}","sdp":"{}","candidate":""}}"#,
            "a".repeat(64),
            "b".repeat(64),
            "a=rtpmap:96 opus/48000/2\r\n".repeat(40)
        );
        let compressed = deflate_json_frame(large.as_bytes()).expect("large SDP compresses");
        assert_eq!(compressed[0], BIN_OPCODE_DEFLATE_JSON);
        assert!(compressed.len() * 3 < large.len());
        let inflated =
            inflate_json_frame(&compressed[1..], MAX_FRAME_BYTES).expect("inflates cleanly");
        assert_eq!(inflated, large.as_bytes());

        // Hard output cap rejects payloads exceeding max_bytes (zip-bomb defense).
        let capped = inflate_json_bounded(&compressed[1..], 64);
        assert!(capped.data.is_none());
        assert_eq!(capped.error, Some(InflateError::LimitExceeded));
        assert!(capped.produced > 64, "work charging sees capped output");
        let malformed = inflate_json_bounded(&[0xff, 0xff], MAX_FRAME_BYTES);
        assert!(malformed.data.is_none());
        assert_eq!(malformed.error, Some(InflateError::Malformed));
    }
}
