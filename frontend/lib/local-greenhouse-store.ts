import fs from 'fs';
import path from 'path';
import os from 'os';

export interface GreenhouseConfig {
  device_id: string;
  send_interval_ms: number;
  calibration: {
    dry_1: number;
    wet_1: number;
    dry_2: number;
    wet_2: number;
    dry_3: number;
    wet_3: number;
  };
  thresholds: {
    soil_dry_min: number;
    soil_wet_max: number;
    temp_max: number;
    humidity_max: number;
  };
  sensor_labels: {
    soil_1: string;
    soil_2: string;
    soil_3: string;
  };
  version: number;
  updated_at: string;
}

export interface LocalSensorRecord {
  id: string;
  device_id: string;
  timestamp: string;
  received_at: string;
  temperature_C?: number;
  humidity_?: number;
  soil_moisture_1?: number;
  soil_moisture_2?: number;
  soil_moisture_3?: number;
  soil_moisture?: number;
  soil_adc_1?: number;
  soil_adc_2?: number;
  soil_adc_3?: number;
  config_version?: number;
  source?: 'esp32' | 'simulator';
}

const DATA_DIR = path.join(process.cwd(), '.local-data');
const CONFIG_FILE = path.join(DATA_DIR, 'greenhouse-config.json');
const READINGS_FILE = path.join(DATA_DIR, 'greenhouse-readings.json');
const MAX_RECORDS = 500;

export const DEFAULT_GREENHOUSE_CONFIG: GreenhouseConfig = {
  device_id: 'ESP32-GH-001',
  send_interval_ms: 5000,
  calibration: {
    dry_1: 3200,
    wet_1: 1200,
    dry_2: 3200,
    wet_2: 1200,
    dry_3: 3200,
    wet_3: 1200,
  },
  thresholds: {
    soil_dry_min: 30,
    soil_wet_max: 75,
    temp_max: 35,
    humidity_max: 85,
  },
  sensor_labels: {
    soil_1: 'Soil Sensor 1 (Pin 32)',
    soil_2: 'Soil Sensor 2 (Pin 33)',
    soil_3: 'Soil Sensor 3 (Pin 34)',
  },
  version: 1,
  updated_at: new Date().toISOString(),
};

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function getLocalIPv4Addresses(): string[] {
  const interfaces = os.networkInterfaces();
  const wifiOrLan: string[] = [];
  const otherIps: string[] = [];

  for (const name of Object.keys(interfaces)) {
    // Skip virtual docker/bridge interfaces
    if (/^(docker|br-|veth|virbr)/i.test(name)) continue;
    const nets = interfaces[name];
    if (!nets) continue;
    for (const net of nets) {
      if (net.family === 'IPv4' && !net.internal) {
        if (/^(wl|wlan|eth|en)/i.test(name)) {
          wifiOrLan.push(net.address);
        } else {
          otherIps.push(net.address);
        }
      }
    }
  }

  return [...wifiOrLan, ...otherIps];
}

export function readGreenhouseConfig(): GreenhouseConfig {
  ensureDataDir();
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = fs.readFileSync(CONFIG_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_GREENHOUSE_CONFIG,
        ...parsed,
        calibration: {
          ...DEFAULT_GREENHOUSE_CONFIG.calibration,
          ...(parsed.calibration || {}),
        },
        thresholds: {
          ...DEFAULT_GREENHOUSE_CONFIG.thresholds,
          ...(parsed.thresholds || {}),
        },
        sensor_labels: {
          ...DEFAULT_GREENHOUSE_CONFIG.sensor_labels,
          ...(parsed.sensor_labels || {}),
        },
      };
    }
  } catch (err) {
    console.error('Failed to read local greenhouse config:', err);
  }
  return { ...DEFAULT_GREENHOUSE_CONFIG };
}

export function writeGreenhouseConfig(
  updates: Partial<GreenhouseConfig>
): GreenhouseConfig {
  ensureDataDir();
  const current = readGreenhouseConfig();

  const next: GreenhouseConfig = {
    ...current,
    ...updates,
    calibration: {
      ...current.calibration,
      ...(updates.calibration || {}),
    },
    thresholds: {
      ...current.thresholds,
      ...(updates.thresholds || {}),
    },
    sensor_labels: {
      ...current.sensor_labels,
      ...(updates.sensor_labels || {}),
    },
    version: current.version + 1,
    updated_at: new Date().toISOString(),
  };

  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), 'utf-8');
  return next;
}

export function resetGreenhouseConfig(): GreenhouseConfig {
  ensureDataDir();
  const current = readGreenhouseConfig();
  const next: GreenhouseConfig = {
    ...DEFAULT_GREENHOUSE_CONFIG,
    version: current.version + 1,
    updated_at: new Date().toISOString(),
  };
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), 'utf-8');
  return next;
}

export function readLocalReadings(): LocalSensorRecord[] {
  ensureDataDir();
  try {
    if (fs.existsSync(READINGS_FILE)) {
      const raw = fs.readFileSync(READINGS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch (err) {
    console.error('Failed to read local greenhouse readings:', err);
  }
  return [];
}

export function appendLocalReading(record: LocalSensorRecord): LocalSensorRecord[] {
  ensureDataDir();
  const readings = readLocalReadings();
  readings.unshift(record);
  const trimmed = readings.slice(0, MAX_RECORDS);
  fs.writeFileSync(READINGS_FILE, JSON.stringify(trimmed, null, 2), 'utf-8');
  return trimmed;
}

export function clearLocalReadings(): void {
  ensureDataDir();
  fs.writeFileSync(READINGS_FILE, JSON.stringify([], null, 2), 'utf-8');
}
