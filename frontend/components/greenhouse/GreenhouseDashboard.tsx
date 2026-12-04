import React, { useEffect, useMemo, useState } from 'react';
import {
  Thermometer, Droplets, Sun, Sprout, RefreshCw, Zap, AlertTriangle, CheckCircle2,
  FlaskConical, BatteryMedium, Fan, Clock, ChevronDown, ChevronUp, Moon, Pencil, Wrench,
} from 'lucide-react';
import {
  AreaChart, Area, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceArea,
} from 'recharts';
import {
  GreenhouseReading, MetricKey, METRICS, METRIC_ORDER, POWER_CHANNELS, MetricStatus, ActuatorKey,
  evaluateMetric, buildAdvice, readChannel, readingTime, formatNumber, timeAgo, isNight,
  detectSensorIssues, summarize, cropLabel, findCrop, CUSTOM_CROP_ID, InsightRequest,
} from '../../lib/greenhouse';
import { GreenhouseControl } from '../../lib/greenhouse-control';
import CropSettingsDialog, { rangesDiffer } from './CropSettingsDialog';
import { ActuatorControls, ActuatorLog } from './ActuatorPanel';
import NotificationToggle from './NotificationToggle';
import AiInsightCard from './AiInsightCard';

// ---------- Konfigurasi tampilan ----------

type SensorKey = MetricKey | 'solar';

const SENSOR_ORDER: SensorKey[] = [...METRIC_ORDER, 'solar'];

const SENSOR_UI: Record<SensorKey, {
  label: string;
  short: string;
  hint: string;
  unit: string;
  decimals: number;
  color: string;
  tint: string;
  Icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
}> = {
  temperature: { label: 'Suhu Udara', short: 'Suhu', hint: 'DHT22', unit: '°C', decimals: 1, color: '#ef4444', tint: 'bg-red-50', Icon: Thermometer },
  humidity: { label: 'Kelembapan Udara', short: 'Kelembapan', hint: 'DHT22', unit: '%', decimals: 0, color: '#3b82f6', tint: 'bg-blue-50', Icon: Droplets },
  light: { label: 'Intensitas Cahaya', short: 'Cahaya', hint: 'BH1750', unit: 'lux', decimals: 0, color: '#f59e0b', tint: 'bg-amber-50', Icon: Sun },
  soil: { label: 'Kelembapan Tanah', short: 'Tanah', hint: 'Soil moisture', unit: '%', decimals: 0, color: '#a16207', tint: 'bg-yellow-50', Icon: Sprout },
  solar: { label: 'Panel Surya', short: 'Energi', hint: 'INA3221', unit: 'W', decimals: 1, color: '#16a34a', tint: 'bg-green-50', Icon: Zap },
};

const STATUS_CHIP: Record<MetricStatus | 'active' | 'idle', { text: string; className: string }> = {
  ok: { text: 'Ideal', className: 'bg-green-100 text-green-700' },
  low: { text: 'Rendah', className: 'bg-sky-100 text-sky-700' },
  high: { text: 'Tinggi', className: 'bg-red-100 text-red-700' },
  night: { text: 'Malam', className: 'bg-slate-100 text-slate-600' },
  unknown: { text: '—', className: 'bg-gray-100 text-gray-500' },
  active: { text: 'Mengisi', className: 'bg-green-100 text-green-700' },
  idle: { text: 'Tidak aktif', className: 'bg-slate-100 text-slate-600' },
};

const RANGES = [
  { id: '6h', label: '6 Jam', ms: 6 * 3600000 },
  { id: '24h', label: '24 Jam', ms: 24 * 3600000 },
  { id: '7d', label: '7 Hari', ms: 7 * 24 * 3600000 },
];

const ONLINE_WINDOW_MS = 15 * 60000;
const MAX_CHART_POINTS = 180;
const SPARK_POINTS = 48;
const LOW_BATTERY_V = 11.8;

// ---------- Utilitas ----------

export interface GreenhouseDashboardProps {
  readings: GreenhouseReading[];
  devices: string[];
  selectedDevice: string;
  onSelectDevice?: (id: string) => void;
  isDemo?: boolean;
  demoReason?: string;
  loading?: boolean;
  onRefresh?: () => void;
  control: GreenhouseControl;
  user?: DashboardUser | null;
}

export interface DashboardUser {
  uid: string;
  name?: string;
  getIdToken?: () => Promise<string>;
}

interface Point {
  t: number;
  temperature?: number;
  humidity?: number;
  light?: number;
  soil?: number;
  solar?: number;
  battery?: number;
  load?: number;
}

function avg(values: number[]): number | undefined {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined;
}

function readSensor(key: SensorKey, r: GreenhouseReading | undefined): number | undefined {
  if (!r) return undefined;
  return key === 'solar' ? readChannel(r, 1).power : METRICS[key].read(r);
}

// Rata-rata per ember waktu supaya grafik ringan, juga untuk rentang 7 hari.
function bucketize(readings: GreenhouseReading[], from: number, to: number, maxPoints: number): { points: Point[]; bucketMs: number } {
  const bucketMs = Math.max(60000, Math.ceil(Math.max(1, to - from) / maxPoints));
  const buckets = new Map<number, GreenhouseReading[]>();
  for (const r of readings) {
    const t = readingTime(r);
    if (t < from || t > to) continue;
    const key = Math.floor(t / bucketMs) * bucketMs;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(r);
  }
  const points = [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, rs]) => {
      const pick = (fn: (r: GreenhouseReading) => number | undefined) =>
        avg(rs.map(fn).filter((v): v is number => v !== undefined));
      return {
        t,
        temperature: pick(METRICS.temperature.read),
        humidity: pick(METRICS.humidity.read),
        light: pick(METRICS.light.read),
        soil: pick(METRICS.soil.read),
        solar: pick((r) => readChannel(r, 1).power),
        battery: pick((r) => readChannel(r, 2).power),
        load: pick((r) => readChannel(r, 3).power),
      };
    });
  return { points, bucketMs };
}

function formatTick(t: number, rangeMs: number) {
  const d = new Date(t);
  return rangeMs > 24 * 3600000
    ? d.toLocaleDateString('id-ID', { weekday: 'short', day: '2-digit' })
    : d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
}

function formatFull(t: number) {
  return new Date(t).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function formatValue(key: SensorKey, v: number | undefined) {
  if (key === 'light' && v !== undefined && v >= 10000) {
    return `${formatNumber(v / 1000, 1)}k`;
  }
  return formatNumber(v, SENSOR_UI[key].decimals);
}

// ---------- Komponen kecil ----------

function Sparkline({ data, dataKey, color }: { data: Point[]; dataKey: SensorKey; color: string }) {
  if (data.length < 2) return <div className="h-10" />;
  return (
    <div className="h-10 -mx-1" aria-hidden>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 4, right: 2, bottom: 2, left: 2 }}>
          <Line type="monotone" dataKey={dataKey} stroke={color} strokeWidth={1.75} dot={false} isAnimationActive={false} connectNulls />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; label: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg bg-gray-100 p-1">
      {options.map((o) => (
        <button
          key={o.id}
          onClick={() => onChange(o.id)}
          aria-pressed={value === o.id}
          className={`px-3 py-1.5 text-sm rounded-md transition ${value === o.id ? 'bg-white shadow-sm text-gray-900 font-medium' : 'text-gray-500 hover:text-gray-800'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ---------- Komponen utama ----------

export default function GreenhouseDashboard({
  readings, devices, selectedDevice, onSelectDevice, isDemo, demoReason, loading, onRefresh, control, user,
}: GreenhouseDashboardProps) {
  const [cropOpen, setCropOpen] = useState(false);
  const settings = control.settings;
  const ranges = settings.ranges;
  const preset = findCrop(settings.crop);
  const cropEmoji = preset?.emoji || (settings.crop === CUSTOM_CROP_ID ? '🌿' : '🌱');
  const cropAdjusted = preset ? rangesDiffer(preset.ranges, ranges) : false;
  const [sensor, setSensor] = useState<SensorKey>('temperature');
  const [rangeId, setRangeId] = useState('24h');
  const [showAllHistory, setShowAllHistory] = useState(false);
  // 0 saat render server agar HTML server & browser sama; diisi setelah mount.
  const [now, setNow] = useState(0);

  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);

  const sorted = useMemo(() => [...readings].sort((a, b) => readingTime(a) - readingTime(b)), [readings]);
  const latest = sorted[sorted.length - 1];
  const latestTime = latest ? readingTime(latest) : 0;
  const online = isDemo || (now > 0 && latestTime > 0 && now - latestTime < ONLINE_WINDOW_MS);

  const hourAgo = useMemo(() => {
    if (!latest) return undefined;
    const target = latestTime - 3600000;
    let best: GreenhouseReading | undefined;
    for (const r of sorted) {
      if (readingTime(r) <= target) best = r; else break;
    }
    return best;
  }, [sorted, latest, latestTime]);

  const range = RANGES.find((r) => r.id === rangeId) || RANGES[1];
  const end = latestTime || now;
  const chart = useMemo(() => bucketize(sorted, end - range.ms, end, MAX_CHART_POINTS), [sorted, end, range.ms]);
  const spark = useMemo(() => bucketize(sorted, end - 24 * 3600000, end, SPARK_POINTS).points, [sorted, end]);

  // Status setiap sensor
  const solarPower = readChannel(latest, 1).power;
  const battery = readChannel(latest, 2);
  const load = readChannel(latest, 3);
  const statusOf = (key: SensorKey): keyof typeof STATUS_CHIP => {
    if (key === 'solar') {
      if (solarPower === undefined) return 'unknown';
      if (solarPower > 1) return 'active';
      return isNight(latestTime) ? 'night' : 'idle';
    }
    return evaluateMetric(key, latest, ranges);
  };

  // Hal yang perlu perhatian
  const advice = buildAdvice(latest, ranges);
  const issues = useMemo(() => detectSensorIssues(sorted), [sorted]);
  const alerts: { key: SensorKey; level: 'low' | 'high' | 'fault'; title: string; action: string }[] = [
    ...issues.map((i) => ({ key: i.metric as SensorKey, level: 'fault' as const, title: i.title, action: i.detail })),
    ...advice.filter((a) => !issues.some((i) => i.metric === a.metric)).map((a) => ({ key: a.metric as SensorKey, level: a.status, title: a.title, action: a.action })),
    ...(battery.voltage !== undefined && battery.voltage < LOW_BATTERY_V
      ? [{ key: 'solar' as SensorKey, level: 'low' as const, title: 'Baterai lemah', action: 'Kurangi beban (pompa/kipas) atau periksa pengisian panel surya.' }]
      : []),
  ];

  // Ringkasan statistik grafik
  const stats = useMemo(() => {
    const values = chart.points.map((p) => p[sensor]).filter((v): v is number => v !== undefined);
    if (!values.length) return [];
    const ui = SENSOR_UI[sensor];
    const fmt = (v: number) => `${formatValue(sensor, v)} ${ui.unit}`;
    if (sensor === 'solar') {
      const hours = chart.bucketMs / 3600000;
      const energyWh = values.reduce((sum, v) => sum + v * hours, 0);
      const loads = chart.points.map((p) => p.load).filter((v): v is number => v !== undefined);
      return [
        { label: 'Daya puncak', value: fmt(Math.max(...values)) },
        { label: 'Rata-rata', value: fmt(avg(values)!) },
        { label: 'Energi terkumpul', value: `${formatNumber(energyWh, 0)} Wh` },
        { label: 'Rata-rata beban', value: loads.length ? `${formatNumber(avg(loads)!, 1)} W` : '--' },
      ];
    }
    const ideal = ranges[sensor];
    const inRange = values.filter((v) => v >= ideal.min && v <= ideal.max).length;
    return [
      { label: 'Terendah', value: fmt(Math.min(...values)) },
      { label: 'Rata-rata', value: fmt(avg(values)!) },
      { label: 'Tertinggi', value: fmt(Math.max(...values)) },
      { label: 'Kondisi ideal', value: `${Math.round((inRange / values.length) * 100)}% waktu` },
    ];
  }, [chart, sensor, ranges]);

  // Data untuk analisis AI (ringkasan 24 jam, bukan data mentah).
  const buildInsightRequest = (): InsightRequest | null => {
    if (!latest) return null;
    const from = latestTime - 24 * 3600000;
    const actuatorRuns: InsightRequest['actuatorRuns'] = {};
    for (const l of control.log) {
      if (l.state !== 'on' || l.at < from) continue;
      const k = l.actuator as ActuatorKey;
      const cur = actuatorRuns[k] || { auto: 0, manual: 0 };
      if (l.source === 'manual') cur.manual++; else cur.auto++;
      actuatorRuns[k] = cur;
    }
    return {
      deviceId: selectedDevice,
      crop: cropLabel(settings),
      ranges,
      summary: summarize(sorted, ranges, from),
      issues: issues.map((i) => ({ metric: i.metric, title: i.title })),
      actuatorRuns,
    };
  };

  const ui = SENSOR_UI[sensor];
  const history = sorted.slice(showAllHistory ? -30 : -8).reverse();
  const firstLoad = loading && sorted.length === 0;

  return (
    <div className="space-y-6">
      {/* ===== Header ===== */}
      <section className="relative overflow-hidden rounded-2xl border bg-white p-5 md:p-7 text-gray-900 shadow-sm">
        <div className="relative flex flex-col gap-5 md:flex-row md:items-start md:justify-between">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-green-50 flex items-center justify-center">
              <Sprout className="w-8 h-8 text-green-600" />
            </div>
            <div>
              <h2 className="text-2xl md:text-3xl font-bold tracking-tight">ATAMAGRI-GH</h2>
              <p className="text-gray-500 text-sm">Monitoring & kontrol green house secara real-time</p>
              <button
                onClick={() => setCropOpen(true)}
                className="mt-2 inline-flex items-center gap-1.5 rounded-full border bg-gray-50 px-3 py-1 text-sm text-gray-700 hover:bg-gray-100 transition"
                title="Ubah tanaman target"
              >
                <span aria-hidden>{cropEmoji}</span>
                <span>Tanaman: <strong className="font-semibold">{cropLabel(settings)}</strong>{cropAdjusted ? ' (disesuaikan)' : ''}</span>
                <Pencil className="w-3.5 h-3.5 text-gray-400" />
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {devices.length > 1 ? (
              <select
                aria-label="Pilih perangkat"
                className="rounded-lg border bg-gray-50 px-3 py-2 text-sm font-medium text-gray-700 outline-none focus:ring-2 focus:ring-green-500"
                value={selectedDevice}
                onChange={(e) => onSelectDevice?.(e.target.value)}
              >
                {devices.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            ) : (
              <span className="rounded-lg border bg-gray-50 px-3 py-2 text-sm font-medium text-gray-700">{selectedDevice}</span>
            )}
            <span className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ${online ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
              <span className="relative flex h-2.5 w-2.5">
                {online && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-400 opacity-75" />}
                <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${online ? 'bg-green-500' : 'bg-red-500'}`} />
              </span>
              {online ? 'Online' : 'Offline'}
            </span>
            <NotificationToggle deviceId={selectedDevice} uid={user?.uid} getIdToken={user?.getIdToken} isDemo={isDemo} />
            {onRefresh && (
              <button
                onClick={onRefresh}
                disabled={loading}
                className="rounded-lg border bg-white p-2 text-gray-600 hover:bg-gray-50 disabled:opacity-60 transition"
                aria-label="Muat ulang data"
                title="Muat ulang data"
              >
                <RefreshCw className={`w-5 h-5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            )}
          </div>
        </div>

        <div className="relative mt-6 flex flex-col gap-3 border-t pt-5 sm:flex-row sm:items-end sm:justify-between">
          <div className="flex items-center gap-3">
            <div className={`w-11 h-11 rounded-xl flex items-center justify-center ${!latest ? 'bg-gray-100 text-gray-500' : alerts.length === 0 ? 'bg-green-50 text-green-600' : 'bg-amber-50 text-amber-600'}`}>
              {alerts.length === 0 ? <CheckCircle2 className="w-6 h-6" /> : <AlertTriangle className="w-6 h-6" />}
            </div>
            <div>
              <div className="text-lg md:text-xl font-semibold text-gray-900">
                {!latest ? 'Menunggu data sensor' : alerts.length === 0 ? 'Kondisi green house baik' : `${alerts.length} hal perlu perhatian`}
              </div>
              <div className="text-sm text-gray-500">
                {!latest ? 'Perangkat belum mengirim data.' : alerts.length === 0 ? `Semua sensor dalam rentang ideal ${cropLabel(settings)}.` : alerts.map((a) => a.title).join(' · ')}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 text-sm text-gray-500">
            <Clock className="w-4 h-4" />
            {latestTime ? (
              <span>Diperbarui {formatFull(latestTime)}{now > 0 && ` · ${timeAgo(latestTime, now)}`}</span>
            ) : (
              <span>Belum ada pembaruan</span>
            )}
          </div>
        </div>
      </section>

      {isDemo && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <FlaskConical className="w-4 h-4 mt-0.5 flex-shrink-0" />
          <span><strong>Mode simulasi.</strong> {demoReason || 'Data di halaman ini adalah contoh.'}</span>
        </div>
      )}

      {control.ready && !control.hasSettings && (
        <div className="flex flex-col gap-3 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-900 sm:flex-row sm:items-center sm:justify-between">
          <span><strong>Pilih tanaman target</strong> untuk {selectedDevice} agar rentang ideal, peringatan, dan aturan otomatis sesuai tanaman Anda. Saat ini memakai rentang umum.</span>
          <button onClick={() => setCropOpen(true)} className="self-start rounded-lg bg-green-600 px-3 py-1.5 font-medium text-white hover:bg-green-700 sm:self-auto">Pilih tanaman</button>
        </div>
      )}
      {control.error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{control.error}</div>
      )}

      {/* ===== Semua sensor dalam satu bagian ===== */}
      <section className="rounded-2xl border bg-white p-4 md:p-6 shadow-sm">
        <div className="mb-4 flex items-baseline justify-between gap-2">
          <h3 className="text-lg font-semibold text-gray-900">Sensor</h3>
          <span className="text-xs text-gray-400">Pilih sensor untuk melihat grafiknya</span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-3">
          {SENSOR_ORDER.map((key) => {
            const s = SENSOR_UI[key];
            const value = readSensor(key, latest);
            const prev = readSensor(key, hourAgo);
            const delta = value !== undefined && prev !== undefined ? value - prev : undefined;
            const status = statusOf(key);
            const chip = STATUS_CHIP[status];
            const selected = sensor === key;
            const StatusIcon = status === 'night' ? Moon : null;
            return (
              <button
                key={key}
                onClick={() => setSensor(key)}
                aria-pressed={selected}
                className={`group text-left rounded-xl border p-4 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-green-500 ${
                  key === 'solar' ? 'col-span-2 sm:col-span-1' : ''
                } ${selected ? 'border-green-500 ring-1 ring-green-500 bg-green-50/40' : 'border-gray-200 hover:border-gray-300 hover:shadow-sm'}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className={`w-9 h-9 rounded-lg ${s.tint} flex items-center justify-center`}>
                    <s.Icon className="w-5 h-5" style={{ color: s.color }} />
                  </div>
                  <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${chip.className}`}>
                    {StatusIcon && <StatusIcon className="w-3 h-3" />}
                    {chip.text}
                  </span>
                </div>

                <div className="mt-3 text-sm text-gray-500">{s.label}</div>
                <div className="flex items-baseline gap-1">
                  {firstLoad ? (
                    <span className="h-8 w-20 rounded bg-gray-100 animate-pulse" />
                  ) : (
                    <>
                      <span className="text-2xl md:text-3xl font-bold text-gray-900 tabular-nums">{formatValue(key, value)}</span>
                      <span className="text-sm text-gray-500">{s.unit}</span>
                    </>
                  )}
                </div>

                <Sparkline data={spark} dataKey={key} color={s.color} />

                {key === 'solar' ? (
                  <div className="mt-1 space-y-0.5 text-xs text-gray-500">
                    <div className="tabular-nums">{formatNumber(readChannel(latest, 1).voltage, 1)} V · {formatNumber(readChannel(latest, 1).current, 0)} mA</div>
                    <div className="flex items-center gap-3">
                      <span className="inline-flex items-center gap-1"><BatteryMedium className="w-3.5 h-3.5" /> {formatNumber(battery.voltage, 1)} V</span>
                      <span className="inline-flex items-center gap-1"><Fan className="w-3.5 h-3.5" /> {formatNumber(load.power, 1)} W</span>
                    </div>
                  </div>
                ) : (
                  <div className="mt-1 flex items-center justify-between text-xs text-gray-400">
                    <span>{s.hint}</span>
                    {delta !== undefined && (
                      <span className="tabular-nums text-gray-500" title="Perubahan dibanding 1 jam lalu">
                        {delta >= 0 ? '↑' : '↓'} {formatValue(key, Math.abs(delta))} / jam
                      </span>
                    )}
                  </div>
                )}
              </button>
            );
          })}
        </div>

        {/* Grafik sensor terpilih */}
        <div className="mt-6 border-t pt-6">
          <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-3">
              <div className={`w-9 h-9 rounded-lg ${ui.tint} flex items-center justify-center`}>
                <ui.Icon className="w-5 h-5" style={{ color: ui.color }} />
              </div>
              <div>
                <div className="font-semibold text-gray-900">{ui.label}</div>
                <div className="text-xs text-gray-500">
                  {sensor === 'solar' ? 'Daya panel surya, baterai, dan beban' : `Area hijau: rentang ideal ${cropLabel(settings)} (${formatNumber(ranges[sensor].min, 0)}–${formatNumber(ranges[sensor].max, 0)} ${ui.unit})`}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <div className="md:hidden">
                <Segmented<SensorKey>
                  label="Pilih sensor"
                  value={sensor}
                  onChange={setSensor}
                  options={SENSOR_ORDER.map((k) => ({ id: k, label: SENSOR_UI[k].short }))}
                />
              </div>
              <Segmented label="Pilih rentang waktu" value={rangeId} onChange={setRangeId} options={RANGES} />
            </div>
          </div>

          {chart.points.length === 0 ? (
            <div className="h-72 flex items-center justify-center rounded-xl bg-gray-50 text-sm text-gray-500">
              {firstLoad ? 'Memuat data…' : 'Belum ada data pada rentang ini.'}
            </div>
          ) : (
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                {sensor === 'solar' ? (
                  <LineChart data={chart.points} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                    <XAxis dataKey="t" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={(t) => formatTick(t, range.ms)} tick={{ fontSize: 12, fill: '#94a3b8' }} axisLine={false} tickLine={false} minTickGap={40} />
                    <YAxis tick={{ fontSize: 12, fill: '#94a3b8' }} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => `${v} W`} />
                    <Tooltip
                      contentStyle={{ borderRadius: 12, border: '1px solid #e5e7eb', fontSize: 13 }}
                      labelFormatter={(t) => formatFull(Number(t))}
                      formatter={(v: any, name: any) => [`${formatNumber(Number(v), 1)} W`, name]}
                    />
                    {[
                      { key: 'solar', name: POWER_CHANNELS[0].label, color: POWER_CHANNELS[0].color },
                      { key: 'battery', name: POWER_CHANNELS[1].label, color: POWER_CHANNELS[1].color },
                      { key: 'load', name: POWER_CHANNELS[2].label, color: POWER_CHANNELS[2].color },
                    ].map((l) => (
                      <Line key={l.key} type="monotone" dataKey={l.key} name={l.name} stroke={l.color} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
                    ))}
                  </LineChart>
                ) : (
                  <AreaChart data={chart.points} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id={`gh-fill-${sensor}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={ui.color} stopOpacity={0.25} />
                        <stop offset="100%" stopColor={ui.color} stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                    <XAxis dataKey="t" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={(t) => formatTick(t, range.ms)} tick={{ fontSize: 12, fill: '#94a3b8' }} axisLine={false} tickLine={false} minTickGap={40} />
                    <YAxis
                      tick={{ fontSize: 12, fill: '#94a3b8' }}
                      axisLine={false}
                      tickLine={false}
                      width={sensor === 'light' ? 44 : 36}
                      tickFormatter={(v) => (sensor === 'light' ? `${Math.round(v / 1000)}k` : `${v}`)}
                    />
                    <ReferenceArea y1={ranges[sensor].min} y2={ranges[sensor].max} fill="#22c55e" fillOpacity={0.07} ifOverflow="extendDomain" />
                    <Tooltip
                      contentStyle={{ borderRadius: 12, border: '1px solid #e5e7eb', fontSize: 13 }}
                      labelFormatter={(t) => formatFull(Number(t))}
                      formatter={(v: any) => [`${formatNumber(Number(v), ui.decimals)} ${ui.unit}`, ui.label]}
                    />
                    <Area type="monotone" dataKey={sensor} stroke={ui.color} strokeWidth={2.25} fill={`url(#gh-fill-${sensor})`} connectNulls isAnimationActive={false} />
                  </AreaChart>
                )}
              </ResponsiveContainer>
            </div>
          )}

          {sensor === 'solar' && chart.points.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-4 text-xs text-gray-600">
              {POWER_CHANNELS.map((c) => (
                <span key={c.ch} className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-4 rounded-full" style={{ backgroundColor: c.color }} /> {c.label}
                </span>
              ))}
            </div>
          )}

          {stats.length > 0 && (
            <div className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-3">
              {stats.map((s) => (
                <div key={s.label} className="rounded-xl bg-gray-50 px-4 py-3">
                  <div className="text-xs text-gray-500">{s.label}</div>
                  <div className="mt-0.5 font-semibold text-gray-900 tabular-nums">{s.value}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* ===== Perhatian & kontrol aktuator ===== */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <section className="rounded-2xl border bg-white p-4 md:p-6 shadow-sm">
          <h3 className="mb-4 text-lg font-semibold text-gray-900">Perlu Perhatian</h3>
          {!latest ? (
            <p className="text-sm text-gray-500">Menunggu data sensor.</p>
          ) : alerts.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl bg-green-50 px-4 py-8 text-center">
              <CheckCircle2 className="w-10 h-10 text-green-600" />
              <div className="mt-2 font-medium text-green-800">Tidak ada yang perlu ditindaklanjuti</div>
              <p className="text-sm text-green-700">Kondisi green house sedang baik.</p>
            </div>
          ) : (
            <ul className="space-y-3">
              {alerts.map((a) => {
                const s = SENSOR_UI[a.key];
                return (
                  <li key={a.title}>
                    <button
                      onClick={() => setSensor(a.key)}
                      className={`w-full text-left flex items-start gap-3 rounded-xl p-3 transition hover:shadow-sm ${a.level === 'high' ? 'bg-red-50' : a.level === 'fault' ? 'bg-orange-50' : 'bg-sky-50'}`}
                    >
                      <div className="w-8 h-8 rounded-lg bg-white flex items-center justify-center flex-shrink-0">
                        {a.level === 'fault' ? <Wrench className="w-4 h-4 text-orange-600" /> : <s.Icon className="w-4 h-4" style={{ color: s.color }} />}
                      </div>
                      <div>
                        <div className={`font-medium ${a.level === 'high' ? 'text-red-800' : a.level === 'fault' ? 'text-orange-800' : 'text-sky-800'}`}>{a.title}</div>
                        <p className="text-sm text-gray-700">{a.action}</p>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <div className="xl:col-span-2">
          <ActuatorControls control={control} online={online} now={now} isDemo={isDemo} />
        </div>
      </div>

      {/* ===== Analisis AI & catatan aktuator ===== */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <AiInsightCard
          buildRequest={buildInsightRequest}
          settings={settings}
          onApplyRange={control.saveSettings}
          getIdToken={user?.getIdToken}
          disabled={!latest}
        />
        <div className="xl:col-span-2">
          <ActuatorLog log={control.log} now={now} />
        </div>
      </div>

      {/* ===== Riwayat data sensor ===== */}
      <div>
        <section className="rounded-2xl border bg-white p-4 md:p-6 shadow-sm">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-lg font-semibold text-gray-900">Riwayat Data</h3>
            {sorted.length > 8 && (
              <button
                onClick={() => setShowAllHistory((v) => !v)}
                className="inline-flex items-center gap-1 text-sm font-medium text-green-700 hover:text-green-800"
              >
                {showAllHistory ? <>Ringkas <ChevronUp className="w-4 h-4" /></> : <>Lihat lebih banyak <ChevronDown className="w-4 h-4" /></>}
              </button>
            )}
          </div>
          <div className={`overflow-auto ${showAllHistory ? 'max-h-[28rem]' : ''}`}>
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-white">
                <tr className="text-left text-xs text-gray-500 border-b">
                  <th className="py-2 pr-4 font-medium">Waktu</th>
                  <th className="py-2 pr-4 font-medium text-right">Suhu</th>
                  <th className="py-2 pr-4 font-medium text-right">Kelembapan</th>
                  <th className="py-2 pr-4 font-medium text-right">Cahaya</th>
                  <th className="py-2 pr-4 font-medium text-right">Tanah</th>
                  <th className="py-2 font-medium text-right">Panel</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {history.map((r) => (
                  <tr key={r.id} className="border-b last:border-0 text-gray-700 hover:bg-gray-50">
                    <td className="py-2 pr-4 whitespace-nowrap text-gray-500">{formatFull(readingTime(r))}</td>
                    <td className="py-2 pr-4 text-right">{formatNumber(METRICS.temperature.read(r), 1)} °C</td>
                    <td className="py-2 pr-4 text-right">{formatNumber(METRICS.humidity.read(r), 0)} %</td>
                    <td className="py-2 pr-4 text-right whitespace-nowrap">{formatNumber(METRICS.light.read(r), 0)} lux</td>
                    <td className="py-2 pr-4 text-right">{formatNumber(METRICS.soil.read(r), 0)} %</td>
                    <td className="py-2 text-right">{formatNumber(readChannel(r, 1).power, 1)} W</td>
                  </tr>
                ))}
                {history.length === 0 && (
                  <tr><td colSpan={6} className="py-8 text-center text-gray-500">Belum ada data.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <CropSettingsDialog
        open={cropOpen}
        deviceId={selectedDevice}
        settings={settings}
        onClose={() => setCropOpen(false)}
        onSave={control.saveSettings}
      />
    </div>
  );
}
