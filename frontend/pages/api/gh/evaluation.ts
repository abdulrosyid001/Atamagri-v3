import type { NextApiRequest, NextApiResponse } from 'next';
import { db } from '../../../lib/firebase';
import { ref, get } from 'firebase/database';
import { deviceKey, getEvalEntries, getIrrigations, getTrend } from '../../../lib/gh-pump-ai';
import { summarizeEvaluation } from '../../../lib/gh-pump-logic';

const DAYS = 14;

/** GET ?device_id=... -> perbandingan AI, aturan biasa, manual, dan kendali alat selama 14 hari terakhir */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (!db) return res.status(503).json({ success: false, error: 'Firebase not configured' });
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  const queryDevice = Array.isArray(req.query.device_id) ? req.query.device_id[0] : req.query.device_id;
  const deviceId = (queryDevice || 'ESP32-GH-001').toString().trim();
  try {
    const [cfgSnap, trend, events, evals] = await Promise.all([
      get(ref(db, `greenhouse_config/${deviceKey(deviceId)}`)),
      getTrend(db, deviceId, DAYS * 24),
      getIrrigations(db, deviceId, 1500),
      getEvalEntries(db, deviceId, 2100),
    ]);
    const since = Date.now() - DAYS * 24 * 3600 * 1000;
    const cfg = { soil_dry_min: 30, soil_wet_max: 75, ...(cfgSnap.val() || {}) };
    return res.status(200).json({
      success: true,
      days: DAYS,
      rows: summarizeEvaluation(
        trend,
        events.filter((e) => e.end >= since),
        evals.filter((e) => e.t >= since),
        cfg
      ),
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
}
