# syntax=docker/dockerfile:1
# One image: Express API + workers + the built web app (docs/14-deployment.md).

FROM node:24-alpine AS base
WORKDIR /app
COPY package.json yarn.lock .yarnrc.yml ./
COPY .yarn/releases .yarn/releases
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/mobile/package.json apps/mobile/
COPY packages/shared/package.json packages/shared/
COPY packages/map-styles/package.json packages/map-styles/
COPY packages/importers/package.json packages/importers/
COPY packages/pipeline/package.json packages/pipeline/

# ---- build web + server bundle ----
FROM base AS build
# Only what the server and web builds need (the mobile workspace is listed but not installed).
RUN yarn workspaces focus @outside/server @outside/web
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/server apps/server
COPY apps/web apps/web
RUN yarn workspace @outside/web build && yarn workspace @outside/server build

# ---- production node_modules for the server only ----
FROM base AS deps
RUN yarn workspaces focus @outside/server --production

# ---- runtime ----
FROM node:24-alpine
WORKDIR /app
# Reported by /health. The release workflow passes the tag's version.
ARG APP_VERSION=0.0.0-dev
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    WEB_DIST=/app/public \
    APP_VERSION=${APP_VERSION}
# su-exec: the entrypoint drops from root to `node` after fixing DATA_DIR's owner.
RUN apk add --no-cache su-exec
COPY --from=deps /app/node_modules ./node_modules
# dist/ includes migrations/ (copied by tsup onSuccess); internal @outside/* packages are bundled in.
COPY --from=build /app/apps/server/dist ./dist
COPY --from=build /app/apps/web/dist ./public
COPY docker/entrypoint.sh /usr/local/bin/outside-entrypoint
RUN chmod 755 /usr/local/bin/outside-entrypoint && mkdir -p /data && chown node:node /data
LABEL org.opencontainers.image.title="Outside" \
      org.opencontainers.image.description="Self-hosted location history: API, workers and web app" \
      org.opencontainers.image.licenses="MIT"
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD wget -qO- http://127.0.0.1:3000/api/v1/health >/dev/null || exit 1
ENTRYPOINT ["outside-entrypoint"]
CMD ["node", "dist/index.js"]
