import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bot,
  Hand,
  Power,
  PowerOff,
  RotateCcw,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import type { CloudGreenhouseConfig } from '../../pages/api/gh/config';
import type { PumpDecision } from '../../lib/gh-pump-ai';

interface Props {
  deviceId: string;
  config: CloudGreenhouseConfig;
  /** Data sensor terbaru dari alat (relay_on, config_version, dst.) */
  latest: { relay_on?: boolean; config_version?: number; received_at?: string } | null;
  isOnline: boolean;
  /** Muat ulang config & data setelah mode/perintah pompa berubah */
  onChanged: () => void;
  notify: (ok: boolean, text: string) => void;
}

/** Analisis otomatis dari halaman jika keputusan terakhir lebih tua dari ini (mode AI) */
const PAGE_AUTO_RUN_MS = 5 * 60 * 1000;

const fmtTime = (iso?: string) => {
  if (!iso) return '--';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '--';
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const sourceLabel = (d: PumpDecision) =>
  d.source === 'ai' ? 'Model AI' : d.source === 'safety' ? 'Pengaman batas ideal' : 'Aturan cadangan';

export default function AiPumpPanel({ deviceId, config, latest, isOnline, onChanged, notify }: Props) {
  const [aiLatest, setAiLatest] = useState<PumpDecision | null>(null);
  const [log, setLog] = useState<PumpDecision[]>([]);
  const [aiConfigured, setAiConfigured] = useState(true);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showAllLog, setShowAllLog] = useState(false);
  const autoRunAt = useRef(0);

  const mode = config.pump_mode || 'local';
  const commandOn = !!config.pump_on;
  const relayOn = latest?.relay_on;
  const synced = latest?.config_version != null && latest.config_version >= config.version;

  const loadAi = useCallback(async () => {
    try {
      const res = await fetch(`/api/gh/ai-decision?device_id=${encodeURIComponent(deviceId)}`);
      if (!res.ok) throw new Error(`Server merespons ${res.status}`);
      const j = await res.json();
      setAiLatest(j.latest || null);
      setLog(j.log || []);
      setAiConfigured(j.ai_configured !== false);
    } catch {
      /* banner error koneksi sudah ditangani halaman utama */
    } finally {
      setLoading(false);
    }
  }, [deviceId]);

  useEffect(() => {
    loadAi();
    const t = setInterval(loadAi, 15000);
    return () => clearInterval(t);
  }, [loadAi]);

  const runAnalysis = useCallback(
    async (silent = false) => {
      setRunning(true);
      try {
        const res = await fetch('/api/gh/ai-decision', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ device_id: deviceId }),
        });
        const j = await res.json();
        if (!res.ok || !j.success) throw new Error(j.error || 'Analisis gagal');
        const d: PumpDecision = j.decision;
        if (!silent) {
          notify(
            true,
            d.applied
              ? `Keputusan: pompa ${d.action} (dikirim ke alat)`
              : `Keputusan: pompa ${d.action}${d.mode === 'ai' ? ' (tidak ada perubahan)' : ' (saran saja)'}`
          );
        }
        await loadAi();
        onChanged();
      } catch (e: any) {
        if (!silent) notify(false, e.message || 'Analisis AI gagal');
      } finally {
        setRunning(false);
      }
    },
    [deviceId, loadAi, notify, onChanged]
  );

  // Mode AI: jalankan analisis dari halaman bila keputusan terakhir sudah > 5 menit
  useEffect(() => {
    if (loading || mode !== 'ai' || running) return;
    const lastMs = aiLatest?.created_at ? new Date(aiLatest.created_at).getTime() : 0;
    const due = Date.now() - lastMs >= PAGE_AUTO_RUN_MS;
    if (due && Date.now() - autoRunAt.current >= PAGE_AUTO_RUN_MS) {
      autoRunAt.current = Date.now();
      runAnalysis(true);
    }
  }, [loading, mode, running, aiLatest, runAnalysis]);

  const sendPump = async (body: { mode?: 'manual' | 'ai'; on?: boolean }, okText: string) => {
    setBusy(true);
    try {
      const res = await fetch('/api/gh/pump', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: deviceId, ...body }),
      });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.error || 'Gagal mengubah pompa');
      notify(true, okText);
      onChanged();
    } catch (e: any) {
      notify(false, e.message || 'Gagal mengubah pompa');
    } finally {
      setBusy(false);
    }
  };

  // Rangkuman dari riwayat keputusan
  const stats = (() => {
    const on = log.filter((d) => d.action === 'ON').length;
    const applied = log.filter((d) => d.applied).length;
    const fromAi = log.filter((d) => d.source === 'ai').length;
    const avgConf = log.length
      ? Math.round((log.reduce((a, d) => a + (d.confidence || 0), 0) / log.length) * 100)
      : 0;
    return { total: log.length, on, off: log.length - on, applied, fromAi, avgConf };
  })();

  const card = 'rounded-2xl bg-white border border-[#DFDACE]';
  const sectionTitle = 'font-sans text-sm font-semibold text-[#173822]';
  const muted = 'text-[#4E6254]';
  const pct = (v?: number) => `${Math.round((v || 0) * 100)}%`;
  const visibleLog = showAllLog ? log : log.slice(0, 5);

  return (
    <div className="space-y-5">
      {!aiConfigured && (
        <div
          role="alert"
          className="flex items-start gap-2.5 px-4 py-3 rounded-xl bg-[#FEF4DE] text-[#9A5B04] text-sm"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={2} />
          <span>
            Kunci AI belum diatur di server, jadi keputusan sementara memakai aturan batas ideal.
          </span>
        </div>
      )}

      {/* 1. Pompa: status + mode + kendali */}
      <section className={card} aria-labelledby="pump-title">
        <div className="p-5 sm:p-6 flex flex-col md:flex-row md:items-center gap-5 md:gap-8">
          <div className="flex items-center gap-4 flex-1 min-w-0">
            <div
              className={`w-16 h-16 rounded-full flex items-center justify-center shrink-0 ${
                relayOn ? 'bg-[#E8F3E5] text-[#2E6F24]' : 'bg-[#F4F1E7] text-[#8C9990]'
              }`}
            >
              {relayOn ? <Power className="w-7 h-7" strokeWidth={2} /> : <PowerOff className="w-7 h-7" strokeWidth={2} />}
            </div>
            <div className="min-w-0">
              <h2 id="pump-title" className={`font-sans text-xs font-medium ${muted}`}>
                Pompa
              </h2>
              <div className="text-2xl font-bold text-[#173822] leading-tight">
                {relayOn == null ? 'Belum ada data' : relayOn ? 'Menyala' : 'Mati'}
              </div>
              <div className={`text-xs ${muted} mt-0.5`}>
                <span className={isOnline ? 'text-[#2E6F24] font-medium' : ''}>
                  {isOnline ? 'Alat online' : 'Alat offline'}
                </span>
                {' · '}data {fmtTime(latest?.received_at)}
              </div>
            </div>
          </div>

          <div className="md:w-[340px] shrink-0 space-y-2">
            <div className={`text-xs font-medium ${muted}`}>Mode kendali</div>
            <div
              role="radiogroup"
              aria-label="Mode kendali pompa"
              className="grid grid-cols-2 p-1 rounded-xl bg-[#F4F1E7]"
            >
              {(
                [
                  { id: 'ai', label: 'Otomatis (AI)', icon: Bot, ok: 'Mode Otomatis (AI) aktif' },
                  { id: 'manual', label: 'Manual', icon: Hand, ok: 'Mode Manual aktif' },
                ] as const
              ).map((m) => {
                const Icon = m.icon;
                const active = mode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={busy || active}
                    onClick={() => sendPump({ mode: m.id }, m.ok)}
                    className={`inline-flex items-center justify-center gap-2 h-10 rounded-lg text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F4D2E] disabled:cursor-default ${
                      active ? 'bg-[#1F4D2E] text-white' : 'text-[#4E6254] hover:text-[#173822]'
                    }`}
                  >
                    <Icon className="w-4 h-4" strokeWidth={2} />
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="border-t border-[#ECE8DC] px-5 sm:px-6 py-4 space-y-3">
          {mode === 'manual' ? (
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                disabled={busy || commandOn}
                onClick={() => sendPump({ on: true }, 'Perintah: nyalakan pompa')}
                className="inline-flex items-center justify-center gap-2 h-11 rounded-xl bg-[#1F4D2E] text-white text-sm font-semibold hover:bg-[#173822] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F4D2E]"
              >
                <Power className="w-4 h-4" strokeWidth={2} />
                Nyalakan
              </button>
              <button
                type="button"
                disabled={busy || !commandOn}
                onClick={() => sendPump({ on: false }, 'Perintah: matikan pompa')}
                className="inline-flex items-center justify-center gap-2 h-11 rounded-xl border border-[#DFDACE] text-[#173822] text-sm font-semibold hover:bg-[#F4F1E7] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F4D2E]"
              >
                <PowerOff className="w-4 h-4" strokeWidth={2} />
                Matikan
              </button>
            </div>
          ) : null}

          <p className={`text-sm ${muted}`}>
            {mode === 'manual'
              ? 'Anda yang menyalakan/mematikan pompa. AI tetap memberi saran di bawah.'
              : mode === 'ai'
              ? 'AI menyalakan/mematikan pompa sendiri berdasarkan data sensor, dicek tiap 5 menit.'
              : 'Pompa saat ini diatur oleh alat. Pilih mode di atas untuk mengendalikannya dari web.'}
          </p>

          {mode !== 'local' && (
            <div className={`flex items-center gap-2 text-xs ${synced ? 'text-[#2E6F24]' : 'text-[#9A5B04]'}`}>
              {synced ? <CheckCircle2 className="w-4 h-4 shrink-0" strokeWidth={2} /> : <Clock className="w-4 h-4 shrink-0" strokeWidth={2} />}
              <span>
                Perintah web: <span className="font-semibold">{commandOn ? 'ON' : 'OFF'}</span>
                {' · '}
                {synced
                  ? 'sudah diterapkan alat'
                  : `menunggu alat menerima (v${config.version}, alat v${latest?.config_version ?? '-'})`}
              </span>
            </div>
          )}
        </div>
      </section>

      {/* 2. Keputusan AI: hasil, rangkuman, rekomendasi */}
      <section className={card} aria-labelledby="ai-title">
        <div className="px-5 sm:px-6 pt-5 flex items-center justify-between gap-3">
          <div>
            <h2 id="ai-title" className="font-serif text-base font-bold text-[#173822]">
              Keputusan AI
            </h2>
            <p className={`text-xs ${muted}`}>
              {aiLatest ? `Terakhir ${fmtTime(aiLatest.created_at)}` : 'Belum ada analisis'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => runAnalysis(false)}
            disabled={running}
            className="inline-flex items-center gap-1.5 h-10 px-3.5 shrink-0 whitespace-nowrap rounded-xl border border-[#DFDACE] text-sm font-semibold text-[#1F4D2E] hover:bg-[#F4F1E7] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F4D2E]"
          >
            <RotateCcw className={`w-4 h-4 ${running ? 'animate-spin' : ''}`} strokeWidth={2} />
            {running ? 'Menganalisis...' : 'Analisis'}
          </button>
        </div>

        {loading ? (
          <div className="p-5 sm:p-6">
            <div className="h-28 rounded-xl bg-[#F4F1E7] animate-pulse" />
          </div>
        ) : !aiLatest ? (
          <p className={`px-5 sm:px-6 py-6 text-sm ${muted}`}>
            Tekan <span className="font-semibold text-[#173822]">Analisis</span> agar AI menilai kondisi
            greenhouse dan memberi saran.
          </p>
        ) : (
          <div className="divide-y divide-[#ECE8DC]">
            {/* Hasil keputusan */}
            <div className="px-5 sm:px-6 py-5 space-y-3">
              <div className="flex items-center gap-2.5">
                <span
                  className={`w-2.5 h-2.5 rounded-full ${aiLatest.action === 'ON' ? 'bg-[#3B7A20]' : 'bg-[#8C9990]'}`}
                />
                <span className="text-lg font-bold text-[#173822]">
                  Pompa sebaiknya {aiLatest.action === 'ON' ? 'menyala' : 'mati'}
                </span>
              </div>
              <p className="text-sm text-[#173822] leading-relaxed">{aiLatest.reason}</p>
              <p className={`text-xs ${muted}`}>
                {sourceLabel(aiLatest)} · keyakinan {pct(aiLatest.confidence)} ·{' '}
                {aiLatest.applied
                  ? 'dikirim ke pompa'
                  : aiLatest.mode === 'ai'
                  ? 'tidak ada perubahan'
                  : 'saran saja'}
              </p>

              <dl className="grid grid-cols-4 pt-2">
                {[
                  { k: 'Tanah', v: aiLatest.inputs?.soil_avg != null ? `${aiLatest.inputs.soil_avg}%` : '--' },
                  { k: 'Suhu', v: aiLatest.inputs?.temperature_C != null ? `${aiLatest.inputs.temperature_C.toFixed(1)}°` : '--' },
                  { k: 'Lembab', v: aiLatest.inputs?.humidity_ != null ? `${aiLatest.inputs.humidity_.toFixed(0)}%` : '--' },
                  { k: 'Cahaya', v: aiLatest.inputs?.light_lux != null ? `${aiLatest.inputs.light_lux.toFixed(0)} lx` : '--' },
                ].map((x, i) => (
                  <div key={x.k} className={`text-center ${i > 0 ? 'border-l border-[#ECE8DC]' : ''}`}>
                    <dt className={`text-xs ${muted}`}>{x.k}</dt>
                    <dd className="text-base font-semibold text-[#173822] tabular-nums">{x.v}</dd>
                  </div>
                ))}
              </dl>
            </div>

            {/* Rangkuman */}
            {aiLatest.summary && (
              <div className="px-5 sm:px-6 py-5 space-y-1.5">
                <h3 className={sectionTitle}>Rangkuman</h3>
                <p className="text-sm text-[#173822] leading-relaxed">{aiLatest.summary}</p>
              </div>
            )}

            {/* Rekomendasi */}
            <div className="px-5 sm:px-6 py-5 space-y-2.5">
              <h3 className={sectionTitle}>Rekomendasi untuk petani</h3>
              {aiLatest.recommendations?.length ? (
                <ol className="space-y-2">
                  {aiLatest.recommendations.map((r, i) => (
                    <li key={i} className="flex gap-3 text-sm text-[#173822] leading-relaxed">
                      <span className="w-5 shrink-0 text-right font-semibold text-[#3B7A20] tabular-nums">{i + 1}.</span>
                      <span>{r}</span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className={`text-sm ${muted}`}>Rekomendasi muncul setelah analisis AI berhasil.</p>
              )}
              {aiLatest.model && <p className={`text-[11px] ${muted} pt-1`}>Model: {aiLatest.model}</p>}
            </div>
          </div>
        )}
      </section>

      {/* 3. Riwayat & rangkuman decision making */}
      <section className={card} aria-labelledby="log-title">
        <div className="px-5 sm:px-6 pt-5 pb-3">
          <h2 id="log-title" className="font-serif text-base font-bold text-[#173822]">
            Riwayat keputusan
          </h2>
          <p className={`text-xs ${muted} mt-0.5`}>
            {stats.total
              ? `${stats.total} keputusan terakhir · ${stats.on} ON, ${stats.off} OFF · ${stats.applied} dikirim ke pompa · keyakinan rata-rata ${stats.avgConf}% · ${stats.fromAi} dari model AI`
              : 'Belum ada riwayat keputusan.'}
          </p>
        </div>

        {log.length > 0 && (
          <>
            <ul className="divide-y divide-[#ECE8DC] border-t border-[#ECE8DC]">
              {visibleLog.map((d, i) => (
                <li key={`${d.created_at}-${i}`} className="px-5 sm:px-6 py-3 flex gap-4">
                  <span className={`w-24 shrink-0 text-xs ${muted} tabular-nums pt-0.5`}>{fmtTime(d.created_at)}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-sm">
                      <span
                        className={`w-2 h-2 rounded-full ${d.action === 'ON' ? 'bg-[#3B7A20]' : 'bg-[#8C9990]'}`}
                      />
                      <span className="font-semibold text-[#173822]">{d.action}</span>
                      {d.applied && <span className="text-xs text-[#1D5A8A]">dikirim</span>}
                    </div>
                    <p className="text-sm text-[#173822] mt-0.5">{d.reason}</p>
                    <p className={`text-xs ${muted} mt-0.5`}>
                      {d.mode === 'ai' ? 'Mode AI' : d.mode === 'manual' ? 'Mode manual' : 'Diatur alat'} ·{' '}
                      {sourceLabel(d)}
                      {d.inputs?.soil_avg != null ? ` · tanah ${d.inputs.soil_avg}%` : ''}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
            {log.length > 5 && (
              <button
                type="button"
                onClick={() => setShowAllLog((v) => !v)}
                className="w-full inline-flex items-center justify-center gap-1 py-3 border-t border-[#ECE8DC] text-xs font-semibold text-[#1F4D2E] hover:bg-[#FAF8F2] rounded-b-2xl"
              >
                {showAllLog ? 'Tampilkan lebih sedikit' : `Lihat semua (${log.length})`}
                {showAllLog ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            )}
          </>
        )}
      </section>
    </div>
  );
}
