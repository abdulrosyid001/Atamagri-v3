// Web Push di browser: daftar service worker, minta izin, simpan langganan ke Firebase.
import { ref, set, remove } from 'firebase/database';
import { db } from './firebase';

export type PushState = 'unsupported' | 'ios-needs-install' | 'denied' | 'default' | 'subscribed' | 'granted';

const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || '';

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function isIosBrowserTab(): boolean {
  if (typeof window === 'undefined') return false;
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent);
  const standalone = (window.navigator as any).standalone === true || window.matchMedia?.('(display-mode: standalone)').matches;
  return ios && !standalone;
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

async function subscriptionKey(endpoint: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return [...new Uint8Array(hash)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration('/');
  if (existing) return existing;
  await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  return navigator.serviceWorker.ready;
}

export async function getPushState(): Promise<PushState> {
  if (isIosBrowserTab() && !pushSupported()) return 'ios-needs-install';
  if (!pushSupported() || !VAPID_PUBLIC_KEY) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission === 'default') return 'default';
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  return sub ? 'subscribed' : 'granted';
}

// Minta izin, berlangganan, lalu simpan ke Firebase agar server tahu ke mana mengirim.
export async function enablePush(opts: { uid?: string; deviceId?: string }): Promise<PushSubscription> {
  if (!pushSupported()) throw new Error('Browser ini tidak mendukung notifikasi web.');
  if (!VAPID_PUBLIC_KEY) throw new Error('NEXT_PUBLIC_VAPID_PUBLIC_KEY belum diisi.');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Izin notifikasi ditolak.');
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) as BufferSource,
    });
  }
  if (db && opts.uid) {
    const key = await subscriptionKey(sub.endpoint);
    await set(ref(db, `push_subscriptions/${opts.uid}/${key}`), { ...sub.toJSON(), created_at: Date.now(), ua: navigator.userAgent.slice(0, 120) });
    if (opts.deviceId) await set(ref(db, `greenhouse/${opts.deviceId}/notify/${opts.uid}`), true);
  }
  return sub;
}

export async function disablePush(opts: { uid?: string; deviceId?: string }): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  if (sub && db && opts.uid) {
    const key = await subscriptionKey(sub.endpoint);
    await remove(ref(db, `push_subscriptions/${opts.uid}/${key}`));
  }
  if (db && opts.uid && opts.deviceId) await remove(ref(db, `greenhouse/${opts.deviceId}/notify/${opts.uid}`));
  await sub?.unsubscribe();
}

// Kirim notifikasi uji lewat server (melalui layanan push browser, sama seperti peringatan asli).
export async function sendTestPush(idToken?: string): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) throw new Error('Notifikasi belum diaktifkan.');
  const res = await fetch('/api/push/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}) },
    body: JSON.stringify({ subscription: sub.toJSON() }),
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(j.error || `Gagal (${res.status})`);
  }
}
