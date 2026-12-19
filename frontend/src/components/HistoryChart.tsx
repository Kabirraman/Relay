import { useCallback } from 'react';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Tooltip,
  Legend,
  type ChartOptions,
} from 'chart.js';
import { Line } from 'react-chartjs-2';
import { api } from '../services/api';
import { usePolling } from '../hooks/usePolling';
import { Activity, Clock3 } from 'lucide-react';

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Legend);
const options: ChartOptions<'line'> = {
  responsive: true,
  maintainAspectRatio: false,
  animation: false,
  interaction: { mode: 'index', intersect: false },
  scales: {
    x: { ticks: { color: '#9aa8b7', maxTicksLimit: 7 }, grid: { color: '#26323c' } },
    y: {
      title: { display: true, text: '°C', color: '#9aa8b7' },
      ticks: { color: '#9aa8b7' },
      grid: { color: '#26323c' },
    },
    y1: {
      position: 'right',
      title: { display: true, text: '% RH', color: '#9aa8b7' },
      ticks: { color: '#9aa8b7' },
      grid: { display: false },
    },
  },
  plugins: {
    legend: {
      position: 'bottom',
      labels: { color: '#c2cdd7', usePointStyle: true, boxWidth: 8, padding: 20 },
    },
  },
};
export default function HistoryChart({ deviceId }: { deviceId: string }) {
  const load = useCallback(
    (signal: AbortSignal) => api.aggregates(deviceId, 1, signal),
    [deviceId],
  );
  const { data, loading, error } = usePolling(load, 15000);
  const rows = data ?? [];
  return (
    <section className="panel history-panel">
      <div className="panel-heading">
        <div>
          <h2>Sensor history</h2>
          <p>{deviceId} · 1-minute rollups</p>
        </div>
        <span className="pill">
          <Clock3 size={14} /> Last hour
        </span>
      </div>
      {error && (
        <p className="error" role="alert">
          History refresh failed: {error}
        </p>
      )}
      {rows.length ? (
        <div className="chart">
          <Line
            aria-label={`Historical readings for ${deviceId}`}
            role="img"
            options={options}
            data={{
              labels: rows.map((row) =>
                new Date(row.bucket).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              ),
              datasets: [
                {
                  label: 'Avg temperature',
                  data: rows.map((r) => r.avgTemperature),
                  borderColor: '#5ddcc5',
                  backgroundColor: '#5ddcc5',
                  pointRadius: 2,
                  tension: 0.3,
                },
                {
                  label: 'Max temperature',
                  data: rows.map((r) => r.maxTemperature),
                  borderColor: '#efb65d',
                  backgroundColor: '#efb65d',
                  pointRadius: 2,
                  tension: 0.3,
                },
                {
                  label: 'Avg humidity',
                  data: rows.map((r) => r.avgHumidity),
                  borderColor: '#8b9bfa',
                  backgroundColor: '#8b9bfa',
                  yAxisID: 'y1',
                  pointRadius: 2,
                  tension: 0.3,
                },
              ],
            }}
          />
        </div>
      ) : (
        <div className="empty">
          <Activity size={28} />
          <strong>
            {loading
              ? 'Loading history…'
              : error
                ? 'History unavailable'
                : 'No historical readings yet'}
          </strong>
          <span>Minute aggregates appear as telemetry is stored.</span>
        </div>
      )}
      <div className="panel-footer">Continuous aggregate · refreshes every 15 seconds</div>
    </section>
  );
}
