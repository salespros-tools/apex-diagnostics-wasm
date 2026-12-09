#!/usr/bin/env bash
# Collects the release assets of a finished build ($WORK/dist and $WORK/report from build.sh) in
# $WORK/release: the engine files, the bill of materials, the notices, archives of the exact
# GraalVM, labs-openjdk and mx sources (the corresponding source of the GPL parts), this
# repository's source, and SHA256SUMS over all of them. CI and a local release run this same script.
#
# Usage: scripts/release-assets.sh <tag>     (WORK defaults to ./work)
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../pins.env
source "$ROOT/pins.env"
TAG=${1:?usage: release-assets.sh <tag>}
WORK=$(cd "${WORK:-$ROOT/work}" && pwd)
OUT=$WORK/release
rm -rf "${OUT:?}" && mkdir -p "$OUT"

for f in apexdiag.mjs apexdiag.wasm stdlib.json; do cp "$WORK/dist/$f" "$OUT/"; done
for f in bom.json bom.md THIRD_PARTY_NOTICES.txt; do cp "$WORK/report/$f" "$OUT/"; done

# archive <repo> <commit> <dir> <name>: the tree of one commit, from a shallow clone.
archive() {
  if [[ ! -d $3/.git ]]; then
    git init -q "$3"
    git -C "$3" fetch -q --depth 1 "$1" "$2"
  fi
  git -C "$3" archive --format=tar.gz --prefix="$4/" -o "$OUT/source-$4.tar.gz" "$2"
}
mkdir -p "$WORK/sources"
archive "$GRAAL_REPO" "$GRAAL_COMMIT" "$WORK/graal" "$GRAAL_TAG"
archive "$MX_REPO" "$MX_COMMIT" "$WORK/sources/mx" "mx-$MX_TAG"
archive "$LABSJDK_SOURCE_REPO" "$LABSJDK_SOURCE_COMMIT" "$WORK/sources/labs-openjdk" "labs-openjdk-$LABSJDK_SOURCE_TAG"
git -C "$ROOT" archive --format=tar.gz --prefix="apex-diagnostics-wasm-$TAG/" -o "$OUT/source-apex-diagnostics-wasm-$TAG.tar.gz" HEAD

if command -v sha256sum >/dev/null; then SUM=(sha256sum); else SUM=(shasum -a 256); fi
(cd "$OUT" && "${SUM[@]}" -- * > ../SHA256SUMS.tmp) && mv "$WORK/SHA256SUMS.tmp" "$OUT/SHA256SUMS"
ls -l "$OUT"
cat "$OUT/SHA256SUMS"
