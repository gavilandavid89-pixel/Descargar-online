#!/bin/sh
set -eu
/app/update-ytdlp.sh

# BgUtils PO Token provider: loopback-only sidecar used by yt-dlp for YouTube.
POT_PROVIDER_DIR="/opt/bgutil-ytdlp-pot-provider/server"
POT_PROVIDER_LOG="/tmp/bgutil-pot-provider.log"
(
    cd "$POT_PROVIDER_DIR/node_modules"
    exec deno run --allow-env --allow-net --allow-ffi=. --allow-read=. ../src/main.ts --host 127.0.0.1
) >"$POT_PROVIDER_LOG" 2>&1 &
POT_PROVIDER_PID=$!
POT_PROVIDER_READY=0
attempt=0
while [ "$attempt" -lt 30 ]; do
    if curl -fsS http://127.0.0.1:4416/ping >/dev/null 2>&1; then
        POT_PROVIDER_READY=1
        break
    fi
    if ! kill -0 "$POT_PROVIDER_PID" 2>/dev/null; then
        echo "[bgutil] PO Token provider exited during startup." >&2
        cat "$POT_PROVIDER_LOG" >&2
        exit 1
    fi
    sleep 1
    attempt=$((attempt + 1))
done
if [ "$POT_PROVIDER_READY" -ne 1 ]; then
    echo "[bgutil] PO Token provider did not become ready." >&2
    cat "$POT_PROVIDER_LOG" >&2
    kill "$POT_PROVIDER_PID" 2>/dev/null || true
    exit 1
fi
echo "[bgutil] PO Token provider ready on loopback."

CPU_FLAGS="$(awk -F: '/^flags[[:space:]]*:/ { print $2; exit }' /proc/cpuinfo 2>/dev/null || true)"
has_cpu_flag() {
    case " $CPU_FLAGS " in
        *" $1 "*) return 0 ;;
        *) return 1 ;;
    esac
}
if [ -x /usr/local/whisper-avx2/bin/whisper-cli ] &&
   has_cpu_flag sse4_2 && has_cpu_flag avx && has_cpu_flag avx2 &&
   has_cpu_flag bmi2 && has_cpu_flag fma && has_cpu_flag f16c; then
    export WHISPER_CPU_VARIANT=avx2
else
    export WHISPER_CPU_VARIANT=generic
fi
# Keep the PO Token sidecar alive for the lifetime of the app and stop it on shutdown.
cleanup() {
    if [ -n "${APP_PID:-}" ]; then kill -TERM "$APP_PID" 2>/dev/null || true; fi
    kill -TERM "$POT_PROVIDER_PID" 2>/dev/null || true
    if [ -n "${APP_PID:-}" ]; then wait "$APP_PID" 2>/dev/null || true; fi
    wait "$POT_PROVIDER_PID" 2>/dev/null || true
}
trap cleanup EXIT
trap 'kill -TERM "${APP_PID:-}" "$POT_PROVIDER_PID" 2>/dev/null || true' INT TERM
"$@" &
APP_PID=$!
wait "$APP_PID"
