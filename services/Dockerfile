# syntax=docker/dockerfile:1.7
#
# One Dockerfile for every backend service (identity, assessment, evaluation). The service is
# chosen with a build argument, so all three images are built the same way and cannot drift apart
# (the same idea as the single generic Helm chart).
#
#   docker build -f services/Dockerfile --build-arg SERVICE=identity-service   --build-arg PORT=4001 -t yoursarthi/identity-service .
#   docker build -f services/Dockerfile --build-arg SERVICE=assessment-service --build-arg PORT=4002 -t yoursarthi/assessment-service .
#   docker build -f services/Dockerfile --build-arg SERVICE=evaluation-service --build-arg PORT=4003 -t yoursarthi/evaluation-service .
#
# The build context is the repository root (the services share packages/common and
# packages/contracts through npm workspaces). The root .dockerignore keeps it small.
#
# Stages:
#   1. build      all dependencies of the service and its shared packages, compile TypeScript
#   2. prod-deps  production dependencies only (no TypeScript, Vitest, ESLint...)
#   3. runtime    Node + prod-deps + compiled JavaScript + SQL migrations, running as non-root
#
# One image, several commands (Kubernetes picks the command, nothing is rebuilt):
#   node dist/server.js               the HTTP API (default)
#   node dist/worker.js               evaluation-service only: the queue worker that KEDA scales
#   node dist/db/migrate-cli.js up    apply database migrations (run as an initContainer)

ARG NODE_IMAGE=node:22-alpine

# ── 1. build ────────────────────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS build
ARG SERVICE
RUN test -n "$SERVICE" || (echo "Pass --build-arg SERVICE=<identity-service|assessment-service|evaluation-service>" && exit 1)
WORKDIR /app

# Manifests first, so the slow `npm ci` layer is reused until a dependency changes. Every
# workspace manifest is copied because npm checks the lockfile against all of them.
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/common/package.json packages/common/
COPY services/identity-service/package.json services/identity-service/
COPY services/assessment-service/package.json services/assessment-service/
COPY services/evaluation-service/package.json services/evaluation-service/
COPY web/package.json web/

# Only the workspaces this image needs, including their dev dependencies (TypeScript, @types).
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund \
      --workspace=@yoursarthi/contracts \
      --workspace=@yoursarthi/common \
      --workspace=@yoursarthi/${SERVICE}

COPY packages/contracts packages/contracts
COPY packages/common packages/common
COPY services/${SERVICE} services/${SERVICE}

# Shared packages first: the service compiles against their generated type declarations.
RUN npm run build --workspace=@yoursarthi/contracts \
 && npm run build --workspace=@yoursarthi/common \
 && npm run build --workspace=@yoursarthi/${SERVICE}

# ── 2. prod-deps ────────────────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS prod-deps
ARG SERVICE
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/common/package.json packages/common/
COPY services/identity-service/package.json services/identity-service/
COPY services/assessment-service/package.json services/assessment-service/
COPY services/evaluation-service/package.json services/evaluation-service/
COPY web/package.json web/
# The shared packages' runtime dependencies (pg, jose, prom-client...) come in through the
# service's dependency on them. Native modules (argon2) use their bundled musl prebuilds.
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --no-audit --no-fund --workspace=@yoursarthi/${SERVICE}

# ── 3. runtime ──────────────────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS runtime
ARG SERVICE
ARG PORT=3000

LABEL org.opencontainers.image.source="https://github.com/Hitanshu078/SPE-Project" \
      org.opencontainers.image.title="yoursarthi-${SERVICE}" \
      org.opencontainers.image.description="YourSarthi ${SERVICE}"

# tini runs as PID 1: it forwards SIGTERM to Node (the services shut down gracefully on it)
# and reaps zombie processes.
# The runtime only runs `node`, so the package managers bundled with the base image (npm, npx,
# corepack, yarn) are removed: less to attack, and their own dependencies (tar, cross-spawn...)
# no longer fail the CI image scan.
RUN apk add --no-cache tini \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg

ENV NODE_ENV=production \
    PORT=${PORT}
WORKDIR /app

# Files stay owned by root and are only readable by the app user, so a compromised process
# cannot rewrite its own code.
# The whole tree, because some dependencies are installed under the service's own node_modules.
COPY --from=prod-deps /app ./
COPY --from=build /app/packages/contracts/dist packages/contracts/dist
COPY --from=build /app/packages/common/dist packages/common/dist
COPY --from=build /app/services/${SERVICE}/dist services/${SERVICE}/dist
COPY services/${SERVICE}/migrations services/${SERVICE}/migrations

WORKDIR /app/services/${SERVICE}

# The "node" user of the official image, by number: Kubernetes' runAsNonRoot can only verify
# a numeric user.
USER 1000:1000

EXPOSE ${PORT}

# Used by `docker run` and Docker Compose; Kubernetes uses its own probes on the same endpoint.
# The evaluation worker serves health on WORKER_HEALTH_PORT instead, so set HEALTHCHECK_PORT
# for it.
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.HEALTHCHECK_PORT || process.env.PORT) + '/health/live').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--enable-source-maps", "dist/server.js"]
