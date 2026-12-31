# Telecomando

An Android remote for LG webOS TVs that works over your home network. No account and no cloud: the phone talks straight to the TV.

![Finding a TV, the remote, the apps and the channels](docs/screenshots/app.jpg)

*The screens show the simulated TV used in development.*

## What it does

- **Finds the TV on the network,** or takes its IP address. You accept the pairing on the TV once.
- **Remote keys:** arrows, OK, back, home, volume, mute, channels and numbers.
- **Apps, channels and inputs,** read from the TV, with a search for channels.
- **Favourites** above the keys: apps and inputs, in the order you choose.
- **Turns the TV on and off.** Switching it on uses Wake-on-LAN, so the option must be enabled on the TV.
- **Types on the TV** in fields that use the system keyboard.

The interface is in Italian.

## Status

A personal project, version 0.1.3, for Android 8 or later on arm64. There is no published build. LG does not document this protocol for other apps, so some features may not work on every model. What is known about it is in [docs/protocollo-webos.md](docs/protocollo-webos.md) (in Italian).

## Try it without a TV

You need Node 22 or later.

```bash
npm install
npm run dev
```

This opens the app in the browser at `http://localhost:1420` with a simulated TV.

## Build the APK

You need Rust, JDK 21, the Android SDK and NDK, and your own signing key in `src-tauri/gen/android/keystore.properties`, which git ignores.

```bash
. ./android-env.sh
bash scripts/build-apk.sh
```

The paths in `android-env.sh` are for a Mac with Homebrew.

## Checks

```bash
npm run typecheck
npm test
npm run e2e
cargo test --workspace
```

## How it is made

Tauri 2, with React and TypeScript for the interface and Rust for the connection to the TV.

| Path | Contents |
| --- | --- |
| `src/` | Interface, and the simulated TV |
| `src-tauri/` | Tauri app and Android project |
| `crates/webos/` | The webOS client |
| `crates/webos-sim/` | A TV simulator for the tests |
| `contract/` | Commands and events shared by the two sides |

The protocol work builds on two open clients, [aiowebostv](https://github.com/home-assistant-libs/aiowebostv) and [lgtv2](https://github.com/hobbyquaker/lgtv2).

## License

[MIT](LICENSE).

This project is not affiliated with LG Electronics. Product names and logos belong to their owners.
