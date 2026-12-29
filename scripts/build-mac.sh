#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Stage on the destination volume. Keep the last signed build on failure.
mkdir -p build
stage=$(mktemp -d "$PWD/build/.itog.XXXXXXXX")
target="$PWD/build/Итог.app"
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
xcrun swift scripts/render-icon.swift public/itog.svg "$stage/AppIcon.iconset"
iconutil -c icns "$stage/AppIcon.iconset" -o "$resources/AppIcon.icns"
xcrun swiftc -swift-version 5 -target arm64-apple-macos14.0 -O mac/*.swift \
  -framework Cocoa -framework WebKit -o "$app/Contents/MacOS/Итог"

if [[ "${ITOG_SKIP_AUDIO:-0}" == 1 ]]; then
  # The bundled FFmpeg libraries have a higher deployment target than the UI.
  plutil -replace LSMinimumSystemVersion -string 14.0 "$app/Contents/Info.plist"
  echo "Тестовая сборка без распознавания записей."
else
  bash scripts/bundle-audio.sh "$resources/Audio"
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
