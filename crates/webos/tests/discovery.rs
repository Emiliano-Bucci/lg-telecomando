//! Discovery and Wake-on-LAN against local mocks on 127.0.0.1 only.

use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, UdpSocket};
use std::thread;
use std::time::{Duration, Instant};

use webos::discovery::{discover, Tv};
use webos::wol::{wake, wake_with, PacketSender, WolError};

/// Serves one UPnP device description over HTTP, for every connection.
fn mock_description(name: &str) -> SocketAddr {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let addr = listener.local_addr().unwrap();
    let xml = format!(
        "<?xml version=\"1.0\"?><root><device><friendlyName>{name}</friendlyName></device></root>"
    );
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf);
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/xml\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{xml}",
                xml.len()
            );
            let _ = stream.write_all(response.as_bytes());
        }
    });
    addr
}

/// SSDP responder: answers the first M-SEARCH `answers` times with `location`.
fn mock_ssdp(location: Option<String>, answers: usize) -> SocketAddr {
    let socket = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let addr = socket.local_addr().unwrap();
    thread::spawn(move || {
        let mut buf = [0u8; 2048];
        let (len, from) = socket.recv_from(&mut buf).unwrap();
        let request = String::from_utf8_lossy(&buf[..len]);
        assert!(request.starts_with("M-SEARCH * HTTP/1.1\r\n"));
        assert!(request.contains("MAN: \"ssdp:discover\""));
        let location = location
            .map(|l| format!("LOCATION: {l}\r\n"))
            .unwrap_or_default();
        for _ in 0..answers {
            let answer = format!(
                "HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\n{location}ST: urn:lge-com:service:webos-second-screen:1\r\nUSN: uuid:tv-1\r\n\r\n"
            );
            socket.send_to(answer.as_bytes(), from).unwrap();
        }
    });
    addr
}

#[test]
fn discovery_deduplicates_tvs() {
    let http = mock_description("LG OLED Sala");
    let ssdp = mock_ssdp(Some(format!("http://{http}/description.xml")), 3);
    let tvs = discover(ssdp, Duration::from_millis(500)).unwrap();
    assert_eq!(
        tvs,
        vec![Tv {
            name: "LG OLED Sala".into(),
            address: Ipv4Addr::LOCALHOST,
        }]
    );
}

#[test]
fn discovery_without_location_uses_address() {
    let ssdp = mock_ssdp(None, 2);
    let tvs = discover(ssdp, Duration::from_millis(400)).unwrap();
    assert_eq!(
        tvs,
        vec![Tv {
            name: "127.0.0.1".into(),
            address: Ipv4Addr::LOCALHOST,
        }]
    );
}

#[test]
fn discovery_times_out_empty() {
    // Bound but silent: nobody answers.
    let silent = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let start = Instant::now();
    let tvs = discover(silent.local_addr().unwrap(), Duration::from_millis(300)).unwrap();
    let elapsed = start.elapsed();
    assert!(tvs.is_empty());
    assert!(elapsed >= Duration::from_millis(250), "{elapsed:?}");
    assert!(elapsed < Duration::from_secs(3), "{elapsed:?}");
}

fn receiver() -> (UdpSocket, SocketAddr) {
    let socket = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let addr = socket.local_addr().unwrap();
    (socket, addr)
}

fn expected_packet(mac: [u8; 6]) -> Vec<u8> {
    let mut packet = vec![0xFF; 6];
    for _ in 0..16 {
        packet.extend_from_slice(&mac);
    }
    packet
}

#[test]
fn magic_packet_repeats_mac() {
    let (socket, addr) = receiver();
    socket
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    wake(&["AA:BB:CC:DD:EE:01", "aa-bb-cc-dd-ee-02"], addr).unwrap();

    let mut buf = [0u8; 256];
    for last in [0x01, 0x02] {
        let (len, _) = socket.recv_from(&mut buf).unwrap();
        let packet = &buf[..len];
        assert_eq!(len, 102);
        assert_eq!(&packet[..6], &[0xFF; 6]);
        assert_eq!(
            packet,
            expected_packet([0xAA, 0xBB, 0xCC, 0xDD, 0xEE, last])
        );
    }
}

struct Recorder(Vec<Vec<u8>>);

impl PacketSender for Recorder {
    fn send(&mut self, packet: &[u8]) -> std::io::Result<()> {
        self.0.push(packet.to_vec());
        Ok(())
    }
}

#[test]
fn invalid_mac_sends_nothing() {
    let macs = ["AA:BB:CC:DD:EE:01", "AA:BB:CC:DD:EE:ZZ"];

    let mut recorder = Recorder(Vec::new());
    let err = wake_with(&mut recorder, &macs).unwrap_err();
    assert!(matches!(err, WolError::InvalidMac(ref m) if m == "AA:BB:CC:DD:EE:ZZ"));
    assert!(recorder.0.is_empty());

    let (socket, addr) = receiver();
    socket
        .set_read_timeout(Some(Duration::from_millis(300)))
        .unwrap();
    assert!(matches!(wake(&macs, addr), Err(WolError::InvalidMac(_))));
    let mut buf = [0u8; 256];
    let err = socket.recv_from(&mut buf).unwrap_err();
    assert!(
        matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut),
        "{err:?}"
    );
}
