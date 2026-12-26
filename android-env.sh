# Usage: . ./android-env.sh   (sets the variables needed by `tauri android`)
export JAVA_HOME="${JAVA_HOME_21:-/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export NDK_HOME="$ANDROID_HOME/ndk/28.2.13676358"
export PATH="/opt/homebrew/opt/rustup/bin:$ANDROID_HOME/platform-tools:$PATH"
