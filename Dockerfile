FROM node:22-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

# Install FFmpeg (with libopus & libwebp), build tools for native addons (better-sqlite3/sharp)
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    python3 \
    make \
    g++ \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
COPY scripts ./scripts
RUN npm ci --include=dev --legacy-peer-deps

COPY . .
RUN npm run build

# Ensure persistent Railway volume path and temp directory exist
RUN mkdir -p /app/data /app/data/auth /tmp/sticker-bot

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "run", "start"]
