import type { DeviceReading, MinuteAggregate, StorageStats } from '../types/telemetry';

const base = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
export const hubUrl = base + '/hubs/telemetry';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function numbers(value: Record<string, unknown>, fields: string[]) {
  return fields.every((field) => {
    const fieldValue = value[field];
    return typeof fieldValue === 'number' && Number.isFinite(fieldValue);
  });
}

function isReading(value: unknown): value is DeviceReading {
  return (
    record(value) &&
    typeof value.deviceId === 'string' &&
    typeof value.time === 'string' &&
    numbers(value, ['temperature', 'humidity', 'battery'])
  );
}

function isAggregate(value: unknown): value is MinuteAggregate {
  return (
    record(value) &&
    typeof value.bucket === 'string' &&
    numbers(value, ['avgTemperature', 'maxTemperature', 'avgHumidity', 'minBattery', 'readings'])
  );
}

function isStats(value: unknown): value is StorageStats {
  return (
    record(value) &&
    numbers(value, [
      'approximateRows',
      'readingsLastMinute',
      'activeDevices',
      'hypertableBytes',
      'chunks',
      'compressedChunks',
    ])
  );
}

function arrayOf<T>(item: (value: unknown) => value is T) {
  return (value: unknown): value is T[] => Array.isArray(value) && value.every(item);
}

async function get<T>(
  path: string,
  validate: (value: unknown) => value is T,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(base + path, { signal, headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  const value: unknown = await response.json();
  if (!validate(value)) throw new Error('Unexpected API response');
  return value;
}

export const api = {
  devices: (signal?: AbortSignal) => get('/api/devices', arrayOf(isReading), signal),
  stats: (signal?: AbortSignal) => get('/api/stats', isStats, signal),
  readings: (id: string, minutes = 15, signal?: AbortSignal) =>
    get(
      `/api/devices/${encodeURIComponent(id)}/readings?minutes=${minutes}`,
      arrayOf(isReading),
      signal,
    ),
  aggregates: (id: string, hours = 1, signal?: AbortSignal) =>
    get(
      `/api/devices/${encodeURIComponent(id)}/aggregates?hours=${hours}`,
      arrayOf(isAggregate),
      signal,
    ),
  health: (signal?: AbortSignal) =>
    get(
      '/health',
      (value): value is { status: string } => record(value) && typeof value.status === 'string',
      signal,
    ),
};
