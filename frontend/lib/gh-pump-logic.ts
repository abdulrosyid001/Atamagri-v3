// Logika murni pompa greenhouse: tanpa Firebase, jaringan, atau secret.
// Aman dipakai di browser maupun server, dan bisa diuji langsung.

export type PumpMode = 'local' | 'manual' | 'ai';
export type PumpAction = 'ON' | 'OFF';
export type Urgency = 'rendah' | 'sedang' | 'tinggi';
/** Penentu keputusan saat mode otomatis: model AI atau aturan batas biasa (pembanding) */
export type AiStrategy = 'llm' | 'rule';

export interface PumpLimits {
  /** Lama menyala maksimal per siklus di mode otomatis (menit) */
  pump_max_auto_min: number;
  /** Lama menyala maksimal di mode manual (menit) */
  pump_max_manual_min: number;
  /** Jeda minimal sebelum mode otomatis boleh menyalakan pompa lagi (menit) */
  pump_cooldown_min: number;
}

export const DEFAULT_LIMITS: PumpLimits = {
  pump_max_auto_min: 5,
  pump_max_manual_min: 15,
  pump_cooldown_min: 15,
};

export const GROWTH_STAGES = ['semai', 'vegetatif', 'berbunga', 'berbuah', 'panen'] as const;

export const MIN_CHECK_MIN = 10;
export const MAX_CHECK_MIN = 60;
/** Data sensor lebih tua dari ini dianggap basi, pompa tidak diubah */
export const STALE_DATA_MS = 5 * 60 * 1000;
export const TREND_BUCKET_MS = 10 * 60 * 1000;

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

export function round2(v: number): number {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

export function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? round2(v) : undefined;
}

export function clamp(v: unknown, min: number, max: number, fallback: number): number {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback;
}

// --- Kesehatan sensor tanah -------------------------------------------------

export interface SoilSensorHealth {
  index: number;
  label: string;
  pct?: number;
  adc?: number;
  ok: boolean;
  problem?: string;
}

export interface SoilHealth {
  sensors: SoilSensorHealth[];
  okCount: number;
  /** Rata-rata hanya dari sensor sehat */
  avg?: number;
  /** Rata-rata mentah dari alat, termasuk sensor bermasalah */
  rawAvg?: number;
}

/** Toleransi pembacaan di luar rentang kalibrasi sebelum sensor dianggap bermasalah */
const CAL_TOLERANCE = 0.15;
const MIN_CAL_SPAN = 200;

function soilProblem(adc: number | undefined, dry: number, wet: number): string | undefined {
  if (adc == null) return undefined;
  if (adc >= 4090) return 'nilai mentah mentok di batas atas, kemungkinan sensor tidak terhubung';
  if (adc <= 5) return 'nilai mentah mentok di nol, kemungkinan kabel sensor bermasalah';
  const span = Math.abs(dry - wet);
  if (span < MIN_CAL_SPAN) return 'titik kalibrasi kering dan basah terlalu berdekatan';
  const tol = span * CAL_TOLERANCE;
  const lo = Math.min(dry, wet) - tol;
  const hi = Math.max(dry, wet) + tol;
  if (adc < lo || adc > hi) {
    return `nilai mentah ${Math.round(adc)} di luar kalibrasi (${Math.min(dry, wet)}-${Math.max(dry, wet)}), perlu kalibrasi ulang`;
  }
  return undefined;
}

export function assessSoil(reading: any, cfg: any): SoilHealth {
  const sensors: SoilSensorHealth[] = [];
  for (let i = 1; i <= 5; i++) {
    const pct = num(reading?.[`soil_moisture_${i}`]);
    if (pct == null) continue;
    const adc = num(reading?.[`soil_adc_${i}`]);
    const problem = soilProblem(adc, Number(cfg?.[`dry_${i}`] ?? 3200), Number(cfg?.[`wet_${i}`] ?? 1200));
    sensors.push({ index: i, label: cfg?.[`label_${i}`] || `Sensor ${i}`, pct, adc, ok: !problem, problem });
  }
  const mean = (a: number[]) => (a.length ? round2(a.reduce((x, y) => x + y, 0) / a.length) : undefined);
  const good = sensors.filter((s) => s.ok);
  const rawAvg = num(reading?.soil_moisture) ?? mean(sensors.map((s) => s.pct as number));
  return {
    sensors,
    okCount: good.length,
    // Alat lama yang hanya mengirim rata-rata tetap didukung
    avg: sensors.length ? mean(good.map((s) => s.pct as number)) : rawAvg,
    rawAvg,
  };
}

// --- Tren -------------------------------------------------------------------

export interface TrendPoint {
  t: number;
  /** Rata-rata tanah dari sensor sehat */
  s?: number;
  T?: number;
  H?: number;
  L?: number;
  /** Pengendali pompa saat itu */
  m?: string;
}

export interface TrendChange {
  hours: number;
  from: number;
  to: number;
  delta: number;
}

/** Perubahan kelembapan dibanding N jam lalu; undefined bila data lama belum cukup */
export function soilChange(points: TrendPoint[], nowAvg: number | undefined, hours: number, now: number): TrendChange | undefined {
  if (nowAvg == null) return undefined;
  const target = now - hours * HOUR;
  const tolerance = Math.max(hours * HOUR * 0.25, 15 * MIN);
  let best: TrendPoint | undefined;
  for (const p of points) {
    if (p.s == null || Math.abs(p.t - target) > tolerance) continue;
    if (!best || Math.abs(p.t - target) < Math.abs(best.t - target)) best = p;
  }
  if (!best) return undefined;
  return { hours, from: best.s as number, to: nowAvg, delta: round2(nowAvg - (best.s as number)) };
}

// --- Riwayat penyiraman -----------------------------------------------------

export interface IrrigationEvent {
  start: number;
  end: number;
  minutes: number;
  soil_before?: number;
  soil_after?: number;
  by: string;
  /** Alat sempat offline, jadi durasinya perkiraan */
  uncertain?: boolean;
}

/** True bila 3 penyiraman terakhir (6 jam) tidak menaikkan kelembapan sama sekali */
export function irrigationIneffective(events: IrrigationEvent[], avg: number | undefined, now: number): boolean {
  if (avg == null) return false;
  const recent = events
    .filter((e) => now - e.end <= 6 * HOUR && e.minutes >= 1 && e.soil_before != null)
    .sort((a, b) => b.end - a.end)
    .slice(0, 3);
  if (recent.length < 3) return false;
  return avg - (recent[2].soil_before as number) < 1;
}

// --- Keputusan --------------------------------------------------------------

export interface PumpProposal {
  action: PumpAction;
  duration_min?: number;
  next_check_min?: number;
  urgency?: Urgency;
  reason: string;
}

/** Aturan batas biasa: cadangan saat AI gagal dan pembanding untuk evaluasi */
export function ruleDecision(avg: number | undefined, pumpOn: boolean, dryMin: number, wetMax: number): PumpProposal {
  if (avg == null) {
    return { action: 'OFF', reason: 'Data kelembapan tanah yang layak belum tersedia.' };
  }
  if (avg < dryMin) {
    return { action: 'ON', urgency: 'tinggi', reason: `Rata-rata tanah ${avg}% di bawah batas kering ${dryMin}%.` };
  }
  if (avg >= wetMax) {
    return { action: 'OFF', urgency: 'rendah', reason: `Rata-rata tanah ${avg}% sudah mencapai batas basah ${wetMax}%.` };
  }
  return {
    action: pumpOn ? 'ON' : 'OFF',
    urgency: 'rendah',
    reason: `Rata-rata tanah ${avg}% di rentang ideal ${dryMin}-${wetMax}%, status pompa dipertahankan.`,
  };
}

export interface GuardContext {
  avg?: number;
  /** Kondisi pompa sebenarnya */
  pumpOn: boolean;
  dryMin: number;
  wetMax: number;
  limits: PumpLimits;
  events: IrrigationEvent[];
  now: number;
}

export interface GuardedDecision {
  action: PumpAction;
  duration_min: number;
  next_check_min: number;
  urgency: Urgency;
  reason: string;
  /** Terisi bila pengaman mengubah usulan */
  guard?: 'sensor' | 'wet' | 'dry' | 'cooldown' | 'ineffective';
}

/** Pengaman: hasil akhirnya selalu mematuhi batas ini, apa pun usulan AI */
export function guardDecision(p: PumpProposal, c: GuardContext): GuardedDecision {
  const maxMin = c.limits.pump_max_auto_min;
  const out: GuardedDecision = {
    action: p.action,
    duration_min: Math.round(clamp(p.duration_min, 1, maxMin, maxMin)),
    next_check_min: Math.round(clamp(p.next_check_min, MIN_CHECK_MIN, MAX_CHECK_MIN, MIN_CHECK_MIN)),
    urgency: p.urgency || 'sedang',
    reason: p.reason,
  };
  const off = (guard: GuardedDecision['guard'], urgency: Urgency, reason: string): GuardedDecision => ({
    ...out,
    action: 'OFF',
    duration_min: 0,
    urgency,
    reason,
    guard,
  });

  if (c.avg == null) {
    return off('sensor', 'tinggi', 'Pengaman aktif: tidak ada sensor tanah yang layak dipakai, pompa otomatis dimatikan.');
  }
  if (c.avg >= c.wetMax) {
    return out.action === 'ON'
      ? off('wet', 'rendah', `Pengaman aktif: tanah ${c.avg}% sudah mencapai batas basah ${c.wetMax}%, pompa wajib mati.`)
      : { ...out, duration_min: 0 };
  }
  if (c.avg < c.dryMin && out.action === 'OFF') {
    out.action = 'ON';
    out.duration_min = maxMin;
    out.urgency = 'tinggi';
    out.guard = 'dry';
    out.reason = `Pengaman aktif: tanah ${c.avg}% di bawah batas kering ${c.dryMin}%, perlu disiram.`;
  }
  if (out.action === 'ON' && !c.pumpOn) {
    if (irrigationIneffective(c.events, c.avg, c.now)) {
      return off(
        'ineffective',
        'tinggi',
        'Pengaman aktif: 3 penyiraman terakhir tidak menaikkan kelembapan. Periksa pompa, selang, dan sensor sebelum menyiram lagi.'
      );
    }
    const lastEnd = c.events.reduce((m, e) => Math.max(m, e.end), 0);
    const waitMs = lastEnd + c.limits.pump_cooldown_min * MIN - c.now;
    if (waitMs > 0) {
      const wait = Math.ceil(waitMs / MIN);
      return {
        ...off('cooldown', out.urgency, `Air masih dibiarkan meresap, penyiraman berikutnya paling cepat ${wait} menit lagi.`),
        next_check_min: Math.min(Math.max(wait, 1), MAX_CHECK_MIN),
      };
    }
  }
  if (out.action === 'OFF') out.duration_min = 0;
  return out;
}

// --- Peringatan -------------------------------------------------------------

export interface GhAlert {
  level: 'info' | 'warning' | 'critical';
  code: string;
  text: string;
}

export function buildAlerts(c: {
  reading: any;
  cfg: any;
  health: SoilHealth;
  dataAgeMs: number;
  ineffective?: boolean;
}): GhAlert[] {
  const { reading, cfg, health, dataAgeMs } = c;
  const out: GhAlert[] = [];
  if (!reading) return [{ level: 'warning', code: 'no_data', text: 'Belum ada data dari alat ini.' }];
  if (dataAgeMs > STALE_DATA_MS) {
    const m = Math.round(dataAgeMs / MIN);
    const age = m >= 120 ? `${Math.round(m / 60)} jam` : `${m} menit`;
    out.push({
      level: reading.relay_on ? 'critical' : 'warning',
      code: 'offline',
      text: reading.relay_on
        ? `Alat tidak mengirim data selama ${age} dan laporan terakhirnya pompa menyala. Periksa pompa langsung di lokasi.`
        : `Alat tidak mengirim data selama ${age}. Perintah pompa belum bisa diterapkan.`,
    });
  }
  for (const s of health.sensors) {
    if (!s.ok) out.push({ level: health.okCount ? 'warning' : 'critical', code: `soil_${s.index}`, text: `${s.label}: ${s.problem}.` });
  }
  if (health.sensors.length && !health.okCount) {
    out.push({ level: 'critical', code: 'soil_all', text: 'Semua sensor tanah bermasalah, jadi penyiraman otomatis dihentikan.' });
  }
  if (c.ineffective) {
    out.push({ level: 'critical', code: 'ineffective', text: 'Penyiraman tidak menaikkan kelembapan tanah. Periksa pompa, selang, dan sensor.' });
  }
  const temp = num(reading.temperature_C);
  const hum = num(reading.humidity_);
  if (temp == null) out.push({ level: 'warning', code: 'dht', text: 'Suhu dan kelembapan udara tidak terbaca.' });
  else if (cfg?.temp_max != null && temp > cfg.temp_max) {
    out.push({ level: 'warning', code: 'temp', text: `Suhu ${temp}°C melebihi batas ${cfg.temp_max}°C.` });
  }
  if (hum != null && cfg?.humidity_max != null && hum > cfg.humidity_max) {
    out.push({ level: 'info', code: 'humidity', text: `Kelembapan udara ${hum}% melebihi batas ${cfg.humidity_max}%.` });
  }
  return out;
}

// --- Evaluasi AI vs aturan --------------------------------------------------

export interface EvalEntry {
  t: number;
  /** strategi */
  s: AiStrategy;
  /** sumber akhir: ai | rule | safety */
  src: string;
  a: PumpAction;
  /** keputusan aturan biasa pada kondisi yang sama */
  r: PumpAction;
}

export interface EvalRow {
  by: string;
  hours: number;
  ideal_pct?: number;
  irrigations: number;
  minutes: number;
  liters?: number;
  decisions: number;
  safety: number;
  fallback: number;
  differs: number;
}

export function summarizeEvaluation(
  trend: TrendPoint[],
  events: IrrigationEvent[],
  evals: EvalEntry[],
  cfg: { soil_dry_min: number; soil_wet_max: number; pump_flow_lpm?: number }
): EvalRow[] {
  return ['llm', 'rule', 'manual', 'local']
    .map((by) => {
      const pts = trend.filter((p) => p.m === by && p.s != null);
      const ev = events.filter((e) => e.by === by);
      const de = evals.filter((e) => e.s === by);
      const minutes = round2(ev.reduce((a, e) => a + e.minutes, 0));
      const ideal = pts.filter((p) => (p.s as number) >= cfg.soil_dry_min && (p.s as number) < cfg.soil_wet_max).length;
      return {
        by,
        hours: round2((pts.length * TREND_BUCKET_MS) / HOUR),
        ideal_pct: pts.length ? Math.round((ideal / pts.length) * 100) : undefined,
        irrigations: ev.length,
        minutes,
        liters: cfg.pump_flow_lpm ? round2(minutes * cfg.pump_flow_lpm) : undefined,
        decisions: de.length,
        safety: de.filter((e) => e.src === 'safety').length,
        fallback: by === 'llm' ? de.filter((e) => e.src === 'rule').length : 0,
        differs: de.filter((e) => e.a !== e.r).length,
      };
    })
    .filter((r) => r.hours > 0 || r.irrigations > 0 || r.decisions > 0);
}
