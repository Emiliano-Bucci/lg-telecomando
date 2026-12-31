//! Session that reconnects by itself, against the simulated TV.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::time::{timeout, Instant};
use webos::model::{AudioState, ConnectionState};
use webos::{
    certificate_fingerprint, ConnectOptions, Error, SessionConfig, SessionTimings, StateEvents,
    Timeouts, TvSession, WakeFn,
};
use webos_sim::{Fault, SimConfig, TvSim};

use ConnectionState::*;

const KEY: &str = "saved-key";
const MAC: &str = "a8:23:fe:01:02:03";

const FAST: Timeouts = Timeouts {
    connect: Duration::from_millis(500),
    request: Duration::from_millis(300),
    confirm: Duration::from_secs(1),
};

const QUICK: SessionTimings = SessionTimings {
    retry: Duration::from_millis(50),
    give_up: Duration::from_millis(300),
    wake: Duration::from_millis(400),
    rewake: Duration::from_secs(60),
    probe: Duration::from_secs(60),
    check: Duration::from_secs(60),
    settle: Duration::from_secs(60),
};

fn dead_url(scheme: &str) -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    let port = listener.local_addr().expect("addr").port();
    drop(listener);
    format!("{scheme}://127.0.0.1:{port}")
}

async fn sim_with_key(tls: bool) -> Arc<TvSim> {
    let base = if tls {
        SimConfig::tls()
    } else {
        SimConfig::default()
    };
    Arc::new(
        TvSim::start(SimConfig {
            known_keys: vec![KEY.to_owned()],
            ..base
        })
        .await,
    )
}

fn config(sim: &TvSim, mac: Option<&str>, timings: SessionTimings) -> SessionConfig {
    let mut options = if sim.is_tls() {
        ConnectOptions::with_urls(sim.url(), dead_url("ws"))
    } else {
        ConnectOptions::with_urls(dead_url("wss"), sim.url())
    };
    options.client_key = Some(KEY.to_owned());
    options.timeouts = FAST;
    SessionConfig {
        options,
        mac: mac.map(str::to_owned),
        wake_proven: false,
        timings,
    }
}

/// Wake-on-LAN that records the MACs and does nothing else.
fn recording_wake() -> (WakeFn, Arc<Mutex<Vec<String>>>) {
    let macs: Arc<Mutex<Vec<String>>> = Arc::default();
    let sink = Arc::clone(&macs);
    let wake: WakeFn = Arc::new(move |mac: &str| {
        sink.lock().expect("macs").push(mac.to_owned());
        Ok(())
    });
    (wake, macs)
}

fn no_wake() -> WakeFn {
    recording_wake().0
}

/// Waits for `wanted` among the next states, returning those seen before it.
async fn wait_for(events: &mut StateEvents, wanted: ConnectionState) -> Vec<ConnectionState> {
    let mut seen = Vec::new();
    let found = timeout(Duration::from_secs(3), async {
        while let Some(state) = events.next().await {
            if state == wanted {
                return true;
            }
            seen.push(state);
        }
        false
    })
    .await;
    assert_eq!(found, Ok(true), "never {wanted:?}; seen {seen:?}");
    seen
}

async fn eventually(what: &str, check: impl Fn() -> bool) {
    for _ in 0..150 {
        if check() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("{what}: never true");
}

fn subscriptions(sim: &TvSim) -> usize {
    sim.requests_to("audio/getVolume")
        .iter()
        .filter(|r| r.kind == "subscribe")
        .count()
}

#[tokio::test]
async fn session_reconnects_after_drop() {
    let sim = sim_with_key(false).await;
    let (session, mut events) = TvSession::start(config(&sim, Some(MAC), QUICK), no_wake());
    wait_for(&mut events, Connected).await;
    eventually("subscribed", || subscriptions(&sim) == 1).await;

    sim.close_main_sockets();
    wait_for(&mut events, Reconnecting).await;
    wait_for(&mut events, Connected).await;
    assert_eq!(session.state(), Connected);

    // Same saved key both times, no prompt.
    let registrations = sim.registrations();
    assert_eq!(registrations.len(), 2);
    for registration in &registrations {
        assert_eq!(registration["client-key"], KEY);
    }
    assert_eq!(sim.known_keys(), vec![KEY.to_owned()]);

    // Volume and mute followed again on the new socket.
    eventually("subscribed again", || subscriptions(&sim) == 2).await;
    sim.set_volume(30, true);
    let expected = Some(AudioState {
        volume: Some(30),
        muted: true,
    });
    eventually("new volume heard", || session.audio() == expected).await;
    assert!(session.client().is_ok());
}

#[tokio::test]
async fn session_resume_reconnects_now() {
    let sim = sim_with_key(false).await;
    // Pauses so long that only `resume` can explain a quick reconnection.
    let slow = SessionTimings {
        retry: Duration::from_secs(60),
        give_up: Duration::from_secs(120),
        wake: Duration::from_secs(120),
        ..QUICK
    };
    let (session, mut events) = TvSession::start(config(&sim, Some(MAC), slow), no_wake());
    wait_for(&mut events, Connected).await;

    // The TV drops and the first attempt fails: the session pauses.
    sim.set_offline(true);
    wait_for(&mut events, Reconnecting).await;
    eventually("first attempt failed", || sim.main_connections() == 1).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(session.state(), Reconnecting);

    sim.set_offline(false);
    let started = Instant::now();
    session.resume();
    wait_for(&mut events, Connected).await;
    assert!(started.elapsed() < Duration::from_secs(2));
    assert_eq!(sim.main_connections(), 2);

    // A socket dead without a close: the check on resume finds it.
    sim.add_fault(Fault::Silence("audio/getVolume".to_owned()));
    let started = Instant::now();
    session.resume();
    wait_for(&mut events, Reconnecting).await;
    sim.clear_faults();
    wait_for(&mut events, Connected).await;
    assert!(started.elapsed() < Duration::from_secs(2));
    assert_eq!(sim.main_connections(), 3);
}

#[tokio::test]
async fn session_gives_up_as_unreachable() {
    // A silent TV may be off, but also on and out of the network: the MAC
    // being known says nothing about it.
    for mac in [Some(MAC), None] {
        let sim = sim_with_key(false).await;
        let (session, mut events) = TvSession::start(config(&sim, mac, QUICK), no_wake());
        wait_for(&mut events, Connected).await;

        sim.set_offline(true);
        let dropped = Instant::now();
        wait_for(&mut events, Reconnecting).await;
        let seen = wait_for(&mut events, Unreachable).await;
        assert!(dropped.elapsed() >= QUICK.give_up, "gave up too early");
        assert!(!seen.contains(&Connected), "{seen:?}");
        assert_eq!(session.state(), Unreachable);
        assert!(sim.main_connections() == 1);
    }

    // Never reachable from the start: same rule.
    let mut options = ConnectOptions::with_urls(dead_url("wss"), dead_url("ws"));
    options.client_key = Some(KEY.to_owned());
    options.timeouts = FAST;
    let (_session, mut events) = TvSession::start(
        SessionConfig {
            options,
            mac: Some(MAC.to_owned()),
            wake_proven: false,
            timings: QUICK,
        },
        no_wake(),
    );
    wait_for(&mut events, Unreachable).await;
}

#[tokio::test]
async fn session_wakes_then_connects() {
    let sim = sim_with_key(false).await;
    sim.set_offline(true);
    let macs: Arc<Mutex<Vec<String>>> = Arc::default();
    let wake: WakeFn = {
        let sim = Arc::clone(&sim);
        let macs = Arc::clone(&macs);
        Arc::new(move |mac: &str| {
            macs.lock().expect("macs").push(mac.to_owned());
            let sim = Arc::clone(&sim);
            tokio::spawn(async move {
                // The TV takes a while to boot.
                tokio::time::sleep(Duration::from_millis(150)).await;
                sim.set_offline(false);
            });
            Ok(())
        })
    };
    let (session, mut events) = TvSession::start(config(&sim, Some(MAC), QUICK), wake);
    wait_for(&mut events, Unreachable).await;
    assert!(!session.wake_proven());

    session.wake().await.expect("packet sent");
    assert_eq!(session.state(), Waking);
    assert_eq!(*macs.lock().expect("macs"), vec![MAC.to_owned()]);
    let seen = wait_for(&mut events, Connected).await;
    assert_eq!(seen, vec![Waking]);
    assert!(session.wake_proven());
    assert!(session.client().is_ok());
}

#[tokio::test]
async fn session_cancel_wake_returns_where_it_was() {
    let sim = sim_with_key(false).await;
    sim.set_offline(true);
    let slow_wake = SessionTimings {
        wake: Duration::from_secs(30),
        ..QUICK
    };
    let (wake, macs) = recording_wake();
    let (session, mut events) = TvSession::start(config(&sim, Some(MAC), slow_wake), wake);
    wait_for(&mut events, Unreachable).await;

    session.wake().await.expect("packet sent");
    assert_eq!(session.state(), Waking);
    assert_eq!(macs.lock().expect("macs").len(), 1);
    session.cancel_wake();
    let seen = wait_for(&mut events, Unreachable).await;
    assert_eq!(seen, vec![Waking]);

    // No more attempts once cancelled.
    sim.set_offline(false);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(session.state(), Unreachable);
    assert_eq!(sim.main_connections(), 0);
    assert!(!session.wake_proven());
}

#[tokio::test]
async fn session_wake_timeout() {
    let sim = sim_with_key(false).await;
    sim.set_offline(true);
    let (wake, _) = recording_wake();
    let (session, mut events) = TvSession::start(config(&sim, Some(MAC), QUICK), wake);
    wait_for(&mut events, Unreachable).await;

    let started = Instant::now();
    session.wake().await.expect("packet sent");
    let seen = wait_for(&mut events, Unreachable).await;
    assert_eq!(seen, vec![Waking]);
    assert!(started.elapsed() >= QUICK.wake, "gave up too early");
    assert!(!session.wake_proven());

    // Without a MAC nothing can be woken.
    let (unknown, mut unknown_events) = TvSession::start(config(&sim, None, QUICK), no_wake());
    wait_for(&mut unknown_events, Unreachable).await;
    assert!(matches!(unknown.wake().await, Err(Error::WakeUnknown)));
    assert_eq!(unknown.state(), Unreachable);
}

#[tokio::test]
async fn session_invalid_key_unpairs() {
    let sim = sim_with_key(false).await;
    let (session, mut events) = TvSession::start(config(&sim, Some(MAC), QUICK), no_wake());
    wait_for(&mut events, Connected).await;

    sim.revoke_keys();
    sim.close_main_sockets();
    let seen = wait_for(&mut events, Unpaired).await;
    assert!(!seen.contains(&AwaitingConfirmation), "{seen:?}");
    assert_eq!(session.state(), Unpaired);

    // The prompt was dropped at once: nobody accepted it, nothing retried.
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(sim.known_keys().is_empty());
    assert_eq!(sim.registrations().len(), 2);
    session.resume();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(session.state(), Unpaired);
    assert_eq!(sim.registrations().len(), 2);
    assert!(matches!(session.client(), Err(Error::NotConnected)));
}

#[tokio::test]
async fn session_changed_identity_is_unreachable() {
    let sim = sim_with_key(true).await;
    let saved = certificate_fingerprint(&sim.certificate_der().expect("certificate"));
    let mut config = config(&sim, Some(MAC), QUICK);
    config.options.fingerprint = Some(saved.clone());
    let (session, mut events) = TvSession::start(config, no_wake());
    wait_for(&mut events, Connected).await;

    sim.restart_with_new_certificate();
    let seen = wait_for(&mut events, Unreachable).await;
    assert!(!seen.contains(&Off), "{seen:?}");
    assert_eq!(session.state(), Unreachable);

    let credentials = session.credentials();
    assert_eq!(credentials.client_key.as_deref(), Some(KEY));
    assert_eq!(credentials.fingerprint.as_deref(), Some(saved.as_str()));
    assert_eq!(sim.main_connections(), 1);
}

#[tokio::test]
async fn session_rejects_commands_while_down() {
    let sim = sim_with_key(false).await;
    let slow = SessionTimings {
        retry: Duration::from_secs(60),
        give_up: Duration::from_secs(120),
        wake: Duration::from_secs(120),
        ..QUICK
    };
    let (session, mut events) = TvSession::start(config(&sim, Some(MAC), slow), no_wake());
    wait_for(&mut events, Connected).await;
    let old = session.client().expect("connected");

    sim.set_offline(true);
    wait_for(&mut events, Reconnecting).await;

    let asked = Instant::now();
    assert!(matches!(session.client(), Err(Error::NotConnected)));
    let stale = timeout(Duration::from_millis(200), old.volume_up())
        .await
        .expect("answered at once");
    assert_eq!(stale, Err(Error::Closed));
    assert!(asked.elapsed() < Duration::from_millis(200));

    sim.set_offline(false);
    session.resume();
    wait_for(&mut events, Connected).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(sim.requests_to("audio/volumeUp").is_empty());
}

#[tokio::test]
async fn session_standby_is_off() {
    // Quick start: switched off, the TV keeps the socket open and answers.
    let sim = sim_with_key(false).await;
    let (wake, macs) = recording_wake();
    let slow_wake = SessionTimings {
        wake: Duration::from_secs(30),
        rewake: Duration::from_millis(50),
        ..QUICK
    };
    let (session, mut events) = TvSession::start(config(&sim, Some(MAC), slow_wake), wake);
    wait_for(&mut events, Connected).await;
    eventually("power followed", || {
        sim.requests_to("com.webos.service.tvpower/power/getPowerState")
            .iter()
            .any(|r| r.kind == "subscribe")
    })
    .await;

    // Off from the LG remote.
    sim.set_power("Active Standby");
    let seen = wait_for(&mut events, Off).await;
    assert!(seen.is_empty(), "{seen:?}");
    assert!(matches!(session.client(), Err(Error::NotConnected)));

    // Accendi: the packet goes out more than once, until the TV is on.
    session.wake().await.expect("packet sent");
    assert_eq!(session.state(), Waking);
    eventually("packet repeated", || macs.lock().expect("macs").len() >= 3).await;
    assert_eq!(session.state(), Waking);
    sim.set_power("Active");
    let seen = wait_for(&mut events, Connected).await;
    assert_eq!(seen, vec![Waking]);
    assert!(session.wake_proven());
    let sent = macs.lock().expect("macs").len();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(macs.lock().expect("macs").len(), sent, "still sending");
    assert_eq!(sim.main_connections(), 1);
}

#[tokio::test]
async fn session_starts_on_a_tv_in_standby() {
    let sim = sim_with_key(false).await;
    sim.set_power("Suspend");
    let (session, mut events) = TvSession::start(config(&sim, Some(MAC), QUICK), no_wake());
    let seen = wait_for(&mut events, Off).await;
    assert!(!seen.contains(&Connected), "{seen:?}");

    // Switched on with its own remote: back by itself.
    sim.set_power("Active");
    wait_for(&mut events, Connected).await;
    assert!(!session.wake_proven());
}

#[tokio::test]
async fn session_power_off_is_off_at_once() {
    let sim = sim_with_key(false).await;
    let slow = SessionTimings {
        give_up: Duration::from_secs(60),
        ..QUICK
    };
    let (session, mut events) = TvSession::start(config(&sim, Some(MAC), slow), no_wake());
    wait_for(&mut events, Connected).await;

    session.power_off().await.expect("switched off");
    assert_eq!(session.state(), Off);
    assert_eq!(sim.requests_to("system/turnOff").len(), 1);

    // The socket drops afterwards: never "reconnecting".
    sim.set_offline(true);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(session.state(), Off);
    let seen = wait_for(&mut events, Off).await;
    assert!(seen.is_empty(), "{seen:?}");
    assert!(matches!(
        session.power_off().await,
        Err(Error::NotConnected)
    ));
}

#[tokio::test]
async fn session_finds_a_tv_switched_on_elsewhere() {
    let sim = sim_with_key(false).await;
    sim.set_offline(true);
    let probing = SessionTimings {
        probe: Duration::from_millis(50),
        ..QUICK
    };
    let (session, mut events) = TvSession::start(config(&sim, Some(MAC), probing), no_wake());
    wait_for(&mut events, Unreachable).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(session.state(), Unreachable);

    sim.set_offline(false);
    let seen = wait_for(&mut events, Connected).await;
    assert!(seen.is_empty(), "the checks must not show: {seen:?}");
}

#[tokio::test]
async fn session_without_power_state_is_connected() {
    let sim = Arc::new(
        TvSim::start(SimConfig {
            known_keys: vec![KEY.to_owned()],
            power: None,
            ..SimConfig::default()
        })
        .await,
    );
    let (session, mut events) = TvSession::start(config(&sim, Some(MAC), QUICK), no_wake());
    wait_for(&mut events, Connected).await;
    session.resume();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(session.state(), Connected);
    assert_eq!(sim.main_connections(), 1);
}

#[tokio::test]
async fn session_wakes_with_a_mac_learnt_later() {
    let sim = sim_with_key(false).await;
    let (wake, macs) = recording_wake();
    let (session, mut events) = TvSession::start(config(&sim, None, QUICK), wake);
    wait_for(&mut events, Connected).await;
    session.set_mac(MAC.to_owned());
    sim.set_offline(true);
    wait_for(&mut events, Unreachable).await;
    session.wake().await.expect("packet sent");
    assert_eq!(*macs.lock().expect("macs"), vec![MAC.to_owned()]);
}

#[tokio::test]
async fn session_notices_a_tv_asleep_with_the_socket_open() {
    // Seen on a real TV: switched off, it stops answering without closing.
    let sim = sim_with_key(false).await;
    let checking = SessionTimings {
        check: Duration::from_millis(50),
        ..QUICK
    };
    let (_session, mut events) = TvSession::start(config(&sim, Some(MAC), checking), no_wake());
    wait_for(&mut events, Connected).await;
    sim.add_fault(Fault::Silence("audio/getVolume".to_owned()));
    wait_for(&mut events, Reconnecting).await;
}

#[tokio::test]
async fn session_wakes_over_a_dead_socket() {
    let sim = sim_with_key(false).await;
    let slow_wake = SessionTimings {
        wake: Duration::from_secs(30),
        ..QUICK
    };
    let (session, mut events) = TvSession::start(config(&sim, Some(MAC), slow_wake), no_wake());
    wait_for(&mut events, Connected).await;
    session.power_off().await.expect("switched off");
    sim.add_fault(Fault::Silence("audio/getVolume".to_owned()));
    sim.set_power("Suspend");

    session.wake().await.expect("packet sent");
    eventually("old socket dropped", || sim.main_connections() >= 2).await;
    sim.clear_faults();
    sim.set_power("Active");
    let seen = wait_for(&mut events, Connected).await;
    assert_eq!(seen, vec![Off, Waking]);
    assert_eq!(session.state(), Connected);
}

#[tokio::test]
async fn session_wake_timeout_in_standby_is_off() {
    let sim = sim_with_key(false).await;
    sim.set_power("Active Standby");
    let (wake, _) = recording_wake();
    let (session, mut events) = TvSession::start(config(&sim, Some(MAC), QUICK), wake);
    wait_for(&mut events, Off).await;

    // The TV answers but never switches on: it is in the network, asleep.
    session.wake().await.expect("packet sent");
    let seen = wait_for(&mut events, Off).await;
    assert_eq!(seen, vec![Waking]);
    assert!(!session.wake_proven());
}

#[tokio::test]
async fn session_cancel_wake_after_power_off_is_off() {
    let sim = sim_with_key(false).await;
    let slow_wake = SessionTimings {
        wake: Duration::from_secs(30),
        ..QUICK
    };
    let (wake, _) = recording_wake();
    let (session, mut events) = TvSession::start(config(&sim, Some(MAC), slow_wake), wake);
    wait_for(&mut events, Connected).await;
    session.power_off().await.expect("switched off");
    wait_for(&mut events, Off).await;
    sim.set_offline(true);

    session.wake().await.expect("packet sent");
    wait_for(&mut events, Waking).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    session.cancel_wake();
    let seen = wait_for(&mut events, Off).await;
    assert!(!seen.contains(&Unreachable), "{seen:?}");
}
