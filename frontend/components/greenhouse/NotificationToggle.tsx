import React, { useEffect, useRef, useState } from 'react';
import { Bell, BellOff, BellRing, Send } from 'lucide-react';
import { PushState, disablePush, enablePush, getPushState, sendTestPush } from '../../lib/push-client';

interface Props {
  deviceId: string;
  uid?: string;
  getIdToken?: () => Promise<string>;
  isDemo?: boolean;
}

const STATE_TEXT: Record<PushState, string> = {
  unsupported: 'Browser ini tidak mendukung notifikasi web.',
  'ios-needs-install': 'Di iPhone/iPad: buka di Safari → Bagikan → "Tambahkan ke Layar Utama", lalu buka dari ikon tersebut.',
  denied: 'Notifikasi diblokir. Izinkan lewat ikon gembok di bilah alamat → Notifikasi → Izinkan.',
  default: 'Dapatkan peringatan di HP/laptop saat sensor keluar dari rentang ideal atau aktuator bermasalah, walau website ditutup.',
  granted: 'Izin sudah diberikan. Aktifkan untuk perangkat ini.',
  subscribed: 'Notifikasi aktif di browser ini.',
};

// Tombol lonceng di header ATAMAGRI-GH untuk mengaktifkan Web Push.
export default function NotificationToggle({ deviceId, uid, getIdToken, isDemo }: Props) {
  const [state, setState] = useState<PushState | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    getPushState().then(setState).catch(() => setState('unsupported'));
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const act = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    setMessage('');
    try {
      await fn();
      setMessage(ok);
    } catch (e: any) {
      setMessage(e?.message || 'Gagal.');
    } finally {
      setBusy(false);
      setState(await getPushState().catch(() => 'unsupported' as PushState));
    }
  };

  const token = async () => (getIdToken ? getIdToken() : undefined);
  const active = state === 'subscribed';
  const Icon = active ? BellRing : state === 'denied' ? BellOff : Bell;

  return (
    <div className="relative" ref={box}>
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="Pengaturan notifikasi"
        title="Notifikasi"
        className={`relative rounded-lg border p-2 transition ${active ? 'bg-green-50 text-green-700 border-green-200' : 'bg-white text-gray-600 hover:bg-gray-50'}`}
      >
        <Icon className="w-5 h-5" />
        {active && <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-green-500 ring-2 ring-white" />}
      </button>

      {open && state && (
        <div className="absolute right-0 z-30 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border bg-white p-4 text-sm shadow-lg">
          <div className="font-semibold text-gray-900">Notifikasi {deviceId}</div>
          <p className="mt-1 text-gray-600">{STATE_TEXT[state]}</p>
          {isDemo && <p className="mt-2 rounded-lg bg-amber-50 px-2 py-1.5 text-xs text-amber-800">Mode simulasi: hanya notifikasi uji yang dapat dikirim.</p>}

          <div className="mt-3 flex flex-wrap gap-2">
            {(state === 'default' || state === 'granted') && (
              <button
                disabled={busy}
                onClick={() => act(async () => { await enablePush({ uid, deviceId: isDemo ? undefined : deviceId }); }, 'Notifikasi diaktifkan.')}
                className="rounded-lg bg-green-600 px-3 py-1.5 font-medium text-white hover:bg-green-700 disabled:opacity-60"
              >
                Aktifkan notifikasi
              </button>
            )}
            {active && (
              <>
                <button
                  disabled={busy}
                  onClick={() => act(async () => sendTestPush(await token()), 'Notifikasi uji dikirim. Periksa panel notifikasi perangkat Anda.')}
                  className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-60"
                >
                  <Send className="w-4 h-4" /> Kirim uji
                </button>
                <button
                  disabled={busy}
                  onClick={() => act(() => disablePush({ uid, deviceId: isDemo ? undefined : deviceId }), 'Notifikasi dinonaktifkan.')}
                  className="rounded-lg px-3 py-1.5 font-medium text-gray-500 hover:bg-gray-100 disabled:opacity-60"
                >
                  Nonaktifkan
                </button>
              </>
            )}
          </div>
          {message && <p className="mt-3 text-xs text-gray-600">{message}</p>}
        </div>
      )}
    </div>
  );
}
