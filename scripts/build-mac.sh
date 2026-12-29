#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Stage on the destination volume. Keep the last signed build on failure.
output="${ITOG_BUILD_DIR:-$PWD/build}"
mkdir -p "$output"
output=$(cd "$output" && pwd -P)
stage=$(mktemp -d "$output/.itog.XXXXXXXX")
target="$output/Итог.app"
# File Provider may attach FinderInfo to .app folders on the Desktop. Use a
# suffixless bundle until the contents have been signed and strictly verified.
app="$stage/Итог"
resources="$app/Contents/Resources"
cleanup() {
  if [[ -e "$stage/previous.app" && ! -e "$target" ]]; then
    mv "$stage/previous.app" "$target"
  fi
  rm -r "$stage"
}
trap cleanup EXIT

npm run check
npm run build:mac-web
mkdir -p "$resources" "$app/Contents/MacOS"
ditto --norsrc --noextattr build/mac-web "$resources/Web"
cp -X mac/Info.plist "$app/Contents/Info.plist"
cp -X mac/Prism.wav "$resources/Prism.wav"
mkdir -p "$resources/Licenses"
for dep in react react-dom scheduler lucide-react @fontsource-variable/onest; do
  cp -X "node_modules/$dep/LICENSE" "$resources/Licenses/${dep##*/}.txt"
done
xcrun swift scripts/render-icon.swift public/itog.svg "$stage/AppIcon.iconset"
iconutil -c icns "$stage/AppIcon.iconset" -o "$resources/AppIcon.icns"
compile_app() {
  xcrun swiftc -swift-version 5 -target "$1-apple-macos14.0" -O mac/*.swift \
    -file-prefix-map "$PWD"=. -framework Cocoa -framework WebKit -o "$2"
}
binary="$app/Contents/MacOS/Итог"
if [[ -n "${ITOG_UNIVERSAL_AUDIO:-}" ]]; then
  [[ "${ITOG_SKIP_AUDIO:-0}" == 0 ]] || { echo "Conflicting audio options." >&2; exit 1; }
  compile_app arm64 "$stage/arm64"
  compile_app x86_64 "$stage/x86_64"
  lipo -create "$stage/arm64" "$stage/x86_64" -output "$binary"
  plutil -replace LSMinimumSystemVersion -string 14.0 "$app/Contents/Info.plist"
  python3.12 -IB scripts/merge-audio.py "$ITOG_UNIVERSAL_AUDIO" "$resources/Audio"
elif [[ "${ITOG_SKIP_AUDIO:-0}" == 1 ]]; then
  compile_app arm64 "$binary"
  plutil -replace LSMinimumSystemVersion -string 14.0 "$app/Contents/Info.plist"
  echo "Тестовая сборка без распознавания записей."
else
  compile_app arm64 "$binary"
  bash scripts/bundle-audio.sh "$resources/Audio"
fi
if [[ -d "$resources/Audio" ]]; then
  cp -X mac/licenses/*.txt "$resources/Licenses/"
  cp -X mac/Credits.rtf "$resources/Credits.rtf"
fi

plutil -lint "$app/Contents/Info.plist"
# bundle-audio.sh signs the nested binaries before the outer resource seal.
codesign --force --sign - --timestamp=none "$app"
codesign --verify --deep --strict --verbose=2 "$app"

if [[ -e "$target" ]]; then
  mv "$target" "$stage/previous.app"
fi
mv "$app" "$target"
if ! codesign --verify --deep --verbose=2 "$target"; then
  mv "$target" "$app"
  exit 1
fi
printf 'Готово — %s\n' "$target"
