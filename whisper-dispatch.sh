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
   has_cpu_flag sse4_2 &&
   has_cpu_flag avx &&
   has_cpu_flag avx2 &&
   has_cpu_flag bmi2 &&
   has_cpu_flag fma &&
   has_cpu_flag f16c; then
    export WHISPER_CPU_VARIANT=avx2
    export LD_LIBRARY_PATH="/usr/local/whisper-avx2/lib:/usr/local/whisper-avx2/lib64\${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
    exec /usr/local/whisper-avx2/bin/whisper-cli "$@"
fi

export WHISPER_CPU_VARIANT=generic
export LD_LIBRARY_PATH="/usr/local/whisper-generic/lib:/usr/local/whisper-generic/lib64\${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
exec /usr/local/whisper-generic/bin/whisper-cli "$@"
