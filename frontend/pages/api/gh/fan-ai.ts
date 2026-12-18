import type { NextApiRequest, NextApiResponse } from 'next';
import { db } from '../../../lib/firebase';
import { ref, get } from 'firebase/database';
import { aiPath } from '../../../lib/gh-pump-ai';
import { getFanLog, getFanRuns, runFanDecision } from '../../../lib/gh-fan-ai';

export const config = { maxDuration: 30 };

/**
 * AI kipas.
 * GET  ?device_id=...       -> { latest, log, runs }
 * POST { device_id, auto? } -> jalankan analisis sekarang (diterapkan hanya bila mode kipas AI)
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (!db) return res.status(503).json({ success: false, error: 'Firebase not configured' });
  const queryDevice = Array.isArray(req.query.device_id) ? req.query.device_id[0] : req.query.device_id;
  const deviceId = (req.body?.device_id || queryDevice || 'ESP32-GH-001').toString().trim();

  try {
    if (req.method === 'GET') {
      const [latestSnap, log, runs] = await Promise.all([
        get(ref(db, aiPath(deviceId, 'fan_latest'))),
        getFanLog(db, deviceId, 15),
        getFanRuns(db, deviceId, 10),
      ]);
      return res.status(200).json({
        success: true,
        ai_configured: !!process.env.OPENROUTER_API_KEY,
        latest: latestSnap.exists() ? latestSnap.val() : null,
        log,
        runs,
      });
    }
    if (req.method === 'POST') {
      const decision = await runFanDecision(db, deviceId, { timeoutMs: 20000, force: req.body?.auto !== true });
      return res.status(200).json({ success: true, decision });
    }
    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
}
