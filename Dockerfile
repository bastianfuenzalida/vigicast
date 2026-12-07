# VigiCast core image: Fastify API + admin SPA + player, with ffmpeg.
# Build context: repository root.

FROM node:22-bookworm-slim AS build
WORKDIR /src
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY core/package.json core/
COPY admin/package.json admin/
RUN npm ci --no-audit --no-fund
COPY core core
COPY admin admin
# the admin build imports player/layout.js (geometry shared with the TV player)
COPY player player
RUN npm run build -w admin && npm run build -w core && npm prune --omit=dev && mkdir -p core/node_modules

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    DATA_DIR=/data \
    FRIGATE_CONFIG_DIR=/frigate-config \
    ADMIN_DIR=/app/admin \
    PLAYER_DIR=/app/player \
    PORT=3000
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg tini ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app/core
COPY --from=build /src/node_modules /app/node_modules
COPY --from=build /src/core/node_modules ./node_modules
COPY --from=build /src/core/dist ./dist
COPY --from=build /src/core/drizzle ./drizzle
COPY --from=build /src/core/package.json ./package.json
COPY --from=build /src/admin/dist /app/admin
COPY player /app/player
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 CMD curl -fs http://127.0.0.1:3000/healthz || exit 1
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.js"]
