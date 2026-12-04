// Web Push dari server (hanya dipakai di API route).
//
// Butuh variabel lingkungan:
//   NEXT_PUBLIC_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT   -> kunci Web Push
//   FIREBASE_SERVICE_ACCOUNT_KEY                                     -> untuk membaca langganan notifikasi
// Bila salah satu tidak ada, fungsi di sini dilewati tanpa menggagalkan request.
import webpush, { PushSubscription } from 'web-push';
import {
  GreenhouseReading, METRICS, METRIC_ORDER, ACTUATOR_MAP, ActuatorKey,
  buildAdvice, cropLabel, normalizeSettings, detectSensorIssues,
} from './greenhouse';

export interface PushPayload {
  title: string;
  body: string;
  tag?: string;
  url?: string;
  urgent?: boolean;
}

let vapidReady: boolean | undefined;

export function pushConfigured(): boolean {
  if (vapidReady !== undefined) return vapidReady;
  const pub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) return (vapidReady = false);
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@atamagri.com', pub, priv);
  return (vapidReady = true);
}

export async function sendPush(sub: PushSubscription, payload: PushPayload): Promise<'ok' | 'gone' | 'error'> {
  if (!pushConfigured()) return 'error';
  try {
    await webpush.sendNotification(sub, JSON.stringify({ url: '/dashboard?menu=atamagri-gh', ...payload }), {
      TTL: 6 * 3600,
      urgency: payload.urgent ? 'high' : 'normal',
      topic: payload.tag?.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || undefined,
    });
    return 'ok';
  } catch (e: any) {
    if (e?.statusCode === 404 || e?.statusCode === 410) return 'gone';
    console.error('Web Push gagal:', e?.statusCode, e?.body || e?.message);
    return 'error';
  }
}

// Firebase Admin hanya bila kunci service account tersedia (Vercel). Di lokal tanpa kunci -> null.
async function adminDb() {
  if (!process.env.FIREBASE_SERVICE_ACCOUNT_KEY) return null;
  const { initAdmin } = await import('./firebase-admin');
  const admin = initAdmin();
  return admin.database();
}

// Kirim ke semua pengguna yang mengaktifkan notifikasi untuk perangkat ini.
// cooldownKey + cooldownMs mencegah notifikasi yang sama terkirim berulang-ulang.
export async function notifyDevice(
  deviceId: string,
  payload: PushPayload,
  opts: { cooldownKey?: string; cooldownMs?: number; state?: string } = {}
): Promise<number> {
  if (!pushConfigured()) return 0;
  const db = await adminDb();
  if (!db) return 0;

  if (opts.cooldownKey) {
    const stateRef = db.ref(`greenhouse/${deviceId}/alert_state/${opts.cooldownKey}`);
    const prev = (await stateRef.once('value')).val() as { at?: number; state?: string } | null;
    const now = Date.now();
    const sameState = prev?.state === (opts.state || 'alert');
    if (prev && sameState && now - (prev.at || 0) < (opts.cooldownMs ?? 2 * 3600000)) return 0;
    await stateRef.set({ at: now, state: opts.state || 'alert' });
  }

  const uids = Object.keys((await db.ref(`greenhouse/${deviceId}/notify`).once('value')).val() || {});
  let sent = 0;
  for (const uid of uids) {
    const subs = (await db.ref(`push_subscriptions/${uid}`).once('value')).val() || {};
    for (const [key, sub] of Object.entries<any>(subs)) {
      const result = await sendPush(sub as PushSubscription, { tag: `${deviceId}-${opts.cooldownKey || 'info'}`, ...payload });
      if (result === 'ok') sent++;
      if (result === 'gone') await db.ref(`push_subscriptions/${uid}/${key}`).remove();
    }
  }
  return sent;
}

// Reset status peringatan bila kondisi sudah normal kembali, agar peringatan berikutnya terkirim lagi.
async function clearAlertState(deviceId: string, key: string) {
  const db = await adminDb();
  if (!db) return;
  const stateRef = db.ref(`greenhouse/${deviceId}/alert_state/${key}`);
  const prev = (await stateRef.once('value')).val();
  if (prev && prev.state !== 'ok') await stateRef.set({ at: Date.now(), state: 'ok' });
}

// Dipanggil setiap ada data baru dari perangkat green house.
export async function checkGreenhouseAlerts(reading: GreenhouseReading): Promise<void> {
  if (!pushConfigured()) return;
  const db = await adminDb();
  if (!db) return;
  const deviceId = reading.device_id;
  const settings = normalizeSettings((await db.ref(`greenhouse/${deviceId}/settings`).once('value')).val());
  const crop = cropLabel(settings);

  const advice = buildAdvice(reading, settings.ranges);
  const flagged = new Set(advice.map((a) => a.metric));
  for (const a of advice) {
    const m = METRICS[a.metric];
    const value = m.read(reading);
    const r = settings.ranges[a.metric];
    await notifyDevice(deviceId, {
      title: `${a.title} · ${deviceId}`,
      body: `${m.label} ${value?.toLocaleString('id-ID')} ${m.unit} (ideal ${crop}: ${r.min}–${r.max} ${m.unit}). ${a.action}`,
      urgent: a.metric === 'soil' || a.metric === 'temperature',
    }, { cooldownKey: a.metric, state: a.status });
  }
  for (const key of METRIC_ORDER) if (!flagged.has(key)) await clearAlertState(deviceId, key);

  // Sensor yang jelas rusak (nilai di luar kemampuan fisik) dicek dari satu pembacaan.
  for (const issue of detectSensorIssues([reading]).filter((i) => i.kind === 'out_of_bounds')) {
    await notifyDevice(deviceId, { title: `Sensor bermasalah · ${deviceId}`, body: `${issue.title}. ${issue.detail}` },
      { cooldownKey: `sensor_${issue.metric}`, cooldownMs: 6 * 3600000 });
  }
}

export async function notifyActuatorEvent(deviceId: string, ev: {
  actuator: ActuatorKey; state: 'on' | 'off'; source: string; reason?: string; ok?: boolean; error?: string;
}) {
  const label = ACTUATOR_MAP[ev.actuator]?.label || ev.actuator;
  if (ev.ok === false) {
    await notifyDevice(deviceId, {
      title: `Perintah gagal · ${deviceId}`,
      body: `${label} gagal di${ev.state === 'on' ? 'nyalakan' : 'matikan'}${ev.error ? `: ${ev.error}` : ''}.`,
      urgent: true,
    });
    return;
  }
  if (ev.source === 'auto' && ev.state === 'on') {
    await notifyDevice(deviceId, {
      title: `${label} menyala otomatis · ${deviceId}`,
      body: ev.reason || 'Dipicu aturan otomatis di perangkat.',
    }, { cooldownKey: `auto_${ev.actuator}`, cooldownMs: 30 * 60000 });
  }
  if (ev.source === 'safety') {
    await notifyDevice(deviceId, {
      title: `${label} dimatikan pengaman · ${deviceId}`,
      body: ev.reason || 'Batas waktu menyala tercapai.',
    }, { cooldownKey: `safety_${ev.actuator}`, cooldownMs: 30 * 60000 });
  }
}
