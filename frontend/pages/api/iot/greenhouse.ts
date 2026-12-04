// Endpoint ESP32 green house (ATAMAGRI-GH).
//
// GET  /api/iot/greenhouse?device_id=GH-001
//      ESP32 memanggil ini berkala (mis. tiap 15–30 detik). Balasan berisi rentang ideal tanaman,
//      mode tiap aktuator (auto/manual), dan perintah dari website yang belum dijalankan.
//      Perintah yang dikirim di balasan ditandai "delivered".
//
// POST /api/iot/greenhouse
//      ESP32 melaporkan setiap perubahan aktuator (dari perintah website maupun aturan otomatis):
//      { "device_id": "GH-001",
//        "events": [{ "actuator": "pump", "state": "on", "source": "auto",
//                     "reason": "Tanah 52% < 60%", "command_id": "-Nxyz", "ok": true }] }
//
// Bila env IOT_DEVICE_KEY diisi, setiap request wajib membawa header "x-device-key" yang sama.
import type { NextApiRequest, NextApiResponse } from 'next';
import { ref, get, update, push, set, query, orderByKey, limitToLast } from 'firebase/database';
import { db } from '../../../lib/firebase';
import { ACTUATOR_MAP, ActuatorKey, isGreenhouseDevice, normalizeSettings } from '../../../lib/greenhouse';
import { notifyActuatorEvent } from '../../../lib/push-server';

const SOURCES = ['manual', 'auto', 'safety'] as const;

function deviceKeyOk(req: NextApiRequest): boolean {
  const expected = process.env.IOT_DEVICE_KEY;
  if (!expected) return true;
  return req.headers['x-device-key'] === expected;
}

function validDeviceId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id) && isGreenhouseDevice(id);
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!db) return res.status(503).json({ ok: false, error: 'Firebase belum dikonfigurasi' });
  if (!deviceKeyOk(req)) return res.status(401).json({ ok: false, error: 'x-device-key salah' });

  try {
    if (req.method === 'GET') return await handlePoll(req, res);
    if (req.method === 'POST') return await handleReport(req, res);
    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  } catch (e: any) {
    console.error('❌ /api/iot/greenhouse:', e);
    return res.status(500).json({ ok: false, error: e?.message || 'Internal server error' });
  }
}

async function handlePoll(req: NextApiRequest, res: NextApiResponse) {
  const deviceId = req.query.device_id;
  if (!validDeviceId(deviceId)) return res.status(400).json({ ok: false, error: 'device_id harus berawalan GH-' });
  const base = `greenhouse/${deviceId}`;
  const now = Date.now();

  const [settingsSnap, pendingSnap] = await Promise.all([
    get(ref(db, `${base}/settings`)),
    // Kunci push Firebase berurutan waktu, jadi 30 perintah terakhir cukup (TTL perintah 2 menit).
    get(query(ref(db, `${base}/commands`), orderByKey(), limitToLast(30))),
  ]);
  const s = normalizeSettings(settingsSnap.val());

  const commands: { id: string; actuator: string; action: string; duration_s: number }[] = [];
  const updates: Record<string, unknown> = {};
  pendingSnap.forEach((child) => {
    const c = child.val();
    if (!c || c.status !== 'pending' || !ACTUATOR_MAP[c.actuator as ActuatorKey]) return;
    if (c.expires_at && c.expires_at < now) {
      updates[`${child.key}/status`] = 'expired';
    } else {
      updates[`${child.key}/status`] = 'delivered';
      commands.push({ id: child.key!, actuator: c.actuator, action: c.action, duration_s: c.duration_s || 0 });
    }
    updates[`${child.key}/updated_at`] = now;
  });
  commands.sort((a, b) => (a.id < b.id ? -1 : 1));
  if (Object.keys(updates).length) await update(ref(db, `${base}/commands`), updates);

  // Format datar agar mudah dibaca ArduinoJson.
  return res.status(200).json({
    ok: true,
    server_time: now,
    crop: s.crop || 'default',
    configured: settingsSnap.exists(),
    temp_min: s.ranges.temperature.min,
    temp_max: s.ranges.temperature.max,
    hum_min: s.ranges.humidity.min,
    hum_max: s.ranges.humidity.max,
    light_min: s.ranges.light.min,
    light_max: s.ranges.light.max,
    soil_min: s.ranges.soil.min,
    soil_max: s.ranges.soil.max,
    modes: Object.fromEntries(Object.entries(s.actuators).map(([k, v]) => [k, v.mode])),
    max_on_s: Object.fromEntries(Object.entries(s.actuators).map(([k, v]) => [k, v.max_on_s])),
    commands,
  });
}

async function handleReport(req: NextApiRequest, res: NextApiResponse) {
  const body = req.body || {};
  const deviceId = body.device_id;
  if (!validDeviceId(deviceId)) return res.status(400).json({ ok: false, error: 'device_id harus berawalan GH-' });
  const events: any[] = Array.isArray(body.events) ? body.events.slice(0, 20) : [];
  if (!events.length) return res.status(400).json({ ok: false, error: 'events kosong' });

  const base = `greenhouse/${deviceId}`;
  let saved = 0;
  for (const ev of events) {
    const actuator = ev?.actuator as ActuatorKey;
    const state = ev?.state;
    if (!ACTUATOR_MAP[actuator] || (state !== 'on' && state !== 'off')) continue;
    const source = SOURCES.includes(ev.source) ? ev.source : 'auto';
    const at = Date.now();
    const ok = ev.ok !== false;
    const reason = typeof ev.reason === 'string' ? ev.reason.slice(0, 140) : undefined;
    const commandId = typeof ev.command_id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(ev.command_id) ? ev.command_id : undefined;
    const duration = Number.isFinite(ev.duration_s) && ev.duration_s > 0 ? Math.round(ev.duration_s) : undefined;

    if (commandId) {
      await update(ref(db, `${base}/commands/${commandId}`), {
        status: ok ? 'done' : 'failed',
        updated_at: at,
        ...(ok ? {} : { error: String(ev.error || 'Gagal dijalankan').slice(0, 140) }),
      });
    }

    if (ok) {
      const entry: Record<string, unknown> = { actuator, state, source, at };
      if (reason) entry.reason = reason;
      if (commandId) entry.command_id = commandId;
      if (duration) entry.duration_s = duration;
      if (commandId) {
        const cmd = (await get(ref(db, `${base}/commands/${commandId}`))).val();
        if (cmd?.created_by_name) entry.by = cmd.created_by_name;
      }
      await push(ref(db, `${base}/actuator_log`), entry);
      await set(ref(db, `${base}/actuators/${actuator}`), {
        state, source, updated_at: at, ...(state === 'on' && duration ? { until: at + duration * 1000 } : {}),
      });
      saved++;
    }

    try {
      await notifyActuatorEvent(deviceId, { actuator, state, source, reason, ok, error: ev.error });
    } catch (e) {
      console.error('Notifikasi aktuator gagal:', e);
    }
  }
  return res.status(200).json({ ok: true, saved });
}
