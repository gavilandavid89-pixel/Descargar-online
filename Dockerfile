FROM debian:bookworm-slim AS whisper-builder
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git cmake build-essential pkg-config && rm -rf /var/lib/apt/lists/*
WORKDIR /opt
RUN git clone --depth 1 https://github.com/ggml-org/whisper.cpp.git
WORKDIR /opt/whisper.cpp
RUN cmake -B build -DCMAKE_BUILD_TYPE=Release -DWHISPER_BUILD_TESTS=OFF && cmake --build build --config Release -j2 && mkdir -p /opt/whisper-libs && find build -type f -name '*.so*' -exec cp -a {} /opt/whisper-libs/ ;
RUN mkdir -p /opt/whisper-models && curl -fL --retry 3 https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin -o /opt/whisper-models/ggml-tiny.bin

FROM node:20-slim
ENV DEBIAN_FRONTEND=noninteractive PYTHON=/usr/bin/python3 WHISPER_CPP_BINARY=/usr/local/bin/whisper-cli WHISPER_MODEL_PATH=/opt/whisper-models/ggml-tiny.bin
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3 python-is-python3 curl ca-certificates unzip && python --version && python3 --version && rm -rf /var/lib/apt/lists/*
COPY --from=whisper-builder /opt/whisper.cpp/build/bin/whisper-cli /usr/local/bin/whisper-cli
COPY --from=whisper-builder /opt/whisper-libs/ /usr/local/lib/
COPY --from=whisper-builder /opt/whisper-models/ggml-tiny.bin /opt/whisper-models/ggml-tiny.bin
RUN chmod 755 /usr/local/bin/whisper-cli && ldconfig && ldd /usr/local/bin/whisper-cli && ! ldd /usr/local/bin/whisper-cli | grep -q 'not found'
RUN curl -fsSL https://deno.land/install.sh | DENO_INSTALL=/usr/local sh && test -x /usr/local/bin/deno && /usr/local/bin/deno --version
RUN curl -fL --retry 3 https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp && chmod 755 /usr/local/bin/yt-dlp && /usr/local/bin/yt-dlp --version
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY . .
RUN chmod +x /app/update-ytdlp.sh /app/entrypoint.sh
EXPOSE 3000
ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["node","server.js"]
