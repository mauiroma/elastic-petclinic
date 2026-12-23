# elastic-petclinic-edot

Demo of **EDOT (Elastic Distribution of OpenTelemetry)** on Kubernetes: a polyglot PetClinic (Angular, Spring Boot, .NET, Go, Python, Redis, Kafka), fully instrumented and visible in Elastic Observability (traces, logs, service map, browser RUM).

> Unofficial demo: it is not an Elastic product. It is derived from the [spring-petclinic-rest](https://github.com/spring-petclinic/spring-petclinic-rest) and [spring-petclinic-angular](https://github.com/spring-petclinic/spring-petclinic-angular) projects (Apache License 2.0) and adds an Envoy frontend proxy, a visits microservice in .NET with Redis, Kafka, a Go notification service, a Python billing service, a Chaos page with feature flags to break things on purpose, a Locust load generator, a MySQL option, EDOT instrumentation and a Helm chart. See [Credits](#credits).

| Component | What it is | How it is instrumented |
|---|---|---|
| [angular](./angular/) | Angular SPA, served by a static nginx behind **Envoy** | **EDOT Browser SDK** (RUM) + Envoy tracing |
| [rest-spring](./rest-spring/) | Spring Boot REST API: owners, pets, vets (H2 in-memory DB, or MySQL) | **EDOT Operator** auto-instrumentation (Java agent injected via pod annotation) |
| [visits-dotnet](./visits-dotnet/) | **.NET 10** minimal API that manages the visits, stored in **Redis** | **EDOT Operator** auto-instrumentation (.NET agent injected via pod annotation): ASP.NET Core, Redis, Kafka |
| [visit-notification-go](./visit-notification-go/) | **Go** consumer: reads "visit created" events from **Kafka** and notifies the vet (a log line, also kept for one hour and shown in the **Notifications** page) | **OpenTelemetry Go SDK** (traces + logs over OTLP), trace context propagated through Kafka headers |
| [billing-python](./billing-python/) | **Python (FastAPI)** billing: one invoice per "visit created" Kafka event (price by vet specialty), stored in **Redis**; "Invoices" page in the UI | **EDOT Operator** auto-instrumentation (Python agent injected via pod annotation) |
| [chaos-python](./chaos-python/) | **Python (FastAPI)** feature-flag service behind the **Chaos** page of the UI: switches failures of the other services on and off (see [Chaos](#chaos-break-things-on-purpose)); state in **Redis** | **EDOT Operator** auto-instrumentation (Python agent injected via pod annotation) |
| [loadgen-locust](./loadgen-locust/) | **Locust** load generator: browses owners and vets, adds/deletes visits, and triggers a few errors, through the frontend | none needed: the traffic it creates is traced starting from Envoy |

The services log verbosely (one line per request and per service call, SQL / Redis / Kafka operations, with `trace_id` / `span_id`) so that **Logs** in Kibana are rich and correlated with traces.

Auto-instrumentation is used wherever possible: the OpenTelemetry Operator injects the agent into the **REST** (Java), **visits** (.NET) and **billing** (Python) pods through the `instrumentation.opentelemetry.io/inject-*` annotations, with no OpenTelemetry code in the apps. The **Go** service uses the OpenTelemetry Go SDK instead: Go auto-instrumentation is eBPF based and needs a privileged sidecar, so it is instrumented in code.

The REST service adds log statements and a `GET /petclinic/api/trigger-error` endpoint that throws on purpose, handy to test error observability. It makes no outgoing calls except to its database and, to read the [Chaos](#chaos-break-things-on-purpose) flags, to the chaos service; the visits live in the .NET service (Redis).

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
        Chaos["Pod: chaos :8080<br/>Python + EDOT auto-instr."]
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
    Notif -->|"last hour of notifications"| Redis
    Envoy -->|"/petclinic/api/notifications"| Notif
    Kafka --> Billing
    Billing --> Redis
    Billing -->|"pet / vet names"| Rest
    Envoy -->|"/petclinic/api/invoices"| Billing
    Envoy -->|"/petclinic/api/chaos"| Chaos
    Chaos --> Redis
    Rest -.->|"polls flags"| Chaos
    Visits -.->|"polls flags"| Chaos
    Billing -.->|"polls flags"| Chaos
    Notif -.->|"polls flags"| Chaos
    Notif -->|"pet / vet names"| Rest
    Browser -.->|"RUM via /otel/"| Envoy
    Envoy -.->|"/otel/ + Envoy traces"| Collector
    Rest -.->|"traces, metrics, logs"| Collector
    Visits -.->|"traces, metrics, logs"| Collector
    Notif -.->|"traces, logs"| Collector
    Billing -.->|"traces, metrics, logs"| Collector
    Collector --> Elastic
```

Only the frontend is exposed. The browser calls the relative URL `/petclinic/api/` and Envoy forwards it: `visits` and `owners/{id}/pets/{id}/visits` go to the **visits** service, `invoices` to **billing**, `notifications` to **visit-notification**, `chaos` to **chaos**, everything else to **rest**. No CORS and no second public endpoint.

When a visit is added, the visits service publishes a `visit.created` event on the Kafka topic `visits.created`; **visit-notification** consumes it, asks the REST API for the pet and vet names and writes the "notification" to its log:

```
NOTIFICATION to vet Helen Leary (#2): a visit for pet Leo (#1) has been added on 2026-12-31 (Dental check)
```

```bash
kubectl logs -f deploy/visit-notification -n petclinic
```

The notifications are also stored in Redis and shown in the **Notifications** page of the UI (menu entry, or the *Notifications* button of each vet in the *Veterinarians* page, which opens the page filtered on that vet). Only the **last hour** is kept: the service deletes the older entries every time it stores or serves a notification, and once a minute, so Redis never holds more than an hour of them (`notification.retention`, default `1h`). The API is `GET /petclinic/api/notifications[?vetId=<id>]`, newest first. If Redis is down the notification is still logged and the Kafka event is consumed normally.

The same event is consumed by **billing**, which asks the REST API for the pet, its owner and the vet, prices the visit by the vet's most expensive specialty (radiology 90, dentistry 80, surgery 120, otherwise 40 EUR) and stores one invoice in Redis. The **Invoices** page of the UI lists them, with totals per vet and a "Mark as paid" button; the API is `/petclinic/api/invoices` (`/summary`, `/{id}`, `POST /{id}/pay`, `DELETE /{id}`). Billing and visit-notification are two consumer groups on the same topic, so one visit produces a single trace that reaches both.

```bash
kubectl logs -f deploy/billing -n petclinic
```

When you add a visit you choose the **veterinarian**; in the *Veterinarians* page each vet shows the number of upcoming visits and, when selected, the list (served by the .NET service).

## Quick start

### 1. Prerequisites

- A Kubernetes cluster with `kubectl` and `helm` (3.9 up to 4.3.0, a requirement of the OpenTelemetry kube-stack chart) pointed at it — [minikube](https://minikube.sigs.k8s.io/) is enough.
- An **Elastic Cloud Serverless Observability project** and the **EDOT Operator + collector** on the cluster, see [Elastic and EDOT setup](#elastic-and-edot-setup) below.

The images are on Docker Hub: no build is needed to try the demo.

#### Elastic and EDOT setup

1. **Create the project.** In [Elastic Cloud](https://cloud.elastic.co/) create a **Serverless Observability** project and choose the **Observability Complete** feature tier. The demo needs it: APM (service map, traces, errors), SLOs, machine learning and the infrastructure views are not part of *Logs Essentials*. Upgrading from Logs Essentials to Complete is possible but permanent.

2. **Install EDOT with the guided setup.** Open the project in Kibana, select **Add data**, then **Kubernetes** (OpenTelemetry), and follow the instructions in the **Set up the OpenTelemetry Collector** section. The commands it shows already contain your endpoint and API key (a user with the Admin role is needed to create it). Run them on the cluster where you deploy the demo. They are equivalent to the manual installation of the [Kubernetes quickstart for Elastic Cloud Serverless](https://www.elastic.co/docs/solutions/observability/get-started/opentelemetry/quickstart/serverless/k8s):

   ```bash
   helm repo add open-telemetry 'https://open-telemetry.github.io/opentelemetry-helm-charts' --force-update
   kubectl create namespace opentelemetry-operator-system
   kubectl create secret generic elastic-secret-otel --namespace opentelemetry-operator-system \
     --from-literal=elastic_otlp_endpoint='<ELASTIC_OTLP_ENDPOINT>' \
     --from-literal=elastic_api_key='<ELASTIC_API_KEY>'
   helm install opentelemetry-kube-stack open-telemetry/opentelemetry-kube-stack --namespace opentelemetry-operator-system \
     --values 'https://raw.githubusercontent.com/elastic/elastic-agent/refs/tags/v9.6.0/deploy/helm/edot-collector/kube-stack/managed_otlp/values.yaml' \
     --version '0.16.0'
   ```

   `<ELASTIC_OTLP_ENDPOINT>` and `<ELASTIC_API_KEY>` are the `OTEL_EXPORTER_OTLP_ENDPOINT` value and the key of `OTEL_EXPORTER_OTLP_HEADERS` (without the `ApiKey ` prefix) shown in **Add data → OpenTelemetry**. Use the versions shown by the guided setup if they differ from the ones above.

3. **Check the installation.** The chart expects:
   - an `Instrumentation` resource named `elastic-instrumentation` in the namespace `opentelemetry-operator-system`, with the `java`, `dotnet` and `python` sections (`kubectl get instrumentation -A -o yaml`);
   - a collector service named `opentelemetry-kube-stack-daemon-collector` in the same namespace (the default of the kube-stack chart). Otherwise set `frontend.otelCollectorHost`, see [Configuration](#configuration).

   The demo pods are instrumented through their own annotations: there is no need to annotate the namespace.

4. **Install the Kibana content packs** (Kibana → Integrations): *Kubernetes OpenTelemetry Assets* and *System OpenTelemetry Assets* for the infrastructure dashboards, and, optionally, [RUM OpenTelemetry Assets](https://www.elastic.co/docs/reference/integrations/otel_rum_dashboards) for the browser dashboard.

5. **Recommended: collect each log once.** By default the collector also reads the container logs of services that already export them over OTLP, see [Log collection](#log-collection-each-log-once).

### 2. Deploy

```bash
helm install elastic-petclinic-edot ./helm/elastic-petclinic-edot
kubectl get pods -n petclinic -w        # wait until frontend (2/2), rest, visits, redis, kafka, visit-notification, billing and chaos are Ready (~2 min)
```

### 3. Open the app

- **Local cluster (minikube, kind, Docker Desktop):** run the script from the root of the repository. It starts a `kubectl port-forward` to the frontend, waits until the app answers and opens the browser on `http://localhost:8080/petclinic/` (another port: `./open-frontend.sh 9000`; another namespace: `NAMESPACE=<ns> ./open-frontend.sh`). Stop it with Ctrl+C.

  ```bash
  ./open-frontend.sh
  ```

- **Kubernetes cluster or VM:** the frontend is a `NodePort` Service (`30081`, or a `LoadBalancer` on a cloud cluster, see [Minikube vs cloud](#minikube-vs-cloud-eks--gke--aks)). Publish it on its own hostname with an nginx in front, as described in [Behind an external nginx](#behind-an-external-nginx-minikube--vm-setups), then open `http://<your-hostname>/petclinic/`.

Browse owners/pets/vets, add a visit to a pet (choosing the vet), then open *Veterinarians* to expand the upcoming visits and *Invoices* to see the invoice created for it. A few demo visits (and their invoices) are preloaded. To generate an error, open `/petclinic/error-trigger` or call `/petclinic/api/trigger-error`.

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
    ├── notification/ deployment (Go), service (notifications API)
    ├── billing/     deployment (Python, operator-instrumented), service
    ├── chaos/       deployment (Python, operator-instrumented), service (optional)
    ├── loadgen/     deployment (Locust, optional)
    └── data/        mysql (optional), redis, kafka: service + statefulset (never restarted by `helm upgrade`)
```

Render a single resource with, for example, `helm template x ./helm/elastic-petclinic-edot -s templates/loadgen/deployment.yaml`.

## Synthetic traffic

The **loadgen** pod (Locust) starts with the chart and keeps generating a light, realistic load: it browses owners, vets and invoices, adds and deletes visits, pays an invoice now and then, and sometimes causes a 400/404/500. Dashboards, the service map, the notifications and the invoices are therefore never empty.

**Default:** the test starts on its own with **3 users**, spawned at 1 user per second, and runs forever. Every 10 minutes (`loadgen.closeAllInterval`) it pays and deletes every invoice and deletes every visit, so the data does not grow. **To change it** use the Locust UI (below) while it runs, or Helm to make it permanent:

```bash
helm upgrade elastic-petclinic-edot ./helm/elastic-petclinic-edot --reuse-values --set loadgen.users=10   # more load
helm upgrade elastic-petclinic-edot ./helm/elastic-petclinic-edot --reuse-values --set loadgen.enabled=false   # off
kubectl logs -f deploy/loadgen -n petclinic                       # live statistics
```

Every Locust virtual user behaves like a **different browser user**: its own user agent / browser / OS / language, public client IP (`X-Forwarded-For`), session id and tab id, and a W3C `traceparent` on each API call. The matching browser span is exported to `/otel/v1/traces` with the same resource attributes as the EDOT browser SDK (`browser.*`, `user_agent.original`, `session.id`, ...), so traces start in `petclinic.frontend` like the ones of the real Angular app. See [`loadgen-locust/browser.py`](./loadgen-locust/browser.py). Every page load also exports the `browser.navigation_timing` and `browser.web_vital` (fcp, lcp, cls, inp) log events of the EDOT browser SDK to `/otel/v1/logs` (synthetic values, slower on mobile), which populate the *[RUM OTel] Page Load & WebVitals* dashboard. `BROWSER_TELEMETRY=false` turns the span and log export off, `PUBLIC_URL` sets the `url.full` host (default `http://petclinic.test`).

The **Locust web UI** is on by default (`loadgen.webUi=true`). From the **New** button (or the *Edit* link) you change the number of users and the spawn rate while the test runs, and you can stop it, restart it and see live charts. A change made in the UI lasts until the pod restarts, then `loadgen.users` applies again. It is served under `/locust/` and the frontend proxy (Envoy) routes that path to the `loadgen` Service, so it is reachable on the same hostname as the app, through whatever proxy you put in front of the frontend:

```
http://<your-hostname>/locust/
kubectl port-forward svc/loadgen 8089 -n petclinic   # alternative: http://localhost:8089/locust/
helm upgrade elastic-petclinic-edot ./helm/elastic-petclinic-edot --reuse-values --set loadgen.webUi=false   # headless: no UI, no /locust route
```

> The Locust UI has no authentication: anyone who can reach `/locust/` can start and stop the load. Restrict it in your own proxy (basic auth, IP allow-list) or set `loadgen.webUi=false`.

## Chaos: break things on purpose

The **Chaos** page of the app (`/petclinic/chaos`, entry "Chaos" in the menu) has a switch for every failure you can inject, grouped by service. It is meant for demos: switch a failure on, watch it appear in Kibana (alerts, SLOs, traces, logs, service map), switch it off. The same page also changes the **log level** of each service without restarting it, see [Log level at runtime](#log-level-at-runtime).

The switches are feature flags kept by the **chaos** service (state in Redis, API under `/petclinic/api/chaos`, routed by Envoy). Every other service polls `GET /petclinic/api/chaos/flags` every 3 s (the browser every 5 s, the Chaos page every 3 s), keeps the last known state if the chaos service is unreachable and starts with everything **off**: nothing is injected unless you switch it on. Each injected effect writes a `CHAOS <flag> active: ...` warning in the log of the service (at most once every 10 s per flag), so the cause is easy to find from the logs.

| Service | Flag | Parameter (default) | Effect |
|---|---|---|---|
| rest | `rest.latency` | `ms` (1500) | delay on every REST call |
| rest | `rest.errors` | `percent` (30) | that percentage of the calls fails with HTTP 500 |
| rest | `rest.n-plus-one` | `queries` (25) | owner calls run that many extra queries (many DB spans per trace) |
| rest | `rest.cpu-spike` | `threads` (2) | busy-loop threads burn CPU |
| rest | `rest.memory-leak` | `MB/5s` (5) | keeps allocating memory (capped at 300 MB) |
| visits | `visits.redis-latency` | `ms` (300) | delay on every Redis operation (a request usually does two) |
| visits | `visits.redis-down` | | visit operations fail as if Redis were down (HTTP 503); the health probe is not affected |
| visits | `visits.kafka-fail` | | the visit is saved (201) but its event is lost: no invoice, no notification, an ERROR in the log |
| visits | `visits.cpu-spike`, `visits.memory-leak` | as above | |
| billing | `billing.slow-invoice` | `ms` (2000) | delays the creation of each invoice: the Kafka lag grows |
| billing | `billing.pay-fail` | `percent` (100) | that percentage of the payments fails with HTTP 500 |
| billing | `billing.consumer-pause` | | billing stops consuming the visit events: the lag builds up, then it catches up |
| billing | `billing.cpu-spike`, `billing.memory-leak` | as above | |
| notification | `notification.slow` | `ms` (2000) | delays the processing of each event |
| notification | `notification.poison` | | processing fails and the same event is retried every second: the partition is blocked (lag grows) until you switch it off |
| notification | `notification.cpu-spike`, `notification.memory-leak` | as above | |
| frontend | `frontend.js-error` | | an uncaught JavaScript error on every navigation and every 15 s (browser errors in RUM) |
| frontend | `frontend.slow-load` | `ms` (2500) | blocks the main thread on every navigation: worse LCP / INP web vitals |

The two frontend flags do not act on the Chaos page itself, so you can always switch them off. **Turn everything off** resets all the flags at once (`POST /petclinic/api/chaos/reset`).

Things to know:

- **Memory leaks end in `OOMKilled`** for visits, billing and notification: the leak is capped at 300 MB, above the memory limits of those pods (256 Mi, 256 Mi, 128 Mi), so Kubernetes kills the container and restarts it (it keeps leaking after the restart until you switch the flag off). In `rest` the JVM heap stops the growth first.
- **Extra traffic in APM**: the polling of the flags shows up as small spans (the services calling `petclinic.chaos`, the browser calling `/petclinic/api/chaos/flags`). If it bothers you, filter them out in the collector on that URL.
- **No authentication**: anyone who can reach the app can break it. Do not expose the demo publicly with `chaos.enabled=true`; set `chaos.enabled=false` to remove the service, the route and the polling.
- The same API can be called by hand, for example `curl -X PUT -H 'Content-Type: application/json' -d '{"enabled":true,"param":3000}' <url>/petclinic/api/chaos/flags/rest.latency`.

### Log level at runtime

The **Log level** section of the Chaos page sets the minimum level that `rest`, `visits`, `billing` and `visit-notification` log (DEBUG, INFO, WARN or ERROR), without restarting them. It works in both directions: lower it to ERROR to silence a noisy service, raise it to DEBUG to see more detail while you investigate. The services pick the change up within a few seconds (same polling as the flags). **Default** removes the override and restores exactly the level the service was configured with (`LOG_LEVEL`, `appsettings.json` or `application.properties`). *Reset log levels* does it for all the services; *Turn everything off* only resets the flags.

The change applies to everything the service logs, both on its stdout and on the logs exported to Elastic. Each change is logged by the service itself as `LOGLEVEL <service> set to DEBUG (was default)`. Like the flags, it can be called by hand:

```bash
curl -X PUT -H 'Content-Type: application/json' -d '{"level":"DEBUG"}' <url>/petclinic/api/chaos/log-levels/rest
curl -X PUT -H 'Content-Type: application/json' -d '{"level":null}'    <url>/petclinic/api/chaos/log-levels/rest   # back to default
```

## Configuration

Everything cluster-specific lives in [`helm/elastic-petclinic-edot/values.yaml`](./helm/elastic-petclinic-edot/values.yaml). Override with `--set` or `-f my-values.yaml`, then `helm upgrade elastic-petclinic-edot ./helm/elastic-petclinic-edot ...`.

| Value | Default | Description |
|---|---|---|
| `namespace` | `petclinic` | Namespace of the application |
| `environment` | `demo` | `deployment.environment` in the telemetry |
| `<service>.image.repository` / `.tag` | `mauiroma/elastic-petclinic-<name>` / see `values.yaml` | Image of `frontend` (`-angular-envoy`), `rest` (`-rest-spring`), `visits` (`-visits-dotnet`), `notification` (`-visit-notification-go`), `billing` (`-billing-python`), `chaos` (`-chaos-python`), `loadgen` (`-loadgen-locust`) |
| `frontend.envoy.image` | `envoyproxy/envoy:v1.39.6` | Envoy image |
| `frontend.service.type` / `.nodePort` | `NodePort` / `30081` | `NodePort` (minikube) or `LoadBalancer` (cloud; `nodePort` is then ignored) |
| `frontend.otelCollectorHost` | `opentelemetry-kube-stack-daemon-collector.opentelemetry-operator-system.svc.cluster.local` | EDOT collector (OTLP gRPC `:4317`, OTLP HTTP `:4318` for browser RUM) |
| `rest.database.type` | `h2` | `h2` (in-memory, data lost on restart) or `mysql`, see [Using MySQL](#using-mysql-instead-of-h2) |
| `mysql.deploy` | `true` | Run MySQL in the cluster (used only with `mysql`); `false` = use an existing server |
| `mysql.url` | `""` | JDBC url (empty = the in-cluster `mysql` service) |
| `mysql.password` / `.image` / `.storage` | `petclinic` / `mysql:8.4` / `1Gi` | Demo password (change it), image and PVC size |
| `visits.seedData` | `true` | Load a few demo visits when Redis is empty |
| `visits.dotnetRuntime` | `""` | .NET auto-instrumentation runtime. Leave empty: the image picks the profiler for its own architecture. Set `linux-musl-x64` (or `linux-musl-arm64`) if you switch to an Alpine base image |
| `redis.image` / `.storage` | `redis:7-alpine` / `1Gi` | Redis for visits and invoices (append-only file on a PVC) |
| `kafka.retentionHours` | `2` | Kafka deletes messages older than this (and anything beyond 256 MiB), consumed or not; it never deletes on consumption. Only applies after a restart of the `kafka` pod (`OnDelete` update strategy) |
| `kafka.image` / `.topic` / `.storage` | `apache/kafka:3.9.1` / `visits.created` / `2Gi` | Single-node Kafka (KRaft); log directory on a PVC |
| `chaos.enabled` | `true` | Deploy the chaos (feature-flag) service, its Envoy route and the `CHAOS_URL` of the services. `false` = nothing can be injected and the Chaos page shows an error |
| `loadgen.enabled` / `.users` | `true` / `3` | Deploy the Locust load generator (continuous synthetic traffic) and its virtual users |
| `loadgen.closeAllInterval` | `600` | Seconds between two sweeps that close every visit of every vet (invoice paid and deleted, then the visit deleted), so the data does not grow forever; `0` = never |
| `loadgen.errorWeight` / `.webUi` | `1` / `true` | Weight of the on-purpose 500 error task (0 = never); `true` (default) enables the Locust UI on port 8089 (Service `loadgen`) |

Less common settings are not in `values.yaml` but can still be overridden, because the templates have defaults: `<service>.serviceName` (the `service.name` in Kibana: `petclinic.frontend`, `petclinic.frontend-proxy`, `petclinic.rest`, `petclinic.visits`, `petclinic.visit-notification`, `petclinic.billing`, `petclinic.chaos`), `<service>.image.pullPolicy` (`Always`; use `IfNotPresent` for images loaded with `minikube image load`), `notification.logLevel` and `billing.logLevel` (`debug`), `notification.retention` (how long the Notifications page keeps them, `1h`), `frontend.restHost` / `.restPort` (`rest.<namespace>.svc.cluster.local` / `80`), `loadgen.spawnRate` / `.runTime` (`1` / forever), `mysql.database` / `.username` / `.rootPassword`, and `redis|kafka|mysql.storageClassName` (cluster default).

Envoy's configuration is rendered by Helm into the `frontend-config` ConfigMap ([template](./helm/elastic-petclinic-edot/templates/frontend/configmap.yaml)); changing a value rolls the pod automatically. Routes: `/otel/` → collector (not traced), `/petclinic/api/visits` and `/petclinic/api/owners/{id}/pets/{id}/visits` → `visits` (traced), `/petclinic/api/invoices` → `billing` (traced), `/petclinic/api/notifications` → `visit-notification` (traced), `/petclinic/api/chaos` → `chaos` (traced), `/petclinic/api/` and `/petclinic/actuator/` → `rest` (traced), everything else → static nginx.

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
| Elastic backend | Elastic Cloud Serverless, needs outbound HTTPS | same |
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

## Log collection (each log once)

`rest`, `visits` and `billing` (EDOT agents) and `visit-notification` (OpenTelemetry SDK) export their logs over OTLP (`data_stream.dataset: generic.otel`, `service.name: petclinic.*`, the same name as in APM). By default the `opentelemetry-kube-stack` daemon collector also reads the stdout of **every container of the cluster** (`filelog` receiver, `filelogreceiver.otel`, `service.name` = deployment name): the logs of those four services would be indexed **twice**, and the logs of other namespaces would be collected too.

[`helm/opentelemetry-kube-stack-logs.values.yaml`](./helm/opentelemetry-kube-stack-logs.values.yaml) is an override for the **collector** release (not for the petclinic chart) that collects each log once:

| Logs | Source |
|---|---|
| `rest`, `visits`, `billing`, `visit-notification` | OTLP only |
| `frontend` (Envoy), `kafka`, `redis`, `loadgen` | container stdout (`filelog`): no agent in these images |
| Any other namespace (`kube-system`, ...) | not collected |

What is not collected for the four services is whatever they print **without going through the language logger**, for example the uvicorn access log of `billing` (including `/healthz`) and the Hibernate SQL lines of `rest`. Requests and queries are available as spans in APM, and `kubectl logs` always shows the raw output of a pod.

### Apply the override

Run the commands from the root of this repository. The file only changes the `filelog` receiver of the daemon collector: the rest of your `opentelemetry-kube-stack` release (Elastic endpoint, API key, processors, ...) is kept thanks to `--reuse-values`. The commands assume the release `opentelemetry-kube-stack`, namespace `opentelemetry-operator-system` and chart `0.16.0`: replace them with yours (`helm list -A | grep opentelemetry-kube-stack`).

1. **Add the chart repository** (only if it is not there yet):

   ```bash
   helm repo add open-telemetry https://open-telemetry.github.io/opentelemetry-helm-charts
   helm repo update
   ```

2. **Preview the change** (optional): the rendered collector configuration must contain the new `include` / `exclude` lists.

   ```bash
   helm upgrade opentelemetry-kube-stack open-telemetry/opentelemetry-kube-stack --version 0.16.0 \
     -n opentelemetry-operator-system --reuse-values \
     -f helm/opentelemetry-kube-stack-logs.values.yaml --dry-run=server -o yaml | grep -n "petclinic_"
   ```

3. **Apply it**:

   ```bash
   helm upgrade opentelemetry-kube-stack open-telemetry/opentelemetry-kube-stack --version 0.16.0 \
     -n opentelemetry-operator-system --reuse-values \
     -f helm/opentelemetry-kube-stack-logs.values.yaml
   ```

   On a **new installation** of the collector, pass `-f helm/opentelemetry-kube-stack-logs.values.yaml` to `helm install` together with your own values file.

4. **Wait for the daemon collector to restart** and check the configuration it is running:

   ```bash
   kubectl rollout status daemonset/opentelemetry-kube-stack-daemon-collector -n opentelemetry-operator-system
   kubectl get opentelemetrycollector opentelemetry-kube-stack-daemon -n opentelemetry-operator-system \
     -o jsonpath='{.spec.config.receivers.filelog.include}{"\n"}{.spec.config.receivers.filelog.exclude}{"\n"}'
   ```

   It prints `["/var/log/pods/petclinic_*/*/*.log"]` and the four excluded services.

5. **Check the logs in Kibana** 2-3 minutes later (Discover, ES|QL mode, last 5 minutes):

   ```esql
   FROM logs-*
   | WHERE k8s.namespace.name == "petclinic"
   | STATS rows = COUNT(*), pods = VALUES(k8s.pod.name), service_name = VALUES(service.name)
     BY k8s.deployment.name, data_stream.dataset
   | SORT k8s.deployment.name, data_stream.dataset
   ```

   `rest`, `visits`, `billing` and `visit-notification` only show `generic.otel`; `frontend` only `filelogreceiver.otel`.

Helm replaces lists instead of merging them, so the file holds the complete `include` / `exclude` lists of `collectors.daemon.config.receivers.filelog`. The daemon collector restarts and reads the files from their end (no backfill). To go back to the default behaviour: `helm rollback opentelemetry-kube-stack <revision> -n opentelemetry-operator-system` (see `helm history`).

## Building your own images (optional)

Only needed if you change the code. The script builds **multi-arch images (`linux/amd64` + `linux/arm64`)** with `docker buildx` and increments the tag (`vN`) from the local ones:

```bash
./build.sh --push             # build and push all images
./build.sh --push frontend    # only the frontend static image (mauiroma/elastic-petclinic-angular-envoy)
./build.sh --push visits      # only the .NET visits image (mauiroma/elastic-petclinic-visits-dotnet)
./build.sh --push notification  # only the Go notification image (mauiroma/elastic-petclinic-visit-notification-go)
./build.sh --push billing     # only the Python billing image (mauiroma/elastic-petclinic-billing-python)
./build.sh --push chaos       # only the Python chaos image (mauiroma/elastic-petclinic-chaos-python)
./build.sh --push loadgen     # only the Locust load generator image (mauiroma/elastic-petclinic-loadgen-locust)
./build.sh --push rest        # only the REST image (mauiroma/elastic-petclinic-rest-spring)
```

`--push` is required because multi-platform images are built and pushed in one step (the script creates a `petclinic-multiarch` buildx builder the first time). For a quick single-arch build that stays local use e.g. `PLATFORM=linux/arm64 ./build.sh loadgen`. Change `ENVOY_IMAGE` / `VISITS_IMAGE` / `NOTIF_IMAGE` / `BILLING_IMAGE` / `CHAOS_IMAGE` / `LOADGEN_IMAGE` / `REST_IMAGE` in [`build.sh`](./build.sh) to use your own repository. The script never deploys: roll out with Helm.

```bash
helm upgrade elastic-petclinic-edot ./helm/elastic-petclinic-edot \
  --set frontend.image.tag=vN --set visits.image.tag=vN \
  --set notification.image.tag=vN --set billing.image.tag=vN --set chaos.image.tag=vN --set loadgen.image.tag=vN --set rest.image.tag=vN
```

> All images are multi-arch, so the same tags run on x86 and on arm64 nodes (Apple Silicon minikube, Graviton/Axion) without any change.

## Troubleshooting

| Symptom | What to check |
|---|---|
| `503`/`502` on `/petclinic/api/` | `rest` pod not Ready yet (it takes ~1–2 min), or wrong `frontend.restHost`. Logs: `kubectl logs deploy/frontend -c envoy -n petclinic` |
| New image not picked up | Use a new tag, or `kubectl rollout restart deployment/frontend -n petclinic` |
| No browser telemetry in Kibana | `frontend.otelCollectorHost` must match the collector service (`kubectl get svc -n opentelemetry-operator-system`); check the browser console for failed `/otel/v1/...` calls |
| No invoices after adding a visit | `kubectl logs deploy/billing -n petclinic` (waits for `redis` and `kafka`); the Invoices page is served by the billing service through `/petclinic/api/invoices` |
| No notification line after adding a visit | `kubectl logs deploy/visit-notification -n petclinic` (waits for `kafka`); the visits log says `Published visit.created ...` or the Kafka error |
| Visits missing / `502` on `/petclinic/api/visits` | `kubectl get pods -n petclinic` (`visits` waits for `redis`); logs: `kubectl logs deploy/visits -n petclinic` |
| No backend telemetry | The `Instrumentation` resource `elastic-instrumentation` must exist in `opentelemetry-operator-system` with `java`, `dotnet` and `python` sections (`kubectl get instrumentation -A`) |
| `frontend-proxy → rest` edge missing | Wait a couple of minutes and widen the time range; the edge needs traffic through `/petclinic/api/` |

## Credits

The Angular frontend and the Spring Boot REST service are derived from the [Spring PetClinic community](https://github.com/spring-petclinic) projects [spring-petclinic-angular](https://github.com/spring-petclinic/spring-petclinic-angular) and [spring-petclinic-rest](https://github.com/spring-petclinic/spring-petclinic-rest), licensed under the Apache License 2.0 (see [`rest-spring/LICENSE.txt`](./rest-spring/LICENSE.txt)). Their copyright notices are kept and the files have been modified. The other services and the Helm chart are original to this demo. Spring is a trademark of its owner; it is mentioned only to describe the technology used.
