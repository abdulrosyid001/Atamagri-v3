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
import { assessSoil, buildAlerts, irrigationIneffective } from '../../lib/gh-pump-logic';
import type { IrrigationEvent } from '../../lib/gh-pump-logic';
import { AlertList, EvaluationSection, IrrigationSection } from './AiPumpInsights';

interface Props {
  deviceId: string;
  config: CloudGreenhouseConfig;
  /** Data sensor terbaru dari alat (relay_on, config_version, dst.) */
  latest: { relay_on?: boolean; config_version?: number; received_at?: string; [k: string]: any } | null;
  isOnline: boolean;
  /** Muat ulang config & data setelah mode/perintah pompa berubah */
  onChanged: () => void;
  notify: (ok: boolean, text: string) => void;
}

/** Jeda minimal halaman ini memicu analisis otomatis; jadwal sebenarnya ditentukan server */
const PAGE_AUTO_RUN_MS = 10 * 60 * 1000;

const fmtNum = (v?: number | null) => {
  if (v == null || !Number.isFinite(v)) return '--';
  return String(Math.round((v + Number.EPSILON) * 100) / 100);
};

/** Rapikan angka desimal > 2 digit di dalam teks (termasuk riwayat lama dari Firebase) */
const fmtDecimalsInText = (text?: string | null) => {
  if (!text) return '';
  return text.replace(/(?<![.\d])-?\d+\.\d{3,}(?![.\d])/g, (match) => {
    const n = Number(match);
    return Number.isFinite(n) ? fmtNum(n) : match;
  });
};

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
  const [irrigations, setIrrigations] = useState<IrrigationEvent[]>([]);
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
  const health = assessSoil(latest, config);
  const receivedMs = latest?.received_at ? new Date(latest.received_at).getTime() : NaN;
  const alerts = buildAlerts({
    reading: latest,
    cfg: config,
    health,
    dataAgeMs: isNaN(receivedMs) ? Infinity : Date.now() - receivedMs,
    ineffective: irrigationIneffective(irrigations, health.avg, Date.now()),
  });
  const minutesLeft =
    mode !== 'local' && commandOn && config.pump_until
      ? Math.max(0, Math.ceil((config.pump_until - Date.now()) / 60000))
      : null;

  const loadAi = useCallback(async () => {
    try {
      const res = await fetch(`/api/gh/ai-decision?device_id=${encodeURIComponent(deviceId)}`);
      if (!res.ok) throw new Error(`Server merespons ${res.status}`);
      const j = await res.json();
      setAiLatest(j.latest || null);
      setLog(j.log || []);
      setIrrigations(j.irrigations || []);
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
    async (auto = false) => {
      setRunning(true);
      try {
        const res = await fetch('/api/gh/ai-decision', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ device_id: deviceId, ...(auto ? { auto: true } : {}) }),
        });
        const j = await res.json();
        if (!res.ok || !j.success) throw new Error(j.error || 'Analisis gagal');
        const d: PumpDecision | null = j.decision;
        if (!auto && !d) {
          notify(false, 'Analisis lain sedang berjalan, tunggu sebentar');
        } else if (!auto && d) {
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
        if (!auto) notify(false, e.message || 'Analisis AI gagal');
      } finally {
        setRunning(false);
      }
    },
    [deviceId, loadAi, notify, onChanged]
  );

  // Mode AI: cadangan bila data masuk tidak memicu keputusan. Server melewati jika belum waktunya.
  useEffect(() => {
    if (loading || mode !== 'ai' || running || !isOnline) return;
    const lastMs = aiLatest?.created_at ? new Date(aiLatest.created_at).getTime() : 0;
    const due = Date.now() - lastMs >= Math.max(PAGE_AUTO_RUN_MS, (aiLatest?.next_check_min || 0) * 60000);
    if (due && Date.now() - autoRunAt.current >= PAGE_AUTO_RUN_MS) {
      autoRunAt.current = Date.now();
      runAnalysis(true);
    }
  }, [loading, mode, running, isOnline, aiLatest, runAnalysis]);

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
      // Nilai kondisi langsung begitu mode otomatis dipilih
      if (body.mode === 'ai' && isOnline) runAnalysis(true);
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
    return { total: log.length, on, off: log.length - on, applied, fromAi };
  })();

  const card = 'rounded-xl bg-white border border-gray-200 shadow';
  const sectionTitle = 'font-sans text-sm font-semibold text-gray-800';
  const muted = 'text-gray-500';
  const pct = (v?: number) => `${Math.round((v || 0) * 100)}%`;
  const visibleLog = showAllLog ? log : log.slice(0, 5);

  return (
    <div className="space-y-5">
      {!aiConfigured && (
        <div
          role="alert"
          className="flex items-start gap-2.5 px-4 py-3 rounded-xl bg-amber-50 text-amber-600 text-sm"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={2} />
          <span>
            Kunci AI belum diatur di server, jadi keputusan sementara memakai aturan batas ideal.
          </span>
        </div>
      )}

      <AlertList alerts={alerts} />

      {/* 1. Pompa: status + mode + kendali */}
      <section className={card} aria-labelledby="pump-title">
        <div className="p-5 sm:p-6 flex flex-col md:flex-row md:items-center gap-5 md:gap-8">
          <div className="flex items-center gap-4 flex-1 min-w-0">
            <div
              className={`w-16 h-16 rounded-full flex items-center justify-center shrink-0 ${
                relayOn ? 'bg-green-50 text-green-700' : 'bg-gray-50 text-gray-400'
              }`}
            >
              {relayOn ? <Power className="w-7 h-7" strokeWidth={2} /> : <PowerOff className="w-7 h-7" strokeWidth={2} />}
            </div>
            <div className="min-w-0">
              <h2 id="pump-title" className={`font-sans text-xs font-medium ${muted}`}>
                Pompa
              </h2>
              <div className="text-2xl font-bold text-gray-800 leading-tight">
                {relayOn == null ? 'Belum ada data' : relayOn ? 'Menyala' : 'Mati'}
              </div>
              <div className={`text-xs ${muted} mt-0.5`}>
                <span className={isOnline ? 'text-green-700 font-medium' : ''}>
                  {isOnline ? 'Alat online' : 'Alat offline'}
                </span>
                {' · '}data {fmtTime(latest?.received_at)}
              </div>
              {minutesLeft != null && (
                <div className="text-xs text-gray-800 font-medium mt-0.5 tabular-nums">
                  {minutesLeft > 0 ? `Mati otomatis dalam ${minutesLeft} menit` : 'Batas waktu habis, menunggu alat mematikan pompa'}
                </div>
              )}
            </div>
          </div>

          <div className="md:w-[340px] shrink-0 space-y-2">
            <div className={`text-xs font-medium ${muted}`}>Mode kendali</div>
            <div
              role="radiogroup"
              aria-label="Mode kendali pompa"
              className="grid grid-cols-2 p-1 rounded-xl bg-gray-50"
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
                    className={`inline-flex items-center justify-center gap-2 h-10 rounded-lg text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-600 disabled:cursor-default ${
                      active ? 'bg-green-600 text-white' : 'text-gray-500 hover:text-gray-800'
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

        <div className="border-t border-gray-100 px-5 sm:px-6 py-4 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              disabled={busy || (mode === 'manual' && commandOn && synced && relayOn === true)}
              onClick={() => sendPump({ mode: 'manual', on: true }, 'Perintah: nyalakan pompa')}
              className="inline-flex items-center justify-center gap-2 h-11 rounded-xl bg-green-600 text-white text-sm font-semibold hover:bg-green-700 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-600"
            >
              <Power className="w-4 h-4" strokeWidth={2} />
              Nyalakan
            </button>
            <button
              type="button"
              disabled={busy || (mode === 'manual' && !commandOn && synced && relayOn === false)}
              onClick={() => sendPump({ mode: 'manual', on: false }, 'Perintah: matikan pompa')}
              className="inline-flex items-center justify-center gap-2 h-11 rounded-xl border border-gray-200 text-red-600 text-sm font-semibold hover:bg-red-50 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-600"
            >
              <PowerOff className="w-4 h-4" strokeWidth={2} />
              Matikan
            </button>
          </div>

          <p className={`text-sm ${muted}`}>
            {mode === 'manual'
              ? `Anda yang menyalakan/mematikan pompa, maksimal ${config.pump_max_manual_min} menit sekali menyala.`
              : mode === 'ai'
              ? `${config.ai_strategy === 'rule' ? 'Aturan batas tanah' : 'AI'} mengatur pompa, maksimal ${config.pump_max_auto_min} menit sekali siram. Klik Nyalakan/Matikan untuk ambil alih ke Manual.`
              : 'Pompa saat ini diatur alat. Klik Nyalakan/Matikan atau pilih mode di atas untuk mengendalikannya dari web.'}
          </p>
          {mode !== 'local' && (
            <p className={`text-xs ${muted}`}>
              Batas waktu ini dikirim dari server, jadi tidak bekerja saat alat kehilangan internet.
            </p>
          )}

          {mode !== 'local' && (
            <div className={`flex items-center gap-2 text-xs ${synced ? 'text-green-700' : 'text-amber-600'}`}>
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
            <h2 id="ai-title" className="text-base font-bold text-gray-800">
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
            className="inline-flex items-center gap-1.5 h-10 px-3.5 shrink-0 whitespace-nowrap rounded-xl border border-gray-200 text-sm font-semibold text-green-600 hover:bg-gray-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-600"
          >
            <RotateCcw className={`w-4 h-4 ${running ? 'animate-spin' : ''}`} strokeWidth={2} />
            {running ? 'Menganalisis...' : 'Analisis'}
          </button>
        </div>

        {loading ? (
          <div className="p-5 sm:p-6">
            <div className="h-28 rounded-xl bg-gray-50 animate-pulse" />
          </div>
        ) : !aiLatest ? (
          <p className={`px-5 sm:px-6 py-6 text-sm ${muted}`}>
            Tekan <span className="font-semibold text-gray-800">Analisis</span> agar AI menilai kondisi
            greenhouse dan memberi saran.
          </p>
        ) : (
          <div className="divide-y divide-gray-100">
            {/* Hasil keputusan */}
            <div className="px-5 sm:px-6 py-5 space-y-3">
              <div className="flex items-center gap-2.5">
                <span
                  className={`w-2.5 h-2.5 rounded-full ${aiLatest.action === 'ON' ? 'bg-green-600' : 'bg-gray-400'}`}
                />
                <span className="text-lg font-bold text-gray-800">
                  Pompa sebaiknya {aiLatest.action === 'ON' ? 'menyala' : 'mati'}
                  {aiLatest.action === 'ON' && aiLatest.duration_min ? ` ${aiLatest.duration_min} menit` : ''}
                </span>
                {aiLatest.urgency && (
                  <span
                    className={`text-xs font-semibold px-2 py-0.5 rounded-md ${
                      aiLatest.urgency === 'tinggi'
                        ? 'bg-red-50 text-red-600'
                        : aiLatest.urgency === 'sedang'
                        ? 'bg-amber-50 text-amber-600'
                        : 'bg-gray-100 text-gray-500'
                    }`}
                  >
                    Urgensi {aiLatest.urgency}
                  </span>
                )}
              </div>
              <p className="text-sm text-gray-800 leading-relaxed">{fmtDecimalsInText(aiLatest.reason)}</p>
              <p className={`text-xs ${muted}`}>
                {sourceLabel(aiLatest)}
                {aiLatest.source === 'ai' ? ` · keyakinan menurut AI ${pct(aiLatest.confidence)}` : ''} ·{' '}
                {aiLatest.applied
                  ? 'dikirim ke pompa'
                  : aiLatest.mode === 'ai'
                  ? 'tidak ada perubahan'
                  : 'saran saja'}
                {aiLatest.mode === 'ai' && aiLatest.next_check_min ? ` · cek lagi ${aiLatest.next_check_min} menit kemudian` : ''}
              </p>

              <dl className="grid grid-cols-4 pt-2">
                {[
                  { k: 'Tanah', v: aiLatest.inputs?.soil_avg != null ? `${fmtNum(aiLatest.inputs.soil_avg)}%` : '--' },
                  { k: 'Suhu', v: aiLatest.inputs?.temperature_C != null ? `${fmtNum(aiLatest.inputs.temperature_C)}°` : '--' },
                  { k: 'Lembab', v: aiLatest.inputs?.humidity_ != null ? `${fmtNum(aiLatest.inputs.humidity_)}%` : '--' },
                  { k: 'Cahaya', v: aiLatest.inputs?.light_lux != null ? `${fmtNum(aiLatest.inputs.light_lux)} lx` : '--' },
                ].map((x, i) => (
                  <div key={x.k} className={`text-center ${i > 0 ? 'border-l border-gray-100' : ''}`}>
                    <dt className={`text-xs ${muted}`}>{x.k}</dt>
                    <dd className="text-base font-semibold text-gray-800 tabular-nums">{x.v}</dd>
                  </div>
                ))}
              </dl>
              {aiLatest.inputs?.sensors_total != null && aiLatest.inputs.sensors_ok !== aiLatest.inputs.sensors_total && (
                <p className="text-xs text-amber-600">
                  Rata-rata tanah dihitung dari {aiLatest.inputs.sensors_ok} dari {aiLatest.inputs.sensors_total} sensor. Sensor bermasalah tidak dipakai.
                </p>
              )}
            </div>

            {/* Rangkuman */}
            {aiLatest.summary && (
              <div className="px-5 sm:px-6 py-5 space-y-1.5">
                <h3 className={sectionTitle}>Rangkuman</h3>
                <p className="text-sm text-gray-800 leading-relaxed">{fmtDecimalsInText(aiLatest.summary)}</p>
              </div>
            )}

            {/* Rekomendasi */}
            <div className="px-5 sm:px-6 py-5 space-y-2.5">
              <h3 className={sectionTitle}>Rekomendasi untuk petani</h3>
              {aiLatest.recommendations?.length ? (
                <ol className="space-y-2">
                  {aiLatest.recommendations.map((r, i) => (
                    <li key={i} className="flex gap-3 text-sm text-gray-800 leading-relaxed">
                      <span className="w-5 shrink-0 text-right font-semibold text-green-600 tabular-nums">{i + 1}.</span>
                      <span>{fmtDecimalsInText(r)}</span>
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

      <IrrigationSection events={irrigations} flowLpm={config.pump_flow_lpm} />

      {/* 3. Riwayat & rangkuman decision making */}
      <section className={card} aria-labelledby="log-title">
        <div className="px-5 sm:px-6 pt-5 pb-3">
          <h2 id="log-title" className="text-base font-bold text-gray-800">
            Riwayat keputusan
          </h2>
          <p className={`text-xs ${muted} mt-0.5`}>
            {stats.total
              ? `${stats.total} keputusan terakhir · ${stats.on} ON, ${stats.off} OFF · ${stats.applied} dikirim ke pompa · ${stats.fromAi} dari model AI`
              : 'Belum ada riwayat keputusan.'}
          </p>
        </div>

        {log.length > 0 && (
          <>
            <ul className="divide-y divide-gray-100 border-t border-gray-100">
              {visibleLog.map((d, i) => (
                <li key={`${d.created_at}-${i}`} className="px-5 sm:px-6 py-3 flex gap-4">
                  <span className={`w-24 shrink-0 text-xs ${muted} tabular-nums pt-0.5`}>{fmtTime(d.created_at)}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-sm">
                      <span
                        className={`w-2 h-2 rounded-full ${d.action === 'ON' ? 'bg-green-600' : 'bg-gray-400'}`}
                      />
                      <span className="font-semibold text-gray-800">{d.action}</span>
                      {d.applied && <span className="text-xs text-blue-600">dikirim</span>}
                    </div>
                    <p className="text-sm text-gray-800 mt-0.5">{fmtDecimalsInText(d.reason)}</p>
                    <p className={`text-xs ${muted} mt-0.5`}>
                      {d.mode === 'ai' ? 'Mode AI' : d.mode === 'manual' ? 'Mode manual' : 'Diatur alat'} ·{' '}
                      {sourceLabel(d)}
                      {d.inputs?.soil_avg != null ? ` · tanah ${fmtNum(d.inputs.soil_avg)}%` : ''}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
            {log.length > 5 && (
              <button
                type="button"
                onClick={() => setShowAllLog((v) => !v)}
                className="w-full inline-flex items-center justify-center gap-1 py-3 border-t border-gray-100 text-xs font-semibold text-green-600 hover:bg-gray-50 rounded-b-2xl"
              >
                {showAllLog ? 'Tampilkan lebih sedikit' : `Lihat semua (${log.length})`}
                {showAllLog ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            )}
          </>
        )}
      </section>

      <EvaluationSection deviceId={deviceId} />
    </div>
  );
}
