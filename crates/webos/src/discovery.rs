//! TV discovery over SSDP (UDP M-SEARCH) with the name read from the UPnP
//! device description pointed to by the `LOCATION` header.

use std::collections::HashMap;
use std::io::{self, ErrorKind, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream, ToSocketAddrs, UdpSocket};
use std::time::{Duration, Instant};

/// Standard SSDP multicast destination, for real use on the home network.
pub const SSDP_MULTICAST: SocketAddr =
    SocketAddr::new(IpAddr::V4(Ipv4Addr::new(239, 255, 255, 250)), 1900);

/// Search target answered by LG webOS TVs.
pub const SEARCH_TARGET: &str = "urn:lge-com:service:webos-second-screen:1";

/// A TV found on the network.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tv {
    /// Friendly name from the device description, or the address if missing.
    pub name: String,
    pub address: Ipv4Addr,
}

/// The M-SEARCH request sent to `target`.
pub fn search_request(target: SocketAddr) -> String {
    format!(
        "M-SEARCH * HTTP/1.1\r\nHOST: {target}\r\nMAN: \"ssdp:discover\"\r\nMX: 1\r\nST: {SEARCH_TARGET}\r\n\r\n"
    )
}

/// Sends one M-SEARCH to `target` and collects the answers until `timeout`.
/// Every TV appears once, even if it answers several times.
/// Returns an empty list if nobody answers in time.
pub fn discover(target: SocketAddr, timeout: Duration) -> io::Result<Vec<Tv>> {
    let bind: SocketAddr = if target.ip().is_loopback() {
        (Ipv4Addr::LOCALHOST, 0).into()
    } else {
        (Ipv4Addr::UNSPECIFIED, 0).into()
    };
    let socket = UdpSocket::bind(bind)?;
    socket.send_to(search_request(target).as_bytes(), target)?;

    let deadline = Instant::now() + timeout;
    let mut order: Vec<Ipv4Addr> = Vec::new();
    let mut locations: HashMap<Ipv4Addr, Option<String>> = HashMap::new();
    let mut buf = [0u8; 2048];
    loop {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        socket.set_read_timeout(Some(deadline - now))?;
        let (len, from) = match socket.recv_from(&mut buf) {
            Ok(r) => r,
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => break,
            // ICMP errors from unrelated hosts must not end the search.
            Err(e)
                if matches!(
                    e.kind(),
                    ErrorKind::ConnectionRefused
                        | ErrorKind::ConnectionReset
                        | ErrorKind::Interrupted
                ) =>
            {
                continue
            }
            Err(e) => return Err(e),
        };
        let IpAddr::V4(address) = from.ip() else {
            continue;
        };
        let Some(location) = parse_response(&buf[..len]) else {
            continue;
        };
        match locations.get_mut(&address) {
            Some(existing) => {
                if existing.is_none() {
                    *existing = location;
                }
            }
            None => {
                order.push(address);
                locations.insert(address, location);
            }
        }
    }

    Ok(order
        .into_iter()
        .map(|address| {
            let name = locations
                .get(&address)
                .and_then(|l| l.as_deref())
                .and_then(|l| fetch_friendly_name(l, timeout))
                .unwrap_or_else(|| address.to_string());
            Tv { name, address }
        })
        .collect())
}

/// Parses an SSDP answer: `None` if it is not a `200` response,
/// otherwise the `LOCATION` header, if present.
fn parse_response(data: &[u8]) -> Option<Option<String>> {
    let text = std::str::from_utf8(data).ok()?;
    let mut lines = text.split("\r\n").flat_map(|l| l.split('\n'));
    let status = lines.next()?;
    let mut parts = status.split_whitespace();
    if !parts.next()?.starts_with("HTTP/") || parts.next()? != "200" {
        return None;
    }
    let location = lines.find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim()
            .eq_ignore_ascii_case("location")
            .then(|| value.trim().to_string())
            .filter(|v| !v.is_empty())
    });
    Some(location)
}

/// Downloads the device description (plain HTTP) and reads `friendlyName`.
fn fetch_friendly_name(location: &str, timeout: Duration) -> Option<String> {
    let rest = location.strip_prefix("http://")?;
    let (host, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    let addr_text = if host.contains(':') {
        host.to_string()
    } else {
        format!("{host}:80")
    };
    let addr = addr_text.to_socket_addrs().ok()?.next()?;
    let timeout = timeout.max(Duration::from_millis(1));
    let mut stream = TcpStream::connect_timeout(&addr, timeout).ok()?;
    stream.set_read_timeout(Some(timeout)).ok()?;
    stream.set_write_timeout(Some(timeout)).ok()?;
    let request =
        format!("GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\nAccept: */*\r\n\r\n");
    stream.write_all(request.as_bytes()).ok()?;
    let mut body = Vec::new();
    // A read timeout after part of the body still leaves usable data.
    let _ = stream.take(256 * 1024).read_to_end(&mut body);
    let text = String::from_utf8_lossy(&body);
    let (head, xml) = text.split_once("\r\n\r\n")?;
    let status = head.lines().next()?;
    if status.split_whitespace().nth(1)? != "200" {
        return None;
    }
    friendly_name(xml)
}

/// Extracts the content of `<friendlyName>` from a UPnP description.
pub fn friendly_name(xml: &str) -> Option<String> {
    let start = xml.find("<friendlyName>")? + "<friendlyName>".len();
    let end = start + xml[start..].find("</friendlyName>")?;
    let name = unescape(xml[start..end].trim());
    (!name.is_empty()).then_some(name)
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_friendly_name_with_entities() {
        let xml = "<root><device><friendlyName> Sala &amp; Cucina </friendlyName></device></root>";
        assert_eq!(friendly_name(xml).as_deref(), Some("Sala & Cucina"));
        assert_eq!(friendly_name("<root/>"), None);
    }

    #[test]
    fn parses_location_case_insensitively() {
        let ok = b"HTTP/1.1 200 OK\r\nlocation: http://1.2.3.4:1/d.xml\r\n\r\n";
        assert_eq!(
            parse_response(ok),
            Some(Some("http://1.2.3.4:1/d.xml".to_string()))
        );
        assert_eq!(parse_response(b"HTTP/1.1 200 OK\r\n\r\n"), Some(None));
        assert_eq!(parse_response(b"NOTIFY * HTTP/1.1\r\n\r\n"), None);
    }
}
