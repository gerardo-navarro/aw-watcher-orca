#!/bin/sh
# Copies the published aw-client (ActivityWatch's JavaScript client) into vendor/aw-client.
# Orca plugins load no npm packages at runtime; aw-client is one file without dependencies,
# so the plugin ships that file. The tarball is checked against the npm registry's sha512.
#
# Usage: scripts/vendor-aw-client.sh <version>, e.g. scripts/vendor-aw-client.sh 0.4.1
set -eu

version=${1:?usage: $0 <version>}
root=$(cd "$(dirname "$0")/.." && pwd)
target="$root/vendor/aw-client"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

integrity=$(curl -fsSL "https://registry.npmjs.org/aw-client/$version" |
  grep -o '"integrity":"sha512-[^"]*"' | head -n 1 | cut -d '"' -f 4)
[ -n "$integrity" ] || { echo "no sha512 integrity for aw-client@$version" >&2; exit 1; }

curl -fsSL -o "$work/aw-client.tgz" "https://registry.npmjs.org/aw-client/-/aw-client-$version.tgz"
actual="sha512-$(openssl dgst -sha512 -binary "$work/aw-client.tgz" | base64 | tr -d '\n')"
[ "$actual" = "$integrity" ] || { echo "checksum mismatch: $actual != $integrity" >&2; exit 1; }

tar -xzf "$work/aw-client.tgz" -C "$work"
mkdir -p "$target"
cp "$work/package/out/aw-client.js" "$work/package/out/aw-client.d.ts" "$work/package/LICENSE" "$target/"
printf 'aw-client@%s\n%s\n' "$version" "$integrity" > "$target/SOURCE"
echo "vendored aw-client@$version into vendor/aw-client"
