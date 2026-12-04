import type { NextApiRequest, NextApiResponse } from 'next';
import {
  appendLocalReading,
  clearLocalReadings,
  getLocalIPv4Addresses,
  LocalSensorRecord,
  readGreenhouseConfig,
  readLocalReadings,
} from '../../../lib/local-greenhouse-store';

function toNumberOrUndefined(value: unknown): number | undefined {
  if (typeof value === 'number' && !isNaN(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (!isNaN(parsed)) return parsed;
  }
  return undefined;
}

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method === 'GET') {
    const limitParam = Array.isArray(req.query.limit) ? req.query.limit[0] : req.query.limit;
    const deviceParam = Array.isArray(req.query.device_id) ? req.query.device_id[0] : req.query.device_id;
    const limit = Math.min(Math.max(parseInt(limitParam || '100', 10) || 100, 1), 500);

    let readings = readLocalReadings();
    if (deviceParam && deviceParam !== 'all') {
      readings = readings.filter((r) => r.device_id === deviceParam);
    }

    const limited = readings.slice(0, limit);
    const config = readGreenhouseConfig();

    return res.status(200).json({
      success: true,
      data: limited,
      latest: limited[0] || null,
      count: limited.length,
      total: readings.length,
      config,
      server_ips: getLocalIPv4Addresses(),
    });
  }

  if (req.method === 'POST') {
    const body = req.body || {};
    const device_id = typeof body.device_id === 'string' && body.device_id.trim()
      ? body.device_id.trim()
      : 'ESP32-GH-001';

    const soil1 = toNumberOrUndefined(body.soil_moisture_1);
    const soil2 = toNumberOrUndefined(body.soil_moisture_2);
    const soil3 = toNumberOrUndefined(body.soil_moisture_3);
    let soilAvg = toNumberOrUndefined(body.soil_moisture);

    if (soilAvg === undefined) {
      const validSoils = [soil1, soil2, soil3].filter((v): v is number => v !== undefined);
      if (validSoils.length > 0) {
        soilAvg = Math.round((validSoils.reduce((a, b) => a + b, 0) / validSoils.length) * 10) / 10;
      }
    }

    const nowIso = new Date().toISOString();
    const record: LocalSensorRecord = {
      id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      device_id,
      timestamp: typeof body.timestamp === 'string' && body.timestamp.trim() ? body.timestamp : nowIso,
      received_at: nowIso,
      temperature_C: toNumberOrUndefined(body.temperature_C ?? body.temperature),
      humidity_: toNumberOrUndefined(body.humidity_ ?? body['humidity_%'] ?? body.humidity),
      soil_moisture_1: soil1,
      soil_moisture_2: soil2,
      soil_moisture_3: soil3,
      soil_moisture: soilAvg,
      soil_adc_1: toNumberOrUndefined(body.soil_adc_1),
      soil_adc_2: toNumberOrUndefined(body.soil_adc_2),
      soil_adc_3: toNumberOrUndefined(body.soil_adc_3),
      config_version: toNumberOrUndefined(body.config_version),
      source: body.source === 'simulator' ? 'simulator' : 'esp32',
    };

    appendLocalReading(record);
    const config = readGreenhouseConfig();

    // Return latest config directly to ESP32 so it can auto-sync calibration & interval
    return res.status(200).json({
      success: true,
      id: record.id,
      received_at: record.received_at,
      config: {
        device_id: config.device_id,
        send_interval_ms: config.send_interval_ms,
        dry_1: config.calibration.dry_1,
        wet_1: config.calibration.wet_1,
        dry_2: config.calibration.dry_2,
        wet_2: config.calibration.wet_2,
        dry_3: config.calibration.dry_3,
        wet_3: config.calibration.wet_3,
        version: config.version,
      },
    });
  }

  if (req.method === 'DELETE') {
    clearLocalReadings();
    return res.status(200).json({ success: true, message: 'Local sensor history cleared' });
  }

  res.setHeader('Allow', ['GET', 'POST', 'DELETE']);
  return res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
