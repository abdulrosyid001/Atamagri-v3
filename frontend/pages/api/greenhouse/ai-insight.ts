// POST /api/greenhouse/ai-insight
// AI (Gemini) berperan sebagai penasihat: merangkum 24 jam terakhir, menjelaskan anomali, dan
// menyarankan penyesuaian rentang ideal. AI TIDAK mengendalikan aktuator; keputusan tetap di
// aturan if-else ESP32 dan di tangan pengguna (saran baru berlaku setelah pengguna menekan "Terapkan").
import type { NextApiRequest, NextApiResponse } from 'next';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { requireUser } from '../../../lib/api-auth';
import {
  Insight, InsightRequest, METRICS, METRIC_ORDER, ACTUATOR_MAP, ruleBasedInsight, sanitizeSuggestion,
} from '../../../lib/greenhouse';

const lastCall = new Map<string, number>();
const MIN_INTERVAL_MS = 20000;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ error: 'Method Not Allowed' });
  }
  const user = await requireUser(req, res);
  if (user === null) return;

  const body = req.body as InsightRequest;
  if (!body?.summary || !body?.ranges) return res.status(400).json({ error: 'Data ringkasan tidak lengkap.' });

  const who = user === 'dev' ? 'dev' : user.uid;
  const prev = lastCall.get(who) || 0;
  if (Date.now() - prev < MIN_INTERVAL_MS) return res.status(429).json({ error: 'Tunggu sebentar sebelum menganalisis lagi.' });
  lastCall.set(who, Date.now());

  const fallback = ruleBasedInsight(body);
  const apiKey = process.env.GEMINI_API_KEY || process.env.NEXT_PUBLIC_GEMINI_API_KEY;
  if (!apiKey) return res.status(200).json({ ...fallback, note: 'Kunci Gemini belum diisi; memakai analisis aturan.' });

  try {
    const model = new GoogleGenerativeAI(apiKey).getGenerativeModel({
      model: 'gemini-2.5-flash',
      generationConfig: { responseMimeType: 'application/json', temperature: 0.3 },
    });
    const result = await model.generateContent(buildPrompt(body));
    const parsed = JSON.parse(result.response.text());
    const insight: Insight = {
      source: 'ai',
      summary: String(parsed.summary || fallback.summary).slice(0, 600),
      findings: (Array.isArray(parsed.findings) ? parsed.findings : []).slice(0, 5).map((f: any) => ({
        level: ['info', 'warning', 'critical'].includes(f?.level) ? f.level : 'info',
        title: String(f?.title || '').slice(0, 100),
        detail: String(f?.detail || '').slice(0, 300),
      })).filter((f: any) => f.title),
      suggestions: (Array.isArray(parsed.suggestions) ? parsed.suggestions : [])
        .map(sanitizeSuggestion)
        .filter(Boolean)
        .slice(0, 4),
      generated_at: Date.now(),
    };
    // Temuan sensor rusak dari aturan selalu disertakan.
    for (const f of fallback.findings.filter((x) => x.level === 'critical' && !insight.findings.some((y) => y.title === x.title))) {
      insight.findings.unshift(f);
    }
    return res.status(200).json(insight);
  } catch (e: any) {
    console.error('AI insight gagal:', e?.message || e);
    return res.status(200).json({ ...fallback, note: 'AI tidak tersedia saat ini; memakai analisis aturan.' });
  }
}

function buildPrompt(r: InsightRequest): string {
  const lines = METRIC_ORDER.map((k) => {
    const m = METRICS[k];
    const s = r.summary[k];
    const range = r.ranges[k];
    if (!s?.count) return `- ${m.label}: tidak ada data`;
    return `- ${m.label} (${m.unit}), rentang ideal ${range.min}-${range.max}: min ${s.min}, rata-rata ${s.avg}, maks ${s.max}; ideal ${s.inRangePct}% waktu, di bawah ${s.belowPct}%, di atas ${s.abovePct}%${k === 'light' ? ' (hanya siang hari)' : ''}`;
  });
  const runs = Object.entries(r.actuatorRuns).map(([k, v]) => `- ${ACTUATOR_MAP[k as keyof typeof ACTUATOR_MAP]?.label || k}: ${v?.auto || 0}x otomatis, ${v?.manual || 0}x manual`);
  return `Anda adalah agronom yang membantu petani green house di Indonesia. Analisis data 24 jam terakhir green house ${r.deviceId} dengan tanaman ${r.crop}.

Data sensor:
${lines.join('\n')}

Aktuator menyala (24 jam):
${runs.length ? runs.join('\n') : '- tidak ada'}

Sensor terdeteksi bermasalah oleh sistem: ${r.issues.length ? r.issues.map((i) => i.title).join('; ') : 'tidak ada'}

Tugas:
1. "summary": ringkasan kondisi 2-3 kalimat dalam Bahasa Indonesia yang mudah dipahami petani.
2. "findings": maksimal 4 temuan penting (pola, anomali, risiko penyakit/stres tanaman, efektivitas aktuator). level: "info" | "warning" | "critical".
3. "suggestions": usulan perubahan rentang ideal HANYA bila rentang saat ini jelas kurang cocok untuk ${r.crop} atau kondisi lokal. metric: "temperature" | "humidity" | "light" | "soil". Boleh array kosong.

Jangan memberi perintah menyalakan aktuator; keputusan tetap di tangan pengguna.
Balas JSON: {"summary": string, "findings": [{"level": string, "title": string, "detail": string}], "suggestions": [{"metric": string, "min": number, "max": number, "reason": string}]}`;
}
