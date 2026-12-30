# --- Build ---
FROM node:22-bookworm-slim AS build
WORKDIR /app
# Tooling in case better-sqlite3 has to be compiled (when there is no prebuilt binary).
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

# --- Final image ---
FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    VIGIARR_DATA_DIR=/data \
    VIGIARR_WEB_ROOT=/app/apps/web/dist \
    PORT=8080
WORKDIR /app
# Dedicated HOME for node: the Docker CLI stores its config there; with HOME=/root
# (inherited) it threw "permission denied" on every invocation when running as node.
ENV HOME=/home/node
RUN mkdir -p /home/node && chown node:node /home/node
# smartmontools: disk maintenance launches temporary containers with this same image.
# Static `docker` client (CLI only; the daemon is the server's, via the socket)
# + official Compose plugin: the Projects module runs `docker compose config|build|up`
# against /opt/stacks. Neither docker.io (full daemon, a layer of hundreds of MB that the
# registry rejects with 413) nor the plugin are in the bookworm repos: the official
# binaries are downloaded (versions pinned for reproducible builds; x86_64 and aarch64).
ARG DOCKER_VERSION=28.5.2
ARG COMPOSE_VERSION=v2.29.7
ARG GO2RTC_VERSION=v1.9.9
RUN apt-get update \
  && apt-get install -y --no-install-recommends smartmontools curl ca-certificates git \
  && rm -rf /var/lib/apt/lists/* \
  && ARCH="$(uname -m)" \
  && case "$ARCH" in x86_64) GO_ARCH=amd64 ;; aarch64) GO_ARCH=arm64 ;; *) echo "Arquitectura no soportada: $ARCH" >&2; exit 1 ;; esac \
  && curl -fsSL "https://download.docker.com/linux/static/stable/${ARCH}/docker-${DOCKER_VERSION}.tgz" -o /tmp/docker.tgz \
  && tar -xzf /tmp/docker.tgz -C /tmp docker/docker \
  && mv /tmp/docker/docker /usr/local/bin/docker \
  && rm -rf /tmp/docker.tgz /tmp/docker \
  && mkdir -p /usr/local/lib/docker/cli-plugins /usr/libexec/docker/cli-plugins \
  && curl -fsSL "https://github.com/docker/compose/releases/download/${COMPOSE_VERSION}/docker-compose-linux-${ARCH}" \
      -o /usr/local/lib/docker/cli-plugins/docker-compose \
  && chmod +x /usr/local/lib/docker/cli-plugins/docker-compose \
  && ln -sf /usr/local/lib/docker/cli-plugins/docker-compose /usr/libexec/docker/cli-plugins/docker-compose \
  && curl -fsSL "https://github.com/AlexxIT/go2rtc/releases/download/${GO2RTC_VERSION}/go2rtc_linux_${GO_ARCH}" \
      -o /usr/local/bin/go2rtc \
  && chmod +x /usr/local/bin/go2rtc \
  && for bin in /usr/local/bin/docker /usr/local/lib/docker/cli-plugins/docker-compose /usr/local/bin/go2rtc; do \
       [ -s "$bin" ] || { echo "Downloaded binary is empty: $bin" >&2; exit 1; }; \
       [ "$(od -An -tx1 -N4 "$bin" | tr -d ' \n')" = "7f454c46" ] || { echo "Invalid ELF header: $bin" >&2; exit 1; }; \
     done \
  && /usr/local/bin/docker --version \
  && docker compose version \
  && /usr/local/bin/go2rtc --version
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared/package.json ./packages/shared/
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/apps/server/package.json ./apps/server/
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/server/drizzle ./apps/server/drizzle
COPY --from=build /app/apps/web/dist ./apps/web/dist
LABEL vigiarr.self="true"
# Version visible on inspection and in Updates (org.opencontainers.image.version).
ARG VERSION=0.0.0-dev
ARG REVISION=desconocida
ARG CREATED=
ARG SOURCE_URL=https://github.com/remussoare/vigiarr
ENV VIGIARR_BUILD_REVISION="$REVISION" \
    VIGIARR_BUILD_CREATED="$CREATED"
LABEL org.opencontainers.image.title="Vigiarr" \
      org.opencontainers.image.description="Self-hosted dashboard for smart home, Docker, media, server monitoring and automations" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.source="$SOURCE_URL" \
      org.opencontainers.image.version="$VERSION" \
      org.opencontainers.image.revision="$REVISION" \
      org.opencontainers.image.created="$CREATED"
RUN mkdir -p /data && chown node:node /data
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
# The script starts as root only to read the Docker socket's group and then immediately switches to the node user.
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
EXPOSE 8080
# /data is mounted explicitly by docker-compose.yml (no VOLUME directive here so ephemeral smartctl/helper task containers never leak anonymous volumes).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/server/dist/main.js"]
