//! Lists and details read from the TV: apps with their icons, channels,
//! inputs, model and MAC addresses. A missing field never fails a list.

use std::cmp::Ordering;

use futures_util::stream::{self, StreamExt};
use serde_json::{json, Value};
use tokio::time::timeout;

use crate::connection::{Client, Error};
use crate::icon;
use crate::model::{Channel, TvApp, TvInput};

const LAUNCH_POINTS: &str = "ssap://com.webos.applicationManager/listLaunchPoints";
const FOREGROUND_APP: &str = "ssap://com.webos.applicationManager/getForegroundAppInfo";
const CHANNEL_LIST: &str = "ssap://tv/getChannelList";
const INPUT_LIST: &str = "ssap://tv/getExternalInputList";
const SYSTEM_INFO: &str = "ssap://system/getSystemInfo";
const NETWORK_INFO: &str = "ssap://com.webos.service.connectionmanager/getinfo";

/// Icons downloaded at the same time.
const ICONS_AT_ONCE: usize = 4;

/// Channels read from the TV.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ChannelList {
    /// Sorted by channel number.
    pub channels: Vec<Channel>,
    /// The TV closed the socket while answering (webOS 6 without tuned
    /// channels does so): the list is empty and the caller must reconnect.
    pub connection_lost: bool,
}

/// Model and MAC addresses of the TV; what the TV does not report is `None`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TvDetails {
    pub model: Option<String>,
    pub wired_mac: Option<String>,
    pub wifi_mac: Option<String>,
}

impl TvDetails {
    /// The known MACs, wired first (targets of Wake-on-LAN).
    pub fn macs(&self) -> Vec<String> {
        [&self.wired_mac, &self.wifi_mac]
            .into_iter()
            .flatten()
            .cloned()
            .collect()
    }
}

/// A non-empty string field.
fn text(value: &Value) -> Option<String> {
    match value {
        Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_owned()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn items<'a>(payload: &'a Value, key: &str) -> &'a [Value] {
    payload[key].as_array().map_or(&[], Vec::as_slice)
}

/// Keeps only the errors of the socket: an error answer means "not reported".
fn reported(result: Result<Value, Error>) -> Result<Value, Error> {
    match result {
        Err(Error::Tv(_)) | Err(Error::Protocol(_)) => Ok(Value::Null),
        other => other,
    }
}

/// Numeric parts of a channel number ("5-1" → [5, 1]); empty when absent.
fn number_key(number: &str) -> Vec<u64> {
    number
        .split(|c: char| !c.is_ascii_digit())
        .filter(|part| !part.is_empty())
        .map(|part| part.parse().unwrap_or(u64::MAX))
        .collect()
}

fn by_number(a: &Channel, b: &Channel) -> Ordering {
    let (ka, kb) = (number_key(&a.number), number_key(&b.number));
    // Channels without a number go last.
    ka.is_empty()
        .cmp(&kb.is_empty())
        .then_with(|| ka.cmp(&kb))
        .then_with(|| a.number.cmp(&b.number))
        .then_with(|| a.name.cmp(&b.name))
}

impl Client {
    /// Installed apps, in the TV's order, each with its icon when it can be
    /// downloaded from the TV (see [`crate::MAX_ICON_BYTES`]).
    pub async fn list_apps(&self) -> Result<Vec<TvApp>, Error> {
        let payload = self.request(LAUNCH_POINTS, json!({})).await?;
        let points: Vec<(TvApp, Option<String>)> = items(&payload, "launchPoints")
            .iter()
            .filter_map(|point| {
                let id = text(&point["id"])?;
                let title = text(&point["title"]).unwrap_or_else(|| id.clone());
                let app = TvApp {
                    id,
                    title,
                    icon: None,
                };
                Some((app, text(&point["icon"])))
            })
            .collect();
        let limit = self.request_timeout();
        let apps = stream::iter(points)
            .map(|(mut app, url)| async move {
                if let Some(url) = url {
                    app.icon = timeout(limit, icon::fetch(self.peer(), &url))
                        .await
                        .ok()
                        .flatten();
                }
                app
            })
            .buffered(ICONS_AT_ONCE)
            .collect()
            .await;
        Ok(apps)
    }

    /// Channels sorted by number. A socket closed by the TV during the
    /// reading yields an empty list with `connection_lost` set.
    pub async fn list_channels(&self) -> Result<ChannelList, Error> {
        let payload = match self.request(CHANNEL_LIST, json!({})).await {
            Ok(payload) => payload,
            Err(Error::Closed) => {
                return Ok(ChannelList {
                    channels: Vec::new(),
                    connection_lost: true,
                })
            }
            Err(error) => return Err(error),
        };
        let mut channels: Vec<Channel> = items(&payload, "channelList")
            .iter()
            .filter_map(|item| {
                let id = text(&item["channelId"])?;
                let number = text(&item["channelNumber"]).unwrap_or_default();
                let name = text(&item["channelName"]).unwrap_or_else(|| {
                    if number.is_empty() {
                        id.clone()
                    } else {
                        number.clone()
                    }
                });
                Some(Channel { id, number, name })
            })
            .collect();
        channels.sort_by(by_number);
        Ok(ChannelList {
            channels,
            connection_lost: false,
        })
    }

    /// External inputs; the one whose app is in the foreground is `active`.
    pub async fn list_inputs(&self) -> Result<Vec<TvInput>, Error> {
        let (list, foreground) = tokio::join!(
            self.request(INPUT_LIST, json!({})),
            self.request(FOREGROUND_APP, json!({})),
        );
        let list = list?;
        let foreground = reported(foreground)?;
        let foreground = text(&foreground["appId"]);
        let inputs = items(&list, "devices")
            .iter()
            .filter_map(|device| {
                let id = text(&device["id"])?;
                let label = text(&device["label"]).unwrap_or_else(|| id.clone());
                let app = text(&device["appId"]);
                let active = app.is_some() && app == foreground;
                Some(TvInput {
                    id,
                    label,
                    device: text(&device["deviceName"]),
                    active,
                })
            })
            .collect();
        Ok(inputs)
    }

    /// Model and MACs. Data the TV does not report (or answers with an
    /// error) is `None`; only a lost socket or a timeout is an error.
    pub async fn details(&self) -> Result<TvDetails, Error> {
        let (system, network) = tokio::join!(
            self.request(SYSTEM_INFO, json!({})),
            self.request(NETWORK_INFO, json!({})),
        );
        let system = reported(system)?;
        let network = reported(network)?;
        Ok(TvDetails {
            model: text(&system["modelName"]),
            wired_mac: text(&network["wiredInfo"]["macAddress"]),
            wifi_mac: text(&network["wifiInfo"]["macAddress"]),
        })
    }
}
