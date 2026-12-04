import React, { useState } from 'react';
import { Sparkles, RefreshCw, AlertTriangle, Info, OctagonAlert, Check } from 'lucide-react';
import {
  GreenhouseSettings, Insight, InsightRequest, METRICS, formatNumber,
} from '../../lib/greenhouse';

interface Props {
  buildRequest: () => InsightRequest | null;
  settings: GreenhouseSettings;
  onApplyRange: (s: GreenhouseSettings) => Promise<void>;
  getIdToken?: () => Promise<string>;
  disabled?: boolean;
}

const LEVEL = {
  critical: { Icon: OctagonAlert, className: 'bg-red-50 text-red-800', icon: 'text-red-600' },
  warning: { Icon: AlertTriangle, className: 'bg-amber-50 text-amber-900', icon: 'text-amber-600' },
  info: { Icon: Info, className: 'bg-sky-50 text-sky-900', icon: 'text-sky-600' },
};

// AI sebagai penasihat: merangkum, menjelaskan pola/anomali, dan menyarankan rentang ideal.
// Aktuator tetap dikendalikan aturan if-else di ESP32; saran AI berlaku hanya setelah pengguna menyetujui.
export default function AiInsightCard({ buildRequest, settings, onApplyRange, getIdToken, disabled }: Props) {
  const [insight, setInsight] = useState<(Insight & { note?: string }) | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [applied, setApplied] = useState<string[]>([]);

  const analyze = async () => {
    const body = buildRequest();
    if (!body) return setError('Belum ada data sensor untuk dianalisis.');
    setLoading(true);
    setError('');
    try {
      const token = getIdToken ? await getIdToken() : undefined;
      const res = await fetch('/api/greenhouse/ai-insight', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Analisis gagal.');
      setInsight(json);
      setApplied([]);
    } catch (e: any) {
      setError(e?.message || 'Analisis gagal.');
    } finally {
      setLoading(false);
    }
  };

  const apply = async (metric: keyof typeof METRICS, min: number, max: number) => {
    await onApplyRange({ ...settings, ranges: { ...settings.ranges, [metric]: { min, max } } });
    setApplied((a) => [...a, metric]);
  };

  return (
    <section className="rounded-2xl border bg-white p-4 md:p-6 shadow-sm">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-violet-50 flex items-center justify-center">
            <Sparkles className="w-5 h-5 text-violet-600" />
          </div>
          <div>
            <h3 className="text-lg font-semibold text-gray-900 leading-tight">Analisis AI</h3>
            <p className="text-xs text-gray-500">Ringkasan & saran 24 jam terakhir</p>
          </div>
        </div>
        <button
          onClick={analyze}
          disabled={loading || disabled}
          className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-2 text-sm font-medium text-white hover:bg-violet-700 disabled:opacity-60"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          {insight ? 'Analisis ulang' : 'Analisis'}
        </button>
      </div>

      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      {!insight && !error && (
        <p className="text-sm text-gray-500">
          AI merangkum kondisi, menjelaskan pola atau anomali, dan dapat menyarankan rentang ideal yang lebih cocok.
          Aktuator tetap dikendalikan aturan di perangkat; saran baru berlaku setelah Anda menekan <em>Terapkan</em>.
        </p>
      )}

      {insight && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className={`rounded-full px-2 py-0.5 font-medium ${insight.source === 'ai' ? 'bg-violet-100 text-violet-700' : 'bg-gray-100 text-gray-600'}`}>
              {insight.source === 'ai' ? 'Gemini AI' : 'Analisis aturan'}
            </span>
            <span className="text-gray-400">{new Date(insight.generated_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</span>
          </div>
          <p className="text-sm text-gray-800">{insight.summary}</p>
          {insight.note && <p className="text-xs text-gray-500">{insight.note}</p>}

          {insight.findings.length > 0 && (
            <ul className="space-y-2">
              {insight.findings.map((f, i) => {
                const l = LEVEL[f.level] || LEVEL.info;
                return (
                  <li key={i} className={`flex items-start gap-2 rounded-lg px-3 py-2 text-sm ${l.className}`}>
                    <l.Icon className={`w-4 h-4 mt-0.5 flex-shrink-0 ${l.icon}`} />
                    <div><div className="font-medium">{f.title}</div><div className="opacity-90">{f.detail}</div></div>
                  </li>
                );
              })}
            </ul>
          )}

          {insight.suggestions.length > 0 && (
            <div className="rounded-xl border p-3">
              <div className="mb-2 text-sm font-medium text-gray-900">Saran rentang ideal</div>
              <ul className="space-y-2">
                {insight.suggestions.map((s) => {
                  const m = METRICS[s.metric];
                  const cur = settings.ranges[s.metric];
                  const done = applied.includes(s.metric);
                  return (
                    <li key={s.metric} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                      <div>
                        <div className="text-gray-800">
                          {m.label}: <span className="text-gray-400 line-through">{formatNumber(cur.min, 0)}–{formatNumber(cur.max, 0)}</span>{' '}
                          <span className="font-semibold">{formatNumber(s.min, 0)}–{formatNumber(s.max, 0)} {m.unit}</span>
                        </div>
                        {s.reason && <div className="text-xs text-gray-500">{s.reason}</div>}
                      </div>
                      <button
                        disabled={done}
                        onClick={() => apply(s.metric, s.min, s.max)}
                        className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:border-green-200 disabled:bg-green-50 disabled:text-green-700"
                      >
                        {done ? <><Check className="w-3.5 h-3.5" /> Diterapkan</> : 'Terapkan'}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
