//! Async [`BlobStore`] adapters:
//! - [`LocalFsBlobStore`] (default): content-addressed files under
//!   `<DATA_DIR>/attachments/<sha256>` accessed via `tokio::fs` so HTTP
//!   handlers never block Tokio worker threads.
//! - [`S3BlobStore`] (cloud opt-in): AWS SigV4 compatible with AWS S3,
//!   Cloudflare R2, Backblaze B2, and MinIO using existing `hmac`/`sha2`/
//!   `reqwest` dependencies (zero extra SDK crates).

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};

use crate::app::ports::{
    BlobError, BlobMeta, BlobStore, BoxFuture, PresignedDownload, PresignedUpload,
};

type HmacSha256 = Hmac<Sha256>;

fn sha256_hex(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    hex_lower(&h.finalize())
}

fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = HmacSha256::new_from_slice(key).expect("hmac accepts any key length");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

fn safe_rel_key(key: &str) -> Option<PathBuf> {
    if key.is_empty() || key.starts_with('/') || key.contains('\\') {
        return None;
    }
    let mut out = PathBuf::new();
    for seg in key.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return None;
        }
        out.push(seg);
    }
    Some(out)
}

/// Async local filesystem blob store (`<DATA_DIR>/attachments/<key>`).
#[derive(Clone)]
pub struct LocalFsBlobStore {
    root: PathBuf,
}

impl LocalFsBlobStore {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            root: data_dir.join("attachments"),
        }
    }

    pub fn from_root(root: PathBuf) -> Self {
        Self { root }
    }

    fn resolve(&self, key: &str) -> Result<PathBuf, BlobError> {
        let rel = safe_rel_key(key).ok_or_else(|| BlobError::Io("invalid blob key".into()))?;
        Ok(self.root.join(rel))
    }
}

impl BlobStore for LocalFsBlobStore {
    fn backend_name(&self) -> &'static str {
        "local"
    }

    fn put<'a>(
        &'a self,
        key: &'a str,
        bytes: Vec<u8>,
        _content_type: &'a str,
    ) -> BoxFuture<'a, Result<(), BlobError>> {
        Box::pin(async move {
            let final_path = self.resolve(key)?;
            if tokio::fs::metadata(&final_path).await.is_ok() {
                return Ok(());
            }
            let parent = final_path
                .parent()
                .ok_or_else(|| BlobError::Io("invalid blob parent".into()))?;
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|e| BlobError::Io(e.to_string()))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = tokio::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700))
                    .await;
            }
            let tmp = final_path.with_extension(format!("tmp.{}", crate::session::new_id()));
            tokio::fs::write(&tmp, &bytes)
                .await
                .map_err(|e| BlobError::Io(e.to_string()))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ =
                    tokio::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600)).await;
            }
            if let Err(e) = tokio::fs::rename(&tmp, &final_path).await {
                let _ = tokio::fs::remove_file(&tmp).await;
                if tokio::fs::metadata(&final_path).await.is_err() {
                    return Err(BlobError::Io(e.to_string()));
                }
            }
            Ok(())
        })
    }

    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Option<Vec<u8>>, BlobError>> {
        Box::pin(async move {
            let path = self.resolve(key)?;
            match tokio::fs::read(&path).await {
                Ok(bytes) => Ok(Some(bytes)),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(e) => Err(BlobError::Io(e.to_string())),
            }
        })
    }

    fn get_prefix<'a>(
        &'a self,
        key: &'a str,
        max_bytes: usize,
    ) -> BoxFuture<'a, Result<Option<Vec<u8>>, BlobError>> {
        Box::pin(async move {
            use tokio::io::AsyncReadExt;
            let path = self.resolve(key)?;
            let file = match tokio::fs::File::open(&path).await {
                Ok(f) => f,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(e) => return Err(BlobError::Io(e.to_string())),
            };
            let mut buf = Vec::new();
            file.take(max_bytes as u64)
                .read_to_end(&mut buf)
                .await
                .map_err(|e| BlobError::Io(e.to_string()))?;
            Ok(Some(buf))
        })
    }

    fn head<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Option<BlobMeta>, BlobError>> {
        Box::pin(async move {
            let path = self.resolve(key)?;
            match tokio::fs::metadata(&path).await {
                Ok(meta) => Ok(Some(BlobMeta {
                    key: key.to_string(),
                    size: meta.len(),
                    content_type: "application/octet-stream".into(),
                })),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(e) => Err(BlobError::Io(e.to_string())),
            }
        })
    }

    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<(), BlobError>> {
        Box::pin(async move {
            let path = self.resolve(key)?;
            match tokio::fs::remove_file(&path).await {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(BlobError::Io(e.to_string())),
            }
        })
    }
}

/// Configuration for S3-compatible object storage (AWS S3, R2, B2, MinIO).
#[derive(Clone)]
pub struct S3BlobConfig {
    pub endpoint: String,
    pub bucket: String,
    pub region: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    pub prefix: String,
    pub force_path_style: bool,
}

impl std::fmt::Debug for S3BlobConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("S3BlobConfig")
            .field("endpoint", &self.endpoint)
            .field("bucket", &self.bucket)
            .field("region", &self.region)
            .field("prefix", &self.prefix)
            .field("force_path_style", &self.force_path_style)
            .field("access_key_id", &"<redacted>")
            .field("secret_access_key", &"<redacted>")
            .finish()
    }
}

impl S3BlobConfig {
    /// Load from env when `VOFFICE_BLOB_BACKEND=s3`. Returns `Ok(None)` when
    /// local disk is selected (default).
    pub fn from_env() -> Result<Option<Self>, String> {
        let backend = std::env::var("VOFFICE_BLOB_BACKEND")
            .ok()
            .map(|v| v.trim().to_ascii_lowercase())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "local".into());
        match backend.as_str() {
            "local" | "fs" => return Ok(None),
            "s3" | "r2" | "minio" => {}
            other => {
                return Err(format!(
                    "unsupported VOFFICE_BLOB_BACKEND '{other}' (expected 'local' or 's3')"
                ))
            }
        }
        let req = |name: &str| {
            std::env::var(name)
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
                .ok_or_else(|| format!("missing required env var {name} for S3 blob backend"))
        };
        let endpoint = req("VOFFICE_S3_ENDPOINT")?
            .trim_end_matches('/')
            .to_string();
        if !(endpoint.starts_with("https://") || endpoint.starts_with("http://")) {
            return Err("VOFFICE_S3_ENDPOINT must start with http:// or https://".into());
        }
        let bucket = req("VOFFICE_S3_BUCKET")?;
        let region = std::env::var("VOFFICE_S3_REGION")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "auto".into());
        let access_key_id = req("VOFFICE_S3_ACCESS_KEY_ID")?;
        let secret_access_key = req("VOFFICE_S3_SECRET_ACCESS_KEY")?;
        let prefix = std::env::var("VOFFICE_S3_PREFIX")
            .ok()
            .map(|v| v.trim().trim_matches('/').to_string())
            .unwrap_or_default();
        let force_path_style = std::env::var("VOFFICE_S3_FORCE_PATH_STYLE")
            .ok()
            .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
            .unwrap_or(true);
        Ok(Some(Self {
            endpoint,
            bucket,
            region,
            access_key_id,
            secret_access_key,
            prefix,
            force_path_style,
        }))
    }
}

/// Pure-Rust AWS SigV4 blob store compatible with S3, R2, B2, and MinIO.
#[derive(Clone)]
pub struct S3BlobStore {
    cfg: Arc<S3BlobConfig>,
    client: reqwest::Client,
}

impl S3BlobStore {
    pub fn new(cfg: S3BlobConfig) -> Result<Self, BlobError> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| BlobError::Io(e.to_string()))?;
        Ok(Self {
            cfg: Arc::new(cfg),
            client,
        })
    }

    fn object_key(&self, key: &str) -> Result<String, BlobError> {
        let _ = safe_rel_key(key).ok_or_else(|| BlobError::Io("invalid blob key".into()))?;
        if self.cfg.prefix.is_empty() {
            Ok(key.to_string())
        } else {
            Ok(format!("{}/{}", self.cfg.prefix, key))
        }
    }

    fn object_url(&self, obj_key: &str) -> Result<(String, String, String), BlobError> {
        let base = url::Url::parse(&self.cfg.endpoint)
            .map_err(|e| BlobError::Io(format!("invalid s3 endpoint: {e}")))?;
        let scheme = base.scheme();
        let base_host = base
            .host_str()
            .ok_or_else(|| BlobError::Io("s3 endpoint missing host".into()))?;
        let port_suffix = base.port().map(|p| format!(":{p}")).unwrap_or_default();
        let encoded_key = encode_path(obj_key);
        let (host_header, canonical_uri) = if self.cfg.force_path_style {
            (
                format!("{base_host}{port_suffix}"),
                format!("/{}/{}", encode_segment(&self.cfg.bucket), encoded_key),
            )
        } else {
            (
                format!("{}.{base_host}{port_suffix}", self.cfg.bucket),
                format!("/{encoded_key}"),
            )
        };
        let full_url = format!("{scheme}://{host_header}{canonical_uri}");
        Ok((full_url, host_header, canonical_uri))
    }

    fn signing_key(&self, date_stamp: &str) -> Vec<u8> {
        let k_date = hmac_sha256(
            format!("AWS4{}", self.cfg.secret_access_key).as_bytes(),
            date_stamp.as_bytes(),
        );
        let k_region = hmac_sha256(&k_date, self.cfg.region.as_bytes());
        let k_service = hmac_sha256(&k_region, b"s3");
        hmac_sha256(&k_service, b"aws4_request")
    }

    fn sign_header_request(
        &self,
        method: &str,
        obj_key: &str,
        payload_hash: &str,
        content_type: Option<&str>,
    ) -> Result<(String, Vec<(String, String)>), BlobError> {
        let (url, host, uri) = self.object_url(obj_key)?;
        let (amz_date, date_stamp) = utc_sigv4_now();
        let mut headers = vec![
            ("host".to_string(), host),
            ("x-amz-content-sha256".to_string(), payload_hash.to_string()),
            ("x-amz-date".to_string(), amz_date.clone()),
        ];
        if let Some(ct) = content_type {
            headers.push(("content-type".to_string(), ct.to_string()));
        }
        headers.sort_by(|a, b| a.0.cmp(&b.0));
        let canonical_headers = headers
            .iter()
            .map(|(k, v)| format!("{k}:{}\n", v.trim()))
            .collect::<String>();
        let signed_headers = headers
            .iter()
            .map(|(k, _)| k.as_str())
            .collect::<Vec<_>>()
            .join(";");
        let canonical_req =
            format!("{method}\n{uri}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}");
        let scope = format!("{date_stamp}/{}/s3/aws4_request", self.cfg.region);
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}",
            sha256_hex(canonical_req.as_bytes())
        );
        let sig = hex_lower(&hmac_sha256(
            &self.signing_key(&date_stamp),
            string_to_sign.as_bytes(),
        ));
        let auth = format!(
            "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={signed_headers}, Signature={sig}",
            self.cfg.access_key_id
        );
        headers.push(("authorization".to_string(), auth));
        Ok((url, headers))
    }

    /// Generate a SigV4 presigned URL (PUT or GET).
    fn presign_url(
        &self,
        method: &str,
        key: &str,
        ttl_secs: u64,
        extra_query: &[(&str, &str)],
    ) -> Result<(String, u64), BlobError> {
        let obj_key = self.object_key(key)?;
        let (base_url, host, uri) = self.object_url(&obj_key)?;
        let ttl = ttl_secs.clamp(30, 3600);
        let now_secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let (amz_date, date_stamp) = utc_sigv4_now();
        let scope = format!("{date_stamp}/{}/s3/aws4_request", self.cfg.region);
        let credential = format!("{}/{scope}", self.cfg.access_key_id);
        let expires = ttl.to_string();
        let mut params: Vec<(String, String)> = vec![
            ("X-Amz-Algorithm".into(), "AWS4-HMAC-SHA256".into()),
            ("X-Amz-Credential".into(), credential),
            ("X-Amz-Date".into(), amz_date.clone()),
            ("X-Amz-Expires".into(), expires),
            ("X-Amz-SignedHeaders".into(), "host".into()),
        ];
        for (k, v) in extra_query {
            params.push(((*k).to_string(), (*v).to_string()));
        }
        params.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        let canonical_query = params
            .iter()
            .map(|(k, v)| format!("{}={}", encode_query(k), encode_query(v)))
            .collect::<Vec<_>>()
            .join("&");
        let canonical_req =
            format!("{method}\n{uri}\n{canonical_query}\nhost:{host}\n\nhost\nUNSIGNED-PAYLOAD");
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}",
            sha256_hex(canonical_req.as_bytes())
        );
        let sig = hex_lower(&hmac_sha256(
            &self.signing_key(&date_stamp),
            string_to_sign.as_bytes(),
        ));
        Ok((
            format!("{base_url}?{canonical_query}&X-Amz-Signature={sig}"),
            now_secs.saturating_add(ttl),
        ))
    }
}

impl BlobStore for S3BlobStore {
    fn backend_name(&self) -> &'static str {
        "s3"
    }

    fn supports_presign(&self) -> bool {
        true
    }

    fn put<'a>(
        &'a self,
        key: &'a str,
        bytes: Vec<u8>,
        content_type: &'a str,
    ) -> BoxFuture<'a, Result<(), BlobError>> {
        Box::pin(async move {
            let obj_key = self.object_key(key)?;
            let payload_hash = sha256_hex(&bytes);
            let (url, headers) =
                self.sign_header_request("PUT", &obj_key, &payload_hash, Some(content_type))?;
            let mut req = self.client.put(url).body(bytes);
            for (k, v) in headers {
                if k != "host" {
                    req = req.header(k, v);
                }
            }
            let resp = req.send().await.map_err(|e| BlobError::Io(e.to_string()))?;
            if resp.status().is_success() {
                Ok(())
            } else {
                Err(BlobError::Io(format!("s3 PUT status {}", resp.status())))
            }
        })
    }

    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Option<Vec<u8>>, BlobError>> {
        Box::pin(async move {
            let obj_key = self.object_key(key)?;
            let (url, headers) =
                self.sign_header_request("GET", &obj_key, "UNSIGNED-PAYLOAD", None)?;
            let mut req = self.client.get(url);
            for (k, v) in headers {
                if k != "host" {
                    req = req.header(k, v);
                }
            }
            let resp = req.send().await.map_err(|e| BlobError::Io(e.to_string()))?;
            if resp.status() == reqwest::StatusCode::NOT_FOUND {
                return Ok(None);
            }
            if !resp.status().is_success() {
                return Err(BlobError::Io(format!("s3 GET status {}", resp.status())));
            }
            let bytes = resp
                .bytes()
                .await
                .map_err(|e| BlobError::Io(e.to_string()))?;
            Ok(Some(bytes.to_vec()))
        })
    }

    fn get_prefix<'a>(
        &'a self,
        key: &'a str,
        max_bytes: usize,
    ) -> BoxFuture<'a, Result<Option<Vec<u8>>, BlobError>> {
        Box::pin(async move {
            let obj_key = self.object_key(key)?;
            let (url, headers) =
                self.sign_header_request("GET", &obj_key, "UNSIGNED-PAYLOAD", None)?;
            let end = max_bytes.saturating_sub(1);
            let mut req = self
                .client
                .get(url)
                .header("range", format!("bytes=0-{end}"));
            for (k, v) in headers {
                if k != "host" {
                    req = req.header(k, v);
                }
            }
            let resp = req.send().await.map_err(|e| BlobError::Io(e.to_string()))?;
            if resp.status() == reqwest::StatusCode::NOT_FOUND {
                return Ok(None);
            }
            if !resp.status().is_success() {
                return Err(BlobError::Io(format!(
                    "s3 Range GET status {}",
                    resp.status()
                )));
            }
            let bytes = resp
                .bytes()
                .await
                .map_err(|e| BlobError::Io(e.to_string()))?;
            Ok(Some(bytes.to_vec()))
        })
    }

    fn head<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Option<BlobMeta>, BlobError>> {
        Box::pin(async move {
            let obj_key = self.object_key(key)?;
            let (url, headers) =
                self.sign_header_request("HEAD", &obj_key, "UNSIGNED-PAYLOAD", None)?;
            let mut req = self.client.head(url);
            for (k, v) in headers {
                if k != "host" {
                    req = req.header(k, v);
                }
            }
            let resp = req.send().await.map_err(|e| BlobError::Io(e.to_string()))?;
            if resp.status() == reqwest::StatusCode::NOT_FOUND {
                return Ok(None);
            }
            if !resp.status().is_success() {
                return Err(BlobError::Io(format!("s3 HEAD status {}", resp.status())));
            }
            let size = resp
                .headers()
                .get(reqwest::header::CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
            let content_type = resp
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("application/octet-stream")
                .to_string();
            Ok(Some(BlobMeta {
                key: key.to_string(),
                size,
                content_type,
            }))
        })
    }

    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<(), BlobError>> {
        Box::pin(async move {
            let obj_key = self.object_key(key)?;
            let (url, headers) =
                self.sign_header_request("DELETE", &obj_key, "UNSIGNED-PAYLOAD", None)?;
            let mut req = self.client.delete(url);
            for (k, v) in headers {
                if k != "host" {
                    req = req.header(k, v);
                }
            }
            let resp = req.send().await.map_err(|e| BlobError::Io(e.to_string()))?;
            if resp.status().is_success() || resp.status() == reqwest::StatusCode::NOT_FOUND {
                Ok(())
            } else {
                Err(BlobError::Io(format!("s3 DELETE status {}", resp.status())))
            }
        })
    }

    fn presign_put<'a>(
        &'a self,
        key: &'a str,
        content_type: &'a str,
        max_bytes: usize,
        ttl_secs: u64,
    ) -> BoxFuture<'a, Result<PresignedUpload, BlobError>> {
        Box::pin(async move {
            let (url, expires_at) = self.presign_url("PUT", key, ttl_secs, &[])?;
            Ok(PresignedUpload {
                url,
                method: "PUT".into(),
                expires_at,
                content_type: content_type.to_string(),
                max_bytes,
            })
        })
    }

    fn presign_get<'a>(
        &'a self,
        key: &'a str,
        content_type: &'a str,
        ttl_secs: u64,
    ) -> BoxFuture<'a, Result<PresignedDownload, BlobError>> {
        Box::pin(async move {
            let (url, expires_at) = self.presign_url(
                "GET",
                key,
                ttl_secs,
                &[
                    ("response-content-type", content_type),
                    ("response-content-disposition", "inline"),
                ],
            )?;
            Ok(PresignedDownload { url, expires_at })
        })
    }
}

/// Build the configured [`BlobStore`] (`local` by default, `s3` when enabled).
pub fn blob_store_from_env(data_dir: &Path) -> Result<Arc<dyn BlobStore>, String> {
    match S3BlobConfig::from_env()? {
        Some(cfg) => Ok(Arc::new(S3BlobStore::new(cfg).map_err(|e| e.to_string())?)),
        None => Ok(Arc::new(LocalFsBlobStore::new(data_dir))),
    }
}

fn encode_segment(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn encode_path(path: &str) -> String {
    path.split('/')
        .map(encode_segment)
        .collect::<Vec<_>>()
        .join("/")
}

fn encode_query(s: &str) -> String {
    encode_segment(s)
}

/// Format current UTC time as `(YYYYMMDDTHHMMSSZ, YYYYMMDD)` without chrono.
fn utc_sigv4_now() -> (String, String) {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hh = rem / 3600;
    let mm = (rem % 3600) / 60;
    let ss = rem % 60;
    let (y, m, d) = civil_from_days(days);
    let date_stamp = format!("{y:04}{m:02}{d:02}");
    let amz_date = format!("{date_stamp}T{hh:02}{mm:02}{ss:02}Z");
    (amz_date, date_stamp)
}

// Howard Hinnant's civil-from-days algorithm (Gregorian calendar).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    (y, m as u32, d as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn local_fs_blob_store_round_trips_and_rejects_traversal() {
        let dir = tempfile::tempdir().unwrap();
        let store = LocalFsBlobStore::new(dir.path());
        store
            .put("voffice-v1/abc", b"hello world".to_vec(), "image/png")
            .await
            .unwrap();
        assert_eq!(
            store.get("voffice-v1/abc").await.unwrap().as_deref(),
            Some(b"hello world".as_slice())
        );
        assert_eq!(
            store
                .get_prefix("voffice-v1/abc", 5)
                .await
                .unwrap()
                .as_deref(),
            Some(b"hello".as_slice())
        );
        assert!(store.head("voffice-v1/abc").await.unwrap().unwrap().size == 11);
        assert!(store.get("../escape").await.is_err());
        store.delete("voffice-v1/abc").await.unwrap();
        assert!(store.get("voffice-v1/abc").await.unwrap().is_none());
    }

    #[test]
    fn s3_presign_produces_valid_sigv4_query() {
        let store = S3BlobStore::new(S3BlobConfig {
            endpoint: "https://s3.example.test".into(),
            bucket: "voffice".into(),
            region: "us-east-1".into(),
            access_key_id: "AKIAEXAMPLE".into(),
            secret_access_key: "secret".into(),
            prefix: "blobs".into(),
            force_path_style: true,
        })
        .unwrap();
        let (url, exp) = store
            .presign_url(
                "GET",
                "voffice-v1/sha",
                120,
                &[("response-content-type", "image/png")],
            )
            .unwrap();
        assert!(url.starts_with("https://s3.example.test/voffice/blobs/voffice-v1/sha?"));
        assert!(url.contains("X-Amz-Algorithm=AWS4-HMAC-SHA256"));
        assert!(url.contains("X-Amz-Signature="));
        assert!(exp > 0);
    }
}
