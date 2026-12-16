import type { NextApiRequest, NextApiResponse } from 'next';
import { db } from '../../../lib/firebase';
import { ref, get } from 'firebase/database';
import {
  deviceKey,
  enforcePumpLimit,
  mutateConfig,
  pumpOffPatch,
  pumpOnPatch,
  requestDecisionSoon,
} from '../../../lib/gh-pump-ai';
import { DEFAULT_LIMITS, clamp } from '../../../lib/gh-pump-logic';

/**
 * Kontrol pompa dari web.
 * GET  ?device_id=...                -> { pump_mode, pump_on, pump_until, version }
 * POST { device_id, mode?, on? }     -> mode: 'manual' | 'ai'; on: boolean (hanya mode manual)
 * Pompa yang dinyalakan selalu punya batas waktu (pump_until).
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
    const cur = snap.exists() ? await enforcePumpLimit(db, deviceId, snap.val()) : {};
    const state = {
      pump_mode: cur.pump_mode === 'ai' || cur.pump_mode === 'manual' ? cur.pump_mode : 'local',
      pump_on: !!cur.pump_on,
      pump_until: cur.pump_until || null,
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

    if (b.mode !== undefined) {
      if (b.mode !== 'manual' && b.mode !== 'ai' && b.mode !== 'local') {
        return res.status(400).json({ success: false, error: "mode harus 'manual', 'ai', atau 'local'" });
      }
    }
    if (b.on !== undefined) {
      // Jika user menekan ON/OFF langsung tanpa memilih mode, otomatis alihkan ke mode Manual
      if (b.mode !== undefined && b.mode !== 'manual') {
        return res.status(409).json({
          success: false,
          error: 'Pompa hanya bisa dinyalakan/dimatikan langsung dalam mode Manual',
        });
      }
    }
    if (b.mode === undefined && b.on === undefined) {
      return res.status(400).json({ success: false, error: 'Tidak ada perubahan (kirim mode atau on)' });
    }

    const { config } = await mutateConfig(db, deviceId, (c) => {
      const maxAuto = clamp(c.pump_max_auto_min, 1, 60, DEFAULT_LIMITS.pump_max_auto_min);
      const maxManual = clamp(c.pump_max_manual_min, 1, 120, DEFAULT_LIMITS.pump_max_manual_min);
      if (b.on !== undefined) {
        return { pump_mode: 'manual', ...(b.on ? pumpOnPatch(c, maxManual) : pumpOffPatch(c)) };
      }
      const patch: Record<string, any> = {
        pump_mode: b.mode,
        pump_on: !!c.pump_on,
        version: (c.version || 0) + 1,
        updated_at: new Date().toISOString(),
      };
      // Pompa yang sedang menyala ikut batas waktu mode otomatis
      if (b.mode === 'ai' && c.pump_on) {
        patch.pump_until = Math.min(c.pump_until || Infinity, Date.now() + maxAuto * 60000);
      }
      return patch;
    });
    // Mode otomatis langsung menilai kondisi, tidak menunggu jadwal keputusan lama
    if (b.mode === 'ai') await requestDecisionSoon(db, deviceId);

    return res.status(200).json({
      success: true,
      pump_mode: config.pump_mode,
      pump_on: !!config.pump_on,
      pump_until: config.pump_until || null,
      version: config.version,
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
}
