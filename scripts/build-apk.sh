#!/usr/bin/env bash
# Build di rilascio firmata dell'APK Android, solo arm64.
#
# Uso: bash scripts/build-apk.sh [--dry-run]
#   --dry-run  stampa il comando di build senza eseguirlo
#
# La firma non è facoltativa: serve src-tauri/gen/android/keystore.properties
# (fuori da git) con storeFile, password, keyAlias e keyPassword.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

dry_run=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=1 ;;
    -h|--help)
      echo "Uso: bash scripts/build-apk.sh [--dry-run]"
      exit 0
      ;;
    *)
      echo "Argomento sconosciuto: $arg" >&2
      exit 2
      ;;
  esac
done

keystore_props="src-tauri/gen/android/keystore.properties"
if [[ ! -f "$keystore_props" ]]; then
  echo "Errore: manca $keystore_props, la build di rilascio va firmata." >&2
  echo "Crealo (fuori da git) con storeFile, password, keyAlias e keyPassword." >&2
  exit 1
fi

cmd=(npx tauri android build --apk --target aarch64)

echo "Build di rilascio (arm64): ${cmd[*]}"
if [[ "$dry_run" -eq 1 ]]; then
  exit 0
fi

"${cmd[@]}"
echo "APK: src-tauri/gen/android/app/build/outputs/apk/"
