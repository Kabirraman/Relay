import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import { chromium } from 'playwright';
import { HubConnectionBuilder, LogLevel } from '@microsoft/signalr';

const count = Number(process.argv[2]);
assert([100, 200, 500, 1000].includes(count), 'Unsupported workload');
const root = resolve(import.meta.dirname, '../..');
const evidence = resolve(root, 'evidence', String(count));
mkdirSync(evidence, { recursive: true });
const base = 'http://127.0.0.1:8080';
const warmupSeconds = 30;
const measureSeconds = 90;
const services = [];
const ingestionSamples = [];
const publishSamples = [];
const copySamples = [];
const snapshots = [];
const apiSamples = [];
const resourceSamples = [];
const containerSamples = [];
const interactions = [];
const checks = {};
const pageErrors = [];
let browser, page, connection, startTime, endTime, publishStart, finalPublished, finalIngestion;
const environment = {
  ...process.env,
  ASPNETCORE_URLS: base,
  DOTNET_ENVIRONMENT: 'Production',
  ASPNETCORE_ENVIRONMENT: 'Production',
  ConnectionStrings__Timescale:
    'Host=127.0.0.1;Port=5432;Database=telemetry;Username=postgres;Password=relay-test-only',
  Mqtt__Host: '127.0.0.1',
  Mqtt__Port: '1883',
  Simulator__Devices: String(count),
  Simulator__RatePerDevice: '5',
  Ingestion__QueueCapacity: '100000',
  Ingestion__WriterCount: '2',
  Ingestion__MaxBatchSize: '5000',
  Ingestion__MaxBatchDelayMs: '500',
  RELAY_BENCHMARK_COPY_TIMING: '1',
};

function save(name, value) {
  writeFileSync(resolve(evidence, name), JSON.stringify(value, null, 2) + '\n');
}

function log(line) {
  console.log(line);
  appendFileSync(resolve(evidence, 'execution.txt'), new Date().toISOString() + ' ' + line + '\n');
}

function collect(line, time, name) {
  if (name === 'simulator') {
    const sample = /sent=(\d+) rate=(\d+)\/s total_sent=(\d+)/.exec(line);
    if (sample)
      publishSamples.push({ time, sent: +sample[1], rate: +sample[2], total: +sample[3] });
    const final = /final total_sent=(\d+)/.exec(line);
    if (final) finalPublished = +final[1];
  }
  if (name === 'ingestion') {
    const sample =
      /received=(\d+)\/s written=(\d+)\/s queue=(\d+) total_written=(\d+) rejected=(\d+) dropped=(\d+) failed=(\d+) total_received=(\d+)/.exec(
        line,
      );
    if (sample)
      ingestionSamples.push({
        time,
        receivedRate: +sample[1],
        writtenRate: +sample[2],
        queue: +sample[3],
        written: +sample[4],
        rejected: +sample[5],
        dropped: +sample[6],
        failed: +sample[7],
        received: +sample[8],
      });
    const copy = /benchmark_copy_ms=([\d.]+) rows=(\d+)/.exec(line);
    if (copy) copySamples.push({ time, ms: +copy[1], rows: +copy[2] });
    const final =
      /final received=(\d+) written=(\d+) queue=(\d+) rejected=(\d+) dropped=(\d+) failed=(\d+)/.exec(
        line,
      );
    if (final)
      finalIngestion = {
        received: +final[1],
        written: +final[2],
        queue: +final[3],
        rejected: +final[4],
        dropped: +final[5],
        failed: +final[6],
      };
  }
}

function startService(name, project) {
  const directory = resolve(root, 'src', project);
  const marker = resolve(evidence, name + '.stop');
  if (existsSync(marker)) unlinkSync(marker);
  const child = spawn('dotnet', [resolve(directory, 'bin/Release/net8.0', project + '.dll')], {
    cwd: directory,
    env: { ...environment, RELAY_STOP_FILE: marker },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const service = { name, child, marker, lines: [], closed: false };
  services.push(service);
  const capture = (stream, label) =>
    createInterface({ input: stream }).on('line', (line) => {
      service.lines.push(line);
      appendFileSync(
        resolve(evidence, name + '.txt'),
        new Date().toISOString() + ' ' + label + ' ' + line + '\n',
      );
      collect(line, Date.now(), name);
    });
  capture(child.stdout, 'stdout');
  capture(child.stderr, 'stderr');
  service.done = new Promise((resolveDone, rejectDone) => {
    child.once('error', rejectDone);
    child.once('close', (code, signal) => {
      service.closed = true;
      service.code = code;
      log(name + ' exited code=' + code + ' signal=' + signal);
      resolveDone({ code, signal });
    });
  });
  service.done.catch(() => {});
  log('Started ' + name + ' PID ' + child.pid);
  return service;
}

async function stopService(service) {
  if (!service || service.closed) return;
  writeFileSync(service.marker, '');
  const outcome = await Promise.race([service.done, delay(40000, null, { ref: false })]);
  if (existsSync(service.marker)) unlinkSync(service.marker);
  if (!outcome) {
    service.child.kill('SIGKILL');
    await service.done;
    throw new Error(service.name + ' failed to stop gracefully');
  }
  assert.equal(outcome.code, 0, service.name + ' exit code');
}

async function waitFor(label, predicate, timeout = 45000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await predicate()) return;
    } catch (error) {
      lastError = error;
    }
    await delay(300);
  }
  throw new Error('Timed out: ' + label + (lastError ? ' (' + lastError.message + ')' : ''));
}

async function waitLog(service, regex) {
  await waitFor(service.name + ' ' + regex, () => service.lines.some((line) => regex.test(line)));
  assert(!service.closed, service.name + ' unexpectedly exited');
}

async function request(path) {
  const response = await fetch(base + path, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(path + ' HTTP ' + response.status);
  return response.json();
}

function sql(query) {
  return execFileSync(
    'docker',
    [
      'exec',
      'relay-db',
      'psql',
      '-X',
      '-U',
      'postgres',
      '-d',
      'telemetry',
      '-v',
      'ON_ERROR_STOP=1',
      '-At',
      '-c',
      query,
    ],
    { encoding: 'utf8' },
  ).trim();
}

function initAgain() {
  return execFileSync(
    'docker',
    [
      'exec',
      '-i',
      'relay-db',
      'psql',
      '-X',
      '-U',
      'postgres',
      '-d',
      'telemetry',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    { input: readFileSync(resolve(root, 'db/init.sql')), encoding: 'utf8' },
  );
}

function percentile(values, percent) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.max(0, Math.ceil(sorted.length * percent) - 1)] : null;
}
function distribution(values) {
  const valid = values.filter(Number.isFinite);
  return {
    n: valid.length,
    p50: percentile(valid, 0.5),
    p95: percentile(valid, 0.95),
    p99: percentile(valid, 0.99),
    max: valid.length ? Math.max(...valid) : null,
  };
}
function phaseRate(samples, key) {
  const selected = samples.filter((s) => s.time >= startTime && s.time <= endTime + 1000);
  assert(selected.length >= 2, 'Insufficient samples for ' + key);
  const first = selected[0],
    last = selected.at(-1);
  return {
    rate: (last[key] - first[key]) / ((last.time - first.time) / 1000),
    seconds: (last.time - first.time) / 1000,
    samples: selected.length,
  };
}

function cpuTimes() {
  return os.cpus().reduce(
    (acc, cpu) => ({
      idle: acc.idle + cpu.times.idle,
      total: acc.total + Object.values(cpu.times).reduce((a, b) => a + b, 0),
    }),
    { idle: 0, total: 0 },
  );
}
const tickRate = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim());
function processStats(service) {
  const stat = readFileSync('/proc/' + service.child.pid + '/stat', 'utf8');
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const status = readFileSync('/proc/' + service.child.pid + '/status', 'utf8');
  return {
    name: service.name,
    ticks: Number(fields[11]) + Number(fields[12]),
    rssMiB: Number(/VmRSS:\s+(\d+)/.exec(status)[1]) / 1024,
  };
}
async function sampleResources() {
  let previous = null;
  while (Date.now() < endTime) {
    const time = Date.now(),
      host = cpuTimes();
    const processes = services.filter((service) => !service.closed).map(processStats);
    const totalTicks = processes.reduce((sum, item) => sum + item.ticks, 0);
    const rssMiB = processes.reduce((sum, item) => sum + item.rssMiB, 0);
    const elapsed = previous ? (time - previous.time) / 1000 : 0;
    resourceSamples.push({
      time,
      processes,
      relayRssMiB: rssMiB,
      relayCpuPercentOfHost: previous
        ? ((totalTicks - previous.ticks) / tickRate / elapsed / os.cpus().length) * 100
        : null,
      hostCpuPercent: previous
        ? 100 * (1 - (host.idle - previous.host.idle) / (host.total - previous.host.total))
        : null,
      hostUsedMiB: (os.totalmem() - os.freemem()) / 1048576,
    });
    previous = { time, host, ticks: totalTicks };
    await delay(2000);
  }
}

async function sampleContainers() {
  while (Date.now() < endTime) {
    const time = Date.now();
    const child = spawn('docker', [
      'stats',
      '--no-stream',
      '--format',
      '{{json .}}',
      'relay-db',
      'relay-mqtt',
    ]);
    let data = '';
    child.stdout.on('data', (chunk) => (data += chunk));
    const exit = await new Promise((resolveExit) => child.on('close', resolveExit));
    if (exit === 0)
      for (const line of data.trim().split('\n')) {
        if (line) containerSamples.push({ time, ...JSON.parse(line) });
      }
    await delay(4000);
  }
}

const endpoints = [
  '/api/devices',
  '/api/stats',
  '/api/devices/sensor-0001/readings?minutes=1',
  '/api/devices/sensor-0001/aggregates?hours=1',
];
async function measureApi() {
  while (Date.now() < endTime) {
    const cycle = Date.now();
    for (const path of endpoints) {
      const time = Date.now(),
        timer = performance.now();
      let success = false,
        error;
      try {
        await request(path);
        success = true;
      } catch (e) {
        error = e.message;
      }
      apiSamples.push({ time, path, ms: performance.now() - timer, success, error });
    }
    await delay(Math.max(0, 1000 - (Date.now() - cycle)));
  }
}
async function selectDevice(id) {
  const timer = performance.now();
  const button = page.getByRole('button', { name: id, exact: true });
  await button.click({ timeout: 15000 });
  await page
    .getByRole('img', { name: 'Historical readings for ' + id })
    .waitFor({ timeout: 15000 });
  assert.equal(await button.getAttribute('aria-pressed'), 'true');
  return performance.now() - timer;
}
async function measureBrowser() {
  let index = 0;
  while (Date.now() < endTime) {
    const id = index++ % 2 === 0 ? 'sensor-0001' : 'sensor-0002';
    const time = Date.now();
    interactions.push({ time, deviceId: id, ms: await selectDevice(id) });
    await delay(5000);
  }
}
async function startApi(name = 'api') {
  const api = startService(name, 'Telemetry.Api');
  await waitFor('API health', async () => (await request('/health')).status === 'healthy');
  await waitLog(api, /Live feed connected to MQTT/);
  return api;
}

let failure;
try {
  const env = {
    os: os.version(),
    cpu: os.cpus()[0].model,
    logicalProcessors: os.cpus().length,
    ramMiB: os.totalmem() / 1048576,
    dotnet: execFileSync('dotnet', ['--version'], { encoding: 'utf8' }).trim(),
    node: process.version,
    gitSha: process.env.GITHUB_SHA,
    runId: process.env.GITHUB_RUN_ID,
    runAttempt: process.env.GITHUB_RUN_ATTEMPT,
    database: sql(
      "SELECT version(); SELECT extversion FROM pg_extension WHERE extname='timescaledb'; SHOW shared_buffers; SHOW work_mem; SHOW max_connections; SHOW max_worker_processes; SHOW max_wal_size;",
    ),
    mqtt: execFileSync('docker', ['inspect', '--format', '{{.Config.Image}}', 'relay-mqtt'], {
      encoding: 'utf8',
    }).trim(),
    writers: 2,
    queueCapacity: 100000,
    maxBatchSize: 5000,
    maxBatchDelayMs: 500,
  };
  save('environment.json', env);
  const ingestion = startService('ingestion', 'Telemetry.Ingestion');
  await waitLog(ingestion, /subscribed to/);
  let api = await startApi();
  const simulator = startService('simulator', 'Telemetry.Simulator');
  await waitLog(simulator, /Connected to MQTT broker/);
  publishStart = Date.now();
  connection = new HubConnectionBuilder()
    .withUrl(base + '/hubs/telemetry')
    .withAutomaticReconnect()
    .configureLogging(LogLevel.Warning)
    .build();
  connection.on('snapshot', (snapshot) => {
    const time = Date.now(),
      reading = snapshot.devices[0];
    snapshots.push({
      time,
      count: snapshot.deviceCount,
      size: snapshot.devices.length,
      rate: snapshot.messagesPerSecond,
      ageMs: reading ? time - Date.parse(reading.time) : null,
    });
  });
  await connection.start();
  await waitFor('full SignalR device count', () =>
    snapshots.some((s) => s.count === count && s.size === Math.min(count, 500) && s.rate > 0),
  );
  const live = snapshots.find(
    (s) => s.count === count && s.size === Math.min(count, 500) && s.rate > 0,
  );
  checks.signalR = { count: live.count, snapshotSize: live.size, messagesPerSecond: live.rate };
  await waitFor('stored devices', async () => (await request('/api/devices')).length === count);
  const raw = await request('/api/devices/sensor-0001/readings?minutes=1');
  assert(raw.length > 0 && raw[0].deviceId === 'sensor-0001');
  await waitFor(
    'real aggregate data',
    async () => (await request('/api/devices/sensor-0001/aggregates?hours=1')).length > 0,
  );
  const aggregate = await request('/api/devices/sensor-0001/aggregates?hours=1');
  const stats = await request('/api/stats');
  assert(stats.readingsLastMinute > 0 && stats.activeDevices === count);
  checks.rest = {
    activeDevices: stats.activeDevices,
    rawRows: raw.length,
    aggregateRows: aggregate.length,
    storedLastMinute: stats.readingsLastMinute,
  };
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1365, height: 768 } });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(base);
  await page.locator('.connection.live').waitFor({ timeout: 30000 });
  await selectDevice('sensor-0002');
  await page.screenshot({ path: resolve(evidence, 'desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 400, height: 850 });
  try {
    await page.waitForFunction(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      undefined,
      { timeout: 8000 },
    );
  } catch (error) {
    await page.screenshot({ path: resolve(evidence, 'mobile-overflow.png'), fullPage: true });
    const layout = await page.evaluate(() => ({
      width: globalThis.innerWidth,
      scrollWidth: globalThis.document.documentElement.scrollWidth,
      overflowing: Array.from(
        globalThis.document.querySelectorAll('main, .panel, .chart, canvas, .device-scroll'),
      ).map((element) => ({
        element: element.tagName,
        className: element.className,
        width: element.getBoundingClientRect().width,
        scrollWidth: element.scrollWidth,
      })),
    }));
    save('mobile-layout.json', layout);
    throw error;
  }
  await page.screenshot({ path: resolve(evidence, 'mobile.png'), fullPage: true });
  await page.setViewportSize({ width: 1365, height: 768 });
  checks.browser = {
    desktop: true,
    mobile: true,
    selection: true,
    realChart: true,
    version: browser.version(),
  };
  await delay(Math.max(0, warmupSeconds * 1000 - (Date.now() - publishStart)));
  await waitFor('post-warmup ingestion sample', () =>
    ingestionSamples.some((s) => s.time >= publishStart + warmupSeconds * 1000),
  );
  startTime = ingestionSamples.at(-1).time;
  endTime = startTime + measureSeconds * 1000;
  log('Measurement started ' + new Date(startTime).toISOString());
  await Promise.all([measureApi(), sampleResources(), sampleContainers(), measureBrowser()]);
  await waitFor('final measurement metrics', () =>
    ingestionSamples.some((s) => s.time >= endTime - 1000),
  );
  log('Measurement finished');
  assert(
    apiSamples.every((s) => s.success),
    'API errors during measurement',
  );
  assert(
    snapshots.filter((s) => s.time >= startTime && s.time <= endTime).length > 0,
    'Missing measurement snapshots',
  );
  if (count === 100) {
    const sensorRow = page.locator('tr').filter({
      has: page.getByRole('button', { name: 'sensor-0002', exact: true }),
    });
    const previousReading = await sensorRow.innerText();
    await connection.stop();
    await stopService(api);
    await page.locator('.connection:not(.live)').waitFor({ timeout: 25000 });
    checks.browser.disconnection = true;
    api = await startApi('api-restart');
    await page.locator('.connection.live').waitFor({ timeout: 45000 });
    await selectDevice('sensor-0002');
    await waitFor(
      'new browser readings after reconnection',
      async () => (await sensorRow.innerText()) !== previousReading,
      20000,
    );
    checks.browser.reconnection = true;
    await page.screenshot({ path: resolve(evidence, 'reconnected.png'), fullPage: true });
  }
  assert.equal(pageErrors.length, 0, 'Browser uncaught errors: ' + pageErrors.join(', '));
  checks.browser.uncaughtErrors = pageErrors.length;
  await browser.close();
  browser = undefined;
  await connection.stop();
  connection = undefined;
  await stopService(simulator);
  await delay(2000);
  await stopService(ingestion);
  await stopService(api);
  assert(finalIngestion && finalPublished !== undefined, 'Missing final counters');
  const [stored, actualDevices] = sql('SELECT count(*), count(DISTINCT device_id) FROM telemetry')
    .split('|')
    .map(Number);
  const windowRows = Number(
    sql(
      "SELECT count(*) FROM telemetry WHERE time >= '" +
        new Date(startTime).toISOString() +
        "' AND time < '" +
        new Date(endTime).toISOString() +
        "'",
    ),
  );
  assert.equal(
    stored,
    finalIngestion.written,
    'Database row count differs from successful COPY counter',
  );
  assert.equal(actualDevices, count, 'Stored device count differs');
  assert.equal(finalIngestion.queue, 0, 'Queue did not drain');
  assert.equal(
    finalIngestion.received,
    finalIngestion.written +
      finalIngestion.rejected +
      finalIngestion.dropped +
      finalIngestion.failed,
    'Ingestion counters do not reconcile',
  );
  assert.equal(ingestion.lines.filter((line) => /drained and stopped/.test(line)).length, 2);
  checks.drain = true;
  writeFileSync(resolve(evidence, 'schema-reapply.txt'), initAgain());
  assert.equal(
    Number(sql('SELECT count(*) FROM telemetry')),
    stored,
    'Initialization changed stored row count',
  );
  checks.schemaReapply = true;
  const phase = (samples) => samples.filter((s) => s.time >= startTime && s.time <= endTime);
  const summary = {
    devices: count,
    actualDevices,
    targetRate: count * 5,
    warmupSeconds,
    measurementSeconds: measureSeconds,
    startedUtc: new Date(startTime).toISOString(),
    endedUtc: new Date(endTime).toISOString(),
    published: phaseRate(publishSamples, 'total'),
    received: phaseRate(ingestionSamples, 'received'),
    written: phaseRate(ingestionSamples, 'written'),
    storedEventTimeRows: windowRows,
    storedEventTimeRate: windowRows / measureSeconds,
    totals: {
      published: finalPublished,
      ...finalIngestion,
      databaseRows: stored,
      publishedMinusReceived: finalPublished - finalIngestion.received,
      publishedMinusStored: finalPublished - stored,
      lossPercent: (100 * (finalPublished - stored)) / finalPublished,
    },
    queuePeak: Math.max(...phase(ingestionSamples).map((s) => s.queue)),
    copyLatencyMs: distribution(phase(copySamples).map((s) => s.ms)),
    apiLatencyMs: Object.fromEntries(
      endpoints.map((path) => [
        path,
        distribution(apiSamples.filter((s) => s.path === path && s.success).map((s) => s.ms)),
      ]),
    ),
    apiAllLatencyMs: distribution(apiSamples.filter((s) => s.success).map((s) => s.ms)),
    apiFailures: apiSamples.filter((s) => !s.success).length,
    snapshotAgeMs: distribution(phase(snapshots).map((s) => s.ageMs)),
    snapshotGapMs: distribution(
      phase(snapshots)
        .slice(1)
        .map((s, i) => s.time - phase(snapshots)[i].time),
    ),
    browserSelectionMs: distribution(interactions.map((s) => s.ms)),
    relayCpuPercentOfHost: distribution(resourceSamples.map((s) => s.relayCpuPercentOfHost)),
    relayRssMiB: distribution(resourceSamples.map((s) => s.relayRssMiB)),
    hostCpuPercent: distribution(resourceSamples.map((s) => s.hostCpuPercent)),
    hostUsedMiB: distribution(resourceSamples.map((s) => s.hostUsedMiB)),
    containerStats: containerSamples,
    checks,
  };
  save('summary.json', summary);
  log(JSON.stringify(summary, null, 2));
} catch (error) {
  failure = error;
  endTime = Date.now();
  log('FAILED: ' + error.stack);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (connection) await connection.stop().catch(() => {});
  for (const name of ['simulator', 'ingestion', 'api-restart', 'api']) {
    const service = services.find((s) => s.name === name);
    try {
      await stopService(service);
    } catch (error) {
      log('Cleanup error: ' + error.message);
      failure ??= error;
    }
  }
  for (const [name, data] of Object.entries({
    ingestionSamples,
    publishSamples,
    copySamples,
    snapshots,
    apiSamples,
    resourceSamples,
    containerSamples,
    interactions,
    checks,
    pageErrors,
  }))
    save(name + '.json', data);
}
if (failure) throw failure;
