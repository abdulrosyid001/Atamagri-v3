import type { NextApiRequest, NextApiResponse } from 'next';
import { db } from '../../../lib/firebase';
import { ref, get } from 'firebase/database';
import { deviceKey, getDecisionLog, runPumpDecision } from '../../../lib/gh-pump-ai';

/**
 * AI decision making pompa.
 * GET  ?device_id=...  -> { latest, log }
 * POST { device_id }   -> jalankan analisis sekarang (diterapkan ke pompa hanya bila mode AI)
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (!db) {
    return res.status(503).json({ success: false, error: 'Firebase not configured' });
  }
  const queryDevice = Array.isArray(req.query.device_id) ? req.query.device_id[0] : req.query.device_id;
  const deviceId = (req.body?.device_id || queryDevice || 'ESP32-GH-001').toString().trim();

  try {
    if (req.method === 'GET') {
      const [latestSnap, log] = await Promise.all([
        get(ref(db, `greenhouse_ai/${deviceKey(deviceId)}/latest`)),
        getDecisionLog(db, deviceId, 15),
      ]);
      return res.status(200).json({
        success: true,
        ai_configured: !!process.env.OPENROUTER_API_KEY,
        latest: latestSnap.exists() ? latestSnap.val() : null,
        log,
      });
    }

    if (req.method === 'POST') {
      const decision = await runPumpDecision(db, deviceId, { timeoutMs: 20000 });
      return res.status(200).json({ success: true, decision });
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
}
