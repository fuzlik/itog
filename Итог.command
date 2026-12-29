#!/bin/zsh -f
# Finder starts commands with a shorter PATH than an interactive terminal.
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
url=http://127.0.0.1:5187/
vite="$PWD/node_modules/vite/bin/vite.js"
pidfile=local-data/itog.pid
log=local-data/itog.log

itog_ready() {
  /usr/bin/curl --noproxy '*' --max-time 1 --silent --fail --head "$url" |
    /usr/bin/grep -qi '^X-Itog-App: local'
}

if [[ ${1:-} == --stop ]]; then
  [[ -f $pidfile ]] || { print 'Нет фонового сервера «Итога».'; exit 0; }
  pid=$(<"$pidfile")
  # A PID may have been reused since the last login. Only stop this project's preview.
  if [[ $pid == <-> && $pid -gt 1 ]] &&
     [[ $(/bin/ps -ww -p "$pid" -o command=) == *" $vite preview --host 127.0.0.1 --port 5187 --strictPort" ]]; then
    kill -TERM "$pid"
    print 'Сервер «Итога» остановлен.'
  else
    print 'Сервер этого запуска уже не работает.'
  fi
  exit 0
fi

if ! itog_ready; then
  if /usr/sbin/lsof -nP -iTCP:5187 -sTCP:LISTEN >/dev/null 2>&1; then
    print -u2 'Порт 5187 занят другим приложением. Закройте его и повторите запуск.'
    exit 1
  fi
  if ! command -v node >/dev/null || ! command -v npm >/dev/null || [[ ! -f $vite ]]; then
    print -u2 'Для первого запуска нужны Node.js и зависимости проекта. См. раздел «Запуск» в README.md.'
    exit 1
  fi
  print 'Подготавливаю «Итог»…'
  npm run build
  umask 077
  mkdir -p local-data
  # Vite normally follows the lifetime of the terminal's stdin.
  pid=$(node --input-type=module - "$vite" "$log" <<'JS'
import { spawn } from 'node:child_process'
import { openSync } from 'node:fs'
const [, , vite, log] = process.argv
const fd = openSync(log, 'w', 0o600)
const server = spawn(process.execPath, [vite, 'preview', '--host', '127.0.0.1', '--port', '5187', '--strictPort'], {
  detached: true,
  stdio: ['ignore', fd, fd],
  env: { ...process.env, CI: 'true' },
})
server.unref()
console.log(server.pid)
JS
  )
  for attempt in {1..100}; do
    if itog_ready; then break; fi
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.1
  done
  if ! itog_ready; then
    print -u2 "Не удалось запустить «Итог». Подробности в $PWD/$log"
    exit 1
  fi
  if /usr/sbin/lsof -nP -a -p "$pid" -iTCP:5187 -sTCP:LISTEN >/dev/null 2>&1; then
    print -r -- "$pid" > "$pidfile"
  fi
fi
print "«Итог» доступен по адресу $url"
if [[ ${1:-} != --no-open ]]; then
  /usr/bin/open "$url"
fi
