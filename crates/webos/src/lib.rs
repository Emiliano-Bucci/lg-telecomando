//! LG webOS TV client. LG does not document this protocol for third-party apps.

use std::net::Ipv4Addr;

pub mod commands;
pub mod connection;
mod manifest;
pub mod model;

pub use commands::{parse_audio, AudioWatch};
pub use connection::{
    certificate_fingerprint, connect, CancelToken, Client, ConnectOptions, Error, Session,
    Subscription, Timeouts, POINTER_URI,
};

/// Addresses to try, in order: TLS first, then the plain fallback of older TVs.
pub fn endpoints(ip: Ipv4Addr) -> [String; 2] {
    [format!("wss://{ip}:3001"), format!("ws://{ip}:3000")]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoints_try_tls_before_plain() {
        assert_eq!(
            endpoints(Ipv4Addr::new(192, 0, 2, 10)),
            ["wss://192.0.2.10:3001", "ws://192.0.2.10:3000"]
        );
    }
}
