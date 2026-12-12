// Server-only: AI decision making untuk pompa/relay Greenhouse (OpenRouter, model gratis).
// API key dibaca dari env OPENROUTER_API_KEY (jangan pernah di-hardcode / di-commit).
// Komponen browser hanya boleh `import type` dari file ini.
if (typeof window !== 'undefined') {
  throw new Error('lib/gh-pump-ai hanya boleh dipakai di server (API route)');
}
import type { Database } from 'firebase/database';
import {
  ref,
  get,
  set,
  push,
  update,
  query,
  orderByChild,
  equalTo,
  limitToLast,
} from 'firebase/database';

export type PumpMode = 'local' | 'manual' | 'ai';
export type PumpAction = 'ON' | 'OFF';

export interface PumpDecision {
  action: PumpAction;
  /** true jika keputusan benar-benar dikirim ke pompa (mode AI & aksi berubah) */
  applied: boolean;
  /** Keputusan berasal dari model AI, aturan cadangan, atau pengaman batas basah */
  source: 'ai' | 'rule' | 'safety';
  model?: string;
  confidence: number;
  reason: string;
  summary: string;
  recommendations: string[];
  inputs: {
    soil_avg?: number;
    soil?: (number | null)[];
    temperature_C?: number;
    humidity_?: number;
    light_lux?: number;
    pump_on_before?: boolean;
    data_age_s?: number;
  };
  mode: PumpMode;
  created_at: string;
}

/** Minimal jeda antar keputusan otomatis (dipicu data sensor masuk) */
export const AI_MIN_INTERVAL_MS = 10 * 60 * 1000;
/** Data sensor lebih tua dari ini dianggap basi -> pompa tidak diubah */
const STALE_DATA_MS = 5 * 60 * 1000;

/** Model gratis OpenRouter (bisa diganti lewat env OPENROUTER_MODEL) */
const DEFAULT_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b:free';

export function deviceKey(deviceId: string): string {
  return deviceId.replace(/[.#$/[\]]/g, '_');
}

function round2(v: number): number {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

function fmtDecimalsInText(text: string): string {
  return text.replace(/(?<![.\d])-?\d+\.\d{3,}(?![.\d])/g, (match) => {
    const n = Number(match);
    return Number.isFinite(n) ? String(round2(n)) : match;
  });
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? round2(v) : undefined;
}

function soilAvgOf(r: any): number | undefined {
  if (!r) return undefined;
  const direct = num(r.soil_moisture);
  if (direct != null) return direct;
  const vals = [1, 2, 3, 4, 5]
    .map((i) => num(r[`soil_moisture_${i}`]))
    .filter((v): v is number => v != null);
  if (!vals.length) return undefined;
  return round2(vals.reduce((a, b) => a + b, 0) / vals.length);
}

function recordTimeMs(r: any): number {
  const t = new Date(r?.received_at || r?.timestamp || '').getTime();
  return isNaN(t) ? 0 : t;
}

/** Ambil N data terakhir untuk satu perangkat, terbaru di indeks 0 */
export async function getRecentReadings(db: Database, deviceId: string, n = 30): Promise<any[]> {
  const q = query(ref(db, 'sensor_data'), orderByChild('device_id'), equalTo(deviceId), limitToLast(n));
  const snap = await get(q);
  const out: any[] = [];
  snap.forEach((c) => {
    out.push({ id: c.key, ...c.val() });
  });
  return out.sort((a, b) => recordTimeMs(b) - recordTimeMs(a));
}

/** Keputusan aturan sederhana (cadangan jika AI gagal) dengan histeresis batas ideal */
export function ruleDecision(
  avg: number | undefined,
  pumpOn: boolean,
  dryMin: number,
  wetMax: number
): { action: PumpAction; reason: string } {
  if (avg == null) {
    return { action: pumpOn ? 'ON' : 'OFF', reason: 'Data kelembaban tanah belum tersedia, status pompa dipertahankan.' };
  }
  if (avg < dryMin) {
    return { action: 'ON', reason: `Rata-rata tanah ${avg}% di bawah batas kering ${dryMin}%.` };
  }
  if (avg >= wetMax) {
    return { action: 'OFF', reason: `Rata-rata tanah ${avg}% sudah mencapai batas basah ${wetMax}%.` };
  }
  return {
    action: pumpOn ? 'ON' : 'OFF',
    reason: `Rata-rata tanah ${avg}% di rentang ideal ${dryMin}-${wetMax}%, status pompa dipertahankan.`,
  };
}

function extractJson(text: string): any {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Respons AI bukan JSON');
  return JSON.parse(cleaned.slice(start, end + 1));
}

async function askOpenRouter(
  prompt: string,
  timeoutMs: number
): Promise<{ model: string; json: any }> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error('OPENROUTER_API_KEY belum diatur');
  const model = (process.env.OPENROUTER_MODEL || '').trim() || DEFAULT_MODEL;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'X-Title': 'Atamagri Greenhouse',
      },
      body: JSON.stringify({
        model,
        reasoning: { enabled: false },
        max_tokens: 1200,
        temperature: 0.2,
        messages: [
          {
            role: 'system',
            content:
              'Kamu adalah sistem pengambil keputusan irigasi greenhouse untuk petani Indonesia. ' +
              'Jawab HANYA dengan satu objek JSON valid tanpa teks lain, dalam Bahasa Indonesia yang sederhana.',
          },
          { role: 'user', content: prompt },
        ],
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.error) {
      // Pesan error disaring: hanya kode status yang diteruskan, tidak pernah header/kunci
      throw new Error(`OpenRouter HTTP ${res.status}${data?.error?.code ? ` (${data.error.code})` : ''}`);
    }
    const content: string | undefined = data?.choices?.[0]?.message?.content;
    if (!content) throw new Error('Respons AI kosong');
    return { model: data.model || 'openrouter', json: extractJson(content) };
  } finally {
    clearTimeout(timer);
  }
}

function buildPrompt(ctx: {
  latest: any;
  readings: any[];
  cfg: any;
  avg?: number;
  pumpOn: boolean;
}): string {
  const { latest, readings, cfg, avg, pumpOn } = ctx;
  const oldest = readings[readings.length - 1];
  const oldestAvg = soilAvgOf(oldest);
  const minutes = oldest ? Math.round((recordTimeMs(latest) - recordTimeMs(oldest)) / 60000) : 0;
  const soil = [1, 2, 3, 4, 5]
    .map((i) => {
      const v = num(latest?.[`soil_moisture_${i}`]);
      return v != null ? `${cfg[`label_${i}`] || `Sensor ${i}`}: ${v}%` : null;
    })
    .filter(Boolean)
    .join(', ');
  const wib = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(11, 16);

  return [
    `Waktu sekarang (WIB): ${wib}`,
    `Kelembaban tanah per sensor: ${soil || 'tidak ada data'}`,
    `Rata-rata kelembaban tanah: ${avg ?? 'tidak ada'}%`,
    `Tren tanah: ${oldestAvg ?? '?'}% -> ${avg ?? '?'}% dalam ${minutes} menit terakhir (${readings.length} data)`,
    `Suhu udara: ${num(latest?.temperature_C) ?? '?'} C (batas maks ${cfg.temp_max} C)`,
    `Kelembaban udara: ${num(latest?.humidity_) ?? '?'}% (batas maks ${cfg.humidity_max}%)`,
    `Intensitas cahaya: ${num(latest?.light_lux) ?? '?'} lux`,
    `Batas ideal tanah: kering < ${cfg.soil_dry_min}%, basah >= ${cfg.soil_wet_max}%`,
    `Status pompa sekarang: ${pumpOn ? 'ON' : 'OFF'}`,
    '',
    'ATURAN WAJIB (tidak boleh dilanggar):',
    `- Jika rata-rata tanah < ${cfg.soil_dry_min}% (kering) maka pump_action HARUS "ON".`,
    `- Jika rata-rata tanah >= ${cfg.soil_wet_max}% (basah) maka pump_action HARUS "OFF".`,
    `- Jika di antara ${cfg.soil_dry_min}% dan ${cfg.soil_wet_max}%, putuskan berdasarkan tren tanah, suhu, cahaya,`,
    '  dan status pompa sekarang. Hindari menyiram berlebihan dan pompa menyala-mati terlalu sering.',
    'Format jawaban JSON:',
    '{"pump_action":"ON"|"OFF","confidence":0..1,"reason":"alasan singkat 1 kalimat",',
    '"summary":"rangkuman kondisi greenhouse 2-3 kalimat",',
    '"recommendations":["2-4 saran praktis untuk petani"]}',
  ].join('\n');
}

/**
 * Jalankan decision making pompa.
 * - apply=true hanya berlaku jika pump_mode === 'ai': keputusan ditulis ke greenhouse_config
 *   (pump_on + version naik) agar diterapkan ESP32 di kiriman data berikutnya.
 * - Selalu menyimpan hasil ke greenhouse_ai/{device}/latest dan /log.
 */
export async function runPumpDecision(
  db: Database,
  deviceId: string,
  opts: { timeoutMs?: number } = {}
): Promise<PumpDecision> {
  const key = deviceKey(deviceId);
  const cfgRef = ref(db, `greenhouse_config/${key}`);
  const cfgSnap = await get(cfgRef);
  const cfg = {
    soil_dry_min: 30,
    soil_wet_max: 75,
    temp_max: 35,
    humidity_max: 85,
    pump_mode: 'local',
    pump_on: false,
    version: 1,
    ...(cfgSnap.exists() ? cfgSnap.val() : {}),
  };
  const mode: PumpMode = cfg.pump_mode === 'ai' || cfg.pump_mode === 'manual' ? cfg.pump_mode : 'local';

  const readings = await getRecentReadings(db, deviceId, 30);
  const latest = readings[0];
  const avg = soilAvgOf(latest);
  // Status pompa acuan: perintah cloud (mode AI/manual) atau status relay aktual dari alat
  const pumpOn: boolean = mode === 'local' ? !!latest?.relay_on : !!cfg.pump_on;
  const dataAgeMs = latest ? Date.now() - recordTimeMs(latest) : Infinity;

  const inputs: PumpDecision['inputs'] = {
    soil_avg: avg,
    soil: [1, 2, 3, 4, 5].map((i) => num(latest?.[`soil_moisture_${i}`]) ?? null),
    temperature_C: num(latest?.temperature_C),
    humidity_: num(latest?.humidity_),
    light_lux: num(latest?.light_lux),
    pump_on_before: pumpOn,
    data_age_s: isFinite(dataAgeMs) ? Math.round(dataAgeMs / 1000) : undefined,
  };

  let decision: Omit<PumpDecision, 'applied' | 'mode' | 'created_at' | 'inputs'>;
  const rule = ruleDecision(avg, pumpOn, cfg.soil_dry_min, cfg.soil_wet_max);

  if (!latest) {
    decision = {
      action: pumpOn ? 'ON' : 'OFF',
      source: 'rule',
      confidence: 0,
      reason: 'Belum ada data sensor dari perangkat ini.',
      summary: 'Belum ada data sensor, sehingga keputusan belum bisa dibuat.',
      recommendations: ['Pastikan ESP32 menyala dan terhubung ke internet.'],
    };
  } else {
    try {
      const { model, json } = await askOpenRouter(
        buildPrompt({ latest, readings, cfg, avg, pumpOn }),
        opts.timeoutMs ?? 20000
      );
      const action: PumpAction = String(json.pump_action).toUpperCase() === 'ON' ? 'ON' : 'OFF';
      decision = {
        action,
        source: 'ai',
        model,
        confidence: Math.min(Math.max(Number(json.confidence) || 0.5, 0), 1),
        reason: String(json.reason || rule.reason).slice(0, 400),
        summary: String(json.summary || '').slice(0, 800),
        recommendations: Array.isArray(json.recommendations)
          ? json.recommendations.map((s: unknown) => String(s).slice(0, 300)).slice(0, 5)
          : [],
      };
    } catch (err: any) {
      decision = {
        action: rule.action,
        source: 'rule',
        confidence: 0.6,
        reason: `${rule.reason} (AI tidak tersedia: ${err?.message || 'error'})`,
        summary: `Keputusan memakai aturan batas ideal karena layanan AI gratis sedang tidak tersedia.`,
        recommendations: [],
      };
    }

    // Pengaman batas ideal: AI hanya boleh memutuskan di dalam rentang ideal.
    // Tanah kering -> wajib ON; tanah basah -> wajib OFF, apa pun jawaban model.
    if (avg != null && avg < cfg.soil_dry_min && decision.action === 'OFF') {
      decision = {
        ...decision,
        action: 'ON',
        source: 'safety',
        reason: `Pengaman aktif: tanah ${avg}% di bawah batas kering ${cfg.soil_dry_min}%, pompa wajib menyala.`,
      };
    } else if (avg != null && avg >= cfg.soil_wet_max && decision.action === 'ON') {
      decision = {
        ...decision,
        action: 'OFF',
        source: 'safety',
        reason: `Pengaman aktif: tanah ${avg}% sudah mencapai batas basah ${cfg.soil_wet_max}%, pompa wajib mati.`,
      };
    }
  }

  const stale = dataAgeMs > STALE_DATA_MS;
  if (stale && latest) {
    decision.reason = `Data sensor sudah ${Math.round(dataAgeMs / 60000)} menit tidak diperbarui, pompa tidak diubah. ${decision.reason}`;
  }

  // Pastikan seluruh angka desimal pada teks AI/pengaman maksimal 2 digit di belakang koma
  decision = {
    ...decision,
    confidence: round2(decision.confidence),
    reason: fmtDecimalsInText(decision.reason),
    summary: fmtDecimalsInText(decision.summary),
    recommendations: decision.recommendations.map((s) => fmtDecimalsInText(s)),
  };

  const willApply = mode === 'ai' && !stale && !!latest && (decision.action === 'ON') !== !!cfg.pump_on;
  const nowIso = new Date().toISOString();

  if (willApply) {
    await update(cfgRef, {
      pump_on: decision.action === 'ON',
      version: (cfg.version || 0) + 1,
      updated_at: nowIso,
    });
  }

  const result: PumpDecision = {
    ...decision,
    applied: willApply,
    mode,
    inputs,
    created_at: nowIso,
  };
  // Firebase menolak nilai undefined -> bersihkan lewat JSON
  const clean = JSON.parse(JSON.stringify(result));
  await set(ref(db, `greenhouse_ai/${key}/latest`), clean);
  await push(ref(db, `greenhouse_ai/${key}/log`), clean);
  return result;
}

/** Riwayat keputusan terbaru (terbaru di indeks 0) */
export async function getDecisionLog(db: Database, deviceId: string, n = 15): Promise<PumpDecision[]> {
  const snap = await get(query(ref(db, `greenhouse_ai/${deviceKey(deviceId)}/log`), limitToLast(n)));
  const out: PumpDecision[] = [];
  snap.forEach((c) => {
    out.push(c.val());
  });
  return out.reverse();
}
