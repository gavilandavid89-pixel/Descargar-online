FROM debian:bookworm-slim AS whisper-builder
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git cmake build-essential pkg-config && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/whisper.cpp
RUN git init . \
 && git remote add origin https://github.com/ggml-org/whisper.cpp.git \
 && git fetch --depth 1 origin 1cffd26ecde93c58913779ba22f66c90afc60ebd \
 && git checkout --detach FETCH_HEAD
# Render puede compilar en una CPU distinta de la que ejecutará el contenedor.
# Compilar con el conjunto base x86-64 evita SIGILL por instrucciones AVX/FMA
# disponibles en el builder pero ausentes en la instancia de ejecución.
RUN cmake -B build -DCMAKE_BUILD_TYPE=Release \
    -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON -DWHISPER_BUILD_SERVER=OFF \
    -DGGML_NATIVE=OFF -DGGML_SSE42=OFF -DGGML_AVX=OFF -DGGML_AVX_VNNI=OFF \
    -DGGML_AVX2=OFF -DGGML_BMI2=OFF -DGGML_FMA=OFF -DGGML_F16C=OFF \
    -DGGML_AVX512=OFF -DGGML_AVX512_VBMI=OFF -DGGML_AVX512_VNNI=OFF -DGGML_AVX512_BF16=OFF \
 && cmake --build build --config Release -j2 \
 && cmake --install build --prefix /opt/whisper-install \
 && mkdir -p /opt/whisper-avx2-install \
 && if [ "$(uname -m)" = "x86_64" ]; then \
      cmake -B build-avx2 -DCMAKE_BUILD_TYPE=Release \
        -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON -DWHISPER_BUILD_SERVER=OFF \
        -DGGML_NATIVE=OFF -DGGML_SSE42=ON -DGGML_AVX=ON -DGGML_AVX_VNNI=OFF \
        -DGGML_AVX2=ON -DGGML_BMI2=ON -DGGML_FMA=ON -DGGML_F16C=ON \
        -DGGML_AVX512=OFF -DGGML_AVX512_VBMI=OFF -DGGML_AVX512_VNNI=OFF -DGGML_AVX512_BF16=OFF \
      && cmake --build build-avx2 --config Release -j2 \
      && cmake --install build-avx2 --prefix /opt/whisper-avx2-install; \
    fi
RUN mkdir -p /opt/whisper-models \
 && curl -fL --connect-timeout 30 --retry 8 --retry-all-errors --retry-delay 3 --retry-max-time 300 https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny-q5_1.bin -o /opt/whisper-models/ggml-tiny-q5_1.bin \
 && echo "818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7  /opt/whisper-models/ggml-tiny-q5_1.bin" | sha256sum -c -
# Smoke test real: load the exact model and run inference using CPU-only flags.
RUN curl -fL --connect-timeout 30 --retry 8 --retry-all-errors --retry-delay 3 --retry-max-time 300 https://raw.githubusercontent.com/ggml-org/whisper.cpp/master/samples/jfk.wav -o /tmp/whisper-smoke.wav \
 && /opt/whisper.cpp/build/bin/whisper-cli -m /opt/whisper-models/ggml-tiny-q5_1.bin -f /tmp/whisper-smoke.wav -ng -nfa -nt -bs 1 -bo 1 -t 1 -otxt -of /tmp/whisper-smoke \
 && test -s /tmp/whisper-smoke.txt \
 && grep -Eqi 'country|ask not' /tmp/whisper-smoke.txt

FROM node:20-slim
ARG TARGETARCH
ENV DEBIAN_FRONTEND=noninteractive PYTHON=/usr/bin/python3 YTDLP_BINARY=/app/yt_dlp_instrumented.py WHISPER_CPP_BINARY=/usr/local/bin/whisper-cli WHISPER_MODEL_PATH=/opt/whisper-models/ggml-tiny-q5_1.bin WHISPER_THREADS=1
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3 python3-venv python-is-python3 curl ca-certificates unzip git && python --version && python3 --version && rm -rf /var/lib/apt/lists/*
COPY --from=whisper-builder /opt/whisper-install/ /usr/local/whisper-generic/
COPY --from=whisper-builder /opt/whisper-avx2-install/ /usr/local/whisper-avx2/
COPY --from=whisper-builder /opt/whisper-models/ggml-tiny-q5_1.bin /opt/whisper-models/ggml-tiny-q5_1.bin
COPY whisper-dispatch.sh /usr/local/bin/whisper-cli
RUN chmod 755 /usr/local/bin/whisper-cli /usr/local/whisper-generic/bin/whisper-cli && \
    if [ -x /usr/local/whisper-avx2/bin/whisper-cli ]; then chmod 755 /usr/local/whisper-avx2/bin/whisper-cli; fi && \
    ldconfig && sh -n /usr/local/bin/whisper-cli && \
    LD_LIBRARY_PATH=/usr/local/whisper-generic/lib:/usr/local/whisper-generic/lib64 ldd /usr/local/whisper-generic/bin/whisper-cli && \
    ! LD_LIBRARY_PATH=/usr/local/whisper-generic/lib:/usr/local/whisper-generic/lib64 ldd /usr/local/whisper-generic/bin/whisper-cli | grep -q 'not found' && \
    if [ -x /usr/local/whisper-avx2/bin/whisper-cli ]; then \
      LD_LIBRARY_PATH=/usr/local/whisper-avx2/lib:/usr/local/whisper-avx2/lib64 ldd /usr/local/whisper-avx2/bin/whisper-cli && \
      ! LD_LIBRARY_PATH=/usr/local/whisper-avx2/lib:/usr/local/whisper-avx2/lib64 ldd /usr/local/whisper-avx2/bin/whisper-cli | grep -q 'not found'; \
    fi && /usr/local/bin/whisper-cli --version
RUN curl -fsSL https://deno.land/install.sh | DENO_INSTALL=/usr/local sh && test -x /usr/local/bin/deno && /usr/local/bin/deno --version
# PO Token server is pinned to the same upstream release as its yt-dlp plugin.
# It listens only on loopback; it is never exposed as a public Render port.
RUN git clone --depth 1 --branch 2.0.0 https://github.com/Brainicism/bgutil-ytdlp-pot-provider.git /opt/bgutil-ytdlp-pot-provider \
 && cd /opt/bgutil-ytdlp-pot-provider/server \
 && deno install --allow-scripts=npm:canvas --frozen \
 && test -f /opt/bgutil-ytdlp-pot-provider/server/src/main.ts
RUN case "${TARGETARCH:-amd64}" in amd64) YTDLP_ASSET=yt-dlp_linux ;; arm64) YTDLP_ASSET=yt-dlp_linux_aarch64 ;; *) echo "Arquitectura no compatible con el runtime yt-dlp con curl_cffi: ${TARGETARCH}" >&2; exit 1 ;; esac \
 && curl -fL --retry 3 "https://github.com/yt-dlp/yt-dlp/releases/latest/download/${YTDLP_ASSET}" -o /usr/local/bin/yt-dlp \
 && chmod 755 /usr/local/bin/yt-dlp \
 && YTDLP_VERSION="$(/usr/local/bin/yt-dlp --version)" \
 && /usr/local/bin/yt-dlp --list-impersonate-targets | grep -qi chrome \
 && python3 -m venv /opt/yt-dlp-venv \
 && /opt/yt-dlp-venv/bin/pip install --no-cache-dir "yt-dlp[default,curl-cffi]==${YTDLP_VERSION}" \
 && test "$(/opt/yt-dlp-venv/bin/python -c 'import yt_dlp; print(yt_dlp.version.__version__)')" = "$YTDLP_VERSION" \
 && /opt/yt-dlp-venv/bin/python -c 'import curl_cffi; print("curl_cffi", curl_cffi.__version__)' \
 && /opt/yt-dlp-venv/bin/pip install --no-cache-dir "bgutil-ytdlp-pot-provider==2.0.0" \
 && mkdir -p /usr/local/bin/yt-dlp-plugins/bgutil \
 && PLUGIN_SITE_PACKAGES="$(/opt/yt-dlp-venv/bin/python -c 'import site; print(site.getsitepackages()[0])')" \
 && test -f "$PLUGIN_SITE_PACKAGES/yt_dlp_plugins/extractor/getpot_bgutil.py" \
 && cp -a "$PLUGIN_SITE_PACKAGES/yt_dlp_plugins" /usr/local/bin/yt-dlp-plugins/bgutil/ \
 && test -f /usr/local/bin/yt-dlp-plugins/bgutil/yt_dlp_plugins/extractor/getpot_bgutil.py \
 && printf '%s\n' '--extractor-args' 'youtube:player_client=mweb' > /usr/local/bin/yt-dlp.conf \
 && /usr/local/bin/yt-dlp --version
# Install the verified upstream TikTok caption extractor in an isolated Python environment.
RUN python3 -m venv /opt/tiktok-transcript-venv \
 && /opt/tiktok-transcript-venv/bin/pip install --no-cache-dir \
    https://github.com/smnmxn/tiktok-transcript/archive/95e3985ee4ed08478af3de24fcf22f0c4aef7572.zip \
 && /opt/tiktok-transcript-venv/bin/python -c "from tiktok_transcript.tiktok import fetch_video_item, extract_caption_url; print('TikTok caption extractor ready')"
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY . .
# Install the lightweight creator extractor in the same Python environment used by
# yt_dlp_instrumented.py. PyInstaller's standalone binary does not reliably expose
# third-party plugin paths, so the app runs the pinned venv package for all platforms.
# No browser, API service, or additional runtime dependency is required.
RUN PLUGIN_SITE_PACKAGES="$(/opt/yt-dlp-venv/bin/python -c 'import site; print(site.getsitepackages()[0])')" \
 && mkdir -p "$PLUGIN_SITE_PACKAGES/yt_dlp_plugins/extractor" \
 && cp /app/yt_dlp_plugins/extractor/creator_profiles.py "$PLUGIN_SITE_PACKAGES/yt_dlp_plugins/extractor/creator_profiles.py" \
 && /opt/yt-dlp-venv/bin/python /app/yt_dlp_instrumented.py --verbose --list-extractors 2>&1 | grep -Fx 'xvideos:creator' \
 && /opt/yt-dlp-venv/bin/python /app/test/creator-extractor-plugin.test.py
RUN chmod +x /app/update-ytdlp.sh /app/entrypoint.sh /app/yt_dlp_instrumented.py \
 && /opt/yt-dlp-venv/bin/python /app/yt_dlp_instrumented.py --version \
 && test "$(/opt/yt-dlp-venv/bin/python /app/yt_dlp_instrumented.py --version)" = "$(/usr/local/bin/yt-dlp --version)"
EXPOSE 3000
ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["node","server.js"]
