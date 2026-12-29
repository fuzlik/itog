#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
build="$(mktemp -d "${TMPDIR:-/tmp}/itog-history.XXXXXXXX")"
trap 'if [[ -f "$build/HistoryStoreTests" ]]; then /bin/unlink "$build/HistoryStoreTests"; fi; /bin/rmdir "$build"' EXIT
xcrun swiftc -swift-version 5 -target arm64-apple-macos14.0 -parse-as-library \
    mac/HistoryStore.swift tests/mac/HistoryStoreTests.swift -o "$build/HistoryStoreTests"
export ITOG_HISTORY_DIR="$build/Встречи для теста"
"$build/HistoryStoreTests" save
"$build/HistoryStoreTests" reopen
"$build/HistoryStoreTests" save-audio
"$build/HistoryStoreTests" reopen-audio
