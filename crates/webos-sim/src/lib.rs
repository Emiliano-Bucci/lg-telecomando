//! Simulated LG webOS TV speaking SSAP over WebSocket, for tests only.
//!
//! The simulation listens on a port chosen by the system on `127.0.0.1`, in
//! plain `ws` or in TLS with a freshly generated self-signed certificate. App
//! icons are served over plain HTTP on a second system-assigned port. Every
//! behaviour described in `docs/protocollo-webos.md` is reproduced, plus the
//! faults a client must survive (silence, closed sockets, out-of-order replies,
//! refused manifest, revoked key, new certificate after a restart…).

use std::net::{Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use serde_json::{json, Map, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio::task::AbortHandle;
use tokio_rustls::TlsAcceptor;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

/// Bytes served for an icon by default (a 1×1 PNG).
pub const SAMPLE_ICON: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
    0x89, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
    0x42, 0x60, 0x82,
];

/// URI of the pointer (buttons) socket request.
pub const POINTER_URI: &str = "ssap://com.webos.service.networkinput/getPointerInputSocket";

/// How the icon of an app is served over HTTP.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Icon {
    /// `200 image/png` with these bytes.
    Png(Vec<u8>),
    /// `200 image/png` with a body of this many bytes (beyond any sane limit).
    Oversized(usize),
    /// `302` towards another URL, usually on another host.
    RedirectTo(String),
    /// The icon URL is listed but answers `404`.
    NotFound,
    /// This URL is listed instead of the simulation's own (e.g. another host).
    Listed(String),
}

/// An app of `listLaunchPoints`. `None` fields are omitted from the reply.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SimApp {
    pub id: String,
    pub title: Option<String>,
    pub icon: Option<Icon>,
}

impl SimApp {
    /// An app with a title and the sample icon.
    pub fn new(id: &str, title: &str) -> Self {
        Self {
            id: id.to_owned(),
            title: Some(title.to_owned()),
            icon: Some(Icon::Png(SAMPLE_ICON.to_vec())),
        }
    }

    /// Same app with another icon, or none (`icon` field absent).
    pub fn with_icon(mut self, icon: Option<Icon>) -> Self {
        self.icon = icon;
        self
    }
}

/// A channel of `getChannelList`. `None` fields are omitted from the reply.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SimChannel {
    pub id: String,
    pub number: Option<String>,
    pub name: Option<String>,
}

impl SimChannel {
    pub fn new(id: &str, number: &str, name: &str) -> Self {
        Self {
            id: id.to_owned(),
            number: Some(number.to_owned()),
            name: Some(name.to_owned()),
        }
    }
}

/// An input of `getExternalInputList`. `None` fields are omitted from the reply.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SimInput {
    pub id: String,
    pub label: Option<String>,
    pub connected: Option<bool>,
    pub app_id: Option<String>,
}

impl SimInput {
    pub fn new(id: &str, label: &str, connected: bool) -> Self {
        Self {
            id: id.to_owned(),
            label: Some(label.to_owned()),
            connected: Some(connected),
            app_id: Some(format!(
                "com.webos.app.{}",
                id.to_lowercase().replace('_', "")
            )),
        }
    }
}

/// What the "user" does with the pairing prompt shown on the TV.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pairing {
    /// Accepts after `prompt_delay`: `registered` with a new key.
    Accept,
    /// Refuses after `prompt_delay`: `403 cancelled`.
    Refuse,
    /// Never answers (prompt left on screen).
    NoAnswer,
}

/// The two volume reply formats seen on real TVs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VolumeFormat {
    /// `{"volumeStatus":{"volume":10,"muteStatus":false}}`
    Nested,
    /// `{"volume":10,"muted":false}`
    Flat,
}

/// A fault to reproduce. URIs may be written with or without `ssap://`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Fault {
    /// Requests to this URI are recorded but never answered.
    Silence(String),
    /// A request to this URI closes the main socket without replying
    /// (e.g. `tv/getChannelList` on webOS 6 without channels).
    CloseMainOn(String),
    /// The pointer socket closes right after receiving this many buttons
    /// (the buttons are recorded). The main socket stays open.
    ClosePointerAfter(usize),
    /// Replies to requests go out in pairs, the second one first.
    OutOfOrder,
}

/// Initial configuration of the simulated TV.
#[derive(Clone, Debug)]
pub struct SimConfig {
    /// `wss` with a self-signed certificate instead of `ws`.
    pub tls: bool,
    pub pairing: Pairing,
    /// Time between the prompt and the user's answer.
    pub prompt_delay: Duration,
    /// Client keys already accepted by the TV.
    pub known_keys: Vec<String>,
    /// Answers an `error` to a register whose manifest is signed.
    pub reject_signed_manifest: bool,
    pub apps: Vec<SimApp>,
    pub channels: Vec<SimChannel>,
    pub inputs: Vec<SimInput>,
    pub foreground_app: Option<String>,
    pub volume: u32,
    pub muted: bool,
    pub volume_format: VolumeFormat,
    pub model_name: Option<String>,
    pub wired_mac: Option<String>,
    pub wifi_mac: Option<String>,
    /// Power state reported; `None` when the TV does not know the request.
    pub power: Option<String>,
    pub faults: Vec<Fault>,
}

impl Default for SimConfig {
    fn default() -> Self {
        Self {
            tls: false,
            pairing: Pairing::Accept,
            prompt_delay: Duration::from_millis(50),
            known_keys: Vec::new(),
            reject_signed_manifest: false,
            apps: vec![
                SimApp::new("netflix", "Netflix"),
                SimApp::new("youtube.leanback.v4", "YouTube"),
                SimApp::new("com.webos.app.livetv", "Live TV"),
            ],
            channels: vec![
                SimChannel::new("1_1_1_0_0_0_0", "1", "Rai 1"),
                SimChannel::new("1_1_2_0_0_0_0", "2", "Rai 2"),
                SimChannel::new("1_1_5_0_0_0_0", "5", "Canale 5"),
            ],
            inputs: vec![
                SimInput::new("HDMI_1", "HDMI 1", true),
                SimInput::new("HDMI_2", "HDMI 2", false),
            ],
            foreground_app: Some("com.webos.app.livetv".to_owned()),
            volume: 12,
            muted: false,
            volume_format: VolumeFormat::Nested,
            model_name: Some("OLED55C34LA".to_owned()),
            wired_mac: Some("a8:23:fe:01:02:03".to_owned()),
            wifi_mac: Some("a8:23:fe:01:02:04".to_owned()),
            power: Some("Active".to_owned()),
            faults: Vec::new(),
        }
    }
}

impl SimConfig {
    /// Default configuration served over TLS.
    pub fn tls() -> Self {
        Self {
            tls: true,
            ..Self::default()
        }
    }
}

/// A request or subscription received on the main socket.
#[derive(Clone, Debug, PartialEq)]
pub struct RecordedRequest {
    /// `request` or `subscribe`.
    pub kind: String,
    pub id: String,
    /// The URI as sent by the client.
    pub uri: String,
    pub payload: Value,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Main,
    Pointer,
}

enum Out {
    Text(String),
    /// Drop the socket without a close frame.
    Close,
}

struct Conn {
    id: u64,
    kind: Kind,
    tx: mpsc::UnboundedSender<Out>,
    registered: bool,
    volume_subs: Vec<String>,
    power_subs: Vec<String>,
    keyboard_subs: Vec<String>,
    held_reply: Option<String>,
    buttons: usize,
}

struct State {
    pairing: Pairing,
    prompt_delay: Duration,
    known_keys: Vec<String>,
    next_key: u64,
    reject_signed_manifest: bool,
    apps: Vec<SimApp>,
    channels: Vec<SimChannel>,
    inputs: Vec<SimInput>,
    foreground_app: Option<String>,
    volume: u32,
    muted: bool,
    volume_format: VolumeFormat,
    model_name: Option<String>,
    wired_mac: Option<String>,
    wifi_mac: Option<String>,
    power: Option<String>,
    /// Text of the field open on the TV, if any.
    field: Option<String>,
    submitted: Vec<String>,
    faults: Vec<Fault>,
    buttons: Vec<String>,
    requests: Vec<RecordedRequest>,
    registrations: Vec<Value>,
    icon_fetches: Vec<String>,
    main_connections: usize,
    conns: Vec<Conn>,
    next_conn: u64,
    next_pointer: u64,
    cert_der: Option<Vec<u8>>,
}

struct Shared {
    state: Mutex<State>,
    port: u16,
    http_port: u16,
    tls: bool,
    acceptor: Mutex<Option<TlsAcceptor>>,
    tasks: Mutex<Vec<AbortHandle>>,
    /// Switched off: new sockets are dropped as soon as they are accepted.
    offline: AtomicBool,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn norm(uri: &str) -> &str {
    uri.strip_prefix("ssap://").unwrap_or(uri)
}

impl Shared {
    fn state(&self) -> MutexGuard<'_, State> {
        lock(&self.state)
    }

    fn track(&self, handle: AbortHandle) {
        let mut tasks = lock(&self.tasks);
        tasks.retain(|t| !t.is_finished());
        tasks.push(handle);
    }

    fn spawn<F>(self: &Arc<Self>, fut: F)
    where
        F: std::future::Future<Output = ()> + Send + 'static,
    {
        let handle = tokio::spawn(fut);
        self.track(handle.abort_handle());
    }

    fn scheme(&self) -> &'static str {
        if self.tls {
            "wss"
        } else {
            "ws"
        }
    }
}

impl State {
    fn conn(&mut self, id: u64) -> Option<&mut Conn> {
        self.conns.iter_mut().find(|c| c.id == id)
    }

    fn has_fault(&self, pred: impl Fn(&Fault) -> bool) -> bool {
        self.faults.iter().any(pred)
    }

    fn volume_payload(&self, subscribed: bool) -> Value {
        let mut payload = match self.volume_format {
            VolumeFormat::Nested => json!({
                "returnValue": true,
                "volumeStatus": { "volume": self.volume, "muteStatus": self.muted },
            }),
            VolumeFormat::Flat => json!({
                "returnValue": true,
                "volume": self.volume,
                "muted": self.muted,
            }),
        };
        if subscribed {
            payload["subscribed"] = Value::Bool(true);
        }
        payload
    }

    /// Sends the current volume to every volume subscriber.
    fn push_volume(&self) {
        let payload = self.volume_payload(true);
        for conn in &self.conns {
            for sub in &conn.volume_subs {
                let msg = json!({ "type": "response", "id": sub, "payload": payload });
                let _ = conn.tx.send(Out::Text(msg.to_string()));
            }
        }
    }

    fn keyboard_payload(&self) -> Value {
        json!({
            "returnValue": true,
            "subscribed": true,
            "currentWidget": { "focus": self.field.is_some(), "contentType": "text" },
        })
    }

    fn launch_points(&self, tls: bool, http_port: u16) -> Value {
        let points: Vec<Value> = self
            .apps
            .iter()
            .map(|app| {
                let mut obj = Map::new();
                obj.insert("id".into(), json!(app.id));
                if let Some(title) = &app.title {
                    obj.insert("title".into(), json!(title));
                }
                match &app.icon {
                    Some(Icon::Listed(url)) => {
                        obj.insert("icon".into(), json!(url));
                    }
                    Some(_) => {
                        obj.insert("icon".into(), json!(icon_url(tls, http_port, &app.id)));
                    }
                    None => {}
                }
                Value::Object(obj)
            })
            .collect();
        json!({ "returnValue": true, "launchPoints": points })
    }

    fn channel_list(&self) -> Value {
        let list: Vec<Value> = self
            .channels
            .iter()
            .map(|ch| {
                let mut obj = Map::new();
                obj.insert("channelId".into(), json!(ch.id));
                if let Some(number) = &ch.number {
                    obj.insert("channelNumber".into(), json!(number));
                }
                if let Some(name) = &ch.name {
                    obj.insert("channelName".into(), json!(name));
                }
                Value::Object(obj)
            })
            .collect();
        json!({ "returnValue": true, "channelList": list })
    }

    fn input_list(&self) -> Value {
        let list: Vec<Value> = self
            .inputs
            .iter()
            .map(|input| {
                let mut obj = Map::new();
                obj.insert("id".into(), json!(input.id));
                if let Some(label) = &input.label {
                    obj.insert("label".into(), json!(label));
                }
                if let Some(connected) = input.connected {
                    obj.insert("connected".into(), json!(connected));
                }
                if let Some(app_id) = &input.app_id {
                    obj.insert("appId".into(), json!(app_id));
                }
                Value::Object(obj)
            })
            .collect();
        json!({ "returnValue": true, "devices": list })
    }
}

/// Icons are served over `https` with the TV certificate when the TV is TLS.
fn icon_url(tls: bool, http_port: u16, app_id: &str) -> String {
    let scheme = if tls { "https" } else { "http" };
    format!("{scheme}://127.0.0.1:{http_port}/icons/{app_id}.png")
}

fn reply(id: &str, payload: Value) -> String {
    json!({ "type": "response", "id": id, "payload": payload }).to_string()
}

fn error(id: &str, message: &str) -> String {
    json!({ "type": "error", "id": id, "error": message, "payload": {} }).to_string()
}

/// The *ring* crypto provider used by the simulation, also handy for test clients.
///
/// rustls deprecates it only because it lacks post-quantum key exchange,
/// irrelevant for a test double on `127.0.0.1`; it avoids building aws-lc.
#[allow(deprecated)]
pub fn crypto_provider() -> Arc<rustls::crypto::CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

fn make_tls() -> (TlsAcceptor, Vec<u8>) {
    let certified =
        rcgen::generate_simple_self_signed(vec!["127.0.0.1".to_owned(), "localhost".to_owned()])
            .expect("self-signed certificate");
    let cert_der = certified.cert.der().to_vec();
    let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(certified.key_pair.serialize_der()));
    let config = rustls::ServerConfig::builder_with_provider(crypto_provider())
        .with_safe_default_protocol_versions()
        .expect("TLS versions")
        .with_no_client_auth()
        .with_single_cert(vec![CertificateDer::from(cert_der.clone())], key)
        .expect("TLS server config");
    (TlsAcceptor::from(Arc::new(config)), cert_der)
}

/// A running simulated TV. Dropping it stops every socket.
pub struct TvSim {
    shared: Arc<Shared>,
}

impl TvSim {
    /// Starts the simulation on system-assigned ports of `127.0.0.1`.
    pub async fn start(config: SimConfig) -> TvSim {
        let ws_listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .expect("bind simulated TV socket");
        let http_listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .expect("bind simulated TV HTTP");
        let port = ws_listener.local_addr().expect("local addr").port();
        let http_port = http_listener.local_addr().expect("local addr").port();
        let (acceptor, cert_der) = if config.tls {
            let (acceptor, der) = make_tls();
            (Some(acceptor), Some(der))
        } else {
            (None, None)
        };
        let state = State {
            pairing: config.pairing,
            prompt_delay: config.prompt_delay,
            known_keys: config.known_keys,
            next_key: 1,
            reject_signed_manifest: config.reject_signed_manifest,
            apps: config.apps,
            channels: config.channels,
            inputs: config.inputs,
            foreground_app: config.foreground_app,
            volume: config.volume,
            muted: config.muted,
            volume_format: config.volume_format,
            model_name: config.model_name,
            wired_mac: config.wired_mac,
            wifi_mac: config.wifi_mac,
            power: config.power,
            field: None,
            submitted: Vec::new(),
            faults: config.faults,
            buttons: Vec::new(),
            requests: Vec::new(),
            registrations: Vec::new(),
            icon_fetches: Vec::new(),
            main_connections: 0,
            conns: Vec::new(),
            next_conn: 1,
            next_pointer: 1,
            cert_der,
        };
        let shared = Arc::new(Shared {
            state: Mutex::new(state),
            port,
            http_port,
            tls: config.tls,
            acceptor: Mutex::new(acceptor),
            tasks: Mutex::new(Vec::new()),
            offline: AtomicBool::new(false),
        });
        let s = Arc::clone(&shared);
        shared.spawn(async move { accept_ws(s, ws_listener).await });
        let s = Arc::clone(&shared);
        shared.spawn(async move { accept_http(s, http_listener).await });
        TvSim { shared }
    }

    /// Port of the main socket.
    pub fn port(&self) -> u16 {
        self.shared.port
    }

    pub fn addr(&self) -> SocketAddr {
        SocketAddr::from((Ipv4Addr::LOCALHOST, self.shared.port))
    }

    pub fn is_tls(&self) -> bool {
        self.shared.scheme() == "wss"
    }

    /// `ws://127.0.0.1:<port>` or `wss://127.0.0.1:<port>`.
    pub fn url(&self) -> String {
        format!("{}://127.0.0.1:{}", self.shared.scheme(), self.shared.port)
    }

    /// Port of the HTTP server of the icons.
    pub fn http_port(&self) -> u16 {
        self.shared.http_port
    }

    /// URL listed as `icon` for this app (`https` when the TV is TLS).
    pub fn icon_url(&self, app_id: &str) -> String {
        icon_url(self.shared.tls, self.shared.http_port, app_id)
    }

    /// DER of the certificate presented now (TLS only).
    pub fn certificate_der(&self) -> Option<Vec<u8>> {
        self.shared.state().cert_der.clone()
    }

    /// Names of the buttons received on pointer sockets, in order.
    pub fn buttons(&self) -> Vec<String> {
        self.shared.state().buttons.clone()
    }

    /// Requests and subscriptions received on main sockets, in order.
    pub fn requests(&self) -> Vec<RecordedRequest> {
        self.shared.state().requests.clone()
    }

    /// Requests to one URI (with or without `ssap://`).
    pub fn requests_to(&self, uri: &str) -> Vec<RecordedRequest> {
        let uri = norm(uri);
        self.shared
            .state()
            .requests
            .iter()
            .filter(|r| norm(&r.uri) == uri)
            .cloned()
            .collect()
    }

    /// Payloads of every `register` message received.
    pub fn registrations(&self) -> Vec<Value> {
        self.shared.state().registrations.clone()
    }

    /// Paths requested on the HTTP server.
    pub fn icon_fetches(&self) -> Vec<String> {
        self.shared.state().icon_fetches.clone()
    }

    /// Main sockets accepted since the start.
    pub fn main_connections(&self) -> usize {
        self.shared.state().main_connections
    }

    /// Main sockets open now.
    pub fn open_main_sockets(&self) -> usize {
        self.count_open(Kind::Main)
    }

    /// Pointer sockets open now.
    pub fn open_pointer_sockets(&self) -> usize {
        self.count_open(Kind::Pointer)
    }

    fn count_open(&self, kind: Kind) -> usize {
        self.shared
            .state()
            .conns
            .iter()
            .filter(|c| c.kind == kind)
            .count()
    }

    /// Client keys the TV accepts now.
    pub fn known_keys(&self) -> Vec<String> {
        self.shared.state().known_keys.clone()
    }

    pub fn set_pairing(&self, pairing: Pairing) {
        self.shared.state().pairing = pairing;
    }

    /// Forgets every client key: the next register shows the prompt again.
    pub fn revoke_keys(&self) {
        self.shared.state().known_keys.clear();
    }

    pub fn set_reject_signed_manifest(&self, reject: bool) {
        self.shared.state().reject_signed_manifest = reject;
    }

    pub fn set_apps(&self, apps: Vec<SimApp>) {
        self.shared.state().apps = apps;
    }

    pub fn set_channels(&self, channels: Vec<SimChannel>) {
        self.shared.state().channels = channels;
    }

    pub fn set_inputs(&self, inputs: Vec<SimInput>) {
        self.shared.state().inputs = inputs;
    }

    /// Volume and mute now.
    pub fn volume(&self) -> (u32, bool) {
        let st = self.shared.state();
        (st.volume, st.muted)
    }

    /// Changes volume and mute as if from the TV remote, notifying subscribers.
    pub fn set_volume(&self, volume: u32, muted: bool) {
        let mut st = self.shared.state();
        st.volume = volume;
        st.muted = muted;
        st.push_volume();
    }

    /// Changes the power state, notifying subscribers. The sockets stay open, as in a quick start standby.
    pub fn set_power(&self, power: &str) {
        let mut st = self.shared.state();
        st.power = Some(power.to_owned());
        let payload = json!({ "returnValue": true, "subscribed": true, "state": power });
        for conn in &st.conns {
            for sub in &conn.power_subs {
                let _ = conn.tx.send(Out::Text(reply(sub, payload.clone())));
            }
        }
    }

    /// Opens a text field with this text, or closes it, notifying subscribers.
    pub fn set_field(&self, text: Option<&str>) {
        let mut st = self.shared.state();
        st.field = text.map(str::to_owned);
        let payload = st.keyboard_payload();
        for conn in &st.conns {
            for sub in &conn.keyboard_subs {
                let _ = conn.tx.send(Out::Text(reply(sub, payload.clone())));
            }
        }
    }

    /// Text in the open field.
    pub fn field(&self) -> Option<String> {
        self.shared.state().field.clone()
    }

    /// Texts confirmed with Enter.
    pub fn submitted(&self) -> Vec<String> {
        self.shared.state().submitted.clone()
    }

    pub fn set_macs(&self, wired: Option<&str>, wifi: Option<&str>) {
        let mut st = self.shared.state();
        st.wired_mac = wired.map(str::to_owned);
        st.wifi_mac = wifi.map(str::to_owned);
    }

    pub fn set_volume_format(&self, format: VolumeFormat) {
        self.shared.state().volume_format = format;
    }

    /// App in the foreground now.
    pub fn foreground_app(&self) -> Option<String> {
        self.shared.state().foreground_app.clone()
    }

    pub fn add_fault(&self, fault: Fault) {
        self.shared.state().faults.push(fault);
    }

    /// Removes every fault and sends any reply held by `OutOfOrder`.
    pub fn clear_faults(&self) {
        let mut st = self.shared.state();
        st.faults.clear();
        for conn in &mut st.conns {
            if let Some(held) = conn.held_reply.take() {
                let _ = conn.tx.send(Out::Text(held));
            }
        }
    }

    /// Drops every main socket now, without a close frame.
    pub fn close_main_sockets(&self) {
        self.close(Some(Kind::Main));
    }

    /// Drops every pointer socket now, leaving main sockets open.
    pub fn close_pointer_sockets(&self) {
        self.close(Some(Kind::Pointer));
    }

    fn close(&self, kind: Option<Kind>) {
        let st = self.shared.state();
        for conn in st
            .conns
            .iter()
            .filter(|c| kind.is_none() || kind == Some(c.kind))
        {
            let _ = conn.tx.send(Out::Close);
        }
    }

    /// Switches the TV off (every socket dropped, new ones closed as soon as
    /// they are accepted) or back on.
    pub fn set_offline(&self, offline: bool) {
        self.shared.offline.store(offline, Ordering::SeqCst);
        if offline {
            self.close(None);
        }
    }

    /// The TV is switched off.
    pub fn is_offline(&self) -> bool {
        self.shared.offline.load(Ordering::SeqCst)
    }

    /// Simulates a TV restart that regenerated its certificate: drops every
    /// socket and presents a new self-signed certificate on the same port.
    pub fn restart_with_new_certificate(&self) {
        self.close(None);
        if self.shared.tls {
            let (new_acceptor, der) = make_tls();
            *lock(&self.shared.acceptor) = Some(new_acceptor);
            self.shared.state().cert_der = Some(der);
        }
    }
}

impl Drop for TvSim {
    fn drop(&mut self) {
        for task in lock(&self.shared.tasks).drain(..) {
            task.abort();
        }
    }
}

async fn accept_ws(shared: Arc<Shared>, listener: TcpListener) {
    loop {
        let Ok((tcp, _)) = listener.accept().await else {
            continue;
        };
        if shared.offline.load(Ordering::SeqCst) {
            drop(tcp);
            continue;
        }
        let s = Arc::clone(&shared);
        shared.spawn(async move {
            let acceptor = lock(&s.acceptor).clone();
            match acceptor {
                Some(acceptor) => {
                    if let Ok(tls) = acceptor.accept(tcp).await {
                        serve_ws(s, tls).await;
                    }
                }
                None => serve_ws(s, tcp).await,
            }
        });
    }
}

async fn serve_ws<S>(shared: Arc<Shared>, stream: S)
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let mut path = String::from("/");
    let callback = |req: &Request, resp: Response| -> Result<Response, ErrorResponse> {
        path = req.uri().path().to_owned();
        Ok(resp)
    };
    let Ok(ws) = tokio_tungstenite::accept_hdr_async(stream, callback).await else {
        return;
    };
    let kind = if path.starts_with("/pointer") {
        Kind::Pointer
    } else {
        Kind::Main
    };
    let (tx, rx) = mpsc::unbounded_channel();
    let id = {
        let mut st = shared.state();
        let id = st.next_conn;
        st.next_conn += 1;
        if kind == Kind::Main {
            st.main_connections += 1;
        }
        st.conns.push(Conn {
            id,
            kind,
            tx: tx.clone(),
            registered: false,
            volume_subs: Vec::new(),
            power_subs: Vec::new(),
            keyboard_subs: Vec::new(),
            held_reply: None,
            buttons: 0,
        });
        id
    };
    run_socket(&shared, ws, id, kind, &tx, rx).await;
    shared.state().conns.retain(|c| c.id != id);
}

/// What to do with the socket after a message.
enum Flow {
    Continue,
    Drop,
}

async fn run_socket<S>(
    shared: &Arc<Shared>,
    mut ws: WebSocketStream<S>,
    id: u64,
    kind: Kind,
    tx: &mpsc::UnboundedSender<Out>,
    mut rx: mpsc::UnboundedReceiver<Out>,
) where
    S: AsyncRead + AsyncWrite + Unpin,
{
    loop {
        tokio::select! {
            incoming = ws.next() => match incoming {
                Some(Ok(Message::Text(text))) => {
                    let flow = match kind {
                        Kind::Main => handle_main(shared, id, tx, text.as_str()),
                        Kind::Pointer => handle_pointer(shared, id, text.as_str()),
                    };
                    if let Flow::Drop = flow {
                        return;
                    }
                }
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return,
                Some(Ok(_)) => {}
            },
            out = rx.recv() => match out {
                Some(Out::Text(text)) => {
                    if ws.send(Message::Text(text.into())).await.is_err() {
                        return;
                    }
                }
                Some(Out::Close) | None => return,
            },
        }
    }
}

fn handle_pointer(shared: &Arc<Shared>, id: u64, text: &str) -> Flow {
    let mut kind = None;
    let mut name = None;
    for line in text.lines() {
        if let Some((key, value)) = line.split_once(':') {
            match key {
                "type" => kind = Some(value.to_owned()),
                "name" => name = Some(value.to_owned()),
                _ => {}
            }
        }
    }
    let (Some("button"), Some(name)) = (kind.as_deref(), name) else {
        return Flow::Continue;
    };
    let mut st = shared.state();
    st.buttons.push(name);
    let limit = st.faults.iter().find_map(|f| match f {
        Fault::ClosePointerAfter(n) => Some(*n),
        _ => None,
    });
    let Some(conn) = st.conn(id) else {
        return Flow::Continue;
    };
    conn.buttons += 1;
    match limit {
        Some(n) if conn.buttons >= n => Flow::Drop,
        _ => Flow::Continue,
    }
}

fn handle_main(
    shared: &Arc<Shared>,
    conn_id: u64,
    tx: &mpsc::UnboundedSender<Out>,
    text: &str,
) -> Flow {
    let Ok(msg) = serde_json::from_str::<Value>(text) else {
        return Flow::Continue;
    };
    let kind = msg["type"].as_str().unwrap_or_default().to_owned();
    let id = match &msg["id"] {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    };
    let payload = msg.get("payload").cloned().unwrap_or_else(|| json!({}));
    match kind.as_str() {
        "hello" => {
            let hello = json!({
                "type": "hello",
                "id": id,
                "payload": {
                    "protocolVersion": 1,
                    "deviceType": "tv",
                    "deviceOS": "webOS",
                    "pairingTypes": ["PROMPT", "PIN"],
                },
            });
            let _ = tx.send(Out::Text(hello.to_string()));
            Flow::Continue
        }
        "register" => {
            handle_register(shared, conn_id, tx, &id, payload);
            Flow::Continue
        }
        "request" | "subscribe" => {
            let uri = msg["uri"].as_str().unwrap_or_default().to_owned();
            handle_request(shared, conn_id, &kind, &id, &uri, payload)
        }
        _ => Flow::Continue,
    }
}

fn handle_register(
    shared: &Arc<Shared>,
    conn_id: u64,
    tx: &mpsc::UnboundedSender<Out>,
    id: &str,
    payload: Value,
) {
    let mut st = shared.state();
    st.registrations.push(payload.clone());
    let signed = payload
        .get("manifest")
        .is_some_and(|m| m.get("signatures").is_some() || m.get("signed").is_some());
    if st.reject_signed_manifest && signed {
        let _ = tx.send(Out::Text(error(id, "500 Application error")));
        return;
    }
    if let Some(key) = payload.get("client-key").and_then(Value::as_str) {
        if st.known_keys.iter().any(|k| k == key) {
            if let Some(conn) = st.conn(conn_id) {
                conn.registered = true;
            }
            let msg = json!({ "type": "registered", "id": id, "payload": { "client-key": key } });
            let _ = tx.send(Out::Text(msg.to_string()));
            return;
        }
    }
    let prompt = reply(id, json!({ "pairingType": "PROMPT", "returnValue": true }));
    let _ = tx.send(Out::Text(prompt));
    let pairing = st.pairing;
    let delay = st.prompt_delay;
    drop(st);
    if pairing == Pairing::NoAnswer {
        return;
    }
    let s = Arc::clone(shared);
    let tx = tx.clone();
    let id = id.to_owned();
    shared.spawn(async move {
        tokio::time::sleep(delay).await;
        let mut st = s.state();
        if st.conn(conn_id).is_none() {
            return;
        }
        match pairing {
            Pairing::Accept => {
                let key = format!("sim-key-{}", st.next_key);
                st.next_key += 1;
                st.known_keys.push(key.clone());
                if let Some(conn) = st.conn(conn_id) {
                    conn.registered = true;
                }
                let msg =
                    json!({ "type": "registered", "id": id, "payload": { "client-key": key } });
                let _ = tx.send(Out::Text(msg.to_string()));
            }
            Pairing::Refuse => {
                let _ = tx.send(Out::Text(error(&id, "403 cancelled")));
            }
            Pairing::NoAnswer => {}
        }
    });
}

fn handle_request(
    shared: &Arc<Shared>,
    conn_id: u64,
    kind: &str,
    id: &str,
    uri: &str,
    payload: Value,
) -> Flow {
    let mut st = shared.state();
    st.requests.push(RecordedRequest {
        kind: kind.to_owned(),
        id: id.to_owned(),
        uri: uri.to_owned(),
        payload: payload.clone(),
    });
    let path = norm(uri);
    if st.has_fault(|f| matches!(f, Fault::CloseMainOn(u) if norm(u) == path)) {
        return Flow::Drop;
    }
    if st.has_fault(|f| matches!(f, Fault::Silence(u) if norm(u) == path)) {
        return Flow::Continue;
    }
    let registered = st.conn(conn_id).is_some_and(|c| c.registered);
    let message = if !registered && path != "system/getSystemInfo" {
        error(id, "401 insufficient permissions (not registered)")
    } else {
        if kind == "subscribe" && path == "audio/getVolume" {
            if let Some(conn) = st.conn(conn_id) {
                conn.volume_subs.push(id.to_owned());
            }
        }
        if kind == "subscribe" {
            if let Some(conn) = st.conn(conn_id) {
                if path.ends_with("/getPowerState") {
                    conn.power_subs.push(id.to_owned());
                } else if path.ends_with("/registerRemoteKeyboard") {
                    conn.keyboard_subs.push(id.to_owned());
                }
            }
        }
        match answer(shared, &mut st, path, &payload) {
            Ok(mut body) => {
                if kind == "subscribe" {
                    body["subscribed"] = Value::Bool(true);
                }
                reply(id, body)
            }
            Err(message) => error(id, &message),
        }
    };
    let out_of_order = st.has_fault(|f| matches!(f, Fault::OutOfOrder));
    let Some(conn) = st.conn(conn_id) else {
        return Flow::Continue;
    };
    if out_of_order {
        match conn.held_reply.take() {
            Some(held) => {
                let _ = conn.tx.send(Out::Text(message));
                let _ = conn.tx.send(Out::Text(held));
            }
            None => conn.held_reply = Some(message),
        }
    } else {
        let _ = conn.tx.send(Out::Text(message));
    }
    Flow::Continue
}

fn ok() -> Value {
    json!({ "returnValue": true })
}

fn answer(shared: &Shared, st: &mut State, path: &str, payload: &Value) -> Result<Value, String> {
    match path {
        "system/getSystemInfo" => {
            let mut body = ok();
            if let Some(model) = &st.model_name {
                body["modelName"] = json!(model);
            }
            Ok(body)
        }
        "com.webos.service.connectionmanager/getinfo" => {
            let mut body = ok();
            if let Some(mac) = &st.wired_mac {
                body["wiredInfo"] = json!({ "macAddress": mac });
            }
            if let Some(mac) = &st.wifi_mac {
                body["wifiInfo"] = json!({ "macAddress": mac });
            }
            Ok(body)
        }
        "com.webos.applicationManager/listLaunchPoints" => {
            Ok(st.launch_points(shared.tls, shared.http_port))
        }
        "com.webos.applicationManager/getForegroundAppInfo" => {
            let mut body = ok();
            if let Some(app) = &st.foreground_app {
                body["appId"] = json!(app);
            }
            Ok(body)
        }
        "system.launcher/launch" => {
            let app = payload["id"].as_str().unwrap_or_default();
            if !st.apps.iter().any(|a| a.id == app) {
                return Err("404 app not found".to_owned());
            }
            st.foreground_app = Some(app.to_owned());
            Ok(json!({ "returnValue": true, "id": app }))
        }
        "tv/getChannelList" => Ok(st.channel_list()),
        "tv/openChannel" => {
            let channel = payload["channelId"].as_str().unwrap_or_default();
            if !st.channels.iter().any(|c| c.id == channel) {
                return Err("404 channel not found".to_owned());
            }
            Ok(ok())
        }
        "tv/channelUp" | "tv/channelDown" | "system/turnOff" => Ok(ok()),
        "tv/getExternalInputList" => Ok(st.input_list()),
        "tv/switchInput" => {
            let input = payload["inputId"].as_str().unwrap_or_default();
            if !st.inputs.iter().any(|i| i.id == input) {
                return Err("404 input not found".to_owned());
            }
            Ok(ok())
        }
        "com.webos.service.tvpower/power/getPowerState" => match &st.power {
            Some(state) => Ok(json!({ "returnValue": true, "state": state })),
            None => Err("404 no such service or method".to_owned()),
        },
        "com.webos.service.ime/registerRemoteKeyboard" => Ok(st.keyboard_payload()),
        "com.webos.service.ime/insertText"
        | "com.webos.service.ime/deleteCharacters"
        | "com.webos.service.ime/sendEnterKey" => {
            let Some(field) = &mut st.field else {
                return Err("500 no text field".to_owned());
            };
            if path.ends_with("insertText") {
                field.push_str(payload["text"].as_str().unwrap_or_default());
            } else if path.ends_with("deleteCharacters") {
                for _ in 0..payload["count"].as_u64().unwrap_or(0) {
                    field.pop();
                }
            } else {
                let text = field.clone();
                st.submitted.push(text);
            }
            Ok(ok())
        }
        "audio/getVolume" => Ok(st.volume_payload(false)),
        "audio/volumeUp" | "audio/volumeDown" | "audio/setMute" | "audio/setVolume" => {
            match path {
                "audio/volumeUp" => st.volume = (st.volume + 1).min(100),
                "audio/volumeDown" => st.volume = st.volume.saturating_sub(1),
                "audio/setMute" => st.muted = payload["mute"].as_bool().unwrap_or(false),
                _ => {
                    let volume = payload["volume"].as_u64().unwrap_or(0).min(100);
                    st.volume = u32::try_from(volume).unwrap_or(100);
                }
            }
            st.push_volume();
            Ok(ok())
        }
        "com.webos.service.networkinput/getPointerInputSocket" => {
            let n = st.next_pointer;
            st.next_pointer += 1;
            let socket = format!(
                "{}://127.0.0.1:{}/pointer/{n}",
                shared.scheme(),
                shared.port
            );
            Ok(json!({ "returnValue": true, "socketPath": socket }))
        }
        _ => Err("404 no such service or method".to_owned()),
    }
}

async fn accept_http(shared: Arc<Shared>, listener: TcpListener) {
    loop {
        let Ok((tcp, _)) = listener.accept().await else {
            continue;
        };
        let s = Arc::clone(&shared);
        shared.spawn(async move {
            let acceptor = lock(&s.acceptor).clone();
            match acceptor {
                Some(acceptor) => {
                    if let Ok(tls) = acceptor.accept(tcp).await {
                        serve_http(s, tls).await;
                    }
                }
                None => serve_http(s, tcp).await,
            }
        });
    }
}

async fn serve_http<S>(shared: Arc<Shared>, mut tcp: S)
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let mut head = Vec::new();
    let mut chunk = [0u8; 1024];
    loop {
        let Ok(n) = tcp.read(&mut chunk).await else {
            return;
        };
        if n == 0 {
            return;
        }
        head.extend_from_slice(&chunk[..n]);
        if head.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
        if head.len() > 16 * 1024 {
            return;
        }
    }
    let text = String::from_utf8_lossy(&head);
    let path = text.split_whitespace().nth(1).unwrap_or("/").to_owned();
    let icon = {
        let mut st = shared.state();
        st.icon_fetches.push(path.clone());
        path.strip_prefix("/icons/")
            .and_then(|p| p.strip_suffix(".png"))
            .and_then(|app_id| st.apps.iter().find(|a| a.id == app_id))
            .and_then(|app| app.icon.clone())
    };
    let (status, extra, body) = match icon {
        Some(Icon::Png(bytes)) => ("200 OK", "Content-Type: image/png\r\n".to_owned(), bytes),
        Some(Icon::Oversized(size)) => {
            let mut bytes = SAMPLE_ICON.to_vec();
            bytes.resize(size.max(SAMPLE_ICON.len()), 0);
            ("200 OK", "Content-Type: image/png\r\n".to_owned(), bytes)
        }
        Some(Icon::RedirectTo(url)) => ("302 Found", format!("Location: {url}\r\n"), Vec::new()),
        Some(Icon::NotFound) | Some(Icon::Listed(_)) | None => {
            ("404 Not Found", String::new(), Vec::new())
        }
    };
    let header = format!(
        "HTTP/1.1 {status}\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    if tcp.write_all(header.as_bytes()).await.is_ok() {
        let _ = tcp.write_all(&body).await;
    }
    let _ = tcp.shutdown().await;
}
