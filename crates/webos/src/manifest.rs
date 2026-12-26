//! Manifest sent with `register`, from `pairing.json` of `hobbyquaker/lgtv2` (MIT).

use serde_json::{json, Value};

const SIGNATURE: &str = "eyJhbGdvcml0aG0iOiJSU0EtU0hBMjU2Iiwia2V5SWQiOiJ0ZXN0LXNpZ25pbmctY2VydCIsInNpZ25hdHVyZVZlcnNpb24iOjF9.hrVRgjCwXVvE2OOSpDZ58hR+59aFNwYDyjQgKk3auukd7pcegmE2CzPCa0bJ0ZsRAcKkCTJrWo5iDzNhMBWRyaMOv5zWSrthlf7G128qvIlpMT0YNY+n/FaOHE73uLrS/g7swl3/qH/BGFG2Hu4RlL48eb3lLKqTt2xKHdCs6Cd4RMfJPYnzgvI4BNrFUKsjkcu+WD4OO2A27Pq1n50cMchmcaXadJhGrOqH5YmHdOCj5NSHzJYrsW0HPlpuAx/ECMeIZYDh6RMqaFM2DXzdKX9NmmyqzJ3o/0lkk/N97gfVRLW5hA29yeAwaCViZNCP8iC9aO0q9fQojoa7NQnAtw==";

const SIGNED_PERMISSIONS: [&str; 16] = [
    "TEST_SECURE",
    "CONTROL_INPUT_TEXT",
    "CONTROL_MOUSE_AND_KEYBOARD",
    "READ_INSTALLED_APPS",
    "READ_LGE_SDX",
    "READ_NOTIFICATIONS",
    "SEARCH",
    "WRITE_SETTINGS",
    "WRITE_NOTIFICATION_ALERT",
    "CONTROL_POWER",
    "READ_CURRENT_CHANNEL",
    "READ_RUNNING_APPS",
    "READ_UPDATE_INFO",
    "UPDATE_FROM_REMOTE_APP",
    "READ_LGE_TV_INPUT_EVENTS",
    "READ_TV_CURRENT_TIME",
];

const PERMISSIONS: [&str; 22] = [
    "LAUNCH",
    "LAUNCH_WEBAPP",
    "APP_TO_APP",
    "CLOSE",
    "TEST_OPEN",
    "TEST_PROTECTED",
    "CONTROL_AUDIO",
    "CONTROL_DISPLAY",
    "CONTROL_INPUT_JOYSTICK",
    "CONTROL_INPUT_MEDIA_RECORDING",
    "CONTROL_INPUT_MEDIA_PLAYBACK",
    "CONTROL_INPUT_TV",
    "CONTROL_POWER",
    "READ_APP_STATUS",
    "READ_CURRENT_CHANNEL",
    "READ_INPUT_DEVICE_LIST",
    "READ_NETWORK_STATE",
    "READ_RUNNING_APPS",
    "READ_TV_CHANNEL_LIST",
    "WRITE_NOTIFICATION_TOAST",
    "READ_POWER_STATE",
    "READ_COUNTRY_INFO",
];

/// The manifest with its signature (`signed` and `signatures`).
pub fn signed() -> Value {
    json!({
        "manifestVersion": 1,
        "appVersion": "1.1",
        "signed": {
            "created": "20140509",
            "appId": "com.lge.test",
            "vendorId": "com.lge",
            "localizedAppNames": {
                "": "LG Remote App",
                "ko-KR": "리모컨 앱",
                "zxx-XX": "ЛГ Rэмotэ AПП",
            },
            "localizedVendorNames": { "": "LG Electronics" },
            "permissions": SIGNED_PERMISSIONS,
            "serial": "2f930e2d2cfe083771f68e4fe7bb07",
        },
        "permissions": PERMISSIONS,
        "signatures": [{ "signatureVersion": 1, "signature": SIGNATURE }],
    })
}

/// The same manifest without `signed` and `signatures`, their permissions
/// merged into the top-level ones.
pub fn unsigned() -> Value {
    let mut permissions: Vec<&str> = PERMISSIONS.to_vec();
    for p in SIGNED_PERMISSIONS {
        if !permissions.contains(&p) {
            permissions.push(p);
        }
    }
    json!({
        "manifestVersion": 1,
        "appVersion": "1.1",
        "permissions": permissions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsigned_manifest_keeps_every_permission() {
        let signed = signed();
        let unsigned = unsigned();
        assert!(unsigned.get("signed").is_none());
        assert!(unsigned.get("signatures").is_none());
        let all: Vec<&str> = unsigned["permissions"]
            .as_array()
            .expect("permissions")
            .iter()
            .filter_map(Value::as_str)
            .collect();
        for list in [&signed["permissions"], &signed["signed"]["permissions"]] {
            for p in list.as_array().expect("permissions") {
                assert!(all.contains(&p.as_str().expect("string")), "{p} missing");
            }
        }
    }
}
