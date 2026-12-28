# Self-hosted Spoonjoy: the production Worker build in Cloudflare's workerd, through Miniflare.
# Build context: the repository root, after `pnpm run build` (the .github/workflows/self-host-image.yml
# build job). One volume (/data: database, photos, cook sessions, session secret), one port (8080).
FROM node:22.23.5-trixie-slim@sha256:68c76cfad89921b927eae28ba21407475e29d0ce450afcdbe70c1532db042b64

ARG SPOONJOY_VERSION=dev
# workerd verifies the Worker's outbound HTTPS (Apple's sign-in keys, AI providers, OAuth) against
# the system's CA certificates, which the slim base leaves out.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates patch \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app/self-host
COPY self-host/package.json self-host/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
# The fix pnpm gives the app's own Miniflare, which npm doesn't apply (#944).
COPY patches/miniflare@4.20260507.1.patch /tmp/miniflare.patch
RUN patch -p1 -d node_modules/miniflare < /tmp/miniflare.patch

WORKDIR /app
COPY build ./build
COPY migrations ./migrations
COPY self-host/*.mjs ./self-host/
RUN echo '{"type":"module"}' > build/server/package.json \
  && mkdir -p /data && chown node:node /data

ENV NODE_ENV=production DATA_DIR=/data PORT=8080 SPOONJOY_VERSION=${SPOONJOY_VERSION}
LABEL org.opencontainers.image.title="Spoonjoy" \
  org.opencontainers.image.description="Self-hosted Spoonjoy: your recipes, cookbooks and shopping list on your own server." \
  org.opencontainers.image.source="https://github.com/spoonjoy/spoonjoy-v2" \
  org.opencontainers.image.version="${SPOONJOY_VERSION}"

USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD ["node", "/app/self-host/healthcheck.mjs"]
CMD ["node", "/app/self-host/server.mjs"]
