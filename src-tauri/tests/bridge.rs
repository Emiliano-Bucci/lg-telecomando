//! The Tauri commands and events, on the mock runtime of Tauri, against the
//! simulated TV. Saved data goes to a fresh temporary folder per test.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use lg_telecomando_lib::store::FILE_NAME;
use lg_telecomando_lib::{commands, install, Backend, WakeAllFn, AUDIO_EVENT, STATE_EVENT};
use serde_json::{json, Value};
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime};
use tauri::webview::InvokeRequest;
use tauri::{App, Listener, WebviewWindow, WebviewWindowBuilder};
use webos::model::TvInfo;
use webos::{certificate_fingerprint, ConnectOptions, SessionTimings, Timeouts};
use webos_sim::{SimApp, SimChannel, SimConfig, TvSim};

const FAST: Timeouts = Timeouts {
    connect: Duration::from_millis(800),
    request: Duration::from_millis(800),
    confirm: Duration::from_secs(2),
};

const QUICK: SessionTimings = SessionTimings {
    retry: Duration::from_millis(50),
    give_up: Duration::from_millis(400),
    wake: Duration::from_secs(3),
    rewake: Duration::from_secs(60),
    probe: Duration::from_secs(60),
    check: Duration::from_secs(60),
    settle: Duration::from_secs(60),
};

const WAIT: Duration = Duration::from_secs(5);

fn temp_dir() -> PathBuf {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let n = NEXT.fetch_add(1, Ordering::SeqCst);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let dir = std::env::temp_dir().join(format!(
        "lg-telecomando-test-{}-{n}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).expect("temp dir");
    dir
}

fn dead_url(scheme: &str) -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    let port = listener.local_addr().expect("addr").port();
    drop(listener);
    format!("{scheme}://127.0.0.1:{port}")
}

fn start_sim(config: SimConfig) -> Arc<TvSim> {
    Arc::new(tauri::async_runtime::block_on(TvSim::start(config)))
}

fn sim_config(mac: &str, model: &str) -> SimConfig {
    SimConfig {
        model_name: Some(model.to_owned()),
        wired_mac: Some(mac.to_owned()),
        wifi_mac: None,
        ..SimConfig::tls()
    }
}

fn options_for(sim: &TvSim) -> ConnectOptions {
    let mut options = if sim.is_tls() {
        ConnectOptions::with_urls(sim.url(), dead_url("ws"))
    } else {
        ConnectOptions::with_urls(dead_url("wss"), sim.url())
    };
    options.timeouts = FAST;
    options
}

fn no_wake() -> WakeAllFn {
    Arc::new(|_: &[String], _: &str| Err("no Wake-on-LAN in this test".to_owned()))
}

/// A backend where each address leads to one simulated TV.
fn backend(dir: &Path, tvs: &[(&str, &Arc<TvSim>)], wake: WakeAllFn) -> Backend {
    let routes: BTreeMap<String, Arc<TvSim>> = tvs
        .iter()
        .map(|(address, sim)| ((*address).to_owned(), Arc::clone(sim)))
        .collect();
    Backend {
        data_dir: Some(dir.to_owned()),
        discover: Arc::new(|| {
            Ok(vec![TvInfo {
                name: "TV salotto".to_owned(),
                address: "192.0.2.10".to_owned(),
                model: None,
                mac: None,
                wake_proven: false,
            }])
        }),
        endpoints: Arc::new(move |address: &str| routes.get(address).map(|sim| options_for(sim))),
        wake,
        timings: QUICK,
    }
}

type Events = Arc<Mutex<Vec<(String, Value)>>>;

/// The app on the mock runtime, with one webview and every event recorded.
struct Harness {
    webview: WebviewWindow<MockRuntime>,
    events: Events,
    _app: App<MockRuntime>,
}

impl Harness {
    fn start(backend: Backend) -> Harness {
        let app = commands(mock_builder())
            .build(mock_context(noop_assets()))
            .expect("build app");
        install(app.handle(), backend).expect("install");
        let events: Events = Arc::default();
        for name in [STATE_EVENT, AUDIO_EVENT] {
            let sink = Arc::clone(&events);
            app.listen_any(name, move |event| {
                let payload = serde_json::from_str(event.payload()).expect("event payload");
                sink.lock()
                    .expect("events")
                    .push((name.to_owned(), payload));
            });
        }
        let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("webview");
        Harness {
            webview,
            events,
            _app: app,
        }
    }

    fn invoke(&self, cmd: &str, args: Value) -> Result<Value, Value> {
        let url = if cfg!(any(windows, target_os = "android")) {
            "http://tauri.localhost"
        } else {
            "tauri://localhost"
        };
        get_ipc_response(
            &self.webview,
            InvokeRequest {
                cmd: cmd.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: url.parse().expect("url"),
                body: InvokeBody::Json(args),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.to_string(),
            },
        )
        .map(|body| body.deserialize::<Value>().expect("response"))
    }

    fn ok(&self, cmd: &str, args: Value) -> Value {
        match self.invoke(cmd, args.clone()) {
            Ok(value) => value,
            Err(error) => panic!("{cmd} {args} failed: {error}"),
        }
    }

    fn events(&self) -> Vec<(String, Value)> {
        self.events.lock().expect("events").clone()
    }

    fn wait_event(&self, name: &str, payload: &Value) {
        wait_until(&format!("{name} {payload}"), || {
            self.events().iter().any(|(n, p)| n == name && p == payload)
        });
    }

    fn wait_state(&self, state: &str) {
        self.wait_event(STATE_EVENT, &json!(state));
    }

    /// Commands go through only once the session is connected.
    fn wait_ready(&self) {
        wait_until("a command accepted", || {
            self.invoke("volume_up", json!({})).is_ok()
        });
    }

    fn pair(&self, address: &str, name: Option<&str>) -> Value {
        let args = match name {
            Some(name) => json!({ "address": address, "name": name }),
            None => json!({ "address": address }),
        };
        self.ok("pair_with", args)
    }
}

fn wait_until(what: &str, mut cond: impl FnMut() -> bool) {
    let deadline = Instant::now() + WAIT;
    while !cond() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn saved_file(dir: &Path) -> Value {
    let bytes = fs::read(dir.join(FILE_NAME)).expect("saved file");
    serde_json::from_slice(&bytes).expect("saved JSON")
}

fn favorites() -> Value {
    json!([
        { "kind": "channel", "id": "1_1_5_0_0_0_0", "title": "Canale 5", "number": "5", "icon": null },
        { "kind": "app", "id": "netflix", "title": "Netflix", "number": null, "icon": "data:image/png;base64,iVBORw0KGgo=" },
        { "kind": "input", "id": "HDMI_1", "title": "HDMI 1", "number": null, "icon": null },
        { "kind": "channel", "id": "1_1_1_0_0_0_0", "title": "Rai 1", "number": "1", "icon": null }
    ])
}

fn read_contract(name: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../contract")
        .join(name);
    serde_json::from_slice(&fs::read(&path).expect("contract file")).expect("contract JSON")
}

/// Same JSON shape: same kind of value, same keys, and `null` only where
/// the contract allows another type (or the contract itself has `null`).
fn same_shape(actual: &Value, expected: &Value, path: &str) {
    match (actual, expected) {
        (Value::Array(a), Value::Array(e)) => {
            assert!(!a.is_empty(), "{path}: empty list");
            let sample = &e[0];
            for (i, item) in a.iter().enumerate() {
                same_shape(item, sample, &format!("{path}[{i}]"));
            }
        }
        (Value::Object(a), Value::Object(e)) => {
            let ka: BTreeSet<&String> = a.keys().collect();
            let ke: BTreeSet<&String> = e.keys().collect();
            assert_eq!(ka, ke, "{path}: fields");
            for key in e.keys() {
                same_shape(&a[key], &e[key], &format!("{path}.{key}"));
            }
        }
        (Value::Null, _) | (_, Value::Null) => {}
        (Value::String(_), Value::String(_))
        | (Value::Number(_), Value::Number(_))
        | (Value::Bool(_), Value::Bool(_)) => {}
        _ => panic!("{path}: {actual} has not the shape of {expected}"),
    }
}

#[test]
fn store_saves_paired_tv() {
    let dir = temp_dir();
    let sim = start_sim(sim_config("a8:23:fe:12:34:56", "OLED55C24LA"));
    let tv = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], no_wake()));

    let info = tv.pair("192.0.2.10", Some("TV salotto"));
    assert_eq!(
        info,
        json!({
            "name": "TV salotto",
            "address": "192.0.2.10",
            "model": "OLED55C24LA",
            "mac": "a8:23:fe:12:34:56",
            "wakeProven": false
        })
    );

    let saved = saved_file(&dir);
    let fingerprint = certificate_fingerprint(&sim.certificate_der().expect("certificate"));
    let key = saved["tv"]["clientKey"].as_str().expect("key saved");
    assert!(sim.known_keys().iter().any(|k| k == key), "key of the TV");
    assert_eq!(saved["tv"]["fingerprint"], json!(fingerprint));
    assert_eq!(saved["tv"]["name"], json!("TV salotto"));
    assert_eq!(saved["tv"]["address"], json!("192.0.2.10"));
    assert_eq!(saved["tv"]["model"], json!("OLED55C24LA"));
    assert_eq!(saved["tv"]["macs"], json!(["a8:23:fe:12:34:56"]));
    assert_eq!(saved["tv"]["wakeProven"], json!(false));
    assert_eq!(tv.ok("info", json!({})), info);

    // Without a name from the search the model is used, then "TV LG".
    let dir2 = temp_dir();
    let anonymous = start_sim(SimConfig {
        model_name: None,
        ..sim_config("a8:23:fe:99:99:99", "-")
    });
    let tv2 = Harness::start(backend(
        &dir2,
        &[("192.0.2.20", &sim), ("192.0.2.21", &anonymous)],
        no_wake(),
    ));
    assert_eq!(tv2.pair("192.0.2.20", None)["name"], json!("OLED55C24LA"));
    assert_eq!(tv2.pair("192.0.2.21", None)["name"], json!("TV LG"));

    // After a restart the TV is still there and the session reconnects.
    let restarted = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], no_wake()));
    assert_eq!(restarted.ok("info", json!({})), info);
    restarted.wait_ready();
}

#[test]
fn same_tv_new_address_keeps_favorites() {
    let dir = temp_dir();
    let sim = start_sim(sim_config("a8:23:fe:12:34:56", "OLED55C24LA"));
    let tv = Harness::start(backend(
        &dir,
        &[("192.0.2.10", &sim), ("192.0.2.11", &sim)],
        no_wake(),
    ));

    tv.pair("192.0.2.10", Some("TV salotto"));
    tv.ok("save_favorites", json!({ "favorites": favorites() }));

    let info = tv.pair("192.0.2.11", Some("TV salotto"));
    assert_eq!(info["address"], json!("192.0.2.11"));
    assert_eq!(tv.ok("info", json!({}))["address"], json!("192.0.2.11"));
    assert_eq!(tv.ok("load_favorites", json!({})), favorites());
    assert_eq!(saved_file(&dir)["tv"]["address"], json!("192.0.2.11"));
    tv.wait_ready();
}

#[test]
fn different_tv_resets_favorites() {
    let dir = temp_dir();
    let first = start_sim(sim_config("a8:23:fe:12:34:56", "OLED55C24LA"));
    let second = start_sim(sim_config("a8:23:fe:65:43:21", "OLED65G45LW"));
    let tv = Harness::start(backend(
        &dir,
        &[("192.0.2.10", &first), ("192.0.2.30", &second)],
        no_wake(),
    ));

    tv.pair("192.0.2.10", Some("TV salotto"));
    tv.ok("save_favorites", json!({ "favorites": favorites() }));

    // A failed pairing with another TV changes nothing.
    second.set_pairing(webos_sim::Pairing::Refuse);
    let refused = tv
        .invoke(
            "pair_with",
            json!({ "address": "192.0.2.30", "name": "LG camera" }),
        )
        .expect_err("refused");
    assert_eq!(refused["code"], json!("refused"));
    assert_eq!(tv.ok("info", json!({}))["name"], json!("TV salotto"));
    assert_eq!(tv.ok("load_favorites", json!({})), favorites());

    second.set_pairing(webos_sim::Pairing::Accept);
    let info = tv.pair("192.0.2.30", Some("LG camera"));
    assert_eq!(
        info,
        json!({
            "name": "LG camera",
            "address": "192.0.2.30",
            "model": "OLED65G45LW",
            "mac": "a8:23:fe:65:43:21",
            "wakeProven": false
        })
    );
    assert_eq!(tv.ok("load_favorites", json!({})), Value::Null);
    let saved = saved_file(&dir);
    let fingerprint = certificate_fingerprint(&second.certificate_der().expect("certificate"));
    assert_eq!(saved["tv"]["fingerprint"], json!(fingerprint));
    assert_eq!(saved["favorites"], Value::Null);
}

#[test]
fn store_survives_corrupt_file() {
    let dir = temp_dir();
    fs::write(dir.join(FILE_NAME), b"{\"tv\": {\"name\": 12, ").expect("write");
    let sim = start_sim(sim_config("a8:23:fe:12:34:56", "OLED55C24LA"));
    let tv = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], no_wake()));

    assert_eq!(tv.ok("info", json!({})), Value::Null);
    assert_eq!(tv.ok("load_favorites", json!({})), Value::Null);
    assert_eq!(
        tv.invoke("volume_up", json!({})).expect_err("not paired")["code"],
        json!("not_connected")
    );

    // Pairing works and replaces the damaged file.
    tv.pair("192.0.2.10", Some("TV salotto"));
    assert_eq!(saved_file(&dir)["tv"]["name"], json!("TV salotto"));
}

#[test]
fn forget_deletes_everything() {
    let dir = temp_dir();
    let sim = start_sim(sim_config("a8:23:fe:12:34:56", "OLED55C24LA"));
    let tv = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], no_wake()));
    tv.pair("192.0.2.10", Some("TV salotto"));
    tv.ok("save_favorites", json!({ "favorites": favorites() }));
    tv.wait_ready();

    assert_eq!(tv.ok("forget", json!({})), Value::Null);
    assert_eq!(tv.ok("info", json!({})), Value::Null);
    assert_eq!(tv.ok("load_favorites", json!({})), Value::Null);
    assert!(!dir.join(FILE_NAME).exists(), "saved file deleted");
    tv.wait_state("unpaired");
    wait_until("socket closed", || sim.open_main_sockets() == 0);
    assert_eq!(
        tv.invoke("volume_up", json!({})).expect_err("forgotten")["code"],
        json!("not_connected")
    );

    let restarted = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], no_wake()));
    assert_eq!(restarted.ok("info", json!({})), Value::Null);
    assert_eq!(restarted.ok("load_favorites", json!({})), Value::Null);
}

#[test]
fn store_keeps_favorites_order() {
    let dir = temp_dir();
    let sim = start_sim(sim_config("a8:23:fe:12:34:56", "OLED55C24LA"));
    let tv = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], no_wake()));
    tv.pair("192.0.2.10", Some("TV salotto"));
    assert_eq!(tv.ok("load_favorites", json!({})), Value::Null);
    tv.ok("save_favorites", json!({ "favorites": favorites() }));
    assert_eq!(tv.ok("load_favorites", json!({})), favorites());

    let restarted = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], no_wake()));
    assert_eq!(restarted.ok("load_favorites", json!({})), favorites());

    // All removed is not the same as never saved.
    restarted.ok("save_favorites", json!({ "favorites": [] }));
    let again = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], no_wake()));
    assert_eq!(again.ok("load_favorites", json!({})), json!([]));
}

#[test]
fn every_contract_command_is_registered() {
    let contract = read_contract("commands.json");
    let channels = vec![
        SimChannel::new("1_7_1_0_0_0", "1", "Rai 1"),
        SimChannel::new("1_7_5_0_0_0", "5", "Canale 5"),
    ];
    let sim = start_sim(SimConfig {
        channels,
        apps: vec![
            SimApp::new("netflix", "Netflix"),
            SimApp::new("youtube.leanback.v4", "YouTube").with_icon(None),
        ],
        ..sim_config("a8:23:fe:12:34:56", "OLED55C24LA")
    });
    let dir = temp_dir();
    let tv = Harness::start(backend(&dir, &[("192.168.1.42", &sim)], no_wake()));

    // Order that keeps the TV paired and on until the end.
    let order = [
        "discover",
        "pairWith",
        "key",
        "volumeUp",
        "volumeDown",
        "setMute",
        "channelUp",
        "channelDown",
        "listApps",
        "launchApp",
        "listChannels",
        "openChannel",
        "listInputs",
        "switchInput",
        "textFocus",
        "typeText",
        "deleteText",
        "submitText",
        "info",
        "saveFavorites",
        "loadFavorites",
        "resume",
        "powerOn",
        "cancelWake",
        "powerOff",
        "cancelPairing",
        "forget",
    ];
    let listed: BTreeSet<&str> = contract
        .as_object()
        .expect("commands")
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(
        listed,
        order.iter().copied().collect::<BTreeSet<_>>(),
        "every command of the contract is tried"
    );

    for name in order {
        let entry = &contract[name];
        let command = entry["command"].as_str().expect("command name");
        let mut args = entry["args"].clone();
        if name == "saveFavorites" {
            args = json!({ "favorites": contract["loadFavorites"]["response"] });
        }
        let response = tv.ok(command, args);
        let expected = &entry["response"];
        if expected.is_null() {
            assert_eq!(response, Value::Null, "{command}");
        } else {
            same_shape(&response, expected, command);
        }
        if name == "pairWith" {
            assert_eq!(response["name"], json!("TV salotto"));
            tv.wait_ready();
            sim.set_field(Some(""));
        }
        if name == "loadFavorites" {
            assert_eq!(&response, expected);
        }
    }

    assert_eq!(sim.buttons(), vec!["ENTER".to_owned()]);
    assert_eq!(sim.submitted(), ["il gattopard"]);
    assert_eq!(sim.foreground_app().as_deref(), Some("netflix"));
    assert_eq!(sim.requests_to("system/turnOff").len(), 1);
    assert_eq!(sim.requests_to("tv/openChannel").len(), 1);
    assert_eq!(sim.requests_to("tv/switchInput").len(), 1);
    assert_eq!(tv.ok("info", json!({})), Value::Null);
}

#[test]
fn emits_contract_events() {
    let contract = read_contract("events.json");
    let state = &contract["state"];
    let audio = &contract["audio"];
    assert_eq!(state["event"], json!(STATE_EVENT));
    assert_eq!(audio["event"], json!(AUDIO_EVENT));

    let dir = temp_dir();
    let sim = start_sim(SimConfig {
        volume: 12,
        muted: false,
        ..sim_config("a8:23:fe:12:34:56", "OLED55C24LA")
    });
    let tv = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], no_wake()));
    tv.pair("192.0.2.10", Some("TV salotto"));

    tv.wait_event(STATE_EVENT, &state["payload"]);
    tv.wait_event(AUDIO_EVENT, &audio["payload"]);
    tv.wait_state("awaiting_confirmation");

    sim.set_volume(30, true);
    tv.wait_event(AUDIO_EVENT, &json!({ "volume": 30, "muted": true }));

    sim.set_offline(true);
    tv.wait_state("reconnecting");
    tv.wait_state("unreachable");

    for (name, payload) in tv.events() {
        if name == STATE_EVENT {
            assert!(payload.is_string(), "state payload {payload}");
        } else {
            same_shape(&payload, &audio["payload"], "audio");
        }
    }
}

#[test]
fn key_never_reaches_the_ui() {
    let dir = temp_dir();
    let sim = start_sim(sim_config("a8:23:fe:12:34:56", "OLED55C24LA"));
    let tv = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], no_wake()));

    let mut seen = vec![tv.ok("discover", json!({}))];
    seen.push(tv.pair("192.0.2.10", Some("TV salotto")));
    tv.wait_ready();
    sim.set_volume(20, false);
    tv.wait_event(AUDIO_EVENT, &json!({ "volume": 20, "muted": false }));
    seen.push(tv.ok("info", json!({})));
    let restarted = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], no_wake()));
    seen.push(restarted.ok("info", json!({})));
    restarted.wait_ready();
    seen.extend(tv.events().into_iter().map(|(_, payload)| payload));
    seen.extend(restarted.events().into_iter().map(|(_, payload)| payload));

    let saved = saved_file(&dir);
    let key = saved["tv"]["clientKey"].as_str().expect("key").to_owned();
    let fingerprint = saved["tv"]["fingerprint"]
        .as_str()
        .expect("fingerprint")
        .to_owned();
    for value in &seen {
        let text = value.to_string();
        assert!(!text.contains(&key), "key in {text}");
        assert!(!text.contains(&fingerprint), "fingerprint in {text}");
        assert!(!text.contains("clientKey"), "key field in {text}");
        assert!(!text.contains("fingerprint"), "fingerprint field in {text}");
    }
}

#[test]
fn store_keeps_wake_proven() {
    let dir = temp_dir();
    let sim = start_sim(sim_config("a8:23:fe:12:34:56", "OLED55C24LA"));
    let woken: Arc<Mutex<Vec<String>>> = Arc::default();
    let wake: WakeAllFn = {
        let sim = Arc::clone(&sim);
        let woken = Arc::clone(&woken);
        Arc::new(move |macs: &[String], _: &str| {
            woken.lock().expect("woken").extend(macs.iter().cloned());
            sim.set_offline(false);
            Ok(())
        })
    };
    let tv = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], Arc::clone(&wake)));
    tv.pair("192.0.2.10", Some("TV salotto"));
    tv.wait_ready();
    assert_eq!(tv.ok("info", json!({}))["wakeProven"], json!(false));

    sim.set_offline(true);
    tv.wait_state("unreachable");
    assert_eq!(tv.ok("power_on", json!({})), Value::Null);
    tv.wait_state("waking");
    tv.wait_ready();
    assert_eq!(*woken.lock().expect("woken"), vec!["a8:23:fe:12:34:56"]);
    assert_eq!(tv.ok("info", json!({}))["wakeProven"], json!(true));
    assert_eq!(saved_file(&dir)["tv"]["wakeProven"], json!(true));

    let restarted = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], wake));
    assert_eq!(restarted.ok("info", json!({}))["wakeProven"], json!(true));

    // Pairing the same TV again keeps the proven wake.
    restarted.pair("192.0.2.10", Some("TV salotto"));
    assert_eq!(restarted.ok("info", json!({}))["wakeProven"], json!(true));
}

/// The UI starts listening after the session: it asks for what it missed.
#[test]
fn late_ui_reads_the_current_state() {
    let dir = temp_dir();
    let sim = start_sim(SimConfig {
        volume: 12,
        muted: false,
        ..sim_config("a8:23:fe:12:34:56", "OLED55C24LA")
    });
    let first = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], no_wake()));
    assert_eq!(
        first.ok("current", json!({})),
        json!({ "state": "unpaired", "audio": null })
    );
    first.pair("192.0.2.10", Some("TV salotto"));
    first.wait_ready();
    drop(first);
    // wait_ready turns the volume up.
    sim.set_volume(12, false);

    let restarted = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], no_wake()));
    let expected = json!({ "state": "connected", "audio": { "volume": 12, "muted": false } });
    wait_until("current state and audio", || {
        restarted.ok("current", json!({})) == expected
    });
}

#[test]
fn macs_missing_at_pairing_are_learnt_later() {
    let dir = temp_dir();
    let sim = start_sim(sim_config("a8:23:fe:12:34:56", "OLED55C24LA"));
    sim.set_macs(None, None);
    let tv = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], no_wake()));
    tv.pair("192.0.2.10", None);
    tv.wait_ready();
    assert_eq!(tv.ok("info", json!({}))["mac"], json!(null));
    drop(tv);

    sim.set_macs(Some("a8:23:fe:12:34:56"), Some("a8:23:fe:12:34:57"));
    let restarted = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], no_wake()));
    wait_until("MACs saved", || {
        saved_file(&dir)["tv"]["macs"] == json!(["a8:23:fe:12:34:56", "a8:23:fe:12:34:57"])
    });
    assert_eq!(
        restarted.ok("info", json!({}))["mac"],
        json!("a8:23:fe:12:34:56")
    );
}

#[test]
fn text_goes_to_the_field_open_on_the_tv() {
    let dir = temp_dir();
    let sim = start_sim(sim_config("a8:23:fe:12:34:56", "OLED55C24LA"));
    let tv = Harness::start(backend(&dir, &[("192.0.2.10", &sim)], no_wake()));
    tv.pair("192.0.2.10", None);
    tv.wait_ready();

    // No field: the TV says so and refuses the text.
    assert_eq!(tv.ok("text_focus", json!({})), json!(false));
    assert!(tv.invoke("type_text", json!({ "text": "x" })).is_err());

    sim.set_field(Some(""));
    wait_until("field seen", || {
        tv.ok("text_focus", json!({})) == json!(true)
    });
    tv.ok("type_text", json!({ "text": "perchè 🙂" }));
    tv.ok("delete_text", json!({ "count": 2 }));
    tv.ok("submit_text", json!({}));
    assert_eq!(sim.field().as_deref(), Some("perchè"));
    assert_eq!(sim.submitted(), ["perchè"]);
    // Asked many times, followed once.
    assert_eq!(
        sim.requests_to("com.webos.service.ime/registerRemoteKeyboard")
            .len(),
        1
    );
}
