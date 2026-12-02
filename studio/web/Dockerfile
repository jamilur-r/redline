FROM node:24-bookworm-slim AS build

WORKDIR /app

COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund

# Imported by src/sceneHtml.ts as ../../shared/*.ts (build context is studio/).
COPY shared /shared
COPY web ./
RUN npm run build

FROM caddy:2-alpine

COPY --from=build /app/dist /srv
COPY web/Caddyfile /etc/caddy/Caddyfile

EXPOSE 80
