FROM node:24-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      ca-certificates unzip passwd ffmpeg \
      fonts-dejavu-core fonts-liberation \
      libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 \
      libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 \
      libasound2 libpango-1.0-0 libcairo2 libx11-xcb1 libxcb-dri3-0 libxshmfence1 \
    && rm -rf /var/lib/apt/lists/*

COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --no-audit --no-fund

COPY server ./server
COPY shared ./shared
COPY db ./db
COPY web/public/fonts /app/fonts
COPY web/public/vendor/gsap.min.js /app/vendor/gsap.min.js

# Run as uid/gid 1000 to match the host-owned bind-mounted media directory.
# The base image already has a uid 1000 user (node); -o lets us reuse the id
# under the redline name so HOME is /home/redline. Never chown bind mounts.
RUN mkdir -p /app/build /app/media \
    && (getent group 1000 >/dev/null || groupadd -g 1000 redline) \
    && useradd -m -o -u 1000 -g 1000 redline \
    && chown -R 1000:1000 /app /home/redline

WORKDIR /app/server
ENV NODE_ENV=production
ENV HOME=/home/redline

USER 1000:1000

# Download headless Chrome into /home/redline/.cache/hyperframes at build time.
RUN npx hyperframes browser ensure

EXPOSE 3101

HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=12 \
  CMD node -e "fetch('http://127.0.0.1:3101/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.ts"]
