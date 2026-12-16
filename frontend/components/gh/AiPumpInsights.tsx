import React, { useState } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import type { EvalRow, GhAlert, IrrigationEvent } from '../../lib/gh-pump-logic';

const card = 'rounded-xl bg-white border border-gray-200 shadow';

const LEVEL_CLS: Record<GhAlert['level'], string> = {
  critical: 'bg-red-50 text-red-600',
  warning: 'bg-amber-50 text-amber-600',
  info: 'bg-blue-50 text-blue-600',
};

const BY_LABEL: Record<string, string> = {
  llm: 'AI',
  rule: 'Aturan batas',
  manual: 'Manual',
  local: 'Diatur alat',
};

const fmt = (v?: number | null) => (v == null ? '--' : String(Math.round(v * 10) / 10));

export function AlertList({ alerts }: { alerts: GhAlert[] }) {
  if (!alerts.length) return null;
  return (
    <ul className="space-y-2" aria-label="Peringatan">
      {alerts.map((a) => {
        const Icon = a.level === 'info' ? Info : AlertTriangle;
        return (
          <li
            key={a.code}
            role={a.level === 'critical' ? 'alert' : undefined}
            className={`flex items-start gap-2.5 px-4 py-3 rounded-xl text-sm ${LEVEL_CLS[a.level]}`}
          >
            <Icon className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={2} />
            <span>{a.text}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function IrrigationSection({ events, flowLpm }: { events: IrrigationEvent[]; flowLpm?: number }) {
  return (
    <section className={card} aria-labelledby="irrigation-title">
      <div className="px-5 sm:px-6 pt-5 pb-3">
        <h2 id="irrigation-title" className="text-base font-bold text-gray-800">
          Riwayat penyiraman
        </h2>
        <p className="text-xs text-gray-500 mt-0.5">
          {events.length ? 'Dicatat dari kondisi relay, bukan dari perintah web.' : 'Belum ada penyiraman tercatat.'}
        </p>
      </div>
      {events.length > 0 && (
        <ul className="divide-y divide-gray-100 border-t border-gray-100">
          {events.slice(0, 5).map((e) => (
            <li key={e.start} className="px-5 sm:px-6 py-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
              <span className="w-24 shrink-0 text-xs text-gray-500 tabular-nums">
                {new Date(e.start).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
              </span>
              <span className="font-semibold text-gray-800 tabular-nums">
                {e.uncertain ? '±' : ''}
                {fmt(e.minutes)} menit{flowLpm ? ` (${fmt(e.minutes * flowLpm)} L)` : ''}
              </span>
              <span className="text-gray-800 tabular-nums">
                Tanah {fmt(e.soil_before)}% → {fmt(e.soil_after)}%
              </span>
              <span className="text-xs text-gray-500">{BY_LABEL[e.by] || e.by}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function EvaluationSection({ deviceId }: { deviceId: string }) {
  const [rows, setRows] = useState<EvalRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`/api/gh/evaluation?device_id=${encodeURIComponent(deviceId)}`);
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.error || 'Gagal memuat evaluasi');
      setRows(j.rows || []);
    } catch (e: any) {
      setError(e.message || 'Gagal memuat evaluasi');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={card} aria-labelledby="eval-title">
      <div className="px-5 sm:px-6 py-5 flex items-center justify-between gap-3">
        <div>
          <h2 id="eval-title" className="text-base font-bold text-gray-800">
            Evaluasi 14 hari
          </h2>
          <p className="text-xs text-gray-500 mt-0.5">
            Bandingkan AI dengan aturan batas. Ganti penentunya di Pengaturan.
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          disabled={busy}
          className="h-10 px-3.5 shrink-0 rounded-xl border border-gray-200 text-sm font-semibold text-green-600 hover:bg-gray-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-600"
        >
          {busy ? 'Memuat...' : rows ? 'Muat ulang' : 'Tampilkan'}
        </button>
      </div>
      {error && <p className="px-5 sm:px-6 pb-5 text-sm text-red-600">{error}</p>}
      {rows && !rows.length && <p className="px-5 sm:px-6 pb-5 text-sm text-gray-500">Belum ada data untuk dibandingkan.</p>}
      {rows && rows.length > 0 && (
        <div className="overflow-x-auto border-t border-gray-100">
          <table className="w-full text-sm tabular-nums">
            <thead className="bg-gray-50 text-xs text-gray-500">
              <tr>
                {['Pengendali', 'Lama data', 'Tanah ideal', 'Siram', 'Total siram', 'Air', 'Keputusan', 'Diubah pengaman', 'AI gagal', 'Beda dari aturan'].map(
                  (h) => (
                    <th key={h} scope="col" className="px-4 py-2.5 text-left font-medium whitespace-nowrap">
                      {h}
                    </th>
                  )
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-gray-800">
              {rows.map((r) => (
                <tr key={r.by} className="whitespace-nowrap">
                  <th scope="row" className="px-4 py-2.5 text-left font-semibold">{BY_LABEL[r.by] || r.by}</th>
                  <td className="px-4 py-2.5">{fmt(r.hours)} jam</td>
                  <td className="px-4 py-2.5">{r.ideal_pct == null ? '--' : `${r.ideal_pct}%`}</td>
                  <td className="px-4 py-2.5">{r.irrigations}x</td>
                  <td className="px-4 py-2.5">{fmt(r.minutes)} menit</td>
                  <td className="px-4 py-2.5">{r.liters == null ? '--' : `${fmt(r.liters)} L`}</td>
                  <td className="px-4 py-2.5">{r.decisions}</td>
                  <td className="px-4 py-2.5">{r.safety}</td>
                  <td className="px-4 py-2.5">{r.by === 'llm' ? r.fallback : '--'}</td>
                  <td className="px-4 py-2.5">{r.by === 'llm' ? r.differs : '--'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
