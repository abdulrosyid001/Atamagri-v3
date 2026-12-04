import React, { useEffect, useMemo, useState } from 'react';
import { ShowerHead, Fan, CloudFog, Lightbulb, Power, Bot, Hand, ShieldCheck, Timer, ChevronDown, ChevronUp, WifiOff } from 'lucide-react';
import { GreenhouseControl } from '../../lib/greenhouse-control';
import {
  ACTUATORS, ACTUATOR_MAP, ActuatorKey, ActuatorCommand, ActuatorLogEntry, Thresholds, timeAgo,
} from '../../lib/greenhouse';

const ICONS: Record<ActuatorKey, React.ComponentType<{ className?: string }>> = {
  pump: ShowerHead, fan: Fan, mist: CloudFog, light: Lightbulb,
};

const DURATIONS = [1, 5, 10, 15, 30, 60];

const COMMAND_TEXT: Record<ActuatorCommand['status'], { text: string; className: string }> = {
  pending: { text: 'Menunggu perangkat mengambil perintah…', className: 'text-amber-700 bg-amber-50' },
  delivered: { text: 'Perintah diterima perangkat, menunggu konfirmasi…', className: 'text-sky-700 bg-sky-50' },
  done: { text: 'Perintah dijalankan', className: 'text-green-700 bg-green-50' },
  failed: { text: 'Perintah gagal', className: 'text-red-700 bg-red-50' },
  expired: { text: 'Kedaluwarsa: perangkat tidak mengambil perintah dalam 2 menit', className: 'text-red-700 bg-red-50' },
  cancelled: { text: 'Dibatalkan', className: 'text-gray-600 bg-gray-50' },
};

export function autoRuleText(key: ActuatorKey, r: Thresholds): string {
  switch (key) {
    case 'pump': return `Menyala bila tanah < ${r.soil.min}%, mati di ${Math.round((r.soil.min + r.soil.max) / 2)}%.`;
    case 'fan': return `Menyala bila suhu > ${r.temperature.max} °C, mati di ${r.temperature.max - 1} °C.`;
    case 'mist': return `Menyala singkat bila kelembapan < ${r.humidity.min}%.`;
    case 'light': return `Menyala bila cahaya < ${(r.light.min / 1000).toLocaleString('id-ID')}k lux pukul 06–18.`;
  }
}

const SOURCE_LABEL = {
  auto: { text: 'Otomatis', Icon: Bot },
  manual: { text: 'Manual', Icon: Hand },
  safety: { text: 'Pengaman', Icon: ShieldCheck },
} as const;

function minutesLeft(until: number | undefined, now: number) {
  if (!until || !now) return undefined;
  const m = Math.ceil((until - now) / 60000);
  return m > 0 ? m : undefined;
}

// ---------- Kontrol aktuator ----------

export function ActuatorControls({ control, online, now, isDemo }: { control: GreenhouseControl; online: boolean; now: number; isDemo?: boolean }) {
  const { settings, actuators, commands } = control;
  const [duration, setDuration] = useState<Record<ActuatorKey, number>>({ pump: 5, fan: 15, mist: 1, light: 60 });
  const [busy, setBusy] = useState<string>('');
  const [error, setError] = useState('');

  const run = async (id: string, fn: () => Promise<void>) => {
    setBusy(id);
    setError('');
    try {
      await fn();
    } catch (e: any) {
      setError(String(e?.message || '').includes('PERMISSION') ? 'Akun Anda tidak memiliki izin mengendalikan green house ini.' : 'Gagal mengirim perintah. Coba lagi.');
    } finally {
      setBusy('');
    }
  };

  return (
    <section className="rounded-2xl border bg-white p-4 md:p-6 shadow-sm">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-lg font-semibold text-gray-900">Kontrol Aktuator</h3>
        <span className="text-xs text-gray-400">Otomatis: ESP32 memakai aturan rentang ideal · Manual: Anda yang menentukan</span>
      </div>

      {!online && !isDemo && (
        <div className="mb-4 flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">
          <WifiOff className="w-4 h-4 mt-0.5 flex-shrink-0" />
          Perangkat sedang offline. Perintah yang tidak diambil dalam 2 menit akan kedaluwarsa dan tidak dijalankan.
        </div>
      )}
      {error && <div className="mb-4 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {ACTUATORS.map((a) => {
          const Icon = ICONS[a.key];
          const state = actuators[a.key];
          const on = state?.state === 'on';
          const mode = settings.actuators[a.key]?.mode || 'auto';
          const maxMin = Math.max(1, Math.floor((settings.actuators[a.key]?.max_on_s || a.defaultMaxOnSec) / 60));
          const options = DURATIONS.filter((d) => d <= maxMin);
          const chosen = Math.min(duration[a.key], maxMin);
          const lastCmd = commands.find((c) => c.actuator === a.key);
          const showCmd = lastCmd && (['pending', 'delivered'].includes(lastCmd.status) || (now && now - (lastCmd.updated_at || lastCmd.created_at) < 5 * 60000));
          const waiting = lastCmd && ['pending', 'delivered'].includes(lastCmd.status);
          const left = on ? minutesLeft(state?.until, now) : undefined;
          return (
            <div key={a.key} className={`rounded-xl border p-4 transition ${on ? 'border-green-300 bg-green-50/40' : 'border-gray-200'}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${on ? 'bg-green-600 text-white' : 'bg-gray-100 text-gray-500'}`}>
                    <Icon className={`w-5 h-5 ${on && a.key === 'fan' ? 'animate-spin [animation-duration:2s]' : ''}`} />
                  </div>
                  <div>
                    <div className="font-medium text-gray-900 whitespace-nowrap">{a.label}</div>
                    <div className="text-xs text-gray-500">
                      {on ? 'Menyala' : 'Mati'}
                      {state?.updated_at && now > 0 && ` · ${timeAgo(state.updated_at, now)}`}
                      {left !== undefined && ` · sisa ±${left} mnt`}
                    </div>
                  </div>
                </div>
                <div role="group" aria-label={`Mode ${a.label}`} className="inline-flex rounded-lg bg-gray-100 p-0.5 text-xs">
                  {(['auto', 'manual'] as const).map((m) => (
                    <button
                      key={m}
                      disabled={busy === `mode-${a.key}`}
                      onClick={() => m !== mode && run(`mode-${a.key}`, () => control.setMode(a.key, m))}
                      aria-pressed={mode === m}
                      className={`px-2.5 py-1 rounded-md transition ${mode === m ? 'bg-white shadow-sm font-medium text-gray-900' : 'text-gray-500 hover:text-gray-800'}`}
                    >
                      {m === 'auto' ? 'Otomatis' : 'Manual'}
                    </button>
                  ))}
                </div>
              </div>

              {mode === 'auto' ? (
                <p className="mt-3 flex items-start gap-1.5 text-sm text-gray-600">
                  <Bot className="w-4 h-4 mt-0.5 flex-shrink-0 text-gray-400" />
                  {autoRuleText(a.key, settings.ranges)}
                </p>
              ) : (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {on ? (
                    <button
                      disabled={!!waiting || busy === a.key}
                      onClick={() => run(a.key, () => control.sendCommand(a.key, 'off'))}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
                    >
                      <Power className="w-4 h-4" /> Matikan
                    </button>
                  ) : (
                    <>
                      <label className="inline-flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-sm text-gray-700">
                        <Timer className="w-4 h-4 text-gray-400" />
                        <select
                          aria-label={`Durasi ${a.label}`}
                          value={chosen}
                          onChange={(e) => setDuration((d) => ({ ...d, [a.key]: Number(e.target.value) }))}
                          className="bg-transparent outline-none"
                        >
                          {options.map((d) => <option key={d} value={d}>{d} menit</option>)}
                        </select>
                      </label>
                      <button
                        disabled={!!waiting || busy === a.key}
                        onClick={() => run(a.key, () => control.sendCommand(a.key, 'on', chosen * 60))}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-green-600 px-3 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
                      >
                        <Power className="w-4 h-4" /> Nyalakan
                      </button>
                    </>
                  )}
                  <span className="text-xs text-gray-400">Maks. {maxMin} menit, lalu dimatikan pengaman</span>
                </div>
              )}

              {showCmd && lastCmd && (
                <div className={`mt-3 flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs ${COMMAND_TEXT[lastCmd.status].className}`}>
                  <span>
                    {lastCmd.action === 'on' ? 'Nyalakan' : 'Matikan'}
                    {lastCmd.duration_s ? ` ${Math.round(lastCmd.duration_s / 60)} mnt` : ''}: {COMMAND_TEXT[lastCmd.status].text}
                    {lastCmd.error ? ` (${lastCmd.error})` : ''}
                  </span>
                  {lastCmd.status === 'pending' && (
                    <button onClick={() => run(`cancel-${lastCmd.id}`, () => control.cancelCommand(lastCmd.id))} className="font-medium underline">
                      Batalkan
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ---------- Catatan aktuator ----------

function formatTime(t: number) {
  return new Date(t).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function ActuatorLog({ log, now }: { log: ActuatorLogEntry[]; now: number }) {
  const [filter, setFilter] = useState<ActuatorKey | 'all'>('all');
  const [expanded, setExpanded] = useState(false);
  useEffect(() => setExpanded(false), [filter]);

  const rows = useMemo(() => (filter === 'all' ? log : log.filter((l) => l.actuator === filter)), [log, filter]);
  const shown = rows.slice(0, expanded ? 50 : 8);

  // Ringkasan 24 jam: berapa kali tiap aktuator menyala.
  const counts = useMemo(() => {
    const from = (now || Date.now()) - 24 * 3600000;
    const c: Partial<Record<ActuatorKey, number>> = {};
    for (const l of log) if (l.state === 'on' && l.at >= from) c[l.actuator] = (c[l.actuator] || 0) + 1;
    return c;
  }, [log, now]);

  return (
    <section className="rounded-2xl border bg-white p-4 md:p-6 shadow-sm">
      <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h3 className="text-lg font-semibold text-gray-900">Catatan Aktuator</h3>
          <p className="text-xs text-gray-500">
            24 jam: {ACTUATORS.map((a) => `${a.label.split(' ')[0]} ${counts[a.key] || 0}×`).join(' · ')}
          </p>
        </div>
        <div role="group" aria-label="Saring aktuator" className="inline-flex flex-wrap rounded-lg bg-gray-100 p-1 text-sm">
          {[{ key: 'all' as const, label: 'Semua' }, ...ACTUATORS.map((a) => ({ key: a.key, label: a.label.split(' ')[0] }))].map((o) => (
            <button
              key={o.key}
              onClick={() => setFilter(o.key)}
              aria-pressed={filter === o.key}
              className={`px-3 py-1 rounded-md transition ${filter === o.key ? 'bg-white shadow-sm font-medium text-gray-900' : 'text-gray-500 hover:text-gray-800'}`}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>

      <div className={`overflow-auto ${expanded ? 'max-h-[28rem]' : ''}`}>
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-white">
            <tr className="text-left text-xs text-gray-500 border-b">
              <th className="py-2 pr-4 font-medium">Waktu</th>
              <th className="py-2 pr-4 font-medium">Aktuator</th>
              <th className="py-2 pr-4 font-medium">Aksi</th>
              <th className="py-2 pr-4 font-medium">Sumber</th>
              <th className="py-2 font-medium">Keterangan</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((l) => {
              const src = SOURCE_LABEL[l.source] || SOURCE_LABEL.auto;
              const Icon = ICONS[l.actuator] || Power;
              return (
                <tr key={l.id} className="border-b last:border-0 text-gray-700 hover:bg-gray-50">
                  <td className="py-2 pr-4 whitespace-nowrap text-gray-500 tabular-nums">{formatTime(l.at)}</td>
                  <td className="py-2 pr-4 whitespace-nowrap">
                    <span className="inline-flex items-center gap-1.5"><Icon className="w-4 h-4 text-gray-400" />{ACTUATOR_MAP[l.actuator]?.label || l.actuator}</span>
                  </td>
                  <td className="py-2 pr-4">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${l.state === 'on' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'}`}>
                      {l.state === 'on' ? 'Nyala' : 'Mati'}
                    </span>
                  </td>
                  <td className="py-2 pr-4 whitespace-nowrap">
                    <span className="inline-flex items-center gap-1 text-gray-600"><src.Icon className="w-3.5 h-3.5" />{src.text}{l.by ? ` · ${l.by}` : ''}</span>
                  </td>
                  <td className="py-2 text-gray-600">
                    {l.reason || (l.duration_s ? `Durasi ${Math.round(l.duration_s / 60)} menit` : '—')}
                  </td>
                </tr>
              );
            })}
            {shown.length === 0 && (
              <tr><td colSpan={5} className="py-8 text-center text-gray-500">Belum ada catatan aktuator.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {rows.length > 8 && (
        <button onClick={() => setExpanded((v) => !v)} className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-green-700 hover:text-green-800">
          {expanded ? <>Ringkas <ChevronUp className="w-4 h-4" /></> : <>Lihat lebih banyak <ChevronDown className="w-4 h-4" /></>}
        </button>
      )}
    </section>
  );
}

