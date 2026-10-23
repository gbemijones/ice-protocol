#!/bin/sh
# One-time: create a self-signed code-signing certificate in a private keychain
# (.signing/, git-ignored). macOS ties mic/screen permissions to the signing
# certificate, so every rebuild keeps them. Touches no system trust settings and
# leaves your login keychain alone.
set -eu
cd "$(dirname "$0")/.."
DIR=.signing
KC="$PWD/$DIR/ice.keychain-db"
[ -f "$KC" ] && { echo "Already set up: $KC"; exit 0; }
mkdir -p "$DIR" && chmod 700 "$DIR"
PASS=$(openssl rand -hex 16)
printf %s "$PASS" > "$DIR/password" && chmod 600 "$DIR/password"

cat > "$DIR/cert.cnf" <<CNF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = Ice Protocol Local Signing
[ext]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
CNF
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -config "$DIR/cert.cnf" \
  -keyout "$DIR/key.pem" -out "$DIR/cert.pem" 2>/dev/null
openssl pkcs12 -export -inkey "$DIR/key.pem" -in "$DIR/cert.pem" -out "$DIR/cert.p12" -passout "pass:$PASS"
rm "$DIR/key.pem"

# Remember the user's keychain search list; create-keychain may add to it.
SEARCH=$(security list-keychains -d user | tr -d '"')
security create-keychain -p "$PASS" "$KC"
security set-keychain-settings "$KC"            # no auto-lock timeout
security unlock-keychain -p "$PASS" "$KC"
security import "$DIR/cert.p12" -k "$KC" -P "$PASS" -T /usr/bin/codesign >/dev/null
security set-key-partition-list -S apple-tool:,apple: -s -k "$PASS" "$KC" >/dev/null
# shellcheck disable=SC2086
security list-keychains -d user -s $SEARCH     # restore the original search list

echo "Signing identity ready: $(openssl x509 -in "$DIR/cert.pem" -noout -fingerprint -sha1 | cut -d= -f2 | tr -d :)"
