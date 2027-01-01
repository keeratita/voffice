//! Deterministic zlib deflate/inflate helper using pure-Rust `miniz_oxide`
//! (via `flate2` `rust_backend`) so `scripts/lib/png.mjs` emits identical PNG
//! bytes across Bun and any host OS without relying on `node:zlib`.

use anyhow::{bail, Context, Result};
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use std::io::{self, BufReader, BufWriter, Read, Write};

fn deflate_bytes(input: &[u8], level: u32) -> Result<Vec<u8>> {
    if level > 9 {
        bail!("deflate level out of range: {level} (expected 0..=9)");
    }
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::new(level));
    encoder
        .write_all(input)
        .context("zlib deflate write failed")?;
    encoder.finish().context("zlib deflate finish failed")
}

fn inflate_bytes(input: &[u8]) -> Result<Vec<u8>> {
    let mut decoder = ZlibDecoder::new(input);
    let mut output = Vec::new();
    decoder
        .read_to_end(&mut output)
        .context("zlib inflate failed")?;
    Ok(output)
}

fn read_header_or_eof<R: Read>(reader: &mut R, buf: &mut [u8; 6]) -> Result<bool> {
    let mut read = 0usize;
    while read < buf.len() {
        let n = reader.read(&mut buf[read..]).context("read batch header")?;
        if n == 0 {
            if read == 0 {
                return Ok(false);
            }
            bail!("truncated batch header ({read}/{} bytes)", buf.len());
        }
        read += n;
    }
    Ok(true)
}

/// Framed stdin/stdout mode: repeats `[u8 op (1=deflate, 2=inflate)][u8 level][u32be len][payload]`
/// requests and emits `[u32be len][payload]` responses so callers avoid spawning one process per PNG.
fn run_batch() -> Result<()> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = BufWriter::new(stdout.lock());
    let mut header = [0u8; 6];
    while read_header_or_eof(&mut reader, &mut header)? {
        let op = header[0];
        let level = u32::from(header[1]);
        let len = u32::from_be_bytes([header[2], header[3], header[4], header[5]]) as usize;
        let mut payload = vec![0u8; len];
        reader
            .read_exact(&mut payload)
            .with_context(|| format!("read batch payload ({len} bytes)"))?;
        let out = match op {
            1 => deflate_bytes(&payload, level)?,
            2 => inflate_bytes(&payload)?,
            other => bail!("unknown batch op: {other}"),
        };
        let out_len = u32::try_from(out.len()).context("batch output exceeds u32 length")?;
        writer
            .write_all(&out_len.to_be_bytes())
            .context("write batch response length")?;
        writer
            .write_all(&out)
            .context("write batch response payload")?;
    }
    writer.flush().context("flush batch output")?;
    Ok(())
}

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
            let mut input = Vec::new();
            io::stdin()
                .read_to_end(&mut input)
                .context("failed to read stdin")?;
            let output = deflate_bytes(&input, level)?;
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
            let output = inflate_bytes(&input)?;
            io::stdout()
                .write_all(&output)
                .context("failed to write stdout")?;
            Ok(())
        }
        Some("batch") => run_batch(),
        _ => bail!("usage: png-tool <deflate [0..9] | inflate | batch>"),
    }
}
