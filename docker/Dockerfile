# syntax=docker/dockerfile:1
# SSDiskDB 1.0 image: the Rust engine, the Go dashboard and the ssdiskdb CLI.
# Build from the repository root:
#
#   docker build -f docker/Dockerfile -t ssdiskdb:1.0.0-dev .
#
# docker/Dockerfile.dockerignore lists the only folders sent to the build. The Dockerfile in the
# repository root still builds 0.x; deploy/prepare-release.sh replaces it at the 1.0 release.

FROM node:22-bookworm-slim AS web
WORKDIR /src/dashboard/web
COPY dashboard/web/package.json dashboard/web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY dashboard/web/ ./
RUN npm run build

FROM golang:1.26-bookworm AS go
ENV CGO_ENABLED=0
ARG SSDISKDB_VERSION=1.0.0-dev
WORKDIR /src
COPY dashboard/go.mod dashboard/go.sum dashboard/
COPY cli/go.mod cli/go.sum cli/
COPY go-sdk/ go-sdk/
RUN cd dashboard && go mod download && cd ../cli && go mod download
COPY dashboard/ dashboard/
COPY cli/ cli/
COPY --from=web /src/dashboard/web/dist dashboard/web/dist
RUN cd dashboard && go build -trimpath -ldflags "-s -w -X github.com/manojgowdain/ssdiskdb/dashboard/internal/version.Version=$SSDISKDB_VERSION" -o /out/ssdiskdb-dashboard ./cmd/ssdiskdb-dashboard \
 && cd ../cli && go build -trimpath -ldflags "-s -w -X github.com/manojgowdain/ssdiskdb/cli/internal/version.Version=$SSDISKDB_VERSION" -o /out/ssdiskdb ./cmd/ssdiskdb

FROM rust:1-bookworm AS engine
# Parallel compilers; lower it on a computer with little memory.
ARG CARGO_BUILD_JOBS=4
RUN apt-get update && apt-get install -y --no-install-recommends cmake && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY proto/ proto/
COPY api-spec/ api-spec/
COPY engine/ engine/
# The version the engine reports; the published image is built with the release's.
ARG SSDISKDB_VERSION=1.0.0-dev
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,target=/src/engine/target \
    cd engine && cargo build --release --locked -p ssdb-server \
 && install -D -s target/release/ssdiskdb-server /out/ssdiskdb-server

FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl tini \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --home-dir /data --shell /usr/sbin/nologin ssdiskdb \
 && install -d -o ssdiskdb -g ssdiskdb /data /data/ssdb-local-db /data/dashboard
COPY --from=go /out/ /usr/local/bin/
COPY --from=engine /out/ /usr/local/bin/
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/docker-entrypoint.sh

ENV SSDISKDB_DATA_DIR=/data/ssdb-local-db \
    SSDISKDB_DASHBOARD_DATA_DIR=/data/dashboard \
    SSDISKDB_HOST=0.0.0.0 \
    SSDISKDB_DASHBOARD_HOST=0.0.0.0
# Dashboard, HTTP API, gRPC. Inside the container they listen on every address; who can reach
# them is decided by the published ports (docker-compose.yml: this computer only).
EXPOSE 8970 8971 8972
VOLUME ["/data"]

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["docker-entrypoint.sh", "healthcheck"]
ENTRYPOINT ["tini", "--", "docker-entrypoint.sh"]
