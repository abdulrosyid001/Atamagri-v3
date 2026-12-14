import type { NextApiRequest, NextApiResponse } from 'next';
import { db } from '../../../lib/firebase';
import { ref, get, set } from 'firebase/database';

export interface CloudGreenhouseConfig {
  device_id: string;
  send_interval_ms: number;
  /** Interval auto-refresh website dalam detik (5–300 dtk, default 10 dtk) */
  web_refresh_sec: number;
  /** Counter perintah "Ambil Data Sekarang" untuk memicu ESP32 segera kirim data */
  fetch_now_seq?: number;
  fetch_now_at?: string;
  dry_1: number;
  wet_1: number;
  dry_2: number;
  wet_2: number;
  dry_3: number;
  wet_3: number;
  dry_4: number;
  wet_4: number;
  dry_5: number;
  wet_5: number;
  soil_dry_min: number;
  soil_wet_max: number;
  temp_max: number;
  humidity_max: number;
  /** Tarif dasar listrik PLN dalam Rp/kWh (default R-1 1300/2200 VA: 1444.7) */
  pln_tariff_idr?: number;
  label_1: string;
  label_2: string;
  label_3: string;
  label_4: string;
  label_5: string;
  /** 'local' = relay diatur alat sendiri; 'manual' / 'ai' = dikendalikan dari web (tab AI Pompa) */
  pump_mode: 'local' | 'manual' | 'ai';
  pump_on: boolean;
  version: number;
  updated_at: string;
}

export function getDefaultCloudConfig(deviceId = 'ESP32-GH-001'): CloudGreenhouseConfig {
  return {
    device_id: deviceId,
    send_interval_ms: 10000,
    web_refresh_sec: 10,
    fetch_now_seq: 0,
    dry_1: 3200,
    wet_1: 1200,
    dry_2: 3200,
    wet_2: 1200,
    dry_3: 3200,
    wet_3: 1200,
    dry_4: 3200,
    wet_4: 1200,
    dry_5: 3200,
    wet_5: 1200,
    soil_dry_min: 30,
    soil_wet_max: 75,
    temp_max: 35,
    humidity_max: 85,
    pln_tariff_idr: 1444.7,
    label_1: 'Soil Sensor 1 (Pin 32)',
    label_2: 'Soil Sensor 2 (Pin 33)',
    label_3: 'Soil Sensor 3 (Pin 34)',
    label_4: 'Soil Sensor 4',
    label_5: 'Soil Sensor 5',
    pump_mode: 'local',
    pump_on: false,
    version: 1,
    updated_at: new Date().toISOString(),
  };
}

function clamp(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (isNaN(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (!db) {
    return res.status(503).json({
      success: false,
      error: 'Firebase not configured',
    });
  }

  const queryDevice = Array.isArray(req.query.device_id)
    ? req.query.device_id[0]
    : req.query.device_id;
  const deviceId = (req.body?.device_id || queryDevice || 'ESP32-GH-001').toString().trim();
  const safeKey = deviceId.replace(/[.#$/[\]]/g, '_');
  const configRef = ref(db, `greenhouse_config/${safeKey}`);

  if (req.method === 'GET') {
    try {
      const snap = await get(configRef);
      const defaults = getDefaultCloudConfig(deviceId);
      const config = snap.exists() ? { ...defaults, ...snap.val() } : defaults;
      return res.status(200).json({ success: true, config });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }

  if (req.method === 'POST' || req.method === 'PUT') {
    try {
      const snap = await get(configRef);
      const current: CloudGreenhouseConfig = snap.exists()
        ? { ...getDefaultCloudConfig(deviceId), ...snap.val() }
        : getDefaultCloudConfig(deviceId);

      const b = req.body || {};
      const next: CloudGreenhouseConfig = {
        device_id: deviceId,
        send_interval_ms: clamp(b.send_interval_ms, 5000, 3600000, current.send_interval_ms),
        web_refresh_sec: Math.round(clamp(b.web_refresh_sec, 5, 300, current.web_refresh_sec ?? 10)),
        fetch_now_seq: current.fetch_now_seq ?? 0,
        ...(current.fetch_now_at ? { fetch_now_at: current.fetch_now_at } : {}),
        dry_1: clamp(b.dry_1, 0, 4095, current.dry_1),
        wet_1: clamp(b.wet_1, 0, 4095, current.wet_1),
        dry_2: clamp(b.dry_2, 0, 4095, current.dry_2),
        wet_2: clamp(b.wet_2, 0, 4095, current.wet_2),
        dry_3: clamp(b.dry_3, 0, 4095, current.dry_3),
        wet_3: clamp(b.wet_3, 0, 4095, current.wet_3),
        dry_4: clamp(b.dry_4, 0, 4095, current.dry_4),
        wet_4: clamp(b.wet_4, 0, 4095, current.wet_4),
        dry_5: clamp(b.dry_5, 0, 4095, current.dry_5),
        wet_5: clamp(b.wet_5, 0, 4095, current.wet_5),
        soil_dry_min: clamp(b.soil_dry_min, 0, 100, current.soil_dry_min),
        soil_wet_max: clamp(b.soil_wet_max, 0, 100, current.soil_wet_max),
        temp_max: clamp(b.temp_max, 0, 80, current.temp_max),
        humidity_max: clamp(b.humidity_max, 0, 100, current.humidity_max),
        pln_tariff_idr: Math.round(clamp(b.pln_tariff_idr, 100, 10000, current.pln_tariff_idr ?? 1444.7) * 100) / 100,
        label_1: typeof b.label_1 === 'string' && b.label_1.trim() ? b.label_1.trim() : current.label_1,
        label_2: typeof b.label_2 === 'string' && b.label_2.trim() ? b.label_2.trim() : current.label_2,
        label_3: typeof b.label_3 === 'string' && b.label_3.trim() ? b.label_3.trim() : current.label_3,
        label_4: typeof b.label_4 === 'string' && b.label_4.trim() ? b.label_4.trim() : current.label_4,
        label_5: typeof b.label_5 === 'string' && b.label_5.trim() ? b.label_5.trim() : current.label_5,
        // Mode & status pompa hanya diubah lewat /api/gh/pump dan AI, bukan dari form Pengaturan
        pump_mode: current.pump_mode,
        pump_on: current.pump_on,
        version: (current.version || 0) + 1,
        updated_at: new Date().toISOString(),
      };

      await set(configRef, next);
      return res.status(200).json({ success: true, config: next });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }

  res.setHeader('Allow', ['GET', 'POST', 'PUT']);
  return res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
