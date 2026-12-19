import { HubConnectionBuilder, LogLevel, type HubConnection } from '@microsoft/signalr';
import { hubUrl } from './api';
import type { ConnectionStatus, Snapshot } from '../types/telemetry';

type Connection = Pick<
  HubConnection,
  'on' | 'off' | 'onclose' | 'onreconnecting' | 'onreconnected' | 'start' | 'stop'
>;

export function subscribeTelemetry(
  onSnapshot: (value: Snapshot) => void,
  onStatus: (status: ConnectionStatus) => void,
  connection: Connection = new HubConnectionBuilder()
    .withUrl(hubUrl)
    .withAutomaticReconnect()
    .configureLogging(LogLevel.Warning)
    .build(),
) {
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const receive = (value: Snapshot) => {
    if (!disposed) {
      onSnapshot(value);
      onStatus('live');
    }
  };
  const retry = () => {
    if (disposed) return;
    clearTimeout(timer);
    onStatus('disconnected');
    timer = setTimeout(start, 5000);
  };
  async function start() {
    if (disposed) return;
    onStatus('connecting');
    try {
      await connection.start();
      if (!disposed) onStatus('live');
    } catch {
      retry();
    }
  }
  connection.on('snapshot', receive);
  connection.onreconnecting(() => {
    if (!disposed) onStatus('reconnecting');
  });
  connection.onreconnected(() => {
    if (!disposed) onStatus('live');
  });
  connection.onclose(retry);
  // Defer connection creation until Strict Mode's initial effect cleanup has run.
  timer = setTimeout(start, 0);
  return () => {
    disposed = true;
    clearTimeout(timer);
    connection.off('snapshot', receive);
    void connection.stop().catch(() => undefined);
  };
}
