//! Session with the paired TV: keeps the socket up by itself.
//!
//! A background task connects with the saved key, follows volume and mute,
//! and when the socket drops goes to `reconnecting` and tries again, with a
//! pause between attempts, until the TV answers or the give-up time passes
//! (`off` when the MAC is known, `unreachable` otherwise). Commands are only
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

use crate::commands::AudioWatch;
use crate::connection::{connect, CancelToken, Client, ConnectOptions, Error};
use crate::model::{AudioState, ConnectionState};
use crate::wol;

/// Waits of the session. Tests shorten them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionTimings {
    /// Pause between two failed connection attempts.
    pub retry: Duration,
    /// Silence after which the TV counts as off (or unreachable).
    pub give_up: Duration,
    /// Time the TV has to answer after the Wake-on-LAN packet.
    pub wake: Duration,
}

impl Default for SessionTimings {
    fn default() -> Self {
        Self {
            retry: Duration::from_secs(1),
            give_up: Duration::from_secs(10),
            wake: Duration::from_secs(40),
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
}

struct Shared {
    state: watch::Sender<ConnectionState>,
    events: mpsc::UnboundedSender<ConnectionState>,
    client: Mutex<Option<Client>>,
    audio: watch::Sender<Option<AudioState>>,
    credentials: Mutex<Credentials>,
    wake_proven: AtomicBool,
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
        });
        let (control_tx, control_rx) = mpsc::unbounded_channel();
        let driver = Driver {
            shared: Arc::clone(&shared),
            control: control_rx,
            options: config.options,
            mac: config.mac,
            timings: config.timings,
            wake,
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

    /// Stops waiting for the TV to switch on: back to `off`.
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
    Down {
        deadline: Instant,
        waking: bool,
        label: ConnectionState,
    },
    /// Connected: waiting for the socket to drop.
    Up(Client, AudioWatch),
    /// Waiting for the app (resume, wake).
    Idle,
    Exit,
}

struct Driver {
    shared: Arc<Shared>,
    control: mpsc::UnboundedReceiver<Control>,
    options: ConnectOptions,
    mac: Option<String>,
    timings: SessionTimings,
    wake: WakeFn,
}

impl Driver {
    async fn run(mut self) {
        let mut phase = if self.options.client_key.is_some() {
            self.down(ConnectionState::Connecting)
        } else {
            Phase::Idle
        };
        loop {
            phase = match phase {
                Phase::Down {
                    deadline,
                    waking,
                    label,
                } => self.connecting(deadline, waking, label).await,
                Phase::Up(client, audio) => self.connected(client, audio).await,
                Phase::Idle => match self.control.recv().await {
                    None => Phase::Exit,
                    Some(control) => self.idle(control),
                },
                Phase::Exit => break,
            };
        }
        if let Some(client) = lock(&self.shared.client).take() {
            client.close();
        }
    }

    fn down(&self, label: ConnectionState) -> Phase {
        Phase::Down {
            deadline: Instant::now() + self.timings.give_up,
            waking: false,
            label,
        }
    }

    /// The state when the TV stopped answering.
    fn gave_up(&self, waking: bool) -> ConnectionState {
        if !waking && self.mac.is_some() {
            ConnectionState::Off
        } else {
            ConnectionState::Unreachable
        }
    }

    fn send_wake(&self) -> Result<(), Error> {
        let mac = self
            .mac
            .as_deref()
            .ok_or_else(|| Error::WakeFailed("no MAC address saved".to_owned()))?;
        (self.wake)(mac).map_err(Error::WakeFailed)
    }

    fn idle(&mut self, control: Control) -> Phase {
        let unpaired = self.shared.state() == ConnectionState::Unpaired;
        match control {
            Control::Resume if !unpaired => self.down(ConnectionState::Connecting),
            Control::Wake(reply) if !unpaired => match self.send_wake() {
                Ok(()) => {
                    self.shared.set(ConnectionState::Waking);
                    let _ = reply.send(Ok(()));
                    Phase::Down {
                        deadline: Instant::now() + self.timings.wake,
                        waking: true,
                        label: ConnectionState::Connecting,
                    }
                }
                Err(error) => {
                    let _ = reply.send(Err(error));
                    Phase::Idle
                }
            },
            Control::Wake(reply) => {
                let _ = reply.send(Err(Error::NotConnected));
                Phase::Idle
            }
            Control::Resume | Control::CancelWake => Phase::Idle,
        }
    }

    /// Handles the app while an attempt runs or pauses. `Some` ends the attempts.
    fn while_down(
        &self,
        control: Option<Control>,
        deadline: &mut Instant,
        waking: &mut bool,
        resumed: &mut bool,
    ) -> Option<Phase> {
        match control {
            None => Some(Phase::Exit),
            Some(Control::Resume) => {
                *resumed = true;
                if !*waking {
                    *deadline = (*deadline).max(Instant::now() + self.timings.give_up);
                }
                None
            }
            Some(Control::CancelWake) => {
                if *waking {
                    self.shared.set(ConnectionState::Off);
                    Some(Phase::Idle)
                } else {
                    None
                }
            }
            Some(Control::Wake(reply)) => {
                let result = if *waking {
                    Ok(())
                } else {
                    self.send_wake().map(|()| {
                        *waking = true;
                        *deadline = Instant::now() + self.timings.wake;
                        self.shared.set(ConnectionState::Waking);
                    })
                };
                let _ = reply.send(result);
                None
            }
        }
    }

    async fn connecting(
        &mut self,
        mut deadline: Instant,
        mut waking: bool,
        label: ConnectionState,
    ) -> Phase {
        loop {
            if Instant::now() >= deadline {
                self.shared.set(self.gave_up(waking));
                return Phase::Idle;
            }
            let trying = if waking {
                ConnectionState::Waking
            } else {
                label
            };
            self.shared.set(trying);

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
                    result = timeout_at(deadline, &mut attempt) => break result,
                    control = self.control.recv() => {
                        if let Some(phase) =
                            self.while_down(control, &mut deadline, &mut waking, &mut resumed)
                        {
                            return phase;
                        }
                    }
                }
            };

            match result {
                Ok(Ok(session)) => {
                    let client = session.client;
                    let Ok(audio) = client.watch_audio() else {
                        client.close();
                        continue;
                    };
                    self.options.client_key = Some(session.client_key.clone());
                    {
                        let mut saved = lock(&self.shared.credentials);
                        saved.client_key = Some(session.client_key);
                        if let Some(fingerprint) = session.fingerprint {
                            self.options.fingerprint = Some(fingerprint.clone());
                            saved.fingerprint = Some(fingerprint);
                        }
                    }
                    if waking {
                        self.shared.wake_proven.store(true, Ordering::SeqCst);
                    }
                    self.shared.set_client(Some(client.clone()));
                    self.shared.set(ConnectionState::Connected);
                    return Phase::Up(client, audio);
                }
                Ok(Err(Error::Cancelled)) if prompted.load(Ordering::SeqCst) => {
                    self.shared.set(ConnectionState::Unpaired);
                    return Phase::Idle;
                }
                Ok(Err(Error::Refused)) => {
                    self.shared.set(ConnectionState::Unpaired);
                    return Phase::Idle;
                }
                Ok(Err(Error::IdentityChanged)) => {
                    self.shared.set(ConnectionState::Unreachable);
                    return Phase::Idle;
                }
                Ok(Err(_)) | Err(_) => {}
            }
            if resumed {
                // The app came back during the attempt: try again now.
                continue;
            }

            let pause = sleep_until((Instant::now() + self.timings.retry).min(deadline));
            tokio::pin!(pause);
            loop {
                tokio::select! {
                    _ = &mut pause => break,
                    control = self.control.recv() => {
                        if let Some(phase) =
                            self.while_down(control, &mut deadline, &mut waking, &mut resumed)
                        {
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

    async fn connected(&mut self, client: Client, mut audio: AudioWatch) -> Phase {
        loop {
            tokio::select! {
                next = audio.next() => match next {
                    Ok(state) => {
                        self.shared.audio.send_replace(Some(state));
                    }
                    Err(Error::Closed) => break,
                    Err(_) => {}
                },
                control = self.control.recv() => match control {
                    None => {
                        client.close();
                        return Phase::Exit;
                    }
                    Some(Control::Resume) => {
                        // After a pause in background the socket may be dead
                        // without a close: ask the TV something.
                        if client.audio().await.is_err() {
                            break;
                        }
                    }
                    Some(Control::Wake(reply)) => {
                        let _ = reply.send(Ok(()));
                    }
                    Some(Control::CancelWake) => {}
                },
            }
        }
        client.close();
        self.shared.set_client(None);
        self.down(ConnectionState::Reconnecting)
    }
}
