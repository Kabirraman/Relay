import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { subscribeTelemetry } from './live';

function mockConnection() {
  return {
    on: vi.fn(),
    off: vi.fn(),
    onclose: vi.fn(),
    onreconnecting: vi.fn(),
    onreconnected: vi.fn(),
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
  };
}

describe('live subscription', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('cancels deferred start during Strict Mode cleanup', async () => {
    const connection = mockConnection();
    const cleanup = subscribeTelemetry(vi.fn(), vi.fn(), connection);
    cleanup();
    await vi.runAllTimersAsync();
    expect(connection.start).not.toHaveBeenCalled();
    expect(connection.off).toHaveBeenCalledWith('snapshot', expect.any(Function));
    expect(connection.stop).toHaveBeenCalledOnce();
  });

  it('retries initial connection and handles subsequent reconnect events', async () => {
    const connection = mockConnection();
    connection.start.mockRejectedValueOnce(new Error('offline'));
    const status = vi.fn();
    const snapshot = vi.fn();
    const cleanup = subscribeTelemetry(snapshot, status, connection);
    await vi.advanceTimersByTimeAsync(1);
    expect(status).toHaveBeenLastCalledWith('disconnected');
    await vi.advanceTimersByTimeAsync(5000);
    expect(connection.start).toHaveBeenCalledTimes(2);
    expect(status).toHaveBeenLastCalledWith('live');
    connection.onreconnecting.mock.calls[0][0]();
    expect(status).toHaveBeenLastCalledWith('reconnecting');
    connection.onreconnected.mock.calls[0][0]();
    const value = { messagesPerSecond: 100, deviceCount: 0, devices: [] };
    connection.on.mock.calls[0][1](value);
    expect(snapshot).toHaveBeenCalledWith(value);
    expect(status).toHaveBeenLastCalledWith('live');
    connection.onclose.mock.calls[0][0]();
    cleanup();
    await vi.runAllTimersAsync();
    expect(connection.start).toHaveBeenCalledTimes(2);
  });
});
