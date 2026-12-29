#!/bin/bash
# bash scripts/test-dmg.sh path/to/Itog.dmg [path/to/trusted/Итог.app]
# Run from this release's source checkout. Never execute an unverified payload.
set -euo pipefail
umask 077
fail() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# -ge 1 && $# -le 2 ]] || fail 'Укажите файл .dmg и при необходимости путь к эталонной сборке .app.'
[[ -f "$1" && "$1" == *.dmg ]] || fail 'Файл .dmg не найден.'
project="$(cd "$(dirname "$0")/.." && pwd -P)"
image="$(cd "$(dirname "$1")" && pwd -P)/$(basename "$1")"
trusted=${2:-"$project/build/Итог.app"}
[[ -d "$trusted/Contents" ]] || fail 'Нужна доверенная сборка, использованная для создания образа.'

# Keep the installation off Desktop. File Provider adds FinderInfo to .app
# bundles there, invalidating strict signature checks after the copy.
work=$(mktemp -d "${TMPDIR:-/tmp}/itog-dmg-qa.XXXXXXXX")
volume="$work/volume"
copy="$work/install/Итог.app"
attached=false
detach_volume() {
  if $attached || [[ -d "$volume" && "$(stat -f %d "$volume")" != "$(stat -f %d "$work")" ]]; then
    hdiutil detach -quiet "$volume" || return 1
    attached=false
  fi
}
cleanup() {
  local status=$?
  trap - EXIT INT TERM HUP
  detach_volume || fail "Не удалось извлечь том $volume. Временная папка сохранена."
  # Never recurse into a mountpoint, even after a failed or interrupted attach.
  if [[ -d "$volume" ]]; then rmdir "$volume" || exit 1; fi
  rm -rf "$work" || exit 1
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP
mkdir "$volume" "$work/install" "$work/tmp" "$work/home"
export TMPDIR="$work/tmp/"

hdiutil verify -quiet "$image"
hdiutil attach -quiet -readonly -nobrowse -noautoopen -mountpoint "$volume" "$image"
attached=true

/usr/bin/python3 -IB - "$volume" <<'PY'
import os
from pathlib import Path
import re
import sys
import zipfile

root = Path(sys.argv[1])
if not root.is_mount() or not os.statvfs(root).f_flag & os.ST_RDONLY:
    raise SystemExit('Образ должен быть смонтирован только для чтения.')
link = root / 'Applications'
if not link.is_symlink() or os.readlink(link) != '/Applications':
    raise SystemExit('Нужен символический ярлык Applications → /Applications.')
app = root / 'Итог.app'
if app.is_symlink() or not app.is_dir():
    raise SystemExit('На образе не найдено приложение Итог.app.')

notices = {'Лицензии', 'Licenses'}
allowed = notices | {app.name, link.name, 'README.txt', 'Установка.txt', '.DS_Store', '.metadata_never_index'}
if set(os.listdir(root)) - allowed:
    raise SystemExit('В корне образа есть непредусмотренные файлы.')

blocked = {'local-data', 'node_modules', '__pycache__', 'tests', 'fixtures', 'meetings', 'history', 'venv'}
unwanted = re.compile(r'\.(?:db|sqlite3?|db3)(?:[-.].*)?$|\.(?:pem|p12|key|env|log|bak|pyc|map|swift|ts|tsx|m4a|mp[34]|mov|aiff?|flac|ogg|webm|aac|wav|dmg|pkg)$', re.I)
home = os.fsencode(Path.home())
markers = (home + b'/', home.decode().encode('utf-16-be'), home.decode().encode('utf-16-le'),
           b'-----BEGIN PRIVATE KEY-----', b'-----BEGIN OPENSSH PRIVATE KEY-----')

def check(path):
    part = path.relative_to(root)
    if path.is_symlink() or path.name.casefold() in blocked or (path.name.startswith('.') and path.parent != root):
        raise SystemExit(f'Посторонний объект в каталоге {part.parent}.')
    if path.is_dir():
        if path.parent == root and path.name not in notices | {app.name}:
            raise SystemExit('Неожиданный каталог на образе.')
        for child in path.iterdir():
            check(child)
        return
    if not path.is_file() or (unwanted.search(path.name) and part.as_posix() != 'Итог.app/Contents/Resources/Prism.wav'):
        raise SystemExit(f'Недопустимый файл в каталоге {part.parent}.')
    if path.suffix.lower() == '.zip':
        if path.name != 'python.zip':
            raise SystemExit('Посторонний архив на образе.')
        with zipfile.ZipFile(path) as archive:
            if any(not name.endswith('.py') or '..' in Path(name).parts or name.startswith('/') for name in archive.namelist()):
                raise SystemExit('Посторонние файлы в архиве Python.')
    with path.open('rb') as stream:
        tail = b''
        while chunk := stream.read(1024 * 1024):
            data = tail + chunk
            if any(marker in data for marker in markers):
                raise SystemExit(f'Путь домашнего каталога или ключ в файле из {part.parent}.')
            tail = data[-max(map(len, markers)):]

for entry in root.iterdir():
    if entry != link:
        check(entry)
print('Том смонтирован только для чтения. Ярлык и состав проверены.')
PY

codesign --verify --deep --strict --all-architectures "$volume/Итог.app"
ditto "$volume/Итог.app" "$copy"
detach_volume
codesign --verify --deep --strict --all-architectures "$copy"
# A valid ad-hoc signature alone cannot establish the origin of the binaries.
diff -qr "$trusted" "$copy" || fail 'Содержимое копии отличается от эталонной сборки.'
plist="$copy/Contents/Info.plist"
[[ "$(plutil -extract CFBundleIdentifier raw "$plist")" == app.itog.meetings ]] || fail 'Неверный идентификатор приложения.'
printf 'Итог %s (%s), macOS %s+, %s\n' "$(plutil -extract CFBundleShortVersionString raw "$plist")" \
  "$(plutil -extract CFBundleVersion raw "$plist")" "$(plutil -extract LSMinimumSystemVersion raw "$plist")" \
  "$(lipo -archs "$copy/Contents/MacOS/Итог")"
codesign --display --verbose=2 "$copy" 2>&1 | grep -E '^(Signature|Authority|TeamIdentifier)='
HOME="$work/home" CFFIXED_USER_HOME="$work/home" ITOG_HISTORY_DIR="$work/history" \
  /bin/bash "$project/scripts/test-mac.sh" "$copy"
codesign --verify --deep --strict --all-architectures "$copy"
shasum -a 256 "$image"
