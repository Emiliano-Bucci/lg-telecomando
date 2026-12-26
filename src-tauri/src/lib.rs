//! Tauri side of the remote: the commands and events of `contract/`, on top
//! of the `webos` client, with the paired TV and the favorites saved in the
//! app's private folder (see [`store`]).
//!
//! Everything that touches the network or the disk goes through [`Backend`],
//! so tests run the same commands against the simulated TV.

pub mod bridge;
pub mod store;

use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, Runtime};
use webos::model::TvInfo;
use webos::{ConnectOptions, SessionTimings};

pub use bridge::{Bridge, AUDIO_EVENT, STATE_EVENT};

/// Searches the TVs on the network (blocking: run off the async threads).
pub type DiscoverFn = Arc<dyn Fn() -> Result<Vec<TvInfo>, String> + Send + Sync>;
/// Where to connect for an address typed or found: `None` when invalid.
pub type EndpointsFn = Arc<dyn Fn(&str) -> Option<ConnectOptions> + Send + Sync>;
/// Sends Wake-on-LAN to every known MAC of the TV at this address.
pub type WakeAllFn = Arc<dyn Fn(&[String], &str) -> Result<(), String> + Send + Sync>;

/// How the app reaches the network and the disk.
#[derive(Clone)]
pub struct Backend {
    /// Folder of the saved data; `None` is the app's private data folder.
    pub data_dir: Option<PathBuf>,
    pub discover: DiscoverFn,
    pub endpoints: EndpointsFn,
    pub wake: WakeAllFn,
    pub timings: SessionTimings,
}

/// Time the SSDP search waits for answers.
const SEARCH_TIME: Duration = Duration::from_secs(3);

impl Backend {
    /// The real network: SSDP search, `wss://IP:3001` then `ws://IP:3000`,
    /// Wake-on-LAN broadcast.
    pub fn network() -> Backend {
        Backend {
            data_dir: None,
            discover: Arc::new(|| {
                webos::discovery::discover(webos::discovery::SSDP_MULTICAST, SEARCH_TIME)
                    .map(|tvs| {
                        tvs.into_iter()
                            .map(|tv| TvInfo {
                                name: tv.name,
                                address: tv.address.to_string(),
                                model: None,
                                mac: None,
                                wake_proven: false,
                            })
                            .collect()
                    })
                    .map_err(|e| e.to_string())
            }),
            endpoints: Arc::new(|address: &str| {
                address
                    .trim()
                    .parse::<Ipv4Addr>()
                    .ok()
                    .map(ConnectOptions::new)
            }),
            wake: Arc::new(|macs: &[String], address: &str| {
                let macs: Vec<&str> = macs.iter().map(String::as_str).collect();
                let targets = webos::wol::targets(address.trim().parse::<Ipv4Addr>().ok());
                webos::wol::wake_any(&macs, &targets).map_err(|e| e.to_string())
            }),
            timings: SessionTimings::default(),
        }
    }
}

/// Adds the commands, the saved state and the session to a builder.
pub fn with_backend<R: Runtime>(builder: tauri::Builder<R>, backend: Backend) -> tauri::Builder<R> {
    commands(builder).setup(move |app| {
        install(app.handle(), backend)?;
        Ok(())
    })
}

/// Opens the saved data, connects to the saved TV and makes them
/// available to the commands. Called once, when the app starts.
pub fn install<R: Runtime>(app: &AppHandle<R>, backend: Backend) -> tauri::Result<()> {
    let dir = match backend.data_dir.clone() {
        Some(dir) => dir,
        None => app.path().app_data_dir()?,
    };
    let handle = app.clone();
    let emit: bridge::EmitFn = Arc::new(move |event: &str, payload| {
        let _ = handle.emit(event, payload);
    });
    let bridge = Bridge::new(backend, &dir, emit);
    bridge.start_saved();
    app.manage(bridge);
    Ok(())
}

/// Registers the commands of `contract/commands.json`; they need [`install`].
pub fn commands<R: Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.invoke_handler(tauri::generate_handler![
        bridge::discover,
        bridge::pair_with,
        bridge::cancel_pairing,
        bridge::forget,
        bridge::key,
        bridge::volume_up,
        bridge::volume_down,
        bridge::set_mute,
        bridge::channel_up,
        bridge::channel_down,
        bridge::list_apps,
        bridge::launch_app,
        bridge::list_channels,
        bridge::open_channel,
        bridge::list_inputs,
        bridge::switch_input,
        bridge::type_text,
        bridge::delete_text,
        bridge::submit_text,
        bridge::text_focus,
        bridge::power_off,
        bridge::power_on,
        bridge::cancel_wake,
        bridge::current,
        bridge::info,
        bridge::load_favorites,
        bridge::save_favorites,
        bridge::resume,
    ])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    with_backend(tauri::Builder::default(), Backend::network())
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
