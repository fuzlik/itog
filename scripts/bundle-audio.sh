#!/bin/sh
# Build time only. Uses the same isolated environment as the local prototype.
set -eu
project=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd -P)
python="$project/local-data/audio/venv/bin/python"
if [ ! -x "$python" ]; then
    echo 'Сначала установите локальное распознавание командой npm run setup:audio.' >&2
    exit 1
fi
exec "$python" -IB "$project/scripts/bundle-audio.py" "$@"
