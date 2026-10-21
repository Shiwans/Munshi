# Munshi bot: Node 20 + ffmpeg (photos, voice) + faster-whisper (voice notes on CPU).
# Build without voice for a smaller image: docker build --build-arg VOICE=0 .
FROM node:20-bookworm-slim

ARG VOICE=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates tini \
    $( [ "$VOICE" = "1" ] && echo python3 python3-venv ) \
 && rm -rf /var/lib/apt/lists/*
RUN if [ "$VOICE" = "1" ]; then python3 -m venv /opt/whisper && /opt/whisper/bin/pip install --no-cache-dir faster-whisper==1.1.1; fi

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY scripts ./scripts

# data, daily copies, trash and the Whisper model cache live on one volume; the app runs as a non-root user
ENV NODE_ENV=production \
    MUNSHI_DATA_DIR=/var/munshi/data \
    MUNSHI_BACKUP_DIR=/var/munshi/backups \
    MUNSHI_TRASH_DIR=/var/munshi/trash \
    HF_HOME=/var/munshi/models \
    WHISPER_BACKEND=faster \
    WHISPER_PYTHON=/opt/whisper/bin/python \
    MUNSHI_HEALTH_PORT=8080 \
    MUNSHI_HEALTH_HOST=0.0.0.0
RUN mkdir -p /var/munshi && chown node:node /var/munshi
USER node
VOLUME /var/munshi

HEALTHCHECK --interval=60s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "src/bot/telegram.js"]
