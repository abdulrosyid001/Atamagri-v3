// Server-only: AI kipas greenhouse. Kipas masih simulasi di website, jadi perintahnya
// tidak dikirim ke ESP32; status disimpan di greenhouse_fan/{device}.
if (typeof window !== 'undefined') {
  throw new Error('lib/gh-fan-ai hanya boleh dipakai di server (API route)');
}
import type { Database } from 'firebase/database';
import { ref, get, set, push, remove, query, limitToLast, runTransaction } from 'firebase/database';
import {
  URGENCIES,
  acquireLock,
  aiPath,
  askOpenRouter,
  clean,
  deviceKey,
  fmtDecimalsInText,
  getIrrigations,
  getLatestReading,
  getTrend,
  listOf,
  recordTimeMs,
  withDefaults,
} from './gh-pump-ai';
import { AiStrategy, MIN_CHECK_MIN, STALE_DATA_MS, Urgency, assessSoil, clamp, num, round2 } from './gh-pump-logic';
import {
  FAN_DEFAULTS,
  FanAction,
  FanMode,
  FanProposal,
  FanRun,
  FanState,
  fanMinutesLeft,
  fanRunning,
  guardFanDecision,
  normalizeFanState,
  ruleFanDecision,
} from './gh-fan-logic';
import { getForecastText } from './gh-weather';

export interface FanDecision {
  action: FanAction;
  applied: boolean;
  source: 'ai' | 'rule' | 'safety';
  strategy?: AiStrategy;
  model?: string;
  confidence: number;
  duration_min?: number;
  next_check_min?: number;
  urgency?: Urgency;
  reason: string;
  summary: string;
  recommendations: string[];
  inputs: {
    temperature_C?: number;
    humidity_?: number;
    light_lux?: number;
    soil_avg?: number;
    fan_on_before?: boolean;
    pump_on?: boolean;
    data_age_s?: number;
  };
  mode: FanMode;
  created_at: string;
}

const MIN = 60 * 1000;
const fanPath = (id: string) => `greenhouse_fan/${deviceKey(id)}`;

const FAN_SYSTEM =
  'Kamu adalah sistem pengatur kipas sirkulasi greenhouse untuk petani Indonesia. ' +
  'Jawab HANYA dengan satu objek JSON valid tanpa teks lain, dalam Bahasa Indonesia yang sederhana.';

export function fanLimits(cfg: any) {
  return {
    fan_max_auto_min: Math.round(clamp(cfg?.fan_max_auto_min, 1, 120, FAN_DEFAULTS.fan_max_auto_min)),
    fan_max_manual_min: Math.round(clamp(cfg?.fan_max_manual_min, 1, 240, FAN_DEFAULTS.fan_max_manual_min)),
  };
}

export function getFanLog(db: Database, deviceId: string, n = 15): Promise<FanDecision[]> {
  return listOf<FanDecision>(query(ref(db, aiPath(deviceId, 'fan_log')), limitToLast(n))).then((r) => r.reverse());
}

export function getFanRuns(db: Database, deviceId: string, n = 10): Promise<FanRun[]> {
  return listOf<FanRun>(query(ref(db, aiPath(deviceId, 'fan_runs')), limitToLast(n))).then((r) => r.reverse());
}

/**
 * Ubah status kipas secara atomik. `fn` mengembalikan status baru, atau null bila tidak ada perubahan.
 * Saat kipas berpindah dari menyala ke mati, satu catatan nyala dicatat.
 */
export async function mutateFan(
  db: Database,
  deviceId: string,
  fn: (cur: FanState) => Partial<FanState> | null,
  tempNow?: number
): Promise<{ changed: boolean; state: FanState }> {
  let changed = false;
  let before: FanState | null = null;
  const res = await runTransaction(ref(db, fanPath(deviceId)), (raw) => {
    const cur = normalizeFanState(raw);
    const patch = fn(cur);
    changed = !!patch;
    before = cur;
    if (!patch) return raw;
    return clean({ ...cur, ...patch, updated_at: new Date().toISOString() });
  });
  const state = normalizeFanState(res.snapshot.val());
  const prev = before as FanState | null;
  if (changed && res.committed && prev?.on && !state.on && prev.since) {
    const end = prev.until && prev.until < Date.now() ? prev.until : Date.now();
    const run: FanRun = {
      start: prev.since,
      end,
      minutes: round2(Math.max(0, end - prev.since) / MIN),
      temp_before: prev.temp_since ?? undefined,
      temp_after: tempNow,
      by: prev.by || 'manual',
    };
    await push(ref(db, aiPath(deviceId, 'fan_runs')), clean(run));
  }
  return { changed: changed && res.committed, state };
}

export function fanOnPatch(minutes: number, by: string, temp: number | undefined, cur: FanState, now = Date.now()) {
  const keep = fanRunning(cur, now);
  return {
    on: true,
    until: now + minutes * MIN,
    since: keep ? cur.since : now,
    temp_since: keep ? cur.temp_since ?? null : temp ?? null,
    by: keep ? cur.by : by,
  };
}

export const fanOffPatch = () => ({ on: false, until: null, since: null, temp_since: null, by: null });

/** Status kipas; kipas yang batas waktunya habis dimatikan dan dicatat */
export async function getFanState(db: Database, deviceId: string, tempNow?: number): Promise<FanState> {
  const state = normalizeFanState((await get(ref(db, fanPath(deviceId)))).val());
  if (state.on && state.until && Date.now() >= state.until) {
    return (
      await mutateFan(db, deviceId, (cur) => (cur.on && cur.until && Date.now() >= cur.until ? fanOffPatch() : null), tempNow)
    ).state;
  }
  return state;
}

export async function isFanDecisionDue(db: Database, deviceId: string, record: any, cfg: any): Promise<boolean> {
  const state = await getFanState(db, deviceId, num(record?.temperature_C));
  if (state.mode !== 'ai') return false;
  const sched = (await get(ref(db, aiPath(deviceId, 'fan_schedule')))).val() || {};
  const now = Date.now();
  if (!sched.next_at || now >= sched.next_at) return true;
  // Udara memanas lebih cepat dari perkiraan AI: jangan menunggu jadwal panjang
  const temp = num(record?.temperature_C);
  const hum = num(record?.humidity_);
  const over = (temp != null && temp > cfg.temp_max) || (hum != null && hum > cfg.humidity_max);
  return over && !fanRunning(state, now) && now - (sched.last_at || 0) >= MIN_CHECK_MIN * MIN;
}

function change(points: { t: number; v?: number }[], nowV: number | undefined, hours: number, now: number): string | undefined {
  if (nowV == null) return undefined;
  const target = now - hours * 60 * MIN;
  let best: { t: number; v?: number } | undefined;
  for (const p of points) {
    if (p.v == null || Math.abs(p.t - target) > Math.max(hours * 15 * MIN, 15 * MIN)) continue;
    if (!best || Math.abs(p.t - target) < Math.abs(best.t - target)) best = p;
  }
  if (!best) return undefined;
  const d = round2(nowV - (best.v as number));
  return `${hours} jam: ${best.v} -> ${nowV} (${d > 0 ? '+' : ''}${d})`;
}

function buildFanPrompt(c: {
  latest: any;
  cfg: any;
  fan: FanState;
  pumpOn: boolean;
  soilAvg?: number;
  lastIrrigationMin?: number;
  pumpPlan?: string;
  tempTrend: string;
  humTrend: string;
  forecast?: string;
  maxAuto: number;
  now: number;
}): string {
  const { latest, cfg, fan, now } = c;
  const wib = new Date(now + 7 * 3600 * 1000).toISOString().slice(11, 16);
  const left = fanMinutesLeft(fan, now);
  return [
    `Waktu sekarang (WIB): ${wib}`,
    `Tanaman: ${cfg.crop_type || 'tidak diketahui'}; fase: ${cfg.growth_stage || 'tidak diketahui'}; media tanam: ${cfg.growing_medium || 'tidak diketahui'}`,
    `Suhu udara: ${num(latest?.temperature_C) ?? '?'} C (batas maks ${cfg.temp_max} C)`,
    `Kelembapan udara: ${num(latest?.humidity_) ?? '?'}% (batas maks ${cfg.humidity_max}%)`,
    `Intensitas cahaya: ${num(latest?.light_lux) ?? '?'} lux`,
    `Tren suhu: ${c.tempTrend || 'data belum cukup'}`,
    `Tren kelembapan udara: ${c.humTrend || 'data belum cukup'}`,
    ...(c.forecast ? [`Prakiraan cuaca 12 jam: ${c.forecast}`] : []),
    `Kipas sekarang: ${left != null ? `ON, sisa ${left} menit` : 'OFF'}`,
    `Pompa sekarang: ${c.pumpOn ? 'ON' : 'OFF'}; penyiraman terakhir: ${
      c.lastIrrigationMin != null ? `${c.lastIrrigationMin} menit lalu` : 'belum ada catatan'
    }; keputusan AI pompa terakhir: ${c.pumpPlan || 'belum ada'}`,
    `Kelembapan tanah rata-rata: ${c.soilAvg ?? '?'}% (batas kering ${cfg.soil_dry_min}%, basah ${cfg.soil_wet_max}%)`,
    '',
    'ATURAN WAJIB (tidak boleh dilanggar):',
    `- Jika suhu > ${cfg.temp_max} C atau kelembapan udara > ${cfg.humidity_max}% maka fan_action HARUS "ON".`,
    '- Jika di bawah batas, putuskan dari tren, cahaya, waktu, dan kondisi pompa.',
    `- duration_min antara 1 dan ${c.maxAuto}.`,
    'PERTIMBANGAN BERSAMA POMPA:',
    '- Kipas mempercepat penguapan. Bila tanah mendekati batas kering dan udara tidak panas, jangan nyalakan kipas lama.',
    '- Setelah penyiraman kelembapan udara naik. Kipas singkat membantu mencegah jamur bila udara lembap.',
    '- Jangan menebak data yang tidak diketahui.',
    'Format jawaban JSON:',
    '{"fan_action":"ON"|"OFF","duration_min":angka,"next_check_min":10..60,"urgency":"rendah"|"sedang"|"tinggi",',
    '"confidence":0..1,"reason":"alasan singkat 1 kalimat","summary":"kondisi udara greenhouse 1-2 kalimat",',
    '"recommendations":["1-3 saran praktis soal suhu dan sirkulasi udara"]}',
  ].join('\n');
}

/**
 * Jalankan keputusan kipas. Hasil hanya diterapkan bila mode kipas 'ai'.
 * force=false: dilewati bila belum waktunya. Mengembalikan null bila dilewati atau sedang berjalan.
 */
export async function runFanDecision(
  db: Database,
  deviceId: string,
  opts: { timeoutMs?: number; force?: boolean } = {}
): Promise<FanDecision | null> {
  if (!(await acquireLock(db, deviceId, 'fan_lock'))) return null;
  try {
    return await decideFan(db, deviceId, opts.timeoutMs ?? 20000, opts.force !== false);
  } finally {
    await remove(ref(db, aiPath(deviceId, 'fan_lock'))).catch(() => undefined);
  }
}

async function decideFan(db: Database, deviceId: string, timeoutMs: number, force: boolean): Promise<FanDecision | null> {
  const [cfgSnap, schedSnap, latest, trend, events, pumpSnap] = await Promise.all([
    get(ref(db, `greenhouse_config/${deviceKey(deviceId)}`)),
    get(ref(db, aiPath(deviceId, 'fan_schedule'))),
    getLatestReading(db, deviceId),
    getTrend(db, deviceId, 7),
    getIrrigations(db, deviceId, 5),
    get(ref(db, aiPath(deviceId, 'latest'))),
  ]);
  const now = Date.now();
  const cfg = withDefaults(cfgSnap.val());
  const limits = fanLimits(cfg);
  const temp = num(latest?.temperature_C);
  const hum = num(latest?.humidity_);
  const fan = await getFanState(db, deviceId, temp);
  const mode = fan.mode;
  const strategy: AiStrategy = cfg.ai_strategy;
  const sched = schedSnap.val() || {};
  if (!force && (mode !== 'ai' || (sched.next_at && now < sched.next_at))) return null;

  const fanOn = fanRunning(fan, now);
  const dataAgeMs = latest ? now - recordTimeMs(latest) : Infinity;
  const stale = dataAgeMs > STALE_DATA_MS;
  if (!force && (!latest || stale)) return null;
  const soilAvg = assessSoil(latest, cfg).avg;
  const pumpOn: boolean = typeof latest?.relay_on === 'boolean' ? latest.relay_on : !!cfg.pump_on;
  const rule = ruleFanDecision(temp, hum, fanOn, cfg.temp_max, cfg.humidity_max);
  const guardCtx = { temp, hum, tempMax: cfg.temp_max, humMax: cfg.humidity_max, maxAutoMin: limits.fan_max_auto_min };

  let proposal: FanProposal = rule;
  let source: FanDecision['source'] = 'rule';
  let model: string | undefined;
  let confidence = 0;
  let summary = '';
  let recommendations: string[] = [];

  if (!latest) {
    summary = 'Belum ada data sensor, sehingga keputusan belum bisa dibuat.';
  } else if (stale) {
    summary = 'Alat sedang tidak mengirim data, jadi kipas tidak diubah.';
  } else if (strategy === 'rule' && mode === 'ai') {
    summary = 'Kipas diatur dengan aturan batas suhu dan kelembapan.';
  } else {
    try {
      const pts = trend.map((p) => ({ t: p.t, T: p.T, H: p.H }));
      const tempTrend = [1, 6].map((h) => change(pts.map((p) => ({ t: p.t, v: p.T })), temp, h, now)).filter(Boolean).join('; ');
      const humTrend = [1, 6].map((h) => change(pts.map((p) => ({ t: p.t, v: p.H })), hum, h, now)).filter(Boolean).join('; ');
      const lastEnd = events.reduce((m, e) => Math.max(m, e.end), 0);
      const pumpLatest = pumpSnap.val();
      const forecast = await getForecastText(cfg.latitude, cfg.longitude);
      const { model: usedModel, json } = await askOpenRouter(
        buildFanPrompt({
          latest,
          cfg,
          fan,
          pumpOn,
          soilAvg,
          lastIrrigationMin: lastEnd ? Math.round((now - lastEnd) / MIN) : undefined,
          pumpPlan: pumpLatest ? `${pumpLatest.action}${pumpLatest.reason ? ` (${pumpLatest.reason})` : ''}` : undefined,
          tempTrend,
          humTrend,
          forecast,
          maxAuto: limits.fan_max_auto_min,
          now,
        }),
        timeoutMs,
        FAN_SYSTEM
      );
      const action = String(json.fan_action).toUpperCase();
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
      summary = String(json.summary || '').slice(0, 600);
      recommendations = Array.isArray(json.recommendations)
        ? json.recommendations.map((s: unknown) => String(s).slice(0, 300)).slice(0, 4)
        : [];
    } catch (err: any) {
      const why = err?.name === 'AbortError' ? 'waktu tunggu habis' : err?.message || 'error';
      proposal = { ...rule, reason: `${rule.reason} (AI tidak tersedia: ${why})` };
      summary = 'Keputusan memakai aturan batas karena layanan AI sedang tidak tersedia.';
    }
  }

  const guarded = guardFanDecision(proposal, guardCtx);
  if (guarded.guard) source = 'safety';
  if (!latest) {
    guarded.reason = 'Belum ada data sensor dari perangkat ini.';
    source = 'rule';
  } else if (stale) {
    guarded.action = fanOn ? 'ON' : 'OFF';
    guarded.duration_min = 0;
    guarded.reason = `Data sensor sudah ${Math.round(dataAgeMs / MIN)} menit tidak diperbarui, kipas tidak diubah.`;
    source = 'rule';
  }

  let applied = false;
  if (mode === 'ai' && latest && !stale) {
    const by = strategy === 'rule' ? 'rule' : 'llm';
    const res = await mutateFan(
      db,
      deviceId,
      (cur) => {
        if (cur.mode !== 'ai') return null;
        if (guarded.action === 'OFF') return fanRunning(cur, Date.now()) ? fanOffPatch() : null;
        return fanOnPatch(guarded.duration_min, by, temp, cur);
      },
      temp
    );
    // Perpanjangan waktu kipas yang sudah menyala tidak dihitung sebagai perubahan
    applied = res.changed && !(fanOn && guarded.action === 'ON');
  }

  const createdAt = Date.now();
  const result: FanDecision = clean({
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
    inputs: {
      temperature_C: temp,
      humidity_: hum,
      light_lux: num(latest?.light_lux),
      soil_avg: soilAvg,
      fan_on_before: fanOn,
      pump_on: pumpOn,
      data_age_s: isFinite(dataAgeMs) ? Math.round(dataAgeMs / 1000) : undefined,
    },
    mode,
    created_at: new Date(createdAt).toISOString(),
  });

  const writes: Promise<unknown>[] = [
    set(ref(db, aiPath(deviceId, 'fan_latest')), result),
    Promise.resolve(push(ref(db, aiPath(deviceId, 'fan_log')), result)),
  ];
  if (mode === 'ai' && !stale) {
    writes.push(
      set(ref(db, aiPath(deviceId, 'fan_schedule')), {
        last_at: createdAt,
        next_at: createdAt + guarded.next_check_min * MIN,
      })
    );
  }
  await Promise.all(writes);
  return result;
}

export function requestFanDecisionSoon(db: Database, deviceId: string): Promise<void> {
  return remove(ref(db, aiPath(deviceId, 'fan_schedule')));
}
