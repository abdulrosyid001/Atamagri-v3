import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bot,
  Sparkles,
  History,
  Hand,
  Lightbulb,
  ShieldCheck,
  Power,
  PowerOff,
  RotateCcw,
  AlertTriangle,
  CheckCircle2,
  Clock,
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

  const card = 'rounded-2xl bg-white border border-[#DFDACE] p-5';

  return (
    <div className="space-y-5">
      {!aiConfigured && (
        <div
          role="alert"
          className="px-4 py-3 rounded-[12px] bg-[#FEF4DE] border border-[#F3D9A4] text-[#9A5B04] text-sm flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" strokeWidth={2} />
          OPENROUTER_API_KEY belum diatur di server. Keputusan memakai aturan batas ideal sampai kunci ditambahkan.
        </div>
      )}

      {/* Baris 1: Status pompa + Mode & kendali manual */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className={`lg:col-span-5 ${card} space-y-4`}>
          <h2 className="font-serif text-base font-bold text-[#173822] flex items-center gap-2">
            <Power className="w-4 h-4 text-[#3B7A20]" strokeWidth={2} />
            Status Pompa
          </h2>

          <div className="flex items-center gap-4">
            <div
              className={`w-20 h-20 rounded-2xl flex items-center justify-center shrink-0 ${
                relayOn ? 'bg-[#E8F3E5] text-[#2E6F24]' : 'bg-[#ECE8DC] text-[#4E6254]'
              }`}
            >
              {relayOn ? <Power className="w-9 h-9" strokeWidth={2} /> : <PowerOff className="w-9 h-9" strokeWidth={2} />}
            </div>
            <div className="min-w-0">
              <div className="text-xs text-[#4E6254]">Relay di alat</div>
              <div className="text-3xl font-bold text-[#173822] leading-tight">
                {relayOn == null ? '--' : relayOn ? 'MENYALA' : 'MATI'}
              </div>
              <div className="text-xs text-[#4E6254] mt-0.5">
                {isOnline ? 'Alat online' : 'Alat offline'} · data {fmtTime(latest?.received_at)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 text-sm">
            <div className="rounded-[12px] bg-[#F4F1E7] border border-[#ECE8DC] p-3">
              <div className="text-xs text-[#4E6254]">Mode kendali</div>
              <div className="font-semibold text-[#173822] mt-0.5">
                {mode === 'ai' ? 'Otomatis (AI)' : mode === 'manual' ? 'Manual' : 'Diatur alat'}
              </div>
            </div>
            <div className="rounded-[12px] bg-[#F4F1E7] border border-[#ECE8DC] p-3">
              <div className="text-xs text-[#4E6254]">Perintah web</div>
              <div className="font-semibold text-[#173822] mt-0.5">
                {mode === 'local' ? '--' : commandOn ? 'ON' : 'OFF'}
              </div>
            </div>
          </div>

          {mode !== 'local' && (
            <div
              className={`flex items-center gap-2 px-3 py-2 rounded-[10px] text-xs font-semibold ${
                synced ? 'bg-[#E8F3E5] text-[#2E6F24]' : 'bg-[#FEF4DE] text-[#9A5B04]'
              }`}
            >
              {synced ? <CheckCircle2 className="w-4 h-4" strokeWidth={2} /> : <Clock className="w-4 h-4" strokeWidth={2} />}
              {synced
                ? 'Perintah sudah diterapkan alat'
                : `Menunggu alat menerima perintah (v${config.version}, alat v${latest?.config_version ?? '-'})`}
            </div>
          )}
        </div>

        <div className={`lg:col-span-7 ${card} space-y-4`}>
          <h2 className="font-serif text-base font-bold text-[#173822] flex items-center gap-2">
            <Hand className="w-4 h-4 text-[#3B7A20]" strokeWidth={2} />
            Mode &amp; Pilihan Petani
          </h2>

          <div role="radiogroup" aria-label="Mode kendali pompa" className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {(
              [
                {
                  id: 'ai',
                  title: 'Otomatis (AI)',
                  desc: 'AI membaca data sensor dan menyalakan/mematikan pompa sendiri, dicek tiap 5 menit.',
                  icon: Bot,
                },
                {
                  id: 'manual',
                  title: 'Manual',
                  desc: 'Petani menyalakan/mematikan pompa sendiri. AI tetap memberi saran.',
                  icon: Hand,
                },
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
                  onClick={() =>
                    sendPump({ mode: m.id }, m.id === 'ai' ? 'Mode Otomatis (AI) aktif' : 'Mode Manual aktif')
                  }
                  className={`text-left rounded-[12px] border p-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F4D2E] ${
                    active
                      ? 'bg-[#1F4D2E] border-[#1F4D2E] text-white'
                      : 'bg-[#F4F1E7] border-[#ECE8DC] text-[#173822] hover:bg-[#ECE8DC]'
                  } disabled:cursor-default`}
                >
                  <div className="flex items-center gap-2 font-semibold text-sm">
                    <Icon className="w-4 h-4" strokeWidth={2} />
                    {m.title}
                    {active && <span className="ml-auto text-[10px] px-1.5 py-0.5 rounded bg-white/20">Aktif</span>}
                  </div>
                  <p className={`text-xs mt-1.5 ${active ? 'text-[#D8E5D3]' : 'text-[#4E6254]'}`}>{m.desc}</p>
                </button>
              );
            })}
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium text-[#4E6254]">Kendali manual pompa</div>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                disabled={busy || mode !== 'manual' || (commandOn && mode === 'manual')}
                onClick={() => sendPump({ on: true }, 'Perintah: nyalakan pompa')}
                className="inline-flex items-center justify-center gap-2 h-12 rounded-[10px] bg-[#3B7A20] text-white text-sm font-semibold hover:bg-[#2E6F24] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F4D2E]"
              >
                <Power className="w-4 h-4" strokeWidth={2} />
                Nyalakan Pompa
              </button>
              <button
                type="button"
                disabled={busy || mode !== 'manual' || (!commandOn && mode === 'manual')}
                onClick={() => sendPump({ on: false }, 'Perintah: matikan pompa')}
                className="inline-flex items-center justify-center gap-2 h-12 rounded-[10px] bg-white border border-[#DFDACE] text-[#B42318] text-sm font-semibold hover:bg-[#FDF5F5] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F4D2E]"
              >
                <PowerOff className="w-4 h-4" strokeWidth={2} />
                Matikan Pompa
              </button>
            </div>
            <p className="text-xs text-[#4E6254]">
              {mode === 'manual'
                ? 'Perintah dikirim ke alat bersama kiriman data berikutnya (sekitar 10 detik).'
                : mode === 'ai'
                ? 'Pilih mode Manual untuk menyalakan/mematikan pompa sendiri.'
                : 'Saat ini pompa diatur alat. Pilih salah satu mode di atas untuk mengendalikannya dari web.'}
            </p>
          </div>
        </div>
      </section>

      {/* Baris 2: Keputusan AI terakhir + Rekomendasi */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className={`lg:col-span-7 ${card} space-y-4`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-serif text-base font-bold text-[#173822] flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#C48A10]" strokeWidth={2} />
              Keputusan AI Terakhir
            </h2>
            <button
              type="button"
              onClick={() => runAnalysis(false)}
              disabled={running}
              className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-[10px] bg-[#1F4D2E] text-white text-xs font-semibold hover:bg-[#173822] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F4D2E]"
            >
              <RotateCcw className={`w-3.5 h-3.5 ${running ? 'animate-spin' : ''}`} strokeWidth={2} />
              {running ? 'Menganalisis...' : 'Analisis Sekarang'}
            </button>
          </div>

          {loading ? (
            <div className="h-32 rounded-[12px] bg-[#F4F1E7] animate-pulse" />
          ) : !aiLatest ? (
            <div className="rounded-[12px] bg-[#F4F1E7] border border-[#ECE8DC] p-5 text-sm text-[#4E6254]">
              Belum ada keputusan. Tekan <span className="font-semibold">Analisis Sekarang</span> untuk meminta AI menilai kondisi greenhouse.
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-sm font-bold ${
                    aiLatest.action === 'ON' ? 'bg-[#E8F3E5] text-[#2E6F24]' : 'bg-[#ECE8DC] text-[#173822]'
                  }`}
                >
                  {aiLatest.action === 'ON' ? <Power className="w-4 h-4" /> : <PowerOff className="w-4 h-4" />}
                  Pompa {aiLatest.action}
                </span>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold ${
                    aiLatest.applied ? 'bg-[#E7F2FA] text-[#1D5A8A]' : 'bg-[#F4F1E7] text-[#4E6254]'
                  }`}
                >
                  {aiLatest.applied ? 'Dikirim ke pompa' : aiLatest.mode === 'ai' ? 'Tidak ada perubahan' : 'Saran saja'}
                </span>
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold bg-[#F4F1E7] text-[#4E6254]">
                  {aiLatest.source === 'safety' ? <ShieldCheck className="w-3.5 h-3.5" /> : <Bot className="w-3.5 h-3.5" />}
                  {sourceLabel(aiLatest)}
                </span>
                <span className="text-xs text-[#4E6254] ml-auto tabular-nums">{fmtTime(aiLatest.created_at)}</span>
              </div>

              <p className="text-sm text-[#173822]">{aiLatest.reason}</p>

              <div>
                <div className="flex justify-between text-xs text-[#4E6254] mb-1 tabular-nums">
                  <span>Tingkat keyakinan</span>
                  <span>{Math.round((aiLatest.confidence || 0) * 100)}%</span>
                </div>
                <div className="h-2 rounded-md bg-[#ECE8DC] overflow-hidden">
                  <div
                    className="h-full bg-[#3B7A20] rounded-md transition-all duration-300"
                    style={{ width: `${Math.round((aiLatest.confidence || 0) * 100)}%` }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                {[
                  { k: 'Tanah', v: aiLatest.inputs?.soil_avg != null ? `${aiLatest.inputs.soil_avg}%` : '--' },
                  { k: 'Suhu', v: aiLatest.inputs?.temperature_C != null ? `${aiLatest.inputs.temperature_C.toFixed(1)}°C` : '--' },
                  { k: 'Lembab', v: aiLatest.inputs?.humidity_ != null ? `${aiLatest.inputs.humidity_.toFixed(0)}%` : '--' },
                  { k: 'Cahaya', v: aiLatest.inputs?.light_lux != null ? `${aiLatest.inputs.light_lux.toFixed(0)} lx` : '--' },
                ].map((x) => (
                  <div key={x.k} className="rounded-[10px] bg-[#F4F1E7] border border-[#ECE8DC] px-3 py-2">
                    <div className="text-[#4E6254]">{x.k}</div>
                    <div className="font-semibold text-[#173822] tabular-nums">{x.v}</div>
                  </div>
                ))}
              </div>
              {aiLatest.model && <div className="text-[11px] text-[#4E6254]">Model: {aiLatest.model}</div>}
            </div>
          )}
        </div>

        <div className={`lg:col-span-5 ${card} space-y-3`}>
          <h2 className="font-serif text-base font-bold text-[#173822] flex items-center gap-2">
            <Lightbulb className="w-4 h-4 text-[#C48A10]" strokeWidth={2} />
            Rekomendasi untuk Petani
          </h2>
          {aiLatest?.recommendations?.length ? (
            <ul className="space-y-2">
              {aiLatest.recommendations.map((r, i) => (
                <li key={i} className="flex gap-2.5 text-sm text-[#173822]">
                  <span className="w-5 h-5 rounded-md bg-[#E8F3E5] text-[#2E6F24] text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                    {i + 1}
                  </span>
                  <span>{r}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-[#4E6254]">
              Rekomendasi muncul setelah analisis AI berhasil dijalankan.
            </p>
          )}
        </div>
      </section>

      {/* Baris 3: Rangkuman decision making + riwayat */}
      <section className={`${card} space-y-4`}>
        <h2 className="font-serif text-base font-bold text-[#173822] flex items-center gap-2">
          <History className="w-4 h-4 text-[#3B7A20]" strokeWidth={2} />
          Rangkuman Decision Making
        </h2>

        {aiLatest?.summary && (
          <p className="text-sm text-[#173822] rounded-[12px] bg-[#F4F1E7] border border-[#ECE8DC] p-4">
            {aiLatest.summary}
          </p>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { k: 'Keputusan', v: String(stats.total), s: `${stats.total} terakhir` },
            { k: 'Pompa ON / OFF', v: `${stats.on} / ${stats.off}`, s: 'Hasil keputusan' },
            { k: 'Dikirim ke pompa', v: String(stats.applied), s: 'Mengubah status pompa' },
            { k: 'Keyakinan rata-rata', v: `${stats.avgConf}%`, s: `${stats.fromAi} dari model AI` },
          ].map((x) => (
            <div key={x.k} className="rounded-[12px] bg-[#F4F1E7] border border-[#ECE8DC] p-3">
              <div className="text-xs text-[#4E6254]">{x.k}</div>
              <div className="text-xl font-bold text-[#173822] tabular-nums mt-0.5">{x.v}</div>
              <div className="text-[11px] text-[#4E6254]">{x.s}</div>
            </div>
          ))}
        </div>

        {log.length > 0 && (
          <div className="overflow-x-auto -mx-5">
            <table className="min-w-full text-xs sm:text-sm">
              <thead className="bg-[#F4F1E7] text-[#4E6254]">
                <tr>
                  <th className="px-5 py-2.5 text-left font-semibold">Waktu</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Keputusan</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Mode</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Sumber</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Tanah</th>
                  <th className="px-5 py-2.5 text-left font-semibold">Alasan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#ECE8DC]">
                {log.map((d, i) => (
                  <tr key={`${d.created_at}-${i}`} className="hover:bg-[#FAF8F2] align-top">
                    <td className="px-5 py-2.5 whitespace-nowrap text-[#4E6254] tabular-nums">{fmtTime(d.created_at)}</td>
                    <td className="px-3 py-2.5 whitespace-nowrap font-semibold text-[#173822]">
                      {d.action}
                      {d.applied && <span className="ml-1.5 text-[10px] text-[#1D5A8A]">• dikirim</span>}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap text-[#4E6254]">
                      {d.mode === 'ai' ? 'AI' : d.mode === 'manual' ? 'Manual' : 'Alat'}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap text-[#4E6254]">{sourceLabel(d)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">
                      {d.inputs?.soil_avg != null ? `${d.inputs.soil_avg}%` : '--'}
                    </td>
                    <td className="px-5 py-2.5 text-[#173822] min-w-[240px]">{d.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
