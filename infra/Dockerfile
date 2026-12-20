# Baton image: the hub (default command) and the remote MCP gateway.
# Build from the repository root:
#   docker build -f infra/Dockerfile -t baton-hub .

FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY protocol/package.json protocol/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
COPY code/package.json code/
# The root `prepare` script (builds only for a git install; a no-op here) must exist when npm ci runs it.
COPY infra/git-install-prepare.mjs infra/git-install-prepare.mjs
RUN npm ci --no-audit --no-fund
COPY protocol protocol
COPY backend backend
COPY frontend frontend
COPY code code
COPY infra/bundle-ui.mjs infra/bundle-ui.mjs
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:20-alpine
ENV NODE_ENV=production \
    PORT=8787 \
    BATON_HOST=0.0.0.0 \
    BATON_DATA_DIR=/data
WORKDIR /app
COPY --from=build /app/package.json package.json
COPY --from=build /app/node_modules node_modules
# Types only, but the workspace link in node_modules points here.
COPY --from=build /app/protocol protocol
COPY --from=build /app/backend/package.json backend/package.json
COPY --from=build /app/backend/dist backend/dist
COPY --from=build /app/code/package.json code/package.json
COPY --from=build /app/code/dist code/dist
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8787 8788
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8787/healthz || exit 1
# Hub by default. For the remote MCP gateway run:
#   node code/dist/mcp.js --http --host 0.0.0.0 --hub http://<hub>:8787
CMD ["node", "backend/dist/cli.js"]
