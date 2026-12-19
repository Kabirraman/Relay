import { Radio, Thermometer, Droplets, BatteryMedium } from 'lucide-react';
import type { DeviceReading } from '../types/telemetry';

export default function DeviceTable({
  devices,
  selected,
  select,
  live,
  connected,
  loading,
  unavailable,
  count,
}: {
  devices: DeviceReading[];
  selected: string | null;
  select: (id: string) => void;
  live: boolean;
  connected: boolean;
  loading: boolean;
  unavailable: boolean;
  count: number | null;
}) {
  return (
    <section className="panel device-panel">
      <div className="panel-heading">
        <div>
          <h2>Devices</h2>
          <p>
            {loading
              ? 'Loading devices…'
              : unavailable
                ? 'Device list unavailable'
                : `${devices.length.toLocaleString()} ${live ? 'in snapshot' : 'recently stored'}`}
          </p>
        </div>
        <span className="pill">
          <Radio size={14} />{' '}
          {live
            ? connected
              ? 'Live feed'
              : 'Last snapshot'
            : unavailable || loading
              ? 'No data'
              : 'Stored data'}
        </span>
      </div>
      {devices.length ? (
        <div className="device-scroll">
          <table>
            <thead>
              <tr>
                <th>Device ID</th>
                <th aria-label="Temperature in degrees Celsius">
                  <Thermometer size={13} /> °C
                </th>
                <th aria-label="Relative humidity in percent">
                  <Droplets size={13} /> %
                </th>
                <th aria-label="Battery level in percent">
                  <BatteryMedium size={14} /> %
                </th>
              </tr>
            </thead>
            <tbody>
              {devices.map((d) => (
                <tr
                  key={d.deviceId}
                  className={d.deviceId === selected ? 'selected' : ''}
                  onClick={() => select(d.deviceId)}
                >
                  <td>
                    <button type="button" aria-pressed={d.deviceId === selected}>
                      <span className="device-dot" />
                      {d.deviceId}
                    </button>
                  </td>
                  <td className={d.temperature > 35 ? 'warn' : ''}>{d.temperature.toFixed(1)}</td>
                  <td>{d.humidity.toFixed(1)}</td>
                  <td className={d.battery < 20 ? 'error' : ''}>{d.battery.toFixed(0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="empty">
          <Radio size={28} />
          <strong>
            {loading
              ? 'Loading devices…'
              : unavailable
                ? 'Device data unavailable'
                : 'Waiting for devices'}
          </strong>
          <span>
            {unavailable
              ? 'The device request will retry automatically.'
              : 'Connect the simulator to receive telemetry.'}
          </span>
        </div>
      )}
      <div className="panel-footer">
        {count !== null && count > devices.length
          ? `Showing ${devices.length} of ${count} devices (snapshot limit)`
          : 'Select a device to inspect its history.'}
      </div>
    </section>
  );
}
