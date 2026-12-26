//! App icons, downloaded from the TV itself and turned into data URLs.
//!
//! An icon is kept only when it comes from the host of the TV (also after
//! every redirect), within [`MAX_ICON_BYTES`]. Over `https` the certificate
//! must have the fingerprint of the connection. Any failure yields no icon.

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::connection::{tls_connect, Peer};

/// Largest icon accepted, in bytes.
pub const MAX_ICON_BYTES: usize = 512 * 1024;

const MAX_REDIRECTS: usize = 3;
const MAX_HEAD_BYTES: usize = 16 * 1024;

/// A parsed `http` or `https` URL.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Target {
    secure: bool,
    host: String,
    port: u16,
    /// Path and query, starting with `/`.
    path: String,
}

impl Target {
    fn parse(url: &str) -> Option<Target> {
        let (scheme, rest) = url.split_once("://")?;
        let secure = match scheme.to_ascii_lowercase().as_str() {
            "http" => false,
            "https" => true,
            _ => return None,
        };
        let (authority, path) = match rest.find(['/', '?', '#']) {
            Some(at) => rest.split_at(at),
            None => (rest, "/"),
        };
        if authority.is_empty() || authority.contains('@') {
            return None;
        }
        let (host, port) = if let Some(inner) = authority.strip_prefix('[') {
            let (host, after) = inner.split_once(']')?;
            (host, after.strip_prefix(':'))
        } else {
            match authority.rsplit_once(':') {
                Some((host, port)) => (host, Some(port)),
                None => (authority, None),
            }
        };
        let port = match port {
            Some(port) => port.parse().ok()?,
            None if secure => 443,
            None => 80,
        };
        let path = path.split('#').next().unwrap_or_default();
        let path = if path.starts_with('/') {
            path.to_owned()
        } else {
            format!("/{path}")
        };
        Some(Target {
            secure,
            host: host.to_ascii_lowercase(),
            port,
            path,
        })
    }

    /// Where a `Location` header points, relative to this URL.
    fn follow(&self, location: &str) -> Option<Target> {
        if location.contains("://") {
            Target::parse(location)
        } else if let Some(rest) = location.strip_prefix("//") {
            let scheme = if self.secure { "https" } else { "http" };
            Target::parse(&format!("{scheme}://{rest}"))
        } else if location.starts_with('/') {
            Some(Target {
                path: location.split('#').next().unwrap_or_default().to_owned(),
                ..self.clone()
            })
        } else {
            None
        }
    }

    fn address(&self) -> String {
        if self.host.contains(':') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }
}

struct Response {
    status: u16,
    location: Option<String>,
    content_type: Option<String>,
    body: Vec<u8>,
}

/// Downloads the icon at `url` from the TV as a data URL, or `None`.
pub(crate) async fn fetch(peer: &Peer, url: &str) -> Option<String> {
    let mut target = Target::parse(url)?;
    for _ in 0..=MAX_REDIRECTS {
        if !target.host.eq_ignore_ascii_case(&peer.host) {
            return None;
        }
        let response = get(peer, &target).await?;
        match response.status {
            200 => return data_url(response.content_type.as_deref(), &response.body),
            301 | 302 | 303 | 307 | 308 => {
                target = target.follow(response.location.as_deref()?)?;
            }
            _ => return None,
        }
    }
    None
}

async fn get(peer: &Peer, target: &Target) -> Option<Response> {
    let address = target.address();
    if target.secure {
        let (tls, _) = tls_connect(&address, &peer.fingerprint).await.ok()?;
        exchange(tls, target).await
    } else {
        let tcp = TcpStream::connect(&address).await.ok()?;
        exchange(tcp, target).await
    }
}

/// One HTTP/1.0 exchange (no chunked bodies), reading at most the limits.
async fn exchange<S>(mut stream: S, target: &Target) -> Option<Response>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let default_port = if target.secure { 443 } else { 80 };
    let host = if target.port == default_port {
        target.address().rsplit_once(':')?.0.to_owned()
    } else {
        target.address()
    };
    let request = format!(
        "GET {} HTTP/1.0\r\nHost: {host}\r\nAccept: image/*\r\nConnection: close\r\n\r\n",
        target.path
    );
    stream.write_all(request.as_bytes()).await.ok()?;

    let mut raw = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut head: Option<(usize, Response, Option<usize>)> = None;
    loop {
        let n = match stream.read(&mut chunk).await {
            Ok(n) => n,
            // A TLS peer closing without close_notify: the body ends here.
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => 0,
            Err(_) => return None,
        };
        if n == 0 {
            break;
        }
        raw.extend_from_slice(&chunk[..n]);
        if head.is_none() {
            match raw.windows(4).position(|w| w == b"\r\n\r\n") {
                Some(end) => {
                    let (response, length) = parse_head(&raw[..end])?;
                    if length.is_some_and(|l| l > MAX_ICON_BYTES) {
                        return None;
                    }
                    head = Some((end + 4, response, length));
                }
                None if raw.len() > MAX_HEAD_BYTES => return None,
                None => continue,
            }
        }
        if let Some((start, _, length)) = &head {
            let body = raw.len() - start;
            if body > MAX_ICON_BYTES {
                return None;
            }
            if length.is_some_and(|l| body >= l) {
                break;
            }
        }
    }
    let (start, mut response, length) = head?;
    let mut body = raw.split_off(start);
    if let Some(length) = length {
        if body.len() < length {
            return None;
        }
        body.truncate(length);
    }
    response.body = body;
    Some(response)
}

fn parse_head(head: &[u8]) -> Option<(Response, Option<usize>)> {
    let text = std::str::from_utf8(head).ok()?;
    let mut lines = text.split("\r\n");
    let status = lines.next()?.split_whitespace().nth(1)?.parse().ok()?;
    let mut response = Response {
        status,
        location: None,
        content_type: None,
        body: Vec::new(),
    };
    let mut length = None;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        let value = value.trim();
        match name.trim().to_ascii_lowercase().as_str() {
            "content-length" => length = Some(value.parse().ok()?),
            "location" => response.location = Some(value.to_owned()),
            "content-type" => response.content_type = Some(value.to_owned()),
            // HTTP/1.0 was asked: a chunked body is not expected.
            "transfer-encoding" if !value.eq_ignore_ascii_case("identity") => return None,
            _ => {}
        }
    }
    Some((response, length))
}

/// `data:<mime>;base64,…` for an image, `None` for anything else.
fn data_url(content_type: Option<&str>, body: &[u8]) -> Option<String> {
    if body.is_empty() || body.len() > MAX_ICON_BYTES {
        return None;
    }
    let declared = content_type
        .and_then(|t| t.split(';').next())
        .map(|t| t.trim().to_ascii_lowercase())
        .filter(|t| {
            t.strip_prefix("image/").is_some_and(|sub| {
                !sub.is_empty()
                    && sub
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
            })
        });
    let mime = declared.or_else(|| sniff(body).map(str::to_owned))?;
    Some(format!("data:{mime};base64,{}", base64(body)))
}

fn sniff(body: &[u8]) -> Option<&'static str> {
    if body.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if body.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if body.starts_with(b"GIF8") {
        Some("image/gif")
    } else if body.len() >= 12 && body.starts_with(b"RIFF") && &body[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for group in bytes.chunks(3) {
        let b = [
            group[0],
            group.get(1).copied().unwrap_or(0),
            group.get(2).copied().unwrap_or(0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for (i, shift) in [18u32, 12, 6, 0].into_iter().enumerate() {
            if i <= group.len() {
                out.push(char::from(ALPHABET[((n >> shift) & 63) as usize]));
            } else {
                out.push('=');
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_the_standard_alphabet() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64(&[0xFB, 0xFF]), "+/8=");
    }

    #[test]
    fn parses_and_follows_urls() {
        let t = Target::parse("http://192.168.1.4:3000/icons/a.png?x=1").expect("url");
        assert_eq!(t.host, "192.168.1.4");
        assert_eq!(t.port, 3000);
        assert_eq!(t.path, "/icons/a.png?x=1");
        assert!(!t.secure);
        let s = Target::parse("https://[fe80::1]/i.png").expect("url");
        assert_eq!((s.host.as_str(), s.port, s.secure), ("fe80::1", 443, true));
        assert_eq!(s.address(), "[fe80::1]:443");
        assert_eq!(Target::parse("ftp://h/x"), None);
        assert_eq!(Target::parse("http://user@h/x"), None);
        assert_eq!(t.follow("/other.png").expect("relative").path, "/other.png");
        assert_eq!(
            t.follow("//evil.example/x").expect("scheme-relative").host,
            "evil.example"
        );
        assert_eq!(t.follow("other.png"), None);
    }

    #[test]
    fn data_url_keeps_only_images() {
        let png = b"\x89PNG\r\n\x1a\nrest";
        assert_eq!(
            data_url(None, png).as_deref(),
            Some("data:image/png;base64,iVBORw0KGgpyZXN0")
        );
        assert!(data_url(Some("image/jpeg; q=1"), b"x")
            .expect("declared")
            .starts_with("data:image/jpeg;base64,"));
        assert_eq!(data_url(Some("text/html"), b"<html>"), None);
        assert_eq!(data_url(Some("image/png"), b""), None);
        assert_eq!(
            data_url(Some("image/png"), &vec![0; MAX_ICON_BYTES + 1]),
            None
        );
    }
}
