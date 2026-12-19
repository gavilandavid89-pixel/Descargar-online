#!/bin/sh
set -eu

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

# yt-dlp is installed in the image at build time; startup must not update or
# download packages. Deno remains only as yt-dlp's JavaScript runtime.
exec "$@"
