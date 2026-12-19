import { HubConnectionBuilder, LogLevel } from '@microsoft/signalr';

const base = process.argv[2];
if (!base) throw new Error('Supply the local API URL.');
const connection = new HubConnectionBuilder()
  .withUrl(new URL('/hubs/telemetry', base).toString())
  .configureLogging(LogLevel.Warning)
  .build();

let timer;
try {
  const snapshot = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('No live telemetry snapshot in 20 seconds')), 20000);
    connection.on('snapshot', (value) => {
      if (value.messagesPerSecond > 0 && value.deviceCount > 0 && value.devices.length > 0) {
        resolve(value);
      }
    });
    connection.onclose((error) => reject(error ?? new Error('SignalR connection closed')));
  });
  // Attach a rejection handler immediately while the handshake is in progress.
  snapshot.catch(() => undefined);
  await connection.start();
  const result = await snapshot;
  console.log(
    `SignalR snapshot: ${result.deviceCount} devices, ${result.messagesPerSecond} live messages/s.`,
  );
} finally {
  clearTimeout(timer);
  await connection.stop();
}
