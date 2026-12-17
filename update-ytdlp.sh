#!/bin/sh
set -eu

YTDLP_PATH="/usr/local/bin/yt-dlp"
case "$(uname -m)" in
  x86_64) YTDLP_ASSET="yt-dlp_linux" ;;
  aarch64|arm64) YTDLP_ASSET="yt-dlp_linux_aarch64" ;;
  *) echo "[yt-dlp] Arquitectura sin build con curl_cffi: $(uname -m); se conserva la versión instalada." >&2; exit 0 ;;
esac
LATEST_URL="https://github.com/yt-dlp/yt-dlp/releases/latest/download/${YTDLP_ASSET}"
TMP_PATH="${YTDLP_PATH}.tmp"
PYTHON_VENV="/opt/yt-dlp-venv"
TMP_VENV="${PYTHON_VENV}.next"
BACKUP_VENV="${PYTHON_VENV}.previous"
VENV_UPDATED=0

echo "[yt-dlp] Comprobando la versión más reciente..."
if curl -fL --retry 3 --connect-timeout 10 "$LATEST_URL" -o "$TMP_PATH"; then
  chmod 755 "$TMP_PATH"
  if ! "$TMP_PATH" --version >/dev/null 2>&1 || ! "$TMP_PATH" --list-impersonate-targets 2>/dev/null | grep -qi chrome; then
    rm -f "$TMP_PATH"
    echo "[yt-dlp] El archivo descargado no es válido; se conserva la versión anterior." >&2
    exit 0
  fi

  NEW_VERSION="$("$TMP_PATH" --version)"
  PYTHON_VERSION=""
  if [ -x "$PYTHON_VENV/bin/python" ]; then
    PYTHON_VERSION="$("$PYTHON_VENV/bin/python" -c 'import yt_dlp, curl_cffi; print(yt_dlp.version.__version__)' 2>/dev/null || true)"
  fi

  if [ "$NEW_VERSION" != "$PYTHON_VERSION" ]; then
    echo "[yt-dlp] Sincronizando el runtime instrumentado: $NEW_VERSION"
    rm -rf "$TMP_VENV" "$BACKUP_VENV"
    if python3 -m venv "$TMP_VENV" \
      && "$TMP_VENV/bin/pip" install --no-cache-dir "yt-dlp[default,curl-cffi]==$NEW_VERSION" \
      && "$TMP_VENV/bin/pip" install --no-cache-dir "bgutil-ytdlp-pot-provider==2.0.0" \
      && [ "$("$TMP_VENV/bin/python" -c 'import yt_dlp; print(yt_dlp.version.__version__)')" = "$NEW_VERSION" ] \
      && "$TMP_VENV/bin/python" -c 'import curl_cffi' \
      && "$TMP_VENV/bin/python" /app/yt_dlp_instrumented.py --version >/dev/null; then
      if [ -d "$PYTHON_VENV" ]; then mv "$PYTHON_VENV" "$BACKUP_VENV"; fi
      if mv "$TMP_VENV" "$PYTHON_VENV"; then
        VENV_UPDATED=1
      else
        [ ! -d "$BACKUP_VENV" ] || mv "$BACKUP_VENV" "$PYTHON_VENV"
        rm -f "$TMP_PATH"
        echo "[yt-dlp] No se pudo activar el runtime nuevo; se conserva la versión anterior." >&2
        exit 0
      fi
    else
      rm -rf "$TMP_VENV"
      rm -f "$TMP_PATH"
      echo "[yt-dlp] No se pudo sincronizar el runtime instrumentado; se conserva la versión anterior." >&2
      exit 0
    fi
  fi

  if mv -f "$TMP_PATH" "$YTDLP_PATH"; then
    rm -rf "$BACKUP_VENV"
    echo "[yt-dlp] Versión activa: $("$YTDLP_PATH" --version)"
  else
    if [ "$VENV_UPDATED" -eq 1 ] && [ -d "$BACKUP_VENV" ]; then
      rm -rf "$PYTHON_VENV"
      mv "$BACKUP_VENV" "$PYTHON_VENV"
    fi
    echo "[yt-dlp] No se pudo activar la descarga; se conserva la versión anterior." >&2
    exit 0
  fi
else
  rm -f "$TMP_PATH"
  if [ -x "$YTDLP_PATH" ]; then
    echo "[yt-dlp] No se pudo actualizar; se conserva la versión instalada: $("$YTDLP_PATH" --version)" >&2
  else
    echo "[yt-dlp] No hay ejecutable disponible y la actualización falló." >&2
    exit 1
  fi
fi

# The runtime updater may replace the Python venv. Reinstall both plugins into
# the active package so XVideos and YouTube PO Token support survive restarts.
PYTHON_VENV="${PYTHON_VENV:-/opt/yt-dlp-venv}"
PLUGIN_SITE_PACKAGES="$("$PYTHON_VENV/bin/python" -c 'import site; print(site.getsitepackages()[0])')"
mkdir -p "$PLUGIN_SITE_PACKAGES/yt_dlp_plugins/extractor"
if [ -d /usr/local/bin/yt-dlp-plugins/bgutil/yt_dlp_plugins ]; then
  cp -a /usr/local/bin/yt-dlp-plugins/bgutil/yt_dlp_plugins/. "$PLUGIN_SITE_PACKAGES/yt_dlp_plugins/"
fi
PLUGIN_SOURCE="/app/yt_dlp_plugins/extractor/creator_profiles.py"
if [ -f "$PLUGIN_SOURCE" ]; then
  cp "$PLUGIN_SOURCE" "$PLUGIN_SITE_PACKAGES/yt_dlp_plugins/extractor/creator_profiles.py"
  "$PYTHON_VENV/bin/python" -c 'from yt_dlp.globals import plugin_dirs; plugin_dirs.value = ["default"]; from yt_dlp.extractor import gen_extractor_classes; assert any(getattr(cls, "IE_NAME", "") == "xvideos:creator" for cls in gen_extractor_classes()), "XVideos creator plugin was not loaded"'
  echo "[yt-dlp] XVideos creator plugin ready."
fi
