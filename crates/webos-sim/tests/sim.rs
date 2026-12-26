//! Tests of the simulated webOS TV, with a minimal SSAP client.

use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use rustls::pki_types::{CertificateDer, ServerName};
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_rustls::client::TlsStream;
use tokio_rustls::TlsConnector;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;
use webos_sim::{
    Fault, Icon, Pairing, SimApp, SimChannel, SimConfig, SimInput, TvSim, VolumeFormat,
    POINTER_URI, SAMPLE_ICON,
};

const WAIT: Duration = Duration::from_secs(3);
const QUIET: Duration = Duration::from_millis(300);

struct Client<S> {
    ws: WebSocketStream<S>,
}

impl<S: AsyncRead + AsyncWrite + Unpin> Client<S> {
    async fn send(&mut self, msg: Value) {
        self.ws
            .send(Message::Text(msg.to_string().into()))
            .await
            .expect("send");
    }

    async fn send_raw(&mut self, text: &str) {
        self.ws
            .send(Message::Text(text.to_owned().into()))
            .await
            .expect("send");
    }

    /// Next JSON message, or `None` if nothing arrives within `wait`.
    async fn next_within(&mut self, wait: Duration) -> Option<Value> {
        loop {
            match tokio::time::timeout(wait, self.ws.next()).await {
                Err(_) => return None,
                Ok(Some(Ok(Message::Text(text)))) => {
                    return Some(serde_json::from_str(text.as_str()).expect("JSON"))
                }
                Ok(Some(Ok(Message::Close(_)))) | Ok(None) | Ok(Some(Err(_))) => {
                    panic!("socket closed while waiting for a message")
                }
                Ok(Some(Ok(_))) => {}
            }
        }
    }

    async fn recv(&mut self) -> Value {
        self.next_within(WAIT).await.expect("message from the TV")
    }

    async fn request(&mut self, id: &str, uri: &str, payload: Value) -> Value {
        self.send(json!({ "id": id, "type": "request", "uri": uri, "payload": payload }))
            .await;
        let msg = self.recv().await;
        assert_eq!(msg["id"], id, "reply to {uri}");
        msg
    }

    async fn register(&mut self, key: Option<&str>) {
        let mut payload = json!({
            "forcePairing": false,
            "pairingType": "PROMPT",
            "manifest": { "permissions": ["LAUNCH", "CONTROL_AUDIO"] },
        });
        if let Some(key) = key {
            payload["client-key"] = json!(key);
        }
        self.send(json!({ "type": "register", "id": "register_0", "payload": payload }))
            .await;
    }

    /// True if the socket gets closed within `WAIT`.
    async fn closes(&mut self) -> bool {
        loop {
            match tokio::time::timeout(WAIT, self.ws.next()).await {
                Err(_) => return false,
                Ok(None) | Ok(Some(Err(_))) | Ok(Some(Ok(Message::Close(_)))) => return true,
                Ok(Some(Ok(_))) => {}
            }
        }
    }
}

async fn connect_plain(url: &str) -> Client<TcpStream> {
    let addr = url
        .trim_start_matches("ws://")
        .split('/')
        .next()
        .expect("host:port")
        .to_owned();
    let tcp = TcpStream::connect(addr).await.expect("TCP connect");
    let (ws, _) = tokio_tungstenite::client_async(url, tcp)
        .await
        .expect("WebSocket handshake");
    Client { ws }
}

/// TLS connection that trusts only `anchor`, checked as the certificate of `127.0.0.1`.
async fn connect_tls(port: u16, anchor: &[u8]) -> Result<TlsStream<TcpStream>, std::io::Error> {
    let mut roots = rustls::RootCertStore::empty();
    roots
        .add(CertificateDer::from(anchor.to_vec()))
        .expect("trust anchor");
    let config = rustls::ClientConfig::builder_with_provider(webos_sim::crypto_provider())
        .with_safe_default_protocol_versions()
        .expect("TLS versions")
        .with_root_certificates(roots)
        .with_no_client_auth();
    let tcp = TcpStream::connect(("127.0.0.1", port)).await?;
    let name = ServerName::try_from("127.0.0.1").expect("server name");
    TlsConnector::from(Arc::new(config))
        .connect(name, tcp)
        .await
}

/// Plain registered client, using a key the TV already knows.
async fn registered(sim: &TvSim) -> Client<TcpStream> {
    let mut client = connect_plain(&sim.url()).await;
    client.register(Some("known-key")).await;
    let msg = client.recv().await;
    assert_eq!(msg["type"], "registered");
    client
}

fn known_key_config() -> SimConfig {
    SimConfig {
        known_keys: vec!["known-key".to_owned()],
        ..SimConfig::default()
    }
}

/// Minimal HTTP GET: status code, headers and body.
async fn http_get(url: &str) -> (u16, String, Vec<u8>) {
    let rest = url.strip_prefix("http://").expect("http URL");
    let (host, path) = rest.split_once('/').expect("path");
    let mut tcp = TcpStream::connect(host).await.expect("HTTP connect");
    let request = format!("GET /{path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n");
    tcp.write_all(request.as_bytes()).await.expect("write");
    let mut raw = Vec::new();
    tcp.read_to_end(&mut raw).await.expect("read");
    let split = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .expect("end of headers");
    let head = String::from_utf8_lossy(&raw[..split]).to_string();
    let status = head
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .expect("status");
    (status, head, raw[split + 4..].to_vec())
}

#[tokio::test]
async fn sim_pairs_after_prompt() {
    let sim = TvSim::start(SimConfig::default()).await;
    assert!(sim.url().starts_with("ws://127.0.0.1:"));
    let mut client = connect_plain(&sim.url()).await;

    client
        .send(json!({ "id": "hello", "type": "hello", "payload": {} }))
        .await;
    assert_eq!(client.recv().await["type"], "hello");
    let info = client
        .request("get_sys_info", "ssap://system/getSystemInfo", json!({}))
        .await;
    assert_eq!(info["payload"]["modelName"], "OLED55C34LA");

    client.register(None).await;
    let prompt = client.recv().await;
    assert_eq!(prompt["type"], "response");
    assert_eq!(prompt["id"], "register_0");
    assert_eq!(prompt["payload"]["pairingType"], "PROMPT");

    let registered = client.recv().await;
    assert_eq!(registered["type"], "registered");
    assert_eq!(registered["id"], "register_0");
    let key = registered["payload"]["client-key"]
        .as_str()
        .expect("client key")
        .to_owned();
    assert!(!key.is_empty());
    assert_eq!(sim.known_keys(), vec![key.clone()]);
    assert_eq!(sim.registrations().len(), 1);

    // The key is reused on the next connection: no prompt.
    let mut again = connect_plain(&sim.url()).await;
    again.register(Some(&key)).await;
    let msg = again.recv().await;
    assert_eq!(msg["type"], "registered");
    assert_eq!(msg["payload"]["client-key"], key.as_str());

    // A revoked key brings the prompt back.
    sim.revoke_keys();
    let mut revoked = connect_plain(&sim.url()).await;
    revoked.register(Some(&key)).await;
    assert_eq!(revoked.recv().await["payload"]["pairingType"], "PROMPT");
    assert_eq!(revoked.recv().await["type"], "registered");
    assert_eq!(sim.main_connections(), 3);
}

#[tokio::test]
async fn sim_refuses_pairing() {
    let sim = TvSim::start(SimConfig {
        pairing: Pairing::Refuse,
        ..SimConfig::default()
    })
    .await;
    let mut client = connect_plain(&sim.url()).await;
    client.register(None).await;
    assert_eq!(client.recv().await["payload"]["pairingType"], "PROMPT");
    let refused = client.recv().await;
    assert_eq!(refused["type"], "error");
    assert_eq!(refused["id"], "register_0");
    assert_eq!(refused["error"], "403 cancelled");
    assert!(sim.known_keys().is_empty());

    // Requests are refused without registration.
    let denied = client
        .request("1", "ssap://audio/getVolume", json!({}))
        .await;
    assert_eq!(denied["type"], "error");

    // A prompt left unanswered gets no reply at all.
    sim.set_pairing(Pairing::NoAnswer);
    let mut waiting = connect_plain(&sim.url()).await;
    waiting.register(None).await;
    assert_eq!(waiting.recv().await["payload"]["pairingType"], "PROMPT");
    assert_eq!(waiting.next_within(QUIET).await, None);

    // A signed manifest can be refused before the prompt.
    sim.set_pairing(Pairing::Accept);
    sim.set_reject_signed_manifest(true);
    let mut signed = connect_plain(&sim.url()).await;
    signed
        .send(json!({
            "type": "register",
            "id": "register_0",
            "payload": { "pairingType": "PROMPT", "manifest": { "signed": {}, "signatures": [] } },
        }))
        .await;
    assert_eq!(signed.recv().await["type"], "error");
    signed.register(None).await;
    assert_eq!(signed.recv().await["payload"]["pairingType"], "PROMPT");
    assert_eq!(signed.recv().await["type"], "registered");
}

#[tokio::test]
async fn sim_records_buttons() {
    let sim = TvSim::start(known_key_config()).await;
    let mut client = registered(&sim).await;
    let reply = client.request("p", POINTER_URI, json!({})).await;
    let socket = reply["payload"]["socketPath"]
        .as_str()
        .expect("socketPath")
        .to_owned();
    assert!(socket.starts_with(&format!("ws://127.0.0.1:{}/", sim.port())));

    let mut pointer = connect_plain(&socket).await;
    pointer.send_raw("type:button\nname:HOME\n\n").await;
    pointer.send_raw("type:button\nname:UP\n\n").await;
    pointer.send_raw("type:move\ndx:1\ndy:0\n\n").await;
    pointer.send_raw("type:button\nname:5\n\n").await;
    for _ in 0..50 {
        if sim.buttons().len() == 3 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(sim.buttons(), vec!["HOME", "UP", "5"]);
    assert_eq!(sim.open_pointer_sockets(), 1);
    assert_eq!(sim.open_main_sockets(), 1);
}

#[tokio::test]
async fn sim_serves_self_signed_tls() {
    let sim = TvSim::start(SimConfig::tls()).await;
    let other = TvSim::start(SimConfig::tls()).await;
    assert!(sim.is_tls());
    assert_ne!(sim.port(), 0);
    assert_ne!(sim.port(), other.port());
    assert_eq!(sim.url(), format!("wss://127.0.0.1:{}", sim.port()));
    let cert = sim.certificate_der().expect("certificate");

    // Trusting only the certificate itself is enough: it is self-signed for 127.0.0.1.
    let tls = connect_tls(sim.port(), &cert).await.expect("TLS handshake");
    let presented = tls.get_ref().1.peer_certificates().expect("peer certs");
    assert_eq!(presented.len(), 1);
    assert_eq!(presented[0].as_ref(), cert.as_slice());

    let (ws, _) = tokio_tungstenite::client_async(sim.url(), tls)
        .await
        .expect("WebSocket over TLS");
    let mut client = Client { ws };
    client.register(None).await;
    assert_eq!(client.recv().await["payload"]["pairingType"], "PROMPT");
    assert_eq!(client.recv().await["type"], "registered");

    // The pointer socket is TLS too.
    let reply = client.request("p", POINTER_URI, json!({})).await;
    let socket = reply["payload"]["socketPath"].as_str().expect("socketPath");
    assert!(socket.starts_with(&format!("wss://127.0.0.1:{}/", sim.port())));

    // Another TV has another certificate.
    assert_ne!(other.certificate_der().expect("certificate"), cert);

    // After a restart the TV presents a new certificate on the same port.
    sim.restart_with_new_certificate();
    let renewed = sim.certificate_der().expect("certificate");
    assert_ne!(renewed, cert);
    assert!(connect_tls(sim.port(), &cert).await.is_err());
    assert!(connect_tls(sim.port(), &renewed).await.is_ok());
}

#[tokio::test]
async fn sim_serves_lists_and_icons() {
    let config = SimConfig {
        apps: vec![
            SimApp::new("netflix", "Netflix"),
            SimApp::new("big", "Big").with_icon(Some(Icon::Oversized(3 * 1024 * 1024))),
            SimApp::new("away", "Away").with_icon(Some(Icon::RedirectTo(
                "http://192.0.2.1/icon.png".to_owned(),
            ))),
            SimApp::new("broken", "Broken").with_icon(Some(Icon::NotFound)),
            SimApp::new("bare", "Bare").with_icon(None),
        ],
        ..known_key_config()
    };
    let sim = TvSim::start(config).await;
    let mut client = registered(&sim).await;

    let apps = client
        .request(
            "a",
            "ssap://com.webos.applicationManager/listLaunchPoints",
            json!({}),
        )
        .await;
    let points = apps["payload"]["launchPoints"].as_array().expect("apps");
    assert_eq!(points.len(), 5);
    assert_eq!(points[0]["id"], "netflix");
    assert_eq!(points[0]["title"], "Netflix");
    assert_eq!(points[0]["icon"], sim.icon_url("netflix").as_str());
    assert!(points[4].get("icon").is_none());

    let channels = client
        .request("c", "ssap://tv/getChannelList", json!({}))
        .await;
    let list = channels["payload"]["channelList"]
        .as_array()
        .expect("channels");
    assert_eq!(list.len(), 3);
    assert_eq!(list[0]["channelId"], "1_1_1_0_0_0_0");
    assert_eq!(list[0]["channelNumber"], "1");
    assert_eq!(list[0]["channelName"], "Rai 1");

    let inputs = client
        .request("i", "ssap://tv/getExternalInputList", json!({}))
        .await;
    let devices = inputs["payload"]["devices"].as_array().expect("inputs");
    assert_eq!(devices.len(), 2);
    assert_eq!(devices[0]["id"], "HDMI_1");
    assert_eq!(devices[0]["label"], "HDMI 1");
    assert_eq!(devices[0]["connected"], true);
    assert!(devices[0]["appId"].is_string());

    let volume = client
        .request("v", "ssap://audio/getVolume", json!({}))
        .await;
    assert_eq!(volume["payload"]["volumeStatus"]["volume"], 12);
    assert_eq!(volume["payload"]["volumeStatus"]["muteStatus"], false);

    let info = client
        .request("s", "ssap://system/getSystemInfo", json!({}))
        .await;
    assert_eq!(info["payload"]["modelName"], "OLED55C34LA");
    let net = client
        .request(
            "n",
            "ssap://com.webos.service.connectionmanager/getinfo",
            json!({}),
        )
        .await;
    assert_eq!(
        net["payload"]["wiredInfo"]["macAddress"],
        "a8:23:fe:01:02:03"
    );
    assert_eq!(
        net["payload"]["wifiInfo"]["macAddress"],
        "a8:23:fe:01:02:04"
    );
    let fg = client
        .request(
            "f",
            "ssap://com.webos.applicationManager/getForegroundAppInfo",
            json!({}),
        )
        .await;
    assert_eq!(fg["payload"]["appId"], "com.webos.app.livetv");

    // Commands act on the configured ids.
    let launch = client
        .request(
            "l",
            "ssap://system.launcher/launch",
            json!({ "id": "netflix" }),
        )
        .await;
    assert_eq!(launch["type"], "response");
    assert_eq!(sim.foreground_app().as_deref(), Some("netflix"));
    let unknown = client
        .request("u", "ssap://tv/switchInput", json!({ "inputId": "HDMI_9" }))
        .await;
    assert_eq!(unknown["type"], "error");
    assert_eq!(sim.requests_to("tv/switchInput").len(), 1);

    // Icons over HTTP.
    let (status, head, body) = http_get(&sim.icon_url("netflix")).await;
    assert_eq!(status, 200);
    assert!(head.contains("image/png"));
    assert_eq!(body, SAMPLE_ICON);
    let (status, _, body) = http_get(&sim.icon_url("big")).await;
    assert_eq!(status, 200);
    assert_eq!(body.len(), 3 * 1024 * 1024);
    let (status, head, _) = http_get(&sim.icon_url("away")).await;
    assert_eq!(status, 302);
    assert!(head.contains("Location: http://192.0.2.1/icon.png"));
    let (status, _, _) = http_get(&sim.icon_url("broken")).await;
    assert_eq!(status, 404);
    assert_eq!(sim.icon_fetches().len(), 4);

    // Empty lists and missing fields.
    sim.set_apps(vec![]);
    sim.set_inputs(vec![SimInput {
        id: "HDMI_3".to_owned(),
        label: None,
        connected: None,
        app_id: None,
    }]);
    sim.set_channels(vec![SimChannel {
        id: "x".to_owned(),
        number: None,
        name: None,
    }]);
    let apps = client
        .request(
            "a2",
            "ssap://com.webos.applicationManager/listLaunchPoints",
            json!({}),
        )
        .await;
    assert_eq!(apps["payload"]["launchPoints"], json!([]));
    let inputs = client
        .request("i2", "ssap://tv/getExternalInputList", json!({}))
        .await;
    assert_eq!(inputs["payload"]["devices"], json!([{ "id": "HDMI_3" }]));
    let channels = client
        .request("c2", "ssap://tv/getChannelList", json!({}))
        .await;
    assert_eq!(
        channels["payload"]["channelList"],
        json!([{ "channelId": "x" }])
    );
}

#[tokio::test]
async fn sim_pushes_volume_in_both_formats() {
    let sim = TvSim::start(known_key_config()).await;
    let mut client = registered(&sim).await;
    client
        .send(json!({ "id": "vol", "type": "subscribe", "uri": "ssap://audio/getVolume" }))
        .await;
    let first = client.recv().await;
    assert_eq!(first["id"], "vol");
    assert_eq!(first["payload"]["volumeStatus"]["volume"], 12);

    sim.set_volume(20, true);
    let nested = client.recv().await;
    assert_eq!(nested["id"], "vol");
    assert_eq!(nested["type"], "response");
    assert_eq!(nested["payload"]["volumeStatus"]["volume"], 20);
    assert_eq!(nested["payload"]["volumeStatus"]["muteStatus"], true);

    sim.set_volume_format(VolumeFormat::Flat);
    sim.set_volume(7, false);
    let flat = client.recv().await;
    assert_eq!(flat["id"], "vol");
    assert_eq!(flat["payload"]["volume"], 7);
    assert_eq!(flat["payload"]["muted"], false);
    assert!(flat["payload"].get("volumeStatus").is_none());

    // A command from the client changes the volume and notifies too.
    client
        .send(json!({ "id": "up", "type": "request", "uri": "ssap://audio/volumeUp" }))
        .await;
    let mut ids = vec![];
    for _ in 0..2 {
        let msg = client.recv().await;
        if msg["id"] == "vol" {
            assert_eq!(msg["payload"]["volume"], 8);
        }
        ids.push(msg["id"].as_str().unwrap_or_default().to_owned());
    }
    ids.sort();
    assert_eq!(ids, vec!["up", "vol"]);
    assert_eq!(sim.volume(), (8, false));
}

#[tokio::test]
async fn sim_reproduces_faults() {
    let sim = TvSim::start(known_key_config()).await;
    let mut client = registered(&sim).await;

    // Silence on one request: the others are still answered.
    sim.add_fault(Fault::Silence("ssap://audio/getVolume".to_owned()));
    client
        .send(json!({ "id": "quiet", "type": "request", "uri": "ssap://audio/getVolume" }))
        .await;
    assert_eq!(client.next_within(QUIET).await, None);
    assert_eq!(sim.requests_to("audio/getVolume").len(), 1);
    let info = client
        .request("s", "ssap://system/getSystemInfo", json!({}))
        .await;
    assert_eq!(info["type"], "response");
    sim.clear_faults();

    // Replies out of order.
    sim.add_fault(Fault::OutOfOrder);
    client
        .send(json!({ "id": "first", "type": "request", "uri": "ssap://system/getSystemInfo" }))
        .await;
    client
        .send(json!({ "id": "second", "type": "request", "uri": "ssap://audio/getVolume" }))
        .await;
    assert_eq!(client.recv().await["id"], "second");
    assert_eq!(client.recv().await["id"], "first");
    sim.clear_faults();

    // Only the pointer socket closes.
    sim.add_fault(Fault::ClosePointerAfter(1));
    let reply = client.request("p", POINTER_URI, json!({})).await;
    let socket = reply["payload"]["socketPath"]
        .as_str()
        .expect("socketPath")
        .to_owned();
    let mut pointer = connect_plain(&socket).await;
    pointer.send_raw("type:button\nname:HOME\n\n").await;
    assert!(pointer.closes().await);
    assert_eq!(sim.buttons(), vec!["HOME"]);
    let still = client
        .request("s2", "ssap://system/getSystemInfo", json!({}))
        .await;
    assert_eq!(still["type"], "response");
    sim.clear_faults();

    // Pointer sockets closed on demand, main socket untouched.
    let reply = client.request("p2", POINTER_URI, json!({})).await;
    let socket = reply["payload"]["socketPath"]
        .as_str()
        .expect("socketPath")
        .to_owned();
    let mut pointer = connect_plain(&socket).await;
    pointer.send_raw("type:button\nname:BACK\n\n").await;
    for _ in 0..50 {
        if sim.open_pointer_sockets() == 1 && sim.buttons().len() == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    sim.close_pointer_sockets();
    assert!(pointer.closes().await);
    let still = client
        .request("s3", "ssap://system/getSystemInfo", json!({}))
        .await;
    assert_eq!(still["type"], "response");

    // The main socket closes on a given request (getChannelList on webOS 6).
    sim.add_fault(Fault::CloseMainOn("tv/getChannelList".to_owned()));
    client
        .send(json!({ "id": "ch", "type": "request", "uri": "ssap://tv/getChannelList" }))
        .await;
    assert!(client.closes().await);
    sim.clear_faults();

    // The main socket closed on demand.
    let mut other = registered(&sim).await;
    sim.close_main_sockets();
    assert!(other.closes().await);
}
