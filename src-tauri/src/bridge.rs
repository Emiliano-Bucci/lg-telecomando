//! The commands of `contract/commands.json` and the events of
//! `contract/events.json`.
//!
//! One [`Bridge`] lives in the Tauri state. It owns the saved data and the
//! session with the paired TV, and forwards the session's state and audio
//! to the UI. Nothing sent to the UI ever carries the client key or the
//! certificate fingerprint: the UI only gets [`TvInfo`].

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::State;
use tokio::sync::watch;
use tokio::task::AbortHandle;
use webos::model::{
    AudioState, Channel, ConnectionState, Favorite, Key, TvApp, TvError, TvInfo, TvInput,
};
use webos::{CancelToken, Client, Error, SessionConfig, StateEvents, TvSession, WakeFn};

use crate::store::{SavedTv, Store};
use crate::Backend;

/// Event with the [`ConnectionState`].
pub const STATE_EVENT: &str = "tv-state";
/// Event with the [`AudioState`].
pub const AUDIO_EVENT: &str = "tv-audio";

/// Name shown when neither the search nor the TV gives one.
pub const DEFAULT_NAME: &str = "TV LG";

/// Sends an event to the UI.
pub type EmitFn = Arc<dyn Fn(&str, Value) + Send + Sync>;

type CmdResult<T> = Result<T, TvError>;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn tv_error(code: &str, message: &str) -> TvError {
    TvError {
        code: code.to_owned(),
        message: message.to_owned(),
    }
}

fn storage_error(error: std::io::Error) -> TvError {
    tv_error(
        "storage",
        &format!("I dati della TV non si possono salvare: {error}"),
    )
}

/// Time the TV has to say whether a text field is open.
const FOCUS_WAIT: Duration = Duration::from_secs(1);

/// Known MACs of the TV, shared with its Wake-on-LAN.
type Macs = Arc<Mutex<Vec<String>>>;

/// The running session and the tasks that forward its events.
struct Live {
    session: Arc<TvSession>,
    tasks: Vec<AbortHandle>,
}

impl Drop for Live {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

struct Inner {
    store: Store,
    live: Option<Live>,
    /// Pairing in progress, with its number.
    pairing: Option<(u64, CancelToken)>,
    /// Whether a text field is open on the TV: followed from the first time
    /// the UI asks until the socket closes.
    text_focus: Option<watch::Receiver<Option<bool>>>,
    next_pairing: u64,
    /// Changes every time the session is replaced or dropped: events of an
    /// older session are ignored.
    generation: u64,
}

impl Inner {
    fn state(&self) -> ConnectionState {
        self.live
            .as_ref()
            .map_or(ConnectionState::Unpaired, |live| live.session.state())
    }
}

/// Saved data and session, shared by every command.
pub struct Bridge {
    backend: Backend,
    emit: EmitFn,
    inner: Arc<Mutex<Inner>>,
}

impl Bridge {
    /// Opens the saved data in `dir` (a damaged file counts as unpaired).
    pub fn new(backend: Backend, dir: &Path, emit: EmitFn) -> Bridge {
        let inner = Inner {
            store: Store::open(dir),
            live: None,
            pairing: None,
            text_focus: None,
            next_pairing: 1,
            generation: 0,
        };
        Bridge {
            backend,
            emit,
            inner: Arc::new(Mutex::new(inner)),
        }
    }

    /// Connects to the saved TV, if any.
    pub fn start_saved(&self) {
        let mut inner = lock(&self.inner);
        self.start_session(&mut inner);
    }

    /// Replaces the session with one towards the saved TV.
    fn start_session(&self, inner: &mut Inner) {
        inner.live = None;
        inner.generation += 1;
        let Some(tv) = inner.store.tv().cloned() else {
            return;
        };
        let Some(mut options) = (self.backend.endpoints)(&tv.address) else {
            return;
        };
        options.client_key = Some(tv.client_key.clone());
        options.fingerprint = tv.fingerprint.clone();
        let macs: Macs = Arc::new(Mutex::new(tv.macs.clone()));
        let wake_all = Arc::clone(&self.backend.wake);
        let wake: WakeFn = {
            let macs = Arc::clone(&macs);
            let address = tv.address.clone();
            Arc::new(move |_mac: &str| {
                let macs = lock(&macs).clone();
                wake_all(&macs, &address)
            })
        };
        let config = SessionConfig {
            options,
            mac: tv.macs.first().cloned(),
            wake_proven: tv.wake_proven,
            timings: self.backend.timings,
        };

        let runtime = tauri::async_runtime::handle();
        let _entered = runtime.inner().enter();
        let (session, events) = TvSession::start(config, wake);
        let session = Arc::new(session);
        let generation = inner.generation;
        let state_task = tokio::spawn(follow_state(
            Arc::downgrade(&session),
            events,
            Arc::clone(&self.inner),
            Arc::clone(&self.emit),
            generation,
            macs,
        ))
        .abort_handle();
        let audio_task = tokio::spawn(follow_audio(session.watch_audio(), Arc::clone(&self.emit)))
            .abort_handle();
        inner.live = Some(Live {
            session,
            tasks: vec![state_task, audio_task],
        });
    }

    fn session(&self) -> CmdResult<Arc<TvSession>> {
        lock(&self.inner)
            .live
            .as_ref()
            .map(|live| Arc::clone(&live.session))
            .ok_or_else(|| Error::NotConnected.into())
    }

    fn client(&self) -> CmdResult<Client> {
        self.session()?.client().map_err(TvError::from)
    }

    /// Pairs with the TV at `address`. Saved key and fingerprint are not
    /// used, and they are replaced only when the pairing succeeds: until
    /// then the old TV stays saved and connected.
    pub async fn pair_with(&self, address: String, name: Option<String>) -> CmdResult<TvInfo> {
        let address = address.trim().to_owned();
        let mut options = (self.backend.endpoints)(&address)
            .ok_or_else(|| tv_error("invalid_address", "L'indirizzo della TV non è valido."))?;
        options.client_key = None;
        options.fingerprint = None;

        let token = CancelToken::new();
        let number = {
            let mut inner = lock(&self.inner);
            let number = inner.next_pairing;
            inner.next_pairing += 1;
            if let Some((_, old)) = inner.pairing.replace((number, token.clone())) {
                old.cancel();
            }
            number
        };

        let emit = Arc::clone(&self.emit);
        let result = webos::connect(&options, &token, move |state| {
            emit(STATE_EVENT, json!(state));
        })
        .await;
        let result = match result {
            Ok(session) => {
                let details = session.client.details().await.unwrap_or_default();
                session.client.close();
                Ok((session, details))
            }
            Err(error) => Err(error),
        };

        let mut inner = lock(&self.inner);
        if inner.pairing.as_ref().is_some_and(|(n, _)| *n == number) {
            inner.pairing = None;
        }
        let (session, details) = match result {
            Ok(_) if token.is_cancelled() => {
                (self.emit)(STATE_EVENT, json!(inner.state()));
                return Err(Error::Cancelled.into());
            }
            Ok(done) => done,
            Err(error) => {
                let state = if error == Error::Refused {
                    ConnectionState::Refused
                } else {
                    inner.state()
                };
                (self.emit)(STATE_EVENT, json!(state));
                return Err(error.into());
            }
        };

        let name = name
            .map(|n| n.trim().to_owned())
            .filter(|n| !n.is_empty())
            .or_else(|| details.model.clone())
            .unwrap_or_else(|| DEFAULT_NAME.to_owned());
        let tv = SavedTv {
            name,
            address,
            model: details.model.clone(),
            macs: details.macs(),
            client_key: session.client_key,
            fingerprint: session.fingerprint,
            wake_proven: false,
        };
        inner.store.record_pairing(tv).map_err(storage_error)?;
        self.start_session(&mut inner);
        inner
            .store
            .tv()
            .map(SavedTv::info)
            .ok_or_else(|| tv_error("storage", "I dati della TV non sono stati salvati."))
    }

    pub fn cancel_pairing(&self) {
        if let Some((_, token)) = lock(&self.inner).pairing.take() {
            token.cancel();
        }
    }

    /// Deletes key, TV data and favorites, and closes the session.
    pub fn forget(&self) -> CmdResult<()> {
        let mut inner = lock(&self.inner);
        if let Some((_, token)) = inner.pairing.take() {
            token.cancel();
        }
        inner.live = None;
        inner.generation += 1;
        let result = inner.store.forget().map_err(storage_error);
        (self.emit)(STATE_EVENT, json!(ConnectionState::Unpaired));
        result
    }

    /// Whether a text field is open on the TV; `None` when it does not say.
    pub async fn text_focus(&self) -> CmdResult<Option<bool>> {
        let client = self.client()?;
        let following = lock(&self.inner)
            .text_focus
            .clone()
            .filter(|focus| focus.has_changed().is_ok());
        let mut focus = match following {
            Some(focus) => focus,
            None => {
                let mut watch_keyboard = client.watch_keyboard()?;
                let (sender, receiver) = watch::channel(None);
                lock(&self.inner).text_focus = Some(receiver.clone());
                tauri::async_runtime::spawn(async move {
                    loop {
                        match watch_keyboard.next().await {
                            Ok(focus) => {
                                sender.send_replace(focus);
                            }
                            Err(Error::Closed) => return,
                            // The TV does not know the request: `None` for
                            // as long as this connection lasts.
                            Err(_) => {
                                sender.send_replace(None);
                            }
                        }
                    }
                });
                let mut first = receiver.clone();
                let _ = tokio::time::timeout(FOCUS_WAIT, first.changed()).await;
                receiver
            }
        };
        let now = *focus.borrow_and_update();
        Ok(now)
    }

    /// State and audio right now, for a UI that starts listening after the
    /// session has already sent its first events (or when there is none).
    pub fn current(&self) -> Value {
        let inner = lock(&self.inner);
        let audio = inner
            .live
            .as_ref()
            .and_then(|live| *live.session.watch_audio().borrow());
        json!({ "state": inner.state(), "audio": audio })
    }

    pub fn info(&self) -> Option<TvInfo> {
        lock(&self.inner).store.tv().map(SavedTv::info)
    }

    pub fn load_favorites(&self) -> Option<Vec<Favorite>> {
        lock(&self.inner)
            .store
            .favorites()
            .map(<[Favorite]>::to_vec)
    }

    pub fn save_favorites(&self, favorites: Vec<Favorite>) -> CmdResult<()> {
        lock(&self.inner)
            .store
            .save_favorites(favorites)
            .map_err(storage_error)
    }
}

/// Forwards every state of the session; on `connected` saves key,
/// fingerprint and a proven wake before telling the UI.
async fn follow_state(
    session: Weak<TvSession>,
    mut events: StateEvents,
    inner_ref: Arc<Mutex<Inner>>,
    emit: EmitFn,
    generation: u64,
    macs: Macs,
) {
    while let Some(state) = events.next().await {
        let saved = if state == ConnectionState::Connected {
            session
                .upgrade()
                .map(|s| (s.credentials(), s.wake_proven()))
        } else {
            None
        };
        let mut inner = lock(&inner_ref);
        if inner.generation != generation {
            return;
        }
        if let Some((credentials, wake_proven)) = saved {
            // A failed write keeps the old data: the next connection retries.
            let _ = inner.store.update_session(
                credentials.client_key,
                credentials.fingerprint,
                wake_proven,
            );
        }
        emit(STATE_EVENT, json!(state));
        drop(inner);
        if state == ConnectionState::Connected {
            tokio::spawn(learn_macs(
                session.clone(),
                Arc::clone(&inner_ref),
                generation,
                Arc::clone(&macs),
            ));
        }
    }
}

/// Reads the MACs again at every connection: at the pairing the TV may not
/// have told them, and without them it cannot be switched on.
async fn learn_macs(
    session: Weak<TvSession>,
    inner: Arc<Mutex<Inner>>,
    generation: u64,
    macs: Macs,
) {
    let Some(client) = session.upgrade().and_then(|s| s.client().ok()) else {
        return;
    };
    let Ok(details) = client.details().await else {
        return;
    };
    let mut inner = lock(&inner);
    if inner.generation != generation {
        return;
    }
    let Ok(known) = inner.store.update_macs(&details.macs()) else {
        return;
    };
    if let (Some(first), Some(session)) = (known.first(), session.upgrade()) {
        session.set_mac(first.clone());
        *lock(&macs) = known;
    }
}

/// Forwards volume and mute.
async fn follow_audio(mut audio: watch::Receiver<Option<AudioState>>, emit: EmitFn) {
    while audio.changed().await.is_ok() {
        let state = *audio.borrow_and_update();
        if let Some(state) = state {
            emit(AUDIO_EVENT, json!(state));
        }
    }
}

#[tauri::command]
pub async fn discover(bridge: State<'_, Bridge>) -> CmdResult<Vec<TvInfo>> {
    let search = Arc::clone(&bridge.backend.discover);
    tauri::async_runtime::spawn_blocking(move || search())
        .await
        .map_err(|e| tv_error("discovery_failed", &e.to_string()))?
        .map_err(|e| tv_error("discovery_failed", &e))
}

#[tauri::command]
pub async fn pair_with(
    bridge: State<'_, Bridge>,
    address: String,
    name: Option<String>,
) -> CmdResult<TvInfo> {
    bridge.pair_with(address, name).await
}

#[tauri::command]
pub fn cancel_pairing(bridge: State<'_, Bridge>) {
    bridge.cancel_pairing();
}

#[tauri::command]
pub fn forget(bridge: State<'_, Bridge>) -> CmdResult<()> {
    bridge.forget()
}

#[tauri::command]
pub async fn key(bridge: State<'_, Bridge>, key: Key) -> CmdResult<()> {
    Ok(bridge.client()?.key(key).await?)
}

#[tauri::command]
pub async fn volume_up(bridge: State<'_, Bridge>) -> CmdResult<()> {
    Ok(bridge.client()?.volume_up().await?)
}

#[tauri::command]
pub async fn volume_down(bridge: State<'_, Bridge>) -> CmdResult<()> {
    Ok(bridge.client()?.volume_down().await?)
}

#[tauri::command]
pub async fn set_mute(bridge: State<'_, Bridge>, muted: bool) -> CmdResult<()> {
    Ok(bridge.client()?.set_mute(muted).await?)
}

#[tauri::command]
pub async fn channel_up(bridge: State<'_, Bridge>) -> CmdResult<()> {
    Ok(bridge.client()?.channel_up().await?)
}

#[tauri::command]
pub async fn channel_down(bridge: State<'_, Bridge>) -> CmdResult<()> {
    Ok(bridge.client()?.channel_down().await?)
}

#[tauri::command]
pub async fn list_apps(bridge: State<'_, Bridge>) -> CmdResult<Vec<TvApp>> {
    Ok(bridge.client()?.list_apps().await?)
}

#[tauri::command]
pub async fn launch_app(bridge: State<'_, Bridge>, id: String) -> CmdResult<()> {
    Ok(bridge.client()?.launch_app(&id).await?)
}

/// Channels by number. When the TV drops the socket while answering, the
/// list is empty and the session reconnects at once.
#[tauri::command]
pub async fn list_channels(bridge: State<'_, Bridge>) -> CmdResult<Vec<Channel>> {
    let session = bridge.session()?;
    let list = session.client()?.list_channels().await?;
    if list.connection_lost {
        session.resume();
    }
    Ok(list.channels)
}

#[tauri::command]
pub async fn open_channel(bridge: State<'_, Bridge>, id: String) -> CmdResult<()> {
    Ok(bridge.client()?.open_channel(&id).await?)
}

#[tauri::command]
pub async fn list_inputs(bridge: State<'_, Bridge>) -> CmdResult<Vec<TvInput>> {
    Ok(bridge.client()?.list_inputs().await?)
}

#[tauri::command]
pub async fn switch_input(bridge: State<'_, Bridge>, id: String) -> CmdResult<()> {
    Ok(bridge.client()?.switch_input(&id).await?)
}

#[tauri::command]
pub async fn power_off(bridge: State<'_, Bridge>) -> CmdResult<()> {
    let session = bridge.session()?;
    Ok(session.power_off().await?)
}

#[tauri::command]
pub async fn type_text(bridge: State<'_, Bridge>, text: String) -> CmdResult<()> {
    Ok(bridge.client()?.type_text(&text).await?)
}

#[tauri::command]
pub async fn delete_text(bridge: State<'_, Bridge>, count: u32) -> CmdResult<()> {
    Ok(bridge.client()?.delete_text(count).await?)
}

#[tauri::command]
pub async fn submit_text(bridge: State<'_, Bridge>) -> CmdResult<()> {
    Ok(bridge.client()?.submit_text().await?)
}

#[tauri::command]
pub async fn text_focus(bridge: State<'_, Bridge>) -> CmdResult<Option<bool>> {
    bridge.text_focus().await
}

/// Sends Wake-on-LAN; the session reports `waking` and then `connected`
/// (saved as a proven wake), `unreachable` or, for a TV still in standby, `off`.
#[tauri::command]
pub async fn power_on(bridge: State<'_, Bridge>) -> CmdResult<()> {
    let session = bridge.session()?;
    Ok(session.wake().await?)
}

#[tauri::command]
pub fn cancel_wake(bridge: State<'_, Bridge>) {
    if let Ok(session) = bridge.session() {
        session.cancel_wake();
    }
}

/// Not in `contract/`: only the Tauri adapter uses it, inside `subscribe`.
#[tauri::command]
pub fn current(bridge: State<'_, Bridge>) -> Value {
    bridge.current()
}

#[tauri::command]
pub fn info(bridge: State<'_, Bridge>) -> Option<TvInfo> {
    bridge.info()
}

#[tauri::command]
pub fn load_favorites(bridge: State<'_, Bridge>) -> Option<Vec<Favorite>> {
    bridge.load_favorites()
}

#[tauri::command]
pub fn save_favorites(bridge: State<'_, Bridge>, favorites: Vec<Favorite>) -> CmdResult<()> {
    bridge.save_favorites(favorites)
}

#[tauri::command]
pub fn resume(bridge: State<'_, Bridge>) {
    if let Ok(session) = bridge.session() {
        session.resume();
    }
}
