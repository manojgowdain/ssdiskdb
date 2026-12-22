# syntax=docker/dockerfile:1
# SSDiskDB Docker image, built from the legacy/node-0.x/ package in this repository.
# Only the generic Node.js base image comes from a registry.
#
#   docker compose up -d --build        (or: docker build -t ssdiskdb .)

# Stage 1: build the package from source.
FROM node:20-alpine AS builder

WORKDIR /app

# Build tools for the native addons (LevelDB bindings, better-sqlite3).
RUN apk add --no-cache python3 make g++

COPY legacy/node-0.x/package*.json ./
RUN npm ci

COPY legacy/node-0.x/ ./
RUN npm run build && npm prune --omit=dev

# Stage 2: minimal runtime.
FROM node:20-alpine

WORKDIR /app

COPY --from=builder /app/package*.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/proto ./proto

RUN mkdir -p /data/ssdb-local-db

# Dashboard port.
EXPOSE 8971

# Runtime settings (override with -e / compose `environment`):
#   SSDISKDB_PORT       dashboard port (default 8971)
#   SSDISKDB_DATA_DIR   database directory (default /data/ssdb-local-db)
#   SSDISKDB_USERNAME   initial admin username (only used while no admin exists)
#   SSDISKDB_PASSWORD   initial admin password (only used while no admin exists)
ENV SSDISKDB_PORT=8971
ENV SSDISKDB_DATA_DIR=/data/ssdb-local-db

VOLUME ["/data/ssdb-local-db"]

# /health is unauthenticated and answers {"status":"ok"} once the server listens.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:${SSDISKDB_PORT:-8971}/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/cjs/cli/index.js", "start"]
