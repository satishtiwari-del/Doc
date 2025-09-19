# WOPI + Collabora Online Load Testing Toolkit

This repository includes a Playwright-based WOPI load test, a multi-process runner, and cluster configs for scaling Collabora Online to very high concurrency.

## Multi-process Playwright Runner

Commands:

```
npm run start:server               # start WOPI host
npm run runner:mp -- \
  --total 1000 \
  --workers 10 \
  --perWorker 100 \
  --pool 4 --contexts 2 --pages 1 \
  --ramp 600 --ready 240000 --direct 1
```

Environment variables used by workers:

- WOPI_TOTAL_USERS: users per worker
- WOPI_WORKER_ID: worker ordinal (auto)
- WOPI_BROWSER_POOL_SIZE: Chromium instances per worker
- WOPI_MAX_CONTEXTS: max concurrent Playwright contexts per worker
- WOPI_PAGES_PER_CONTEXT: pages per context
- WOPI_RAMP_PER_USER_MS: stagger delay per user
- WOPI_READY_TIMEOUT_MS: editor readiness budget
- WOPI_GOTO_TIMEOUT_MS: navigation timeout
- WOPI_DIRECT_IFRAME: 1 to skip Angular preview and load cool.html directly

Telemetry per user (logged and returned):

- iframeNavigatedAt, iframeAttachedAt, editorUiReadyAt, firstClickAt, finishedAt

## Collabora Cluster (High Level)

1. Deploy multiple `coolwsd` instances (Docker or VM) close to the WOPI host (same region/VPC).
2. Put NGINX/HAProxy in front with sticky sessions by `WOPISrc` parameter.
3. Tune `coolwsd.xml` per node. See `coolwsd.xml` in repo as a starting point.
4. Size nodes for unique-doc concurrency: kits are CPU/RAM heavy.

### Example HAProxy (scripts/haproxy-collabora.cfg)
Sticky by `WOPISrc`, two-minute timeouts, health checks. Update backend IPs.

### Example NGINX (scripts/nginx-collabora.conf)
Consistent hash by `WOPISrc` to keep sessions on one node.

## WOPI Host Scaling

- Stateless, async I/O; stream file bytes.
- Multiple replicas behind LB with health checks.
- Long enough access_token_ttl; clocks in sync (NTP).

## Simulating 100,000 Users

Distribute across runner nodes and Collabora nodes to avoid single-machine saturation.

Suggested starting plan (adjust per hardware and documents):

- Collabora: 10 nodes, each 32 vCPU / 64 GB RAM
  - `max_docs`: 400, `max_concurrency`: 16
  - Expect ~300–400 unique docs/node (light spreadsheets); validate and tune.
- Runner farm: 50 nodes, each simulating 2,000 users
  - On each runner: `WOPI_BROWSER_POOL_SIZE=6`, `WOPI_MAX_CONTEXTS=2`, `WOPI_PAGES_PER_CONTEXT=1`
  - `WOPI_RAMP_PER_USER_MS=500–1000`, `WOPI_READY_TIMEOUT_MS=240000`, `WOPI_DIRECT_IFRAME=1`
- WOPI host: 4–6 replicas (4 vCPU / 8–16 GB), colocated with Collabora.

This yields 100k concurrent sessions distributed; increase nodes if perf headroom is low.

## Tips

- Prefer direct cool.html during synthetic load to remove front-end bottlenecks.
- Pre-warm: prespawn docs and open a small canary set before ramp.
- Record CPU, memory, and open kits on each Collabora node; scale horizontally when kit creation or render latency rises.

# Test3

This project was generated using [Angular CLI](https://github.com/angular/angular-cli) version 20.0.4.

## Development server

To start a local development server, run:

```bash
ng serve
```

Once the server is running, open your browser and navigate to `http://localhost:4200/`. The application will automatically reload whenever you modify any of the source files.

### Collabora integration (WOPI dev server)

Start the backend server that handles uploads to `./Documents` and WOPI endpoints:

```bash
npm run start:server
```

By default it listens on `http://localhost:3000` and stores uploaded files in `./Documents`.
Set environment variable `COLLABORA_URL` to your Collabora Online instance if different from `http://localhost:9980`.
Frontend continues to store files in browser local storage; uploads are mirrored to the backend for Collabora editing.

#### Run Collabora in Docker

We provide a `docker-compose.yml` to run Collabora CODE locally:

```bash
docker compose up -d collabora
```

Then run the WOPI host with an external base URL (so Collabora can call back):

Windows PowerShell:
```powershell
$env:COLLABORA_URL="http://localhost:9980"; $env:WOPI_EXTERNAL_BASE_URL="http://host.docker.internal:3000"; npm run start:server
```

macOS/Linux:
```bash
COLLABORA_URL=http://localhost:9980 WOPI_EXTERNAL_BASE_URL=http://host.docker.internal:3000 npm run start:server
```

Notes:
- Ensure `host.docker.internal` resolves from inside the Collabora container (works on Docker Desktop). If not, replace with your host LAN IP.
- Collabora is started with SSL disabled for local development.

## Code scaffolding

Angular CLI includes powerful code scaffolding tools. To generate a new component, run:

```bash
ng generate component component-name
```

For a complete list of available schematics (such as `components`, `directives`, or `pipes`), run:

```bash
ng generate --help
```

## Building

To build the project run:

```bash
ng build
```

This will compile your project and store the build artifacts in the `dist/` directory. By default, the production build optimizes your application for performance and speed.

## Running unit tests

To execute unit tests with the [Karma](https://karma-runner.github.io) test runner, use the following command:

```bash
ng test
```

## Running end-to-end tests

For end-to-end (e2e) testing, run:

```bash
ng e2e
```

Angular CLI does not come with an end-to-end testing framework by default. You can choose one that suits your needs.

## Additional Resources

For more information on using the Angular CLI, including detailed command references, visit the [Angular CLI Overview and Command Reference](https://angular.dev/tools/cli) page.
