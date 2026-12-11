#!/usr/bin/env bash
# Bootstrap the local cluster for YourSarthi: from nothing (or a half-set-up cluster) to Argo CD
# deploying everything from Git. Idempotent: run it again at any time.
#
#   scripts/bootstrap.sh                       Minikube + Secrets + Argo CD + the root app
#   REVISION=my-branch scripts/bootstrap.sh    deploy a branch instead of main (to try changes)
#
# What it does (everything after step 4 comes from Git, through Argo CD):
#   1. checks the tools (minikube, kubectl, helm, openssl, python3)
#   2. starts Minikube if it is not running and enables metrics-server (for the HPAs)
#   3. creates the namespaces and the Secrets, from the git-ignored .env at the repository root
#      (the same file Docker Compose uses; see .env.compose.example). Secrets never go to Git.
#   4. installs Argo CD with Helm and applies deploy/argocd/root-app.yaml
#   5. prints the URLs and the Argo CD admin password
#
# Settings (environment variables):
#   MINIKUBE_CPUS (4)  MINIKUBE_MEMORY (8192, MiB)  MINIKUBE_DISK (30g)
#   REPO_URL (this repository on GitHub)  REVISION (main)
#   ENV_FILE (.env at the repository root)
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"

MINIKUBE_CPUS=${MINIKUBE_CPUS:-4}
MINIKUBE_MEMORY=${MINIKUBE_MEMORY:-8192}
MINIKUBE_DISK=${MINIKUBE_DISK:-30g}
REPO_URL=${REPO_URL:-https://github.com/Hitanshu078/SPE-Project.git}
REVISION=${REVISION:-main}
ENV_FILE=${ENV_FILE:-$ROOT/.env}
ARGOCD_CHART_VERSION=10.20.9

APP_NS=yoursarthi
DATA_NS=data
MONITORING_NS=monitoring
ARGOCD_NS=argocd

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
info() { printf '    %s\n' "$*"; }
die() { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

# ── 1. Tools ──────────────────────────────────────────────────────────────────────────────────
step "Checking tools"
for tool in minikube kubectl helm openssl python3; do
  command -v "$tool" >/dev/null || die "$tool is not installed (see deploy/README.md#prerequisites)"
done
info "minikube $(minikube version --short), kubectl $(kubectl version --client -o json | python3 -c 'import json,sys;print(json.load(sys.stdin)["clientVersion"]["gitVersion"])'), helm $(helm version --short)"

# ── 2. Cluster ────────────────────────────────────────────────────────────────────────────────
step "Minikube"
if minikube status --format '{{.APIServer}}' 2>/dev/null | grep -q Running; then
  info "already running"
else
  minikube start --driver=docker --cpus="$MINIKUBE_CPUS" --memory="$MINIKUBE_MEMORY" \
    --disk-size="$MINIKUBE_DISK" --addons=metrics-server
fi
minikube addons enable metrics-server >/dev/null
kubectl config use-context minikube >/dev/null

# ── 3. Namespaces and Secrets ─────────────────────────────────────────────────────────────────
step "Secrets from ${ENV_FILE#"$ROOT"/}"
[ -f "$ENV_FILE" ] || die "$ENV_FILE not found. Create it: cp .env.compose.example .env (then choose passwords)"

# Read KEY=VALUE lines without executing the file.
declare -A ENV
while IFS= read -r line || [ -n "$line" ]; do
  [[ "$line" =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
  key=${BASH_REMATCH[1]}
  value=${BASH_REMATCH[2]}
  value=${value%$'\r'}
  # Strip one pair of surrounding quotes.
  if [[ "$value" =~ ^\"(.*)\"$ || "$value" =~ ^\'(.*)\'$ ]]; then value=${BASH_REMATCH[1]}; fi
  ENV[$key]=$value
done < "$ENV_FILE"

# Same fallbacks as docker-compose.yml, so both environments behave alike out of the box.
env_or() { local v=${ENV[$1]:-}; printf '%s' "${v:-$2}"; }
POSTGRES_PASSWORD=$(env_or POSTGRES_PASSWORD postgres-dev-only)
IDENTITY_DB_PASSWORD=$(env_or IDENTITY_DB_PASSWORD identity-dev-only)
ASSESSMENT_DB_PASSWORD=$(env_or ASSESSMENT_DB_PASSWORD assessment-dev-only)
EVALUATION_DB_PASSWORD=$(env_or EVALUATION_DB_PASSWORD evaluation-dev-only)
RABBITMQ_USER=$(env_or RABBITMQ_USER yoursarthi)
RABBITMQ_PASSWORD=$(env_or RABBITMQ_PASSWORD rabbit-dev-only)
S3_ACCESS_KEY_ID=$(env_or S3_ACCESS_KEY_ID yoursarthi)
S3_SECRET_ACCESS_KEY=$(env_or S3_SECRET_ACCESS_KEY minio-dev-only-secret)
GRAFANA_ADMIN_PASSWORD=$(env_or GRAFANA_ADMIN_PASSWORD grafana-dev-only)
GEMINI_API_KEY=$(env_or GEMINI_API_KEY '')
GHCR_USERNAME=$(env_or GHCR_USERNAME '')
GHCR_TOKEN=$(env_or GHCR_TOKEN '')
GIT_REPO_TOKEN=$(env_or GIT_REPO_TOKEN '')

[ ${#S3_SECRET_ACCESS_KEY} -ge 8 ] || die "S3_SECRET_ACCESS_KEY must be at least 8 characters (MinIO)"

# Percent-encode a value for use inside a URL (passwords may contain @, #, /...).
urlencode() { python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$1"; }

for ns in "$APP_NS" "$DATA_NS" "$ARGOCD_NS" "$MONITORING_NS"; do
  kubectl create namespace "$ns" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
done

# create-or-update: render the Secret client-side, then apply it.
apply_secret() {
  local ns=$1 name=$2
  shift 2
  kubectl -n "$ns" create secret generic "$name" "$@" --dry-run=client -o yaml \
    | kubectl apply -f - >/dev/null
  info "secret $ns/$name"
}

# Data services. Note: PostgreSQL applies these passwords only when its volume is first created.
apply_secret "$DATA_NS" postgres-credentials \
  --from-literal=POSTGRES_PASSWORD="$POSTGRES_PASSWORD" \
  --from-literal=IDENTITY_DB_PASSWORD="$IDENTITY_DB_PASSWORD" \
  --from-literal=ASSESSMENT_DB_PASSWORD="$ASSESSMENT_DB_PASSWORD" \
  --from-literal=EVALUATION_DB_PASSWORD="$EVALUATION_DB_PASSWORD"
apply_secret "$DATA_NS" rabbitmq-credentials \
  --from-literal=RABBITMQ_DEFAULT_USER="$RABBITMQ_USER" \
  --from-literal=RABBITMQ_DEFAULT_PASS="$RABBITMQ_PASSWORD"
apply_secret "$DATA_NS" object-store-credentials \
  --from-literal=MINIO_ROOT_USER="$S3_ACCESS_KEY_ID" \
  --from-literal=MINIO_ROOT_PASSWORD="$S3_SECRET_ACCESS_KEY"

# Grafana reads this only when its pod starts.
apply_secret "$MONITORING_NS" grafana-admin \
  --from-literal=admin-user=admin \
  --from-literal=admin-password="$GRAFANA_ADMIN_PASSWORD"

# Application: each service gets only its own database credentials.
PG_HOST="postgres.$DATA_NS.svc.cluster.local:5432"
for svc in identity assessment evaluation; do
  var="${svc^^}_DB_PASSWORD"
  apply_secret "$APP_NS" "$svc-db" \
    --from-literal=DATABASE_URL="postgres://yoursarthi_$svc:$(urlencode "${!var}")@$PG_HOST/${svc}_db"
done
apply_secret "$APP_NS" rabbitmq \
  --from-literal=AMQP_URL="amqp://$(urlencode "$RABBITMQ_USER"):$(urlencode "$RABBITMQ_PASSWORD")@rabbitmq.$DATA_NS.svc.cluster.local:5672"
apply_secret "$APP_NS" s3 \
  --from-literal=S3_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" \
  --from-literal=S3_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY"
if [ -n "$GEMINI_API_KEY" ]; then
  apply_secret "$APP_NS" gemini --from-literal=GEMINI_API_KEY="$GEMINI_API_KEY"
else
  kubectl -n "$APP_NS" delete secret gemini --ignore-not-found >/dev/null
  info "no GEMINI_API_KEY: the worker uses the mock grader"
fi

# Token-signing keys. Kept once created: replacing them would invalidate every session.
if kubectl -n "$APP_NS" get secret identity-jwt >/dev/null 2>&1; then
  info "secret $APP_NS/identity-jwt (kept)"
else
  keys=$(mktemp -d)
  trap 'rm -rf "$keys"' EXIT
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$keys/jwt-private.pem" 2>/dev/null
  openssl pkey -in "$keys/jwt-private.pem" -pubout -out "$keys/jwt-public.pem"
  apply_secret "$APP_NS" identity-jwt \
    --from-file=jwt-private.pem="$keys/jwt-private.pem" \
    --from-file=jwt-public.pem="$keys/jwt-public.pem"
fi

# Optional: pull credentials for private GHCR packages (a PAT with read:packages).
if [ -n "$GHCR_TOKEN" ]; then
  kubectl -n "$APP_NS" create secret docker-registry ghcr-pull \
    --docker-server=ghcr.io --docker-username="${GHCR_USERNAME:-token}" \
    --docker-password="$GHCR_TOKEN" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  info "secret $APP_NS/ghcr-pull"
fi

# ── 4. Argo CD and the root app ───────────────────────────────────────────────────────────────
step "Argo CD $ARGOCD_CHART_VERSION"
helm repo add argo https://argoproj.github.io/argo-helm --force-update >/dev/null
helm upgrade --install argocd argo/argo-cd --version "$ARGOCD_CHART_VERSION" \
  -n "$ARGOCD_NS" -f deploy/argocd/values.yaml --wait --timeout 10m >/dev/null
info "installed"

# Optional: read access for a private repository.
if [ -n "$GIT_REPO_TOKEN" ]; then
  kubectl -n "$ARGOCD_NS" apply -f - >/dev/null <<EOF
apiVersion: v1
kind: Secret
metadata:
  name: yoursarthi-repo
  labels:
    argocd.argoproj.io/secret-type: repository
stringData:
  type: git
  url: $REPO_URL
  username: git
  password: $GIT_REPO_TOKEN
EOF
  info "repository credentials for $REPO_URL"
fi

step "Root application ($REPO_URL @ $REVISION)"
sed -e "s#https://github.com/Hitanshu078/SPE-Project.git#$REPO_URL#g" \
    -e "s#targetRevision: main#targetRevision: $REVISION#g" \
    deploy/argocd/root-app.yaml | kubectl apply -f - >/dev/null
info "applied; Argo CD now deploys traefik, keda, monitoring, platform and yoursarthi from Git"

# ── 5. Access ─────────────────────────────────────────────────────────────────────────────────
IP=$(minikube ip)
PASSWORD=$(kubectl -n "$ARGOCD_NS" get secret argocd-initial-admin-secret \
  -o jsonpath='{.data.password}' 2>/dev/null | base64 -d || true)
step "Done"
cat <<EOF
    Argo CD      http://$IP:30081   (admin / ${PASSWORD:-<changed; see argocd-initial-admin-secret>})
    YourSarthi   http://$IP:30080   (once the yoursarthi app is Healthy)
    Grafana      http://$IP:30082   (admin / GRAFANA_ADMIN_PASSWORD from .env, default grafana-dev-only)
    Prometheus   http://$IP:30090

    Optional, for http://yoursarthi.local:   echo "$IP yoursarthi.local" | sudo tee -a /etc/hosts
    Watch the rollout:                       kubectl get applications -n argocd -w
EOF
