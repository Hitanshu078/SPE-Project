# CI/CD and deployment

A change merged to `main` reaches the local Kubernetes cluster with no manual step:

```mermaid
flowchart LR
  dev[git push / merge to main] --> ci
  subgraph ci [GitHub Actions: ci.yml]
    direction TB
    q[lint, format, typecheck] --> g{gate}
    s[Trivy: dependencies + secrets] --> g
    so[SonarCloud] --> g
    svc[per changed workload:<br/>unit + integration tests,<br/>image build, Trivy image scan,<br/>push, SBOM, Cosign sign] --> g
    ch[Helm lint, kubeconform,<br/>Trivy misconfig] --> g
    g --> p[promote: commit new tags to<br/>deploy/envs/local/image-tags.yaml]
  end
  svc -- sha-xxxxxxx images --> ghcr[(GHCR)]
  p -- deploy commit --> git[(GitHub repo)]
  subgraph cluster [Minikube]
    argo[Argo CD] -- polls every 60s --> git
    argo -- helm render + apply --> app[YourSarthi pods]
    app -- pull --> ghcr
    argo -- PostSync --> smoke[smoke-test Job]
  end
```

CI never holds cluster credentials. It publishes images and records what should run in Git;
Argo CD, inside the cluster, pulls that state and applies it (pull-based GitOps). That's why a
laptop that GitHub can't reach can still be deployed to automatically.

- [What runs when](#what-runs-when)
- [The gates](#the-gates)
- [One-time setup on GitHub](#one-time-setup-on-github)
- [The local cluster](#the-local-cluster)
- [Monitoring](#monitoring)
- [Day to day](#day-to-day): deploy, roll back, release
- [Repository layout](#repository-layout)
- [Measured numbers](#measured-numbers)
- [Troubleshooting](#troubleshooting)

## What runs when

| Trigger                         | Workflow       | What happens                                                                                                                                                 |
| ------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pull request to `main`          | `ci.yml`       | Every gate. Images are built and scanned but not pushed. Nothing is deployed.                                                                                |
| Push / merge to `main`          | `ci.yml`       | Every gate, then each changed workload's image is pushed to GHCR as `sha-<commit>`, gets an SBOM and a Cosign signature, and `promote` commits the new tags. |
| Manual run (`build_all`)        | `ci.yml`       | Same as a push, for every workload (for example after the first setup).                                                                                      |
| Deploy commit in `deploy/envs/` | Argo CD        | Renders the charts, applies changes in sync-wave order, waits for health, runs the smoke test. Drift from Git (for example a `kubectl edit`) is reverted.    |
| Manual run                      | `rollback.yml` | Reverts the latest `deploy(local):` commit not yet rolled back; Argo CD syncs the previous images. Run again to step back further.                           |
| Tag `vX.Y.Z`                    | `release.yml`  | Gives the images recorded at that commit a version tag (no rebuild), signs them, and creates a GitHub Release with their SBOMs.                              |
| Weekly                          | Dependabot     | Pull requests for npm, GitHub Actions and Docker base-image updates; each goes through the gates.                                                            |

**Only what changed is built.** `dorny/paths-filter` maps paths to workloads: a change under
`services/identity-service/` builds only that service; a change to `packages/common/`, the
lockfile or the pipeline itself rebuilds everything that depends on it.

## The gates

Every job feeds the single `gate` job, which is the only status check branch protection needs.

| Gate                     | Tool                                              | Blocks the merge when                                                                                               |
| ------------------------ | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Formatting, lint, types  | Prettier, ESLint (type-aware), `tsc`              | any file is unformatted, any lint error, any type error in any workspace                                            |
| Node compatibility       | `scripts/check-engines.mjs`                       | a dependency doesn't support Node 22                                                                                |
| Unit tests               | Vitest                                            | any test fails                                                                                                      |
| Integration tests        | Vitest + Supertest + PostgreSQL 16                | any test fails. Each run also migrates the database all the way down and up again, proving every migration reverses |
| Dependencies and secrets | Trivy `fs`                                        | a HIGH/CRITICAL vulnerability with a fix available, or a committed secret. Full results go to the Security tab      |
| Static analysis          | SonarCloud quality gate                           | the quality gate fails (runs once `SONAR_TOKEN` is set)                                                             |
| Container image          | Trivy `image`                                     | the built image has a fixable HIGH/CRITICAL vulnerability. Nothing is pushed until this passes                      |
| Kubernetes manifests     | `helm lint --strict`, kubeconform, Trivy `config` | a chart doesn't render, an object doesn't match the Kubernetes/CRD schema, or a HIGH/CRITICAL misconfiguration      |

After deployment, three more checks protect the running app: readiness probes with
`maxUnavailable: 0` (a broken image never receives traffic; the old pods keep serving), a
`progressDeadlineSeconds` that marks a stuck rollout Degraded in Argo CD, and the PostSync
`smoke-test` Job (health of every service, the JWKS, and each ingress route).

Accepted scanner findings live in `.trivyignore`, each with its reason.

**Supply chain.** Images are signed with Cosign in keyless mode: the signature is bound to this
repository's workflow identity through GitHub's OIDC token and recorded in the public Rekor log,
so there is no signing key to store or leak. Verify an image:

```bash
cosign verify ghcr.io/hitanshu078/yoursarthi/identity-service:sha-abc1234 \
  --certificate-identity-regexp 'https://github.com/Hitanshu078/SPE-Project/.github/workflows/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

The CycloneDX SBOM is attached to the image as a signed attestation (`cosign verify-attestation
--type cyclonedx ...`) and uploaded as a workflow artifact.

## One-time setup on GitHub

1. **Merge the pipeline.** The first push to `main` that touches the workflows builds every
   workload (a pipeline change rebuilds everything), pushes the images and commits their tags.
   Until then, `image-tags.yaml` holds `pending-first-ci-run` and the app pods can't start. To
   redeploy everything later, run **Actions → ci → Run workflow** with `build_all`.

2. **Let the cluster pull the images.** New GHCR packages are private. Either make the four
   packages public (**your profile → Packages → yoursarthi/… → Package settings → Change
   visibility**), or create a personal access token with `read:packages` and put it in `.env`
   as `GHCR_USERNAME=<github user>` and `GHCR_TOKEN=<token>`, then re-run `scripts/bootstrap.sh`.

3. **Protect `main`** (**Settings → Rules → Rulesets → New branch ruleset**, target `main`):
   require a pull request with 1 approval and Code Owner review, require the status check
   **`gate`**, block force pushes. Use merge commits, so each member's commits stay visible.

   The `promote` and `rollback` jobs push to `main`. If the ruleset applies to everyone, give
   them a deploy key that bypasses it:

   ```bash
   ssh-keygen -t ed25519 -N '' -C yoursarthi-deploy -f deploy_key
   ```

   Add `deploy_key.pub` under **Settings → Deploy keys** with write access, store the private
   key `deploy_key` as the repository secret **`DEPLOY_KEY`**, add **Deploy keys** to the
   ruleset's bypass list, then delete both files. Without `DEPLOY_KEY` the jobs push with the
   workflow token, which works only while `main` accepts pushes from Actions.

4. **SonarCloud (optional, recommended).** Sign in at <https://sonarcloud.io> with GitHub, import
   this repository, set **Administration → Analysis Method → Automatic analysis** to off, and
   store the token it gives you as the secret **`SONAR_TOKEN`**. If the organization or project
   key differ from `hitanshu078` / `Hitanshu078_SPE-Project`, set the repository variables
   `SONAR_ORGANIZATION` / `SONAR_PROJECT_KEY`. Until the token exists, the job passes with a
   notice.

5. **Code Owners.** Add the second team member's GitHub username to `.github/CODEOWNERS`.

## The local cluster

### Prerequisites

| Tool             | Version tested | Install                                    |
| ---------------- | -------------- | ------------------------------------------ |
| Docker           | 29             | <https://docs.docker.com/engine/install/>  |
| Minikube         | 1.39           | <https://minikube.sigs.k8s.io/docs/start/> |
| kubectl          | 1.35+          | <https://kubernetes.io/docs/tasks/tools/>  |
| Helm             | 4.3            | <https://helm.sh/docs/intro/install/>      |
| openssl, python3 | any            | preinstalled on most Linux distributions   |

**Minimum host: 16 GB RAM, 4 cores, 20 GB free disk.** The cluster gets 8 GB by default
(`MINIKUBE_MEMORY`). Measured at idle, the whole node uses about 3 GiB, of which Kubernetes
itself is about 1.3 GiB (measured before the monitoring stack was added); the rest leaves room for the evaluation workers that KEDA adds under
load (up to 8 × 384 MiB).

### Bootstrap

```bash
cp .env.compose.example .env      # once: choose passwords (the same file Docker Compose uses)
scripts/bootstrap.sh
```

The script is idempotent. It starts Minikube, creates the namespaces and every Secret from
`.env` (secrets never go to Git; the JWT signing keys are generated once and then kept),
installs Argo CD, and applies `deploy/argocd/root-app.yaml`. Everything else comes from Git
through Argo CD, in this order (sync waves):

| Wave | Argo CD app     | Namespace    | Contents                                                            |
| ---- | --------------- | ------------ | ------------------------------------------------------------------- |
| −3   | `traefik`       | `traefik`    | ingress controller (NodePort 30080)                                 |
| −3   | `keda`          | `keda`       | event-driven autoscaler                                             |
| −3   | `monitoring`    | `monitoring` | Prometheus, Alertmanager, Grafana (kube-prometheus-stack)           |
| −2   | `observability` | `monitoring` | our dashboards, alert rules, RabbitMQ scrape config                 |
| −1   | `platform`      | `data`       | PostgreSQL (pgvector), RabbitMQ, MinIO object store                 |
| 0    | `yoursarthi`    | `yoursarthi` | the web app, three APIs, the evaluation worker, ingress, smoke test |

When it finishes it prints:

- **YourSarthi:** `http://<minikube ip>:30080` (or add `<minikube ip> yoursarthi.local` to
  `/etc/hosts` and use `http://yoursarthi.local`)
- **Argo CD:** `http://<minikube ip>:30081`, user `admin`, password printed by the script

To try a branch before merging it: `REVISION=my-branch scripts/bootstrap.sh`. A cold start
(`minikube delete`, then bootstrap) is the reproducibility test: the whole cluster comes back from
Git plus `.env`.

### How workloads are defined

- `deploy/charts/microservice` is a generic chart: Deployment with startup/liveness/readiness
  probes, migrations as an initContainer, non-root read-only containers, memory limits but no CPU
  limits, rolling updates with `maxUnavailable: 0`, and optional Service, HPA, KEDA ScaledObject
  and ServiceMonitor.
- `deploy/charts/yoursarthi` instantiates it once per workload (aliases `web`,
  `identity-service`, `assessment-service`, `evaluation-service`, `evaluation-worker`) and adds
  the shared ConfigMaps, the Ingress, the KEDA TriggerAuthentication and the smoke test.
- `deploy/envs/local/values.yaml` holds what is specific to this cluster (replicas, autoscaling,
  origins); `deploy/envs/local/image-tags.yaml` is the only file CI writes.

## Monitoring

Everything is installed by Argo CD and kept in Git; nothing is configured by hand in Grafana.

- **Grafana:** `http://<minikube ip>:30082`, user `admin`, password `GRAFANA_ADMIN_PASSWORD` from
  `.env` (default `grafana-dev-only`)
- **Prometheus:** `http://<minikube ip>:30090` (targets under **Status**, rules under **Alerts**)

If the Minikube IP is not reachable (Docker Desktop), use
`kubectl -n monitoring port-forward svc/grafana 3000:80`.

| Dashboard                           | Shows                                                                                               |
| ----------------------------------- | --------------------------------------------------------------------------------------------------- |
| YourSarthi / Services               | request rate, errors and latency per service, the running image tag, ready pods, CPU and memory     |
| YourSarthi / Evaluation autoscaling | queue depth against worker count, grading outcomes and duration, dead letters, LLM calls and tokens |

kube-prometheus-stack adds its own cluster dashboards and alerts (crash loops, failed scrapes...).
Its `Watchdog` alert always fires, on purpose: it proves that alerting works.

| Alert                         | Fires when                                                   |
| ----------------------------- | ------------------------------------------------------------ |
| `ServiceDown`                 | a service has had no available pod for 1 minute              |
| `HighErrorRate`               | over 5% of a service's requests return 5xx for 2 minutes     |
| `HighLatency`                 | a service's p95 latency is over 1 s for 5 minutes            |
| `EvaluationDeadLetters`       | a grading job used up its retries                            |
| `EvaluationQueueBacklog`      | over 100 sheets have been waiting for 5 minutes              |
| `EvaluationWorkersNotScaling` | sheets are queued but no worker has been ready for 2 minutes |

**How metrics get there.** Each service exposes `/metrics` (`packages/common/src/metrics.ts`). The
microservice chart creates a ServiceMonitor for it, or a PodMonitor for the worker, which has no
Service. RabbitMQ is scraped on `/metrics/detailed` for per-queue numbers. The ingress does not
route `/metrics`, so it is reachable only inside the cluster.

**Change a dashboard.** Edit it in Grafana, export the JSON over the file in
`deploy/charts/observability/files/dashboards/`, and merge it. Prometheus keeps 2 days of data and
has no volume, so history is lost when its pod restarts.

**Upgrading a cluster that predates monitoring:** re-run `scripts/bootstrap.sh`. It creates the
`grafana-admin` Secret, without which Grafana cannot start.

## Day to day

**Deploy.** Merge a pull request. Watch **Actions** (the run summary lists the images, sizes and
signatures), then the `deploy(local): sha-… …` commit appears on `main`, and Argo CD rolls it out
within about a minute (**Refresh** in the UI skips the wait). `kubectl -n yoursarthi get pods -w`
shows the rolling update.

**Roll back.** **Actions → rollback → Run workflow**, with a reason. It reverts the latest
deployment commit; Argo CD restores the previous images. Each run steps back one deployment. Note
that `argocd app rollback` is refused while auto-sync is on, and Git would win anyway: in GitOps
the rollback is a commit.

**Release.** `git tag v1.0.0 && git push origin v1.0.0` tags the exact images running at that
commit as `v1.0.0` and publishes a GitHub Release with their SBOMs.

**See a gate block something.** Open a PR that breaks a test, or one that adds an old package
with a known HIGH CVE: the `gate` check goes red and the merge button stays disabled.

**See self-healing.** `kubectl -n yoursarthi scale deploy web --replicas=3`. Argo CD puts it back
to the Git value within seconds.

## Repository layout

```
.github/
  workflows/ci.yml        change detection, quality, security, sonar, per-workload matrix, gate, promote
  workflows/_service.yml  reusable: tests, image build, image scan, push, SBOM, sign (one workload)
  workflows/_chart.yml    reusable: helm lint, render, kubeconform, trivy config
  workflows/release.yml   vX.Y.Z tag: retag verified images, sign, GitHub Release
  workflows/rollback.yml  revert the last deployment commit
  dependabot.yml, CODEOWNERS, pull_request_template.md
deploy/
  charts/microservice/    generic workload chart
  charts/yoursarthi/      umbrella chart: one alias per workload, ingress, config, smoke test
  charts/observability/   Grafana dashboards, alert rules, RabbitMQ ServiceMonitor
  charts/platform/        PostgreSQL, RabbitMQ, object store (StatefulSets)
  envs/local/             values.yaml, platform-values.yaml, image-tags.yaml (CI-owned)
  argocd/values.yaml      Argo CD settings (60 s polling, app-of-apps health)
  argocd/root-app.yaml    the one manifest applied by hand (by bootstrap.sh)
  argocd/apps/            app of apps: traefik, keda, platform, yoursarthi
scripts/bootstrap.sh      cluster + Secrets + Argo CD, idempotent
.trivyignore              reviewed scanner exceptions, each with its reason
```

## Measured numbers

Measured on the development laptop (Minikube 1.39, Kubernetes 1.37, docker driver):

| Metric                                                            | Value                                    |
| ----------------------------------------------------------------- | ---------------------------------------- |
| Image size, compressed (identity / assessment / evaluation / web) | 69 / 69 / 77 / 33 MB                     |
| Cold start: bootstrap to all five Argo CD apps Healthy            | about 9 min (most of it image pulls)     |
| Deploy commit to new pods serving (rolling update + smoke test)   | 1–3.5 min (mostly waiting for the poll)  |
| Rollback commit to previous pods serving                          | about 1 min                              |
| Drift (`kubectl scale`) reverted by self-heal                     | about 5 s                                |
| Node memory at idle (everything above running)                    | about 3 GiB, before monitoring was added |

Fill in the GitHub Actions durations (cold and warm cache) from the run history once the pipeline
has run a few times.

## Troubleshooting

| Symptom                                                 | Cause and fix                                                                                                                                                             |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App pods `ImagePullBackOff`, tag `pending-first-ci-run` | CI has not deployed yet: run **ci** with `build_all` on `main`.                                                                                                           |
| App pods `ImagePullBackOff`, tag `sha-…`                | The GHCR packages are private: make them public or set `GHCR_TOKEN` in `.env` and re-run bootstrap (step 2 of the setup).                                                 |
| `promote` fails with "Could not push"                   | `main` is protected and the job has no bypass: add the `DEPLOY_KEY` (step 3).                                                                                             |
| `yoursarthi` app stays Progressing                      | `kubectl -n yoursarthi get pods` and `kubectl -n yoursarthi logs job/smoke-test`. A pod that is not Ready usually can't reach a data service: check the `data` namespace. |
| A Secret changed in `.env`                              | Re-run `scripts/bootstrap.sh`, then `kubectl -n yoursarthi rollout restart deploy`. Database passwords apply only to a new PostgreSQL volume.                             |
| Argo CD is slow to notice a commit                      | It polls every 60 s. Press **Refresh** on the app, or `kubectl -n argocd annotate app yoursarthi argocd.argoproj.io/refresh=normal --overwrite`.                          |
