export interface DeviceReading {
  deviceId: string;
  time: string;
  temperature: number;
  humidity: number;
  battery: number;
}
export interface MinuteAggregate {
  bucket: string;
  avgTemperature: number;
  maxTemperature: number;
  avgHumidity: number;
  minBattery: number;
  readings: number;
}
export interface StorageStats {
  approximateRows: number;
  readingsLastMinute: number;
  activeDevices: number;
  hypertableBytes: number;
  chunks: number;
  compressedChunks: number;
}
export interface Snapshot {
  messagesPerSecond: number;
  deviceCount: number;
  devices: DeviceReading[];
}
export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting' | 'disconnected';
