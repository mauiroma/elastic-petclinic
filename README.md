# elastic-petclinic-edot

Demo of **EDOT (Elastic Distribution of OpenTelemetry)** on Kubernetes: a polyglot PetClinic (Angular, Spring Boot, .NET, Go, Python, Redis, Kafka), fully instrumented and visible in Elastic Observability (traces, logs, service map, browser RUM).

> Unofficial demo: it is not an Elastic product. It started from the [spring-petclinic-rest](https://github.com/spring-petclinic/spring-petclinic-rest) and [spring-petclinic-angular](https://github.com/spring-petclinic/spring-petclinic-angular) projects (Apache License 2.0) and was then extended: Envoy frontend proxy, a visits microservice in .NET with Redis, Kafka, a Go notification service, a Python billing service, a Locust load generator, a MySQL option, EDOT instrumentation and a Helm chart. See [Credits](#credits).

| Component | What it is | How it is instrumented |
|---|---|---|
| [angular](./angular/) | Angular SPA, served by a static nginx behind **Envoy** | **EDOT Browser SDK** (RUM) + Envoy tracing |
| [rest-spring](./rest-spring/) | Spring Boot REST API: owners, pets, vets (H2 in-memory DB, or MySQL) | **EDOT Operator** auto-instrumentation (Java agent injected via pod annotation) |
| [visits-dotnet](./visits-dotnet/) | **.NET 10** minimal API that manages the visits, stored in **Redis** | **EDOT Operator** auto-instrumentation (.NET agent injected via pod annotation): ASP.NET Core, Redis, Kafka |
| [visit-notification-go](./visit-notification-go/) | **Go** consumer: reads "visit created" events from **Kafka** and notifies the vet (for now a log line) | **OpenTelemetry Go SDK** (traces + logs over OTLP), trace context propagated through Kafka headers |
| [billing-python](./billing-python/) | **Python (FastAPI)** billing: one invoice per "visit created" Kafka event (price by vet specialty), stored in **Redis**; "Invoices" page in the UI | **EDOT Operator** auto-instrumentation (Python agent injected via pod annotation) |
| [loadgen-locust](./loadgen-locust/) | **Locust** load generator: browses owners and vets, adds/deletes visits, and triggers a few errors, through the frontend | none needed: the traffic it creates is traced starting from Envoy |

The services log verbosely (one line per request and per service call, SQL / Redis / Kafka operations, with `trace_id` / `span_id`) so that **Logs** in Kibana are rich and correlated with traces.

Auto-instrumentation is used wherever possible: the OpenTelemetry Operator injects the agent into the **REST** (Java), **visits** (.NET) and **billing** (Python) pods through the `instrumentation.opentelemetry.io/inject-*` annotations, with no OpenTelemetry code in the apps. The **Go** service uses the OpenTelemetry Go SDK instead: Go auto-instrumentation is eBPF based and needs a privileged sidecar, so for now it is instrumented in code.

The REST service differs from the original only in its log statements and in a `GET /petclinic/api/trigger-error` endpoint that throws on purpose, handy to test error observability. It makes no outgoing calls except to its database; the visits live in the .NET service (Redis).

## Architecture

```mermaid
graph LR
    Browser["🌐 Browser<br/>(Angular + EDOT Browser SDK)"]

    subgraph K8S["Kubernetes — namespace: petclinic"]
        subgraph FE["Pod: frontend"]
            Envoy["Envoy :8080<br/>routing + tracing"]
            Static["static nginx :8081<br/>Angular files"]
        end
        Rest["Pod: rest :9966<br/>Spring Boot + EDOT Java agent"]
        Visits["Pod: visits :8080<br/>.NET + EDOT auto-instr."]
        Redis[("Redis<br/>visits")]
        Kafka[("Kafka<br/>topic visits.created")]
        Notif["Pod: visit-notification<br/>Go + OTel Go SDK"]
        Billing["Pod: billing :8080<br/>Python + EDOT auto-instr."]
    end

    Collector["EDOT Collector<br/>(opentelemetry-operator-system)"]
    Elastic["Elastic Observability"]

    Browser -->|"HTTP (NodePort 30081)"| Envoy
    Envoy -->|"/petclinic/"| Static
    Envoy -->|"/petclinic/api/ (owners, pets, vets)"| Rest
    Envoy -->|"/petclinic/api/visits"| Visits
    Visits --> Redis
    Visits -->|"visit created"| Kafka
    Kafka --> Notif
    Kafka --> Billing
    Billing --> Redis
    Billing -->|"pet / vet names"| Rest
    Envoy -->|"/petclinic/api/invoices"| Billing
    Notif -->|"pet / vet names"| Rest
    Browser -.->|"RUM via /otel/"| Envoy
    Envoy -.->|"/otel/ + Envoy traces"| Collector
    Rest -.->|"traces, metrics, logs"| Collector
    Visits -.->|"traces, metrics, logs"| Collector
    Notif -.->|"traces, logs"| Collector
    Billing -.->|"traces, metrics, logs"| Collector
    Collector --> Elastic
```

Only the frontend is exposed. The browser calls the relative URL `/petclinic/api/` and Envoy forwards it: `visits` and `owners/{id}/pets/{id}/visits` go to the **visits** service, `invoices` to **billing**, everything else to **rest**. No CORS and no second public endpoint.

When a visit is added, the visits service publishes a `visit.created` event on the Kafka topic `visits.created`; **visit-notification** consumes it, asks the REST API for the pet and vet names and writes the "notification" to its log:

```
NOTIFICATION to vet Helen Leary (#2): a visit for pet Leo (#1) has been added on 2026-12-31 (Dental check)
```

```bash
kubectl logs -f deploy/visit-notification -n petclinic
```

The same event is consumed by **billing**, which asks the REST API for the pet, its owner and the vet, prices the visit by the vet's most expensive specialty (radiology 90, dentistry 80, surgery 120, otherwise 40 EUR) and stores one invoice in Redis. The **Invoices** page of the UI lists them, with totals per vet and a "Mark as paid" button; the API is `/petclinic/api/invoices` (`/summary`, `/{id}`, `POST /{id}/pay`, `DELETE /{id}`). Billing and visit-notification are two consumer groups on the same topic, so one visit produces a single trace that reaches both.

```bash
kubectl logs -f deploy/billing -n petclinic
```

When you add a visit you choose the **veterinarian**; in the *Veterinarians* page each vet shows the number of upcoming visits and, when selected, the list (served by the .NET service).

## Quick start

### 1. Prerequisites

- A Kubernetes cluster with `kubectl` and `helm` pointed at it — [minikube](https://minikube.sigs.k8s.io/) is enough.
- An Elastic deployment ([Elastic Cloud](https://cloud.elastic.co/) or [start-local](https://www.elastic.co/guide/en/elasticsearch/reference/current/run-elasticsearch-locally.html)).
- The **EDOT Operator + collector** installed on the cluster, following the [official guide](https://www.elastic.co/docs/reference/opentelemetry). The chart expects:
  - an `Instrumentation` resource named `elastic-instrumentation` in namespace `opentelemetry-operator-system`, with the `java`, `dotnet` and `python` sections (`kubectl get instrumentation -A -o yaml`);
  - a collector service named `opentelemetry-kube-stack-daemon-collector` in the same namespace (the default of the `kube-stack` chart). Otherwise set `frontend.otelCollectorHost` — see [Configuration](#configuration).
- Optional, for browser dashboards in Kibana: the [RUM OpenTelemetry Assets](https://www.elastic.co/docs/reference/integrations/otel_rum_dashboards) integration.

The default images are already on Docker Hub: no build is needed to try the demo.

### 2. Deploy

```bash
helm install elastic-petclinic-edot ./helm/elastic-petclinic-edot
kubectl get pods -n petclinic -w        # wait until frontend (2/2), rest, visits, redis, kafka, visit-notification and billing are Ready (~2 min)
```

### 3. Open the app

```bash
minikube service frontend -n petclinic --url      # prints the URL, e.g. http://192.168.49.2:30081
```

Open `<that url>/petclinic/`, browse owners/pets/vets, add a visit to a pet (choosing the vet), then open *Veterinarians* to expand the upcoming visits and *Invoices* to see the invoice created for it. A few demo visits (and their invoices) are preloaded. To generate an error, open `<url>/petclinic/error-trigger` or call `<url>/petclinic/api/trigger-error`.

### 4. See the result in Kibana

In **Observability → Applications → Service map** (allow a minute or two) you should see the full chain:

`petclinic.frontend` (browser) → `petclinic.frontend-proxy` (Envoy) → `petclinic.rest` → `h2` (or MySQL); `petclinic.frontend-proxy` → `petclinic.visits` → `redis` and Kafka; `petclinic.frontend-proxy` → `petclinic.billing` → `redis`. The trace of a new visit continues through Kafka into `petclinic.visit-notification` and `petclinic.billing`, both calling `petclinic.rest`.

Also look at **Traces** (one trace spans browser, Envoy and REST), **Logs**, and the *[RUM OTel] Page Load & WebVitals* dashboard if you installed the integration.

### Clean up

```bash
helm uninstall elastic-petclinic-edot     # also removes the petclinic namespace (it is managed by the chart)
```

## Chart layout

```
helm/elastic-petclinic-edot/
├── Chart.yaml, values.yaml            # every setting is in values.yaml
└── templates/
    ├── namespace.yaml
    ├── NOTES.txt                      # printed after install/upgrade
    ├── frontend/    configmap (Envoy), deployment (Envoy + static), service
    ├── rest/        deployment (Java, operator-instrumented), service
    ├── visits/      deployment (.NET, operator-instrumented), service
    ├── notification/ deployment (Go)
    ├── billing/     deployment (Python, operator-instrumented), service
    ├── loadgen/     deployment (Locust, optional)
    └── data/        mysql (optional), redis, kafka: service + statefulset (never restarted by `helm upgrade`)
```

Render a single resource with, for example, `helm template x ./helm/elastic-petclinic-edot -s templates/loadgen/deployment.yaml`.

## Synthetic traffic

The **loadgen** pod (Locust) starts with the chart and keeps generating a light, realistic load (3 users): it browses owners, vets and invoices, adds and deletes visits, pays an invoice now and then, and sometimes causes a 400/404/500. Dashboards, the service map, the notifications and the invoices are therefore never empty. Change or stop it with Helm:

```bash
helm upgrade elastic-petclinic-edot ./helm/elastic-petclinic-edot --reuse-values --set loadgen.users=10   # more load
helm upgrade elastic-petclinic-edot ./helm/elastic-petclinic-edot --reuse-values --set loadgen.enabled=false   # off
kubectl logs -f deploy/loadgen -n petclinic                       # live statistics
```

## Configuration

Everything cluster-specific lives in [`helm/elastic-petclinic-edot/values.yaml`](./helm/elastic-petclinic-edot/values.yaml). Override with `--set` or `-f my-values.yaml`, then `helm upgrade elastic-petclinic-edot ./helm/elastic-petclinic-edot ...`.

| Value | Default | Description |
|---|---|---|
| `namespace` | `petclinic` | Namespace of the application |
| `environment` | `demo` | `deployment.environment` in the telemetry |
| `<service>.image.repository` / `.tag` | `mauiroma/elastic-petclinic-<name>` / see `values.yaml` | Image of `frontend` (`-angular-envoy`), `rest` (`-rest-spring`), `visits` (`-visits-dotnet`), `notification` (`-visit-notification-go`), `billing` (`-billing-python`), `loadgen` (`-loadgen-locust`) |
| `frontend.envoy.image` | `envoyproxy/envoy:v1.39.6` | Envoy image |
| `frontend.service.type` / `.nodePort` | `NodePort` / `30081` | `NodePort` (minikube) or `LoadBalancer` (cloud; `nodePort` is then ignored) |
| `frontend.otelCollectorHost` | `opentelemetry-kube-stack-daemon-collector.opentelemetry-operator-system.svc.cluster.local` | EDOT collector (OTLP gRPC `:4317`, OTLP HTTP `:4318` for browser RUM) |
| `rest.database.type` | `h2` | `h2` (in-memory, data lost on restart) or `mysql`, see [Using MySQL](#using-mysql-instead-of-h2) |
| `mysql.deploy` | `true` | Run MySQL in the cluster (used only with `mysql`); `false` = use an existing server |
| `mysql.url` | `""` | JDBC url (empty = the in-cluster `mysql` service) |
| `mysql.password` / `.image` / `.storage` | `petclinic` / `mysql:8.4` / `1Gi` | Demo password (change it), image and PVC size |
| `visits.seedData` | `true` | Load a few demo visits when Redis is empty |
| `visits.dotnetRuntime` | `""` | .NET auto-instrumentation runtime: empty = `linux-x64`; `linux-arm64` on arm64 nodes, `linux-musl-x64` for Alpine images |
| `redis.image` / `.storage` | `redis:7-alpine` / `1Gi` | Redis for visits and invoices (append-only file on a PVC) |
| `kafka.image` / `.topic` / `.storage` | `apache/kafka:3.9.1` / `visits.created` / `2Gi` | Single-node Kafka (KRaft); log directory on a PVC |
| `loadgen.enabled` / `.users` | `true` / `3` | Deploy the Locust load generator (continuous synthetic traffic) and its virtual users |
| `loadgen.errorWeight` / `.webUi` | `1` / `false` | Weight of the on-purpose 500 error task (0 = never); `true` enables the Locust UI |

Less common settings are not in `values.yaml` but can still be overridden, because the templates have defaults: `<service>.serviceName` (the `service.name` in Kibana: `petclinic.frontend`, `petclinic.frontend-proxy`, `petclinic.rest`, `petclinic.visits`, `petclinic.visit-notification`, `petclinic.billing`), `<service>.image.pullPolicy` (`Always`; use `IfNotPresent` for images loaded with `minikube image load`), `notification.logLevel` and `billing.logLevel` (`debug`), `frontend.restHost` / `.restPort` (`rest.<namespace>.svc.cluster.local` / `80`), `loadgen.spawnRate` / `.runTime` (`1` / forever), `mysql.database` / `.username` / `.rootPassword`, and `redis|kafka|mysql.storageClassName` (cluster default).

Envoy's configuration is rendered by Helm into the `frontend-config` ConfigMap ([template](./helm/elastic-petclinic-edot/templates/frontend/configmap.yaml)); changing a value rolls the pod automatically. Routes: `/otel/` → collector (not traced), `/petclinic/api/visits` and `/petclinic/api/owners/{id}/pets/{id}/visits` → `visits` (traced), `/petclinic/api/invoices` → `billing` (traced), `/petclinic/api/` and `/petclinic/actuator/` → `rest` (traced), everything else → static nginx.

> Envoy creates an upstream CLIENT span for each proxied request: that is what makes the `frontend-proxy → rest` edge appear in the service map. Span names are not ID-normalised (`/owners/{id}`).

### Using MySQL instead of H2

By default the REST service uses an in-memory H2 database. The REST image already contains the MySQL driver and profile, so **no image rebuild** is needed: it is just configuration.

```bash
# MySQL deployed by this chart (StatefulSet + PVC + Secret):
helm upgrade --install elastic-petclinic-edot ./helm/elastic-petclinic-edot --set rest.database.type=mysql

# ...or an existing MySQL server:
helm upgrade --install elastic-petclinic-edot ./helm/elastic-petclinic-edot \
  --set rest.database.type=mysql --set mysql.deploy=false \
  --set mysql.url=jdbc:mysql://<host>:3306/<db> --set mysql.username=<user> --set mysql.password=<pwd>
```

Only the `rest` pod restarts when you switch; it waits for MySQL to be reachable and creates/loads the schema and sample data at startup (idempotent, safe to restart). Switch back with `--set rest.database.type=h2`. The `mysql` node then appears in the service map instead of `h2`.

**`helm upgrade` never restarts a running MySQL**: its manifests depend only on the `mysql.*` values, and the StatefulSet uses `updateStrategy: OnDelete`, so even if you change `mysql.image` the pod is left alone until you delete it yourself (`kubectl delete pod mysql-0 -n petclinic`). Data is stored in a PVC (`data-mysql-0`) that survives upgrades; it is removed together with the namespace on `helm uninstall`. For a fresh database without uninstalling, delete the pod and the PVC: `kubectl delete pod mysql-0 -n petclinic; kubectl delete pvc data-mysql-0 -n petclinic`.

> MySQL sets the user/password only when it initialises an empty volume. Changing `mysql.password` afterwards updates the Secret but not the database: change it in MySQL too, or delete the PVC.

### Minikube vs cloud (EKS / GKE / AKS)

| | minikube | Cloud cluster |
|---|---|---|
| Expose the frontend | `NodePort` (default): `minikube service frontend -n petclinic --url`. On macOS/Windows with the Docker driver the node IP is not routable from the host, use that command | `--set frontend.service.type=LoadBalancer`, then `kubectl get svc frontend -n petclinic` for the external address (Ingress + TLS for a real hostname) |
| `LoadBalancer` stuck on `<pending>` | run `minikube tunnel` | check cloud controller / quotas |
| CPU architecture | same as your host (**arm64 on Apple Silicon**) | set by the node pool |
| Images | pulled from Docker Hub; for local images use `minikube image load` and `--set <service>.image.pullPolicy=IfNotPresent` | must be reachable by the nodes (private registries need an `imagePullSecret`) |
| EDOT collector | check `kubectl get svc -n opentelemetry-operator-system` and set `frontend.otelCollectorHost` if the name differs | same |
| Elastic backend | `start-local` runs on your host: the collector must reach it at an address routable from the pod (e.g. `host.minikube.internal`, not `localhost`) | Elastic Cloud, needs outbound HTTPS |
| DNS | nothing to configure: Envoy uses the pod's own resolver | same |

Example for a cloud cluster:

```bash
helm upgrade --install elastic-petclinic-edot ./helm/elastic-petclinic-edot \
  --set frontend.service.type=LoadBalancer \
  --set frontend.otelCollectorHost=<collector-service>.<namespace>.svc.cluster.local
```

### Behind an external nginx (minikube / VM setups)

`helm install` / `helm upgrade` print this configuration (with your `frontend.service.nodePort`). Publish the app on its **own hostname** (the app uses absolute paths `/petclinic/`, `/petclinic/api/`, `/otel/`, so a sub-path does not work). One `location` towards the frontend NodePort is enough; do not expose the REST service.

```nginx
server {
    listen 80;
    server_name petclinic.test;      # your hostname

    location / {
        proxy_pass http://192.168.49.2:30081;     # <minikube ip>:<frontend.service.nodePort>
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

## Building your own images (optional)

Only needed if you change the code. The script builds `linux/amd64` images and increments the tag (`vN`) from the local ones:

```bash
./build.sh                    # build all images locally (no push)
./build.sh --push             # build and push all images
./build.sh --push frontend    # only the frontend static image (mauiroma/elastic-petclinic-angular-envoy)
./build.sh --push visits      # only the .NET visits image (mauiroma/elastic-petclinic-visits-dotnet)
./build.sh --push notification  # only the Go notification image (mauiroma/elastic-petclinic-visit-notification-go)
./build.sh --push billing     # only the Python billing image (mauiroma/elastic-petclinic-billing-python)
./build.sh --push loadgen     # only the Locust load generator image (mauiroma/elastic-petclinic-loadgen-locust)
./build.sh --push rest        # only the REST image (mauiroma/elastic-petclinic-rest-spring)
```

`--push` is required to publish to Docker Hub (change `ENVOY_IMAGE` / `VISITS_IMAGE` / `NOTIF_IMAGE` / `BILLING_IMAGE` / `LOADGEN_IMAGE` / `REST_IMAGE` in [`build.sh`](./build.sh) to use your own repository). The script never deploys: roll out with Helm.

```bash
helm upgrade elastic-petclinic-edot ./helm/elastic-petclinic-edot \
  --set frontend.image.tag=vN --set visits.image.tag=vN \
  --set notification.image.tag=vN --set billing.image.tag=vN --set loadgen.image.tag=vN --set rest.image.tag=vN
```

> The images are `amd64` (the .NET Dockerfile also supports arm64). On arm64 nodes (Apple Silicon minikube, Graviton/Axion) change `PLATFORM` in `build.sh` to `linux/arm64`.

## Troubleshooting

| Symptom | What to check |
|---|---|
| `503`/`502` on `/petclinic/api/` | `rest` pod not Ready yet (it takes ~1–2 min), or wrong `frontend.restHost`. Logs: `kubectl logs deploy/frontend -c envoy -n petclinic` |
| `exec format error` in a pod | Image architecture differs from the node (see note above) |
| New image not picked up | Use a new tag, or `kubectl rollout restart deployment/frontend -n petclinic` |
| No browser telemetry in Kibana | `frontend.otelCollectorHost` must match the collector service (`kubectl get svc -n opentelemetry-operator-system`); check the browser console for failed `/otel/v1/...` calls |
| No invoices after adding a visit | `kubectl logs deploy/billing -n petclinic` (waits for `redis` and `kafka`); the Invoices page is served by the billing service through `/petclinic/api/invoices` |
| `billing` in `CrashLoopBackOff` with an `ImportError` | The operator puts its own `opentelemetry` and `typing_extensions` first on `PYTHONPATH`: the libraries pinned in [`billing-python/requirements.txt`](./billing-python/requirements.txt) (`fastapi`, `anyio`, no `opentelemetry-*`) must stay compatible with them |
| No notification line after adding a visit | `kubectl logs deploy/visit-notification -n petclinic` (waits for `kafka`); the visits log says `Published visit.created ...` or the Kafka error |
| Visits missing / `502` on `/petclinic/api/visits` | `kubectl get pods -n petclinic` (`visits` waits for `redis`); logs: `kubectl logs deploy/visits -n petclinic` |
| No backend telemetry | The `Instrumentation` resource `elastic-instrumentation` must exist in `opentelemetry-operator-system` with `java`, `dotnet` and `python` sections (`kubectl get instrumentation -A`) |
| `frontend-proxy → rest` edge missing | Wait a couple of minutes and widen the time range; the edge needs traffic through `/petclinic/api/` |

## Credits

The Angular frontend and the Spring Boot REST service are derived from the [Spring PetClinic community](https://github.com/spring-petclinic) projects [spring-petclinic-angular](https://github.com/spring-petclinic/spring-petclinic-angular) and [spring-petclinic-rest](https://github.com/spring-petclinic/spring-petclinic-rest), licensed under the Apache License 2.0 (see [`rest-spring/LICENSE.txt`](./rest-spring/LICENSE.txt)). Their copyright notices are kept and the files have been modified. The other services and the Helm chart are original to this demo. Spring is a trademark of its owner; it is mentioned only to describe the technology used.
