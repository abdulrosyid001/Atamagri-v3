import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bot, Fan, Hand, Power, PowerOff, RotateCcw, AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react';
import type { CloudGreenhouseConfig } from '../../pages/api/gh/config';
import type { FanDecision } from '../../lib/gh-fan-ai';
import type { FanRun } from '../../lib/gh-fan-logic';
import { FAN_DEFAULTS } from '../../lib/gh-fan-logic';
import { assessSoil, buildAlerts } from '../../lib/gh-pump-logic';
import { AlertList } from './AiPumpInsights';

interface Props {
  deviceId: string;
  config: CloudGreenhouseConfig;
  latest: { relay_on?: boolean; received_at?: string; [k: string]: any } | null;
  isOnline: boolean;
  notify: (ok: boolean, text: string) => void;
}

interface FanView {
  mode: 'manual' | 'ai';
  on: boolean;
  until: number | null;
}

const PAGE_AUTO_RUN_MS = 10 * 60 * 1000;
const AIR_ALERTS = ['no_data', 'offline', 'dht', 'temp', 'humidity'];

const fmtNum = (v?: number | null) => (v == null || !Number.isFinite(v) ? '--' : String(Math.round(v * 100) / 100));
const fmtTime = (v?: string | number) => {
  if (v == null) return '--';
  const d = new Date(v);
  return isNaN(d.getTime())
    ? '--'
    : d.toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
};
const sourceLabel = (d: FanDecision) => (d.source === 'ai' ? 'AI' : d.source === 'safety' ? 'Pengaman' : 'Aturan batas');
const BY_LABEL: Record<string, string> = { llm: 'AI', rule: 'Aturan batas', manual: 'Manual' };

/** Contoh tampilan untuk kipas simulasi: dibuat relatif terhadap waktu sekarang, tidak disimpan */
function sampleData(now: number): { latest: FanDecision; log: FanDecision[]; runs: FanRun[] } {
  const M = 60000;
  const at = (minAgo: number) => new Date(now - minAgo * M).toISOString();
  const d = (
    minAgo: number,
    action: 'ON' | 'OFF',
    source: FanDecision['source'],
    reason: string,
    inputs: FanDecision['inputs'],
    extra: Partial<FanDecision> = {}
  ): FanDecision => ({
    action,
    applied: true,
    source,
    strategy: 'llm',
    confidence: 0,
    duration_min: action === 'ON' ? 15 : 0,
    next_check_min: 20,
    urgency: 'sedang',
    reason,
    summary: '',
    recommendations: [],
    inputs,
    mode: 'ai',
    created_at: at(minAgo),
    ...extra,
  });
  const latest = d(
    3,
    'ON',
    'ai',
    'Suhu naik dari 29,6°C ke 31,5°C dalam 1 jam dan kelembapan udara 78% setelah penyiraman, kipas dinyalakan untuk menurunkan keduanya.',
    { temperature_C: 31.5, humidity_: 78, light_lux: 18500, soil_avg: 62, pump_on: false },
    {
      summary: 'Udara hangat dan lembap setelah penyiraman. Suhu masih di bawah batas 35°C.',
      recommendations: [
        'Buka ventilasi atas selama siang hari.',
        'Tunda penyiraman berikutnya sampai kelembapan udara turun di bawah 75%.',
      ],
    }
  );
  return {
    latest,
    log: [
      latest,
      d(65, 'OFF', 'ai', 'Suhu 28,4°C dan kelembapan 69% sudah di bawah batas, kipas dimatikan.', { temperature_C: 28.4, humidity_: 69 }, { urgency: 'rendah' }),
      d(128, 'ON', 'safety', 'Pengaman aktif: suhu 35,4°C di atas batas 35°C, kipas wajib menyala.', { temperature_C: 35.4, humidity_: 66 }, { urgency: 'tinggi', duration_min: 20 }),
      d(190, 'OFF', 'ai', 'Udara pagi masih sejuk (27,1°C), kipas belum diperlukan.', { temperature_C: 27.1, humidity_: 74 }, { urgency: 'rendah' }),
      d(255, 'ON', 'ai', 'Kelembapan udara 86% melewati batas 85% setelah embun pagi, kipas menyala singkat.', { temperature_C: 25.8, humidity_: 86 }, { duration_min: 10 }),
      d(320, 'OFF', 'rule', 'Suhu dan kelembapan udara sudah di bawah batas.', { temperature_C: 24.9, humidity_: 80 }, { urgency: 'rendah' }),
    ],
    runs: [
      { start: now - 128 * M, end: now - 108 * M, minutes: 20, temp_before: 35.4, temp_after: 32.1, by: 'llm' },
      { start: now - 255 * M, end: now - 245 * M, minutes: 10, temp_before: 25.8, temp_after: 25.6, by: 'llm' },
      { start: now - 26 * 60 * M, end: now - 26 * 60 * M + 30 * M, minutes: 30, temp_before: 33.2, temp_after: 30.4, by: 'manual' },
    ],
  };
}

export default function AiFanPanel({ deviceId, config, latest, isOnline, notify }: Props) {
  const [fan, setFan] = useState<FanView>({ mode: 'manual', on: false, until: null });
  const [aiLatestReal, setAiLatest] = useState<FanDecision | null>(null);
  const [logReal, setLog] = useState<FanDecision[]>([]);
  const [runsReal, setRuns] = useState<FanRun[]>([]);
  const [aiConfigured, setAiConfigured] = useState(true);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showAllLog, setShowAllLog] = useState(false);
  const autoRunAt = useRef(0);

  const maxAuto = config.fan_max_auto_min ?? FAN_DEFAULTS.fan_max_auto_min;
  const maxManual = config.fan_max_manual_min ?? FAN_DEFAULTS.fan_max_manual_min;
  const receivedMs = latest?.received_at ? new Date(latest.received_at).getTime() : NaN;
  const alerts = buildAlerts({
    reading: latest,
    cfg: config,
    health: assessSoil(latest, config),
    dataAgeMs: isNaN(receivedMs) ? Infinity : Date.now() - receivedMs,
  }).filter((a) => AIR_ALERTS.includes(a.code));
  const minutesLeft = fan.on && fan.until ? Math.max(0, Math.ceil((fan.until - Date.now()) / 60000)) : null;

  const load = useCallback(async () => {
    try {
      const q = `device_id=${encodeURIComponent(deviceId)}`;
      const [s, a] = await Promise.all([fetch(`/api/gh/fan?${q}`), fetch(`/api/gh/fan-ai?${q}`)]);
      const sj = await s.json();
      const aj = await a.json();
      if (sj.success) setFan({ mode: sj.mode, on: !!sj.on, until: sj.until || null });
      if (aj.success) {
        setAiLatest(aj.latest || null);
        setLog(aj.log || []);
        setRuns(aj.runs || []);
        setAiConfigured(aj.ai_configured !== false);
      }
    } catch {
      /* banner error koneksi sudah ditangani halaman utama */
    } finally {
      setLoading(false);
    }
  }, [deviceId]);

  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);

  const runAnalysis = useCallback(
    async (auto = false) => {
      setRunning(true);
      try {
        const res = await fetch('/api/gh/fan-ai', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ device_id: deviceId, ...(auto ? { auto: true } : {}) }),
        });
        const j = await res.json();
        if (!res.ok || !j.success) throw new Error(j.error || 'Analisis gagal');
        const d: FanDecision | null = j.decision;
        if (!auto && !d) notify(false, 'Analisis lain sedang berjalan, tunggu sebentar');
        else if (!auto && d) notify(true, `Keputusan: kipas ${d.action}${d.mode === 'ai' ? '' : ' (saran saja)'}`);
        await load();
      } catch (e: any) {
        if (!auto) notify(false, e.message || 'Analisis AI gagal');
      } finally {
        setRunning(false);
      }
    },
    [deviceId, load, notify]
  );

  // Cadangan bila data masuk tidak memicu keputusan. Server melewati jika belum waktunya.
  useEffect(() => {
    if (loading || fan.mode !== 'ai' || running || !isOnline) return;
    const lastMs = aiLatestReal?.created_at ? new Date(aiLatestReal.created_at).getTime() : 0;
    const due = Date.now() - lastMs >= Math.max(PAGE_AUTO_RUN_MS, (aiLatestReal?.next_check_min || 0) * 60000);
    if (due && Date.now() - autoRunAt.current >= PAGE_AUTO_RUN_MS) {
      autoRunAt.current = Date.now();
      runAnalysis(true);
    }
  }, [loading, fan.mode, running, isOnline, aiLatestReal, runAnalysis]);

  const sendFan = async (body: { mode?: 'manual' | 'ai'; on?: boolean }, okText: string) => {
    setBusy(true);
    try {
      const res = await fetch('/api/gh/fan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: deviceId, ...body }),
      });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.error || 'Gagal mengubah kipas');
      setFan({ mode: j.mode, on: !!j.on, until: j.until || null });
      notify(true, okText);
      if (body.mode === 'ai' && isOnline) runAnalysis(true);
    } catch (e: any) {
      notify(false, e.message || 'Gagal mengubah kipas');
    } finally {
      setBusy(false);
    }
  };

  // Data contoh hanya tampil selama belum ada keputusan atau riwayat kipas yang asli
  const demo = !loading && !aiLatestReal && !logReal.length && !runsReal.length;
  const sample = demo ? sampleData(Date.now()) : null;
  const aiLatest = sample ? sample.latest : aiLatestReal;
  const log = sample ? sample.log : logReal;
  const runs = sample ? sample.runs : runsReal;
  const demoBadge = demo && (
    <span className="ml-2 align-middle px-1.5 py-0.5 rounded bg-gray-100 text-gray-500 text-[11px] font-semibold">Contoh</span>
  );

  const card = 'rounded-xl bg-white border border-gray-200 shadow';
  const sectionTitle = 'font-sans text-sm font-semibold text-gray-800';
  const muted = 'text-gray-500';
  const visibleLog = showAllLog ? log : log.slice(0, 5);

  return (
    <div className="space-y-5">
      {!aiConfigured && (
        <div role="alert" className="flex items-start gap-2.5 px-4 py-3 rounded-xl bg-amber-50 text-amber-600 text-sm">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={2} />
          <span>Kunci AI belum diatur di server, jadi keputusan memakai aturan batas.</span>
        </div>
      )}

      <AlertList alerts={alerts} />

      {/* 1. Kipas: status + mode + kendali */}
      <section className={card} aria-labelledby="fan-title">
        <div className="p-5 sm:p-6 flex flex-col md:flex-row md:items-center gap-5 md:gap-8">
          <div className="flex items-center gap-4 flex-1 min-w-0">
            <div
              className={`w-16 h-16 rounded-full flex items-center justify-center shrink-0 ${
                fan.on ? 'bg-green-50 text-green-700' : 'bg-gray-50 text-gray-400'
              }`}
            >
              <Fan className={`w-7 h-7 ${fan.on ? 'animate-spin [animation-duration:2s]' : ''}`} strokeWidth={2} />
            </div>
            <div className="min-w-0">
              <h2 id="fan-title" className={`font-sans text-xs font-medium ${muted} flex items-center gap-2`}>
                Kipas
                <span
                  title="Kipas belum terpasang di alat, perintah ini belum menggerakkan apa pun"
                  className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-600 text-[11px] font-semibold"
                >
                  Simulasi
                </span>
              </h2>
              <div className="text-2xl font-bold text-gray-800 leading-tight">{fan.on ? 'Menyala' : 'Mati'}</div>
              <div className={`text-xs ${muted} mt-0.5`}>
                Suhu {fmtNum(latest?.temperature_C)}°C · lembap {fmtNum(latest?.humidity_)}%
              </div>
              {minutesLeft != null && (
                <div className="text-xs text-gray-800 font-medium mt-0.5 tabular-nums">Mati otomatis dalam {minutesLeft} menit</div>
              )}
            </div>
          </div>

          <div className="md:w-[340px] shrink-0 space-y-2">
            <div className={`text-xs font-medium ${muted}`}>Mode kendali</div>
            <div role="radiogroup" aria-label="Mode kendali kipas" className="grid grid-cols-2 p-1 rounded-xl bg-gray-50">
              {(
                [
                  { id: 'ai', label: 'Otomatis (AI)', icon: Bot, ok: 'Kipas diatur AI' },
                  { id: 'manual', label: 'Manual', icon: Hand, ok: 'Kipas diatur manual' },
                ] as const
              ).map((m) => {
                const Icon = m.icon;
                const active = fan.mode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={busy || active}
                    onClick={() => sendFan({ mode: m.id }, m.ok)}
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
              disabled={busy || (fan.mode === 'manual' && fan.on)}
              onClick={() => sendFan({ on: true }, 'Kipas dinyalakan')}
              className="inline-flex items-center justify-center gap-2 h-11 rounded-xl bg-green-600 text-white text-sm font-semibold hover:bg-green-700 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-600"
            >
              <Power className="w-4 h-4" strokeWidth={2} />
              Nyalakan
            </button>
            <button
              type="button"
              disabled={busy || (fan.mode === 'manual' && !fan.on)}
              onClick={() => sendFan({ on: false }, 'Kipas dimatikan')}
              className="inline-flex items-center justify-center gap-2 h-11 rounded-xl border border-gray-200 text-red-600 text-sm font-semibold hover:bg-red-50 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-600"
            >
              <PowerOff className="w-4 h-4" strokeWidth={2} />
              Matikan
            </button>
          </div>
          <p className={`text-sm ${muted}`}>
            {fan.mode === 'ai'
              ? `AI mengatur kipas, maksimal ${maxAuto} menit sekali menyala. Tekan Nyalakan/Matikan untuk beralih ke Manual.`
              : `Maksimal ${maxManual} menit sekali menyala.`}
          </p>
        </div>
      </section>

      {/* 2. Keputusan AI */}
      <section className={card} aria-labelledby="fan-ai-title">
        <div className="px-5 sm:px-6 pt-5 flex items-center justify-between gap-3">
          <div>
            <h2 id="fan-ai-title" className="text-base font-bold text-gray-800">
              Keputusan AI
              {demoBadge}
            </h2>
            <p className={`text-xs ${muted}`}>
              {demo
                ? 'Data contoh, diganti hasil asli setelah Analisis pertama'
                : aiLatest
                ? `Terakhir ${fmtTime(aiLatest.created_at)}`
                : 'Belum ada analisis'}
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
            Tekan <span className="font-semibold text-gray-800">Analisis</span> untuk menilai suhu dan kelembapan udara.
          </p>
        ) : (
          <div className="divide-y divide-gray-100">
            <div className="px-5 sm:px-6 py-5 space-y-3">
              <div className="flex items-center gap-2.5">
                <span className={`w-2.5 h-2.5 rounded-full ${aiLatest.action === 'ON' ? 'bg-green-600' : 'bg-gray-400'}`} />
                <span className="text-lg font-bold text-gray-800">
                  Kipas sebaiknya {aiLatest.action === 'ON' ? 'menyala' : 'mati'}
                  {aiLatest.action === 'ON' && aiLatest.duration_min ? ` ${aiLatest.duration_min} menit` : ''}
                </span>
                {aiLatest.urgency && aiLatest.urgency !== 'rendah' && (
                  <span
                    className={`text-xs font-semibold px-2 py-0.5 rounded-md ${
                      aiLatest.urgency === 'tinggi' ? 'bg-red-50 text-red-600' : 'bg-amber-50 text-amber-600'
                    }`}
                  >
                    Urgensi {aiLatest.urgency}
                  </span>
                )}
              </div>
              <p className="text-sm text-gray-800 leading-relaxed">{aiLatest.reason}</p>
              <p className={`text-xs ${muted}`}>
                {sourceLabel(aiLatest)}
                {aiLatest.mode === 'ai' ? (aiLatest.applied ? ' · diterapkan' : '') : ' · saran saja'}
                {aiLatest.mode === 'ai' && aiLatest.next_check_min ? ` · cek lagi ${aiLatest.next_check_min} menit` : ''}
              </p>
              <dl className="grid grid-cols-4 pt-2">
                {[
                  { k: 'Suhu', v: aiLatest.inputs?.temperature_C != null ? `${fmtNum(aiLatest.inputs.temperature_C)}°` : '--' },
                  { k: 'Lembap', v: aiLatest.inputs?.humidity_ != null ? `${fmtNum(aiLatest.inputs.humidity_)}%` : '--' },
                  { k: 'Tanah', v: aiLatest.inputs?.soil_avg != null ? `${fmtNum(aiLatest.inputs.soil_avg)}%` : '--' },
                  { k: 'Pompa', v: aiLatest.inputs?.pump_on == null ? '--' : aiLatest.inputs.pump_on ? 'ON' : 'OFF' },
                ].map((x, i) => (
                  <div key={x.k} className={`text-center ${i > 0 ? 'border-l border-gray-100' : ''}`}>
                    <dt className={`text-xs ${muted}`}>{x.k}</dt>
                    <dd className="text-base font-semibold text-gray-800 tabular-nums">{x.v}</dd>
                  </div>
                ))}
              </dl>
            </div>

            {(aiLatest.summary || aiLatest.recommendations?.length > 0) && (
              <div className="px-5 sm:px-6 py-5 space-y-2.5">
                {aiLatest.summary && <p className="text-sm text-gray-800 leading-relaxed">{aiLatest.summary}</p>}
                {aiLatest.recommendations?.length > 0 && (
                  <>
                    <h3 className={sectionTitle}>Saran</h3>
                    <ol className="space-y-2">
                      {aiLatest.recommendations.map((r, i) => (
                        <li key={i} className="flex gap-3 text-sm text-gray-800 leading-relaxed">
                          <span className="w-5 shrink-0 text-right font-semibold text-green-600 tabular-nums">{i + 1}.</span>
                          <span>{r}</span>
                        </li>
                      ))}
                    </ol>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* 3. Riwayat nyala kipas */}
      <section className={card} aria-labelledby="fan-runs-title">
        <div className="px-5 sm:px-6 pt-5 pb-3">
          <h2 id="fan-runs-title" className="text-base font-bold text-gray-800">
            Riwayat kipas
            {demoBadge}
          </h2>
          {!runs.length && <p className={`text-xs ${muted} mt-0.5`}>Belum ada catatan.</p>}
        </div>
        {runs.length > 0 && (
          <ul className="divide-y divide-gray-100 border-t border-gray-100">
            {runs.slice(0, 5).map((r) => (
              <li key={r.start} className="px-5 sm:px-6 py-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
                <span className={`w-24 shrink-0 text-xs ${muted} tabular-nums`}>{fmtTime(r.start)}</span>
                <span className="font-semibold text-gray-800 tabular-nums">{fmtNum(r.minutes)} menit</span>
                {(r.temp_before != null || r.temp_after != null) && (
                  <span className="text-gray-800 tabular-nums">
                    Suhu {fmtNum(r.temp_before)}° → {fmtNum(r.temp_after)}°
                  </span>
                )}
                <span className={`text-xs ${muted}`}>{BY_LABEL[r.by] || r.by}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 4. Riwayat keputusan */}
      <section className={card} aria-labelledby="fan-log-title">
        <div className="px-5 sm:px-6 pt-5 pb-3">
          <h2 id="fan-log-title" className="text-base font-bold text-gray-800">
            Riwayat keputusan
            {demoBadge}
          </h2>
          {!log.length && <p className={`text-xs ${muted} mt-0.5`}>Belum ada keputusan.</p>}
        </div>
        {log.length > 0 && (
          <>
            <ul className="divide-y divide-gray-100 border-t border-gray-100">
              {visibleLog.map((d, i) => (
                <li key={`${d.created_at}-${i}`} className="px-5 sm:px-6 py-3 flex gap-4">
                  <span className={`w-24 shrink-0 text-xs ${muted} tabular-nums pt-0.5`}>{fmtTime(d.created_at)}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-sm">
                      <span className={`w-2 h-2 rounded-full ${d.action === 'ON' ? 'bg-green-600' : 'bg-gray-400'}`} />
                      <span className="font-semibold text-gray-800">{d.action}</span>
                      <span className={`text-xs ${muted}`}>{sourceLabel(d)}</span>
                    </div>
                    <p className="text-sm text-gray-800 mt-0.5">{d.reason}</p>
                  </div>
                </li>
              ))}
            </ul>
            {log.length > 5 && (
              <button
                type="button"
                onClick={() => setShowAllLog((v) => !v)}
                className="w-full inline-flex items-center justify-center gap-1 py-3 border-t border-gray-100 text-xs font-semibold text-green-600 hover:bg-gray-50 rounded-b-xl"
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
