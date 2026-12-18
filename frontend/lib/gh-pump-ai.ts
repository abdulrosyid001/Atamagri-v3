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
  remove,
  query,
  orderByChild,
  orderByKey,
  equalTo,
  startAt,
  limitToLast,
  runTransaction,
} from 'firebase/database';
import {
  AiStrategy,
  DEFAULT_LIMITS,
  EvalEntry,
  GhAlert,
  IrrigationEvent,
  MIN_CHECK_MIN,
  PumpAction,
  PumpMode,
  PumpProposal,
  STALE_DATA_MS,
  SoilHealth,
  TREND_BUCKET_MS,
  TrendChange,
  TrendPoint,
  Urgency,
  assessSoil,
  buildAlerts,
  clamp,
  guardDecision,
  irrigationIneffective,
  num,
  round2,
  ruleDecision,
  soilChange,
} from './gh-pump-logic';
import { getForecastText } from './gh-weather';
import { fanMinutesLeft, normalizeFanState } from './gh-fan-logic';

export type { PumpMode, PumpAction } from './gh-pump-logic';

export interface PumpDecision {
  action: PumpAction;
  /** true jika keputusan benar-benar dikirim ke pompa (mode AI & aksi berubah) */
  applied: boolean;
  /** Keputusan berasal dari model AI, aturan cadangan, atau pengaman */
  source: 'ai' | 'rule' | 'safety';
  strategy?: AiStrategy;
  model?: string;
  /** Perkiraan model sendiri, bukan akurasi terukur */
  confidence: number;
  /** Lama siram (menit), 0 bila OFF */
  duration_min?: number;
  next_check_min?: number;
  urgency?: Urgency;
  reason: string;
  summary: string;
  recommendations: string[];
  alerts?: GhAlert[];
  /** Keputusan aturan biasa pada kondisi yang sama (pembanding) */
  rule_action?: PumpAction;
  inputs: {
    soil_avg?: number;
    soil_raw_avg?: number;
    soil?: (number | null)[];
    sensors_ok?: number;
    sensors_total?: number;
    temperature_C?: number;
    humidity_?: number;
    light_lux?: number;
    pump_on_before?: boolean;
    fan_on?: boolean;
    data_age_s?: number;
  };
  mode: PumpMode;
  created_at: string;
}

const MIN = 60 * 1000;
const LOCK_MS = 30 * 1000;
const TREND_KEEP_BUCKETS = (14 * 24 * 60 * MIN) / TREND_BUCKET_MS;
/** Jeda data lebih dari ini membuat durasi penyiraman hanya perkiraan */
const GAP_MS = 2 * MIN;

/** Model gratis OpenRouter (bisa diganti lewat env OPENROUTER_MODEL) */
const DEFAULT_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b:free';

export function deviceKey(deviceId: string): string {
  return deviceId.replace(/[.#$/[\]]/g, '_');
}

const cfgPath = (id: string) => `greenhouse_config/${deviceKey(id)}`;
export const aiPath = (id: string, sub: string) => `greenhouse_ai/${deviceKey(id)}/${sub}`;

/** Firebase menolak nilai undefined */
export const clean = <T>(v: T): T => JSON.parse(JSON.stringify(v));

export function fmtDecimalsInText(text: string): string {
  return text.replace(/(?<![.\d])-?\d+\.\d{3,}(?![.\d])/g, (match) => {
    const n = Number(match);
    return Number.isFinite(n) ? String(round2(n)) : match;
  });
}

export function recordTimeMs(r: any): number {
  const t = new Date(r?.received_at || r?.timestamp || '').getTime();
  return isNaN(t) ? 0 : t;
}

export function withDefaults(raw: any) {
  const cfg = {
    soil_dry_min: 30,
    soil_wet_max: 75,
    temp_max: 35,
    humidity_max: 85,
    pump_on: false,
    version: 1,
    ...DEFAULT_LIMITS,
    ...(raw || {}),
  };
  cfg.pump_mode = cfg.pump_mode === 'ai' || cfg.pump_mode === 'manual' ? cfg.pump_mode : 'local';
  cfg.ai_strategy = cfg.ai_strategy === 'rule' ? 'rule' : 'llm';
  return cfg as any;
}

/**
 * Ubah greenhouse_config secara atomik agar perintah web, AI, dan pembatas waktu tidak saling menimpa.
 * `fn` mengembalikan perubahan, atau null bila tidak ada yang perlu diubah. Bisa dipanggil ulang, jadi harus murni.
 */
export async function mutateConfig(
  db: Database,
  deviceId: string,
  fn: (cur: any) => Record<string, any> | null
): Promise<{ changed: boolean; config: any }> {
  let changed = false;
  const res = await runTransaction(ref(db, cfgPath(deviceId)), (cur) => {
    const patch = fn(cur || {});
    changed = !!patch;
    if (!patch) return cur;
    return clean({ device_id: deviceId, ...(cur || {}), ...patch });
  });
  return { changed: changed && res.committed, config: res.snapshot.val() || {} };
}

/** Perubahan config untuk menyalakan pompa selama `minutes` */
export function pumpOnPatch(cur: any, minutes: number, now = Date.now()) {
  return {
    pump_on: true,
    pump_until: now + minutes * MIN,
    version: (cur.version || 0) + 1,
    updated_at: new Date(now).toISOString(),
  };
}

export function pumpOffPatch(cur: any, now = Date.now()) {
  return {
    pump_on: false,
    pump_until: null,
    version: (cur.version || 0) + 1,
    updated_at: new Date(now).toISOString(),
  };
}

/**
 * Batas waktu pompa dari sisi server. Dipanggil setiap alat mengirim data atau mengecek perintah,
 * jadi hanya bekerja selama alat online.
 */
export async function enforcePumpLimit(db: Database, deviceId: string, raw: any): Promise<any> {
  const expired = (c: any) => c.pump_until && Date.now() >= c.pump_until;
  const applies = (c: any) => c.pump_on && (c.pump_mode === 'ai' || c.pump_mode === 'manual');
  if (!raw || !applies(raw) || (raw.pump_until && !expired(raw))) return raw;
  const { config } = await mutateConfig(db, deviceId, (cur) => {
    if (!applies(cur)) return null;
    if (!cur.pump_until) {
      // Perintah lama dari versi sebelum ada batas waktu
      const c = withDefaults(cur);
      const minutes = c.pump_mode === 'ai' ? c.pump_max_auto_min : c.pump_max_manual_min;
      return { pump_until: Date.now() + minutes * MIN };
    }
    return expired(cur) ? { ...pumpOffPatch(cur), pump_limit_at: new Date().toISOString() } : null;
  });
  return config;
}

// --- Riwayat ----------------------------------------------------------------

export async function listOf<T>(q: any): Promise<T[]> {
  const snap = await get(q);
  const out: T[] = [];
  snap.forEach((c: any) => {
    out.push(c.val());
  });
  return out;
}

const bucketKey = (bucket: number) => `b${bucket}`;

export function getTrend(db: Database, deviceId: string, hours: number): Promise<TrendPoint[]> {
  const from = Math.floor((Date.now() - hours * 60 * MIN) / TREND_BUCKET_MS);
  return listOf<TrendPoint>(query(ref(db, aiPath(deviceId, 'trend')), orderByKey(), startAt(bucketKey(from))));
}

export function getIrrigations(db: Database, deviceId: string, n: number): Promise<IrrigationEvent[]> {
  return listOf<IrrigationEvent>(query(ref(db, aiPath(deviceId, 'irrigation')), limitToLast(n)));
}

export function getEvalEntries(db: Database, deviceId: string, n: number): Promise<EvalEntry[]> {
  return listOf<EvalEntry>(query(ref(db, aiPath(deviceId, 'eval')), limitToLast(n)));
}

/** Data terakhir satu perangkat */
export async function getLatestReading(db: Database, deviceId: string): Promise<any | undefined> {
  const rows = await listOf<any>(
    query(ref(db, 'sensor_data'), orderByChild('device_id'), equalTo(deviceId), limitToLast(3))
  );
  return rows.sort((a, b) => recordTimeMs(b) - recordTimeMs(a))[0];
}

/** Riwayat keputusan terbaru (terbaru di indeks 0) */
export async function getDecisionLog(db: Database, deviceId: string, n = 15): Promise<PumpDecision[]> {
  return (await listOf<PumpDecision>(query(ref(db, aiPath(deviceId, 'log')), limitToLast(n)))).reverse();
}

/**
 * Olah satu data yang baru masuk: catat penyiraman nyata dari status relay, simpan tren 10 menitan,
 * terapkan batas waktu pompa, dan beri tahu apakah keputusan otomatis sudah waktunya.
 */
export async function processTelemetry(
  db: Database,
  deviceId: string,
  record: any
): Promise<{ config: any; decisionDue: boolean }> {
  const now = Date.now();
  const [cfgSnap, stateSnap] = await Promise.all([
    get(ref(db, cfgPath(deviceId))),
    get(ref(db, aiPath(deviceId, 'state'))),
  ]);
  let raw = cfgSnap.val();
  const state = stateSnap.val() || {};
  let cfg = withDefaults(raw);
  const health = assessSoil(record, cfg);
  const controller: string = cfg.pump_mode === 'ai' ? cfg.ai_strategy : cfg.pump_mode;
  const next: Record<string, any> = { last_seen: now };
  const writes: Promise<unknown>[] = [];

  const relay = typeof record.relay_on === 'boolean' ? record.relay_on : undefined;
  if (relay !== undefined) {
    next.relay_on = relay;
    const gap = !!state.last_seen && now - state.last_seen > GAP_MS;
    if (relay && !state.relay_on) {
      next.relay_since = now;
      next.relay_soil = health.avg ?? null;
      next.relay_by = controller;
      next.relay_gap = null;
    } else if (relay && gap) {
      next.relay_gap = true;
    } else if (!relay && state.relay_on && state.relay_since) {
      const end = gap ? state.last_seen : now;
      const event: IrrigationEvent = {
        start: state.relay_since,
        end,
        minutes: round2((end - state.relay_since) / MIN),
        soil_before: state.relay_soil,
        soil_after: health.avg,
        by: state.relay_by || controller,
        uncertain: gap || state.relay_gap ? true : undefined,
      };
      writes.push(Promise.resolve(push(ref(db, aiPath(deviceId, 'irrigation')), clean(event))));
      next.relay_since = null;
    }
  }

  const bucket = Math.floor(now / TREND_BUCKET_MS);
  if (state.bucket !== bucket) {
    next.bucket = bucket;
    const point: TrendPoint = {
      t: now,
      s: health.avg,
      T: num(record.temperature_C),
      H: num(record.humidity_),
      L: num(record.light_lux),
      m: controller,
    };
    writes.push(
      update(ref(db, aiPath(deviceId, 'trend')), {
        [bucketKey(bucket)]: clean(point),
        [bucketKey(bucket - TREND_KEEP_BUCKETS)]: null,
      })
    );
  }
  writes.push(update(ref(db, aiPath(deviceId, 'state')), next));
  await Promise.all(writes);

  // Alat mematikan pompa sendiri (pengaman tanah basah): samakan status perintah agar ON berikutnya tetap terkirim.
  // Versi tidak dinaikkan supaya kendali di alat tidak tertimpa.
  if (cfg.pump_mode === 'ai' && cfg.pump_on && relay === false && record.config_version === cfg.version) {
    raw = (
      await mutateConfig(db, deviceId, (cur) =>
        cur.pump_mode === 'ai' && cur.pump_on && cur.version === record.config_version
          ? { pump_on: false, pump_until: null }
          : null
      )
    ).config;
  }
  raw = await enforcePumpLimit(db, deviceId, raw);
  cfg = withDefaults(raw);

  let decisionDue = false;
  if (cfg.pump_mode === 'ai') {
    const sched = (await get(ref(db, aiPath(deviceId, 'schedule')))).val() || {};
    decisionDue = isDecisionDue(sched, health, cfg, now);
  }
  return { config: raw, decisionDue };
}

function isDecisionDue(sched: any, health: SoilHealth, cfg: any, now: number): boolean {
  if (!sched.next_at || now >= sched.next_at) return true;
  // Tanah mengering lebih cepat dari perkiraan AI: jangan menunggu jadwal panjang
  return health.avg != null && health.avg < cfg.soil_dry_min && now - (sched.last_at || 0) >= MIN_CHECK_MIN * MIN;
}

// --- AI ---------------------------------------------------------------------

function extractJson(text: string): any {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Respons AI bukan JSON');
  return JSON.parse(cleaned.slice(start, end + 1));
}

const PUMP_SYSTEM =
  'Kamu adalah sistem pengambil keputusan irigasi greenhouse untuk petani Indonesia. ' +
  'Jawab HANYA dengan satu objek JSON valid tanpa teks lain, dalam Bahasa Indonesia yang sederhana.';

export async function askOpenRouter(
  prompt: string,
  timeoutMs: number,
  system: string = PUMP_SYSTEM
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
            content: system,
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
  cfg: any;
  health: SoilHealth;
  pumpOn: boolean;
  changes: TrendChange[];
  events: IrrigationEvent[];
  forecast?: string;
  /** Sisa menit kipas menyala, null bila mati */
  fanLeft: number | null;
  now: number;
}): string {
  const { latest, cfg, health, pumpOn, changes, events, forecast, fanLeft, now } = ctx;
  const wib = new Date(now + 7 * 3600 * 1000).toISOString().slice(11, 16);
  const soil = health.sensors
    .map((s) => (s.ok ? `${s.label}: ${s.pct}%` : `${s.label}: RUSAK/TIDAK DIPAKAI (${s.problem})`))
    .join('; ');
  const trend = changes.map((c) => `${c.hours} jam: ${c.from}% -> ${c.to}% (${c.delta > 0 ? '+' : ''}${c.delta})`).join('; ');
  const history = [...events]
    .sort((a, b) => b.end - a.end)
    .slice(0, 5)
    .map(
      (e) =>
        `${Math.round((now - e.end) / MIN)} menit lalu selama ${e.minutes} menit, tanah ${e.soil_before ?? '?'}% -> ${e.soil_after ?? '?'}%`
    )
    .join('; ');
  const flow = Number(cfg.pump_flow_lpm) > 0 ? `${cfg.pump_flow_lpm} liter/menit` : 'tidak diketahui';

  return [
    `Waktu sekarang (WIB): ${wib}`,
    `Tanaman: ${cfg.crop_type || 'tidak diketahui'}; fase: ${cfg.growth_stage || 'tidak diketahui'}; media tanam: ${cfg.growing_medium || 'tidak diketahui'}`,
    `Kelembapan tanah per sensor: ${soil || 'tidak ada data'}`,
    `Rata-rata kelembapan tanah (hanya ${health.okCount} dari ${health.sensors.length} sensor yang layak): ${health.avg ?? 'tidak ada'}%`,
    `Tren kelembapan tanah: ${trend || 'data belum cukup'}`,
    `Penyiraman terakhir: ${history || 'belum ada catatan'}`,
    `Suhu udara: ${num(latest?.temperature_C) ?? '?'} C (batas maks ${cfg.temp_max} C)`,
    `Kelembapan udara: ${num(latest?.humidity_) ?? '?'}% (batas maks ${cfg.humidity_max}%)`,
    `Intensitas cahaya: ${num(latest?.light_lux) ?? '?'} lux`,
    ...(forecast ? [`Prakiraan cuaca 12 jam: ${forecast}`] : []),
    `Batas ideal tanah: kering < ${cfg.soil_dry_min}%, basah >= ${cfg.soil_wet_max}%`,
    `Kondisi pompa sebenarnya: ${pumpOn ? 'ON' : 'OFF'}; debit pompa: ${flow}`,
    `Kipas sirkulasi: ${fanLeft != null ? `ON, sisa ${fanLeft} menit` : 'OFF'}`,
    '',
    'ATURAN WAJIB (tidak boleh dilanggar):',
    `- Jika rata-rata tanah < ${cfg.soil_dry_min}% (kering) maka pump_action HARUS "ON".`,
    `- Jika rata-rata tanah >= ${cfg.soil_wet_max}% (basah) maka pump_action HARUS "OFF".`,
    '- Jika di antaranya, putuskan dari kebutuhan tanaman, tren, hasil penyiraman terakhir, suhu, cahaya, dan waktu.',
    `- duration_min antara 1 dan ${cfg.pump_max_auto_min}. Pilih durasi dari kenaikan kelembapan pada penyiraman sebelumnya bila ada.`,
    '- Kipas yang menyala mempercepat pengeringan tanah, jadi tanah bisa turun lebih cepat dari tren.',
    '- Jangan menyiram berlebihan. Jangan menebak data yang tidak diketahui; sebutkan bila itu memengaruhi saran.',
    'Format jawaban JSON:',
    '{"pump_action":"ON"|"OFF","duration_min":angka,"next_check_min":10..60,"urgency":"rendah"|"sedang"|"tinggi",',
    '"confidence":0..1,"reason":"alasan singkat 1 kalimat","summary":"kondisi air dan tanah 1-2 kalimat",',
    '"recommendations":["1-3 saran praktis soal penyiraman"]}',
  ].join('\n');
}

export const URGENCIES: Urgency[] = ['rendah', 'sedang', 'tinggi'];

/** Kunci agar halaman web dan data masuk tidak menjalankan keputusan bersamaan */
export async function acquireLock(db: Database, deviceId: string, name = 'lock'): Promise<boolean> {
  const id = Math.random().toString(36).slice(2);
  const res = await runTransaction(ref(db, aiPath(deviceId, name)), (cur) =>
    cur && Date.now() - cur.at < LOCK_MS ? undefined : { at: Date.now(), id }
  );
  return res.committed && res.snapshot.val()?.id === id;
}

/**
 * Jalankan decision making pompa.
 * - Hasil hanya dikirim ke pompa bila pump_mode === 'ai' saat keputusan selesai.
 * - force=false: dilewati bila belum waktunya menurut jadwal.
 * - Mengembalikan null bila dilewati atau keputusan lain sedang berjalan.
 */
export async function runPumpDecision(
  db: Database,
  deviceId: string,
  opts: { timeoutMs?: number; force?: boolean } = {}
): Promise<PumpDecision | null> {
  if (!(await acquireLock(db, deviceId))) return null;
  try {
    return await decide(db, deviceId, opts.timeoutMs ?? 20000, opts.force !== false);
  } finally {
    await remove(ref(db, aiPath(deviceId, 'lock'))).catch(() => undefined);
  }
}

async function decide(db: Database, deviceId: string, timeoutMs: number, force: boolean): Promise<PumpDecision | null> {
  const [cfgSnap, schedSnap, latest, trend, events, fanSnap] = await Promise.all([
    get(ref(db, cfgPath(deviceId))),
    get(ref(db, aiPath(deviceId, 'schedule'))),
    getLatestReading(db, deviceId),
    getTrend(db, deviceId, 31),
    getIrrigations(db, deviceId, 10),
    get(ref(db, `greenhouse_fan/${deviceKey(deviceId)}`)),
  ]);
  const now = Date.now();
  const cfg = withDefaults(cfgSnap.val());
  const fanLeft = fanMinutesLeft(normalizeFanState(fanSnap.val()), now);
  const mode: PumpMode = cfg.pump_mode;
  const strategy: AiStrategy = cfg.ai_strategy;
  const health = assessSoil(latest, cfg);
  if (!force && (mode !== 'ai' || !isDecisionDue(schedSnap.val() || {}, health, cfg, now))) return null;

  const avg = health.avg;
  const pumpOn: boolean = typeof latest?.relay_on === 'boolean' ? latest.relay_on : !!cfg.pump_on;
  const dataAgeMs = latest ? now - recordTimeMs(latest) : Infinity;
  const stale = dataAgeMs > STALE_DATA_MS;
  // Otomatis: tidak ada gunanya memutuskan tanpa data baru
  if (!force && (!latest || stale)) return null;
  const rule = ruleDecision(avg, pumpOn, cfg.soil_dry_min, cfg.soil_wet_max);
  const limits = {
    pump_max_auto_min: clamp(cfg.pump_max_auto_min, 1, 60, DEFAULT_LIMITS.pump_max_auto_min),
    pump_max_manual_min: clamp(cfg.pump_max_manual_min, 1, 120, DEFAULT_LIMITS.pump_max_manual_min),
    pump_cooldown_min: clamp(cfg.pump_cooldown_min, 0, 240, DEFAULT_LIMITS.pump_cooldown_min),
  };
  const guardCtx = { avg, pumpOn, dryMin: cfg.soil_dry_min, wetMax: cfg.soil_wet_max, limits, events, now };
  const ruleFinal = guardDecision(rule, guardCtx);

  let proposal: PumpProposal = rule;
  let source: PumpDecision['source'] = 'rule';
  let model: string | undefined;
  let confidence = 0;
  let summary = '';
  let recommendations: string[] = [];

  if (!latest) {
    summary = 'Belum ada data sensor, sehingga keputusan belum bisa dibuat.';
    recommendations = ['Pastikan ESP32 menyala dan terhubung ke internet.'];
  } else if (stale) {
    summary = 'Alat sedang tidak mengirim data, jadi AI tidak dipanggil dan pompa tidak diubah.';
    recommendations = ['Periksa daya dan koneksi internet alat.', 'Pastikan kondisi pompa langsung di lokasi.'];
  } else if (strategy === 'rule' && mode === 'ai') {
    summary = 'Mode otomatis sedang memakai aturan batas biasa sebagai pembanding AI.';
  } else {
    try {
      const changes = [1, 6, 24]
        .map((h) => soilChange(trend, avg, h, now))
        .filter((c): c is TrendChange => !!c);
      const forecast = await getForecastText(cfg.latitude, cfg.longitude);
      const { model: usedModel, json } = await askOpenRouter(
        buildPrompt({ latest, cfg, health, pumpOn, changes, events, forecast, fanLeft, now }),
        timeoutMs
      );
      const action = String(json.pump_action).toUpperCase();
      if (action !== 'ON' && action !== 'OFF') throw new Error('Jawaban AI tanpa ON/OFF');
      proposal = {
        action,
        duration_min: json.duration_min,
        next_check_min: json.next_check_min,
        urgency: URGENCIES.includes(json.urgency) ? json.urgency : undefined,
        reason: String(json.reason || rule.reason).slice(0, 400),
      };
      source = 'ai';
      model = usedModel;
      confidence = clamp(json.confidence, 0, 1, 0.5);
      summary = String(json.summary || '').slice(0, 800);
      recommendations = Array.isArray(json.recommendations)
        ? json.recommendations.map((s: unknown) => String(s).slice(0, 300)).slice(0, 5)
        : [];
    } catch (err: any) {
      const why = err?.name === 'AbortError' ? 'waktu tunggu habis' : err?.message || 'error';
      proposal = { ...rule, reason: `${rule.reason} (AI tidak tersedia: ${why})` };
      summary = 'Keputusan memakai aturan batas ideal karena layanan AI gratis sedang tidak tersedia.';
    }
  }

  const guarded = guardDecision(proposal, guardCtx);
  if (guarded.guard) source = 'safety';
  if (!latest) {
    guarded.reason = 'Belum ada data sensor dari perangkat ini.';
    source = 'rule';
  } else if (stale) {
    guarded.action = pumpOn ? 'ON' : 'OFF';
    guarded.duration_min = 0;
    guarded.reason = `Data sensor sudah ${Math.round(dataAgeMs / MIN)} menit tidak diperbarui, pompa tidak diubah.`;
    source = 'rule';
  }

  // Alat dikendalikan lokal (relay ON tanpa perintah web): jangan ditimpa
  let applied = false;
  if (mode === 'ai' && latest && !stale) {
    const synced = latest.config_version === cfg.version;
    const res = await mutateConfig(db, deviceId, (cur) => {
      // User bisa berpindah ke Manual selama AI berpikir
      if (cur.pump_mode !== 'ai') return null;
      if (guarded.action === 'OFF') return cur.pump_on ? pumpOffPatch(cur) : null;
      if (cur.pump_on || (pumpOn && synced)) return null;
      return pumpOnPatch(cur, guarded.duration_min);
    });
    applied = res.changed;
  }

  const createdAt = Date.now();
  const result: PumpDecision = clean({
    action: guarded.action,
    applied,
    source,
    strategy,
    model,
    confidence: round2(confidence),
    duration_min: guarded.duration_min,
    next_check_min: guarded.next_check_min,
    urgency: guarded.urgency,
    reason: fmtDecimalsInText(guarded.reason),
    summary: fmtDecimalsInText(summary),
    recommendations: recommendations.map(fmtDecimalsInText),
    alerts: buildAlerts({
      reading: latest,
      cfg,
      health,
      dataAgeMs,
      ineffective: irrigationIneffective(events, avg, now),
    }),
    rule_action: ruleFinal.action,
    inputs: {
      soil_avg: avg,
      soil_raw_avg: health.rawAvg,
      soil: [1, 2, 3, 4, 5].map((i) => num(latest?.[`soil_moisture_${i}`]) ?? null),
      sensors_ok: health.okCount,
      sensors_total: health.sensors.length,
      temperature_C: num(latest?.temperature_C),
      humidity_: num(latest?.humidity_),
      light_lux: num(latest?.light_lux),
      pump_on_before: pumpOn,
      fan_on: fanLeft != null,
      data_age_s: isFinite(dataAgeMs) ? Math.round(dataAgeMs / 1000) : undefined,
    },
    mode,
    created_at: new Date(createdAt).toISOString(),
  });

  const writes: Promise<unknown>[] = [
    set(ref(db, aiPath(deviceId, 'latest')), result),
    Promise.resolve(push(ref(db, aiPath(deviceId, 'log')), result)),
  ];
  if (mode === 'ai' && !stale) {
    writes.push(
      set(ref(db, aiPath(deviceId, 'schedule')), {
        last_at: createdAt,
        next_at: createdAt + guarded.next_check_min * MIN,
      })
    );
    const entry: EvalEntry = { t: createdAt, s: strategy, src: source, a: result.action, r: ruleFinal.action };
    writes.push(Promise.resolve(push(ref(db, aiPath(deviceId, 'eval')), entry)));
  }
  await Promise.all(writes);
  return result;
}

/** Minta keputusan dijalankan pada kesempatan berikutnya (mis. setelah mode atau pengaturan berubah) */
export function requestDecisionSoon(db: Database, deviceId: string): Promise<void> {
  return remove(ref(db, aiPath(deviceId, 'schedule')));
}
