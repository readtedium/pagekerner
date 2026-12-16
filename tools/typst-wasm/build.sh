#!/usr/bin/env bash
# Build the Typst compiler for the browser and install it into vendor/wasm/.
#
# Requirements (nothing here is fetched for you):
#   * Rust >= 1.92 with the wasm32 target       rustup target add wasm32-unknown-unknown
#   * wasm-bindgen CLI, exactly version 0.2.130  cargo install wasm-bindgen-cli --version 0.2.130 --locked
#   * optional: brotli (writes the pre-compressed .br that server.mjs serves)
#
# Usage: tools/typst-wasm/build.sh            (CARGO_TARGET_DIR and RUSTFLAGS are honoured)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/../../vendor/wasm"

command -v wasm-bindgen >/dev/null || { echo "wasm-bindgen CLI not found (see the header of this script)" >&2; exit 1; }
want=0.2.130; have="$(wasm-bindgen --version | awk '{print $2}')"
[ "$have" = "$want" ] || { echo "wasm-bindgen $have found, $want required (it must match the crate)" >&2; exit 1; }

cd "$here"
cargo build --release --locked --target wasm32-unknown-unknown
wasm="${CARGO_TARGET_DIR:-$here/target}/wasm32-unknown-unknown/release/pagekerner_typst_wasm.wasm"

tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
wasm-bindgen --target web --no-typescript --out-dir "$tmp" --out-name typst-glue "$wasm"
install -m 644 "$tmp/typst-glue.js" "$out/typst-glue.js"
install -m 644 "$tmp/typst-glue_bg.wasm" "$out/typst_bg.wasm"
if command -v brotli >/dev/null; then brotli -f -q 11 -o "$out/typst_bg.wasm.br" "$out/typst_bg.wasm"; fi
ls -l "$out"/typst_bg.wasm* "$out/typst-glue.js"
