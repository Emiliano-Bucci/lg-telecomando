//! Wake-on-LAN: turns the TV on with a magic packet.

use std::fmt;
use std::io;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};

/// Broadcast destination for real use on the home network.
pub const WOL_BROADCAST: SocketAddr = SocketAddr::new(IpAddr::V4(Ipv4Addr::BROADCAST), 9);

/// A parsed MAC address.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Mac(pub [u8; 6]);

#[derive(Debug)]
pub enum WolError {
    /// The MAC is not six hex pairs separated by `:` or `-`.
    InvalidMac(String),
    Io(io::Error),
}

impl fmt::Display for WolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            WolError::InvalidMac(mac) => write!(f, "invalid MAC address: {mac:?}"),
            WolError::Io(e) => write!(f, "cannot send the magic packet: {e}"),
        }
    }
}

impl std::error::Error for WolError {}

impl From<io::Error> for WolError {
    fn from(e: io::Error) -> Self {
        WolError::Io(e)
    }
}

impl std::str::FromStr for Mac {
    type Err = WolError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let invalid = || WolError::InvalidMac(s.to_string());
        let trimmed = s.trim();
        let sep = if trimmed.contains(':') { ':' } else { '-' };
        let parts: Vec<&str> = trimmed.split(sep).collect();
        if parts.len() != 6 {
            return Err(invalid());
        }
        let mut bytes = [0u8; 6];
        for (byte, part) in bytes.iter_mut().zip(parts) {
            if part.len() != 2 || !part.chars().all(|c| c.is_ascii_hexdigit()) {
                return Err(invalid());
            }
            *byte = u8::from_str_radix(part, 16).map_err(|_| invalid())?;
        }
        Ok(Mac(bytes))
    }
}

/// The magic packet: 6 bytes `FF` followed by the MAC repeated 16 times.
pub fn magic_packet(mac: Mac) -> [u8; 102] {
    let mut packet = [0xFFu8; 102];
    for i in 0..16 {
        let start = 6 + i * 6;
        packet[start..start + 6].copy_from_slice(&mac.0);
    }
    packet
}

/// Where the magic packets go: replaceable with a mock in tests.
pub trait PacketSender {
    fn send(&mut self, packet: &[u8]) -> io::Result<()>;
}

/// Sends the packets over UDP to a fixed destination.
pub struct UdpSender {
    socket: UdpSocket,
    target: SocketAddr,
}

impl UdpSender {
    pub fn new(target: SocketAddr) -> io::Result<Self> {
        let bind: SocketAddr = if target.ip().is_loopback() {
            (Ipv4Addr::LOCALHOST, 0).into()
        } else {
            (Ipv4Addr::UNSPECIFIED, 0).into()
        };
        let socket = UdpSocket::bind(bind)?;
        socket.set_broadcast(true)?;
        Ok(Self { socket, target })
    }
}

impl PacketSender for UdpSender {
    fn send(&mut self, packet: &[u8]) -> io::Result<()> {
        self.socket.send_to(packet, self.target).map(|_| ())
    }
}

/// Validates every MAC first, then sends one magic packet per MAC.
/// If any MAC is invalid nothing is sent.
pub fn wake_with<S: PacketSender>(sender: &mut S, macs: &[&str]) -> Result<(), WolError> {
    let parsed = macs
        .iter()
        .map(|m| m.parse::<Mac>())
        .collect::<Result<Vec<_>, _>>()?;
    for mac in parsed {
        sender.send(&magic_packet(mac))?;
    }
    Ok(())
}

/// Every way a packet can reach the TV at `address`: the whole network, the
/// /24 of the TV (a phone may route the first one elsewhere) and the TV itself.
pub fn targets(address: Option<Ipv4Addr>) -> Vec<SocketAddr> {
    let mut targets = vec![WOL_BROADCAST];
    if let Some(ip) = address {
        let [a, b, c, _] = ip.octets();
        targets.push((Ipv4Addr::new(a, b, c, 255), WOL_BROADCAST.port()).into());
        targets.push((ip, WOL_BROADCAST.port()).into());
    }
    targets
}

/// Like [`wake`] towards every target: fine when at least one send works.
pub fn wake_any(macs: &[&str], targets: &[SocketAddr]) -> Result<(), WolError> {
    let mut sent = false;
    let mut failure = None;
    for target in targets {
        match wake(macs, *target) {
            Ok(()) => sent = true,
            Err(error) => failure = Some(error),
        }
    }
    match failure {
        Some(error) if !sent => Err(error),
        _ => Ok(()),
    }
}

/// Turns the TV on: one magic packet per MAC, sent over UDP to `target`.
pub fn wake(macs: &[&str], target: SocketAddr) -> Result<(), WolError> {
    // Validate before opening the socket, so an invalid MAC touches nothing.
    for mac in macs {
        mac.parse::<Mac>()?;
    }
    wake_with(&mut UdpSender::new(target)?, macs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn targets_cover_network_and_tv() {
        assert_eq!(targets(None), vec![WOL_BROADCAST]);
        let all: Vec<String> = targets(Some(Ipv4Addr::new(192, 0, 2, 10)))
            .iter()
            .map(ToString::to_string)
            .collect();
        assert_eq!(all, ["255.255.255.255:9", "192.0.2.255:9", "192.0.2.10:9"]);
    }

    #[test]
    fn parses_both_separators() {
        assert_eq!(
            "aa:BB:cc:00:11:22".parse::<Mac>().unwrap(),
            Mac([0xAA, 0xBB, 0xCC, 0x00, 0x11, 0x22])
        );
        assert_eq!(
            "AA-BB-CC-00-11-22".parse::<Mac>().unwrap(),
            Mac([0xAA, 0xBB, 0xCC, 0x00, 0x11, 0x22])
        );
        for bad in [
            "",
            "aa:bb:cc:dd:ee",
            "aa:bb:cc:dd:ee:gg",
            "aa:bb:cc:dd:ee:f",
            "+a:bb:cc:dd:ee:ff",
        ] {
            assert!(bad.parse::<Mac>().is_err(), "{bad}");
        }
    }
}
