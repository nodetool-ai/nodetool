# syntax=docker/dockerfile:1-labs

FROM node:24.22.1-bookworm-slim AS deps

# Native build dependencies are only needed while installing/building packages.
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-venv python3-pip \
    build-essential pkg-config \
    ca-certificates \
    libsecret-1-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy package manifests first for better dependency-layer caching.
# --parents preserves the packages/<name>/ structure so npm resolves the whole
# workspace graph without hand-listing every package.json. Adding/removing a
# package needs no Dockerfile change. (Requires the dockerfile:1-labs frontend.)
# reliability/harness is a workspace outside packages/ (see the root
# package.json workspaces list) and a dependency of packages/cli, so its
# manifest has to come along or npm resolves the graph without it.
COPY package.json package-lock.json .npmrc ./
COPY --parents packages/*/package.json ./
COPY --parents reliability/*/package.json ./
COPY web/package.json web/
# The root postinstall rebuilds better-sqlite3 via this script (see the root
# package.json); it's re-included from the ignored electron/ tree in .dockerignore.
COPY electron/scripts/rebuild-native.mjs electron/scripts/rebuild-native.mjs

RUN npm ci

FROM deps AS build

COPY packages/ packages/
# tsconfig.build.json and packages/cli/tsconfig.json both reference
# reliability/harness as a TypeScript project, so tsc --build needs the sources.
COPY reliability/ reliability/
COPY scripts/ scripts/
COPY tsconfig*.json ./
COPY turbo.json ./
# video-nodes bundles the headless timeline render page from the web app's
# exporter (web/src/components/timeline/render), so the sources come along.
COPY web/src/ web/src/
COPY web/vite-node-stubs/ web/vite-node-stubs/
# The realtime compiler bundles this canonical native schema during its build.
COPY native/realtime/schema/plan-v1.schema.json native/realtime/schema/plan-v1.schema.json
# The game-renderer package reads the pinned Emscripten SDK version during its build.
COPY native/game/browser/emsdk.version native/game/browser/emsdk.version

RUN npm run build:packages

# Bundle the backend with esbuild (scripts/bundle-backend.mjs — the same
# bundler the Electron app uses; the server profile skips desktop-only natives
# like keytar and playwright, but stages webgpu, which every profile needs).
# The bundle is the entire backend runtime artifact:
# server.mjs, the staged external native/lazy packages, provider manifests,
# template examples + thumbnails, and the bundled migration runner — the image
# ships no workspace node_modules tree. esbuild itself resolves from
# /app/node_modules (hoisted from web's devDependency by the plain `npm ci` in
# the deps stage). verify-backend-bundle re-checks the staged layout so a
# staging regression fails the image build, not a deploy.
#
# The server profile also installs the optional runtime packages (PDF,
# Office, OCR and IMAP libraries the desktop app installs on demand) into
# /app/backend/optional-node; NODETOOL_OPTIONAL_NODE_MODULES below points the
# backend's optional-module loader at it.
#
# The bundler stages externals as _modules/ only because electron-builder
# globs exclude any "node_modules" dir; that constraint doesn't exist here, so
# rename it to node_modules and let server.mjs / db-migrate.mjs resolve their
# externals via normal Node resolution. Source maps are dev artifacts — drop.
RUN node scripts/bundle-backend.mjs --out /app/backend --profile server --with-migrate \
    && node scripts/verify-backend-bundle.mjs /app/backend --profile server \
    && mv /app/backend/_modules /app/backend/node_modules \
    && rm -f /app/backend/server.mjs.map /app/backend/db-migrate.mjs.map

COPY web/ web/
ARG WEB_BUILD_NODE_OPTIONS=--max-old-space-size=4096
# The web app learns its auth mode and public Supabase credentials from the
# backend at runtime via GET /api/config, so no VITE_* build args are needed
# here — configure the server (SUPABASE_URL/KEY/ANON_KEY) instead.
#
# .git is excluded from the build context (see .dockerignore), so vite.config.ts's
# git-based fallback can't resolve the commit/build number here — pass them in.
ARG GIT_COMMIT_HASH=unknown
ARG BUILD_NUMBER=0
ENV GIT_COMMIT_HASH=$GIT_COMMIT_HASH \
    BUILD_NUMBER=$BUILD_NUMBER
RUN cd web && NODE_OPTIONS="$WEB_BUILD_NODE_OPTIONS" npm run build \
    && find dist -name '*.map' -delete

FROM node:24.22.1-bookworm-slim AS runtime

# server.mjs is a bundle whose external native imports run before its own
# code, so the libuv pool size comes from here (packages/config/src/threadpool.ts).
ENV NODE_ENV=production \
    UV_THREADPOOL_SIZE=128 \
    NODETOOL_ENV=production \
    NODETOOL_HOST=docker \
    NODETOOL_STORAGE_AUTO_CLEANUP=1 \
    HOST=0.0.0.0 \
    STATIC_FOLDER=/app/web/dist \
    ASSET_FOLDER=/workspace/assets \
    VECTORSTORE_DB_PATH=/workspace/vectorstore.db \
    USERS_FILE=/workspace/users.json \
    HF_HOME=/workspace/hf-cache

# Runtime-only OS packages. Key management is provided through
# SECRETS_MASTER_KEY, not a system keychain inside the container.
#
# Beyond ca-certificates/curl (health check, downloads), this bakes in the
# CLIs that media operations (@nodetool-ai/runtime/media) and agent skill nodes
# (execute_bash) shell out to at runtime, so containers don't fail or install
# tools on every run.
#   ffmpeg            — audio/video decoding, encoding and filtering
#                     (@nodetool-ai/runtime/media) and yt-dlp muxing
#   git               — Git agent
#   postgresql-client-17 — psql/pg_dump for DATABASE_URL deployments, from
#                     PGDG: pg_dump refuses servers newer than itself, and
#                     bookworm ships 15 while docker-compose
#                     runs postgres:17.
#   jq/zip/unzip      — everyday shell plumbing for agents
#   mesa-vulkan-drivers — lavapipe, a software Vulkan device. The image nodes
#                     and the timeline compositor run their shaders on Dawn,
#                     which reaches the GPU only through a Vulkan ICD and
#                     bundles no software fallback of its own. With no ICD
#                     installed, `vkCreateInstance` fails outright
#                     (VK_ERROR_INCOMPATIBLE_DRIVER), every nodetool.image.*
#                     node dies on "No WebGPU adapter available" — crop and
#                     resize included — and nodetool.timeline.RenderTimeline
#                     drops to its rough cut. Containers have no GPU, so
#                     lavapipe is what makes all of them runnable at all.
#                     Pinned to bookworm-backports: bookworm ships Mesa 22.3,
#                     whose lavapipe Dawn rejects with "Vulkan
#                     shaderUniform*ArrayDynamicIndexing required" and still
#                     hands back a null adapter. 25.0 satisfies it.
#
# chromium (+ fonts/libs) backs the browser_* agent tools and the PDF output
# of the document conversion tools, which drive it over CDP from the host
# process. wget is a shell tool convenience.
RUN echo 'deb http://deb.debian.org/debian bookworm-backports main' \
      > /etc/apt/sources.list.d/backports.list \
    && apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl \
    && install -d /usr/share/postgresql-common/pgdg \
    && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
       https://www.postgresql.org/media/keys/ACCC4CF8.asc \
    && . /etc/os-release \
    && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" \
      > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update && apt-get install -y --no-install-recommends \
    wget \
    ffmpeg \
    git jq zip unzip \
    postgresql-client-17 \
    python3 python3-venv \
    chromium fonts-liberation fonts-noto-color-emoji \
    libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 \
    libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 \
    libgbm1 libpango-1.0-0 libcairo2 libasound2 \
    && apt-get install -y --no-install-recommends -t bookworm-backports \
    mesa-vulkan-drivers \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /workspace \
    && chown node:node /workspace

# chrome-launcher (browser_* agent tools) locates the system Chromium.
ENV CHROME_PATH=/usr/bin/chromium

# Optional runtime packages the server bundle installed (see the build stage).
ENV NODETOOL_OPTIONAL_NODE_MODULES=/app/backend/optional-node/node_modules

# Python tool venv on PATH for every execute_bash call: the PDF stack the PDF
# agent's prompt references, plus yt-dlp. The cloud profile drops the yt-dlp
# node and capability (docs/CLOUD_NODE_CURATION.md), but a self-hosted install
# runs this same image with NODETOOL_NODE_PROFILE=full and keeps both.
RUN python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir \
       yt-dlp==2026.8.19 pypdf==6.19.0 pdfplumber==0.11.10 \
       pypdfium2==5.14.0 reportlab==5.0.1 \
    && rm -rf /root/.cache
ENV PATH="/opt/venv/bin:$PATH"

# JS document library the PDF agents import from ad-hoc Node scripts.
# Installed globally with NODE_PATH set so require('pdf-lib') resolves from
# any workspace directory without a per-run npm install. NODE_PATH only
# affects CommonJS resolution as a last-resort fallback; the ESM server
# ignores it, so /app/backend/node_modules resolution is unchanged.
RUN npm install -g pdf-lib@1.17.1 && npm cache clean --force
ENV NODE_PATH=/usr/local/lib/node_modules

WORKDIR /app

# The backend bundle is self-contained: server.mjs + node_modules (staged
# externals) + manifests/examples/assets + db-migrate.mjs. web/dist is served
# by the server via STATIC_FOLDER (see ENV above) — no path assumptions.
#
# db-migrate.mjs stays inside backend/ because @nodetool-ai/models (inlined in
# it) imports better-sqlite3 at module top level, which must resolve from the
# adjacent backend/node_modules — even Postgres-only runs load it. Referenced
# by the entrypoint below and fly.toml's release_command.
#
# By default the entrypoint applies migrations on every boot (the migration
# lock keeps concurrent boots safe). Orchestrators that migrate once per
# release in a dedicated step — e.g. Fly's release_command — should set
# NODETOOL_MIGRATE_ON_BOOT=0 so the long-lived app machines don't each re-run
# the migrator on startup. See fly.toml.
COPY --from=build --chown=node:node /app/backend ./backend
COPY --from=build --chown=node:node /app/web/dist ./web/dist

# If no master key is configured, persist a generated 32-byte base64 key next
# to the SQLite database so encrypted secrets survive restarts when /workspace
# is mounted as a volume. For production, pass
# -e SECRETS_MASTER_KEY=$(openssl rand -base64 32).
RUN printf '%s\n' \
    '#!/bin/sh' \
    'set -eu' \
    'if [ -z "${DATABASE_URL:-}" ] && [ -z "${DB_PATH:-}" ]; then' \
    '  echo "ERROR: No database configured. Set DATABASE_URL (PostgreSQL) or DB_PATH (SQLite)." >&2' \
    '  exit 1' \
    'fi' \
    'KEY_FILE="${SECRETS_MASTER_KEY_FILE:-/workspace/.secrets_master_key}"' \
    'if [ -z "${SECRETS_MASTER_KEY:-}" ]; then' \
    '  mkdir -p "$(dirname "$KEY_FILE")"' \
    '  if [ ! -s "$KEY_FILE" ]; then' \
    '    umask 077' \
    '    node -e "process.stdout.write(require(\"crypto\").randomBytes(32).toString(\"base64\"))" > "$KEY_FILE"' \
    '  fi' \
    '  export SECRETS_MASTER_KEY="$(cat "$KEY_FILE")"' \
    'fi' \
    'if [ -n "${DATABASE_URL:-}" ] && [ "${NODETOOL_MIGRATE_ON_BOOT:-1}" != "0" ]; then' \
    '  echo "Applying database migrations..."' \
    '  node /app/backend/db-migrate.mjs' \
    'fi' \
    'exec "$@"' \
    > /usr/local/bin/docker-entrypoint.sh \
    && chmod +x /usr/local/bin/docker-entrypoint.sh

USER node

EXPOSE 7777

HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=5 \
    CMD curl -fsk https://localhost:7777/health \
     || curl -fs   http://localhost:7777/health \
     || exit 1

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "backend/server.mjs"]
