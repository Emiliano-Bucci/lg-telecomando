//! Connection, registration (pairing) and requests over SSAP.
//!
//! The TV is tried on `wss` first, with its self-signed certificate pinned by
//! fingerprint after the first pairing, then on plain `ws` only while no
//! fingerprint is saved. The client key is never logged nor shown by `Debug`.

use std::collections::HashMap;
use std::fmt;
use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use futures_util::{FutureExt, SinkExt, StreamExt};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, SignatureScheme};
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::{timeout, timeout_at, Instant};
use tokio_rustls::TlsConnector;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use crate::manifest;
use crate::model::{ConnectionState, TvError};

/// Maximum waits. Tests shorten them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Timeouts {
    /// TCP, TLS and WebSocket handshakes of one address.
    pub connect: Duration,
    /// Answer to a request (and to `register` before the prompt).
    pub request: Duration,
    /// User's answer to the prompt shown on the TV (the TV gives up at 120 s).
    pub confirm: Duration,
}

impl Default for Timeouts {
    fn default() -> Self {
        Self {
            connect: Duration::from_secs(3),
            request: Duration::from_secs(5),
            confirm: Duration::from_secs(130),
        }
    }
}

/// Where and how to connect.
#[derive(Clone)]
pub struct ConnectOptions {
    /// `wss://IP:3001`.
    pub secure_url: String,
    /// `ws://IP:3000`, tried only when `wss` fails and no fingerprint is saved.
    pub plain_url: String,
    /// Key saved at the previous pairing.
    pub client_key: Option<String>,
    /// Fingerprint of the certificate saved at the previous pairing over `wss`.
    pub fingerprint: Option<String>,
    pub timeouts: Timeouts,
}

impl ConnectOptions {
    /// Default addresses of a TV (see [`crate::endpoints`]).
    pub fn new(ip: Ipv4Addr) -> Self {
        let [secure, plain] = crate::endpoints(ip);
        Self::with_urls(secure, plain)
    }

    /// Explicit addresses, without key nor fingerprint.
    pub fn with_urls(secure_url: impl Into<String>, plain_url: impl Into<String>) -> Self {
        Self {
            secure_url: secure_url.into(),
            plain_url: plain_url.into(),
            client_key: None,
            fingerprint: None,
            timeouts: Timeouts::default(),
        }
    }
}

impl fmt::Debug for ConnectOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ConnectOptions")
            .field("secure_url", &self.secure_url)
            .field("plain_url", &self.plain_url)
            .field("client_key", &self.client_key.as_ref().map(|_| "<hidden>"))
            .field("fingerprint", &self.fingerprint)
            .field("timeouts", &self.timeouts)
            .finish()
    }
}

/// What can go wrong talking to the TV.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    /// No address answered.
    Unreachable,
    /// The TV did not answer in time.
    Timeout,
    /// The pairing prompt was refused or left unanswered.
    Refused,
    /// The certificate differs from the one saved at pairing.
    IdentityChanged,
    /// The pairing was cancelled by the app.
    Cancelled,
    /// The socket closed.
    Closed,
    /// The TV answered with an error.
    Tv(String),
    /// The TV sent something unexpected.
    Protocol(String),
    /// The session is not connected now: the command is refused, not queued.
    NotConnected,
    /// The packet that switches the TV on could not be sent.
    WakeFailed(String),
    /// The TV cannot be switched on: its MAC is not known yet.
    WakeUnknown,
}

impl Error {
    /// Stable code for the UI.
    pub fn code(&self) -> &'static str {
        match self {
            Error::Unreachable => "unreachable",
            Error::Timeout => "timeout",
            Error::Refused => "refused",
            Error::IdentityChanged => "identity_changed",
            Error::Cancelled => "cancelled",
            Error::Closed => "closed",
            Error::Tv(_) => "tv_error",
            Error::Protocol(_) => "protocol",
            Error::NotConnected => "not_connected",
            Error::WakeFailed(_) => "wake_failed",
            Error::WakeUnknown => "wake_unknown",
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Unreachable => f.write_str("the TV cannot be reached"),
            Error::Timeout => f.write_str("the TV did not answer in time"),
            Error::Refused => f.write_str("the pairing was refused on the TV"),
            Error::IdentityChanged => f.write_str("the TV certificate changed since the pairing"),
            Error::Cancelled => f.write_str("the pairing was cancelled"),
            Error::Closed => f.write_str("the connection with the TV closed"),
            Error::Tv(message) => write!(f, "the TV answered: {message}"),
            Error::Protocol(message) => write!(f, "unexpected message from the TV: {message}"),
            Error::NotConnected => f.write_str("the TV is not connected now"),
            Error::WakeFailed(reason) => write!(f, "the TV could not be switched on: {reason}"),
            Error::WakeUnknown => f.write_str("the MAC address of the TV is not known yet"),
        }
    }
}

impl std::error::Error for Error {}

impl From<Error> for TvError {
    fn from(error: Error) -> Self {
        TvError {
            code: error.code().to_owned(),
            message: error.to_string(),
        }
    }
}

/// Cancels a [`connect`] in progress: its socket is dropped, no key returned.
#[derive(Clone)]
pub struct CancelToken(Arc<watch::Sender<bool>>);

impl Default for CancelToken {
    fn default() -> Self {
        Self::new()
    }
}

impl CancelToken {
    pub fn new() -> Self {
        Self(Arc::new(watch::Sender::new(false)))
    }

    pub fn cancel(&self) {
        self.0.send_replace(true);
    }

    pub fn is_cancelled(&self) -> bool {
        *self.0.borrow()
    }

    async fn cancelled(&self) {
        let mut rx = self.0.subscribe();
        // The sender lives in `self`, so this only returns once cancelled.
        let _ = rx.wait_for(|cancelled| *cancelled).await;
    }
}

/// SHA-256 of a DER certificate, lowercase hex.
pub fn certificate_fingerprint(der: &[u8]) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, der);
    digest.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

/// A registered connection.
pub struct Session {
    pub client: Client,
    /// Key to save for the next connection.
    pub client_key: String,
    /// Certificate fingerprint to save (`None` over plain `ws`).
    pub fingerprint: Option<String>,
}

impl fmt::Debug for Session {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Session")
            .field("client_key", &"<hidden>")
            .field("fingerprint", &self.fingerprint)
            .finish_non_exhaustive()
    }
}

/// Connects and registers. `on_state` hears `AwaitingConfirmation` when the
/// TV shows the pairing prompt. Cancelling `cancel` drops the socket.
pub async fn connect<F>(
    options: &ConnectOptions,
    cancel: &CancelToken,
    mut on_state: F,
) -> Result<Session, Error>
where
    F: FnMut(ConnectionState) + Send,
{
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(Error::Cancelled),
        result = connect_inner(options, &mut on_state) => result,
    }
}

async fn connect_inner<F>(options: &ConnectOptions, on_state: &mut F) -> Result<Session, Error>
where
    F: FnMut(ConnectionState) + Send,
{
    let (mut ws, fingerprint) = open(options).await?;
    let client_key = register(&mut ws, options, on_state).await?;
    let url = if fingerprint.is_some() {
        &options.secure_url
    } else {
        &options.plain_url
    };
    let peer = Peer {
        host: bare_host(host_port(url)?).to_owned(),
        fingerprint: fingerprint.clone(),
    };
    Ok(Session {
        client: Client::start(ws, options.timeouts, peer),
        client_key,
        fingerprint,
    })
}

trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

type Ws = WebSocketStream<Box<dyn Io>>;

/// Opens the WebSocket: `wss` first, `ws` only without a saved fingerprint.
async fn open(options: &ConnectOptions) -> Result<(Ws, Option<String>), Error> {
    let limit = options.timeouts.connect;
    let secure = timeout(
        limit,
        open_secure(&options.secure_url, &options.fingerprint),
    )
    .await;
    match secure {
        Ok(Ok((ws, fingerprint))) => return Ok((ws, Some(fingerprint))),
        Ok(Err(Error::IdentityChanged)) => return Err(Error::IdentityChanged),
        Ok(Err(_)) | Err(_) => {}
    }
    if options.fingerprint.is_some() {
        // Paired over TLS: never fall back to a socket where the key travels in clear.
        return Err(Error::Unreachable);
    }
    match timeout(limit, open_plain(&options.plain_url)).await {
        Ok(Ok(ws)) => Ok((ws, None)),
        Ok(Err(_)) | Err(_) => Err(Error::Unreachable),
    }
}

fn host_port(url: &str) -> Result<&str, Error> {
    let rest = url
        .split_once("://")
        .map(|(_, rest)| rest)
        .ok_or(Error::Unreachable)?;
    let host = rest.split('/').next().unwrap_or_default();
    if host.is_empty() {
        return Err(Error::Unreachable);
    }
    Ok(host)
}

async fn open_plain(url: &str) -> Result<Ws, Error> {
    let tcp = TcpStream::connect(host_port(url)?)
        .await
        .map_err(|_| Error::Unreachable)?;
    let stream: Box<dyn Io> = Box::new(tcp);
    let (ws, _) = tokio_tungstenite::client_async(url, stream)
        .await
        .map_err(|_| Error::Unreachable)?;
    Ok(ws)
}

/// The host of `host:port`, without the port nor IPv6 brackets.
fn bare_host(address: &str) -> &str {
    let host = if address.starts_with('[') {
        address.split_once(']').map_or(address, |(host, _)| host)
    } else {
        address.rsplit_once(':').map_or(address, |(host, _)| host)
    };
    host.trim_start_matches('[').trim_end_matches(']')
}

/// TLS towards `address` (`host:port`) accepting the self-signed certificate
/// of the TV, which must match `saved` when given.
pub(crate) async fn tls_connect(
    address: &str,
    saved: &Option<String>,
) -> Result<(tokio_rustls::client::TlsStream<TcpStream>, String), Error> {
    let host = bare_host(address);
    let name = ServerName::try_from(host.to_owned()).map_err(|_| Error::Unreachable)?;
    let provider = crypto_provider();
    let config = rustls::ClientConfig::builder_with_provider(Arc::clone(&provider))
        .with_safe_default_protocol_versions()
        .map_err(|_| Error::Unreachable)?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(SelfSigned(provider)))
        .with_no_client_auth();
    let tcp = TcpStream::connect(address)
        .await
        .map_err(|_| Error::Unreachable)?;
    let tls = TlsConnector::from(Arc::new(config))
        .connect(name, tcp)
        .await
        .map_err(|_| Error::Unreachable)?;
    let der = tls
        .get_ref()
        .1
        .peer_certificates()
        .and_then(|certs| certs.first())
        .ok_or(Error::Unreachable)?;
    let fingerprint = certificate_fingerprint(der.as_ref());
    if let Some(saved) = saved {
        if !saved.eq_ignore_ascii_case(&fingerprint) {
            return Err(Error::IdentityChanged);
        }
    }
    Ok((tls, fingerprint))
}

async fn open_secure(url: &str, saved: &Option<String>) -> Result<(Ws, String), Error> {
    let (tls, fingerprint) = tls_connect(host_port(url)?, saved).await?;
    let stream: Box<dyn Io> = Box::new(tls);
    let (ws, _) = tokio_tungstenite::client_async(url, stream)
        .await
        .map_err(|_| Error::Unreachable)?;
    Ok((ws, fingerprint))
}

/// The *ring* provider: no OpenSSL nor aws-lc to build for Android.
///
/// rustls deprecates it only for lacking post-quantum key exchange.
#[allow(deprecated)]
fn crypto_provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// Accepts any certificate (TVs are self-signed: they are pinned by
/// fingerprint instead) but still checks the handshake signatures.
#[derive(Debug)]
struct SelfSigned(Arc<CryptoProvider>);

impl ServerCertVerifier for SelfSigned {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

async fn send(ws: &mut Ws, message: Value) -> Result<(), Error> {
    ws.send(Message::Text(message.to_string().into()))
        .await
        .map_err(|_| Error::Closed)
}

/// Next JSON message; malformed text is skipped.
async fn next_json(ws: &mut Ws) -> Result<Value, Error> {
    loop {
        match ws.next().await {
            Some(Ok(Message::Text(text))) => {
                if let Ok(value) = serde_json::from_str::<Value>(text.as_str()) {
                    return Ok(value);
                }
            }
            Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return Err(Error::Closed),
            Some(Ok(_)) => {}
        }
    }
}

fn error_text(message: &Value) -> String {
    message["error"]
        .as_str()
        .or_else(|| message["payload"]["errorText"].as_str())
        .unwrap_or("error")
        .to_owned()
}

fn is_refusal(text: &str) -> bool {
    text.starts_with("403") || text.to_ascii_lowercase().contains("cancel")
}

/// Registers and returns the client key.
async fn register<F>(
    ws: &mut Ws,
    options: &ConnectOptions,
    on_state: &mut F,
) -> Result<String, Error>
where
    F: FnMut(ConnectionState) + Send,
{
    send(ws, json!({ "id": "hello", "type": "hello", "payload": {} })).await?;
    send(
        ws,
        json!({
            "id": "get_sys_info",
            "type": "request",
            "uri": "ssap://system/getSystemInfo",
            "payload": {},
        }),
    )
    .await?;
    let mut signed = true;
    let mut attempt = 0u32;
    'attempts: loop {
        let id = format!("register_{attempt}");
        let mut payload = json!({
            "forcePairing": false,
            "pairingType": "PROMPT",
            "manifest": if signed { manifest::signed() } else { manifest::unsigned() },
        });
        if let Some(key) = &options.client_key {
            payload["client-key"] = json!(key);
        }
        send(
            ws,
            json!({ "id": id, "type": "register", "payload": payload }),
        )
        .await?;
        let mut prompted = false;
        let mut deadline = Instant::now() + options.timeouts.request;
        loop {
            let message = match timeout_at(deadline, next_json(ws)).await {
                Ok(message) => message?,
                Err(_) if prompted => return Err(Error::Refused),
                Err(_) => return Err(Error::Timeout),
            };
            if message["id"].as_str() != Some(id.as_str()) {
                continue;
            }
            match message["type"].as_str().unwrap_or_default() {
                "response" => {
                    if message["payload"]["pairingType"] == "PROMPT" && !prompted {
                        prompted = true;
                        deadline = Instant::now() + options.timeouts.confirm;
                        on_state(ConnectionState::AwaitingConfirmation);
                    }
                }
                "registered" => {
                    return message["payload"]["client-key"]
                        .as_str()
                        .filter(|key| !key.is_empty())
                        .map(str::to_owned)
                        .ok_or_else(|| Error::Protocol("registered without a key".to_owned()));
                }
                "error" => {
                    let text = error_text(&message);
                    if prompted || is_refusal(&text) {
                        return Err(Error::Refused);
                    }
                    if signed {
                        // Newer firmware refuses the signed manifest: retry once without.
                        signed = false;
                        attempt += 1;
                        continue 'attempts;
                    }
                    return Err(Error::Tv(text));
                }
                _ => {}
            }
        }
    }
}

enum Command {
    Text(String),
    Close,
}

type Reply = oneshot::Sender<Result<Value, Error>>;

struct Pending {
    open: bool,
    waiting: HashMap<String, Reply>,
    /// Subscriptions: every reply with this id goes to the channel.
    subscriptions: HashMap<String, mpsc::UnboundedSender<Result<Value, Error>>>,
}

/// Who is at the other end of the socket.
pub(crate) struct Peer {
    /// Host of the TV, without port (icons must come from it).
    pub(crate) host: String,
    /// Certificate fingerprint of the connection (`None` over plain `ws`).
    pub(crate) fingerprint: Option<String>,
}

struct Inner {
    tx: mpsc::UnboundedSender<Command>,
    pending: Arc<Mutex<Pending>>,
    next_id: AtomicU64,
    timeouts: Timeouts,
    /// Host and pinned certificate, also checked on a `wss` pointer socket
    /// and on `https` icons.
    peer: Peer,
    /// Second socket for the buttons, opened at the first key.
    pointer: tokio::sync::Mutex<Option<Ws>>,
}

/// URI that returns the address of the pointer (buttons) socket.
pub const POINTER_URI: &str = "ssap://com.webos.service.networkinput/getPointerInputSocket";

/// Replies to a subscription, in order. Ends with [`Error::Closed`].
pub struct Subscription {
    rx: mpsc::UnboundedReceiver<Result<Value, Error>>,
}

impl Subscription {
    /// Next reply (the first one is the current state).
    pub async fn next(&mut self) -> Result<Value, Error> {
        self.rx.recv().await.unwrap_or(Err(Error::Closed))
    }
}

fn ssap(uri: &str) -> String {
    if uri.starts_with("ssap://") {
        uri.to_owned()
    } else {
        format!("ssap://{uri}")
    }
}

/// The TV closed this socket (or it broke): checked without waiting.
fn is_dead(ws: &mut Ws) -> bool {
    loop {
        match ws.next().now_or_never() {
            None => return false,
            Some(Some(Ok(Message::Close(_)))) | Some(Some(Err(_))) | Some(None) => return true,
            Some(Some(Ok(_))) => {}
        }
    }
}

/// Sends requests on a registered socket; each reply is matched by its id.
/// Cloning shares the socket, which closes when the last clone is dropped.
#[derive(Clone)]
pub struct Client {
    inner: Arc<Inner>,
}

fn lock(pending: &Mutex<Pending>) -> MutexGuard<'_, Pending> {
    pending
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Client {
    fn start(ws: Ws, timeouts: Timeouts, peer: Peer) -> Client {
        let (tx, rx) = mpsc::unbounded_channel();
        let pending = Arc::new(Mutex::new(Pending {
            open: true,
            waiting: HashMap::new(),
            subscriptions: HashMap::new(),
        }));
        tokio::spawn(pump(ws, rx, Arc::clone(&pending)));
        Client {
            inner: Arc::new(Inner {
                tx,
                pending,
                next_id: AtomicU64::new(1),
                timeouts,
                peer,
                pointer: tokio::sync::Mutex::new(None),
            }),
        }
    }

    pub(crate) fn peer(&self) -> &Peer {
        &self.inner.peer
    }

    pub(crate) fn request_timeout(&self) -> Duration {
        self.inner.timeouts.request
    }

    fn next_id(&self, prefix: &str) -> String {
        let n = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        format!("{prefix}_{n}")
    }

    /// Subscribes to a URI (`ssap://` is added when missing): the TV sends
    /// the current value, then one reply per change.
    pub fn subscribe(&self, uri: &str, payload: Value) -> Result<Subscription, Error> {
        let id = self.next_id("sub");
        let (sub_tx, rx) = mpsc::unbounded_channel();
        {
            let mut pending = lock(&self.inner.pending);
            if !pending.open {
                return Err(Error::Closed);
            }
            pending.subscriptions.insert(id.clone(), sub_tx);
        }
        let message =
            json!({ "id": id, "type": "subscribe", "uri": ssap(uri), "payload": payload });
        if self
            .inner
            .tx
            .send(Command::Text(message.to_string()))
            .is_err()
        {
            lock(&self.inner.pending).subscriptions.remove(&id);
            return Err(Error::Closed);
        }
        Ok(Subscription { rx })
    }

    /// Sends a button on the pointer socket, opening it when missing. A socket
    /// the TV has closed is reopened once and the button sent once.
    pub(crate) async fn send_button(&self, name: &str) -> Result<(), Error> {
        let text = format!("type:button\nname:{name}\n\n");
        let mut pointer = self.inner.pointer.lock().await;
        if pointer.as_mut().is_some_and(is_dead) {
            *pointer = None;
        }
        let mut fresh = false;
        loop {
            let ws = match pointer.as_mut() {
                Some(ws) => ws,
                None => {
                    fresh = true;
                    pointer.insert(self.open_pointer().await?)
                }
            };
            if ws.send(Message::Text(text.clone().into())).await.is_ok() {
                return Ok(());
            }
            *pointer = None;
            if fresh {
                return Err(Error::Closed);
            }
        }
    }

    async fn open_pointer(&self) -> Result<Ws, Error> {
        let reply = self.request(POINTER_URI, json!({})).await?;
        let url = reply["socketPath"]
            .as_str()
            .filter(|url| !url.is_empty())
            .ok_or_else(|| Error::Protocol("pointer socket without socketPath".to_owned()))?;
        let limit = self.inner.timeouts.connect;
        let opened = if url.starts_with("wss://") {
            timeout(limit, async {
                open_secure(url, &self.inner.peer.fingerprint)
                    .await
                    .map(|(ws, _)| ws)
            })
            .await
        } else {
            timeout(limit, open_plain(url)).await
        };
        match opened {
            Ok(result) => result,
            Err(_) => Err(Error::Timeout),
        }
    }

    /// Sends a request (`ssap://` is added when missing) and waits for its reply.
    pub async fn request(&self, uri: &str, payload: Value) -> Result<Value, Error> {
        let id = self.next_id("req");
        let (reply_tx, reply_rx) = oneshot::channel();
        {
            let mut pending = lock(&self.inner.pending);
            if !pending.open {
                return Err(Error::Closed);
            }
            pending.waiting.insert(id.clone(), reply_tx);
        }
        let message = json!({ "id": id, "type": "request", "uri": ssap(uri), "payload": payload });
        if self
            .inner
            .tx
            .send(Command::Text(message.to_string()))
            .is_err()
        {
            lock(&self.inner.pending).waiting.remove(&id);
            return Err(Error::Closed);
        }
        match timeout(self.inner.timeouts.request, reply_rx).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err(Error::Closed),
            Err(_) => {
                lock(&self.inner.pending).waiting.remove(&id);
                Err(Error::Timeout)
            }
        }
    }

    /// Closes the socket; requests in flight fail with [`Error::Closed`].
    pub fn close(&self) {
        let _ = self.inner.tx.send(Command::Close);
        if let Ok(mut pointer) = self.inner.pointer.try_lock() {
            *pointer = None;
        }
    }

    /// The socket is closed (by either side).
    pub fn is_closed(&self) -> bool {
        !lock(&self.inner.pending).open
    }
}

async fn pump(ws: Ws, mut rx: mpsc::UnboundedReceiver<Command>, pending: Arc<Mutex<Pending>>) {
    let (mut sink, mut stream) = ws.split();
    loop {
        tokio::select! {
            command = rx.recv() => match command {
                Some(Command::Text(text)) => {
                    if sink.send(Message::Text(text.into())).await.is_err() {
                        break;
                    }
                }
                Some(Command::Close) | None => {
                    let _ = sink.close().await;
                    break;
                }
            },
            incoming = stream.next() => match incoming {
                Some(Ok(Message::Text(text))) => dispatch(&pending, text.as_str()),
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                Some(Ok(_)) => {}
            },
        }
    }
    let waiting = {
        let mut pending = lock(&pending);
        pending.open = false;
        // Dropping the senders ends every subscription with `Closed`.
        pending.subscriptions.clear();
        std::mem::take(&mut pending.waiting)
    };
    for (_, reply) in waiting {
        let _ = reply.send(Err(Error::Closed));
    }
}

fn dispatch(pending: &Mutex<Pending>, text: &str) {
    let Ok(message) = serde_json::from_str::<Value>(text) else {
        return;
    };
    let Some(id) = message["id"].as_str() else {
        return;
    };
    let result = match message["type"].as_str().unwrap_or_default() {
        "response" => {
            let payload = message.get("payload").cloned().unwrap_or(Value::Null);
            if payload["returnValue"] == Value::Bool(false) {
                let text = payload["errorText"]
                    .as_str()
                    .map(str::to_owned)
                    .or_else(|| payload.get("errorCode").map(Value::to_string))
                    .unwrap_or_else(|| "error".to_owned());
                Err(Error::Tv(text))
            } else {
                Ok(payload)
            }
        }
        "error" => Err(Error::Tv(error_text(&message))),
        _ => return,
    };
    let mut pending = lock(pending);
    if let Some(reply) = pending.waiting.remove(id) {
        let _ = reply.send(result);
    } else if let Some(sub) = pending.subscriptions.get(id) {
        if sub.send(result).is_err() {
            // Nobody listens any more.
            pending.subscriptions.remove(id);
        }
    }
}
