//! Remote control commands: keys, volume, channels, apps, inputs, text, power.

use serde_json::{json, Value};

use crate::connection::{Client, Error, Subscription};
use crate::model::{AudioState, Key};

const VOLUME_URI: &str = "audio/getVolume";
const POWER_URI: &str = "com.webos.service.tvpower/power/getPowerState";
const KEYBOARD_URI: &str = "com.webos.service.ime/registerRemoteKeyboard";

impl Key {
    /// Name of the button on the pointer socket.
    pub fn name(self) -> &'static str {
        match self {
            Key::Up => "UP",
            Key::Down => "DOWN",
            Key::Left => "LEFT",
            Key::Right => "RIGHT",
            Key::Enter => "ENTER",
            Key::Back => "BACK",
            Key::Home => "HOME",
            Key::Menu => "MENU",
            Key::Digit0 => "0",
            Key::Digit1 => "1",
            Key::Digit2 => "2",
            Key::Digit3 => "3",
            Key::Digit4 => "4",
            Key::Digit5 => "5",
            Key::Digit6 => "6",
            Key::Digit7 => "7",
            Key::Digit8 => "8",
            Key::Digit9 => "9",
        }
    }
}

/// Reads volume and mute from either reply format seen on real TVs:
/// `{"volumeStatus":{"volume":10,"muteStatus":false}}` or `{"volume":10,"muted":false}`.
/// A volume the TV does not report (absent or negative) is `None`.
pub fn parse_audio(payload: &Value) -> AudioState {
    let status = payload.get("volumeStatus").unwrap_or(payload);
    let volume = status["volume"]
        .as_u64()
        .and_then(|v| u32::try_from(v).ok());
    let muted = ["muteStatus", "muted", "mute"]
        .iter()
        .find_map(|field| status[field].as_bool())
        .unwrap_or(false);
    AudioState { volume, muted }
}

/// Whether the TV is really on. A TV with a quick start answers on the network
/// even in standby: the open socket alone says nothing.
/// `{"state":"Active","processing":"Request Power Off"}` is already going off;
/// a state never seen counts as on.
pub fn parse_power(payload: &Value) -> bool {
    let field = |name: &str| payload[name].as_str().unwrap_or_default().to_lowercase();
    let is_off = |text: &str| {
        ["standby", "suspend", "power off"]
            .iter()
            .any(|off| text.contains(off))
    };
    !is_off(&field("state")) && !is_off(&field("processing"))
}

/// Power changes notified by the TV.
pub struct PowerWatch {
    subscription: Subscription,
}

impl PowerWatch {
    /// `true` when on: the current state first, then one per change.
    pub async fn next(&mut self) -> Result<bool, Error> {
        let payload = self.subscription.next().await?;
        Ok(parse_power(&payload))
    }
}

/// Text fields opened and closed on the TV with the keyboard of the system.
pub struct KeyboardWatch {
    subscription: Subscription,
}

impl KeyboardWatch {
    /// `true` when a field takes the text: the current state first.
    /// `None` when the TV does not say.
    pub async fn next(&mut self) -> Result<Option<bool>, Error> {
        let payload = self.subscription.next().await?;
        Ok(payload["currentWidget"]["focus"]
            .as_bool()
            .or_else(|| payload["focusChanged"].as_bool()))
    }
}

/// Volume and mute changes notified by the TV.
pub struct AudioWatch {
    subscription: Subscription,
}

impl AudioWatch {
    /// Next state: the current one first, then one per change.
    pub async fn next(&mut self) -> Result<AudioState, Error> {
        let payload = self.subscription.next().await?;
        Ok(parse_audio(&payload))
    }
}

impl Client {
    async fn command(&self, uri: &str, payload: Value) -> Result<(), Error> {
        self.request(uri, payload).await.map(|_| ())
    }

    /// Sends a remote key on the pointer socket.
    pub async fn key(&self, key: Key) -> Result<(), Error> {
        self.send_button(key.name()).await
    }

    pub async fn volume_up(&self) -> Result<(), Error> {
        self.command("audio/volumeUp", json!({})).await
    }

    pub async fn volume_down(&self) -> Result<(), Error> {
        self.command("audio/volumeDown", json!({})).await
    }

    pub async fn set_mute(&self, mute: bool) -> Result<(), Error> {
        self.command("audio/setMute", json!({ "mute": mute })).await
    }

    pub async fn channel_up(&self) -> Result<(), Error> {
        self.command("tv/channelUp", json!({})).await
    }

    pub async fn channel_down(&self) -> Result<(), Error> {
        self.command("tv/channelDown", json!({})).await
    }

    /// Opens an app by the id listed by the TV.
    pub async fn launch_app(&self, id: &str) -> Result<(), Error> {
        self.command("system.launcher/launch", json!({ "id": id }))
            .await
    }

    /// Opens a channel by the `channelId` listed by the TV.
    pub async fn open_channel(&self, id: &str) -> Result<(), Error> {
        self.command("tv/openChannel", json!({ "channelId": id }))
            .await
    }

    /// Switches to an input by the id listed by the TV.
    pub async fn switch_input(&self, id: &str) -> Result<(), Error> {
        self.command("tv/switchInput", json!({ "inputId": id }))
            .await
    }

    /// Turns the TV off. The TV often shuts down before answering, or drops
    /// the socket: a missing reply counts as success, an error does not.
    pub async fn power_off(&self) -> Result<(), Error> {
        match self.command("system/turnOff", json!({})).await {
            Ok(()) | Err(Error::Timeout) | Err(Error::Closed) => Ok(()),
            Err(error) => Err(error),
        }
    }

    /// Whether the TV is on now (see [`parse_power`]).
    pub async fn is_on(&self) -> Result<bool, Error> {
        let payload = self.request(POWER_URI, json!({})).await?;
        Ok(parse_power(&payload))
    }

    /// Follows the power state.
    pub fn watch_power(&self) -> Result<PowerWatch, Error> {
        let subscription = self.subscribe(POWER_URI, json!({}))?;
        Ok(PowerWatch { subscription })
    }

    /// Adds text at the cursor of the field open on the TV. Only fields that
    /// use the keyboard of the system take it.
    pub async fn type_text(&self, text: &str) -> Result<(), Error> {
        self.command(
            "com.webos.service.ime/insertText",
            json!({ "text": text, "replace": 0 }),
        )
        .await
    }

    /// Deletes this many characters before the cursor.
    pub async fn delete_text(&self, count: u32) -> Result<(), Error> {
        self.command(
            "com.webos.service.ime/deleteCharacters",
            json!({ "count": count }),
        )
        .await
    }

    /// Enter of the keyboard: starts the search, confirms the field.
    pub async fn submit_text(&self) -> Result<(), Error> {
        self.command("com.webos.service.ime/sendEnterKey", json!({}))
            .await
    }

    /// Follows the text fields opened on the TV.
    pub fn watch_keyboard(&self) -> Result<KeyboardWatch, Error> {
        let subscription = self.subscribe(KEYBOARD_URI, json!({}))?;
        Ok(KeyboardWatch { subscription })
    }

    /// Volume and mute now.
    pub async fn audio(&self) -> Result<AudioState, Error> {
        let payload = self.request(VOLUME_URI, json!({})).await?;
        Ok(parse_audio(&payload))
    }

    /// Follows volume and mute changes made on the TV.
    pub fn watch_audio(&self) -> Result<AudioWatch, Error> {
        let subscription = self.subscribe(VOLUME_URI, json!({}))?;
        Ok(AudioWatch { subscription })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_names_match_the_contract() {
        for key in [Key::Up, Key::Home, Key::Menu, Key::Digit0, Key::Digit9] {
            let json = serde_json::to_value(key).expect("serialize");
            assert_eq!(json, key.name());
        }
    }

    #[test]
    fn standby_is_off() {
        for (state, processing, on) in [
            ("Active", None, true),
            ("Screen Saver", None, true),
            ("Screen Off", None, true),
            ("Active", Some("Request Power Off"), false),
            ("Active", Some("Request Suspend"), false),
            ("Active Standby", None, false),
            ("Suspend", None, false),
            ("Power Off", None, false),
        ] {
            let mut payload = json!({ "returnValue": true, "state": state });
            if let Some(processing) = processing {
                payload["processing"] = json!(processing);
            }
            assert_eq!(parse_power(&payload), on, "{payload}");
        }
        assert!(parse_power(&json!({ "returnValue": true })));
    }

    #[test]
    fn negative_volume_is_unknown() {
        let state = parse_audio(&json!({ "volume": -1, "muted": true }));
        assert_eq!(
            state,
            AudioState {
                volume: None,
                muted: true
            }
        );
    }
}
