//! Remote commands against the simulated TV.

use std::time::Duration;

use serde_json::json;
use webos::model::{AudioState, Key};
use webos::{connect, CancelToken, Client, ConnectOptions, Error, Timeouts, POINTER_URI};
use webos_sim::{Fault, SimConfig, TvSim, VolumeFormat};

const FAST: Timeouts = Timeouts {
    connect: Duration::from_secs(2),
    request: Duration::from_secs(2),
    confirm: Duration::from_secs(3),
};

fn dead_url(scheme: &str) -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    let port = listener.local_addr().expect("addr").port();
    drop(listener);
    format!("{scheme}://127.0.0.1:{port}")
}

/// A client paired with the simulation (TLS or plain, as configured).
async fn paired_with(sim: &TvSim, timeouts: Timeouts) -> Client {
    let mut options = if sim.is_tls() {
        ConnectOptions::with_urls(sim.url(), dead_url("ws"))
    } else {
        ConnectOptions::with_urls(dead_url("wss"), sim.url())
    };
    options.timeouts = timeouts;
    connect(&options, &CancelToken::new(), |_| {})
        .await
        .expect("paired")
        .client
}

async fn paired(sim: &TvSim) -> Client {
    paired_with(sim, FAST).await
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

/// URIs of the requests after the handshake (which asks `getSystemInfo`).
fn uris_after_handshake(sim: &TvSim) -> Vec<String> {
    sim.requests()
        .iter()
        .skip(1)
        .map(|r| r.uri.clone())
        .collect()
}

#[tokio::test]
async fn sends_buttons_on_pointer_socket() {
    for config in [SimConfig::default(), SimConfig::tls()] {
        let sim = TvSim::start(config).await;
        let client = paired(&sim).await;
        for key in [Key::Home, Key::Up, Key::Enter, Key::Menu, Key::Digit5] {
            client.key(key).await.expect("key sent");
        }
        eventually("buttons received", || sim.buttons().len() == 5).await;
        assert_eq!(sim.buttons(), vec!["HOME", "UP", "ENTER", "MENU", "5"]);
        // One pointer socket for every key, the main socket untouched.
        assert_eq!(sim.requests_to(POINTER_URI).len(), 1);
        assert_eq!(sim.open_pointer_sockets(), 1);
        assert_eq!(sim.open_main_sockets(), 1);
    }
}

#[tokio::test]
async fn reopens_pointer_socket_once() {
    let sim = TvSim::start(SimConfig {
        faults: vec![Fault::ClosePointerAfter(1)],
        ..SimConfig::default()
    })
    .await;
    let client = paired(&sim).await;
    client.key(Key::Home).await.expect("first key");
    eventually("pointer socket closed by the TV", || {
        sim.buttons().len() == 1 && sim.open_pointer_sockets() == 0
    })
    .await;
    tokio::time::sleep(Duration::from_millis(50)).await;

    client.key(Key::Back).await.expect("key after the close");
    eventually("second button", || sim.buttons().len() == 2).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(sim.buttons(), vec!["HOME", "BACK"], "each key exactly once");
    assert_eq!(sim.requests_to(POINTER_URI).len(), 2, "reopened once");
    assert_eq!(sim.open_main_sockets(), 1);

    // The TV drops the pointer socket between two keys: same recovery.
    sim.clear_faults();
    client.key(Key::Left).await.expect("third key");
    eventually("third button", || sim.buttons().len() == 3).await;
    sim.close_pointer_sockets();
    eventually("pointer closed again", || sim.open_pointer_sockets() == 0).await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    client.key(Key::Right).await.expect("fourth key");
    eventually("fourth button", || sim.buttons().len() == 4).await;
    assert_eq!(sim.buttons(), vec!["HOME", "BACK", "LEFT", "RIGHT"]);
    // The second socket also closed after its button (fault), the third by hand.
    assert_eq!(sim.requests_to(POINTER_URI).len(), 4);
    assert_eq!(sim.open_pointer_sockets(), 1);
}

#[tokio::test]
async fn reads_both_volume_formats() {
    let sim = TvSim::start(SimConfig::default()).await;
    let client = paired(&sim).await;
    let mut audio = client.watch_audio().expect("subscribed");
    let current = AudioState {
        volume: Some(12),
        muted: false,
    };
    assert_eq!(audio.next().await.expect("current state"), current);
    assert_eq!(client.audio().await.expect("one-shot nested"), current);
    let subs = sim.requests_to("audio/getVolume");
    assert_eq!(subs[0].kind, "subscribe");

    // Nested format: {"volumeStatus":{"volume":..,"muteStatus":..}}
    sim.set_volume(30, true);
    assert_eq!(
        audio.next().await.expect("nested change"),
        AudioState {
            volume: Some(30),
            muted: true
        }
    );

    // Flat format: {"volume":..,"muted":..}
    sim.set_volume_format(VolumeFormat::Flat);
    sim.set_volume(7, false);
    assert_eq!(
        audio.next().await.expect("flat change"),
        AudioState {
            volume: Some(7),
            muted: false
        }
    );
    sim.set_volume(7, true);
    assert_eq!(
        audio.next().await.expect("flat mute"),
        AudioState {
            volume: Some(7),
            muted: true
        }
    );
    assert_eq!(
        client.audio().await.expect("one-shot flat"),
        AudioState {
            volume: Some(7),
            muted: true
        }
    );

    // The socket closing ends the watch.
    sim.close_main_sockets();
    assert_eq!(audio.next().await.err(), Some(Error::Closed));
}

#[tokio::test]
async fn volume_and_channel_commands_use_their_uri() {
    let sim = TvSim::start(SimConfig::default()).await;
    let client = paired(&sim).await;
    client.volume_up().await.expect("volume up");
    assert_eq!(sim.volume(), (13, false));
    client.volume_down().await.expect("volume down");
    assert_eq!(sim.volume(), (12, false));
    client.set_mute(true).await.expect("mute");
    assert_eq!(sim.volume(), (12, true));
    client.set_mute(false).await.expect("unmute");
    assert_eq!(sim.volume(), (12, false));
    client.channel_up().await.expect("channel up");
    client.channel_down().await.expect("channel down");
    assert_eq!(
        uris_after_handshake(&sim),
        vec![
            "ssap://audio/volumeUp",
            "ssap://audio/volumeDown",
            "ssap://audio/setMute",
            "ssap://audio/setMute",
            "ssap://tv/channelUp",
            "ssap://tv/channelDown",
        ]
    );
    let mutes = sim.requests_to("audio/setMute");
    assert_eq!(mutes[0].payload, json!({ "mute": true }));
    assert_eq!(mutes[1].payload, json!({ "mute": false }));
    assert!(sim.requests().iter().all(|r| r.kind == "request"));
}

#[tokio::test]
async fn power_off_without_reply_succeeds() {
    // The TV shuts down without answering.
    let sim = TvSim::start(SimConfig {
        faults: vec![Fault::Silence("system/turnOff".to_owned())],
        ..SimConfig::default()
    })
    .await;
    let mut timeouts = FAST;
    timeouts.request = Duration::from_millis(300);
    let client = paired_with(&sim, timeouts).await;
    let started = std::time::Instant::now();
    client.power_off().await.expect("silence counts as off");
    assert!(started.elapsed() < Duration::from_secs(2));
    assert_eq!(sim.requests_to("system/turnOff").len(), 1);

    // The TV drops the socket instead of answering.
    let sim = TvSim::start(SimConfig {
        faults: vec![Fault::CloseMainOn("system/turnOff".to_owned())],
        ..SimConfig::default()
    })
    .await;
    let client = paired(&sim).await;
    client
        .power_off()
        .await
        .expect("closed socket counts as off");

    // A normal reply is a success too.
    let sim = TvSim::start(SimConfig::default()).await;
    let client = paired(&sim).await;
    client.power_off().await.expect("answered");
    assert_eq!(sim.requests_to("system/turnOff").len(), 1);
}

#[tokio::test]
async fn opens_targets_by_tv_id() {
    let sim = TvSim::start(SimConfig::default()).await;
    let client = paired(&sim).await;

    client
        .launch_app("youtube.leanback.v4")
        .await
        .expect("app opened");
    assert_eq!(sim.foreground_app().as_deref(), Some("youtube.leanback.v4"));
    let launches = sim.requests_to("system.launcher/launch");
    assert_eq!(launches[0].payload, json!({ "id": "youtube.leanback.v4" }));

    client
        .open_channel("1_1_5_0_0_0_0")
        .await
        .expect("channel opened");
    let channels = sim.requests_to("tv/openChannel");
    assert_eq!(channels[0].payload, json!({ "channelId": "1_1_5_0_0_0_0" }));

    client.switch_input("HDMI_2").await.expect("input switched");
    let inputs = sim.requests_to("tv/switchInput");
    assert_eq!(inputs[0].payload, json!({ "inputId": "HDMI_2" }));

    // An id the TV does not know is an error, not a silent success.
    assert!(matches!(
        client.launch_app("missing").await,
        Err(Error::Tv(_))
    ));
    assert!(matches!(
        client.open_channel("9_9_9").await,
        Err(Error::Tv(_))
    ));
    assert!(matches!(
        client.switch_input("HDMI_9").await,
        Err(Error::Tv(_))
    ));
}
