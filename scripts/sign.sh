#!/bin/sh
# Sign the packaged app with the local certificate from setup-signing.sh.
set -eu
cd "$(dirname "$0")/.."
APP="dist/mac/The Ice Protocol.app"
KC="$PWD/.signing/ice.keychain-db"
[ -f "$KC" ] || { echo "Run scripts/setup-signing.sh first"; exit 1; }
HASH=$(openssl x509 -in .signing/cert.pem -noout -fingerprint -sha1 | cut -d= -f2 | tr -d :)
security unlock-keychain -p "$(cat .signing/password)" "$KC"
# codesign only looks in keychains on the search list: add ours for this run, then restore.
SEARCH=$(security list-keychains -d user | tr -d '"')
# shellcheck disable=SC2086
trap 'security list-keychains -d user -s $SEARCH' EXIT
# shellcheck disable=SC2086
security list-keychains -d user -s $SEARCH "$KC"
codesign --force --deep --sign "$HASH" --keychain "$KC" "$APP"
codesign --verify --deep --strict "$APP"
codesign -d -r- "$APP" 2>&1 | grep designated
