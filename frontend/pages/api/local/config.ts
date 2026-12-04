import type { NextApiRequest, NextApiResponse } from 'next';
import {
  getLocalIPv4Addresses,
  readGreenhouseConfig,
  resetGreenhouseConfig,
  writeGreenhouseConfig,
} from '../../../lib/local-greenhouse-store';

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (isNaN(num)) return fallback;
  return Math.min(Math.max(num, min), max);
}

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method === 'GET') {
    const config = readGreenhouseConfig();
    return res.status(200).json({
      success: true,
      config,
      // Flat format for ESP32 convenience on boot
      esp32_config: {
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
      server_ips: getLocalIPv4Addresses(),
    });
  }

  if (req.method === 'POST' || req.method === 'PUT') {
    const current = readGreenhouseConfig();
    const body = req.body || {};

    const updated = writeGreenhouseConfig({
      device_id:
        typeof body.device_id === 'string' && body.device_id.trim()
          ? body.device_id.trim()
          : current.device_id,
      send_interval_ms: clampNumber(
        body.send_interval_ms,
        2000,
        300000,
        current.send_interval_ms
      ),
      calibration: {
        dry_1: clampNumber(body.calibration?.dry_1 ?? body.dry_1, 0, 4095, current.calibration.dry_1),
        wet_1: clampNumber(body.calibration?.wet_1 ?? body.wet_1, 0, 4095, current.calibration.wet_1),
        dry_2: clampNumber(body.calibration?.dry_2 ?? body.dry_2, 0, 4095, current.calibration.dry_2),
        wet_2: clampNumber(body.calibration?.wet_2 ?? body.wet_2, 0, 4095, current.calibration.wet_2),
        dry_3: clampNumber(body.calibration?.dry_3 ?? body.dry_3, 0, 4095, current.calibration.dry_3),
        wet_3: clampNumber(body.calibration?.wet_3 ?? body.wet_3, 0, 4095, current.calibration.wet_3),
      },
      thresholds: {
        soil_dry_min: clampNumber(
          body.thresholds?.soil_dry_min,
          0,
          100,
          current.thresholds.soil_dry_min
        ),
        soil_wet_max: clampNumber(
          body.thresholds?.soil_wet_max,
          0,
          100,
          current.thresholds.soil_wet_max
        ),
        temp_max: clampNumber(
          body.thresholds?.temp_max,
          0,
          80,
          current.thresholds.temp_max
        ),
        humidity_max: clampNumber(
          body.thresholds?.humidity_max,
          0,
          100,
          current.thresholds.humidity_max
        ),
      },
      sensor_labels: {
        soil_1:
          typeof body.sensor_labels?.soil_1 === 'string' && body.sensor_labels.soil_1.trim()
            ? body.sensor_labels.soil_1.trim()
            : current.sensor_labels.soil_1,
        soil_2:
          typeof body.sensor_labels?.soil_2 === 'string' && body.sensor_labels.soil_2.trim()
            ? body.sensor_labels.soil_2.trim()
            : current.sensor_labels.soil_2,
        soil_3:
          typeof body.sensor_labels?.soil_3 === 'string' && body.sensor_labels.soil_3.trim()
            ? body.sensor_labels.soil_3.trim()
            : current.sensor_labels.soil_3,
      },
    });

    return res.status(200).json({
      success: true,
      message: 'Greenhouse configuration saved',
      config: updated,
    });
  }

  if (req.method === 'DELETE') {
    const reset = resetGreenhouseConfig();
    return res.status(200).json({
      success: true,
      message: 'Configuration reset to defaults',
      config: reset,
    });
  }

  res.setHeader('Allow', ['GET', 'POST', 'PUT', 'DELETE']);
  return res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
