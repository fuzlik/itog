#!/bin/bash
# Smoke test of a built app. No development server or system clipboard is involved.
set -euo pipefail
project="$(cd "$(dirname "$0")/.." && pwd)"
app=${1:-"$project/build/Итог.app"}
resources="$(cd "$app/Contents/Resources" && pwd -P)"
audio="$resources/Audio"
arch="${ITOG_TEST_ARCH:-$(uname -m)}"
case "$arch" in arm64|x86_64) ;; *) echo "Unsupported test architecture: $arch" >&2; exit 1 ;; esac
for binary in "$app/Contents/MacOS/Итог" "$audio/bin/"{python3,ffmpeg,ffprobe}; do
  lipo "$binary" -verify_arch "$arch"
done
printf 'Testing %s binaries on %s.\n' "$arch" "$(uname -m)"
codesign --verify --deep --strict --verbose=2 "$app"
test -x "$app/Contents/MacOS/Итог"
for file in AppIcon.icns Web/index.html Web/itog.js Web/itog.css Web/prism/{dark,light}{,-portrait}.webp; do
  test -s "$resources/$file"
done
cmp "$project/mac/Prism.wav" "$resources/Prism.wav"
test -x "$audio/transcribe"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
xcrun swiftc -swift-version 5 -target "$arch-apple-macos14.0" -parse-as-library \
  "$project/mac/PrismLaunchView.swift" "$project/tests/mac/LaunchTests.swift" -o launch-tests
./launch-tests "$resources/Prism.wav"
xcrun swiftc -swift-version 5 -target "$arch-apple-macos14.0" -parse-as-library \
  "$project/mac/LaunchSound.swift" "$project/tests/mac/LaunchSoundTests.swift" -o launch-sound-tests
./launch-sound-tests
voice='Коллеги, всем привет. [[slnc 650]] Решили запустить сайт в пятницу. [[slnc 850]] Анна подготовит отчёт завтра. [[slnc 950]] Кто проверит макет?'
/usr/bin/say -v Milena -r 165 -o source.aiff "$voice"
env -i PATH= /usr/bin/arch "-$arch" "$audio/bin/ffmpeg" -v error -i source.aiff -c:a aac -b:a 128k test.m4a
# Low volume can make the detector return several sentences as a single segment.
env -i PATH= /usr/bin/arch "-$arch" "$audio/bin/ffmpeg" -v error -f lavfi -i "color=c=gray:s=64x64:r=4" \
  -i test.m4a -af "volume=-18dB" -c:a aac -c:v mpeg4 -shortest quiet.mov
# Force the selected Python slice, including under Rosetta. The bridge
# tests below separately exercise the real application launcher.
env -i PATH= /usr/bin/arch "-$arch" "$audio/bin/python3" -IBS -X utf8 \
  "$audio/transcribe.py" --bundled < quiet.mov > result.jsonl
grep -Eq '\[00:0[45]\] Анна подготовит' result.jsonl
grep -Eq '\[00:0[78]\] Кто проверит макет' result.jsonl
printf 'Проверены подпись, ресурсы и разные метки в тихой видеозаписи.\n'
xcrun swiftc -swift-version 5 -target "$arch-apple-macos14.0" -parse-as-library \
  "$project"/mac/{Bridge,LocalTools,MeetingAudio,HistoryStore}.swift \
  "$project/tests/mac/PlaybackTests.swift" -o playback-tests
export ITOG_HISTORY_DIR="$work/history"
./playback-tests "$resources" save
mv test.m4a moved.m4a
./playback-tests "$resources" reopen
