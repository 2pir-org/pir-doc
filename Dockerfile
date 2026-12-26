# Образ πR Doc: сборка страниц и сервер на Node.js, данные — в томе /data.
# Редактор, комнаты и MCP доступны на одном порту. Движок документов запускается внутри контейнера.

FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
RUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*
COPY . .
RUN npm run build

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PIR_DOC_DATA=/data PIR_DOC_PORT=8080 PIR_DOC_HOST=0.0.0.0
COPY package.json package-lock.json ./
# playwright-core и vite — средства разработки, в образ не попадают
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/web/dist ./web/dist
COPY server ./server
COPY LICENSE NOTICE.md ./
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:8080/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server/index.mjs"]
