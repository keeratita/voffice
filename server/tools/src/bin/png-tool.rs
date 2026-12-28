//! Deterministic zlib deflate/inflate helper using pure-Rust `miniz_oxide`
//! (via `flate2` `rust_backend`) so `scripts/lib/png.mjs` emits identical PNG
//! bytes across Bun and any host OS without relying on `node:zlib`.

use anyhow::{bail, Context, Result};
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use std::io::{self, Read, Write};

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("deflate") => {
            let level: u32 = args
                .get(1)
                .map(|s| s.parse::<u32>())
                .transpose()
                .context("deflate level must be an integer 0..=9")?
                .unwrap_or(9);
            if level > 9 {
                bail!("deflate level out of range: {level} (expected 0..=9)");
            }
            let mut input = Vec::new();
            io::stdin()
                .read_to_end(&mut input)
                .context("failed to read stdin")?;
            let mut encoder = ZlibEncoder::new(Vec::new(), Compression::new(level));
            encoder
                .write_all(&input)
                .context("zlib deflate write failed")?;
            let output = encoder.finish().context("zlib deflate finish failed")?;
            io::stdout()
                .write_all(&output)
                .context("failed to write stdout")?;
            Ok(())
        }
        Some("inflate") => {
            let mut input = Vec::new();
            io::stdin()
                .read_to_end(&mut input)
                .context("failed to read stdin")?;
            let mut decoder = ZlibDecoder::new(input.as_slice());
            let mut output = Vec::new();
            decoder
                .read_to_end(&mut output)
                .context("zlib inflate failed")?;
            io::stdout()
                .write_all(&output)
                .context("failed to write stdout")?;
            Ok(())
        }
        _ => bail!("usage: png-tool <deflate [0..9] | inflate>"),
    }
}
