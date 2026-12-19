import { HubConnectionBuilder, LogLevel } from '@microsoft/signalr';
import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';

const [base, duration, output] = process.argv.slice(2);
if (!base || !output || !Number.isFinite(Number(duration)) || Number(duration) <= 0) {
  throw new Error('Supply API URL, duration in seconds, and output file.');
}
const samples = [];
const connection = new HubConnectionBuilder()
  .withUrl(new URL('/hubs/telemetry', base).toString())
  .withAutomaticReconnect()
  .configureLogging(LogLevel.Warning)
  .build();
let previous;
connection.on('snapshot', (snapshot) => {
  const now = performance.now();
  const reading = snapshot.devices[0];
  samples.push({
    utc: new Date().toISOString(),
    intervalMs: previous === undefined ? null : now - previous,
    messagesPerSecond: snapshot.messagesPerSecond,
    deviceCount: snapshot.deviceCount,
    snapshotSize: snapshot.devices.length,
    firstReadingAgeMs: reading ? Date.now() - Date.parse(reading.time) : null,
  });
  previous = now;
});

try {
  await connection.start();
  await delay(Number(duration) * 1000);
} finally {
  await connection.stop();
  await writeFile(output, JSON.stringify(samples, null, 2));
}
if (!samples.length) throw new Error('No real SignalR snapshots received during measurement.');
console.log(`Collected ${samples.length} real SignalR snapshots.`);
