import type { NextApiRequest, NextApiResponse } from 'next';
import { db } from '../../../lib/firebase';
import { ref, get, update } from 'firebase/database';
import { deviceKey } from '../../../lib/gh-pump-ai';

/**
 * Kontrol pompa dari web.
 * GET  ?device_id=...                -> { pump_mode, pump_on, version }
 * POST { device_id, mode?, on? }     -> mode: 'manual' | 'ai'; on: boolean (hanya mode manual)
 * Setiap perubahan menaikkan version config agar ESP32 menerapkannya di kiriman data berikutnya.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (!db) {
    return res.status(503).json({ success: false, error: 'Firebase not configured' });
  }

  const queryDevice = Array.isArray(req.query.device_id) ? req.query.device_id[0] : req.query.device_id;
  const deviceId = (req.body?.device_id || queryDevice || 'ESP32-GH-001').toString().trim();
  const cfgRef = ref(db, `greenhouse_config/${deviceKey(deviceId)}`);

  try {
    const snap = await get(cfgRef);
    const cur = snap.exists() ? snap.val() : {};
    const state = {
      pump_mode: cur.pump_mode === 'ai' || cur.pump_mode === 'manual' ? cur.pump_mode : 'local',
      pump_on: !!cur.pump_on,
      version: cur.version || 1,
    };

    if (req.method === 'GET') {
      return res.status(200).json({ success: true, ...state });
    }

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const b = req.body || {};
    const next: Record<string, any> = {};

    if (b.mode !== undefined) {
      if (b.mode !== 'manual' && b.mode !== 'ai' && b.mode !== 'local') {
        return res.status(400).json({ success: false, error: "mode harus 'manual', 'ai', atau 'local'" });
      }
      next.pump_mode = b.mode;
    }
    if (b.on !== undefined) {
      // Jika user menekan ON/OFF langsung tanpa memilih mode, otomatis alihkan ke mode Manual
      if (b.mode !== undefined && b.mode !== 'manual') {
        return res.status(409).json({
          success: false,
          error: 'Pompa hanya bisa dinyalakan/dimatikan langsung dalam mode Manual',
        });
      }
      next.pump_mode = 'manual';
      next.pump_on = !!b.on;
    }
    if (!Object.keys(next).length) {
      return res.status(400).json({ success: false, error: 'Tidak ada perubahan (kirim mode atau on)' });
    }
    // Saat pertama memilih mode, pastikan pump_on ikut tersimpan
    if (next.pump_on === undefined && cur.pump_on === undefined) next.pump_on = false;

    next.version = (cur.version || 0) + 1;
    next.updated_at = new Date().toISOString();
    if (!snap.exists()) next.device_id = deviceId;

    await update(cfgRef, next);
    return res.status(200).json({
      success: true,
      pump_mode: next.pump_mode ?? state.pump_mode,
      pump_on: next.pump_on ?? state.pump_on,
      version: next.version,
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
}
