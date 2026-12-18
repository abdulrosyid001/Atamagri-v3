import type { NextApiRequest, NextApiResponse } from 'next';
import { db } from '../../../lib/firebase';
import { ref, get } from 'firebase/database';
import { deviceKey, getLatestReading } from '../../../lib/gh-pump-ai';
import {
  fanLimits,
  fanOffPatch,
  fanOnPatch,
  getFanState,
  mutateFan,
  requestFanDecisionSoon,
} from '../../../lib/gh-fan-ai';
import { fanRunning } from '../../../lib/gh-fan-logic';
import { num } from '../../../lib/gh-pump-logic';

/**
 * Kontrol kipas (simulasi, tidak dikirim ke ESP32).
 * GET  ?device_id=...            -> { mode, on, until }
 * POST { device_id, mode?, on? } -> mode: 'manual' | 'ai'; on: boolean (beralih ke Manual)
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (!db) return res.status(503).json({ success: false, error: 'Firebase not configured' });
  const queryDevice = Array.isArray(req.query.device_id) ? req.query.device_id[0] : req.query.device_id;
  const deviceId = (req.body?.device_id || queryDevice || 'ESP32-GH-001').toString().trim();

  const view = (s: { mode: string; on: boolean; until?: number | null; since?: number | null }) => ({
    success: true,
    mode: s.mode,
    on: fanRunning(s as any, Date.now()),
    until: s.until || null,
    since: s.since || null,
  });

  try {
    if (req.method === 'GET') {
      return res.status(200).json(view(await getFanState(db, deviceId)));
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const b = req.body || {};
    if (b.mode !== undefined && b.mode !== 'manual' && b.mode !== 'ai') {
      return res.status(400).json({ success: false, error: "mode harus 'manual' atau 'ai'" });
    }
    if (b.mode === undefined && b.on === undefined) {
      return res.status(400).json({ success: false, error: 'Tidak ada perubahan (kirim mode atau on)' });
    }

    const [cfgSnap, latest] = await Promise.all([
      get(ref(db, `greenhouse_config/${deviceKey(deviceId)}`)),
      getLatestReading(db, deviceId),
    ]);
    const limits = fanLimits(cfgSnap.val());
    const temp = num(latest?.temperature_C);
    await getFanState(db, deviceId, temp);

    const { state } = await mutateFan(
      db,
      deviceId,
      (cur) => {
        if (b.on !== undefined) {
          return { mode: 'manual', ...(b.on ? { ...fanOnPatch(limits.fan_max_manual_min, 'manual', temp, cur), by: 'manual' } : fanOffPatch()) };
        }
        const patch: Record<string, any> = { mode: b.mode };
        // Kipas yang sedang menyala ikut batas waktu mode otomatis
        if (b.mode === 'ai' && fanRunning(cur, Date.now())) {
          patch.until = Math.min(cur.until || Infinity, Date.now() + limits.fan_max_auto_min * 60000);
        }
        return patch;
      },
      temp
    );
    if (b.mode === 'ai') await requestFanDecisionSoon(db, deviceId);
    return res.status(200).json(view(state));
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
}
