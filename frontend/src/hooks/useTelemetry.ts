import { useEffect, useState } from 'react';
import { subscribeTelemetry } from '../services/live';
import type { ConnectionStatus, Snapshot } from '../types/telemetry';

export function useTelemetry() {
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  useEffect(() => subscribeTelemetry(setSnapshot, setStatus), []);
  return { status, snapshot };
}
