import type { NextApiRequest, NextApiResponse } from 'next';
import { db } from '../../../lib/firebase';
import { ref, get, update } from 'firebase/database';
import { getDefaultCloudConfig } from './config';
import { enforcePumpLimit } from '../../../lib/gh-pump-ai';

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

  // Ringan untuk polling ESP32 (hanya field perintah agar hemat memori & bandwidth)
  if (req.method === 'GET') {
    try {
      const snap = await get(configRef);
      const defaults = getDefaultCloudConfig(deviceId);
      // Alat mengecek perintah tiap beberapa detik, jadi batas waktu pompa diperiksa juga di sini
      const current = snap.exists() ? await enforcePumpLimit(db, deviceId, snap.val()) : null;
      const cfg = { ...defaults, ...(current || {}) };
      return res.status(200).json({
        success: true,
        device_id: deviceId,
        fetch_now_seq: Number(cfg.fetch_now_seq || 0),
        version: Number(cfg.version || 0),
        send_interval_ms: Number(cfg.send_interval_ms || 10000),
        pump_mode: cfg.pump_mode || 'local',
        pump_on: !!cfg.pump_on,
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }

  // Dipanggil dari tombol "Ambil Data Sekarang" di website
  if (req.method === 'POST') {
    try {
      const snap = await get(configRef);
      const current = snap.exists() ? snap.val() : getDefaultCloudConfig(deviceId);
      const nextSeq = Number(current.fetch_now_seq || 0) + 1;
      const nowIso = new Date().toISOString();

      await update(configRef, {
        device_id: deviceId,
        fetch_now_seq: nextSeq,
        fetch_now_at: nowIso,
      });

      return res.status(200).json({
        success: true,
        device_id: deviceId,
        fetch_now_seq: nextSeq,
        fetch_now_at: nowIso,
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }

  res.setHeader('Allow', ['GET', 'POST']);
  return res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
