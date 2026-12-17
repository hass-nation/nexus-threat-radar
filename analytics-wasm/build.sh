#!/usr/bin/env bash
# Build the NEXUS analytics engine for wasm32-unknown-unknown and copy the
# release artifact to pkg/nexus_analytics.wasm.
#
# Prerequisites: Rust with the wasm32-unknown-unknown target in PATH, e.g.
#   source .tools/nexus-env.sh   # from the repository root on this machine
#   bash analytics-wasm/build.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"
cargo build --release --target wasm32-unknown-unknown
mkdir -p pkg
cp target/wasm32-unknown-unknown/release/nexus_analytics.wasm pkg/nexus_analytics.wasm
echo "built pkg/nexus_analytics.wasm ($(wc -c < pkg/nexus_analytics.wasm) bytes)"
