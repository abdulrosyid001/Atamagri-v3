// ATAMAGRI-GH: tipe data, ambang batas, dan data simulasi untuk monitoring green house.
//
// Perangkat green house mengirim data ke endpoint yang sama dengan stasiun cuaca
// (POST /api/iot/sensor-data) sehingga tersimpan di /sensor_data. Field yang dipakai:
//
//   device_id               "GH-001"  (awalan "GH-" menandai perangkat green house)
//   device_type             "greenhouse" (opsional)
//   timestamp               "2026-11-30 10:15:00"
//   temperature_C           DHT22 Gravity - suhu udara (°C)
//   humidity_ / humidity_%  DHT22 Gravity - kelembapan udara (%)
//   light_lux               BH1750 - intensitas cahaya (lux)
//   soil_moisture_pct       Sensor kelembapan tanah (%)
//   ina3221_ch{1..3}_voltage_V / ina3221_ch{1..3}_current_mA   INA3221 3 kanal

export interface GreenhouseReading {
  id: string;
  device_id: string;
  device_type?: string;
  timestamp?: string | number;
  received_at?: string;
  temperature_C?: number;
  humidity_?: number;
  light_lux?: number;
  soil_moisture_pct?: number;
  soil_moisture?: number;
  ina3221_ch1_voltage_V?: number;
  ina3221_ch1_current_mA?: number;
  ina3221_ch2_voltage_V?: number;
  ina3221_ch2_current_mA?: number;
  ina3221_ch3_voltage_V?: number;
  ina3221_ch3_current_mA?: number;
}

export type MetricKey = 'temperature' | 'humidity' | 'light' | 'soil';

export interface MetricInfo {
  key: MetricKey;
  label: string;
  shortLabel: string;
  unit: string;
  sensor: string;
  decimals: number;
  color: string;
  read: (r: GreenhouseReading) => number | undefined;
}

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

export const METRICS: Record<MetricKey, MetricInfo> = {
  temperature: {
    key: 'temperature',
    label: 'Suhu Udara',
    shortLabel: 'Suhu',
    unit: '°C',
    sensor: 'DHT22 Gravity',
    decimals: 1,
    color: '#ef4444',
    read: (r) => num(r.temperature_C),
  },
  humidity: {
    key: 'humidity',
    label: 'Kelembapan Udara',
    shortLabel: 'Kelembapan',
    unit: '%',
    sensor: 'DHT22 Gravity',
    decimals: 0,
    color: '#3b82f6',
    read: (r) => num(r.humidity_),
  },
  light: {
    key: 'light',
    label: 'Intensitas Cahaya',
    shortLabel: 'Cahaya',
    unit: 'lux',
    sensor: 'BH1750',
    decimals: 0,
    color: '#f59e0b',
    read: (r) => num(r.light_lux),
  },
  soil: {
    key: 'soil',
    label: 'Kelembapan Tanah',
    shortLabel: 'Tanah',
    unit: '%',
    sensor: 'Soil Moisture',
    decimals: 0,
    color: '#a16207',
    read: (r) => num(r.soil_moisture_pct) ?? num(r.soil_moisture),
  },
};

export const METRIC_ORDER: MetricKey[] = ['temperature', 'humidity', 'light', 'soil'];

// ---------- Kanal INA3221 ----------

export interface PowerChannel {
  ch: 1 | 2 | 3;
  label: string;
  description: string;
  color: string;
}

export const POWER_CHANNELS: PowerChannel[] = [
  { ch: 1, label: 'Panel Surya', description: 'Input dari panel surya', color: '#f59e0b' },
  { ch: 2, label: 'Baterai', description: 'Arus + mengisi, − memakai', color: '#10b981' },
  { ch: 3, label: 'Beban', description: 'Pompa, kipas & kontroler', color: '#6366f1' },
];

export function readChannel(r: GreenhouseReading | undefined, ch: 1 | 2 | 3) {
  if (!r) return { voltage: undefined, current: undefined, power: undefined };
  const voltage = num((r as any)[`ina3221_ch${ch}_voltage_V`]);
  const current = num((r as any)[`ina3221_ch${ch}_current_mA`]);
  const power = voltage !== undefined && current !== undefined ? (voltage * current) / 1000 : undefined;
  return { voltage, current, power };
}

// ---------- Ambang batas / tanaman target ----------

export type Thresholds = Record<MetricKey, { min: number; max: number }>;

// Rentang bawaan bila pengguna belum memilih tanaman (acuan umum buah-sayur di green house tropis).
export const IDEAL_RANGES: Thresholds = {
  temperature: { min: 20, max: 30 },
  humidity: { min: 60, max: 80 },
  light: { min: 25000, max: 50000 },
  soil: { min: 55, max: 75 },
};

export interface CropPreset {
  id: string;
  name: string;
  emoji: string;
  note: string;
  ranges: Thresholds;
}

// Acuan umum budidaya di green house dataran rendah-menengah tropis.
// Pengguna boleh menyesuaikan angka ini per green house (pilihan "Kustom").
export const CROP_PRESETS: CropPreset[] = [
  {
    id: 'melon', name: 'Melon', emoji: '🍈', note: 'Suka hangat & cahaya penuh, kelembapan udara sedang.',
    ranges: { temperature: { min: 24, max: 32 }, humidity: { min: 50, max: 70 }, light: { min: 30000, max: 60000 }, soil: { min: 60, max: 75 } },
  },
  {
    id: 'tomat', name: 'Tomat', emoji: '🍅', note: 'Bunga rontok bila suhu di atas 32 °C.',
    ranges: { temperature: { min: 20, max: 30 }, humidity: { min: 60, max: 80 }, light: { min: 25000, max: 50000 }, soil: { min: 60, max: 80 } },
  },
  {
    id: 'cabai', name: 'Cabai', emoji: '🌶️', note: 'Tahan panas, rentan busuk bila tanah terlalu basah.',
    ranges: { temperature: { min: 21, max: 30 }, humidity: { min: 60, max: 80 }, light: { min: 25000, max: 55000 }, soil: { min: 55, max: 70 } },
  },
  {
    id: 'paprika', name: 'Paprika', emoji: '🫑', note: 'Butuh suhu lebih sejuk daripada cabai.',
    ranges: { temperature: { min: 18, max: 28 }, humidity: { min: 60, max: 80 }, light: { min: 25000, max: 45000 }, soil: { min: 60, max: 80 } },
  },
  {
    id: 'selada', name: 'Selada', emoji: '🥬', note: 'Cepat layu & pahit bila panas; cahaya sedang cukup.',
    ranges: { temperature: { min: 15, max: 25 }, humidity: { min: 60, max: 80 }, light: { min: 12000, max: 30000 }, soil: { min: 65, max: 85 } },
  },
  {
    id: 'stroberi', name: 'Stroberi', emoji: '🍓', note: 'Suhu sejuk; udara terlalu lembap memicu jamur.',
    ranges: { temperature: { min: 15, max: 26 }, humidity: { min: 60, max: 75 }, light: { min: 20000, max: 40000 }, soil: { min: 60, max: 80 } },
  },
  {
    id: 'mentimun', name: 'Mentimun', emoji: '🥒', note: 'Butuh air banyak dan kelembapan udara tinggi.',
    ranges: { temperature: { min: 22, max: 32 }, humidity: { min: 65, max: 85 }, light: { min: 25000, max: 50000 }, soil: { min: 65, max: 85 } },
  },
];

export const CUSTOM_CROP_ID = 'kustom';

export function findCrop(id: string | undefined): CropPreset | undefined {
  return CROP_PRESETS.find((c) => c.id === id);
}

// ---------- Aktuator ----------

export type ActuatorKey = 'pump' | 'fan' | 'mist' | 'light';
export type ActuatorMode = 'auto' | 'manual';

export interface ActuatorInfo {
  key: ActuatorKey;
  label: string;
  description: string;
  // Sensor yang dipakai aturan otomatis di ESP32
  metric: MetricKey;
  autoRule: string;
  defaultMaxOnSec: number;
}

export const ACTUATORS: ActuatorInfo[] = [
  { key: 'pump', label: 'Pompa Irigasi', description: 'Irigasi tetes', metric: 'soil', autoRule: 'Menyala bila tanah di bawah batas bawah, mati saat mencapai titik tengah rentang.', defaultMaxOnSec: 600 },
  { key: 'fan', label: 'Kipas / Exhaust', description: 'Sirkulasi udara', metric: 'temperature', autoRule: 'Menyala bila suhu di atas batas atas, mati saat turun 1 °C di bawahnya.', defaultMaxOnSec: 1800 },
  { key: 'mist', label: 'Misting', description: 'Pengabut', metric: 'humidity', autoRule: 'Menyala singkat bila udara di bawah batas bawah kelembapan.', defaultMaxOnSec: 120 },
  { key: 'light', label: 'Lampu Tanam', description: 'Grow light', metric: 'light', autoRule: 'Menyala bila cahaya kurang pada pukul 06.00–18.00.', defaultMaxOnSec: 3600 },
];

export const ACTUATOR_MAP: Record<ActuatorKey, ActuatorInfo> = Object.fromEntries(ACTUATORS.map((a) => [a.key, a])) as Record<ActuatorKey, ActuatorInfo>;

export interface ActuatorSetting {
  mode: ActuatorMode;
  max_on_s: number;
}

export interface GreenhouseSettings {
  crop: string;              // id preset atau 'kustom'
  crop_name?: string;        // nama tanaman bila kustom
  ranges: Thresholds;
  actuators: Record<ActuatorKey, ActuatorSetting>;
  updated_at?: number;
  updated_by?: string;
}

export function defaultSettings(): GreenhouseSettings {
  return {
    crop: '',
    ranges: IDEAL_RANGES,
    actuators: Object.fromEntries(
      ACTUATORS.map((a) => [a.key, { mode: 'auto', max_on_s: a.defaultMaxOnSec }])
    ) as Record<ActuatorKey, ActuatorSetting>,
  };
}

// Menggabungkan data dari database dengan nilai bawaan agar field yang hilang tetap aman.
export function normalizeSettings(raw: any): GreenhouseSettings {
  const base = defaultSettings();
  if (!raw || typeof raw !== 'object') return base;
  const ranges = { ...base.ranges };
  for (const k of METRIC_ORDER) {
    const r = raw.ranges?.[k];
    if (r && Number.isFinite(r.min) && Number.isFinite(r.max) && r.min < r.max) ranges[k] = { min: r.min, max: r.max };
  }
  const actuators = { ...base.actuators };
  for (const a of ACTUATORS) {
    const s = raw.actuators?.[a.key];
    if (s) {
      actuators[a.key] = {
        mode: s.mode === 'manual' ? 'manual' : 'auto',
        max_on_s: Number.isFinite(s.max_on_s) && s.max_on_s > 0 ? s.max_on_s : a.defaultMaxOnSec,
      };
    }
  }
  return {
    crop: typeof raw.crop === 'string' ? raw.crop : '',
    crop_name: typeof raw.crop_name === 'string' ? raw.crop_name : undefined,
    ranges,
    actuators,
    updated_at: raw.updated_at,
    updated_by: raw.updated_by,
  };
}

export function cropLabel(s: GreenhouseSettings): string {
  if (s.crop === CUSTOM_CROP_ID) return s.crop_name || 'Kustom';
  return findCrop(s.crop)?.name || 'Belum dipilih';
}

export type CommandStatus = 'pending' | 'delivered' | 'done' | 'failed' | 'expired' | 'cancelled';

export interface ActuatorCommand {
  id: string;
  actuator: ActuatorKey;
  action: 'on' | 'off';
  duration_s?: number;
  status: CommandStatus;
  created_at: number;
  expires_at: number;
  created_by?: string;
  created_by_name?: string;
  updated_at?: number;
  error?: string;
}

export interface ActuatorState {
  state: 'on' | 'off';
  source?: 'manual' | 'auto' | 'safety';
  updated_at: number;
  until?: number;
}

export interface ActuatorLogEntry {
  id: string;
  actuator: ActuatorKey;
  state: 'on' | 'off';
  source: 'manual' | 'auto' | 'safety';
  reason?: string;
  at: number;
  command_id?: string;
  by?: string;
  duration_s?: number;
}

export const COMMAND_TTL_MS = 2 * 60000;

// ---------- Deteksi sensor bermasalah (berbasis aturan, tanpa AI) ----------

export interface SensorIssue {
  metric: MetricKey;
  kind: 'stuck' | 'out_of_bounds' | 'missing' | 'spike';
  title: string;
  detail: string;
}

const PHYSICAL_BOUNDS: Thresholds = {
  temperature: { min: -5, max: 60 },
  humidity: { min: 0, max: 100 },
  light: { min: 0, max: 120000 },
  soil: { min: 0, max: 100 },
};

const SPIKE_LIMIT: Record<MetricKey, number> = { temperature: 8, humidity: 30, light: Infinity, soil: 35 };
const STUCK_COUNT = 24; // ±2 jam pada interval 5 menit

export function detectSensorIssues(sortedReadings: GreenhouseReading[]): SensorIssue[] {
  const issues: SensorIssue[] = [];
  const recent = sortedReadings.slice(-STUCK_COUNT);
  if (recent.length === 0) return issues;
  const last = recent[recent.length - 1];
  for (const key of METRIC_ORDER) {
    const m = METRICS[key];
    const value = m.read(last);
    if (value === undefined) {
      // Hanya dianggap rusak bila sebelumnya sensor ini pernah mengirim nilai.
      if (recent.some((r) => m.read(r) !== undefined)) {
        issues.push({ metric: key, kind: 'missing', title: `${m.label}: tidak terbaca`, detail: `Data terakhir tidak berisi nilai ${m.sensor}. Periksa kabel/konektor sensor.` });
      }
      continue;
    }
    const b = PHYSICAL_BOUNDS[key];
    if (value < b.min || value > b.max) {
      issues.push({ metric: key, kind: 'out_of_bounds', title: `${m.label}: nilai tidak wajar`, detail: `Terbaca ${formatNumber(value, m.decimals)} ${m.unit}, di luar kemampuan fisik sensor. Kemungkinan sensor rusak atau terlepas.` });
      continue;
    }
    const values = recent.map(m.read).filter((v): v is number => v !== undefined);
    // Cahaya boleh 0 terus saat malam, jadi tidak dicek "macet".
    if (key !== 'light' && values.length >= STUCK_COUNT && values.every((v) => v === values[0])) {
      issues.push({ metric: key, kind: 'stuck', title: `${m.label}: nilai tidak berubah`, detail: `Nilai tetap ${formatNumber(value, m.decimals)} ${m.unit} selama ±2 jam. Sensor mungkin macet.` });
      continue;
    }
    if (values.length >= 2) {
      const jump = Math.abs(values[values.length - 1] - values[values.length - 2]);
      if (jump > SPIKE_LIMIT[key]) {
        issues.push({ metric: key, kind: 'spike', title: `${m.label}: lonjakan mendadak`, detail: `Berubah ${formatNumber(jump, m.decimals)} ${m.unit} dalam satu pembacaan. Periksa sensor bila berulang.` });
      }
    }
  }
  return issues;
}

// Ringkasan statistik (dipakai analisis AI & laporan).
export interface MetricSummary {
  min?: number;
  max?: number;
  avg?: number;
  inRangePct?: number;
  belowPct?: number;
  abovePct?: number;
  count: number;
}

export function summarize(readings: GreenhouseReading[], ranges: Thresholds, from: number): Record<MetricKey, MetricSummary> {
  const out = {} as Record<MetricKey, MetricSummary>;
  const recent = readings.filter((r) => readingTime(r) >= from);
  for (const key of METRIC_ORDER) {
    let values = recent.map(METRICS[key].read).filter((v): v is number => v !== undefined);
    // Cahaya hanya dinilai pada siang hari.
    if (key === 'light') values = recent.filter((r) => !isNight(readingTime(r))).map(METRICS.light.read).filter((v): v is number => v !== undefined);
    if (!values.length) { out[key] = { count: 0 }; continue; }
    const r = ranges[key];
    const below = values.filter((v) => v < r.min).length;
    const above = values.filter((v) => v > r.max).length;
    const round = (v: number) => Math.round(v * 10) / 10;
    out[key] = {
      min: round(Math.min(...values)),
      max: round(Math.max(...values)),
      avg: round(values.reduce((a, b) => a + b, 0) / values.length),
      inRangePct: Math.round(((values.length - below - above) / values.length) * 100),
      belowPct: Math.round((below / values.length) * 100),
      abovePct: Math.round((above / values.length) * 100),
      count: values.length,
    };
  }
  return out;
}

export type MetricStatus = 'ok' | 'low' | 'high' | 'night' | 'unknown';

// Malam: 18.00–05.59 waktu lokal. Cahaya rendah di jam ini wajar, bukan masalah.
export function isNight(ms: number): boolean {
  if (!ms) return false;
  const h = new Date(ms).getHours();
  return h >= 18 || h < 6;
}

export function evaluate(value: number | undefined, range: { min: number; max: number }): MetricStatus {
  if (value === undefined) return 'unknown';
  if (value < range.min) return 'low';
  if (value > range.max) return 'high';
  return 'ok';
}

export function evaluateMetric(key: MetricKey, r: GreenhouseReading | undefined, ranges: Thresholds = IDEAL_RANGES): MetricStatus {
  if (!r) return 'unknown';
  const value = METRICS[key].read(r);
  if (key === 'light' && value !== undefined && isNight(readingTime(r)) && value < ranges.light.min) return 'night';
  return evaluate(value, ranges[key]);
}

export interface Advice {
  metric: MetricKey;
  status: 'low' | 'high';
  title: string;
  action: string;
}

const ADVICE: Record<MetricKey, Record<'low' | 'high', { title: string; action: string }>> = {
  temperature: {
    low: { title: 'Suhu terlalu rendah', action: 'Tutup ventilasi/tirai samping dan kurangi kipas agar panas tertahan.' },
    high: { title: 'Suhu terlalu tinggi', action: 'Buka ventilasi, nyalakan kipas/exhaust, atau aktifkan misting dan paranet.' },
  },
  humidity: {
    low: { title: 'Udara terlalu kering', action: 'Aktifkan misting/fogger singkat dan kurangi sirkulasi udara berlebih.' },
    high: { title: 'Udara terlalu lembap', action: 'Tingkatkan sirkulasi udara untuk mencegah jamur; tunda penyiraman daun.' },
  },
  light: {
    low: { title: 'Cahaya kurang', action: 'Buka paranet/shading net atau tambahkan lampu grow light.' },
    high: { title: 'Cahaya berlebih', action: 'Tutup sebagian paranet untuk mencegah daun terbakar.' },
  },
  soil: {
    low: { title: 'Tanah kering', action: 'Lakukan penyiraman / nyalakan pompa irigasi tetes.' },
    high: { title: 'Tanah terlalu basah', action: 'Hentikan penyiraman sementara dan periksa drainase media tanam.' },
  },
};

export function buildAdvice(latest: GreenhouseReading | undefined, ranges: Thresholds = IDEAL_RANGES): Advice[] {
  if (!latest) return [];
  const list: Advice[] = [];
  for (const key of METRIC_ORDER) {
    const status = evaluateMetric(key, latest, ranges);
    if (status === 'low' || status === 'high') {
      list.push({ metric: key, status, ...ADVICE[key][status] });
    }
  }
  return list;
}

// ---------- Waktu ----------

export function readingTime(r: GreenhouseReading): number {
  const candidates = [r.received_at, r.timestamp];
  for (const c of candidates) {
    if (c === undefined || c === null || c === '') continue;
    if (typeof c === 'number') return c < 1e12 ? c * 1000 : c;
    const t = new Date(c).getTime();
    if (!Number.isNaN(t)) return t;
  }
  return 0;
}

export function isGreenhouseDevice(deviceId: string | undefined): boolean {
  return !!deviceId && /^GH[-_]/i.test(deviceId);
}

export function formatNumber(value: number | undefined, decimals: number): string {
  if (value === undefined) return '--';
  return value.toLocaleString('id-ID', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

export function timeAgo(ms: number, now = Date.now()): string {
  const diff = Math.max(0, now - ms);
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'baru saja';
  if (min < 60) return `${min} menit lalu`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} jam lalu`;
  return `${Math.floor(h / 24)} hari lalu`;
}

// ---------- Data simulasi (untuk demo sebelum perangkat terpasang) ----------

function seededRandom(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function generateDemoReadings(deviceId = 'GH-DEMO', days = 7, intervalMin = 5, now = Date.now()): GreenhouseReading[] {
  const rand = seededRandom(42);
  const step = intervalMin * 60000;
  const end = Math.floor(now / step) * step;
  const start = end - days * 24 * 3600000;
  const readings: GreenhouseReading[] = [];
  let soil = 68;

  for (let t = start; t <= end; t += step) {
    const d = new Date(t);
    const hour = d.getHours() + d.getMinutes() / 60;
    // 0 di jam 03:00, puncak di jam 14:00
    const diurnal = Math.sin(((hour - 8) / 24) * 2 * Math.PI);
    const daylight = hour >= 6 && hour <= 18 ? Math.sin(((hour - 6) / 12) * Math.PI) : 0;
    const cloud = 0.75 + rand() * 0.25;

    const temperature = 26 + 5.5 * diurnal + (rand() - 0.5) * 0.8;
    const humidity = Math.min(98, Math.max(35, 74 - 16 * diurnal + (rand() - 0.5) * 4));
    const light = Math.max(0, daylight * 42000 * cloud + (rand() - 0.5) * 300);

    // Tanah mengering lebih cepat saat siang; disiram otomatis jam 07:00 dan 16:00
    soil -= (0.08 + 0.22 * daylight) * (intervalMin / 5);
    if ((d.getHours() === 7 || d.getHours() === 16) && d.getMinutes() < intervalMin) soil = 74 + rand() * 4;
    soil = Math.max(20, Math.min(90, soil));

    const pumpOn = soil < 45 || temperature > 30;
    const solarV = daylight > 0.02 ? 17.5 + daylight * 2 + (rand() - 0.5) * 0.4 : 0.4 * rand();
    const solarI = daylight > 0.02 ? daylight * 1450 * cloud : 0;
    const loadI = 260 + (pumpOn ? 520 : 0) + rand() * 40;
    const batteryI = solarI * 0.92 - loadI;
    const batteryV = 12.3 + (batteryI > 0 ? 0.9 * daylight : -0.2) + (rand() - 0.5) * 0.05;

    readings.push({
      id: `demo-${t}`,
      device_id: deviceId,
      device_type: 'greenhouse',
      received_at: new Date(t).toISOString(),
      temperature_C: +temperature.toFixed(1),
      humidity_: +humidity.toFixed(1),
      light_lux: Math.round(light),
      soil_moisture_pct: +soil.toFixed(1),
      ina3221_ch1_voltage_V: +solarV.toFixed(2),
      ina3221_ch1_current_mA: Math.round(solarI),
      ina3221_ch2_voltage_V: +batteryV.toFixed(2),
      ina3221_ch2_current_mA: Math.round(batteryI),
      ina3221_ch3_voltage_V: +(batteryV - 0.15).toFixed(2),
      ina3221_ch3_current_mA: Math.round(loadI),
    });
  }
  return readings;
}

// ---------- Analisis (AI sebagai penasihat, bukan pengendali) ----------

export interface InsightRequest {
  deviceId: string;
  crop: string;
  ranges: Thresholds;
  summary: Record<MetricKey, MetricSummary>;
  issues: { metric: MetricKey; title: string }[];
  actuatorRuns: Partial<Record<ActuatorKey, { auto: number; manual: number }>>;
}

export interface InsightFinding {
  level: 'info' | 'warning' | 'critical';
  title: string;
  detail: string;
}

export interface RangeSuggestion {
  metric: MetricKey;
  min: number;
  max: number;
  reason: string;
}

export interface Insight {
  source: 'ai' | 'rules';
  summary: string;
  findings: InsightFinding[];
  suggestions: RangeSuggestion[];
  generated_at: number;
}

// Analisis tanpa AI: dipakai bila kunci Gemini tidak ada atau AI gagal.
export function ruleBasedInsight(req: InsightRequest): Insight {
  const findings: InsightFinding[] = [];
  const parts: string[] = [];
  for (const key of METRIC_ORDER) {
    const s = req.summary[key];
    const m = METRICS[key];
    if (!s || !s.count) continue;
    parts.push(`${m.shortLabel.toLowerCase()} ideal ${s.inRangePct}% waktu`);
    if ((s.inRangePct ?? 100) < 70) {
      const dir = (s.abovePct ?? 0) >= (s.belowPct ?? 0) ? 'di atas' : 'di bawah';
      const pct = Math.max(s.abovePct ?? 0, s.belowPct ?? 0);
      findings.push({
        level: (s.inRangePct ?? 100) < 40 ? 'critical' : 'warning',
        title: `${m.label} sering ${dir} rentang ideal`,
        detail: `${pct}% waktu ${dir} ${dir === 'di atas' ? req.ranges[key].max : req.ranges[key].min} ${m.unit} (rata-rata ${formatNumber(s.avg, m.decimals)} ${m.unit}).`,
      });
    }
  }
  for (const i of req.issues) findings.push({ level: 'critical', title: i.title, detail: 'Periksa sensor sebelum mempercayai keputusan otomatis.' });
  const pump = req.actuatorRuns.pump;
  if (pump && pump.auto + pump.manual >= 8) {
    findings.push({ level: 'info', title: 'Pompa sering menyala', detail: `${pump.auto + pump.manual} kali dalam 24 jam. Periksa kebocoran atau pertimbangkan durasi siram lebih lama tapi lebih jarang.` });
  }
  return {
    source: 'rules',
    summary: parts.length ? `24 jam terakhir untuk ${req.crop}: ${parts.join(', ')}.` : 'Belum cukup data untuk dianalisis.',
    findings,
    suggestions: [],
    generated_at: Date.now(),
  };
}

// Saran rentang dari AI dibatasi agar tetap masuk akal sebelum ditampilkan.
export function sanitizeSuggestion(s: any): RangeSuggestion | null {
  if (!s || !METRIC_ORDER.includes(s.metric)) return null;
  const b = PHYSICAL_BOUNDS[s.metric as MetricKey];
  const min = Number(s.min), max = Number(s.max);
  if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max || min < b.min || max > b.max) return null;
  return { metric: s.metric, min: Math.round(min), max: Math.round(max), reason: String(s.reason || '').slice(0, 240) };
}
