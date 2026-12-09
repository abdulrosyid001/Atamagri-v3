import React, { useState, useEffect, useCallback } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import {
  Thermometer,
  Droplets,
  Sprout,
  Sun,
  Zap,
  Power,
  Wifi,
  WifiOff,
  SlidersHorizontal,
  Activity,
  Pause,
  Play,
  Save,
  AlertTriangle,
  CheckCircle2,
  ArrowLeft,
  Clock,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Gauge,
  BatteryCharging,
  Bot,
} from 'lucide-react';
import {
  AreaChart,
  Area,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import type { CloudGreenhouseConfig } from '../api/gh/config';
import AiPumpPanel from '../../components/gh/AiPumpPanel';

interface SensorRecord {
  id: string;
  device_id: string;
  timestamp?: string;
  received_at?: string;
  temperature_C?: number;
  humidity_?: number;
  soil_moisture_1?: number;
  soil_moisture_2?: number;
  soil_moisture_3?: number;
  soil_moisture_4?: number;
  soil_moisture_5?: number;
  soil_moisture?: number;
  soil_adc_1?: number;
  soil_adc_2?: number;
  soil_adc_3?: number;
  soil_adc_4?: number;
  soil_adc_5?: number;
  light_lux?: number;
  sol_voltage_V?: number;
  sol_current_mA?: number;
  sol_power_W?: number;
  relay_on?: boolean;
  net_mode?: string;
  sim_csq?: number;
  sim_operator?: string;
  config_version?: number;
}

const DEFAULT_CFG: CloudGreenhouseConfig = {
  device_id: 'ESP32-GH-001',
  send_interval_ms: 10000,
  dry_1: 3200,
  wet_1: 1200,
  dry_2: 3200,
  wet_2: 1200,
  dry_3: 3200,
  wet_3: 1200,
  dry_4: 3200,
  wet_4: 1200,
  dry_5: 3200,
  wet_5: 1200,
  soil_dry_min: 30,
  soil_wet_max: 75,
  temp_max: 35,
  humidity_max: 85,
  label_1: 'Zona 1',
  label_2: 'Zona 2',
  label_3: 'Zona 3',
  label_4: 'Soil Sensor 4',
  label_5: 'Soil Sensor 5',
  pump_mode: 'local',
  pump_on: false,
  version: 1,
  updated_at: '',
};

/** 4-bar cellular signal strength visual derived from CSQ (0-31) */
function SignalBars({ csq, connected }: { csq?: number; connected: boolean }) {
  const level = !connected
    ? 0
    : csq == null || csq === 99
    ? 2
    : csq >= 20
    ? 4
    : csq >= 14
    ? 3
    : csq >= 8
    ? 2
    : 1;

  return (
    <span className="inline-flex items-end gap-[2.5px] h-4" aria-hidden="true">
      {[1, 2, 3, 4].map((bar) => (
        <span
          key={bar}
          style={{ height: `${bar * 25}%` }}
          className={`w-[3.5px] rounded-[1px] transition-colors duration-150 ${
            bar <= level ? 'bg-[#3B7A20]' : 'bg-[#D5D0C3]'
          }`}
        />
      ))}
    </span>
  );
}

/** Radial arc gauge for average soil moisture */
function SoilRadialGauge({
  value,
  dryMin,
  wetMax,
}: {
  value?: number;
  dryMin: number;
  wetMax: number;
}) {
  const pct = value == null ? 0 : Math.min(Math.max(value, 0), 100);
  const r = 52;
  const circ = 2 * Math.PI * r;
  const arcLen = circ * 0.75; // 270 degree gauge
  const filled = (pct / 100) * arcLen;

  const strokeColor =
    value == null
      ? '#7C9383'
      : value < dryMin
      ? '#F97066'
      : value > wetMax
      ? '#60A5FA'
      : '#A3E635';

  return (
    <div className="relative w-36 h-36 flex items-center justify-center shrink-0">
      <svg
        viewBox="0 0 128 128"
        className="w-full h-full -rotate-[225deg]"
        aria-label={`Rata-rata kelembaban tanah ${value != null ? `${value.toFixed(1)}%` : 'belum ada data'}`}
      >
        <circle
          cx="64"
          cy="64"
          r={r}
          fill="none"
          stroke="rgba(255,255,255,0.18)"
          strokeWidth="10"
          strokeDasharray={`${arcLen} ${circ}`}
          strokeLinecap="round"
        />
        {pct > 0 && (
          <circle
            cx="64"
            cy="64"
            r={r}
            fill="none"
            stroke={strokeColor}
            strokeWidth="10"
            strokeDasharray={`${filled} ${circ}`}
            strokeLinecap="round"
            className="transition-all duration-300 ease-out"
          />
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center pt-1">
        <span className="text-3xl font-bold text-white tabular-nums leading-none">
          {value != null ? `${value.toFixed(0)}%` : '--'}
        </span>
        <span className="text-[11px] font-medium text-[#D8E5D3] mt-1">
          Rata-rata Tanah
        </span>
      </div>
    </div>
  );
}

/** Soil zone bar showing live value positioned against the green target band */
function SoilZoneTrack({
  value,
  dryMin,
  wetMax,
}: {
  value?: number;
  dryMin: number;
  wetMax: number;
}) {
  const pct = value == null ? 0 : Math.min(Math.max(value, 0), 100);
  const fillClass =
    value == null
      ? 'bg-[#C8C2B4]'
      : value < dryMin
      ? 'bg-[#B42318]'
      : value > wetMax
      ? 'bg-[#1D5A8A]'
      : 'bg-[#3B7A20]';

  return (
    <div className="relative h-3 w-full rounded-md bg-[#ECE8DC] overflow-hidden">
      {/* Optimal target band backdrop */}
      <div
        className="absolute inset-y-0 bg-[#3B7A20]/15 border-x border-[#3B7A20]/35"
        style={{
          left: `${dryMin}%`,
          width: `${Math.max(wetMax - dryMin, 4)}%`,
        }}
        title={`Target ${dryMin}% - ${wetMax}%`}
      />
      {/* Actual moisture level */}
      <div
        className={`relative h-full rounded-md transition-all duration-300 ease-out ${fillClass}`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

/** Daya PV (W): pakai sol_power_W dari INA219, atau V × I bila tidak dikirim */
function solarPowerOf(r?: SensorRecord | null): number | undefined {
  if (!r) return undefined;
  if (r.sol_power_W != null) return r.sol_power_W;
  if (r.sol_voltage_V != null && r.sol_current_mA != null) {
    return (r.sol_voltage_V * r.sol_current_mA) / 1000;
  }
  return undefined;
}

export default function GreenhouseOnlineDashboard() {
  const [activeTab, setActiveTab] = useState<'monitor' | 'ai' | 'config'>('monitor');
  const [chartTab, setChartTab] = useState<'soil' | 'air' | 'light'>('soil');
  const [solarChartTab, setSolarChartTab] = useState<'power' | 'voltage' | 'current'>('power');
  const [showAllHistory, setShowAllHistory] = useState(false);

  const [deviceId, setDeviceId] = useState('ESP32-GH-001');
  const [readings, setReadings] = useState<SensorRecord[]>([]);
  const [config, setConfig] = useState<CloudGreenhouseConfig>(DEFAULT_CFG);
  const [draft, setDraft] = useState<CloudGreenhouseConfig>(DEFAULT_CFG);
  const [dirty, setDirty] = useState(false);

  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);

  const notify = (ok: boolean, text: string) => {
    setToast({ ok, text });
    setTimeout(() => setToast(null), 4000);
  };

  const fetchAll = useCallback(async () => {
    try {
      const [dataRes, cfgRes] = await Promise.all([
        fetch(`/api/iot/sensor-data?device_id=${encodeURIComponent(deviceId)}&limit=60`),
        fetch(`/api/gh/config?device_id=${encodeURIComponent(deviceId)}`),
      ]);

      if (!dataRes.ok) {
        throw new Error(`Server merespons ${dataRes.status}`);
      }

      const dj = await dataRes.json();
      setReadings(dj.data || []);

      if (cfgRes.ok) {
        const cj = await cfgRes.json();
        if (cj.config) {
          setConfig(cj.config);
          setDraft((prev) => (dirty ? prev : cj.config));
        }
      }
      setFetchError(null);
    } catch (err: any) {
      setFetchError(err?.message || 'Gagal memuat data sensor');
    } finally {
      setLoading(false);
    }
  }, [deviceId, dirty]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  useEffect(() => {
    if (!autoRefresh) return;
    const t = setInterval(fetchAll, 5000);
    return () => clearInterval(t);
  }, [autoRefresh, fetchAll]);

  const latest = readings[0] || null;

  const isOnline = (() => {
    if (!latest?.received_at) return false;
    const diff = Date.now() - new Date(latest.received_at).getTime();
    return diff < Math.max(config.send_interval_ms * 3, 90000);
  })();

  const computeAvg = (r?: SensorRecord | null) => {
    if (!r) return undefined;
    if (r.soil_moisture != null) return r.soil_moisture;
    const vals = [
      r.soil_moisture_1,
      r.soil_moisture_2,
      r.soil_moisture_3,
      r.soil_moisture_4,
      r.soil_moisture_5,
    ].filter(
      (v): v is number => typeof v === 'number' && !isNaN(v)
    );
    if (!vals.length) return undefined;
    return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
  };

  const soilStatus = (v?: number) => {
    if (v == null) {
      return {
        label: 'Kosong',
        cls: 'bg-[#ECE8DC] text-[#4E6254]',
        icon: Sprout,
      };
    }
    if (v < config.soil_dry_min) {
      return {
        label: 'Kering',
        cls: 'bg-[#FDECEB] text-[#B42318]',
        icon: AlertTriangle,
      };
    }
    if (v > config.soil_wet_max) {
      return {
        label: 'Basah',
        cls: 'bg-[#E7F2FA] text-[#1D5A8A]',
        icon: Droplets,
      };
    }
    return {
      label: 'Optimal',
      cls: 'bg-[#E8F3E5] text-[#2E6F24]',
      icon: CheckCircle2,
    };
  };

  const lightLevelLabel = (lux?: number) => {
    if (lux == null) return { label: '--', pct: 0 };
    if (lux < 50) return { label: 'Gelap', pct: 12 };
    if (lux < 500) return { label: 'Teduh', pct: 38 };
    if (lux < 5000) return { label: 'Terang', pct: 72 };
    return { label: 'Terik', pct: 100 };
  };

  const latestAvg = computeAvg(latest);
  const synced = latest?.config_version != null && latest.config_version === config.version;

  const overallState = (() => {
    if (!latest) return { text: 'Menunggu Data', cls: 'bg-white/15 text-white' };
    if (latestAvg != null && latestAvg < config.soil_dry_min) {
      return { text: 'Perlu Siram', cls: 'bg-[#FDECEB] text-[#B42318]' };
    }
    if (latest.temperature_C != null && latest.temperature_C > config.temp_max) {
      return { text: 'Suhu Tinggi', cls: 'bg-[#FEF4DE] text-[#9A5B04]' };
    }
    return { text: 'Kondisi Optimal', cls: 'bg-[#E8F3E5] text-[#1F4D2E]' };
  })();

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/gh/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...draft, device_id: deviceId }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'Gagal menyimpan');
      setConfig(json.config);
      setDraft(json.config);
      setDirty(false);
      notify(true, `Tersimpan (v${json.config.version})`);
    } catch (e: any) {
      notify(false, e.message || 'Gagal menyimpan pengaturan');
    } finally {
      setSaving(false);
    }
  };

  const chartData = readings
    .slice(0, 30)
    .reverse()
    .map((r) => {
      const d = new Date(r.received_at || r.timestamp || '');
      return {
        time: !isNaN(d.getTime())
          ? d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
          : '--',
        temperature: r.temperature_C,
        humidity: r.humidity_,
        soil1: r.soil_moisture_1,
        soil2: r.soil_moisture_2,
        soil3: r.soil_moisture_3,
        soil4: r.soil_moisture_4,
        soil5: r.soil_moisture_5,
        soilAvg: computeAvg(r),
        lux: r.light_lux,
        pvVoltage: r.sol_voltage_V,
        pvCurrent: r.sol_current_mA != null ? r.sol_current_mA / 1000 : undefined,
        pvPower: solarPowerOf(r),
      };
    });

  // --- Solar Monitoring (INA219) ---
  const pvVoltage = latest?.sol_voltage_V;
  const pvCurrentA = latest?.sol_current_mA != null ? latest.sol_current_mA / 1000 : undefined;
  const pvPower = solarPowerOf(latest);
  const solarLive = isOnline && pvVoltage != null;

  // Energi hari ini: integrasi trapesium daya (W) terhadap waktu dari data hari ini yang termuat.
  // Celah antar data > 2 menit diabaikan supaya data yang terputus tidak terhitung berlebihan.
  const solarToday = (() => {
    const todayStr = new Date().toDateString();
    const pts = readings
      .map((r) => ({ t: new Date(r.received_at || r.timestamp || '').getTime(), p: solarPowerOf(r) }))
      .filter(
        (x): x is { t: number; p: number } =>
          !isNaN(x.t) && x.p != null && new Date(x.t).toDateString() === todayStr
      )
      .sort((a, b) => a.t - b.t);
    let wh = 0;
    for (let i = 1; i < pts.length; i++) {
      const dtH = (pts[i].t - pts[i - 1].t) / 3600000;
      if (dtH > 0 && dtH <= 2 / 60) wh += ((pts[i].p + pts[i - 1].p) / 2) * dtH;
    }
    return { kwh: wh / 1000, wh, samples: pts.length };
  })();

  const lightInfo = lightLevelLabel(latest?.light_lux);
  const voltPct =
    latest?.sol_voltage_V != null
      ? Math.min(Math.max(((latest.sol_voltage_V - 3.0) / 11.0) * 100, 5), 100)
      : 0;

  return (
    <>
      <Head>
        <title>Atamagri Greenhouse | Monitoring</title>
      </Head>

      <div className="min-h-screen bg-[#F4F1E7] text-[#173822]">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 bg-[#F4F1E7]/95 backdrop-blur-sm border-b border-[#DFDACE]">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <Link
                href="/"
                className="inline-flex items-center justify-center w-11 h-11 rounded-[10px] bg-white border border-[#DFDACE] hover:bg-[#ECE8DC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F4D2E] transition-colors"
                aria-label="Kembali ke Beranda"
              >
                <ArrowLeft className="w-4 h-4 text-[#1F4D2E]" strokeWidth={1.75} />
              </Link>
              <img
                src="/images/logo.png"
                alt="Atamagri"
                className="h-9 w-auto object-contain"
              />
              <div className="hidden sm:block h-6 w-px bg-[#DFDACE]" />
              <h1 className="font-serif text-lg sm:text-xl font-bold text-[#173822] leading-tight">
                Greenhouse
              </h1>
            </div>

            <div className="flex items-center gap-2">
              <label htmlFor="gh-device-id" className="sr-only">
                ID Perangkat
              </label>
              <input
                id="gh-device-id"
                value={deviceId}
                onChange={(e) => setDeviceId(e.target.value)}
                className="h-11 w-32 sm:w-36 px-3 rounded-[10px] bg-white border border-[#DFDACE] text-xs font-semibold text-[#173822] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#1F4D2E]"
              />

              <span
                className={`inline-flex items-center gap-1.5 h-11 px-3 rounded-[10px] text-xs font-semibold border ${
                  isOnline
                    ? 'bg-[#E8F3E5] text-[#2E6F24] border-[#C5DFBE]'
                    : 'bg-white text-[#4E6254] border-[#DFDACE]'
                }`}
              >
                {isOnline ? (
                  <Wifi className="w-4 h-4" strokeWidth={1.75} />
                ) : (
                  <WifiOff className="w-4 h-4" strokeWidth={1.75} />
                )}
                <span className="hidden sm:inline">{isOnline ? 'Online' : 'Offline'}</span>
              </span>

              <button
                type="button"
                onClick={() => setAutoRefresh((v) => !v)}
                className={`inline-flex items-center gap-1.5 h-11 px-3.5 rounded-[10px] text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F4D2E] ${
                  autoRefresh
                    ? 'bg-[#1F4D2E] text-white hover:bg-[#173822]'
                    : 'bg-white text-[#173822] border border-[#DFDACE] hover:bg-[#ECE8DC]'
                }`}
                aria-pressed={autoRefresh}
              >
                {autoRefresh ? (
                  <Pause className="w-3.5 h-3.5" strokeWidth={2} />
                ) : (
                  <Play className="w-3.5 h-3.5" strokeWidth={2} />
                )}
                <span>{autoRefresh ? 'Live' : 'Jeda'}</span>
              </button>
            </div>
          </div>
        </header>

        <main className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-6">
          {/* Feedback Toast */}
          {toast && (
            <div
              role="status"
              className={`px-4 py-3 rounded-xl border text-sm font-medium flex items-center justify-between ${
                toast.ok
                  ? 'bg-[#E8F3E5] border-[#B8D9B0] text-[#1F4D2E]'
                  : 'bg-[#FDECEB] border-[#F5C2BE] text-[#B42318]'
              }`}
            >
              <span>{toast.text}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="text-xs font-semibold underline ml-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F4D2E] rounded"
              >
                Tutup
              </button>
            </div>
          )}

          {/* Fetch Error State */}
          {fetchError && (
            <div
              role="alert"
              className="px-4 py-3 rounded-[12px] bg-[#FDECEB] border border-[#F5C2BE] text-[#B42318] text-sm flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle className="w-4 h-4 shrink-0" strokeWidth={2} />
                <span>Koneksi bermasalah: {fetchError}</span>
              </div>
              <button
                type="button"
                onClick={fetchAll}
                className="inline-flex items-center gap-1.5 h-9 px-3 rounded-[8px] bg-white border border-[#F5C2BE] text-xs font-semibold text-[#B42318] hover:bg-[#FDF5F5]"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Coba lagi
              </button>
            </div>
          )}

          {/* Segmented View Switcher */}
          <div
            role="tablist"
            aria-label="Menu Greenhouse"
            className="inline-flex max-w-full overflow-x-auto p-1 rounded-[12px] bg-[#ECE8DC] border border-[#DFDACE]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'monitor'}
              onClick={() => setActiveTab('monitor')}
              className={`inline-flex items-center gap-2 h-10 px-3 sm:px-4 whitespace-nowrap rounded-[9px] text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F4D2E] ${
                activeTab === 'monitor'
                  ? 'bg-white text-[#173822]'
                  : 'text-[#4E6254] hover:text-[#173822]'
              }`}
            >
              <Activity className="w-4 h-4" strokeWidth={1.75} />
              Pantau
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'ai'}
              onClick={() => setActiveTab('ai')}
              className={`inline-flex items-center gap-2 h-10 px-3 sm:px-4 whitespace-nowrap rounded-[9px] text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F4D2E] ${
                activeTab === 'ai'
                  ? 'bg-white text-[#173822]'
                  : 'text-[#4E6254] hover:text-[#173822]'
              }`}
            >
              <Bot className="w-4 h-4" strokeWidth={1.75} />
              AI Pompa
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'config'}
              onClick={() => setActiveTab('config')}
              className={`inline-flex items-center gap-2 h-10 px-3 sm:px-4 whitespace-nowrap rounded-[9px] text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F4D2E] ${
                activeTab === 'config'
                  ? 'bg-white text-[#173822]'
                  : 'text-[#4E6254] hover:text-[#173822]'
              }`}
            >
              <SlidersHorizontal className="w-4 h-4" strokeWidth={1.75} />
              Pengaturan
              {dirty && <span className="w-2 h-2 rounded-full bg-[#B42318]" aria-label="Belum disimpan" />}
            </button>
          </div>

          {loading ? (
            /* Loading Skeleton */
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 animate-pulse">
              <div className="lg:col-span-7 h-60 rounded-2xl bg-[#E5E0D2]" />
              <div className="lg:col-span-5 h-60 rounded-2xl bg-[#E5E0D2]" />
              <div className="lg:col-span-4 h-36 rounded-2xl bg-[#E5E0D2]" />
              <div className="lg:col-span-4 h-36 rounded-2xl bg-[#E5E0D2]" />
              <div className="lg:col-span-4 h-36 rounded-2xl bg-[#E5E0D2]" />
            </div>
          ) : activeTab === 'monitor' ? (
            <div className="space-y-6">
              {/* Asymmetric Hero: Live Field Visual (7 col) + Hardware Unit Status (5 col) */}
              <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* Field Visual Panel */}
                <div className="lg:col-span-7 relative rounded-2xl overflow-hidden border border-[#2C5639] min-h-[248px] flex flex-col justify-between">
                  <img
                    src="/images/farm1.png"
                    alt="Area tanam greenhouse"
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                  <div
                    className="absolute inset-0"
                    style={{
                      background:
                        'linear-gradient(108deg, rgba(20,50,30,0.94) 0%, rgba(23,56,34,0.86) 56%, rgba(23,56,34,0.58) 100%)',
                    }}
                  />

                  <div className="relative z-10 p-5 sm:p-6 flex flex-col justify-between h-full gap-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-[8px] text-xs font-semibold ${overallState.cls}`}
                      >
                        <Sprout className="w-3.5 h-3.5" strokeWidth={2} />
                        {overallState.text}
                      </span>

                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#D8E5D3] tabular-nums">
                        <Clock className="w-3.5 h-3.5" strokeWidth={1.75} />
                        {latest?.received_at
                          ? new Date(latest.received_at).toLocaleTimeString('id-ID', {
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                            })
                          : 'Belum ada data'}
                      </span>
                    </div>

                    <div className="flex flex-col sm:flex-row items-center gap-5">
                      <SoilRadialGauge
                        value={latestAvg}
                        dryMin={config.soil_dry_min}
                        wetMax={config.soil_wet_max}
                      />

                      <div className="grid grid-cols-3 gap-2.5 w-full">
                        <div className="bg-[#173822]/70 rounded-[12px] p-3 border border-white/15 min-w-0">
                          <div className="flex items-center gap-1.5 text-[11px] text-[#D8E5D3]">
                            <Thermometer className="w-3.5 h-3.5 text-[#F7E69B] shrink-0" strokeWidth={2} />
                            <span className="truncate">Suhu</span>
                          </div>
                          <div className="text-base sm:text-xl font-bold text-white tabular-nums mt-1.5 leading-tight">
                            {latest?.temperature_C != null ? `${latest.temperature_C.toFixed(1)}°C` : '--'}
                          </div>
                        </div>

                        <div className="bg-[#173822]/70 rounded-[12px] p-3 border border-white/15 min-w-0">
                          <div className="flex items-center gap-1.5 text-[11px] text-[#D8E5D3]">
                            <Droplets className="w-3.5 h-3.5 text-[#93C5FD] shrink-0" strokeWidth={2} />
                            <span className="truncate">Lembab</span>
                          </div>
                          <div className="text-base sm:text-xl font-bold text-white tabular-nums mt-1.5 leading-tight">
                            {latest?.humidity_ != null ? `${latest.humidity_.toFixed(0)}%` : '--'}
                          </div>
                        </div>

                        <div className="bg-[#173822]/70 rounded-[12px] p-3 border border-white/15 min-w-0">
                          <div className="flex items-center gap-1.5 text-[11px] text-[#D8E5D3]">
                            <Sun className="w-3.5 h-3.5 text-[#F7E69B] shrink-0" strokeWidth={2} />
                            <span className="truncate">Cahaya</span>
                          </div>
                          <div className="text-base sm:text-xl font-bold text-white tabular-nums mt-1.5 leading-tight">
                            {latest?.light_lux != null ? `${latest.light_lux.toFixed(0)} lx` : '--'}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Hardware & Power Status Panel */}
                <div className="lg:col-span-5 rounded-2xl bg-white border border-[#DFDACE] p-5 flex items-center gap-4">
                  <div className="w-24 sm:w-28 shrink-0 flex flex-col items-center justify-center bg-[#F4F1E7] rounded-[12px] p-3 border border-[#ECE8DC] self-stretch">
                    <img
                      src="/images/product-sensor.png"
                      alt="Unit Sensor Atamagri"
                      className="h-36 w-auto object-contain"
                    />
                    <span className="mt-2 text-[11px] font-semibold text-[#4E6254] tabular-nums">
                      v{config.version} {latest ? (synced ? '• Sync' : '• Pending') : ''}
                    </span>
                  </div>

                  <div className="flex-1 space-y-3.5 min-w-0">
                    {/* Cellular / WiFi */}
                    <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#ECE8DC]">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <SignalBars csq={latest?.sim_csq} connected={isOnline} />
                        <div className="truncate">
                          <div className="text-xs text-[#4E6254]">Jaringan</div>
                          <div className="text-sm font-semibold text-[#173822] truncate">
                            {latest?.net_mode === 'sim7600'
                              ? `4G ${latest.sim_operator || 'SIM7600'}`
                              : latest?.net_mode === 'wifi'
                              ? 'WiFi'
                              : 'Menunggu'}
                          </div>
                        </div>
                      </div>
                      {latest?.sim_csq != null && (
                        <span className="text-xs font-semibold px-2 py-0.5 rounded-md bg-[#F4F1E7] text-[#1F4D2E] tabular-nums">
                          CSQ {latest.sim_csq}
                        </span>
                      )}
                    </div>

                    {/* Power INA219 */}
                    <div className="pb-3 border-b border-[#ECE8DC]">
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="inline-flex items-center gap-1.5 text-xs text-[#4E6254]">
                          <Zap className="w-3.5 h-3.5 text-[#9A5B04]" strokeWidth={2} />
                          Daya
                        </span>
                        <span className="text-sm font-bold text-[#173822] tabular-nums">
                          {latest?.sol_voltage_V != null ? `${latest.sol_voltage_V.toFixed(2)} V` : '--'}
                        </span>
                      </div>
                      <div className="h-2 rounded-md bg-[#ECE8DC] overflow-hidden">
                        <div
                          className="h-full bg-[#3B7A20] rounded-md transition-all duration-300"
                          style={{ width: `${voltPct}%` }}
                        />
                      </div>
                      <div className="flex justify-between text-[11px] text-[#4E6254] mt-1 tabular-nums">
                        <span>{latest?.sol_current_mA != null ? `${latest.sol_current_mA.toFixed(0)} mA` : '-- mA'}</span>
                        <span>{latest?.sol_power_W != null ? `${latest.sol_power_W.toFixed(2)} W` : '-- W'}</span>
                      </div>
                    </div>

                    {/* Relay State */}
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-xs text-[#4E6254]">
                        <Power className="w-3.5 h-3.5" strokeWidth={2} />
                        Pompa / Relay
                      </span>
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold ${
                          latest?.relay_on
                            ? 'bg-[#E8F3E5] text-[#2E6F24]'
                            : 'bg-[#ECE8DC] text-[#4E6254]'
                        }`}
                      >
                        <span
                          className={`w-2 h-2 rounded-full ${
                            latest?.relay_on ? 'bg-[#3B7A20]' : 'bg-[#8C9990]'
                          }`}
                        />
                        {latest?.relay_on == null ? '--' : latest.relay_on ? 'ON' : 'OFF'}
                      </span>
                    </div>
                  </div>
                </div>
              </section>

              {/* Empty State Notice when no telemetry yet */}
              {readings.length === 0 && (
                <section className="rounded-2xl bg-white border border-[#DFDACE] p-6 flex flex-col sm:flex-row items-center gap-5">
                  <img
                    src="/images/sensor_suhu_dan_kelembapan-removebg-preview.png"
                    alt="Sensor Greenhouse Atamagri"
                    className="w-20 h-20 object-contain shrink-0"
                  />
                  <div className="text-center sm:text-left">
                    <h2 className="font-serif text-base font-bold text-[#173822]">
                      Belum ada pembacaan dari {deviceId}
                    </h2>
                    <p className="text-sm text-[#4E6254] mt-1">
                      Nyalakan ESP32 lalu sambungkan SIM7600 4G atau WiFi lewat <code className="px-1.5 py-0.5 rounded bg-[#F4F1E7] text-[#1F4D2E] font-semibold">http://atamagri.gh</code>.
                    </p>
                  </div>
                </section>
              )}

              {/* 5 Soil Zones (1-3 sensor asli, 4-5 dummy) with Visual Optimal Band */}
              <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-serif text-base font-bold text-[#173822] flex items-center gap-2">
                    <Sprout className="w-4 h-4 text-[#3B7A20]" strokeWidth={2} />
                    Kelembaban Tanah
                  </h2>
                  <span className="inline-flex items-center gap-2 text-xs font-medium text-[#4E6254] tabular-nums">
                    <span className="w-3 h-2 rounded-sm bg-[#3B7A20]/25 border border-[#3B7A20]/45" />
                    Ideal {config.soil_dry_min}% - {config.soil_wet_max}%
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
                  {[
                    { idx: 1, lbl: config.label_1, v: latest?.soil_moisture_1, adc: latest?.soil_adc_1, dummy: false },
                    { idx: 2, lbl: config.label_2, v: latest?.soil_moisture_2, adc: latest?.soil_adc_2, dummy: false },
                    { idx: 3, lbl: config.label_3, v: latest?.soil_moisture_3, adc: latest?.soil_adc_3, dummy: false },
                    { idx: 4, lbl: config.label_4, v: latest?.soil_moisture_4, adc: latest?.soil_adc_4, dummy: true },
                    { idx: 5, lbl: config.label_5, v: latest?.soil_moisture_5, adc: latest?.soil_adc_5, dummy: true },
                  ].map((s) => {
                    const st = soilStatus(s.v);
                    const StatusIcon = st.icon;
                    return (
                      <div
                        key={s.idx}
                        className="rounded-2xl bg-white border border-[#DFDACE] p-4 space-y-3"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="text-sm font-semibold text-[#173822] truncate"
                            title={s.lbl}
                          >
                            {s.lbl}
                          </span>
                          {s.dummy && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#ECE8DC] text-[#4E6254] shrink-0">
                              Dummy
                            </span>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span className="text-3xl font-bold text-[#173822] tabular-nums">
                            {s.v != null ? `${s.v.toFixed(0)}%` : '--'}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold shrink-0 ${st.cls}`}
                          >
                            <StatusIcon className="w-3 h-3" strokeWidth={2} />
                            {st.label}
                          </span>
                        </div>

                        <SoilZoneTrack
                          value={s.v}
                          dryMin={config.soil_dry_min}
                          wetMax={config.soil_wet_max}
                        />
                        <div className="text-xs text-[#4E6254] tabular-nums">
                          ADC {s.adc ?? '--'}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Microclimate & Light Visual Strip */}
              <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-2xl bg-white border border-[#DFDACE] p-4 flex items-center gap-4">
                  <div className="w-16 h-16 rounded-[12px] bg-[#F4F1E7] border border-[#ECE8DC] flex items-center justify-center shrink-0 p-2">
                    <img
                      src="/images/sensor_suhu_dan_kelembapan-removebg-preview.png"
                      alt="Sensor udara DHT22"
                      className="w-full h-full object-contain"
                    />
                  </div>
                  <div className="flex-1 grid grid-cols-2 gap-3">
                    <div>
                      <div className="text-xs text-[#4E6254] flex items-center gap-1">
                        <Thermometer className="w-3.5 h-3.5 text-[#B42318]" strokeWidth={2} />
                        Suhu
                      </div>
                      <div className="text-2xl font-bold text-[#173822] tabular-nums mt-0.5">
                        {latest?.temperature_C != null ? `${latest.temperature_C.toFixed(1)}°C` : '--'}
                      </div>
                      <div className="text-[11px] text-[#4E6254] tabular-nums">
                        Max {config.temp_max}°C
                      </div>
                    </div>
                    <div className="border-l border-[#ECE8DC] pl-3">
                      <div className="text-xs text-[#4E6254] flex items-center gap-1">
                        <Droplets className="w-3.5 h-3.5 text-[#1D5A8A]" strokeWidth={2} />
                        Kelembaban
                      </div>
                      <div className="text-2xl font-bold text-[#173822] tabular-nums mt-0.5">
                        {latest?.humidity_ != null ? `${latest.humidity_.toFixed(0)}%` : '--'}
                      </div>
                      <div className="text-[11px] text-[#4E6254] tabular-nums">
                        Max {config.humidity_max}%
                      </div>
                    </div>
                  </div>
                </div>

                <div className="rounded-2xl bg-white border border-[#DFDACE] p-4 flex items-center gap-4">
                  <div className="w-16 h-16 rounded-[12px] bg-[#F7E69B] flex items-center justify-center shrink-0">
                    <Sun className="w-8 h-8 text-[#5C4706]" strokeWidth={1.75} />
                  </div>
                  <div className="flex-1 space-y-2">
                    <div className="flex items-baseline justify-between">
                      <span className="text-xs font-medium text-[#4E6254]">Intensitas Cahaya</span>
                      <span className="text-xs font-semibold px-2 py-0.5 rounded-md bg-[#F7E69B]/70 text-[#5C4706]">
                        {lightInfo.label}
                      </span>
                    </div>
                    <div className="text-2xl font-bold text-[#173822] tabular-nums leading-none">
                      {latest?.light_lux != null ? `${latest.light_lux.toFixed(0)} lux` : '--'}
                    </div>
                    <div className="h-2 rounded-md bg-[#ECE8DC] overflow-hidden">
                      <div
                        className="h-full bg-[#C48A10] rounded-md transition-all duration-300"
                        style={{ width: `${lightInfo.pct}%` }}
                      />
                    </div>
                  </div>
                </div>
              </section>

              {/* Solar Monitoring (Panel Surya / INA219) */}
              <section className="rounded-2xl bg-white border border-[#DFDACE] p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="font-serif text-base font-bold text-[#173822] flex items-center gap-2">
                      <Sun className="w-4 h-4 text-[#C48A10]" strokeWidth={2} />
                      Solar Monitoring
                    </h2>
                    <p className="text-xs text-[#4E6254] mt-0.5">
                      Pantau karakteristik keluaran panel surya.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold ${
                        solarLive ? 'bg-[#E8F3E5] text-[#2E6F24]' : 'bg-[#ECE8DC] text-[#4E6254]'
                      }`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${solarLive ? 'bg-[#3B7A20]' : 'bg-[#8C9990]'}`}
                      />
                      {solarLive ? 'Live' : 'Menunggu data'}
                    </span>
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#F4F1E7] border border-[#ECE8DC] text-xs font-semibold text-[#4E6254] tabular-nums">
                      <Clock className="w-3.5 h-3.5" strokeWidth={1.75} />
                      {latest?.received_at
                        ? new Date(latest.received_at).toLocaleTimeString('id-ID', {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })
                        : '--'}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  {[
                    {
                      key: 'v',
                      title: 'Tegangan PV',
                      unit: 'V',
                      value: pvVoltage != null ? pvVoltage.toFixed(2) : '--',
                      note: 'Tegangan keluaran panel',
                      icon: Gauge,
                    },
                    {
                      key: 'a',
                      title: 'Arus PV',
                      unit: 'A',
                      value: pvCurrentA != null ? pvCurrentA.toFixed(3) : '--',
                      note: 'Arus keluaran panel',
                      icon: Activity,
                    },
                    {
                      key: 'w',
                      title: 'Daya PV',
                      unit: 'W',
                      value: pvPower != null ? pvPower.toFixed(2) : '--',
                      note: 'V × I',
                      icon: Zap,
                    },
                    {
                      key: 'e',
                      title: 'Energi hari ini',
                      unit: solarToday.kwh >= 0.1 ? 'kWh' : 'Wh',
                      value:
                        solarToday.samples < 2
                          ? '--'
                          : solarToday.kwh >= 0.1
                          ? solarToday.kwh.toFixed(2)
                          : solarToday.wh.toFixed(2),
                      note: `Estimasi dari ${solarToday.samples} data hari ini`,
                      icon: BatteryCharging,
                    },
                  ].map((c) => {
                    const Icon = c.icon;
                    return (
                      <div
                        key={c.key}
                        className="rounded-[14px] bg-[#F4F1E7] border border-[#ECE8DC] p-4 flex flex-col gap-2 min-w-0"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-medium text-[#4E6254] leading-tight min-w-0">{c.title}</span>
                          <span className="w-8 h-8 rounded-[9px] bg-white border border-[#ECE8DC] flex items-center justify-center shrink-0">
                            <Icon className="w-4 h-4 text-[#9A5B04]" strokeWidth={2} />
                          </span>
                        </div>
                        <div className="flex items-baseline gap-1">
                          <span className="text-2xl sm:text-3xl font-bold text-[#173822] tabular-nums leading-none">
                            {c.value}
                          </span>
                          <span className="text-sm font-semibold text-[#4E6254]">{c.unit}</span>
                        </div>
                        <span className="text-[11px] text-[#4E6254] leading-snug">{c.note}</span>
                      </div>
                    );
                  })}
                </div>

                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-[#173822]">Kurva keluaran panel</h3>
                    <div className="inline-flex p-1 rounded-[10px] bg-[#F4F1E7] border border-[#ECE8DC]">
                      {(
                        [
                          { id: 'power', label: 'Daya' },
                          { id: 'voltage', label: 'Tegangan' },
                          { id: 'current', label: 'Arus' },
                        ] as const
                      ).map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setSolarChartTab(t.id)}
                          className={`h-8 px-3 rounded-[7px] text-xs font-semibold transition-colors ${
                            solarChartTab === t.id
                              ? 'bg-[#1F4D2E] text-white'
                              : 'text-[#4E6254] hover:text-[#173822]'
                          }`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {chartData.filter((d) => d.pvVoltage != null || d.pvPower != null).length < 2 ? (
                    <div className="h-48 flex items-center justify-center text-sm text-[#4E6254] rounded-[12px] bg-[#F4F1E7] border border-[#ECE8DC]">
                      Menunggu minimal 2 data panel surya untuk menampilkan kurva.
                    </div>
                  ) : (
                    <div className="h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={chartData}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#ECE8DC" />
                          <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#4E6254' }} />
                          <YAxis tick={{ fontSize: 11, fill: '#4E6254' }} />
                          <Tooltip
                            contentStyle={{
                              backgroundColor: '#FFFFFF',
                              borderColor: '#DFDACE',
                              borderRadius: '10px',
                              fontSize: '12px',
                            }}
                          />
                          <Area
                            type="monotone"
                            dataKey={
                              solarChartTab === 'power'
                                ? 'pvPower'
                                : solarChartTab === 'voltage'
                                ? 'pvVoltage'
                                : 'pvCurrent'
                            }
                            name={
                              solarChartTab === 'power'
                                ? 'Daya (W)'
                                : solarChartTab === 'voltage'
                                ? 'Tegangan (V)'
                                : 'Arus (A)'
                            }
                            stroke="#C48A10"
                            fill="#F7E69B"
                            fillOpacity={0.55}
                            strokeWidth={2}
                          />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </div>
              </section>

              {/* Single Clean Tabbed Trend Chart */}
              <section className="rounded-2xl bg-white border border-[#DFDACE] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="font-serif text-base font-bold text-[#173822]">
                    Grafik Tren
                  </h2>
                  <div className="inline-flex p-1 rounded-[10px] bg-[#F4F1E7] border border-[#ECE8DC]">
                    {(
                      [
                        { id: 'soil', label: 'Tanah' },
                        { id: 'air', label: 'Udara' },
                        { id: 'light', label: 'Cahaya' },
                      ] as const
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setChartTab(t.id)}
                        className={`h-8 px-3 rounded-[7px] text-xs font-semibold transition-colors ${
                          chartTab === t.id
                            ? 'bg-[#1F4D2E] text-white'
                            : 'text-[#4E6254] hover:text-[#173822]'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>

                {chartData.length < 2 ? (
                  <div className="h-56 flex items-center justify-center text-sm text-[#4E6254]">
                    Menunggu minimal 2 data untuk menampilkan grafik.
                  </div>
                ) : (
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      {chartTab === 'soil' ? (
                        <LineChart data={chartData}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#ECE8DC" />
                          <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#4E6254' }} />
                          <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#4E6254' }} />
                          <Tooltip
                            contentStyle={{
                              backgroundColor: '#FFFFFF',
                              borderColor: '#DFDACE',
                              borderRadius: '10px',
                              fontSize: '12px',
                            }}
                          />
                          <Line type="monotone" dataKey="soil1" stroke="#1F4D2E" name={config.label_1} strokeWidth={2} dot={false} />
                          <Line type="monotone" dataKey="soil2" stroke="#3B7A20" name={config.label_2} strokeWidth={2} dot={false} />
                          <Line type="monotone" dataKey="soil3" stroke="#7AA34B" name={config.label_3} strokeWidth={2} dot={false} />
                          <Line type="monotone" dataKey="soil4" stroke="#A3B86C" name={config.label_4} strokeWidth={2} dot={false} />
                          <Line type="monotone" dataKey="soil5" stroke="#C9B458" name={config.label_5} strokeWidth={2} dot={false} />
                        </LineChart>
                      ) : chartTab === 'air' ? (
                        <LineChart data={chartData}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#ECE8DC" />
                          <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#4E6254' }} />
                          <YAxis tick={{ fontSize: 11, fill: '#4E6254' }} />
                          <Tooltip
                            contentStyle={{
                              backgroundColor: '#FFFFFF',
                              borderColor: '#DFDACE',
                              borderRadius: '10px',
                              fontSize: '12px',
                            }}
                          />
                          <Line type="monotone" dataKey="temperature" stroke="#B42318" name="Suhu (°C)" strokeWidth={2} dot={false} />
                          <Line type="monotone" dataKey="humidity" stroke="#1D5A8A" name="Lembab (%)" strokeWidth={2} dot={false} />
                        </LineChart>
                      ) : (
                        <AreaChart data={chartData}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#ECE8DC" />
                          <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#4E6254' }} />
                          <YAxis tick={{ fontSize: 11, fill: '#4E6254' }} />
                          <Tooltip
                            contentStyle={{
                              backgroundColor: '#FFFFFF',
                              borderColor: '#DFDACE',
                              borderRadius: '10px',
                              fontSize: '12px',
                            }}
                          />
                          <Area
                            type="monotone"
                            dataKey="lux"
                            stroke="#C48A10"
                            fill="#F7E69B"
                            fillOpacity={0.55}
                            name="Cahaya (lux)"
                            strokeWidth={2}
                          />
                        </AreaChart>
                      )}
                    </ResponsiveContainer>
                  </div>
                )}
              </section>

              {/* Compact Data History Table */}
              {readings.length > 0 && (
                <section className="rounded-2xl bg-white border border-[#DFDACE] overflow-hidden">
                  <div className="px-5 py-3.5 flex items-center justify-between border-b border-[#ECE8DC]">
                    <h2 className="font-serif text-base font-bold text-[#173822]">
                      Riwayat ({readings.length})
                    </h2>
                    {readings.length > 8 && (
                      <button
                        type="button"
                        onClick={() => setShowAllHistory((v) => !v)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#1F4D2E] hover:underline"
                      >
                        {showAllHistory ? 'Ringkas' : 'Lihat lebih banyak'}
                        {showAllHistory ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                      </button>
                    )}
                  </div>
                  <div className="overflow-x-auto">
                    <table className="min-w-full text-xs sm:text-sm">
                      <thead className="bg-[#F4F1E7] text-[#4E6254]">
                        <tr>
                          <th className="px-4 py-2.5 text-left font-semibold">Waktu</th>
                          <th className="px-4 py-2.5 text-right font-semibold">Tanah</th>
                          <th className="px-4 py-2.5 text-right font-semibold">Suhu</th>
                          <th className="px-4 py-2.5 text-right font-semibold">Lembab</th>
                          <th className="px-4 py-2.5 text-right font-semibold">Cahaya</th>
                          <th className="px-4 py-2.5 text-right font-semibold">Tegangan</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#ECE8DC]">
                        {readings.slice(0, showAllHistory ? 25 : 8).map((r) => {
                          const avg = computeAvg(r);
                          return (
                            <tr key={r.id} className="hover:bg-[#FAF8F2]">
                              <td className="px-4 py-2.5 whitespace-nowrap text-[#4E6254] tabular-nums">
                                {new Date(r.received_at || r.timestamp || '').toLocaleTimeString('id-ID', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  second: '2-digit',
                                })}
                              </td>
                              <td className="px-4 py-2.5 text-right font-semibold text-[#1F4D2E] tabular-nums">
                                {avg != null ? `${avg.toFixed(1)}%` : '--'}
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums">
                                {r.temperature_C != null ? `${r.temperature_C.toFixed(1)}°C` : '--'}
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums">
                                {r.humidity_ != null ? `${r.humidity_.toFixed(0)}%` : '--'}
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums">
                                {r.light_lux != null ? `${r.light_lux.toFixed(0)} lx` : '--'}
                              </td>
                              <td className="px-4 py-2.5 text-right tabular-nums">
                                {r.sol_voltage_V != null ? `${r.sol_voltage_V.toFixed(2)}V` : '--'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
            </div>
          ) : activeTab === 'ai' ? (
            <AiPumpPanel
              deviceId={deviceId}
              config={config}
              latest={latest}
              isOnline={isOnline}
              onChanged={fetchAll}
              notify={notify}
            />
          ) : (
            /* Settings & Calibration View */
            <div className="space-y-5">
              {/* Soil Calibration */}
              <section className="rounded-2xl bg-white border border-[#DFDACE] p-5 space-y-4">
                <div>
                  <h2 className="font-serif text-base font-bold text-[#173822]">
                    Kalibrasi Sensor Tanah
                  </h2>
                  <p className="text-xs text-[#4E6254] mt-0.5">
                    Sensor 4 &amp; 5 masih dummy: nilainya disimpan, tapi baru dipakai setelah firmware ESP32 mendukung sensor tersebut.
                  </p>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {(
                    [
                      { idx: 1, dk: 'dry_1', wk: 'wet_1', adc: latest?.soil_adc_1, lbl: draft.label_1, dummy: false },
                      { idx: 2, dk: 'dry_2', wk: 'wet_2', adc: latest?.soil_adc_2, lbl: draft.label_2, dummy: false },
                      { idx: 3, dk: 'dry_3', wk: 'wet_3', adc: latest?.soil_adc_3, lbl: draft.label_3, dummy: false },
                      { idx: 4, dk: 'dry_4', wk: 'wet_4', adc: latest?.soil_adc_4, lbl: draft.label_4, dummy: true },
                      { idx: 5, dk: 'dry_5', wk: 'wet_5', adc: latest?.soil_adc_5, lbl: draft.label_5, dummy: true },
                    ] as const
                  ).map((s) => (
                    <div key={s.idx} className="rounded-[12px] bg-[#F4F1E7] border border-[#ECE8DC] p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2 text-sm font-semibold">
                        <span className="flex items-center gap-1.5 min-w-0">
                          <span className="truncate" title={s.lbl}>{s.lbl}</span>
                          {s.dummy && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white border border-[#ECE8DC] text-[#4E6254] shrink-0">
                              Dummy
                            </span>
                          )}
                        </span>
                        <span className="text-xs text-[#4E6254] tabular-nums">ADC {s.adc ?? '--'}</span>
                      </div>
                      <div className="space-y-1">
                        <label htmlFor={`dry-${s.idx}`} className="text-xs font-medium text-[#4E6254]">
                          Kering (0%)
                        </label>
                        <div className="flex gap-2">
                          <input
                            id={`dry-${s.idx}`}
                            type="number"
                            value={draft[s.dk]}
                            onChange={(e) => {
                              setDraft({ ...draft, [s.dk]: Number(e.target.value) });
                              setDirty(true);
                            }}
                            className="h-11 w-full px-3 rounded-[10px] bg-white border border-[#DFDACE] text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-[#1F4D2E]"
                          />
                          <button
                            type="button"
                            disabled={s.adc == null}
                            onClick={() => {
                              if (s.adc != null) {
                                setDraft({ ...draft, [s.dk]: s.adc });
                                setDirty(true);
                              }
                            }}
                            className="h-11 px-3 rounded-[10px] bg-white border border-[#DFDACE] text-xs font-semibold text-[#1F4D2E] hover:bg-[#ECE8DC] disabled:opacity-40 shrink-0"
                          >
                            Ambil
                          </button>
                        </div>
                      </div>
                      <div className="space-y-1">
                        <label htmlFor={`wet-${s.idx}`} className="text-xs font-medium text-[#4E6254]">
                          Basah (100%)
                        </label>
                        <div className="flex gap-2">
                          <input
                            id={`wet-${s.idx}`}
                            type="number"
                            value={draft[s.wk]}
                            onChange={(e) => {
                              setDraft({ ...draft, [s.wk]: Number(e.target.value) });
                              setDirty(true);
                            }}
                            className="h-11 w-full px-3 rounded-[10px] bg-white border border-[#DFDACE] text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-[#1F4D2E]"
                          />
                          <button
                            type="button"
                            disabled={s.adc == null}
                            onClick={() => {
                              if (s.adc != null) {
                                setDraft({ ...draft, [s.wk]: s.adc });
                                setDirty(true);
                              }
                            }}
                            className="h-11 px-3 rounded-[10px] bg-white border border-[#DFDACE] text-xs font-semibold text-[#1F4D2E] hover:bg-[#ECE8DC] disabled:opacity-40 shrink-0"
                          >
                            Ambil
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              {/* Thresholds & Device Labels */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <section className="rounded-2xl bg-white border border-[#DFDACE] p-5 space-y-4">
                  <h2 className="font-serif text-base font-bold text-[#173822]">
                    Batas Ideal
                  </h2>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label htmlFor="cfg-dry-min" className="text-xs font-medium text-[#4E6254]">
                        Tanah Min (%)
                      </label>
                      <input
                        id="cfg-dry-min"
                        type="number"
                        value={draft.soil_dry_min}
                        onChange={(e) => {
                          setDraft({ ...draft, soil_dry_min: Number(e.target.value) });
                          setDirty(true);
                        }}
                        className="h-11 w-full px-3 rounded-[10px] bg-[#F4F1E7] border border-[#DFDACE] text-sm tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1F4D2E]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="cfg-wet-max" className="text-xs font-medium text-[#4E6254]">
                        Tanah Max (%)
                      </label>
                      <input
                        id="cfg-wet-max"
                        type="number"
                        value={draft.soil_wet_max}
                        onChange={(e) => {
                          setDraft({ ...draft, soil_wet_max: Number(e.target.value) });
                          setDirty(true);
                        }}
                        className="h-11 w-full px-3 rounded-[10px] bg-[#F4F1E7] border border-[#DFDACE] text-sm tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1F4D2E]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="cfg-temp-max" className="text-xs font-medium text-[#4E6254]">
                        Suhu Max (°C)
                      </label>
                      <input
                        id="cfg-temp-max"
                        type="number"
                        value={draft.temp_max}
                        onChange={(e) => {
                          setDraft({ ...draft, temp_max: Number(e.target.value) });
                          setDirty(true);
                        }}
                        className="h-11 w-full px-3 rounded-[10px] bg-[#F4F1E7] border border-[#DFDACE] text-sm tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1F4D2E]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="cfg-hum-max" className="text-xs font-medium text-[#4E6254]">
                        Lembab Max (%)
                      </label>
                      <input
                        id="cfg-hum-max"
                        type="number"
                        value={draft.humidity_max}
                        onChange={(e) => {
                          setDraft({ ...draft, humidity_max: Number(e.target.value) });
                          setDirty(true);
                        }}
                        className="h-11 w-full px-3 rounded-[10px] bg-[#F4F1E7] border border-[#DFDACE] text-sm tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1F4D2E]"
                      />
                    </div>
                  </div>
                </section>

                <section className="rounded-2xl bg-white border border-[#DFDACE] p-5 space-y-4">
                  <h2 className="font-serif text-base font-bold text-[#173822]">
                    Label &amp; Interval
                  </h2>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label htmlFor="cfg-interval" className="text-xs font-medium text-[#4E6254]">
                        Interval Kirim (ms)
                      </label>
                      <input
                        id="cfg-interval"
                        type="number"
                        min={5000}
                        max={300000}
                        step={1000}
                        value={draft.send_interval_ms}
                        onChange={(e) => {
                          setDraft({ ...draft, send_interval_ms: Number(e.target.value) });
                          setDirty(true);
                        }}
                        className="h-11 w-full px-3 rounded-[10px] bg-[#F4F1E7] border border-[#DFDACE] text-sm tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1F4D2E]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="cfg-lbl1" className="text-xs font-medium text-[#4E6254]">
                        Label Zona 1
                      </label>
                      <input
                        id="cfg-lbl1"
                        value={draft.label_1}
                        onChange={(e) => {
                          setDraft({ ...draft, label_1: e.target.value });
                          setDirty(true);
                        }}
                        className="h-11 w-full px-3 rounded-[10px] bg-[#F4F1E7] border border-[#DFDACE] text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1F4D2E]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="cfg-lbl2" className="text-xs font-medium text-[#4E6254]">
                        Label Zona 2
                      </label>
                      <input
                        id="cfg-lbl2"
                        value={draft.label_2}
                        onChange={(e) => {
                          setDraft({ ...draft, label_2: e.target.value });
                          setDirty(true);
                        }}
                        className="h-11 w-full px-3 rounded-[10px] bg-[#F4F1E7] border border-[#DFDACE] text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1F4D2E]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="cfg-lbl3" className="text-xs font-medium text-[#4E6254]">
                        Label Zona 3
                      </label>
                      <input
                        id="cfg-lbl3"
                        value={draft.label_3}
                        onChange={(e) => {
                          setDraft({ ...draft, label_3: e.target.value });
                          setDirty(true);
                        }}
                        className="h-11 w-full px-3 rounded-[10px] bg-[#F4F1E7] border border-[#DFDACE] text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1F4D2E]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="cfg-lbl4" className="text-xs font-medium text-[#4E6254]">
                        Label Zona 4
                      </label>
                      <input
                        id="cfg-lbl4"
                        value={draft.label_4}
                        onChange={(e) => {
                          setDraft({ ...draft, label_4: e.target.value });
                          setDirty(true);
                        }}
                        className="h-11 w-full px-3 rounded-[10px] bg-[#F4F1E7] border border-[#DFDACE] text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1F4D2E]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="cfg-lbl5" className="text-xs font-medium text-[#4E6254]">
                        Label Zona 5
                      </label>
                      <input
                        id="cfg-lbl5"
                        value={draft.label_5}
                        onChange={(e) => {
                          setDraft({ ...draft, label_5: e.target.value });
                          setDirty(true);
                        }}
                        className="h-11 w-full px-3 rounded-[10px] bg-[#F4F1E7] border border-[#DFDACE] text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1F4D2E]"
                      />
                    </div>
                  </div>
                </section>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={saving}
                  className="inline-flex items-center gap-2 h-11 px-5 rounded-[10px] bg-[#1F4D2E] text-white text-sm font-semibold hover:bg-[#173822] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F4D2E] focus-visible:ring-offset-2 focus-visible:ring-offset-[#F4F1E7] transition-colors"
                >
                  <Save className="w-4 h-4" strokeWidth={2} />
                  {saving ? 'Menyimpan...' : 'Simpan Pengaturan'}
                </button>
              </div>
            </div>
          )}
        </main>
      </div>
    </>
  );
}
