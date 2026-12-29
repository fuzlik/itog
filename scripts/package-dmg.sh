#!/bin/bash
# bash scripts/package-dmg.sh build/Итог.app build/Itog.dmg [notices-directory]
# Requires macOS, uv and Python 3.12. All Finder metadata is created off-line
# after the first download of the two pinned packaging dependencies.
set -euo pipefail

fail() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# -ge 2 && $# -le 3 ]] || fail 'Укажите путь к Итог.app, новый файл .dmg и при необходимости папку с лицензиями.'
[[ -d "$1" && "$1" == *.app ]] || fail 'Приложение не найдено.'
[[ "$2" == *.dmg && ! -e "$2" && ! -L "$2" ]] || fail 'Нужен новый файл с расширением .dmg.'
app=$(cd "$1" && pwd -P)
target=$(cd "$(dirname "$2")" && pwd -P)/$(basename "$2")
[[ "$target" != "$app/"* ]] || fail 'Сохраните образ за пределами приложения.'
[[ "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" == app.itog.meetings ]] || fail 'Неверный идентификатор приложения.'
[[ -x "$app/Contents/MacOS/Итог" ]] || fail 'Не найден исполняемый файл.'
if [[ $# == 3 ]]; then
  [[ -d "$3" && ! -L "$3" ]] || fail 'Не найдена папка с лицензиями.'
  notices=$(cd "$3" && pwd -P)
fi

work=$(mktemp -d "${TMPDIR:-/tmp}/itog-dmg.XXXXXXXX")
folder="$work/payload"
image="$work/image.dmg"
raw="$work/staging.dmg"
mount="$work/check"
mounted=false
cleanup() {
  if $mounted; then
    hdiutil detach "$mount" -quiet || { printf 'Извлеките том %s вручную.\n' "$mount" >&2; return 1; }
  fi
  # The mountpoint must be absent or empty before removing our staging area.
  if [[ -d "$mount" ]]; then rmdir "$mount" || return 1; fi
  rm -rf "$folder"
  rm -f "$image" "$raw"
  rmdir "$work"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
mkdir "$folder" "$mount"
ditto --noextattr --norsrc --noacl "$app" "$folder/Итог.app"
codesign --verify --deep --strict --verbose=2 "$folder/Итог.app"
if [[ $# == 3 ]]; then
  ditto --noextattr --norsrc --noacl "$notices" "$folder/Лицензии"
fi

# Accept only regular bundle files and optional notices. Add the one external
# symlink after the check. No Finder session, account alias or GUI scripting.
uv run --quiet --isolated --no-python-downloads --python 3.12 \
  --with ds-store==1.3.3 --with mac-alias==2.2.4 python -I - "$folder" <<'PY'
from pathlib import Path
import sys
from ds_store import DSStore

root = Path(sys.argv[1])
for path in root.rglob('*'):
    if (path.is_symlink() or not (path.is_file() or path.is_dir())
            or path.name.startswith('.') or path.suffix.lower() in (
                '.log', '.db', '.sqlite', '.sqlite3', '.pem', '.key', '.p12', '.m4a', '.mov')):
        raise SystemExit(f'Проверьте содержимое пакета — {path.relative_to(root)}')

notices = (root / 'Лицензии').is_dir()
height = 388 if notices else 246
with DSStore.open(str(root / '.DS_Store'), 'w+') as store:
    settings = store['.']
    settings['vSrn'] = ('long', 1)
    settings['icvl'] = ('type', b'icnv')
    settings['bwsp'] = {
        'WindowBounds': '{{220, 180}, {560, %d}}' % height,
        'ShowStatusBar': False, 'ShowPathbar': False, 'ShowSidebar': False,
        'ContainerShowSidebar': False, 'ShowToolbar': False, 'ShowTabView': False,
        'PreviewPaneVisibility': False, 'SidebarWidth': 0,
    }
    settings['icvp'] = {
        'viewOptionsVersion': 1, 'backgroundType': 0, 'arrangeBy': 'none',
        'gridOffsetX': 0.0, 'gridOffsetY': 0.0, 'gridSpacing': 100.0,
        'iconSize': 96.0, 'textSize': 14.0, 'labelOnBottom': True,
        'showIconPreview': True, 'showItemInfo': False,
        'scrollPositionX': 0.0, 'scrollPositionY': 0.0,
    }
    store['Итог.app']['Iloc'] = (142, 100)
    store['Applications']['Iloc'] = (418, 100)
    if notices:
        store['Лицензии']['Iloc'] = (280, 262)
PY
ln -s /Applications "$folder/Applications"
# Newer macOS stages folder images directly on APFS. Older systems use hdiutil.
if diskutil image create from --help 2>&1 | grep -q 'volumeName'; then
  # Folder mode drops .DS_Store, so populate a private temporary volume.
  size=$(( ($(du -sk "$folder" | cut -f1) + 98304) * 1024 ))
  diskutil image create blank --volumeName 'Итог' --size "$size" --format RAW "$raw" >/dev/null
  hdiutil attach -quiet -nobrowse -noautoopen -mountpoint "$mount" "$raw"
  mounted=true
  cp -RX "$folder/." "$mount/"
  hdiutil detach -quiet "$mount"
  mounted=false
  diskutil image create from --format ULFO "$raw" "$image" >/dev/null
else
  hdiutil create -quiet -volname 'Итог' -fs HFS+ -format ULFO -nospotlight -srcowners off -srcfolder "$folder" "$image"
fi
hdiutil verify -quiet "$image"
hdiutil attach -quiet -readonly -nobrowse -noautoopen -mountpoint "$mount" "$image"
mounted=true
codesign --verify --deep --strict --verbose=2 "$mount/Итог.app"
[[ "$(readlink "$mount/Applications")" == /Applications ]] || fail 'Неверная ссылка на «Программы».'
cmp "$folder/.DS_Store" "$mount/.DS_Store"
diff -qr "$app" "$mount/Итог.app"
if [[ $# == 3 ]]; then diff -qr "$notices" "$mount/Лицензии"; fi
hdiutil detach -quiet "$mount"
mounted=false
mv -n "$image" "$target"
[[ ! -e "$image" ]] || fail 'Файл назначения уже существует.'
shasum -a 256 "$target"
