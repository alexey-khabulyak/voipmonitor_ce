FROM node:24-trixie-slim AS dependencies
WORKDIR /src
RUN chown node:node /src
USER node
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 npm ci --include=dev --no-audit --no-fund

# Only the interactive installer runs this target. It has no default migration.
FROM dependencies AS setup
COPY shared/ shared/
COPY server/utils/mysql-tls.ts server/utils/
COPY ops/gui-database.ts ops/
COPY ops/migrations/001-gui.sql ops/migrations/
COPY tests/gui-cutover.integration.ts tests/
CMD ["node", "--version"]

FROM dependencies AS build
ENV NUXT_TELEMETRY_DISABLED=1
COPY app/ app/
COPY public/ public/
COPY server/ server/
COPY shared/ shared/
COPY ops/media/ ops/media/
COPY ops/build-media.ts ops/build-reports.ts ops/
COPY nuxt.config.ts tsconfig.json ./
RUN npm run build

FROM node:24-trixie-slim AS runtime
WORKDIR /app
# Nitro uses HOST only when database.env does not set NITRO_HOST.
ENV NODE_ENV=production HOST=0.0.0.0 NITRO_PORT=3100
COPY --from=build /src/.output/ ./
COPY ops/healthcheck.ts ops/
USER 10001:10001
HEALTHCHECK --interval=15s --timeout=4s --start-period=15s --retries=3 CMD ["node", "--env-file=/etc/voipmonitor-ce/database.env", "ops/healthcheck.ts"]
CMD ["node", "--env-file=/etc/voipmonitor-ce/database.env", "server/index.mjs"]
