//! Types shared with the UI. Their JSON form is fixed by the files in
//! `contract/` and mirrored by `src/tv/contract.ts`.

use serde::{Deserialize, Serialize};

/// Where the link with the TV stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionState {
    Unpaired,
    Searching,
    AwaitingConfirmation,
    Refused,
    Connecting,
    Connected,
    Reconnecting,
    Off,
    Waking,
    Unreachable,
}

/// A TV found on the network or the paired one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TvInfo {
    pub name: String,
    pub address: String,
    pub model: Option<String>,
    pub mac: Option<String>,
    /// Wake-on-LAN has already switched this TV on at least once.
    pub wake_proven: bool,
}

/// An app installed on the TV; the icon is a data URL.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TvApp {
    pub id: String,
    pub title: String,
    pub icon: Option<String>,
}

/// A TV channel; the number is a string, as the TV reports it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Channel {
    pub id: String,
    pub number: String,
    pub name: String,
}

/// An external input (HDMI and the like).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TvInput {
    pub id: String,
    pub label: String,
    pub device: Option<String>,
    pub active: bool,
}

/// Volume (absent when the TV does not report it) and mute.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AudioState {
    pub volume: Option<u32>,
    pub muted: bool,
}

/// What a favorite points to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FavoriteKind {
    App,
    Channel,
    Input,
}

/// A favorite, stored with enough data to show it while the TV is off.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Favorite {
    pub kind: FavoriteKind,
    pub id: String,
    pub title: String,
    /// Channel number, for channels only.
    pub number: Option<String>,
    /// Icon as a data URL, for apps only.
    pub icon: Option<String>,
}

/// An error returned to the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TvError {
    pub code: String,
    pub message: String,
}

/// A remote control key.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Key {
    #[serde(rename = "UP")]
    Up,
    #[serde(rename = "DOWN")]
    Down,
    #[serde(rename = "LEFT")]
    Left,
    #[serde(rename = "RIGHT")]
    Right,
    #[serde(rename = "ENTER")]
    Enter,
    #[serde(rename = "BACK")]
    Back,
    #[serde(rename = "HOME")]
    Home,
    #[serde(rename = "MENU")]
    Menu,
    #[serde(rename = "0")]
    Digit0,
    #[serde(rename = "1")]
    Digit1,
    #[serde(rename = "2")]
    Digit2,
    #[serde(rename = "3")]
    Digit3,
    #[serde(rename = "4")]
    Digit4,
    #[serde(rename = "5")]
    Digit5,
    #[serde(rename = "6")]
    Digit6,
    #[serde(rename = "7")]
    Digit7,
    #[serde(rename = "8")]
    Digit8,
    #[serde(rename = "9")]
    Digit9,
}
