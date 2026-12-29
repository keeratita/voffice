# syntax=docker/dockerfile:1
# Multi-stage Linux release build: Rust release binary with
# rust-embed client/fonts + runtime maps. The client production bundle is built
# locally (`bun run build`, source maps disabled) and ops/build-release.sh
# validates that no `*.map`, placeholder, or build-only files enter the image.
# Build from the repo root: docker build -f server/Dockerfile -t voffice:dev .

FROM rust:1.97-bookworm AS build
WORKDIR /app
# Cache Cargo's dependency compilation against the real workspace manifests.
COPY server/Cargo.toml server/Cargo.lock server/build.rs ./server/
COPY server/contract ./server/contract
COPY server/tools ./server/tools
COPY server/src ./server/src
COPY server/benches ./server/benches
COPY maps ./maps
COPY assets/fonts ./assets/fonts
COPY client/dist ./client/dist
RUN cd server && cargo build --release --locked

FROM debian:bookworm-slim AS runtime
RUN groupadd --system --gid 10001 voffice \
    && useradd --system --uid 10001 --gid voffice \
       --home-dir /app --shell /usr/sbin/nologin voffice \
    && mkdir -p /data /app/maps /app/client/dist /app/assets /var/backups/voffice \
    && chown -R voffice:voffice /data /app /var/backups/voffice \
    && apt-get update && apt-get install -y --no-install-recommends wget \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/server/target/release/voffice-server /usr/local/bin/voffice-server
COPY --from=build /app/maps maps
COPY --from=build /app/client/dist client/dist
COPY --from=build /app/assets assets
USER voffice
ENV PORT=8080 DATA_DIR=/data
EXPOSE 8080
VOLUME /data
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD ["wget", "-qO-", "http://127.0.0.1:8080/healthz"]
ENTRYPOINT ["voffice-server"]
