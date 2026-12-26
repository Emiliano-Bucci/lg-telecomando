//! The JSON files in `contract/` are shared with the UI: Rust must read and
//! write them back unchanged.

use std::collections::BTreeSet;
use std::path::PathBuf;

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;
use webos::model::{
    AudioState, Channel, ConnectionState, Favorite, Key, TvApp, TvError, TvInfo, TvInput,
};

const STATES: [&str; 10] = [
    "unpaired",
    "searching",
    "awaiting_confirmation",
    "refused",
    "connecting",
    "connected",
    "reconnecting",
    "off",
    "waking",
    "unreachable",
];

const KEYS: [&str; 18] = [
    "UP", "DOWN", "LEFT", "RIGHT", "ENTER", "BACK", "HOME", "MENU", "0", "1", "2", "3", "4", "5",
    "6", "7", "8", "9",
];

const METHODS: [&str; 27] = [
    "discover",
    "pairWith",
    "cancelPairing",
    "forget",
    "key",
    "volumeUp",
    "volumeDown",
    "setMute",
    "channelUp",
    "channelDown",
    "listApps",
    "launchApp",
    "listChannels",
    "openChannel",
    "listInputs",
    "switchInput",
    "typeText",
    "deleteText",
    "submitText",
    "textFocus",
    "powerOff",
    "powerOn",
    "cancelWake",
    "info",
    "loadFavorites",
    "saveFavorites",
    "resume",
];

fn read(name: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../contract")
        .join(name);
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("invalid JSON in {name}: {e}"))
}

fn round_trip<T: DeserializeOwned + Serialize>(what: &str, value: &Value) {
    let parsed: T = serde_json::from_value(value.clone())
        .unwrap_or_else(|e| panic!("{what}: Rust cannot read {value}: {e}"));
    let written = serde_json::to_value(&parsed).expect("serialize");
    assert_eq!(&written, value, "{what}: Rust wrote a different JSON");
}

fn examples<'a>(types: &'a Value, name: &str) -> &'a [Value] {
    let list = types[name]
        .as_array()
        .unwrap_or_else(|| panic!("types.json has no examples for {name}"));
    assert!(!list.is_empty(), "types.json has no examples for {name}");
    list
}

fn round_trip_all<T: DeserializeOwned + Serialize>(types: &Value, name: &str) {
    for value in examples(types, name) {
        round_trip::<T>(name, value);
    }
}

fn strings(list: &[Value]) -> BTreeSet<&str> {
    list.iter().filter_map(Value::as_str).collect()
}

#[test]
fn contract_fixtures_round_trip_in_rust() {
    // types.json: at least one example per type, every state and every key.
    let types = read("types.json");
    round_trip_all::<ConnectionState>(&types, "ConnectionState");
    round_trip_all::<TvInfo>(&types, "TvInfo");
    round_trip_all::<TvApp>(&types, "TvApp");
    round_trip_all::<Channel>(&types, "Channel");
    round_trip_all::<TvInput>(&types, "TvInput");
    round_trip_all::<AudioState>(&types, "AudioState");
    round_trip_all::<Favorite>(&types, "Favorite");
    round_trip_all::<TvError>(&types, "TvError");
    round_trip_all::<Key>(&types, "Key");
    assert_eq!(
        strings(examples(&types, "ConnectionState")),
        STATES.into_iter().collect(),
        "every connection state needs an example"
    );
    assert_eq!(
        strings(examples(&types, "Key")),
        KEYS.into_iter().collect(),
        "every key needs an example"
    );
    let kinds: BTreeSet<&str> = examples(&types, "Favorite")
        .iter()
        .filter_map(|f| f["kind"].as_str())
        .collect();
    assert_eq!(kinds, ["app", "channel", "input"].into_iter().collect());

    // Unknown values are refused, not silently accepted.
    assert!(serde_json::from_value::<ConnectionState>(Value::from("sleeping")).is_err());
    assert!(serde_json::from_value::<Key>(Value::from("POWER")).is_err());

    // commands.json: one entry per TvApi method, with a Tauri command name.
    let commands = read("commands.json");
    let commands = commands.as_object().expect("commands.json is an object");
    let methods: BTreeSet<&str> = commands.keys().map(String::as_str).collect();
    assert_eq!(methods, METHODS.into_iter().collect());
    let mut names = BTreeSet::new();
    for (method, entry) in commands {
        let name = entry["command"]
            .as_str()
            .unwrap_or_else(|| panic!("{method}: no command name"));
        assert!(names.insert(name), "{method}: command {name} is repeated");
        assert!(
            entry["args"].is_object(),
            "{method}: args must be an object"
        );
        let response = &entry["response"];
        let what = format!("{method} response");
        match method.as_str() {
            "discover" => round_trip::<Vec<TvInfo>>(&what, response),
            "pairWith" => round_trip::<TvInfo>(&what, response),
            "info" => round_trip::<Option<TvInfo>>(&what, response),
            "listApps" => round_trip::<Vec<TvApp>>(&what, response),
            "listChannels" => round_trip::<Vec<Channel>>(&what, response),
            "listInputs" => round_trip::<Vec<TvInput>>(&what, response),
            "loadFavorites" => round_trip::<Option<Vec<Favorite>>>(&what, response),
            "textFocus" => round_trip::<Option<bool>>(&what, response),
            _ => assert!(response.is_null(), "{what} must be null"),
        }
    }
    round_trip::<Key>("key args", &commands["key"]["args"]["key"]);
    round_trip::<Vec<Favorite>>(
        "saveFavorites args",
        &commands["saveFavorites"]["args"]["favorites"],
    );

    // loadFavorites: null means never saved, [] means all removed.
    round_trip::<Option<Vec<Favorite>>>("never saved favorites", &Value::Null);
    round_trip::<Option<Vec<Favorite>>>("no favorites", &Value::Array(vec![]));

    // events.json: state and audio events.
    let events = read("events.json");
    assert!(events["state"]["event"].is_string());
    assert!(events["audio"]["event"].is_string());
    round_trip::<ConnectionState>("state event", &events["state"]["payload"]);
    round_trip::<AudioState>("audio event", &events["audio"]["payload"]);
}
