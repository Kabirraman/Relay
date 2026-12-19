import { useState } from 'react';
import {
  Activity,
  Database,
  RadioTower,
  HardDrive,
  Layers,
  Wifi,
  WifiOff,
  CircleAlert,
} from 'lucide-react';
import { useTelemetry } from './hooks/useTelemetry';
import { usePolling } from './hooks/usePolling';
import { api } from './services/api';
import DeviceTable from './components/DeviceTable';
import HistoryChart from './components/HistoryChart';

const fmt = new Intl.NumberFormat();
const format = (n: number | null | undefined) => (n == null ? '—' : fmt.format(n));
const labels = {
  connecting: 'Connecting',
  live: 'Connected',
  reconnecting: 'Reconnecting',
  disconnected: 'Disconnected',
};

export default function App() {
  const { status, snapshot } = useTelemetry();
  const stats = usePolling(api.stats, 5000);
  const stored = usePolling(api.devices, 15000);
  const [selected, setSelected] = useState<string | null>(null);
  const devices = snapshot?.devices.length ? snapshot.devices : (stored.data ?? []);
  const device = selected ?? devices[0]?.deviceId ?? null;
  const s = stats.data;
  const cards = [
    {
      title: 'Live devices',
      value: format(snapshot?.deviceCount),
      detail: 'MQTT snapshot',
      icon: RadioTower,
    },
    {
      title: 'Messages / sec',
      value: format(snapshot?.messagesPerSecond),
      detail: 'Live incoming rate',
      icon: Activity,
    },
    {
      title: 'Stored last minute',
      value: format(s?.readingsLastMinute),
      detail: 'TimescaleDB readings',
      icon: Database,
    },
    {
      title: 'Total rows',
      value: format(s && Math.max(0, s.approximateRows)),
      detail: 'Approximate row count',
      icon: Layers,
    },
    {
      title: 'Storage · chunks',
      value: s ? `${(s.hypertableBytes / 1048576).toFixed(1)} MB · ${s.chunks}` : '—',
      detail: s ? `${s.compressedChunks} compressed` : 'Hypertable storage',
      icon: HardDrive,
    },
  ];
  return (
    <>
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <Activity size={25} />
          </div>
          <span>Relay</span>
          <span className="brand-divider" />
          <span className="brand-subtitle">Real-Time IoT Telemetry & Monitoring Platform</span>
        </div>
        <div className={`connection ${status}`}>
          {status === 'live' ? <Wifi size={16} /> : <WifiOff size={16} />}
          <span>{labels[status]}</span>
        </div>
      </header>
      <main className="mx-auto w-full max-w-[1600px] px-4 py-7 sm:px-7 lg:px-10">
        <div className="page-heading">
          <div>
            <h1>Telemetry overview</h1>
            <p>Live sensor readings and historical telemetry.</p>
          </div>
          {stats.loading && <span className="live-caption">Loading storage statistics…</span>}
        </div>
        {(stats.error || (!snapshot && stored.error)) && (
          <div role="alert" className="alert">
            <CircleAlert size={18} />
            <span>
              {stats.error
                ? `Storage statistics unavailable: ${stats.error}`
                : `Device history unavailable: ${stored.error}`}
              . Retrying automatically.
            </span>
          </div>
        )}
        {status !== 'live' && snapshot && (
          <div className="alert">
            <CircleAlert size={18} /> Live feed interrupted. Displaying last received snapshot.
          </div>
        )}
        <section className="metrics" aria-label="Telemetry statistics">
          {cards.map(({ title, value, detail, icon: Icon }) => (
            <article className="metric" key={title}>
              <div className="metric-label">
                {title}
                <Icon size={17} />
              </div>
              <strong>{value}</strong>
              <small>{detail}</small>
            </article>
          ))}
        </section>
        <div className="dashboard-grid">
          <DeviceTable
            devices={devices}
            selected={device}
            select={setSelected}
            live={Boolean(snapshot?.devices.length)}
            connected={status === 'live'}
            loading={!snapshot?.devices.length && stored.loading}
            unavailable={!snapshot?.devices.length && !!stored.error && !stored.data}
            count={snapshot?.deviceCount ?? null}
          />
          {device ? (
            <HistoryChart key={device} deviceId={device} />
          ) : (
            <section className="panel history-panel">
              <div className="panel-heading">
                <div>
                  <h2>Sensor history</h2>
                  <p>1-minute rollups</p>
                </div>
              </div>
              <div className="empty">
                <Activity size={28} />
                <strong>Select a device</strong>
                <span>History will appear when readings are available.</span>
              </div>
            </section>
          )}
        </div>
        <footer className="dashboard-footer">
          <span>Relay · Telemetry monitoring</span>
          <span>MQTT / SignalR / TimescaleDB</span>
        </footer>
      </main>
    </>
  );
}
