#!/usr/bin/env bash
# Builds the engine from pinned sources (pins.env): apexdiag.mjs, apexdiag.wasm and stdlib.json in
# $WORK/dist; the bill of materials and THIRD_PARTY_NOTICES.txt in $WORK/report. Fails when a GPL
# file in the image lacks the Classpath Exception. CI and a local build run this same script.
#
# Usage: scripts/build.sh            (WORK defaults to ./work)
# Needs: bash, git, curl, tar, unzip, Python 3, Node 24+, a C toolchain (Linux: build-essential;
# macOS: Xcode command line tools). Linux x86_64/aarch64 or macOS arm64. About 10 GB disk.
#
# GRAALVM_HOME: a GraalVM home with Web Image built earlier by this script ($WORK/graalvm, plus
# $WORK/graalvm-gen; the CI cache). When it is missing, GraalVM is built from source (the slow step).
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../pins.env
source "$ROOT/pins.env"
WORK=${WORK:-$ROOT/work}
mkdir -p "$WORK"
WORK=$(cd "$WORK" && pwd)
cd "$WORK"

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) JDK_PLATFORM=linux-amd64 BINARYEN_PLATFORM=x86_64-linux ;;
  Linux-aarch64) JDK_PLATFORM=linux-aarch64 BINARYEN_PLATFORM=aarch64-linux ;;
  Darwin-arm64) JDK_PLATFORM=darwin-aarch64 BINARYEN_PLATFORM=arm64-macos ;;
  *) echo "unsupported platform $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

# fetch <url> <file> <sha256>: downloads once and verifies.
fetch() {
  if [[ ! -f $2 ]]; then
    curl -fsSL --retry 3 -o "$2.part" "$1" || { echo "download failed: $1" >&2; exit 1; }
    mv "$2.part" "$2"
  fi
  local got; got=$(sha256 "$2")
  if [[ $got != "$3" ]]; then echo "SHA-256 mismatch for $1: $got" >&2; rm -f "$2"; exit 1; fi
}

# checkout <repo> <ref> <commit> <dir>: shallow clone of one ref, verified against its commit.
checkout() {
  if [[ ! -d $4/.git ]]; then
    git init -q "$4"
    git -C "$4" fetch -q --depth 1 "$1" "$3"
    git -C "$4" checkout -q FETCH_HEAD
  fi
  local got; got=$(git -C "$4" rev-parse HEAD)
  if [[ $got != "$3" ]]; then echo "$4 is at $got, expected $3 ($2)" >&2; exit 1; fi
}

echo "== inputs"
mkdir -p inputs
fetch "$JORJE_URL" inputs/apex-jorje-lsp.jar "$JORJE_SHA256"
JORJE_JAR=$WORK/inputs/apex-jorje-lsp.jar
checkout "$ALS_REPO" "$ALS_COMMIT" "$ALS_COMMIT" apex-language-support
checkout "$GRAAL_REPO" "$GRAAL_TAG" "$GRAAL_COMMIT" graal

jdk_sha_var=LABSJDK_SHA256_${JDK_PLATFORM//-/_}
fetch "$LABSJDK_RELEASE/$LABSJDK_NAME-$JDK_PLATFORM.tar.gz" inputs/labsjdk.tar.gz "${!jdk_sha_var}"
if [[ ! -d labsjdk ]]; then
  mkdir labsjdk.tmp && tar xzf inputs/labsjdk.tar.gz -C labsjdk.tmp --strip-components 1 && mv labsjdk.tmp labsjdk
fi
export JAVA_HOME=$WORK/labsjdk
[[ -d $JAVA_HOME/Contents/Home ]] && JAVA_HOME=$JAVA_HOME/Contents/Home

bin_sha_var=BINARYEN_SHA256_${BINARYEN_PLATFORM//-/_}
fetch "https://github.com/WebAssembly/binaryen/releases/download/$BINARYEN_VERSION/binaryen-$BINARYEN_VERSION-$BINARYEN_PLATFORM.tar.gz" \
  inputs/binaryen.tar.gz "${!bin_sha_var}"
if [[ ! -d binaryen ]]; then
  mkdir binaryen.tmp && tar xzf inputs/binaryen.tar.gz -C binaryen.tmp --strip-components 1 && mv binaryen.tmp binaryen
fi
export PATH=$WORK/binaryen/bin:$PATH

echo "== GraalVM Community with Web Image"
GRAALVM_HOME=${GRAALVM_HOME:-$WORK/graalvm}
if [[ ! -x $GRAALVM_HOME/bin/native-image ]]; then
  checkout "$MX_REPO" "$MX_TAG" "$MX_COMMIT" mx
  export MX_PYTHON=${MX_PYTHON:-python3}
  (cd graal/web-image && "$WORK/mx/mx" --java-home "$JAVA_HOME" build)
  built=$(cd graal/web-image && "$WORK/mx/mx" --java-home "$JAVA_HOME" graalvm-home)
  rm -rf "${GRAALVM_HOME:?}"
  cp -a "$built" "$GRAALVM_HOME"
fi
# Sources mx generates during the GraalVM build (annotation processor output, relocated
# third-party sources): the bill of materials maps image classes to them. Kept next to the
# GraalVM home, so a cached home comes with them.
if [[ ! -d $GRAALVM_HOME-gen ]]; then
  [[ -d graal/sdk/mxbuild ]] || { echo "$GRAALVM_HOME-gen is missing; delete $GRAALVM_HOME to rebuild GraalVM" >&2; exit 1; }
  mkdir "$GRAALVM_HOME-gen.tmp"
  (cd graal && find . -path ./.git -prune -o -type d -path '*/mxbuild/*' \( -name src_gen -o -name gen_src -o -name '*.src.zip.files' \) -print -prune) |
    while read -r d; do mkdir -p "$GRAALVM_HOME-gen.tmp/$d" && cp -R "graal/$d/." "$GRAALVM_HOME-gen.tmp/$d/"; done
  mv "$GRAALVM_HOME-gen.tmp" "$GRAALVM_HOME-gen"
fi
G=$GRAALVM_HOME
[[ -d $G/lib/svm/tools/svm-wasm ]] || { echo "$G has no Web Image (lib/svm/tools/svm-wasm)" >&2; exit 1; }
grep -q 'GraalVM Community' "$G/release" || { echo "$G is not GraalVM Community" >&2; exit 1; }

echo "== standard library"
rm -rf jorje-stdlib && mkdir jorje-stdlib
(cd jorje-stdlib && unzip -q "$JORJE_JAR" 'StandardApexLibrary/*')
node "$ROOT/stdlib/build-stdlib.mjs" --jorje jorje-stdlib/StandardApexLibrary \
  --als apex-language-support/packages/apex-parser-ast/src/resources/StandardApexLibrary \
  --patches "$ROOT/stdlib/patches" --out stdlib.json > stdlib-build.log

echo "== engine"
rm -rf classes out dist && mkdir classes out
find "$ROOT/engine/src" -name '*.java' | sort > sources.txt
"$G/bin/javac" -nowarn -parameters -cp "$JORJE_JAR" -d classes @sources.txt
(cd out && "$G/bin/native-image" --tool:svm-wasm -cp "../classes:$JORJE_JAR" -o apexdiag \
  --initialize-at-build-time=org.antlr.runtime --initialize-at-build-time=apex.jorje.parser.impl \
  --initialize-at-build-time=apex.jorje.data --initialize-at-build-time=apex.common \
  --initialize-at-build-time=apex.jorje.semantic --initialize-at-build-time=com.google.common \
  --initialize-at-build-time=apex.jorje.services --initialize-at-build-time=org.objectweb.asm \
  --initialize-at-build-time=apex.jorje.lsp.impl.symbols --enable-url-protocols=http \
  -H:+UnlockExperimentalVMOptions -H:+PrintAnalysisCallTree -H:PrintAnalysisCallTreeType=CSV \
  -H:+PrintImageObjectTree -H:+ReportPerformedSubstitutions -H:-UnlockExperimentalVMOptions \
  sp.apexdiag.WebMain)
node "$ROOT/scripts/make-dist.mjs" out/apexdiag.js out/apexdiag.js.wasm stdlib.json dist

echo "== bill of materials"
rm -rf report && mkdir report
node "$ROOT/scripts/bom.mjs" --reports out/reports --js out/apexdiag.js --graal graal --graal-gen "$GRAALVM_HOME-gen" \
  --jdk "$JAVA_HOME" --jar "$JORJE_JAR" --classes classes --out report
node "$ROOT/scripts/notices.mjs" --bom report/bom.json --jdk "$JAVA_HOME" --out report/THIRD_PARTY_NOTICES.txt
rm -f out/apexdiag.js.wat

echo "== done: $WORK/dist"
ls -l dist
