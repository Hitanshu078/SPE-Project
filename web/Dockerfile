# syntax=docker/dockerfile:1.7
#
# The React single-page app: built with Vite, served as static files by an unprivileged nginx.
#
#   docker build -f web/Dockerfile -t yoursarthi/web .
#
# The build context is the repository root (the app imports @yoursarthi/contracts from source).
# nginx only serves files. In Kubernetes the ingress sends /api and /socket.io straight to the
# services; for Docker Compose, infra/docker/web/dev-proxy.conf is mounted to do the same.

ARG NODE_IMAGE=node:22-alpine
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged:mainline-alpine

# ── 1. build ────────────────────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS build
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/common/package.json packages/common/
COPY services/identity-service/package.json services/identity-service/
COPY services/assessment-service/package.json services/assessment-service/
COPY services/evaluation-service/package.json services/evaluation-service/
COPY web/package.json web/

RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund --workspace=@yoursarthi/web

COPY packages/contracts packages/contracts
COPY web web

# Source maps are useful in development but would publish the full source code, so they are
# left out of the image.
RUN npm run build --workspace=@yoursarthi/web \
 && find web/dist -name '*.map' -delete

# ── 2. runtime ──────────────────────────────────────────────────────────────────────────────
FROM ${NGINX_IMAGE} AS runtime

LABEL org.opencontainers.image.source="https://github.com/Hitanshu078/SPE-Project" \
      org.opencontainers.image.title="yoursarthi-web" \
      org.opencontainers.image.description="YourSarthi web frontend"

# The upstream nginx image is rebuilt less often than Alpine publishes security fixes, so apply
# them here (the CI image scan fails on fixable HIGH/CRITICAL vulnerabilities).
USER root
RUN apk upgrade --no-cache

COPY web/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/web/dist /usr/share/nginx/html

# nginx-unprivileged already runs as user 101 and listens on 8080 (no root needed for a port
# above 1024). Restated here so it is visible in the Dockerfile.
USER 101
EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/healthz"]
