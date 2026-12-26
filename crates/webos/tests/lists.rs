//! Apps, channels, inputs and TV details read from the simulated TV.

use std::time::Duration;

use webos::model::{Channel, TvApp, TvInput};
use webos::{connect, CancelToken, Client, ConnectOptions, Timeouts, TvDetails, MAX_ICON_BYTES};
use webos_sim::{Fault, Icon, SimApp, SimChannel, SimConfig, SimInput, TvSim, SAMPLE_ICON};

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

/// A registered client on the simulation (TLS or plain, as configured).
async fn connect_client(sim: &TvSim) -> Client {
    let mut options = if sim.is_tls() {
        ConnectOptions::with_urls(sim.url(), dead_url("ws"))
    } else {
        ConnectOptions::with_urls(dead_url("wss"), sim.url())
    };
    options.timeouts = FAST;
    connect(&options, &CancelToken::new(), |_| {})
        .await
        .expect("connected")
        .client
}

/// Independent base64 encoder, to check the data URLs.
fn base64(bytes: &[u8]) -> String {
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut bits = 0u32;
    let mut count = 0;
    let mut out = String::new();
    for &b in bytes {
        bits = (bits << 8) | u32::from(b);
        count += 8;
        while count >= 6 {
            count -= 6;
            out.push(A[((bits >> count) & 63) as usize] as char);
        }
    }
    if count > 0 {
        out.push(A[((bits << (6 - count)) & 63) as usize] as char);
    }
    while !out.len().is_multiple_of(4) {
        out.push('=');
    }
    out
}

fn png_data_url(bytes: &[u8]) -> String {
    format!("data:image/png;base64,{}", base64(bytes))
}

fn app<'a>(apps: &'a [TvApp], id: &str) -> &'a TvApp {
    apps.iter()
        .find(|a| a.id == id)
        .unwrap_or_else(|| panic!("no app {id} in {apps:?}"))
}

fn fetches_of(sim: &TvSim, path: &str) -> usize {
    sim.icon_fetches().iter().filter(|p| *p == path).count()
}

#[tokio::test]
async fn lists_apps_with_icons() {
    let sim = TvSim::start(SimConfig::default()).await;
    let client = connect_client(&sim).await;
    let apps = client.list_apps().await.expect("apps");
    let icon = Some(png_data_url(SAMPLE_ICON));
    assert_eq!(
        apps,
        vec![
            TvApp {
                id: "netflix".into(),
                title: "Netflix".into(),
                icon: icon.clone(),
            },
            TvApp {
                id: "youtube.leanback.v4".into(),
                title: "YouTube".into(),
                icon: icon.clone(),
            },
            TvApp {
                id: "com.webos.app.livetv".into(),
                title: "Live TV".into(),
                icon: icon.clone(),
            },
        ]
    );
    assert_eq!(sim.icon_fetches().len(), 3);

    // A redirect towards the same host is followed.
    sim.set_apps(vec![
        SimApp::new("netflix", "Netflix"),
        SimApp::new("moved", "Moved").with_icon(Some(Icon::RedirectTo(sim.icon_url("netflix")))),
    ]);
    let apps = client.list_apps().await.expect("apps");
    assert_eq!(app(&apps, "moved").icon, icon);

    // Over TLS the icons come over https, pinned to the connection certificate.
    let sim = TvSim::start(SimConfig::tls()).await;
    assert!(sim.icon_url("netflix").starts_with("https://"));
    let client = connect_client(&sim).await;
    let apps = client.list_apps().await.expect("apps over TLS");
    assert_eq!(apps.len(), 3);
    assert!(apps.iter().all(|a| a.icon == icon), "{apps:?}");
    assert_eq!(sim.icon_fetches().len(), 3);
}

#[tokio::test]
async fn app_without_icon_is_kept() {
    let sim = TvSim::start(SimConfig {
        apps: vec![
            SimApp::new("bare", "Bare").with_icon(None),
            SimApp::new("broken", "Broken").with_icon(Some(Icon::NotFound)),
            SimApp {
                id: "untitled".into(),
                title: None,
                icon: None,
            },
            SimApp::new("netflix", "Netflix"),
        ],
        ..SimConfig::default()
    })
    .await;
    let client = connect_client(&sim).await;
    let apps = client.list_apps().await.expect("apps");
    let ids: Vec<&str> = apps.iter().map(|a| a.id.as_str()).collect();
    assert_eq!(ids, ["bare", "broken", "untitled", "netflix"]);
    assert_eq!(app(&apps, "bare").icon, None);
    assert_eq!(app(&apps, "broken").icon, None);
    assert_eq!(app(&apps, "broken").title, "Broken");
    // A missing title falls back to the id.
    assert_eq!(app(&apps, "untitled").title, "untitled");
    assert_eq!(app(&apps, "netflix").icon, Some(png_data_url(SAMPLE_ICON)));
    assert_eq!(fetches_of(&sim, "/icons/broken.png"), 1);
}

#[tokio::test]
async fn lists_channels_sorted_by_number() {
    let sim = TvSim::start(SimConfig {
        channels: vec![
            SimChannel::new("c12", "12", "La7"),
            SimChannel::new("c2", "2", "Rai 2"),
            SimChannel {
                id: "nonum".into(),
                number: None,
                name: Some("Senza numero".into()),
            },
            SimChannel::new("c101", "101", "Canale 101"),
            SimChannel::new("c5", "5", "Canale 5"),
            SimChannel::new("c1", "1", "Rai 1"),
            SimChannel {
                id: "c20".into(),
                number: Some("20".into()),
                name: None,
            },
        ],
        ..SimConfig::default()
    })
    .await;
    let client = connect_client(&sim).await;
    let list = client.list_channels().await.expect("channels");
    assert!(!list.connection_lost);
    let numbers: Vec<&str> = list.channels.iter().map(|c| c.number.as_str()).collect();
    assert_eq!(numbers, ["1", "2", "5", "12", "20", "101", ""]);
    assert_eq!(
        list.channels[0],
        Channel {
            id: "c1".into(),
            number: "1".into(),
            name: "Rai 1".into(),
        }
    );
    // A missing name falls back to the number.
    assert_eq!(list.channels[4].name, "20");
    assert_eq!(list.channels[6].id, "nonum");

    sim.set_channels(vec![]);
    let list = client.list_channels().await.expect("no channels");
    assert!(list.channels.is_empty());
    assert!(!list.connection_lost);
}

#[tokio::test]
async fn channel_list_crash_yields_empty_list() {
    let sim = TvSim::start(SimConfig {
        faults: vec![Fault::CloseMainOn("tv/getChannelList".into())],
        ..SimConfig::default()
    })
    .await;
    let client = connect_client(&sim).await;
    let started = std::time::Instant::now();
    let list = client
        .list_channels()
        .await
        .expect("no error, an empty list");
    assert!(list.channels.is_empty());
    assert!(list.connection_lost, "the drop must be reported");
    assert!(started.elapsed() < FAST.request, "not a timeout");
    assert!(client.is_closed());
}

#[tokio::test]
async fn marks_input_in_use() {
    let sim = TvSim::start(SimConfig {
        inputs: vec![
            SimInput::new("HDMI_1", "HDMI 1", true),
            SimInput::new("HDMI_2", "HDMI 2", true),
            SimInput {
                id: "AV_1".into(),
                label: None,
                connected: None,
                app_id: None,
            },
        ],
        foreground_app: Some("com.webos.app.hdmi2".into()),
        ..SimConfig::default()
    })
    .await;
    let client = connect_client(&sim).await;
    let inputs = client.list_inputs().await.expect("inputs");
    assert_eq!(
        inputs,
        vec![
            TvInput {
                id: "HDMI_1".into(),
                label: "HDMI 1".into(),
                device: None,
                active: false,
            },
            TvInput {
                id: "HDMI_2".into(),
                label: "HDMI 2".into(),
                device: None,
                active: true,
            },
            TvInput {
                id: "AV_1".into(),
                label: "AV_1".into(),
                device: None,
                active: false,
            },
        ]
    );

    // With an app in the foreground no input is in use.
    let sim = TvSim::start(SimConfig::default()).await;
    let client = connect_client(&sim).await;
    let inputs = client.list_inputs().await.expect("inputs");
    assert_eq!(inputs.len(), 2);
    assert!(inputs.iter().all(|i| !i.active), "{inputs:?}");
}

#[tokio::test]
async fn reads_model_and_macs() {
    let sim = TvSim::start(SimConfig::default()).await;
    let details = connect_client(&sim).await.details().await.expect("details");
    assert_eq!(
        details,
        TvDetails {
            model: Some("OLED55C34LA".into()),
            wired_mac: Some("a8:23:fe:01:02:03".into()),
            wifi_mac: Some("a8:23:fe:01:02:04".into()),
        }
    );
    assert_eq!(details.macs(), ["a8:23:fe:01:02:03", "a8:23:fe:01:02:04"]);

    let sim = TvSim::start(SimConfig {
        model_name: None,
        wired_mac: None,
        ..SimConfig::default()
    })
    .await;
    let details = connect_client(&sim).await.details().await.expect("details");
    assert_eq!(
        details,
        TvDetails {
            model: None,
            wired_mac: None,
            wifi_mac: Some("a8:23:fe:01:02:04".into()),
        }
    );
    assert_eq!(details.macs(), ["a8:23:fe:01:02:04"]);

    let sim = TvSim::start(SimConfig {
        model_name: None,
        wired_mac: None,
        wifi_mac: None,
        ..SimConfig::default()
    })
    .await;
    let details = connect_client(&sim).await.details().await.expect("details");
    assert_eq!(details, TvDetails::default());
    assert!(details.macs().is_empty());
}

#[tokio::test]
async fn rejects_foreign_or_oversized_icons() {
    let sim = TvSim::start(SimConfig::default()).await;
    let port = sim.http_port();
    // `localhost` reaches the same server, but it is not the host of the TV.
    let foreign = format!("http://localhost:{port}/icons/target.png");
    let mut at_limit = SAMPLE_ICON.to_vec();
    at_limit.resize(MAX_ICON_BYTES, 0);
    sim.set_apps(vec![
        SimApp::new("target", "Target"),
        SimApp::new("listed", "Listed").with_icon(Some(Icon::Listed(foreign.clone()))),
        SimApp::new("hop", "Hop").with_icon(Some(Icon::RedirectTo(foreign))),
        SimApp::new("away", "Away")
            .with_icon(Some(Icon::RedirectTo("http://192.0.2.1/icon.png".into()))),
        SimApp::new("big", "Big").with_icon(Some(Icon::Oversized(MAX_ICON_BYTES + 1))),
        SimApp::new("huge", "Huge").with_icon(Some(Icon::Oversized(3 * 1024 * 1024))),
        SimApp::new("limit", "Limit").with_icon(Some(Icon::Png(at_limit.clone()))),
    ]);
    let client = connect_client(&sim).await;
    let started = std::time::Instant::now();
    let apps = client.list_apps().await.expect("apps");
    assert!(started.elapsed() < FAST.request, "no wait on foreign hosts");

    // Every app is kept, only the icon is dropped.
    assert_eq!(apps.len(), 7);
    for id in ["listed", "hop", "away", "big", "huge"] {
        assert_eq!(app(&apps, id).icon, None, "{id} must have no icon");
        assert!(!app(&apps, id).title.is_empty());
    }
    assert_eq!(app(&apps, "target").icon, Some(png_data_url(SAMPLE_ICON)));
    assert_eq!(app(&apps, "limit").icon, Some(png_data_url(&at_limit)));
    // The foreign URL was never requested, neither directly nor after the redirect.
    assert_eq!(fetches_of(&sim, "/icons/target.png"), 1);
    assert_eq!(fetches_of(&sim, "/icons/hop.png"), 1);
    assert_eq!(fetches_of(&sim, "/icons/listed.png"), 0);
}
