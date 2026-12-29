# Универсальная сборка для Mac

Эта инструкция нужна для подготовки установщика из исходников. Пользователю достаточно [скачать DMG и перетащить «Итог» в «Программы»](../README.md#установка).

## Что понадобится

* Mac с Apple Silicon, Command Line Tools for Xcode и Rosetta для проверки кода x86_64.
* Node.js 22.12+, npm, Python 3.12, uv, curl и локальные FFmpeg и ffprobe с поддержкой входа fd для [подготовки моделей](development.md#распознавание-записей).
* Голос Milena для сквозного теста. Проверка истории создаёт отдельную временную базу.

Начните из чистой копии репозитория в терминале. Сборка загружает модели, зависимости и исходные архивы. Запуск установленной программы обходится без загрузок.

```sh
npm ci
npm run setup:audio
npm test
npm run test:history
```

## Компоненты распознавания

Каждая архитектура получает собственную сборку интерпретатора, расширений и аудиобиблиотек. Каталог для новой сборки должен быть пустым. Все команды ниже выполняются в одной оболочке.

```bash
set -euo pipefail
export ITOG_RELEASE_DIR="$PWD/local-data/release/audio"
for cpu in arm64 x86_64; do
  ITOG_RELEASE_ARCH="$cpu" local-data/audio/venv/bin/python -IB scripts/prepare-release-audio.py
  ITOG_RELEASE_ARCH="$cpu" bash scripts/bundle-audio.sh "$ITOG_RELEASE_DIR/$cpu/Audio"
done
```

## Приложение и установщик

Скрипт собирает два исполняемых файла Swift, объединяет срезы Mach-O через lipo и помещает одну копию общих моделей и словаря в приложение. Проверяются минимальная версия macOS, контрольные суммы моделей и загрузка распознавателя для обеих архитектур. Временный каталог сборки вне рабочего стола позволяет избежать изменения служебных атрибутов пакета в iCloud Drive.

```bash
export ITOG_BUILD_DIR="$(mktemp -d "${TMPDIR:-/tmp}/itog-release.XXXXXXXX")"
ITOG_UNIVERSAL_AUDIO="$ITOG_RELEASE_DIR" npm run build:mac
app="$ITOG_BUILD_DIR/Итог.app"
version="$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")"
dmg="$PWD/build/Itog-$version-universal.dmg"
npm run package:dmg -- "$app" "$dmg"
npm run test:dmg -- "$dmg" "$app"
ITOG_TEST_ARCH=x86_64 npm run test:mac -- "$app"
shasum -a 256 "$dmg"
```

Для упаковки установятся вспомогательные пакеты ds-store и mac-alias в отдельное окружение uv. Повторный запуск требует нового имени образа. Проверка образа монтирует его только для чтения, сверяет приложение с оригиналом и проверяет копию после извлечения тома. Запуск под Rosetta проверяет ветку x86_64 на Apple Silicon. Для проверки конкретного Intel Mac нужен такой компьютер.

Локальная подпись ad hoc позволяет проверить целостность сборки. Установщик 0.4.1 не проходил нотариальную проверку Apple. Для сверки загруженного образа поместите файл `SHA256SUMS.txt` рядом с загрузкой и сравните результат `shasum -a 256 Itog-0.4.1-universal.dmg` со строкой этого файла.

## FFmpeg и другие зависимости

В выпуске используется [FFmpeg 9.0.3](https://ffmpeg.org/) с динамическими библиотеками под [LGPL 2.1 или более поздней версии](https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html). [Архив исходников](https://github.com/fuzlik/itog/releases/download/v0.4.1/ffmpeg-9.0.3.tar.xz) совпадает с исходным архивом проекта. Его SHA-256 равен `ca9648b3add91f598ae8fecdddc18d8e58adc210efff22fd14a3ed39664aa7da`. Изменений исходного кода FFmpeg нет. Параметры configure, шаги make и выбор кодеков приведены в [скрипте подготовки](../scripts/prepare-release-audio.py). При упаковке пути к библиотекам меняются на относительные. Для пересборки с собственным компонентом замените его в каталоге соответствующей архитектуры перед объединением, затем заново соберите и подпишите приложение.

Другие уведомления см. в [перечне компонентов](../mac/licenses/NOTICE.txt) и каталогах `Contents/Resources/Licenses` и `Contents/Resources/Audio/licenses` внутри приложения.
