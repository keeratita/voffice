//! Deterministic release `tar.gz` packager replacing `ops/package_release.py`.
//!
//! Normalises ownership (`root:root`, `0:0`), permissions (`0755` for dirs and
//! executable files, `0644` otherwise), entry order, mtimes (`0`), and gzip
//! compression (`mtime=0`, level `9`, pure-Rust `miniz_oxide`) so repeated
//! builds from identical staging trees yield byte-identical checksums.

use anyhow::{bail, Context, Result};
use flate2::{Compression, GzBuilder};
use std::fs::{self, File};
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

enum EntryKind {
    Dir,
    File,
}

struct Entry {
    rel: String,
    kind: EntryKind,
    full: PathBuf,
}

fn collect_entries(root: &Path, dir: &Path, out: &mut Vec<Entry>) -> Result<()> {
    let mut children: Vec<PathBuf> = Vec::new();
    for entry in fs::read_dir(dir).with_context(|| format!("read_dir {}", dir.display()))? {
        children.push(entry?.path());
    }
    children.sort();
    for path in children {
        let rel_path = path
            .strip_prefix(root)
            .context("entry escaped staging root")?;
        let rel = rel_path
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("/");
        let meta =
            fs::symlink_metadata(&path).with_context(|| format!("stat {}", path.display()))?;
        if meta.is_dir() {
            out.push(Entry {
                rel,
                kind: EntryKind::Dir,
                full: path.clone(),
            });
            collect_entries(root, &path, out)?;
        } else if meta.is_file() {
            out.push(Entry {
                rel,
                kind: EntryKind::File,
                full: path,
            });
        }
    }
    Ok(())
}

fn write_octal(field: &mut [u8], val: u64) {
    let width = field.len();
    let s = format!("{val:0width$o}", width = width.saturating_sub(1));
    let bytes = s.as_bytes();
    let start = width.saturating_sub(1).saturating_sub(bytes.len());
    field.fill(b'0');
    let copy_len = bytes.len().min(width.saturating_sub(1));
    field[start..start + copy_len].copy_from_slice(&bytes[..copy_len]);
    field[width - 1] = 0;
}

fn write_header(
    out: &mut impl Write,
    name: &str,
    mode: u32,
    size: u64,
    typeflag: u8,
) -> Result<()> {
    let name_bytes = name.as_bytes();
    if name_bytes.len() > 100 {
        // Emit GNU @LongLink header for paths longer than 100 bytes.
        let mut long_payload = Vec::with_capacity(name_bytes.len() + 1);
        long_payload.extend_from_slice(name_bytes);
        long_payload.push(0);
        write_header(out, "././@LongLink", 0o644, long_payload.len() as u64, b'L')?;
        out.write_all(&long_payload)?;
        write_padding(out, long_payload.len() as u64)?;
    }

    let mut hdr = [0u8; 512];
    let short_len = name_bytes.len().min(100);
    hdr[..short_len].copy_from_slice(&name_bytes[..short_len]);
    write_octal(&mut hdr[100..108], u64::from(mode));
    write_octal(&mut hdr[108..116], 0); // uid
    write_octal(&mut hdr[116..124], 0); // gid
    write_octal(&mut hdr[124..136], size);
    write_octal(&mut hdr[136..148], 0); // mtime
    hdr[148..156].fill(b' ');
    hdr[156] = typeflag;
    hdr[257..265].copy_from_slice(b"ustar  \0"); // GNU magic/version
    hdr[265..269].copy_from_slice(b"root");
    hdr[297..301].copy_from_slice(b"root");

    let checksum: u32 = hdr.iter().map(|&b| u32::from(b)).sum();
    let chk = format!("{checksum:06o}\0 ");
    hdr[148..156].copy_from_slice(chk.as_bytes());
    out.write_all(&hdr)?;
    Ok(())
}

fn write_padding(out: &mut impl Write, size: u64) -> Result<()> {
    let rem = (size % 512) as usize;
    if rem != 0 {
        let pad = [0u8; 512];
        out.write_all(&pad[..512 - rem])?;
    }
    Ok(())
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() != 2 {
        bail!("usage: package-release STAGING_DIR OUT.tar.gz");
    }
    let staging = PathBuf::from(&args[0]);
    let out_path = PathBuf::from(&args[1]);
    if !staging.is_dir() {
        bail!("staging dir missing: {}", staging.display());
    }
    let out_dir = out_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(out_dir)?;

    let mut entries = Vec::new();
    collect_entries(&staging, &staging, &mut entries)?;
    entries.sort_by(|a, b| a.rel.cmp(&b.rel));

    let tmp_name = format!(
        ".release-{}-{}.tmp",
        std::process::id(),
        out_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("archive")
    );
    let tmp_path = out_dir.join(tmp_name);

    let write_res = (|| -> Result<()> {
        let file =
            File::create(&tmp_path).with_context(|| format!("create {}", tmp_path.display()))?;
        let mut gz = GzBuilder::new().mtime(0).write(file, Compression::best());
        for entry in &entries {
            match entry.kind {
                EntryKind::Dir => {
                    write_header(&mut gz, &entry.rel, 0o755, 0, b'5')?;
                }
                EntryKind::File => {
                    let meta = fs::metadata(&entry.full)?;
                    let mode = if meta.permissions().mode() & 0o100 != 0 {
                        0o755
                    } else {
                        0o644
                    };
                    let data = fs::read(&entry.full)?;
                    write_header(&mut gz, &entry.rel, mode, data.len() as u64, b'0')?;
                    gz.write_all(&data)?;
                    write_padding(&mut gz, data.len() as u64)?;
                }
            }
        }
        // Standard tar end-of-archive marker: two 512-byte zero blocks.
        gz.write_all(&[0u8; 1024])?;
        gz.finish()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }
    fs::rename(&tmp_path, &out_path)
        .with_context(|| format!("rename {} -> {}", tmp_path.display(), out_path.display()))?;
    Ok(())
}
