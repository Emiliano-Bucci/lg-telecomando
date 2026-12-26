//! Connection, pairing and requests against the simulated TV.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use webos::model::ConnectionState;
use webos::{
    certificate_fingerprint, connect, CancelToken, ConnectOptions, Error, Session, Timeouts,
};
use webos_sim::{Fault, Pairing, SimConfig, TvSim};

const FAST: Timeouts = Timeouts {
    connect: Duration::from_secs(2),
    request: Duration::from_secs(2),
    confirm: Duration::from_secs(3),
};

/// A local address where nothing listens.
fn dead_url(scheme: &str) -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    let port = listener.local_addr().expect("addr").port();
    drop(listener);
    format!("{scheme}://127.0.0.1:{port}")
}

/// Options for a TLS simulation (plain address dead).
fn tls_options(sim: &TvSim) -> ConnectOptions {
    let mut options = ConnectOptions::with_urls(sim.url(), dead_url("ws"));
    options.timeouts = FAST;
    options
}

/// Options for a plain simulation (TLS address dead).
fn plain_options(sim: &TvSim) -> ConnectOptions {
    let mut options = ConnectOptions::with_urls(dead_url("wss"), sim.url());
    options.timeouts = FAST;
    options
}

type States = Arc<Mutex<Vec<ConnectionState>>>;

async fn connect_recording(
    options: &ConnectOptions,
) -> (Result<Session, Error>, Vec<ConnectionState>) {
    let states: States = Arc::default();
    let sink = Arc::clone(&states);
    let result = connect(options, &CancelToken::new(), move |s| {
        sink.lock().expect("states").push(s);
    })
    .await;
    let states = states.lock().expect("states").clone();
    (result, states)
}

async fn eventually(what: &str, check: impl Fn() -> bool) {
    for _ in 0..100 {
        if check() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("{what}: never true");
}

fn signed(registration: &Value) -> bool {
    let manifest = &registration["manifest"];
    manifest.get("signatures").is_some() || manifest.get("signed").is_some()
}

#[tokio::test]
async fn connects_over_self_signed_tls() {
    let sim = TvSim::start(SimConfig::tls()).await;
    let options = tls_options(&sim);
    let (result, _) = connect_recording(&options).await;
    let session = result.expect("connected over wss");
    let cert = sim.certificate_der().expect("certificate");
    assert_eq!(session.fingerprint, Some(certificate_fingerprint(&cert)));
    assert_eq!(session.client_key, "sim-key-1");
    let info = session
        .client
        .request("system/getSystemInfo", json!({}))
        .await
        .expect("request over wss");
    assert_eq!(info["modelName"], "OLED55C34LA");
    // The key is hidden from Debug output.
    assert!(!format!("{session:?}").contains("sim-key-1"));
}

#[tokio::test]
async fn falls_back_to_plain_ws() {
    let sim = TvSim::start(SimConfig::default()).await;
    let options = plain_options(&sim);
    let (result, _) = connect_recording(&options).await;
    let session = result.expect("connected over ws");
    assert_eq!(session.fingerprint, None);
    assert_eq!(session.client_key, "sim-key-1");
    assert_eq!(sim.main_connections(), 1);
}

#[tokio::test]
async fn never_sends_key_in_clear_after_tls_pairing() {
    let sim = TvSim::start(SimConfig {
        known_keys: vec!["saved-key".to_owned()],
        ..SimConfig::default()
    })
    .await;
    let mut options = plain_options(&sim);
    options.client_key = Some("saved-key".to_owned());
    options.fingerprint = Some(certificate_fingerprint(b"certificate seen at pairing"));
    let (result, _) = connect_recording(&options).await;
    assert_eq!(result.err(), Some(Error::Unreachable));
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(sim.main_connections(), 0);
    assert!(sim.registrations().is_empty());
}

#[tokio::test]
async fn reports_prompt_then_returns_key() {
    let sim = TvSim::start(SimConfig::default()).await;
    let options = plain_options(&sim);
    let (result, states) = connect_recording(&options).await;
    let session = result.expect("paired");
    assert_eq!(states, vec![ConnectionState::AwaitingConfirmation]);
    assert_eq!(session.client_key, "sim-key-1");
    assert_eq!(sim.known_keys(), vec!["sim-key-1".to_owned()]);
    let registrations = sim.registrations();
    assert_eq!(registrations.len(), 1);
    assert!(registrations[0].get("client-key").is_none());
    assert_eq!(registrations[0]["pairingType"], "PROMPT");
}

#[tokio::test]
async fn reuses_saved_key_without_prompt() {
    let sim = TvSim::start(SimConfig {
        known_keys: vec!["saved-key".to_owned()],
        pairing: Pairing::Refuse,
        ..SimConfig::tls()
    })
    .await;
    let mut options = tls_options(&sim);
    options.client_key = Some("saved-key".to_owned());
    options.fingerprint = Some(certificate_fingerprint(
        &sim.certificate_der().expect("certificate"),
    ));
    let (result, states) = connect_recording(&options).await;
    let session = result.expect("registered with saved key");
    assert!(states.is_empty(), "no prompt expected, got {states:?}");
    assert_eq!(session.client_key, "saved-key");
    assert_eq!(sim.registrations()[0]["client-key"], "saved-key");
}

#[tokio::test]
async fn refused_pairing_is_an_error() {
    let sim = TvSim::start(SimConfig {
        pairing: Pairing::Refuse,
        ..SimConfig::default()
    })
    .await;
    let (result, states) = connect_recording(&plain_options(&sim)).await;
    assert_eq!(result.err(), Some(Error::Refused));
    assert_eq!(states, vec![ConnectionState::AwaitingConfirmation]);
    assert!(sim.known_keys().is_empty());

    // The prompt left unanswered expires: same error.
    let sim = TvSim::start(SimConfig {
        pairing: Pairing::NoAnswer,
        ..SimConfig::default()
    })
    .await;
    let mut options = plain_options(&sim);
    options.timeouts.confirm = Duration::from_millis(200);
    let (result, states) = connect_recording(&options).await;
    assert_eq!(result.err(), Some(Error::Refused));
    assert_eq!(states, vec![ConnectionState::AwaitingConfirmation]);
}

#[tokio::test]
async fn retries_without_signed_manifest() {
    let sim = TvSim::start(SimConfig {
        reject_signed_manifest: true,
        ..SimConfig::default()
    })
    .await;
    let (result, states) = connect_recording(&plain_options(&sim)).await;
    let session = result.expect("paired with the unsigned manifest");
    assert_eq!(session.client_key, "sim-key-1");
    assert_eq!(states, vec![ConnectionState::AwaitingConfirmation]);
    let registrations = sim.registrations();
    assert_eq!(registrations.len(), 2, "exactly one retry");
    assert!(signed(&registrations[0]));
    assert!(!signed(&registrations[1]));
    let permissions = registrations[1]["manifest"]["permissions"]
        .as_array()
        .expect("permissions");
    // Permissions of the signed part are merged into the top-level ones.
    assert!(permissions.contains(&json!("READ_INSTALLED_APPS")));
    assert!(permissions.contains(&json!("CONTROL_AUDIO")));
}

#[tokio::test]
async fn matches_responses_by_id() {
    let sim = TvSim::start(SimConfig::default()).await;
    let (result, _) = connect_recording(&plain_options(&sim)).await;
    let client = result.expect("paired").client;
    // Replies now come in pairs, the second one first.
    sim.add_fault(Fault::OutOfOrder);
    let (info, app) = tokio::join!(
        client.request("system/getSystemInfo", json!({})),
        client.request(
            "ssap://com.webos.applicationManager/getForegroundAppInfo",
            json!({})
        ),
    );
    let info = info.expect("system info");
    let app = app.expect("foreground app");
    assert_eq!(info["modelName"], "OLED55C34LA");
    assert!(info.get("appId").is_none());
    assert_eq!(app["appId"], "com.webos.app.livetv");
    assert!(app.get("modelName").is_none());
    let ids: Vec<String> = sim
        .requests()
        .iter()
        .skip(1) // get_sys_info of the handshake
        .map(|r| r.id.clone())
        .collect();
    assert_eq!(ids.len(), 2);
    assert_ne!(ids[0], ids[1]);
}

#[tokio::test]
async fn request_times_out() {
    let sim = TvSim::start(SimConfig {
        faults: vec![Fault::Silence("audio/getVolume".to_owned())],
        ..SimConfig::default()
    })
    .await;
    let mut options = plain_options(&sim);
    options.timeouts.request = Duration::from_millis(300);
    let (result, _) = connect_recording(&options).await;
    let client = result.expect("paired").client;
    let started = std::time::Instant::now();
    let error = client
        .request("audio/getVolume", json!({}))
        .await
        .expect_err("no answer");
    assert_eq!(error, Error::Timeout);
    assert!(started.elapsed() < Duration::from_secs(2));
    // The socket is still usable afterwards.
    let info = client
        .request("system/getSystemInfo", json!({}))
        .await
        .expect("later request");
    assert_eq!(info["modelName"], "OLED55C34LA");
}

#[tokio::test]
async fn changed_certificate_is_rejected() {
    let sim = TvSim::start(SimConfig::tls()).await;
    let (result, _) = connect_recording(&tls_options(&sim)).await;
    let first = result.expect("first pairing");
    let fingerprint = first.fingerprint.clone().expect("fingerprint");
    drop(first);

    sim.restart_with_new_certificate();
    let mut options = tls_options(&sim);
    options.client_key = Some("sim-key-1".to_owned());
    options.fingerprint = Some(fingerprint);
    let (result, states) = connect_recording(&options).await;
    assert_eq!(result.err(), Some(Error::IdentityChanged));
    assert!(states.is_empty());
    // Only the registration of the first pairing: the key was not sent again.
    assert_eq!(sim.registrations().len(), 1);
    assert_eq!(sim.main_connections(), 1);
}

#[tokio::test]
async fn cancelled_pairing_yields_no_key() {
    let sim = TvSim::start(SimConfig {
        pairing: Pairing::NoAnswer,
        ..SimConfig::default()
    })
    .await;
    let options = plain_options(&sim);
    let cancel = CancelToken::new();
    let (prompted_tx, prompted_rx) = tokio::sync::oneshot::channel();
    let mut prompted_tx = Some(prompted_tx);
    let task = {
        let cancel = cancel.clone();
        tokio::spawn(async move {
            connect(&options, &cancel, move |state| {
                if state == ConnectionState::AwaitingConfirmation {
                    if let Some(tx) = prompted_tx.take() {
                        let _ = tx.send(());
                    }
                }
            })
            .await
        })
    };
    prompted_rx.await.expect("prompt shown");
    assert_eq!(sim.open_main_sockets(), 1);
    cancel.cancel();
    let result = task.await.expect("task");
    assert_eq!(result.err(), Some(Error::Cancelled));
    eventually("socket closed", || sim.open_main_sockets() == 0).await;
    assert!(sim.known_keys().is_empty());
    assert!(cancel.is_cancelled());
}
