//! Optional unattended `/forgot-password` delivery channel. Delivery is
//! operator-targeted (webhook or operator SMTP mailbox), never sent to an
//! unverified user-supplied address because accounts have no verified email
//! column. Both transports use a 5 s timeout and failures are swallowed by the
//! HTTP layer so `/forgot-password` stays constant-time and non-enumerating.

use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;

use base64::Engine;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::TcpStream;
use tokio_rustls::rustls::{ClientConfig, RootCertStore};
use tokio_rustls::TlsConnector;

use crate::messages::reset_delivery as msg;

const DELIVERY_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_SMTP_LINE: usize = 4 * 1024;

#[derive(Debug, Clone)]
pub struct SmtpSettings {
    pub host: String,
    pub port: u16,
    pub from: String,
    pub to: String,
    pub username: String,
    pub password: String,
    /// `starttls` (default), `none` (local trusted relay), or `implicit`.
    pub tls: String,
}

impl SmtpSettings {
    pub fn from_env() -> Option<Self> {
        let host = std::env::var("VOFFICE_RESET_SMTP_HOST")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())?;
        let from = std::env::var("VOFFICE_RESET_SMTP_FROM")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())?;
        let to = std::env::var("VOFFICE_RESET_SMTP_TO")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())?;
        let port = std::env::var("VOFFICE_RESET_SMTP_PORT")
            .ok()
            .and_then(|v| v.trim().parse::<u16>().ok())
            .unwrap_or(587);
        let tls = std::env::var("VOFFICE_RESET_SMTP_TLS")
            .ok()
            .map(|v| v.trim().to_ascii_lowercase())
            .filter(|v| matches!(v.as_str(), "starttls" | "none" | "implicit"))
            .unwrap_or_else(|| "starttls".to_string());
        Some(SmtpSettings {
            host,
            port,
            from,
            to,
            username: std::env::var("VOFFICE_RESET_SMTP_USERNAME").unwrap_or_default(),
            password: std::env::var("VOFFICE_RESET_SMTP_PASSWORD").unwrap_or_default(),
            tls,
        })
    }
}

pub fn webhook_url() -> Option<String> {
    std::env::var("VOFFICE_RESET_WEBHOOK_URL")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

pub fn webhook_token() -> Option<String> {
    std::env::var("VOFFICE_RESET_WEBHOOK_TOKEN")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// True when at least one unattended delivery channel is configured.
pub fn delivery_enabled() -> bool {
    webhook_url().is_some() || SmtpSettings::from_env().is_some()
}

/// Base URL used in minted links; `VOFFICE_PUBLIC_URL` overrides the request
/// origin for deployments behind a proxy or separate canonical hostname.
pub fn public_base(origin: &url::Url) -> String {
    std::env::var("VOFFICE_PUBLIC_URL")
        .ok()
        .map(|v| v.trim().trim_end_matches('/').to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| origin.as_str().trim_end_matches('/').to_string())
}

pub fn reset_link(base: &str, token: &str) -> String {
    format!(
        "{}/reset?token={}",
        base.trim_end_matches('/'),
        token.trim()
    )
}

/// Deliver a reset link out-of-band. Never logs the token or URL.
pub async fn deliver(username: &str, reset_url: &str, expires_at: i64) -> Result<(), String> {
    let uri = webhook_url();
    if let Some(uri) = uri.as_deref() {
        match send_webhook(uri, username, reset_url, expires_at).await {
            Ok(()) => return Ok(()),
            Err(err) => {
                tracing::warn!(channel = "webhook", %err, "reset delivery failed");
                if SmtpSettings::from_env().is_none() {
                    return Err(err);
                }
            }
        }
    }
    if let Some(smtp) = SmtpSettings::from_env() {
        let sent =
            tokio::time::timeout(DELIVERY_TIMEOUT, send_smtp(&smtp, username, reset_url)).await;
        return match sent {
            Ok(Ok(())) => Ok(()),
            Ok(Err(err)) => {
                tracing::warn!(channel = "smtp", %err, "reset delivery failed");
                Err(err)
            }
            Err(_) => {
                tracing::warn!(channel = "smtp", "reset delivery timed out");
                Err(msg::TIMEOUT.into())
            }
        };
    }
    Err(msg::NO_CHANNEL.into())
}

async fn send_webhook(
    uri: &str,
    username: &str,
    reset_url: &str,
    expires_at: i64,
) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .timeout(DELIVERY_TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?;
    let payload = serde_json::json!({
        "event": "password_reset",
        "username": username,
        "resetUrl": reset_url,
        "expiresAt": expires_at,
        "expiresInSeconds": super::reset::RESET_TOKEN_TTL_SECS,
    });
    let mut req = client
        .post(uri)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(payload.to_string());
    if let Some(token) = webhook_token() {
        req = req.bearer_auth(token);
    }
    // `reqwest::Error` can embed the destination URL (which may contain an
    // operator webhook token in its path/query); strip it before the error is
    // logged by the caller.
    let resp = req
        .send()
        .await
        .map_err(|e| msg::webhook_request_failed(&e.without_url()))?;
    if resp.status().is_success() {
        Ok(())
    } else {
        Err(msg::webhook_http_status(resp.status().as_u16()))
    }
}

enum SmtpStream {
    Plain(TcpStream),
    Tls(Box<tokio_rustls::client::TlsStream<TcpStream>>),
}

impl AsyncRead for SmtpStream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            SmtpStream::Plain(s) => Pin::new(s).poll_read(cx, buf),
            SmtpStream::Tls(s) => Pin::new(s.as_mut()).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for SmtpStream {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        match self.get_mut() {
            SmtpStream::Plain(s) => Pin::new(s).poll_write(cx, buf),
            SmtpStream::Tls(s) => Pin::new(s.as_mut()).poll_write(cx, buf),
        }
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            SmtpStream::Plain(s) => Pin::new(s).poll_flush(cx),
            SmtpStream::Tls(s) => Pin::new(s.as_mut()).poll_flush(cx),
        }
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            SmtpStream::Plain(s) => Pin::new(s).poll_shutdown(cx),
            SmtpStream::Tls(s) => Pin::new(s.as_mut()).poll_shutdown(cx),
        }
    }
}

#[allow(deprecated)]
fn tls_connector(host: &str) -> Result<TlsConnector, String> {
    static CONNECTOR: std::sync::OnceLock<TlsConnector> = std::sync::OnceLock::new();
    let _ = host;
    if let Some(cached) = CONNECTOR.get() {
        return Ok(cached.clone());
    }
    let mut roots = RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let provider = std::sync::Arc::new(tokio_rustls::rustls::crypto::ring::default_provider());
    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| msg::tls_config_error(&e))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    let connector = TlsConnector::from(std::sync::Arc::new(config));
    Ok(CONNECTOR.get_or_init(|| connector).clone())
}

async fn upgrade_tls(stream: SmtpStream, host: &str) -> Result<SmtpStream, String> {
    let SmtpStream::Plain(plain) = stream else {
        return Err(msg::TLS_ALREADY_ACTIVE.into());
    };
    let connector = tls_connector(host)?;
    let server_name = tokio_rustls::rustls::pki_types::ServerName::try_from(host.to_string())
        .map_err(|_| msg::SMTP_HOST_INVALID.to_string())?;
    let tls = connector
        .connect(server_name, plain)
        .await
        .map_err(|e| msg::tls_connect_error(&e))?;
    Ok(SmtpStream::Tls(Box::new(tls)))
}

async fn read_line(stream: &mut SmtpStream) -> Result<String, String> {
    let mut bytes = Vec::with_capacity(64);
    loop {
        if bytes.len() > MAX_SMTP_LINE {
            return Err(msg::SMTP_LINE_TOO_LONG.into());
        }
        let mut byte = [0u8; 1];
        let n = stream.read(&mut byte).await.map_err(|e| e.to_string())?;
        if n == 0 {
            return Err(msg::SMTP_CONNECTION_CLOSED.into());
        }
        bytes.push(byte[0]);
        if byte[0] == b'\n' {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&bytes).trim_end().to_string())
}

async fn read_response(stream: &mut SmtpStream) -> Result<(u16, String), String> {
    let mut text = String::new();
    let code = loop {
        let line = read_line(stream).await?;
        if line.len() < 3 {
            return Err(msg::SMTP_RESPONSE_MALFORMED.into());
        }
        let code = line[..3]
            .parse::<u16>()
            .map_err(|_| msg::SMTP_CODE_INVALID)?;
        let continuation = line.as_bytes().get(3) == Some(&b'-');
        text.push_str(&line[4.min(line.len())..]);
        text.push('\n');
        if !continuation {
            break code;
        }
    };
    Ok((code, text.trim_end().to_string()))
}

async fn command(stream: &mut SmtpStream, line: &str) -> Result<(u16, String), String> {
    stream
        .write_all(format!("{line}\r\n").as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    stream.flush().await.map_err(|e| e.to_string())?;
    read_response(stream).await
}

async fn expect(stream: &mut SmtpStream, line: &str, codes: &[u16]) -> Result<(), String> {
    let (code, _text) = command(stream, line).await?;
    if codes.contains(&code) {
        Ok(())
    } else {
        // Do not echo unbounded/untrusted SMTP server text into logs.
        Err(msg::smtp_rejected(code))
    }
}

// Strip control characters (including CR/LF) to prevent SMTP header or command injection.
fn sanitize_header(value: &str) -> String {
    value
        .chars()
        .filter(|c| !c.is_control())
        .take(512)
        .collect()
}

async fn send_smtp(smtp: &SmtpSettings, username: &str, reset_url: &str) -> Result<(), String> {
    let addr = format!("{}:{}", smtp.host, smtp.port);
    let plain = TcpStream::connect(&addr)
        .await
        .map_err(|e| msg::connect_error(&e))?;
    let mut stream = if smtp.tls == "implicit" {
        upgrade_tls(SmtpStream::Plain(plain), &smtp.host).await?
    } else {
        SmtpStream::Plain(plain)
    };
    let (greeting, _) = read_response(&mut stream).await?;
    if greeting != 220 {
        return Err(msg::smtp_greeting_code(greeting));
    }
    let ehlo_host = "voffice.local";
    expect(&mut stream, &format!("EHLO {ehlo_host}"), &[250]).await?;
    if smtp.tls == "starttls" {
        expect(&mut stream, "STARTTLS", &[220]).await?;
        stream = upgrade_tls(stream, &smtp.host).await?;
        expect(&mut stream, &format!("EHLO {ehlo_host}"), &[250]).await?;
    }
    if !smtp.username.is_empty() {
        let creds = format!("\0{}\0{}", smtp.username, smtp.password);
        let token = base64::engine::general_purpose::STANDARD.encode(creds.as_bytes());
        expect(&mut stream, &format!("AUTH PLAIN {token}"), &[235]).await?;
    }
    expect(
        &mut stream,
        &format!("MAIL FROM:<{}>", sanitize_header(&smtp.from)),
        &[250],
    )
    .await?;
    expect(
        &mut stream,
        &format!("RCPT TO:<{}>", sanitize_header(&smtp.to)),
        &[250, 251],
    )
    .await?;
    expect(&mut stream, "DATA", &[354]).await?;
    let body = msg::email_message(
        &sanitize_header(&smtp.from),
        &sanitize_header(&smtp.to),
        &sanitize_header(username),
        reset_url,
    );
    // RFC 5321 dot-stuffing prevents body lines starting with '.' from terminating DATA early.
    for line in body.replace('\r', "").split('\n') {
        let stuffed = if line.starts_with('.') {
            format!(".{line}\r\n")
        } else {
            format!("{line}\r\n")
        };
        stream
            .write_all(stuffed.as_bytes())
            .await
            .map_err(|e| e.to_string())?;
    }
    stream
        .write_all(b".\r\n")
        .await
        .map_err(|e| e.to_string())?;
    stream.flush().await.map_err(|e| e.to_string())?;
    let (code, _text) = read_response(&mut stream).await?;
    if code != 250 {
        return Err(msg::smtp_data_rejected(code));
    }
    let _ = command(&mut stream, "QUIT").await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reset_link_joins_without_double_slash() {
        assert_eq!(
            reset_link("https://office.example/", "abc123"),
            "https://office.example/reset?token=abc123"
        );
    }

    #[test]
    fn header_sanitizer_strips_controls() {
        assert_eq!(sanitize_header("a\r\nBcc: evil"), "aBcc: evil");
    }

    #[tokio::test]
    async fn smtp_plain_delivery_speaks_the_expected_commands() {
        use tokio::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            sock.write_all(b"220 test ESMTP\r\n").await.unwrap();
            let mut collected = String::new();
            let mut transcript = String::new();
            let mut buf = [0u8; 4096];
            let mut data_mode = false;
            loop {
                let n = sock.read(&mut buf).await.unwrap();
                if n == 0 {
                    break;
                }
                let chunk = String::from_utf8_lossy(&buf[..n]).to_string();
                transcript.push_str(&chunk);
                collected.push_str(&chunk);
                if data_mode {
                    if collected.contains("\r\n.\r\n") || collected.ends_with("\r\n.\r\n") {
                        sock.write_all(b"250 Queued\r\n").await.unwrap();
                        collected.clear();
                        data_mode = false;
                    }
                    continue;
                }
                if collected.contains("EHLO voffice.local") {
                    sock.write_all(b"250-test\r\n250 OK\r\n").await.unwrap();
                    collected.clear();
                } else if collected.contains("MAIL FROM:") || collected.contains("RCPT TO:") {
                    sock.write_all(b"250 OK\r\n").await.unwrap();
                    collected.clear();
                } else if collected.contains("DATA\r\n") {
                    sock.write_all(b"354 End data\r\n").await.unwrap();
                    collected.clear();
                    data_mode = true;
                } else if collected.contains("QUIT") {
                    sock.write_all(b"221 Bye\r\n").await.unwrap();
                    break;
                }
            }
            transcript
        });
        let settings = SmtpSettings {
            host: "127.0.0.1".into(),
            port,
            from: "bot@example.test".into(),
            to: "keeper@example.test".into(),
            username: String::new(),
            password: String::new(),
            tls: "none".into(),
        };
        send_smtp(&settings, "maya", "https://office.example/reset?token=tok")
            .await
            .unwrap();
        let transcript = server.await.unwrap();
        assert!(transcript.contains("A password reset"));
    }

    #[tokio::test]
    async fn smtp_rejection_error_does_not_echo_untrusted_server_text() {
        use tokio::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            sock.write_all(b"220 test ESMTP\r\n").await.unwrap();
            let mut buf = [0u8; 4096];
            loop {
                let n = sock.read(&mut buf).await.unwrap();
                if n == 0 {
                    break;
                }
                let chunk = String::from_utf8_lossy(&buf[..n]);
                if chunk.contains("EHLO") || chunk.contains("MAIL FROM:") {
                    sock.write_all(b"250 OK\r\n").await.unwrap();
                } else if chunk.contains("RCPT TO:") {
                    sock.write_all(b"550 SECRET-REJECT-MARKER\r\n")
                        .await
                        .unwrap();
                    break;
                }
            }
        });
        let settings = SmtpSettings {
            host: "127.0.0.1".into(),
            port,
            from: "bot@example.test".into(),
            to: "keeper@example.test".into(),
            username: String::new(),
            password: String::new(),
            tls: "none".into(),
        };
        let err = send_smtp(
            &settings,
            "maya",
            "https://office.example/reset?token=topsecret",
        )
        .await
        .unwrap_err();
        assert!(err.contains("smtp rejected with code 550"), "{err}");
        assert!(!err.contains("SECRET-REJECT-MARKER"), "{err}");
        assert!(!err.contains("topsecret"), "{err}");
        let _ = server.await;
    }

    #[tokio::test]
    async fn webhook_error_strips_token_bearing_url() {
        use tokio::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let _ = sock.read(&mut buf).await;
            sock.write_all(b"HTTP/1.1 500 Internal Server Error\r\ncontent-length: 0\r\n\r\n")
                .await
                .unwrap();
        });
        let uri = format!("http://{addr}/hook/secret-path-token");
        let err = send_webhook(&uri, "maya", "https://office.example/reset?token=tok", 123)
            .await
            .unwrap_err();
        assert_eq!(err, "webhook http 500");
        assert!(!err.contains("secret-path-token"));
        let _ = server.await;

        // Connection failure must also never embed the token-bearing URL.
        let closed = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_addr = closed.local_addr().unwrap();
        drop(closed);
        let uri = format!("http://{dead_addr}/hook/secret-path-token");
        let err = send_webhook(&uri, "maya", "https://office.example/reset?token=tok", 123)
            .await
            .unwrap_err();
        assert!(err.starts_with("webhook request failed"), "{err}");
        assert!(!err.contains("secret-path-token"), "{err}");
    }

    #[tokio::test]
    async fn smtp_data_stage_rejection_does_not_echo_server_text() {
        use tokio::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            sock.write_all(b"220 test ESMTP\r\n").await.unwrap();
            let mut collected = String::new();
            let mut buf = [0u8; 4096];
            let mut in_data = false;
            loop {
                let n = sock.read(&mut buf).await.unwrap();
                if n == 0 {
                    break;
                }
                collected.push_str(&String::from_utf8_lossy(&buf[..n]));
                if in_data {
                    if collected.contains("\r\n.\r\n") {
                        sock.write_all(b"550 SECRET-DATA-MARKER\r\n").await.unwrap();
                        break;
                    }
                    continue;
                }
                if collected.contains("EHLO")
                    || collected.contains("MAIL FROM:")
                    || collected.contains("RCPT TO:")
                {
                    sock.write_all(b"250 OK\r\n").await.unwrap();
                    collected.clear();
                } else if collected.contains("DATA\r\n") {
                    sock.write_all(b"354 End data\r\n").await.unwrap();
                    collected.clear();
                    in_data = true;
                }
            }
        });
        let settings = SmtpSettings {
            host: "127.0.0.1".into(),
            port,
            from: "bot@example.test".into(),
            to: "keeper@example.test".into(),
            username: String::new(),
            password: String::new(),
            tls: "none".into(),
        };
        let err = send_smtp(
            &settings,
            "maya",
            "https://office.example/reset?token=topsecret",
        )
        .await
        .unwrap_err();
        assert_eq!(err, "smtp data rejected with code 550");
        assert!(!err.contains("SECRET-DATA-MARKER"));
        let _ = server.await;
    }
}
