# Relay local performance benchmarks

## Method

Run `benchmark.bat` from the project root after setup, with Relay stopped and a dedicated PostgreSQL/TimescaleDB database and MQTT broker available. The launcher uses the original simulator, original ingestion workers, production API, and built dashboard. It runs each case for 30 seconds of warm-up and 90 seconds of measurement. It starts and stops the owned services between cases. The local configuration is preserved, and normal telemetry rows remain in the database after each case.

| Devices | Configured messages per device/sec | Theoretical target messages/sec |
|---:|---:|---:|
| 100 | 5 | 500 |
| 200 | 5 | 1,000 |
| 500 | 5 | 2,500 |
| 1,000 | 5 | 5,000 |

Target rates above are arithmetic workload settings. They are independent of experimentally achieved throughput. Default ingestion settings are 2 writers, 100,000 buffered readings, 5,000 maximum rows per batch and 500 ms maximum batch wait.

Measurement sources:

- Simulator log: actual publishing rate.
- Ingestion log: actual received and written rates, queue depth, rejected/dropped/failed row counts. Queue utilization is sampled depth divided by configured capacity. Failed rows represent final failure after retry. Individual retry attempts can be inspected in the logs.
- API: timed requests to stats, devices, and one device's historical aggregate. Report successful-response p50/p95 and request failures.
- Relay-owned processes: sampled CPU utilization normalized by logical processor count and summed working set in MiB. Shared infrastructure and browser processes are outside these process measurements.
- Database settings: PostgreSQL and TimescaleDB version, shared buffers, max connections, work memory, worker limit and WAL size. Existing metrics do not directly time each binary COPY operation.
- Dashboard: a SignalR client records real snapshot delivery intervals and first-device reading age. Inspect chart responsiveness and device selection in a browser during each workload and record any delays, stalled interactions or errors separately. API latency and SignalR cadence do not measure browser render performance.

Raw samples and service logs are captured in `.relay/benchmarks/<run timestamp>/<device count>`. Successful and failed workload rows are appended below by the script. Ingestion's 10-second log intervals can overlap phase boundaries. This is a local development workload, with potential effects from database history, caches, hardware and concurrent processes.

## Initial validation environment — 2026-12-19

- Host CPU: Intel Core i7-8665U @ 1.90 GHz, 4 physical cores / 8 logical processors.
- OS: Microsoft Windows 11 Pro, build 10.0.26300, with 15.78 GiB physical RAM.
- .NET SDK: 8.0.428 (workspace-local), Node.js 24.0.2, npm 11.19.1.
- Configured defaults: 2 ingestion writers, 100000 queue capacity, 5000 maximum batch rows, 500 ms delay.
- PostgreSQL and Mosquitto ports 5432 / 1883 were unreachable. Windows `psql.exe` and `mosquitto.exe` were unavailable in the inspected paths. An installed Ubuntu 24.04 WSL distribution was also checked, with neither PostgreSQL client tooling nor Mosquitto available.
- Database configuration was unavailable for this benchmark environment.

| Devices | Theoretical target msg/s | Published msg/s | Received msg/s | Written msg/s | Reject/drop/fail | Queue % | COPY latency | API latency | CPU/RAM | Dashboard responsiveness |
|---:|---:|---|---|---|---|---|---|---|---|---|
| 100 | 500 | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured |
| 200 | 1,000 | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured |
| 500 | 2,500 | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured |
| 1,000 | 5,000 | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured | Unmeasured |

All four workloads are blocked by missing PostgreSQL/TimescaleDB and MQTT prerequisites. No throughput, resource-usage or dashboard-load results are claimed. After installing/configuring these prerequisites:

```bat
setup.bat
stop.bat
benchmark.bat
```

## Verified implementation checks in this environment

| Check | Result |
|---|---|
| .NET 8 Release solution build | Passed, all five projects, zero compiler warnings/errors |
| Existing xUnit suite | Passed, 18 of 18 |
| Frontend build, TypeScript and ESLint | Passed |
| Vitest API and SignalR lifecycle tests | Passed, 5 of 5 |
| Integrated ASP.NET Core static hosting | HTTP 200 for the built dashboard and JavaScript bundle |
| SignalR hub negotiation | Passed, connection token returned on the running local API |
| Cooperative API stop | Passed, process exit code 0 |
| Individual frontend launch, duplicate protection, status and stop | Passed, including invocation from a different working directory |
| Actual path containing spaces | Passed for the standalone Vite launcher, React module HTTP request, status and owned-process stop |
| Dashboard layout | Visually checked disconnected and error states at desktop, tablet-width and 400px mobile viewports |
| Full setup, start and restart | Correctly returned a nonzero exit code for unavailable prerequisites |
| Live telemetry, stored history, schema reuse, ingestion drain and benchmark workloads | Blocked pending PostgreSQL/TimescaleDB and Mosquitto |

The passing negotiation check confirms the API route and handshake. Live snapshots with actual simulated sensor readings require a running MQTT broker and database for the full pipeline.

### Benchmark attempt 2026-12-19 20:00:48 UTC
Prerequisite checks blocked execution. No workload measurements were collected.
