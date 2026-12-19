# Relay

**Real-Time IoT Telemetry & Monitoring Platform**

Relay monitors simulated IoT sensors through an MQTT telemetry pipeline. It stores validated readings in TimescaleDB, serves historical queries over ASP.NET Core, and streams current sensor readings to a React dashboard with SignalR.

This project modernizes [Rajeev Kumar's original IoT Telemetry Platform](https://github.com/RAJEEV2510/iot-telemetry-timescale) under its MIT license. It retains the original ingestion, database, simulator, and query architecture. The modernization introduces a React/TypeScript interface, integrated static hosting, Windows-native launchers, dependency checks, process ownership, and local benchmark tooling.

## Features

- Random-walk simulation of temperature, humidity, and battery readings.
- Live device counts, incoming message rate, current sensor table, and storage statistics.
- Selectable device history with average and maximum temperature and average humidity charts.
- One-second live snapshots, automatic SignalR reconnection, and storage/history refresh.
- MQTT shared subscription, bounded channel, concurrent batched binary COPY writes, load shedding, retries, and graceful channel draining.
- Time-partitioned raw readings, compression, retention, and continuous minute aggregates.

## Architecture

```mermaid
flowchart LR
    S["Sensor simulator (.NET)"] -->|"MQTT QoS 0"| M["Eclipse Mosquitto"]
    M -->|"Shared subscription"| I["Ingestion worker (.NET)"]
    I -->|"Binary COPY"| D[("PostgreSQL + TimescaleDB")]
    M -->|"Direct subscription"| A["ASP.NET Core API"]
    D -->|"Dapper queries"| A
    A -->|"REST + SignalR"| F["Relay React dashboard"]
```

### Ingestion data flow

```mermaid
flowchart LR
    MQTT["devices/{deviceId}/telemetry"] --> P["Parse JSON and validate"]
    P -->|"Invalid"| R["Rejected metric"]
    P -->|"Valid"| C["Bounded channel (100,000)"]
    C -->|"Full"| DR["Dropped metric"]
    C --> W1["Writer 1"]
    C --> W2["Writer 2"]
    W1 -->|"COPY up to 5,000 / 500 ms"| H[("telemetry hypertable")]
    W2 -->|"COPY up to 5,000 / 500 ms"| H
    H --> CA[("telemetry_1m continuous aggregate")]
```

## Stack

| Layer | Technology |
|---|---|
| Dashboard | React 18, TypeScript, Vite, Tailwind CSS, Lucide React, Chart.js/react-chartjs-2, Microsoft SignalR JS 8 |
| Services | .NET 8, ASP.NET Core Minimal APIs, Dapper, Npgsql, MQTTnet, .NET channels |
| Data and messaging | PostgreSQL, TimescaleDB, Eclipse Mosquitto MQTT |
| Validation | xUnit, Vitest, ESLint, TypeScript, Prettier, GitHub Actions |
| Local operation | Windows PowerShell and Batch |

## Windows prerequisites

1. [.NET 8 SDK](https://dotnet.microsoft.com/download/dotnet/8.0)
2. [Node.js 22 or newer](https://nodejs.org/) with npm
3. [PostgreSQL](https://www.postgresql.org/download/windows/) with `psql`. PostgreSQL 16 with TimescaleDB 2.17-series is the upstream target.
4. A compatible **TimescaleDB Community Edition** extension for your exact PostgreSQL major version and architecture. Follow the [official TimescaleDB installation guide](https://www.tigerdata.com/docs/get-started/choose-your-path/install-timescaledb) and [release downloads](https://github.com/timescale/timescaledb/releases).
5. [Eclipse Mosquitto 2.x](https://mosquitto.org/download/) with MQTT 5 shared-subscription support.

Normal Relay startup requires a regular Windows account. Install and configure the system database and broker separately, using your usual Windows setup.

### PostgreSQL and TimescaleDB

Start your PostgreSQL instance. Install a matching TimescaleDB Windows package or build the extension against your installed PostgreSQL version. Configure `shared_preload_libraries` and any required TimescaleDB settings according to the installation guide, then restart PostgreSQL.

Verify that the extension is available:

```powershell
psql -h 127.0.0.1 -p 5432 -U postgres -d postgres -c "SELECT name, default_version FROM pg_available_extensions WHERE name = 'timescaledb';"
```

If the native Windows PostgreSQL build has no compatible TimescaleDB package, you may run PostgreSQL and TimescaleDB in WSL2 using a supported Ubuntu/Debian installation. Use the official Linux package instructions from the same installation guide. Configure PostgreSQL to accept connections from the Windows host, use the reachable host and port in Relay configuration, and install a Windows `psql` client. TimescaleDB is required for Relay's database schema and queries.

The configured PostgreSQL role must be allowed to connect to the maintenance database (default `postgres`), create the dedicated telemetry database if absent, and create the TimescaleDB extension, tables, indexes and policies. If your role lacks privileges, have the database administrator create and initialize the dedicated database before setup. Use the existing PostgreSQL password.

### Mosquitto

Start an existing local broker or configure Relay to launch its own broker. For manual startup, run this from the project root in a terminal:

```powershell
& 'C:\Program Files\mosquitto\mosquitto.exe' -c (Join-Path $PWD 'mosquitto/mosquitto.conf')
```

The included configuration listens on local loopback port 1883 and permits anonymous connections for local development. It disables broker persistence. Relay's own broker launcher creates an equivalent configuration using the configured port. Existing broker instances can be reused and are left running when Relay stops. The unchanged backend expects an MQTT broker that permits unauthenticated telemetry publishing and subscription.

## Initial setup and one-click startup

Open a Windows terminal in the repository or double-click `setup.bat`. For a server that requires a password, create the local configuration first:

```bat
copy relay.config.example.json relay.local.json
notepad relay.local.json
```

Set the database credentials, PostgreSQL host/port, and broker settings in `relay.local.json`. The configuration is ignored by version control. To use a Relay-owned MQTT broker, set `Mqtt.StartLocalBroker` to true and optionally specify its executable path.

```bat
setup.bat
start.bat
```

Setup checks the tools, verifies PostgreSQL connectivity and TimescaleDB availability, initializes only the configured database using `db/init.sql`, restores .NET dependencies, installs locked npm dependencies, builds both stacks, and validates the frontend. It preserves existing configuration and telemetry rows. Existing retention policies continue to apply.

After successful setup, double-click **start.bat**. It launches ingestion, API, and simulator, checks service readiness and opens the dashboard at **http://127.0.0.1:8080** (or the configured API port). ASP.NET Core serves the built frontend from `src/Telemetry.Api/wwwroot`, so a Node.js process is unnecessary in this mode. Startup reuses current build artifacts and rebuilds stale source when required.

## Development

```bat
dev.bat
```

The development launcher uses Debug backend builds, the ASP.NET Core Development environment, API file watching through `dotnet watch`, and Vite hot module replacement at http://127.0.0.1:5173. Vite proxies REST, health, and the SignalR hub to the configured API port. Restart Relay for changes to ingestion or simulator source. Logs are written to `.relay/logs` for both modes.

For independent service startup after setup:

```bat
start-ingestion.bat
start-backend.bat
start-simulator.bat
start-frontend.bat
```

You can also run frontend tooling directly from `frontend` (`npm run dev`, `npm run build`, `npm run lint`, `npm run test`, `npm run typecheck`).

## Scripts

| Command | Purpose |
|---|---|
| `setup.bat` | First-time configuration, prerequisites, safe schema initialization, restore, build and validation |
| `start.bat` | Integrated local operation, readiness checks and browser launch |
| `stop.bat` | Gracefully stop only tracked Relay processes, starting with the simulator |
| `restart.bat` | Stop then start integrated mode |
| `status.bat` | Database, MQTT, API, frontend and owned process status |
| `dev.bat` | Debug services and Vite HMR |
| `build.bat` | Build frontend, copy static assets and compile .NET solution |
| `test.bat` | xUnit, Vitest, TypeScript, ESLint and live API/SignalR negotiation checks when available |
| `start-frontend.bat` | Vite development server |
| `start-backend.bat` | ASP.NET Core API |
| `start-simulator.bat` | MQTT telemetry simulator |
| `start-ingestion.bat` | MQTT ingestion worker |
| `benchmark.bat` | Sequential simulator workloads and local measured report |

Launchers resolve paths from their own directory and can be invoked from any working directory. They return an error exit code on failure. For setup, test and troubleshooting output, run the batch file from an existing terminal. Process identities and stop markers live in `.relay/runtime`. The logs directory contains `api.log`, `ingestion.log`, `simulator.log`, `frontend.log`, `mqtt.log` and corresponding `.error.log` files. Read the appropriate logs for failed startup. A cooperative stop file requests application shutdown, and a bounded wait allows ingestion to drain before forced shutdown if necessary.

## Configuration

Copy `relay.config.example.json` to `relay.local.json` before editing. Every launcher loads the local configuration and maps settings onto the existing .NET environment variables.

| Local configuration | Default | Environment / behavior |
|---|---|---|
| `Database.Host`, `Port`, `Name`, `Username`, `Password` | 127.0.0.1, 5432, telemetry, postgres, blank | Builds `ConnectionStrings__Timescale`. Use a simple lowercase database identifier. |
| `Database.MaintenanceDatabase` | postgres | Database used for checking extension and creating the dedicated target |
| `Database.PsqlPath` | auto-discover | Optional absolute `psql.exe` path |
| `Mqtt.Host`, `Port` | 127.0.0.1, 1883 | `Mqtt__Host`, `Mqtt__Port` |
| `Mqtt.StartLocalBroker`, `ExecutablePath` | false, auto-discover | Optional managed loopback broker |
| `ApiPort`, `FrontendPort` | 8080, 5173 | `ASPNETCORE_URLS`, Vite port and proxy target |
| `Simulator.Devices`, `RatePerDevice` | 200, 5 | `Simulator__Devices`, `Simulator__RatePerDevice` |
| `Ingestion.QueueCapacity`, `WriterCount` | 100000, 2 | `Ingestion__QueueCapacity`, `Ingestion__WriterCount` |
| `Ingestion.MaxBatchSize`, `MaxBatchDelayMs` | 5000, 500 | `Ingestion__MaxBatchSize`, `Ingestion__MaxBatchDelayMs` |

For standalone Vite tooling, `frontend/.env.example` documents `RELAY_API_TARGET` and `RELAY_FRONTEND_PORT`. Launcher values take precedence. Keep database secrets in local backend configuration. The optional public `VITE_API_BASE_URL` is for a separately configured cross-origin API. The standard integrated and Vite-proxy modes use same-origin requests.

## API and live events

| Endpoint | Contract |
|---|---|
| `GET /api/devices` | Array of latest `{deviceId,time,temperature,humidity,battery}` records from the past 10 minutes |
| `GET /api/devices/{deviceId}/readings?minutes=15` | Up to 2,000 raw records, newest first, over a 1–1440 minute window |
| `GET /api/devices/{deviceId}/aggregates?hours=1` | Minute records `{bucket,avgTemperature,maxTemperature,avgHumidity,minBattery,readings}` over a 1–168 hour window |
| `GET /api/stats` | `{approximateRows,readingsLastMinute,activeDevices,hypertableBytes,chunks,compressedChunks}` |
| `GET /health` | `{status:"healthy"}` after database connection succeeds |
| `/hubs/telemetry` | SignalR hub with event `snapshot` |

The `snapshot` event carries `{messagesPerSecond,deviceCount,devices}`. The API broadcasts once per second. `deviceCount` is the number of devices seen by the API process, with up to 500 devices sorted by ID in the payload. The dashboard shows historical data from the stored-device API when a live device snapshot is unavailable. The stored statistics refresh every five seconds and selected one-hour aggregate history every fifteen seconds.

MQTT readings use topic `devices/{deviceId}/telemetry` with payload:

```json
{"ts":1700000000000,"temperature":21.5,"humidity":40.2,"battery":97.1}
```

The ingestion subscription is `$share/ingestion/devices/+/telemetry`. Valid temperature range is -50 to 150 °C, and humidity and battery range is 0 to 100 percent. The simulator uses its original narrower random-walk ranges. The live API independently subscribes to all device topics.

## Database design

The reusable SQL in `db/init.sql` retains the original database definitions. Setup preserves existing compression settings when the hypertable already has compression enabled.

| Feature | Setting |
|---|---|
| Hypertable | 1-day time chunks |
| Index | `(device_id, time DESC)` |
| Compression | By device and descending time, after 2 days |
| Retention | Raw telemetry 30 days, minute rollups 365 days |
| Continuous aggregate | `telemetry_1m`, refresh every minute and real-time aggregation enabled |

The ingestion service retains the original channel capacity, concurrent writers, size-or-time batching, exponential backoff (five total attempts), failed-row metrics and graceful shutdown behavior. MQTT telemetry uses QoS 0, and a full queue sheds load. These design choices permit message loss under overload or transport failure.

## Testing and benchmarks

```bat
test.bat
```

This runs existing parser and batch-reader xUnit tests alongside frontend API and live-connection lifecycle tests, TypeScript and ESLint. When the configured database and MQTT broker are available, the script checks actual stored devices, raw queries, aggregates, stats, and a real SignalR snapshot. If Relay is stopped and prerequisites are ready, it starts the full pipeline temporarily and shuts down its owned processes after the integration check. This produces normal telemetry in the configured database. Manual browser checks should verify live updates, device switching, reconnecting, and responsive layouts.

CI builds/tests the backend and frontend on Windows without requiring external infrastructure. Full local integration requires a running TimescaleDB and Mosquitto instance.

```bat
stop.bat
benchmark.bat
```

The benchmark runs 100, 200, 500 and 1000 simulated devices at 5 messages per device per second, each with a warm-up and measured interval. It stores raw metrics and logs in `.relay/benchmarks` and appends results to [docs/BENCHMARKS.md](docs/BENCHMARKS.md). Run on an otherwise idle local test database/broker to minimize interference. Normal simulator writes accumulate in that database throughout the workloads.

## Troubleshooting

| Symptom | Check |
|---|---|
| Missing SDK or Node | Install the listed prerequisites, reopen the terminal and rerun setup |
| PostgreSQL connection refused | Confirm server is running, host/port correct, credentials and `pg_hba.conf` permit local access |
| TimescaleDB unavailable | Install a matching extension and configure PostgreSQL as directed. Consider WSL2 if native compatibility is unavailable. |
| Schema creation fails | Verify the configured role has database/extension permissions |
| MQTT connection fails | Verify Mosquitto is running, listening on configured host/port and accepts local anonymous MQTT connections |
| Port occupied | Change the relevant local port or stop the conflicting process yourself |
| No telemetry | Inspect simulator and ingestion logs, check broker connectivity and verify `/api/stats` |
| Empty historical chart | Wait for data to be written and aggregates to become available |
| Stale data after disconnect | Inspect the connection indicator. SignalR reconnects automatically and retries initial failures. |
| Startup exits | Run `status.bat`, read .relay logs, correct the problem, retry |

## Known limitations

- The live snapshot includes at most 500 devices, exactly as in the upstream contract. The full live count may be higher.
- The live cache tracks devices seen since the API started, and stored device discovery covers recent database data.
- Statistics use an approximate total row count and independent live and stored rates.
- API/database health and the SignalR transport indicator represent separate states. A connected hub can be idle if MQTT has no messages.
- The local configuration assumes an isolated development environment. The inherited broker and application API are unauthenticated.
- COPY latency and browser rendering metrics are not exposed by the existing ingestion metrics. Measured and unavailable results are documented in the benchmark report.

## Project structure

```text
Relay/
  frontend/                     React + TypeScript dashboard, tests, lockfile
  src/
    Telemetry.Api/              REST, SignalR and built frontend hosting
    Telemetry.Core/             Telemetry model, parser, topics, batching
    Telemetry.Ingestion/        MQTT listener, channel, binary COPY, metrics
    Telemetry.Simulator/        Original random-walk sensor simulator
  tests/Telemetry.Tests/         Original xUnit tests
  db/init.sql                    TimescaleDB schema and policies
  mosquitto/mosquitto.conf        Local broker configuration
  scripts/                      Windows launcher and benchmark implementation
  docs/BENCHMARKS.md              Benchmark methodology and results
  relay.config.example.json     Local configuration template
  IotTelemetry.sln               Existing .NET solution
  *.bat                          Windows launchers
```

## License

Distributed under the [MIT license](LICENSE), copyright © 2026 Rajeev Kumar. Original source and attribution: [RAJEEV2510/iot-telemetry-timescale](https://github.com/RAJEEV2510/iot-telemetry-timescale).
