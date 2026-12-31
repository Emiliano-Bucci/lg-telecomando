//! Session with the paired TV: keeps the socket up by itself.
//!
//! A background task connects with the saved key, follows volume and mute,
//! and when the socket drops goes to `reconnecting` and tries again, with a
//! pause between attempts, until the TV answers or the give-up time passes
//! (`unreachable`: a silent TV may be off, but also on and out of the network;
//! `off` is only for a TV that said so or that the app switched off). An open socket is
//! not enough to be `connected`: a TV in standby may keep answering, so its
//! power state decides between `connected` and `off`. While the TV looks off
//! the task checks silently, now and then, if it is back. Commands are only
//! accepted while `connected`: otherwise they fail at once, never queued.
//! A key the TV no longer accepts leads to `unpaired` without showing the
//! pairing prompt again; a different certificate leads to `unreachable`
//! keeping the saved data. Every wait is in [`SessionTimings`], and
//! Wake-on-LAN goes through an injected [`WakeFn`], so tests run fast.

use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::AbortHandle;
use tokio::time::{sleep_until, timeout_at, Instant};

use crate::commands::{AudioWatch, PowerWatch};
use crate::connection::{connect, CancelToken, Client, ConnectOptions, Error};
use crate::model::{AudioState, ConnectionState};
use crate::wol;

/// Waits of the session. Tests shorten them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionTimings {
    /// Pause between two failed connection attempts.
    pub retry: Duration,
    /// Silence after which the TV counts as unreachable.
    pub give_up: Duration,
    /// Time the TV has to answer after the Wake-on-LAN packet.
    pub wake: Duration,
    /// Pause between two Wake-on-LAN packets while the TV is switching on.
    pub rewake: Duration,
    /// Pause between two silent checks while the TV looks off: someone may
    /// have switched it on with its own remote.
    pub probe: Duration,
    /// Pause between two checks of an open socket: a TV going to sleep often
    /// leaves it open, without ever closing it.
    pub check: Duration,
    /// Time a TV just switched off from the app may still say it is on.
    pub settle: Duration,
}

impl Default for SessionTimings {
    fn default() -> Self {
        Self {
            retry: Duration::from_secs(1),
            give_up: Duration::from_secs(6),
            wake: Duration::from_secs(40),
            rewake: Duration::from_secs(2),
            probe: Duration::from_secs(5),
            check: Duration::from_secs(4),
            settle: Duration::from_secs(10),
        }
    }
}

/// The paired TV and how to reach it.
#[derive(Clone, Debug)]
pub struct SessionConfig {
    /// Addresses, saved client key and certificate fingerprint.
    pub options: ConnectOptions,
    /// MAC for Wake-on-LAN, when known.
    pub mac: Option<String>,
    /// Wake-on-LAN has already switched this TV on.
    pub wake_proven: bool,
    pub timings: SessionTimings,
}

/// Sends the Wake-on-LAN packet to a MAC address.
pub type WakeFn = Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>;

/// The real Wake-on-LAN: a magic packet broadcast on the home network.
pub fn udp_wake() -> WakeFn {
    Arc::new(|mac: &str| wol::wake(&[mac], wol::WOL_BROADCAST).map_err(|e| e.to_string()))
}

/// Data to save for the next connection. The key is hidden from `Debug`.
#[derive(Clone, PartialEq, Eq)]
pub struct Credentials {
    pub client_key: Option<String>,
    pub fingerprint: Option<String>,
}

impl fmt::Debug for Credentials {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Credentials")
            .field("client_key", &self.client_key.as_ref().map(|_| "<hidden>"))
            .field("fingerprint", &self.fingerprint)
            .finish()
    }
}

/// Every state change of the session, in order, none skipped.
pub struct StateEvents {
    rx: mpsc::UnboundedReceiver<ConnectionState>,
}

impl StateEvents {
    /// Next state; `None` once the session is gone.
    pub async fn next(&mut self) -> Option<ConnectionState> {
        self.rx.recv().await
    }
}

enum Control {
    Resume,
    Wake(oneshot::Sender<Result<(), Error>>),
    CancelWake,
    PowerOff(oneshot::Sender<Result<(), Error>>),
}

struct Shared {
    state: watch::Sender<ConnectionState>,
    events: mpsc::UnboundedSender<ConnectionState>,
    client: Mutex<Option<Client>>,
    audio: watch::Sender<Option<AudioState>>,
    credentials: Mutex<Credentials>,
    wake_proven: AtomicBool,
    /// MAC for Wake-on-LAN, when known.
    mac: Mutex<Option<String>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Shared {
    fn state(&self) -> ConnectionState {
        *self.state.borrow()
    }

    fn set(&self, state: ConnectionState) {
        if self.state() != state {
            self.state.send_replace(state);
            let _ = self.events.send(state);
        }
    }

    fn set_client(&self, client: Option<Client>) {
        *lock(&self.client) = client;
    }
}

/// A live session with the paired TV. Dropping it closes the socket.
pub struct TvSession {
    shared: Arc<Shared>,
    control: mpsc::UnboundedSender<Control>,
    task: AbortHandle,
}

impl TvSession {
    /// Starts connecting in the background (inside a Tokio runtime). Without
    /// a saved key the session stays `unpaired`.
    pub fn start(config: SessionConfig, wake: WakeFn) -> (TvSession, StateEvents) {
        let initial = if config.options.client_key.is_some() {
            ConnectionState::Connecting
        } else {
            ConnectionState::Unpaired
        };
        let (events_tx, events_rx) = mpsc::unbounded_channel();
        let _ = events_tx.send(initial);
        let shared = Arc::new(Shared {
            state: watch::Sender::new(initial),
            events: events_tx,
            client: Mutex::new(None),
            audio: watch::Sender::new(None),
            credentials: Mutex::new(Credentials {
                client_key: config.options.client_key.clone(),
                fingerprint: config.options.fingerprint.clone(),
            }),
            wake_proven: AtomicBool::new(config.wake_proven),
            mac: Mutex::new(config.mac),
        });
        let (control_tx, control_rx) = mpsc::unbounded_channel();
        let driver = Driver {
            shared: Arc::clone(&shared),
            control: control_rx,
            options: config.options,
            timings: config.timings,
            wake,
            packets: None,
            before_wake: ConnectionState::Unreachable,
        };
        let task = tokio::spawn(driver.run()).abort_handle();
        let session = TvSession {
            shared,
            control: control_tx,
            task,
        };
        (session, StateEvents { rx: events_rx })
    }

    /// State now.
    pub fn state(&self) -> ConnectionState {
        self.shared.state()
    }

    /// Follows the state (intermediate values may be skipped: see [`StateEvents`]).
    pub fn watch_state(&self) -> watch::Receiver<ConnectionState> {
        self.shared.state.subscribe()
    }

    /// The client for a command, only while `connected`: otherwise
    /// [`Error::NotConnected`] at once, nothing is queued.
    pub fn client(&self) -> Result<Client, Error> {
        if self.state() != ConnectionState::Connected {
            return Err(Error::NotConnected);
        }
        match lock(&self.shared.client).as_ref() {
            Some(client) if !client.is_closed() => Ok(client.clone()),
            _ => Err(Error::NotConnected),
        }
    }

    /// Last volume and mute notified by the TV.
    pub fn audio(&self) -> Option<AudioState> {
        *self.shared.audio.borrow()
    }

    /// Follows volume and mute, across reconnections.
    pub fn watch_audio(&self) -> watch::Receiver<Option<AudioState>> {
        self.shared.audio.subscribe()
    }

    /// Key and fingerprint to save (updated after each connection, never
    /// cleared by the session).
    pub fn credentials(&self) -> Credentials {
        lock(&self.shared.credentials).clone()
    }

    /// Wake-on-LAN has switched this TV on at least once.
    pub fn wake_proven(&self) -> bool {
        self.shared.wake_proven.load(Ordering::SeqCst)
    }

    /// The app is back in the foreground: checks the socket and reconnects
    /// at once, without waiting for the pause between attempts.
    pub fn resume(&self) {
        let _ = self.control.send(Control::Resume);
    }

    /// Switches the TV on with Wake-on-LAN. Returns once the packet is sent
    /// and the session is `waking` (or already `connected`).
    pub async fn wake(&self) -> Result<(), Error> {
        let (reply, answer) = oneshot::channel();
        self.control
            .send(Control::Wake(reply))
            .map_err(|_| Error::Closed)?;
        answer.await.unwrap_or(Err(Error::Closed))
    }

    /// The MAC the TV reports, learnt after the pairing.
    pub fn set_mac(&self, mac: String) {
        *lock(&self.shared.mac) = Some(mac);
    }

    /// Switches the TV off: the session is `off` as soon as the TV accepts,
    /// whether it then closes the socket or keeps it open in standby.
    pub async fn power_off(&self) -> Result<(), Error> {
        self.client()?;
        let (reply, answer) = oneshot::channel();
        self.control
            .send(Control::PowerOff(reply))
            .map_err(|_| Error::Closed)?;
        answer.await.unwrap_or(Err(Error::Closed))
    }

    /// Stops waiting for the TV to switch on: back to `off` or `unreachable`,
    /// as it was before.
    pub fn cancel_wake(&self) {
        let _ = self.control.send(Control::CancelWake);
    }
}

impl Drop for TvSession {
    fn drop(&mut self) {
        self.task.abort();
        if let Some(client) = lock(&self.shared.client).take() {
            client.close();
        }
    }
}

/// What the background task does next.
enum Phase {
    /// Trying to connect until `deadline`.
    Down(Attempts),
    /// Connected: waiting for the socket to drop. The TV may be in standby.
    Up(Link),
    /// Waiting for the app (resume, wake); with `probe`, checking now and
    /// then whether the TV is back.
    Idle {
        probe: bool,
    },
    Exit,
}

struct Attempts {
    deadline: Instant,
    waking: bool,
    /// State shown meanwhile. `off` and `unreachable` make a single silent
    /// attempt: the user sees nothing unless the TV answers.
    label: ConnectionState,
}

impl Attempts {
    fn silent(&self) -> bool {
        !self.waking
            && matches!(
                self.label,
                ConnectionState::Off | ConnectionState::Unreachable
            )
    }
}

struct Link {
    client: Client,
    audio: AudioWatch,
    /// `None` when the TV does not report its power state.
    power: Option<PowerWatch>,
    /// Until when a TV in standby may take to switch on.
    waking: Option<Instant>,
    /// Until when "on" is not believed, after the app switched the TV off.
    settling: Option<Instant>,
}

/// Stops the repeated packets when dropped.
struct Packets(AbortHandle);

impl Drop for Packets {
    fn drop(&mut self) {
        self.0.abort();
    }
}

struct Driver {
    shared: Arc<Shared>,
    control: mpsc::UnboundedReceiver<Control>,
    options: ConnectOptions,
    timings: SessionTimings,
    wake: WakeFn,
    packets: Option<Packets>,
    /// Where a cancelled wake goes back to: `off` or `unreachable`.
    before_wake: ConnectionState,
}

impl Driver {
    async fn run(mut self) {
        let mut phase = if self.options.client_key.is_some() {
            self.down(ConnectionState::Connecting)
        } else {
            Phase::Idle { probe: false }
        };
        loop {
            phase = match phase {
                Phase::Down(attempts) => self.connecting(attempts).await,
                Phase::Up(link) => self.connected(link).await,
                Phase::Idle { probe } => {
                    let pause = tokio::time::sleep(self.timings.probe);
                    tokio::select! {
                        control = self.control.recv() => match control {
                            None => Phase::Exit,
                            Some(control) => self.idle(control, probe),
                        },
                        _ = pause, if probe => self.down(self.shared.state()),
                    }
                }
                Phase::Exit => break,
            };
            if self.shared.state() != ConnectionState::Waking {
                self.packets = None;
            }
        }
        if let Some(client) = lock(&self.shared.client).take() {
            client.close();
        }
    }

    fn down(&self, label: ConnectionState) -> Phase {
        Phase::Down(Attempts {
            deadline: Instant::now() + self.timings.give_up,
            waking: false,
            label,
        })
    }

    /// The state when the TV stopped answering.
    fn gave_up(&self, attempts: &Attempts) -> ConnectionState {
        if attempts.silent() {
            attempts.label
        } else {
            ConnectionState::Unreachable
        }
    }

    /// Sends the packet now and again every `rewake`, while the state is
    /// `waking`: a single one is easily lost over wifi.
    fn send_wake(&mut self) -> Result<Instant, Error> {
        let mac = lock(&self.shared.mac).clone().ok_or(Error::WakeUnknown)?;
        (self.wake)(&mac).map_err(Error::WakeFailed)?;
        let wake = Arc::clone(&self.wake);
        let pause = self.timings.rewake;
        let task = tokio::spawn(async move {
            loop {
                tokio::time::sleep(pause).await;
                let _ = wake(&mac);
            }
        });
        self.packets = Some(Packets(task.abort_handle()));
        self.before_wake = match self.shared.state() {
            ConnectionState::Off => ConnectionState::Off,
            _ => ConnectionState::Unreachable,
        };
        self.shared.set(ConnectionState::Waking);
        Ok(Instant::now() + self.timings.wake)
    }

    fn idle(&mut self, control: Control, probe: bool) -> Phase {
        let unpaired = self.shared.state() == ConnectionState::Unpaired;
        match control {
            Control::Resume if !unpaired => self.down(ConnectionState::Connecting),
            Control::Wake(reply) if !unpaired => match self.send_wake() {
                Ok(deadline) => {
                    let _ = reply.send(Ok(()));
                    Phase::Down(Attempts {
                        deadline,
                        waking: true,
                        label: ConnectionState::Connecting,
                    })
                }
                Err(error) => {
                    let _ = reply.send(Err(error));
                    Phase::Idle { probe }
                }
            },
            Control::Wake(reply) | Control::PowerOff(reply) => {
                let _ = reply.send(Err(Error::NotConnected));
                Phase::Idle { probe }
            }
            Control::Resume | Control::CancelWake => Phase::Idle { probe },
        }
    }

    /// Handles the app while an attempt runs or pauses. `Some` ends the attempts.
    fn while_down(
        &mut self,
        control: Option<Control>,
        attempts: &mut Attempts,
        resumed: &mut bool,
    ) -> Option<Phase> {
        match control {
            None => return Some(Phase::Exit),
            Some(Control::Resume) => {
                *resumed = true;
                if !attempts.waking {
                    if attempts.silent() {
                        // The user asked: from now on the attempts show.
                        attempts.label = ConnectionState::Connecting;
                        self.shared.set(attempts.label);
                    }
                    attempts.deadline =
                        attempts.deadline.max(Instant::now() + self.timings.give_up);
                }
            }
            Some(Control::CancelWake) => {
                if attempts.waking {
                    self.shared.set(self.before_wake);
                    return Some(Phase::Idle { probe: true });
                }
            }
            Some(Control::Wake(reply)) => {
                let result = if attempts.waking {
                    Ok(())
                } else {
                    self.send_wake().map(|deadline| {
                        attempts.waking = true;
                        attempts.deadline = deadline;
                    })
                };
                let _ = reply.send(result);
            }
            Some(Control::PowerOff(reply)) => {
                let _ = reply.send(Err(Error::NotConnected));
            }
        }
        None
    }

    async fn connecting(&mut self, mut attempts: Attempts) -> Phase {
        loop {
            if Instant::now() >= attempts.deadline {
                self.shared.set(self.gave_up(&attempts));
                return Phase::Idle { probe: true };
            }
            self.shared.set(if attempts.waking {
                ConnectionState::Waking
            } else {
                attempts.label
            });

            // A key the TV no longer knows brings up the prompt: drop the
            // socket there, the user pairs again only when asked.
            let prompted = Arc::new(AtomicBool::new(false));
            let attempt = {
                let token = CancelToken::new();
                let on_prompt = token.clone();
                let prompted = Arc::clone(&prompted);
                let options = self.options.clone();
                async move {
                    connect(&options, &token, move |state| {
                        if state == ConnectionState::AwaitingConfirmation {
                            prompted.store(true, Ordering::SeqCst);
                            on_prompt.cancel();
                        }
                    })
                    .await
                }
            };
            tokio::pin!(attempt);
            let mut resumed = false;
            let result = loop {
                tokio::select! {
                    result = timeout_at(attempts.deadline, &mut attempt) => break result,
                    control = self.control.recv() => {
                        if let Some(phase) = self.while_down(control, &mut attempts, &mut resumed) {
                            return phase;
                        }
                    }
                }
            };

            match result {
                Ok(Ok(session)) => {
                    let client = session.client;
                    self.options.client_key = Some(session.client_key.clone());
                    {
                        let mut saved = lock(&self.shared.credentials);
                        saved.client_key = Some(session.client_key);
                        if let Some(fingerprint) = session.fingerprint {
                            self.options.fingerprint = Some(fingerprint.clone());
                            saved.fingerprint = Some(fingerprint);
                        }
                    }
                    if let Some(link) = self.link(client, &attempts).await {
                        return Phase::Up(link);
                    }
                }
                Ok(Err(Error::Cancelled)) if prompted.load(Ordering::SeqCst) => {
                    self.shared.set(ConnectionState::Unpaired);
                    return Phase::Idle { probe: false };
                }
                Ok(Err(Error::Refused)) => {
                    self.shared.set(ConnectionState::Unpaired);
                    return Phase::Idle { probe: false };
                }
                Ok(Err(Error::IdentityChanged)) => {
                    self.shared.set(ConnectionState::Unreachable);
                    return Phase::Idle { probe: false };
                }
                Ok(Err(_)) | Err(_) => {}
            }
            if resumed {
                // The app came back during the attempt: try again now.
                continue;
            }
            if attempts.silent() {
                return Phase::Idle { probe: true };
            }

            let pause = sleep_until((Instant::now() + self.timings.retry).min(attempts.deadline));
            tokio::pin!(pause);
            loop {
                tokio::select! {
                    _ = &mut pause => break,
                    control = self.control.recv() => {
                        if let Some(phase) = self.while_down(control, &mut attempts, &mut resumed) {
                            return phase;
                        }
                        if resumed {
                            break;
                        }
                    }
                }
            }
        }
    }

    /// Follows a TV that has just answered: `connected` when it is on, `off`
    /// (or still `waking`) in standby. `None` when the socket has dropped.
    async fn link(&mut self, client: Client, attempts: &Attempts) -> Option<Link> {
        let audio = client.watch_audio().ok();
        // Older TVs do not know the request: if they answer, they are on.
        let on = match client.is_on().await {
            Ok(on) => Some(on),
            Err(Error::Closed) => {
                client.close();
                return None;
            }
            Err(_) => None,
        };
        let power = match on {
            Some(_) => client.watch_power().ok(),
            None => None,
        };
        let Some(audio) = audio else {
            client.close();
            return None;
        };
        let mut link = Link {
            client: client.clone(),
            audio,
            power,
            waking: attempts.waking.then_some(attempts.deadline),
            settling: None,
        };
        self.shared.set_client(Some(client));
        self.set_power(&mut link, on.unwrap_or(true));
        Some(link)
    }

    /// The TV says it is on or off.
    fn set_power(&mut self, link: &mut Link, on: bool) {
        if on && link.settling.is_some_and(|until| Instant::now() < until) {
            return;
        }
        if on {
            if link.waking.take().is_some() {
                self.shared.wake_proven.store(true, Ordering::SeqCst);
            }
            self.shared.set(ConnectionState::Connected);
        } else if link.waking.is_none() {
            self.shared.set(ConnectionState::Off);
        }
        if link.waking.is_none() {
            self.packets = None;
        }
    }

    /// When to check the socket next: sooner while the TV is switching on,
    /// because the socket left from before is probably dead.
    fn next_check(&self, link: &Link) -> Instant {
        let pause = if link.waking.is_some() {
            self.timings.retry
        } else {
            self.timings.check
        };
        Instant::now() + pause
    }

    async fn connected(&mut self, mut link: Link) -> Phase {
        let mut check = self.next_check(&link);
        loop {
            let waking = link.waking;
            tokio::select! {
                next = link.audio.next() => match next {
                    Ok(state) => {
                        self.shared.audio.send_replace(Some(state));
                    }
                    Err(Error::Closed) => break,
                    Err(_) => {}
                },
                next = next_power(&mut link.power) => match next {
                    Ok(on) => self.set_power(&mut link, on),
                    Err(Error::Closed) => break,
                    Err(_) => {}
                },
                _ = sleep_until(waking.unwrap_or_else(Instant::now)), if waking.is_some() => {
                    // It still answers: in standby, not out of the network.
                    link.waking = None;
                    self.packets = None;
                    self.shared.set(ConnectionState::Off);
                }
                _ = sleep_until(check) => {
                    if !answers(&link.client).await {
                        break;
                    }
                    // Catches a change whose notice was lost or not believed.
                    if link.power.is_some() {
                        if let Ok(on) = link.client.is_on().await {
                            self.set_power(&mut link, on);
                        }
                    }
                    check = self.next_check(&link);
                }
                control = self.control.recv() => match control {
                    None => {
                        link.client.close();
                        return Phase::Exit;
                    }
                    Some(Control::Resume) => {
                        // After a pause in background the socket may be dead
                        // without a close: ask the TV something.
                        if !answers(&link.client).await {
                            break;
                        }
                        match link.client.is_on().await {
                            Ok(on) => self.set_power(&mut link, on),
                            Err(Error::Tv(_)) => self.set_power(&mut link, true),
                            Err(_) => break,
                        }
                    }
                    Some(Control::Wake(reply)) => {
                        let result = if self.shared.state() == ConnectionState::Connected
                            || link.waking.is_some()
                        {
                            Ok(())
                        } else {
                            self.send_wake().map(|deadline| {
                                link.waking = Some(deadline);
                                link.settling = None;
                                check = Instant::now();
                            })
                        };
                        let _ = reply.send(result);
                    }
                    Some(Control::CancelWake) => {
                        if link.waking.take().is_some() {
                            self.packets = None;
                            self.shared.set(ConnectionState::Off);
                        }
                    }
                    Some(Control::PowerOff(reply)) => {
                        let result = link.client.power_off().await;
                        if result.is_ok() {
                            link.settling = Some(Instant::now() + self.timings.settle);
                            self.set_power(&mut link, false);
                        }
                        let _ = reply.send(result);
                    }
                },
            }
        }
        link.client.close();
        self.shared.set_client(None);
        match (link.waking, self.shared.state()) {
            // Switching on: the TV may drop the standby socket.
            (Some(deadline), _) => Phase::Down(Attempts {
                deadline,
                waking: true,
                label: ConnectionState::Connecting,
            }),
            (None, ConnectionState::Connected) => self.down(ConnectionState::Reconnecting),
            // Already known to be off: nothing to look for.
            _ => Phase::Idle { probe: true },
        }
    }
}

/// Longest wait for the answer to a check of the socket.
const CHECK_WAIT: Duration = Duration::from_secs(2);

/// The TV still answers on this socket, even with an error.
async fn answers(client: &Client) -> bool {
    !matches!(
        timeout_at(Instant::now() + CHECK_WAIT, client.audio()).await,
        Err(_) | Ok(Err(Error::Timeout | Error::Closed))
    )
}

/// Next power state; never ends when the TV does not report it.
async fn next_power(power: &mut Option<PowerWatch>) -> Result<bool, Error> {
    match power {
        Some(power) => power.next().await,
        None => std::future::pending().await,
    }
}
