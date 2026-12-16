import React, { useState, useEffect, useCallback, useRef } from 'react';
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
  RefreshCw,
  Gauge,
  BatteryCharging,
  Bot,
  FlaskConical,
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
import type { CloudGreenhouseConfig } from '../../pages/api/gh/config';
import AiPumpPanel from './AiPumpPanel';
import { AlertList } from './AiPumpInsights';
import GreenhouseProfileSettings from './GreenhouseProfileSettings';
import { plantLabel } from '../../lib/gh-plant-profile';
import { DEFAULT_LIMITS, assessSoil, buildAlerts } from '../../lib/gh-pump-logic';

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
  ph?: number;
  soil_ph?: number;
  sol_voltage_V?: number;
  sol_current_mA?: number;
  sol_power_W?: number;
  power_source?: string;
  ina_valid?: boolean;
  ina_reversed?: boolean;
  solar_energy_wh?: number;
  load_voltage_V?: number;
  load_current_mA?: number;
  load_power_W?: number;
  load_source?: string;
  load_energy_wh?: number;
  net_power_W?: number;
  backup_ratio_pct?: number;
  backup_status?: string;
  esp_vdd_V?: number;
  sim_vbat_V?: number;
  relay_on?: boolean;
  net_mode?: string;
  sim_csq?: number;
  sim_operator?: string;
  config_version?: number;
}

const DEFAULT_CFG: CloudGreenhouseConfig = {
  device_id: 'ESP32-GH-001',
  send_interval_ms: 10000,
  web_refresh_sec: 10,
  fetch_now_seq: 0,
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
  pln_tariff_idr: 1444.7,
  label_1: 'Zona 1',
  label_2: 'Zona 2',
  label_3: 'Zona 3',
  label_4: 'Soil Sensor 4',
  label_5: 'Soil Sensor 5',
  pump_mode: 'local',
  pump_on: false,
  ...DEFAULT_LIMITS,
  pump_flow_lpm: 0,
  ai_strategy: 'llm',
  crop_type: '',
  growth_stage: '',
  growing_medium: '',
  latitude: null,
  longitude: null,
  version: 1,
  updated_at: '',
};

function round2(v: number): number {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

function fmtNum(v?: number | null, fallback = '--'): string {
  if (v == null || !Number.isFinite(v)) return fallback;
  return String(round2(v));
}

function fmtRupiah(v?: number | null, signed = false): string {
  if (v == null || !Number.isFinite(v)) return 'Rp --';
  const sign = v < 0 ? '-' : signed && v > 0 ? '+' : '';
  const abs = Math.abs(v);
  if (abs === 0) return 'Rp 0';
  if (abs >= 100) {
    return `${sign}Rp ${Math.round(abs).toLocaleString('id-ID')}`;
  }
  return `${sign}Rp ${abs.toLocaleString('id-ID', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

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
            bar <= level ? 'bg-green-600' : 'bg-gray-300'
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
        aria-label={`Rata-rata kelembaban tanah ${value != null ? `${fmtNum(value)}%` : 'belum ada data'}`}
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
          {value != null ? `${fmtNum(value)}%` : '--'}
        </span>
        <span className="text-[11px] font-medium text-green-100 mt-1">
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
      ? 'bg-gray-300'
      : value < dryMin
      ? 'bg-red-600'
      : value > wetMax
      ? 'bg-blue-600'
      : 'bg-green-600';

  return (
    <div className="relative h-3 w-full rounded-md bg-gray-100 overflow-hidden">
      {/* Optimal target band backdrop */}
      <div
        className="absolute inset-y-0 bg-green-600/15 border-x border-green-600/35"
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
  if (r.sol_power_W != null && Number.isFinite(r.sol_power_W)) return round2(r.sol_power_W);
  if (r.sol_voltage_V != null && r.sol_current_mA != null) {
    return round2((r.sol_voltage_V * r.sol_current_mA) / 1000);
  }
  return undefined;
}

export default function GreenhouseDashboard({ embedded = false }: { embedded?: boolean }) {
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
  const [pumpBusy, setPumpBusy] = useState(false);
  const [fetchingNow, setFetchingNow] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);

  const refreshIntervalSec = Math.min(Math.max(Math.round(config.web_refresh_sec || 10), 5), 300);
  const [countdownSec, setCountdownSec] = useState<number>(10);
  const nextRefreshAtRef = useRef<number>(Date.now() + 10000);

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

  const fetchAllRef = useRef(fetchAll);
  fetchAllRef.current = fetchAll;

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  useEffect(() => {
    nextRefreshAtRef.current = Date.now() + refreshIntervalSec * 1000;
    setCountdownSec(refreshIntervalSec);
  }, [refreshIntervalSec, deviceId]);

  useEffect(() => {
    if (!autoRefresh) return;
    nextRefreshAtRef.current = Date.now() + refreshIntervalSec * 1000;
    setCountdownSec(refreshIntervalSec);
    const t = setInterval(() => {
      const rem = Math.ceil((nextRefreshAtRef.current - Date.now()) / 1000);
      if (rem <= 0) {
        nextRefreshAtRef.current = Date.now() + refreshIntervalSec * 1000;
        setCountdownSec(refreshIntervalSec);
        fetchAllRef.current();
      } else {
        setCountdownSec(rem);
      }
    }, 1000);
    return () => clearInterval(t);
  }, [autoRefresh, refreshIntervalSec]);

  const handleFetchNow = async () => {
    if (fetchingNow) return;
    setFetchingNow(true);
    const prevId = latest?.id || '';
    const prevTs = latest?.received_at || latest?.timestamp || '';
    try {
      const cmdRes = await fetch('/api/gh/fetch-now', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: deviceId }),
      });
      const cmdJson = await cmdRes.json().catch(() => null);
      if (!cmdRes.ok || !cmdJson?.success) {
        throw new Error(cmdJson?.error || 'Gagal mengirim perintah ambil data');
      }

      // Tunggu data baru dari ESP32 hingga ~15 detik (polling cepat tiap 1.5 detik)
      const deadline = Date.now() + 15000;
      let receivedFresh = false;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1500));
        const dataRes = await fetch(
          `/api/iot/sensor-data?device_id=${encodeURIComponent(deviceId)}&limit=60`
        );
        if (dataRes.ok) {
          const dj = await dataRes.json();
          const rows: SensorRecord[] = dj.data || [];
          const newest = rows[0];
          const newestTs = newest?.received_at || newest?.timestamp || '';
          const isNew =
            !!newest &&
            ((!prevId && !prevTs) ||
              (!!prevId && newest.id !== prevId) ||
              (!!prevTs && newestTs !== prevTs));
          if (isNew) {
            setReadings(rows);
            setFetchError(null);
            receivedFresh = true;
            break;
          }
        }
      }

      nextRefreshAtRef.current = Date.now() + refreshIntervalSec * 1000;
      setCountdownSec(refreshIntervalSec);

      if (receivedFresh) {
        notify(true, 'Data terbaru berhasil diambil dari ESP32.');
      } else {
        await fetchAll();
        notify(false, 'ESP32 belum merespons dalam 15 detik, menampilkan data terakhir dari server.');
      }
    } catch (e: any) {
      await fetchAll();
      notify(false, e?.message || 'Gagal meminta data terbaru dari ESP32.');
    } finally {
      setFetchingNow(false);
    }
  };

  const latest = readings[0] || null;

  const isOnline = (() => {
    if (!latest?.received_at) return false;
    const diff = Date.now() - new Date(latest.received_at).getTime();
    return diff < Math.max(config.send_interval_ms * 3, 90000);
  })();

  // Rata-rata hanya dari sensor yang layak, sama dengan yang dipakai AI
  const computeAvg = (r?: SensorRecord | null) => (r ? assessSoil(r, config).avg : undefined);
  const soilHealth = assessSoil(latest, config);
  const soilProblems = Object.fromEntries(soilHealth.sensors.map((s) => [s.index, s.problem]));
  const sensorAlerts = latest
    ? buildAlerts({ reading: latest, cfg: config, health: soilHealth, dataAgeMs: 0 }).filter((a) => a.code.startsWith('soil'))
    : [];

  const soilStatus = (v?: number) => {
    if (v == null) {
      return {
        label: 'Kosong',
        cls: 'bg-gray-100 text-gray-500',
        icon: Sprout,
      };
    }
    if (v < config.soil_dry_min) {
      return {
        label: 'Kering',
        cls: 'bg-red-50 text-red-600',
        icon: AlertTriangle,
      };
    }
    if (v > config.soil_wet_max) {
      return {
        label: 'Basah',
        cls: 'bg-blue-50 text-blue-600',
        icon: Droplets,
      };
    }
    return {
      label: 'Optimal',
      cls: 'bg-green-50 text-green-700',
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

  const phStatus = (v?: number) => {
    if (v == null || !Number.isFinite(v)) {
      return {
        label: 'Belum terpasang',
        cls: 'bg-gray-100 text-gray-500',
        barCls: 'bg-gray-300',
      };
    }
    if (v < 5.5) {
      return {
        label: 'Asam',
        cls: 'bg-red-50 text-red-600',
        barCls: 'bg-red-500',
      };
    }
    if (v > 7.5) {
      return {
        label: 'Basa',
        cls: 'bg-blue-50 text-blue-600',
        barCls: 'bg-blue-500',
      };
    }
    return {
      label: 'Optimal',
      cls: 'bg-green-50 text-green-700',
      barCls: 'bg-green-600',
    };
  };

  const latestAvg = computeAvg(latest);
  const synced = latest?.config_version != null && latest.config_version >= config.version;

  const handleQuickPump = async (on: boolean) => {
    setPumpBusy(true);
    try {
      const res = await fetch('/api/gh/pump', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: deviceId, mode: 'manual', on }),
      });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.error || 'Gagal mengirim perintah pompa');
      setConfig((prev) => ({
        ...prev,
        pump_mode: j.pump_mode || 'manual',
        pump_on: !!j.pump_on,
        pump_until: j.pump_until ?? null,
        version: j.version ?? prev.version,
      }));
      notify(true, on ? 'Perintah: Nyalakan pompa dikirim ke alat' : 'Perintah: Matikan pompa dikirim ke alat');
      fetchAll();
    } catch (e: any) {
      notify(false, e.message || 'Gagal mengubah status pompa');
    } finally {
      setPumpBusy(false);
    }
  };

  const overallState = (() => {
    if (!latest) return { text: 'Menunggu Data', cls: 'bg-white/15 text-white' };
    if (latestAvg == null) return { text: 'Periksa Sensor Tanah', cls: 'bg-amber-50 text-amber-600' };
    if (latestAvg != null && latestAvg < config.soil_dry_min) {
      return { text: 'Perlu Siram', cls: 'bg-red-50 text-red-600' };
    }
    if (latest.temperature_C != null && latest.temperature_C > config.temp_max) {
      return { text: 'Suhu Tinggi', cls: 'bg-amber-50 text-amber-600' };
    }
    return { text: 'Kondisi Optimal', cls: 'bg-green-50 text-green-600' };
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
        temperature: r.temperature_C != null ? round2(r.temperature_C) : undefined,
        humidity: r.humidity_ != null ? round2(r.humidity_) : undefined,
        soil1: r.soil_moisture_1 != null ? round2(r.soil_moisture_1) : undefined,
        soil2: r.soil_moisture_2 != null ? round2(r.soil_moisture_2) : undefined,
        soil3: r.soil_moisture_3 != null ? round2(r.soil_moisture_3) : undefined,
        soil4: r.soil_moisture_4 != null ? round2(r.soil_moisture_4) : undefined,
        soil5: r.soil_moisture_5 != null ? round2(r.soil_moisture_5) : undefined,
        soilAvg: computeAvg(r),
        lux: r.light_lux != null ? round2(r.light_lux) : undefined,
        pvVoltage: r.sol_voltage_V != null ? round2(r.sol_voltage_V) : undefined,
        pvCurrent: r.sol_current_mA != null ? round2(r.sol_current_mA / 1000) : undefined,
        pvPower: solarPowerOf(r),
        loadVoltage: r.load_voltage_V != null ? round2(r.load_voltage_V) : undefined,
        loadCurrent: r.load_current_mA != null ? round2(r.load_current_mA / 1000) : undefined,
        loadPower: r.load_power_W != null ? round2(r.load_power_W) : undefined,
      };
    });

  // --- Solar (INA219) vs Beban Rangkaian Monitoring ---
  const pvVoltage = latest?.sol_voltage_V;
  const pvCurrentA = latest?.sol_current_mA != null ? latest.sol_current_mA / 1000 : undefined;
  const pvPower = solarPowerOf(latest);
  const powerSource = latest?.power_source;
  const hasInaSolar = latest?.ina_valid === true || powerSource === 'ina219';
  const isEspPowerEst = !hasInaSolar && (powerSource === 'esp32_est' || powerSource === 'esp32_sim');
  const loadVoltage = latest?.load_voltage_V;
  const loadCurrentMa = latest?.load_current_mA;
  const loadPower = latest?.load_power_W != null ? round2(latest.load_power_W) : undefined;
  const netPower =
    hasInaSolar && latest?.net_power_W != null
      ? round2(latest.net_power_W)
      : hasInaSolar && pvPower != null && loadPower != null
      ? round2(pvPower - loadPower)
      : undefined;
  const backupRatio =
    hasInaSolar && latest?.backup_ratio_pct != null
      ? round2(latest.backup_ratio_pct)
      : hasInaSolar && pvPower != null && loadPower != null && loadPower > 0.001
      ? round2((pvPower / loadPower) * 100)
      : undefined;
  const backupStatus =
    !hasInaSolar
      ? 'no_solar'
      : latest?.backup_status ||
        (netPower != null && loadPower != null
          ? pvPower != null && pvPower >= loadPower * 1.05
            ? 'surplus'
            : pvPower != null && pvPower >= loadPower * 0.9
            ? 'balanced'
            : 'deficit'
          : 'no_solar');
  const powerSourceLabel = hasInaSolar
    ? 'Solar INA219 vs Beban Est.'
    : powerSource === 'esp32_sim'
    ? 'ESP32 + SIM VBAT (Est.)'
    : powerSource === 'esp32_est'
    ? 'ESP32 3.3V (Est.)'
    : 'INA219';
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

  // --- Konversi Energi ke Rupiah (Tarif PLN) ---
  const plnTariffIdr = config.pln_tariff_idr ?? 1444.7;
  const solarWhActual = hasInaSolar
    ? Math.max(solarToday.samples >= 2 ? solarToday.wh : 0, latest?.solar_energy_wh ?? 0)
    : 0;
  const loadWhActual = (() => {
    const todayStr = new Date().toDateString();
    const pts = readings
      .map((r) => ({
        t: new Date(r.received_at || r.timestamp || '').getTime(),
        p: r.load_power_W != null && Number.isFinite(r.load_power_W) ? r.load_power_W : undefined,
      }))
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
    return Math.max(wh, latest?.load_energy_wh ?? 0);
  })();
  const solarSavedActualRp = (solarWhActual / 1000) * plnTariffIdr;
  const loadCostActualRp = (loadWhActual / 1000) * plnTariffIdr;
  const netSavedActualRp = solarSavedActualRp - loadCostActualRp;

  // Rata-rata daya REAL dari riwayat pembacaan aktual (INA219 & beban rangkaian)
  const realSolarSamples = readings
    .filter((r) => r.ina_valid === true || r.power_source === 'ina219')
    .map((r) => solarPowerOf(r))
    .filter((v): v is number => v != null && Number.isFinite(v));
  const avgRealSolarW =
    realSolarSamples.length > 0
      ? round2(realSolarSamples.reduce((a, b) => a + b, 0) / realSolarSamples.length)
      : hasInaSolar && pvPower != null
      ? pvPower
      : undefined;

  const realLoadSamples = readings
    .map((r) =>
      r.load_power_W != null && Number.isFinite(r.load_power_W)
        ? r.load_power_W
        : r.power_source === 'esp32_est' || r.power_source === 'esp32_sim'
        ? solarPowerOf(r)
        : undefined
    )
    .filter((v): v is number => v != null && Number.isFinite(v));
  const avgRealLoadW =
    realLoadSamples.length > 0
      ? round2(realLoadSamples.reduce((a, b) => a + b, 0) / realLoadSamples.length)
      : loadPower ?? (isEspPowerEst ? pvPower : undefined);

  // Estimasi Per Hari & Per Bulan berbasis data real:
  // - Solar: rata-rata daya real INA219 × 5 jam penyinaran efektif/hari (atau realisasi Wh hari ini jika lebih besar)
  // - Beban: rata-rata daya beban real × 24 jam/hari (atau realisasi Wh hari ini jika lebih besar)
  const estDailySolarWh =
    avgRealSolarW != null ? Math.max(solarWhActual, avgRealSolarW * 5) : undefined;
  const estDailySolarRp =
    estDailySolarWh != null ? (estDailySolarWh / 1000) * plnTariffIdr : undefined;
  const estMonthlySolarKwh = estDailySolarWh != null ? (estDailySolarWh * 30) / 1000 : undefined;
  const estMonthlySolarRp = estDailySolarRp != null ? estDailySolarRp * 30 : undefined;
  const estYearlySolarRp = estDailySolarRp != null ? estDailySolarRp * 365 : undefined;

  const estDailyLoadWh =
    avgRealLoadW != null ? Math.max(loadWhActual, avgRealLoadW * 24) : undefined;
  const estDailyLoadRp =
    estDailyLoadWh != null ? (estDailyLoadWh / 1000) * plnTariffIdr : undefined;
  const estMonthlyLoadKwh = estDailyLoadWh != null ? (estDailyLoadWh * 30) / 1000 : undefined;
  const estMonthlyLoadRp = estDailyLoadRp != null ? estDailyLoadRp * 30 : undefined;

  const estDailyNetRp =
    estDailySolarRp != null && estDailyLoadRp != null
      ? estDailySolarRp - estDailyLoadRp
      : undefined;
  const estMonthlyNetRp =
    estMonthlySolarRp != null && estMonthlyLoadRp != null
      ? estMonthlySolarRp - estMonthlyLoadRp
      : undefined;

  const lightInfo = lightLevelLabel(latest?.light_lux);
  const latestPh = latest?.ph ?? latest?.soil_ph;
  const phInfo = phStatus(latestPh);
  const phPct =
    latestPh != null && Number.isFinite(latestPh)
      ? Math.min(Math.max((latestPh / 14) * 100, 0), 100)
      : 0;
  const voltPct =
    latest?.sol_voltage_V != null
      ? powerSource === 'esp32_est'
        ? Math.min(Math.max(((latest.sol_voltage_V - 2.7) / 0.7) * 100, 5), 100)
        : powerSource === 'esp32_sim'
        ? Math.min(Math.max(((latest.sol_voltage_V - 3.3) / 1.2) * 100, 5), 100)
        : Math.min(Math.max(((latest.sol_voltage_V - 3.0) / 11.0) * 100, 5), 100)
      : 0;

  const controls = (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor="gh-device-id" className="sr-only">
        ID Perangkat
      </label>
      <input
        id="gh-device-id"
        value={deviceId}
        onChange={(e) => setDeviceId(e.target.value)}
        className="h-11 w-32 sm:w-36 px-3 rounded-lg bg-white border border-gray-200 text-xs font-semibold text-gray-800 tabular-nums focus:outline-none focus:ring-2 focus:ring-green-600"
      />

      <span
        className={`inline-flex items-center gap-1.5 h-11 px-3 rounded-lg text-xs font-semibold border ${
          isOnline
            ? 'bg-green-50 text-green-700 border-green-200'
            : 'bg-white text-gray-500 border-gray-200'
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
        onClick={handleFetchNow}
        disabled={fetchingNow}
        title="Minta ESP32 membaca sensor dan mengirim data terbaru sekarang"
        className="inline-flex items-center gap-1.5 h-11 px-3.5 rounded-lg text-xs font-semibold bg-white text-green-700 border border-green-200 hover:bg-green-50 disabled:opacity-60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-600"
      >
        <RefreshCw className={`w-3.5 h-3.5 ${fetchingNow ? 'animate-spin' : ''}`} strokeWidth={2} />
        <span>{fetchingNow ? 'Mengambil...' : 'Ambil Data Sekarang'}</span>
      </button>

      <button
        type="button"
        onClick={() => setAutoRefresh((v) => !v)}
        className={`inline-flex items-center gap-1.5 h-11 px-3.5 rounded-lg text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${
          autoRefresh
            ? 'bg-green-600 text-white hover:bg-green-700'
            : 'bg-white text-gray-800 border border-gray-200 hover:bg-gray-100'
        }`}
        aria-pressed={autoRefresh}
      >
        {autoRefresh ? (
          <Pause className="w-3.5 h-3.5" strokeWidth={2} />
        ) : (
          <Play className="w-3.5 h-3.5" strokeWidth={2} />
        )}
        <span className="tabular-nums">{autoRefresh ? `Live · ${countdownSec}d` : 'Jeda'}</span>
      </button>
    </div>
  );

  const body = (
    <div className="space-y-6">
      {/* Feedback Toast */}
      {toast && (
        <div
          role="status"
          className={`px-4 py-3 rounded-xl border text-sm font-medium flex items-center justify-between ${
            toast.ok
              ? 'bg-green-50 border-green-200 text-green-600'
              : 'bg-red-50 border-red-200 text-red-600'
          }`}
        >
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-xs font-semibold underline ml-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-600 rounded"
          >
            Tutup
          </button>
        </div>
      )}

      {/* Fetch Error State */}
      {fetchError && (
        <div
          role="alert"
          className="px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-600 text-sm flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 shrink-0" strokeWidth={2} />
            <span>Koneksi bermasalah: {fetchError}</span>
          </div>
          <button
            type="button"
            onClick={fetchAll}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md bg-white border border-red-200 text-xs font-semibold text-red-600 hover:bg-red-50"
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
        className="inline-flex max-w-full overflow-x-auto p-1 rounded-xl bg-gray-100 border border-gray-200"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'monitor'}
          onClick={() => setActiveTab('monitor')}
          className={`inline-flex items-center gap-2 h-10 px-3 sm:px-4 whitespace-nowrap rounded-md text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${
            activeTab === 'monitor'
              ? 'bg-white text-gray-800'
              : 'text-gray-500 hover:text-gray-800'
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
          className={`inline-flex items-center gap-2 h-10 px-3 sm:px-4 whitespace-nowrap rounded-md text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${
            activeTab === 'ai'
              ? 'bg-white text-gray-800'
              : 'text-gray-500 hover:text-gray-800'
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
          className={`inline-flex items-center gap-2 h-10 px-3 sm:px-4 whitespace-nowrap rounded-md text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${
            activeTab === 'config'
              ? 'bg-white text-gray-800'
              : 'text-gray-500 hover:text-gray-800'
          }`}
        >
          <SlidersHorizontal className="w-4 h-4" strokeWidth={1.75} />
          Pengaturan
          {dirty && <span className="w-2 h-2 rounded-full bg-red-600" aria-label="Belum disimpan" />}
        </button>
      </div>

      {loading ? (
        /* Loading Skeleton */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 animate-pulse">
          <div className="lg:col-span-7 h-60 rounded-xl bg-gray-200" />
          <div className="lg:col-span-5 h-60 rounded-xl bg-gray-200" />
          <div className="lg:col-span-4 h-36 rounded-xl bg-gray-200" />
          <div className="lg:col-span-4 h-36 rounded-xl bg-gray-200" />
          <div className="lg:col-span-4 h-36 rounded-xl bg-gray-200" />
        </div>
      ) : activeTab === 'monitor' ? (
        <div className="space-y-6">
          <AlertList alerts={sensorAlerts} />
          {/* Asymmetric Hero: Live Field Visual (7 col) + Hardware Unit Status (5 col) */}
          <section className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            {/* Field Visual Panel */}
            <div className="xl:col-span-7 relative rounded-xl overflow-hidden border border-green-800 min-h-[248px] flex flex-col justify-between">
              <img
                src="/images/farm1.png"
                alt="Area tanam greenhouse"
                className="absolute inset-0 w-full h-full object-cover"
              />
              <div
                className="absolute inset-0"
                style={{
                  background:
                    'linear-gradient(108deg, rgba(21,128,61,0.95) 0%, rgba(22,101,52,0.88) 56%, rgba(22,101,52,0.6) 100%)',
                }}
              />

              <div className="relative z-10 p-5 sm:p-6 flex flex-col justify-between h-full gap-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold ${overallState.cls}`}
                  >
                    <Sprout className="w-3.5 h-3.5" strokeWidth={2} />
                    {overallState.text}
                  </span>

                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-green-100 tabular-nums">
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
                    <div className="bg-green-900/40 rounded-xl p-3 border border-white/15 min-w-0">
                      <div className="flex items-center gap-1.5 text-[11px] text-green-100">
                        <Thermometer className="w-3.5 h-3.5 text-amber-200 shrink-0" strokeWidth={2} />
                        <span className="truncate">Suhu</span>
                      </div>
                      <div className="text-base sm:text-xl font-bold text-white tabular-nums mt-1.5 leading-tight">
                        {latest?.temperature_C != null ? `${fmtNum(latest.temperature_C)}°C` : '--'}
                      </div>
                    </div>

                    <div className="bg-green-900/40 rounded-xl p-3 border border-white/15 min-w-0">
                      <div className="flex items-center gap-1.5 text-[11px] text-green-100">
                        <Droplets className="w-3.5 h-3.5 text-blue-300 shrink-0" strokeWidth={2} />
                        <span className="truncate">Lembab</span>
                      </div>
                      <div className="text-base sm:text-xl font-bold text-white tabular-nums mt-1.5 leading-tight">
                        {latest?.humidity_ != null ? `${fmtNum(latest.humidity_)}%` : '--'}
                      </div>
                    </div>

                    <div className="bg-green-900/40 rounded-xl p-3 border border-white/15 min-w-0">
                      <div className="flex items-center gap-1.5 text-[11px] text-green-100">
                        <Sun className="w-3.5 h-3.5 text-amber-200 shrink-0" strokeWidth={2} />
                        <span className="truncate">Cahaya</span>
                      </div>
                      <div className="text-base sm:text-xl font-bold text-white tabular-nums mt-1.5 leading-tight">
                        {latest?.light_lux != null ? `${fmtNum(latest.light_lux)} lx` : '--'}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Hardware & Power Status Panel */}
            <div className="xl:col-span-5 rounded-xl bg-white border border-gray-200 shadow p-5 flex items-center gap-4">
              <div className="w-24 sm:w-28 shrink-0 flex flex-col items-center justify-center bg-gray-50 rounded-xl p-3 border border-gray-100 self-stretch">
                <img
                  src="/images/product-sensor.png"
                  alt="Unit Sensor Atamagri"
                  className="h-36 w-auto object-contain"
                />
                <span className="mt-2 text-[11px] font-semibold text-gray-500 tabular-nums">
                  v{config.version} {latest ? (synced ? '• Sync' : '• Pending') : ''}
                </span>
              </div>

              <div className="flex-1 space-y-3.5 min-w-0">
                {/* Cellular / WiFi */}
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-gray-100">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <SignalBars csq={latest?.sim_csq} connected={isOnline} />
                    <div className="truncate">
                      <div className="text-xs text-gray-500">Jaringan</div>
                      <div className="text-sm font-semibold text-gray-800 truncate">
                        {latest?.net_mode === 'sim7600'
                          ? `4G ${latest.sim_operator || 'SIM7600'}`
                          : latest?.net_mode === 'wifi'
                          ? 'WiFi'
                          : 'Menunggu'}
                      </div>
                    </div>
                  </div>
                  {latest?.sim_csq != null && (
                    <span className="text-xs font-semibold px-2 py-0.5 rounded-md bg-gray-50 text-green-600 tabular-nums">
                      CSQ {latest.sim_csq}
                    </span>
                  )}
                </div>

                {/* Power INA219 / ESP32 Internal */}
                <div className="pb-3 border-b border-gray-100">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="inline-flex items-center gap-1.5 text-xs text-gray-500">
                      <Zap className="w-3.5 h-3.5 text-amber-600" strokeWidth={2} />
                      Daya
                      {latest?.sol_voltage_V != null && (
                        <span className="px-1.5 py-0.5 rounded bg-gray-100 text-[10px] font-semibold text-gray-600">
                          {isEspPowerEst ? 'ESP32 Est.' : 'INA219'}
                        </span>
                      )}
                    </span>
                    <span className="text-sm font-bold text-gray-800 tabular-nums">
                      {latest?.sol_voltage_V != null ? `${fmtNum(latest.sol_voltage_V)} V` : '--'}
                    </span>
                  </div>
                  <div className="h-2 rounded-md bg-gray-100 overflow-hidden">
                    <div
                      className="h-full bg-green-600 rounded-md transition-all duration-300"
                      style={{ width: `${voltPct}%` }}
                    />
                  </div>
                  <div className="flex justify-between text-[11px] text-gray-500 mt-1 tabular-nums">
                    <span>
                      {latest?.sol_current_mA != null
                        ? `${isEspPowerEst ? '~' : ''}${fmtNum(latest.sol_current_mA)} mA`
                        : '-- mA'}
                    </span>
                    <span>
                      {latest?.sol_power_W != null
                        ? `${isEspPowerEst ? '~' : ''}${fmtNum(latest.sol_power_W)} W`
                        : '-- W'}
                    </span>
                  </div>
                  {isEspPowerEst && (latest?.esp_vdd_V != null || latest?.sim_vbat_V != null) && (
                    <div className="text-[10px] text-gray-400 mt-1 tabular-nums">
                      {[
                        latest?.esp_vdd_V != null ? `VDD ESP32: ${fmtNum(latest.esp_vdd_V)} V` : null,
                        latest?.sim_vbat_V != null ? `VBAT SIM: ${fmtNum(latest.sim_vbat_V)} V` : null,
                      ]
                        .filter(Boolean)
                        .join(' • ')}
                    </div>
                  )}
                </div>

                {/* Relay State & Quick Control */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs text-gray-500">
                      <Power className="w-3.5 h-3.5" strokeWidth={2} />
                      Pompa / Relay
                    </span>
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold ${
                        latest?.relay_on
                          ? 'bg-green-50 text-green-700'
                          : 'bg-gray-100 text-gray-500'
                      }`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${
                          latest?.relay_on ? 'bg-green-600' : 'bg-gray-400'
                        }`}
                      />
                      {latest?.relay_on == null ? '--' : latest.relay_on ? 'ON' : 'OFF'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={pumpBusy}
                      onClick={() => handleQuickPump(true)}
                      className="h-9 rounded-lg bg-green-600 text-white text-xs font-semibold hover:bg-green-700 disabled:opacity-50 transition-colors"
                    >
                      Nyalakan
                    </button>
                    <button
                      type="button"
                      disabled={pumpBusy}
                      onClick={() => handleQuickPump(false)}
                      className="h-9 rounded-lg bg-white border border-gray-200 text-red-600 text-xs font-semibold hover:bg-red-50 disabled:opacity-50 transition-colors"
                    >
                      Matikan
                    </button>
                  </div>
                  {config.pump_mode !== 'local' && !synced && (
                    <div className="text-[11px] text-amber-600 font-medium">
                      Menunggu alat menerapkan perintah ({config.pump_on ? 'ON' : 'OFF'})...
                    </div>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* Empty State Notice when no telemetry yet */}
          {readings.length === 0 && (
            <section className="rounded-xl bg-white border border-gray-200 shadow p-6 flex flex-col sm:flex-row items-center gap-5">
              <img
                src="/images/sensor_suhu_dan_kelembapan-removebg-preview.png"
                alt="Sensor Greenhouse Atamagri"
                className="w-20 h-20 object-contain shrink-0"
              />
              <div className="text-center sm:text-left">
                <h2 className="text-base font-bold text-gray-800">
                  Belum ada pembacaan dari {deviceId}
                </h2>
                <p className="text-sm text-gray-500 mt-1">
                  Nyalakan ESP32 lalu sambungkan SIM7600 4G atau WiFi lewat <code className="px-1.5 py-0.5 rounded bg-gray-50 text-green-600 font-semibold">http://atamagri.gh</code>.
                </p>
              </div>
            </section>
          )}

          {/* 5 Soil Zones (1-3 sensor asli, 4-5 dummy) with Visual Optimal Band */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold text-gray-800 flex items-center gap-2">
                <Sprout className="w-4 h-4 text-green-600" strokeWidth={2} />
                Kelembaban Tanah
              </h2>
              <span className="inline-flex items-center gap-2 text-xs font-medium text-gray-500 tabular-nums">
                <span className="w-3 h-2 rounded-sm bg-green-600/25 border border-green-600/45" />
                Ideal {config.soil_dry_min}% - {config.soil_wet_max}%
                {plantLabel(config) && ` untuk ${plantLabel(config)}`}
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
                    className="rounded-xl bg-white border border-gray-200 shadow p-4 space-y-3"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="text-sm font-semibold text-gray-800 truncate"
                        title={s.lbl}
                      >
                        {s.lbl}
                      </span>
                      {s.dummy && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-gray-100 text-gray-500 shrink-0">
                          Dummy
                        </span>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-3xl font-bold text-gray-800 tabular-nums">
                        {s.v != null ? `${fmtNum(s.v)}%` : '--'}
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
                    <div className="text-xs text-gray-500 tabular-nums">
                      ADC {s.adc ?? '--'}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Microclimate & Light Visual Strip */}
          <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl bg-white border border-gray-200 shadow p-4 flex items-center gap-4">
              <div className="w-16 h-16 rounded-xl bg-gray-50 border border-gray-100 flex items-center justify-center shrink-0 p-2">
                <img
                  src="/images/sensor_suhu_dan_kelembapan-removebg-preview.png"
                  alt="Sensor udara DHT22"
                  className="w-full h-full object-contain"
                />
              </div>
              <div className="flex-1 grid grid-cols-2 gap-3">
                <div>
                  <div className="text-xs text-gray-500 flex items-center gap-1">
                    <Thermometer className="w-3.5 h-3.5 text-red-600" strokeWidth={2} />
                    Suhu
                  </div>
                  <div className="text-2xl font-bold text-gray-800 tabular-nums mt-0.5">
                    {latest?.temperature_C != null ? `${fmtNum(latest.temperature_C)}°C` : '--'}
                  </div>
                  <div className="text-[11px] text-gray-500 tabular-nums">
                    Max {config.temp_max}°C
                  </div>
                </div>
                <div className="border-l border-gray-100 pl-3">
                  <div className="text-xs text-gray-500 flex items-center gap-1">
                    <Droplets className="w-3.5 h-3.5 text-blue-600" strokeWidth={2} />
                    Kelembaban
                  </div>
                  <div className="text-2xl font-bold text-gray-800 tabular-nums mt-0.5">
                    {latest?.humidity_ != null ? `${fmtNum(latest.humidity_)}%` : '--'}
                  </div>
                  <div className="text-[11px] text-gray-500 tabular-nums">
                    Max {config.humidity_max}%
                  </div>
                </div>
              </div>
            </div>

            <div className="rounded-xl bg-white border border-gray-200 shadow p-4 flex items-center gap-4">
              <div className="w-16 h-16 rounded-xl bg-amber-200 flex items-center justify-center shrink-0">
                <Sun className="w-8 h-8 text-amber-800" strokeWidth={1.75} />
              </div>
              <div className="flex-1 space-y-2">
                <div className="flex items-baseline justify-between">
                  <span className="text-xs font-medium text-gray-500">Intensitas Cahaya</span>
                  <span className="text-xs font-semibold px-2 py-0.5 rounded-md bg-amber-200/70 text-amber-800">
                    {lightInfo.label}
                  </span>
                </div>
                <div className="text-2xl font-bold text-gray-800 tabular-nums leading-none">
                  {latest?.light_lux != null ? `${fmtNum(latest.light_lux)} lux` : '--'}
                </div>
                <div className="h-2 rounded-md bg-gray-100 overflow-hidden">
                  <div
                    className="h-full bg-amber-500 rounded-md transition-all duration-300"
                    style={{ width: `${lightInfo.pct}%` }}
                  />
                </div>
              </div>
            </div>

            {/* Dummy Monitoring pH Tanah */}
            <div className="md:col-span-2 rounded-xl bg-white border border-gray-200 shadow p-4 flex items-center gap-4">
              <div className="w-16 h-16 rounded-xl bg-teal-50 border border-teal-100 flex items-center justify-center shrink-0">
                <FlaskConical className="w-8 h-8 text-teal-700" strokeWidth={1.75} />
              </div>
              <div className="flex-1 min-w-0 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-sm font-semibold text-gray-800 truncate">
                      Monitoring pH Tanah
                    </span>
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-gray-100 text-gray-500 shrink-0">
                      Dummy
                    </span>
                  </div>
                  <span className={`text-xs font-semibold px-2 py-0.5 rounded-md shrink-0 ${phInfo.cls}`}>
                    {phInfo.label}
                  </span>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-2xl font-bold text-gray-800 tabular-nums leading-none">
                      {latestPh != null && Number.isFinite(latestPh) ? fmtNum(latestPh) : '--'}
                    </span>
                    <span className="text-sm font-semibold text-gray-500">pH</span>
                  </div>
                  <span className="text-xs text-gray-500 tabular-nums">
                    {latestPh != null && Number.isFinite(latestPh)
                      ? 'Ideal 5.5 - 7.5 pH'
                      : 'Ideal 5.5 - 7.5 pH · Sensor belum terpasang'}
                  </span>
                </div>
                <div className="relative h-2.5 w-full rounded-md bg-gray-100 overflow-hidden">
                  <div
                    className="absolute inset-y-0 bg-green-600/15 border-x border-green-600/35"
                    style={{ left: '39.29%', width: '14.29%' }}
                    title="Target pH 5.5 - 7.5"
                  />
                  <div
                    className={`relative h-full rounded-md transition-all duration-300 ease-out ${phInfo.barCls}`}
                    style={{ width: `${phPct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-gray-400 tabular-nums">
                  <span>0 (Asam)</span>
                  <span>7 (Netral)</span>
                  <span>14 (Basa)</span>
                </div>
              </div>
            </div>
          </section>

          {/* Solar & Daya Monitoring (Perbandingan Solar INA219 vs Beban Rangkaian) */}
          <section className="rounded-xl bg-white border border-gray-200 shadow p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-gray-800 flex items-center gap-2">
                  <Sun className="w-4 h-4 text-amber-500" strokeWidth={2} />
                  Solar &amp; Daya Monitoring
                </h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  {hasInaSolar
                    ? 'Perbandingan daya masuk panel surya (INA219) terhadap kebutuhan daya rangkaian ESP32.'
                    : isEspPowerEst
                    ? `INA219 belum terdeteksi — menampilkan estimasi daya rangkaian ESP32${
                        latest?.sim_vbat_V != null ? ' & VBAT SIM7600' : ''
                      }.`
                    : 'Pantau karakteristik keluaran panel surya dan kecukupan backup daya rangkaian.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {pvVoltage != null && (
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold ${
                      hasInaSolar
                        ? 'bg-blue-50 text-blue-700 border border-blue-200'
                        : 'bg-amber-50 text-amber-700 border border-amber-200'
                    }`}
                  >
                    {powerSourceLabel}
                  </span>
                )}
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold ${
                    solarLive ? 'bg-green-50 text-green-700' : 'bg-gray-100 text-gray-500'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${solarLive ? 'bg-green-600' : 'bg-gray-400'}`}
                  />
                  {solarLive ? 'Live' : 'Menunggu data'}
                </span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-gray-50 border border-gray-100 text-xs font-semibold text-gray-500 tabular-nums">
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

            {/* Banner Analisis Backup Solar vs Beban Rangkaian */}
            {latest && (
              <div className="rounded-xl bg-gray-50 border border-gray-200 p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-gray-800">
                    Status Backup Solar vs Beban Rangkaian
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold ${
                      backupStatus === 'surplus'
                        ? 'bg-green-50 text-green-700 border border-green-200'
                        : backupStatus === 'balanced'
                        ? 'bg-amber-50 text-amber-700 border border-amber-200'
                        : backupStatus === 'deficit'
                        ? 'bg-red-50 text-red-600 border border-red-200'
                        : 'bg-gray-100 text-gray-500'
                    }`}
                  >
                    {backupStatus === 'surplus'
                      ? 'Mampu Backup (Surplus)'
                      : backupStatus === 'balanced'
                      ? 'Seimbang (Pas-pasan)'
                      : backupStatus === 'deficit'
                      ? 'Belum Cukup (Defisit)'
                      : 'INA219 Belum Terdeteksi'}
                  </span>
                </div>

                <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                  <span className="font-semibold text-gray-800 tabular-nums">
                    {hasInaSolar
                      ? `Solar ${fmtNum(pvPower)} W  vs  Beban ~${fmtNum(loadPower)} W${
                          netPower != null
                            ? ` (${netPower >= 0 ? '+' : ''}${fmtNum(netPower)} W)`
                            : ''
                        }`
                      : `Solar -- W  vs  Beban ~${fmtNum(loadPower ?? pvPower)} W`}
                  </span>
                  <span className="text-gray-500 tabular-nums">
                    {hasInaSolar && backupRatio != null
                      ? `Cakupan Solar: ${fmtNum(backupRatio)}%`
                      : 'Cakupan Solar: --%'}
                  </span>
                </div>

                <div className="h-2.5 rounded-md bg-gray-200 overflow-hidden">
                  <div
                    className={`h-full rounded-md transition-all duration-300 ${
                      backupStatus === 'surplus'
                        ? 'bg-green-600'
                        : backupStatus === 'balanced'
                        ? 'bg-amber-500'
                        : backupStatus === 'deficit'
                        ? 'bg-red-500'
                        : 'bg-gray-400'
                    }`}
                    style={{
                      width: `${
                        hasInaSolar && backupRatio != null
                          ? Math.min(Math.max(backupRatio, 0), 100)
                          : 0
                      }%`,
                    }}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-500 tabular-nums">
                  <span>
                    {backupStatus === 'surplus'
                      ? 'Daya solar melebihi kebutuhan rangkaian (kelebihan mengisi baterai).'
                      : backupStatus === 'balanced'
                      ? 'Daya solar hampir sama dengan kebutuhan beban rangkaian.'
                      : backupStatus === 'deficit'
                      ? 'Daya solar kurang dari beban rangkaian, kekurangan ditopang baterai.'
                      : 'Pastikan sensor INA219 terhubung di SDA=21, SCL=22 (alamat 0x40).'}
                  </span>
                  {(latest.solar_energy_wh != null || latest.load_energy_wh != null) && (
                    <span>
                      Energi sesi: Solar {fmtNum(latest.solar_energy_wh ?? 0)} Wh &middot; Beban ~
                      {fmtNum(latest.load_energy_wh ?? 0)} Wh
                    </span>
                  )}
                </div>

                {latest.ina_reversed && (
                  <div className="text-[11px] font-semibold text-amber-700">
                    Catatan: Polaritas kabel VIN+ / VIN- INA219 terbalik (arus ditampilkan absolut).
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {[
                {
                  key: 'v',
                  title: hasInaSolar
                    ? 'Tegangan Solar (INA219)'
                    : isEspPowerEst
                    ? latest?.sim_vbat_V != null
                      ? 'Tegangan SIM VBAT'
                      : 'Tegangan ESP32'
                    : 'Tegangan PV',
                  unit: 'V',
                  value: fmtNum(pvVoltage),
                  note: hasInaSolar
                    ? `Arus Solar: ${fmtNum(latest?.sol_current_mA)} mA (${fmtNum(pvCurrentA)} A)`
                    : isEspPowerEst
                    ? latest?.sim_vbat_V != null
                      ? latest?.esp_vdd_V != null
                        ? `Suplai SIM7600 • VDD ESP ${fmtNum(latest.esp_vdd_V)} V`
                        : 'Tegangan suplai modem SIM7600'
                      : 'Rel internal 3.3V ESP32'
                    : 'Tegangan keluaran panel',
                  icon: Gauge,
                },
                {
                  key: 'w',
                  title: hasInaSolar ? 'Daya Masuk Solar' : isEspPowerEst ? 'Daya ESP32 (Est.)' : 'Daya PV',
                  unit: 'W',
                  value: pvPower != null ? `${isEspPowerEst ? '~' : ''}${fmtNum(pvPower)}` : '--',
                  note: hasInaSolar
                    ? `Energi hari ini: ${
                        solarToday.samples >= 2
                          ? solarToday.kwh >= 0.1
                            ? `${fmtNum(solarToday.kwh)} kWh`
                            : `${fmtNum(solarToday.wh)} Wh`
                          : `${fmtNum(latest?.solar_energy_wh ?? 0)} Wh`
                      }`
                    : isEspPowerEst
                    ? 'V × I (estimasi software)'
                    : 'V × I',
                  icon: Zap,
                },
                {
                  key: 'load',
                  title: 'Daya Beban Rangkaian',
                  unit: 'W',
                  value:
                    loadPower != null
                      ? `~${fmtNum(loadPower)}`
                      : isEspPowerEst && pvPower != null
                      ? `~${fmtNum(pvPower)}`
                      : '--',
                  note:
                    loadVoltage != null && loadCurrentMa != null
                      ? `${fmtNum(loadVoltage)} V • ~${fmtNum(loadCurrentMa)} mA`
                      : latest?.sol_current_mA != null && isEspPowerEst
                      ? `~${fmtNum(latest.sol_current_mA)} mA (beban aktif)`
                      : 'Estimasi konsumsi rangkaian',
                  icon: Activity,
                },
                {
                  key: 'net',
                  title: hasInaSolar ? 'Selisih Daya (Backup)' : 'Energi hari ini',
                  unit: hasInaSolar ? 'W' : solarToday.kwh >= 0.1 ? 'kWh' : 'Wh',
                  value: hasInaSolar
                    ? netPower != null
                      ? `${netPower >= 0 ? '+' : ''}${fmtNum(netPower)}`
                      : '--'
                    : solarToday.samples < 2
                    ? '--'
                    : solarToday.kwh >= 0.1
                    ? fmtNum(solarToday.kwh)
                    : fmtNum(solarToday.wh),
                  note: hasInaSolar
                    ? backupRatio != null
                      ? `Rasio ${fmtNum(backupRatio)}% • ${netPower != null && netPower >= 0 ? 'Surplus' : 'Defisit'}`
                      : 'Solar − Beban'
                    : `Estimasi dari ${solarToday.samples} data hari ini`,
                  icon: BatteryCharging,
                },
              ].map((c) => {
                const Icon = c.icon;
                return (
                  <div
                    key={c.key}
                    className="rounded-xl bg-gray-50 border border-gray-100 p-4 flex flex-col gap-2 min-w-0"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-medium text-gray-500 leading-tight min-w-0">{c.title}</span>
                      <span className="w-8 h-8 rounded-md bg-white border border-gray-100 flex items-center justify-center shrink-0">
                        <Icon className="w-4 h-4 text-amber-600" strokeWidth={2} />
                      </span>
                    </div>
                    <div className="flex items-baseline gap-1">
                      <span className="text-2xl sm:text-3xl font-bold text-gray-800 tabular-nums leading-none">
                        {c.value}
                      </span>
                      <span className="text-sm font-semibold text-gray-500">{c.unit}</span>
                    </div>
                    <span className="text-[11px] text-gray-500 leading-snug">{c.note}</span>
                  </div>
                );
              })}
            </div>

            {/* Penghematan Listrik & Estimasi Biaya Per Hari / Per Bulan (Data Real) */}
            <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-emerald-950">
                    Penghematan Listrik &amp; Estimasi Biaya (Data Real)
                  </h3>
                  <p className="text-[11px] text-emerald-800/80 mt-0.5 tabular-nums">
                    {avgRealSolarW != null || avgRealLoadW != null
                      ? `Rata-rata real: Solar ${
                          avgRealSolarW != null ? `${fmtNum(avgRealSolarW)} W` : '--'
                        } (${realSolarSamples.length} data) · Beban ~${
                          avgRealLoadW != null ? `${fmtNum(avgRealLoadW)} W` : '--'
                        } (${realLoadSamples.length} data)`
                      : 'Dihitung otomatis dari rata-rata daya real INA219 & beban rangkaian.'}
                  </p>
                </div>
                <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-white border border-emerald-200 text-[11px] font-semibold text-emerald-800 tabular-nums">
                  Tarif: Rp {plnTariffIdr.toLocaleString('id-ID', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}/kWh
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {/* 1. Aktual Terkumpul */}
                <div className="rounded-lg bg-white border border-emerald-100 p-3.5 space-y-1.5">
                  <div className="text-[11px] font-semibold text-gray-500">Aktual Terkumpul (Hari Ini)</div>
                  <div className="text-xl font-bold text-emerald-700 tabular-nums leading-tight">
                    {hasInaSolar ? fmtRupiah(solarSavedActualRp) : 'Rp --'}
                  </div>
                  <div className="text-[11px] text-gray-500 tabular-nums">
                    Solar: {hasInaSolar ? `${fmtNum(solarWhActual)} Wh (${fmtNum(solarWhActual / 1000)} kWh)` : 'Menunggu INA219'}
                  </div>
                  <div className="pt-1.5 border-t border-gray-100 text-[11px] text-gray-600 space-y-0.5 tabular-nums">
                    <div>Biaya Beban PLN: <strong>{loadWhActual > 0 ? fmtRupiah(loadCostActualRp) : 'Rp 0'}</strong> ({fmtNum(loadWhActual)} Wh)</div>
                    {hasInaSolar && (
                      <div>
                        Selisih Aktual:{' '}
                        <strong className={netSavedActualRp >= 0 ? 'text-emerald-700' : 'text-red-600'}>
                          {fmtRupiah(netSavedActualRp, true)}
                        </strong>
                      </div>
                    )}
                  </div>
                </div>

                {/* 2. Estimasi Per Hari */}
                <div className="rounded-lg bg-white border border-emerald-100 p-3.5 space-y-1.5">
                  <div className="text-[11px] font-semibold text-gray-500">Estimasi Per Hari</div>
                  <div className="text-xl font-bold text-emerald-700 tabular-nums leading-tight">
                    {estDailySolarRp != null ? `${fmtRupiah(estDailySolarRp)}/hari` : 'Rp --'}
                  </div>
                  <div className="text-[11px] text-gray-500 tabular-nums">
                    Solar: {estDailySolarWh != null ? `${fmtNum(estDailySolarWh)} Wh/hari (5 jam/hari)` : 'Menunggu data INA219'}
                  </div>
                  <div className="pt-1.5 border-t border-gray-100 text-[11px] text-gray-600 space-y-0.5 tabular-nums">
                    <div>
                      Biaya Beban PLN:{' '}
                      <strong>{estDailyLoadRp != null ? `${fmtRupiah(estDailyLoadRp)}/hari` : 'Rp --'}</strong>
                      {estDailyLoadWh != null ? ` (${fmtNum(estDailyLoadWh)} Wh)` : ''}
                    </div>
                    {estDailyNetRp != null && (
                      <div>
                        Selisih / Hari:{' '}
                        <strong className={estDailyNetRp >= 0 ? 'text-emerald-700' : 'text-red-600'}>
                          {fmtRupiah(estDailyNetRp, true)}/hari
                        </strong>
                      </div>
                    )}
                  </div>
                </div>

                {/* 3. Estimasi Per Bulan (30 Hari) */}
                <div className="rounded-lg bg-white border border-emerald-100 p-3.5 space-y-1.5">
                  <div className="text-[11px] font-semibold text-gray-500">Estimasi Per Bulan (30 Hari)</div>
                  <div className="text-xl font-bold text-emerald-700 tabular-nums leading-tight">
                    {estMonthlySolarRp != null ? `${fmtRupiah(estMonthlySolarRp)}/bln` : 'Rp --'}
                  </div>
                  <div className="text-[11px] text-gray-500 tabular-nums">
                    {estMonthlySolarKwh != null
                      ? `Solar: ${fmtNum(estMonthlySolarKwh)} kWh/bln · ~${fmtRupiah(estYearlySolarRp)}/thn`
                      : 'Menunggu data INA219'}
                  </div>
                  <div className="pt-1.5 border-t border-gray-100 text-[11px] text-gray-600 space-y-0.5 tabular-nums">
                    <div>
                      Biaya Beban PLN:{' '}
                      <strong>{estMonthlyLoadRp != null ? `${fmtRupiah(estMonthlyLoadRp)}/bln` : 'Rp --'}</strong>
                      {estMonthlyLoadKwh != null ? ` (${fmtNum(estMonthlyLoadKwh)} kWh)` : ''}
                    </div>
                    {estMonthlyNetRp != null && (
                      <div>
                        Selisih / Bulan:{' '}
                        <strong className={estMonthlyNetRp >= 0 ? 'text-emerald-700' : 'text-red-600'}>
                          {fmtRupiah(estMonthlyNetRp, true)}/bln
                        </strong>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-gray-800">
                  {hasInaSolar
                    ? 'Kurva Daya Solar vs Beban Rangkaian'
                    : isEspPowerEst
                    ? 'Kurva tegangan & daya ESP32'
                    : 'Kurva keluaran panel'}
                </h3>
                <div className="inline-flex p-1 rounded-lg bg-gray-50 border border-gray-100">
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
                      className={`h-8 px-3 rounded-md text-xs font-semibold transition-colors ${
                        solarChartTab === t.id
                          ? 'bg-green-600 text-white'
                          : 'text-gray-500 hover:text-gray-800'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              {chartData.filter((d) => d.pvVoltage != null || d.pvPower != null).length < 2 ? (
                <div className="h-48 flex items-center justify-center text-sm text-gray-500 rounded-xl bg-gray-50 border border-gray-100">
                  {isEspPowerEst
                    ? 'Menunggu minimal 2 data tegangan/daya untuk menampilkan kurva.'
                    : 'Menunggu minimal 2 data panel surya untuk menampilkan kurva.'}
                </div>
              ) : (
                <div className="h-56 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={chartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" />
                      <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#6b7280' }} />
                      <YAxis
                        tick={{ fontSize: 11, fill: '#6b7280' }}
                        tickFormatter={(v) => (typeof v === 'number' ? fmtNum(v) : v)}
                      />
                      <Tooltip
                        formatter={(v: any) => (typeof v === 'number' ? fmtNum(v) : v)}
                        contentStyle={{
                          backgroundColor: '#FFFFFF',
                          borderColor: '#e5e7eb',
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
                            ? 'Daya Solar (W)'
                            : solarChartTab === 'voltage'
                            ? 'Tegangan Solar (V)'
                            : 'Arus Solar (A)'
                        }
                        stroke="#f59e0b"
                        fill="#fde68a"
                        fillOpacity={0.55}
                        strokeWidth={2}
                      />
                      {chartData.some((d) => d.loadPower != null) && (
                        <Area
                          type="monotone"
                          dataKey={
                            solarChartTab === 'power'
                              ? 'loadPower'
                              : solarChartTab === 'voltage'
                              ? 'loadVoltage'
                              : 'loadCurrent'
                          }
                          name={
                            solarChartTab === 'power'
                              ? 'Beban Rangkaian (W)'
                              : solarChartTab === 'voltage'
                              ? 'Tegangan Rangkaian (V)'
                              : 'Arus Beban (A)'
                          }
                          stroke="#dc2626"
                          fill="none"
                          strokeWidth={2}
                          strokeDasharray="4 4"
                        />
                      )}
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </section>

          {/* Single Clean Tabbed Trend Chart */}
          <section className="rounded-xl bg-white border border-gray-200 shadow p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-bold text-gray-800">
                Grafik Tren
              </h2>
              <div className="inline-flex p-1 rounded-lg bg-gray-50 border border-gray-100">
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
                    className={`h-8 px-3 rounded-md text-xs font-semibold transition-colors ${
                      chartTab === t.id
                        ? 'bg-green-600 text-white'
                        : 'text-gray-500 hover:text-gray-800'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            {chartData.length < 2 ? (
              <div className="h-56 flex items-center justify-center text-sm text-gray-500">
                Menunggu minimal 2 data untuk menampilkan grafik.
              </div>
            ) : (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  {chartTab === 'soil' ? (
                    <LineChart data={chartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" />
                      <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#6b7280' }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#6b7280' }} tickFormatter={(v) => (typeof v === 'number' ? fmtNum(v) : v)} />
                      <Tooltip
                        formatter={(v: any) => (typeof v === 'number' ? fmtNum(v) : v)}
                        contentStyle={{
                          backgroundColor: '#FFFFFF',
                          borderColor: '#e5e7eb',
                          borderRadius: '10px',
                          fontSize: '12px',
                        }}
                      />
                      <Line type="monotone" dataKey="soil1" stroke="#15803d" name={config.label_1} strokeWidth={2} dot={false} />
                      <Line type="monotone" dataKey="soil2" stroke="#16a34a" name={config.label_2} strokeWidth={2} dot={false} />
                      <Line type="monotone" dataKey="soil3" stroke="#4ade80" name={config.label_3} strokeWidth={2} dot={false} />
                      <Line type="monotone" dataKey="soil4" stroke="#0d9488" name={config.label_4} strokeWidth={2} dot={false} />
                      <Line type="monotone" dataKey="soil5" stroke="#65a30d" name={config.label_5} strokeWidth={2} dot={false} />
                    </LineChart>
                  ) : chartTab === 'air' ? (
                    <LineChart data={chartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" />
                      <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#6b7280' }} />
                      <YAxis
                        tick={{ fontSize: 11, fill: '#6b7280' }}
                        tickFormatter={(v) => (typeof v === 'number' ? fmtNum(v) : v)}
                      />
                      <Tooltip
                        formatter={(v: any) => (typeof v === 'number' ? fmtNum(v) : v)}
                        contentStyle={{
                          backgroundColor: '#FFFFFF',
                          borderColor: '#e5e7eb',
                          borderRadius: '10px',
                          fontSize: '12px',
                        }}
                      />
                      <Line type="monotone" dataKey="temperature" stroke="#dc2626" name="Suhu (°C)" strokeWidth={2} dot={false} />
                      <Line type="monotone" dataKey="humidity" stroke="#2563eb" name="Lembab (%)" strokeWidth={2} dot={false} />
                    </LineChart>
                  ) : (
                    <AreaChart data={chartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" />
                      <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#6b7280' }} />
                      <YAxis
                        tick={{ fontSize: 11, fill: '#6b7280' }}
                        tickFormatter={(v) => (typeof v === 'number' ? fmtNum(v) : v)}
                      />
                      <Tooltip
                        formatter={(v: any) => (typeof v === 'number' ? fmtNum(v) : v)}
                        contentStyle={{
                          backgroundColor: '#FFFFFF',
                          borderColor: '#e5e7eb',
                          borderRadius: '10px',
                          fontSize: '12px',
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="lux"
                        stroke="#f59e0b"
                        fill="#fde68a"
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
            <section className="rounded-xl bg-white border border-gray-200 shadow overflow-hidden">
              <div className="px-5 py-3.5 flex items-center justify-between border-b border-gray-100">
                <h2 className="text-base font-bold text-gray-800">
                  Riwayat ({readings.length})
                </h2>
                {readings.length > 8 && (
                  <button
                    type="button"
                    onClick={() => setShowAllHistory((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-green-600 hover:underline"
                  >
                    {showAllHistory ? 'Ringkas' : 'Lihat lebih banyak'}
                    {showAllHistory ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                )}
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full text-xs sm:text-sm">
                  <thead className="bg-gray-50 text-gray-500">
                    <tr>
                      <th className="px-4 py-2.5 text-left font-semibold">Waktu</th>
                      <th className="px-4 py-2.5 text-right font-semibold">Tanah</th>
                      <th className="px-4 py-2.5 text-right font-semibold">Suhu</th>
                      <th className="px-4 py-2.5 text-right font-semibold">Lembab</th>
                      <th className="px-4 py-2.5 text-right font-semibold">Cahaya</th>
                      <th className="px-4 py-2.5 text-right font-semibold">Tegangan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {readings.slice(0, showAllHistory ? 25 : 8).map((r) => {
                      const avg = computeAvg(r);
                      return (
                        <tr key={r.id} className="hover:bg-gray-50">
                          <td className="px-4 py-2.5 whitespace-nowrap text-gray-500 tabular-nums">
                            {new Date(r.received_at || r.timestamp || '').toLocaleTimeString('id-ID', {
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                            })}
                          </td>
                          <td className="px-4 py-2.5 text-right font-semibold text-green-600 tabular-nums">
                            {avg != null ? `${fmtNum(avg)}%` : '--'}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums">
                            {r.temperature_C != null ? `${fmtNum(r.temperature_C)}°C` : '--'}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums">
                            {r.humidity_ != null ? `${fmtNum(r.humidity_)}%` : '--'}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums">
                            {r.light_lux != null ? `${fmtNum(r.light_lux)} lx` : '--'}
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums">
                            {r.sol_voltage_V != null ? `${fmtNum(r.sol_voltage_V)}V` : '--'}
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
          <section className="rounded-xl bg-white border border-gray-200 shadow p-5 space-y-4">
            <div>
              <h2 className="text-base font-bold text-gray-800">
                Kalibrasi Sensor Tanah
              </h2>
              <p className="text-xs text-gray-500 mt-0.5">
                Saat sensor kering, tekan Ambil pada Kering. Saat sensor di tanah basah, tekan Ambil pada Basah. Nilai ADC ESP32 ada di rentang 0–4095.{' '}
                Sensor 4 &amp; 5 masih dummy: nilainya disimpan, tapi baru dipakai setelah firmware ESP32 mendukung sensor tersebut.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {(
                [
                  { idx: 1, dk: 'dry_1', wk: 'wet_1', adc: latest?.soil_adc_1, lbl: draft.label_1, dummy: false },
                  { idx: 2, dk: 'dry_2', wk: 'wet_2', adc: latest?.soil_adc_2, lbl: draft.label_2, dummy: false },
                  { idx: 3, dk: 'dry_3', wk: 'wet_3', adc: latest?.soil_adc_3, lbl: draft.label_3, dummy: false },
                  { idx: 4, dk: 'dry_4', wk: 'wet_4', adc: latest?.soil_adc_4, lbl: draft.label_4, dummy: true },
                  { idx: 5, dk: 'dry_5', wk: 'wet_5', adc: latest?.soil_adc_5, lbl: draft.label_5, dummy: true },
                ] as const
              ).map((s) => (
                <div key={s.idx} className="rounded-xl bg-gray-50 border border-gray-100 p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2 text-sm font-semibold">
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span className="truncate" title={s.lbl}>{s.lbl}</span>
                      {s.dummy && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white border border-gray-100 text-gray-500 shrink-0">
                          Dummy
                        </span>
                      )}
                    </span>
                    <span className="text-xs text-gray-500 tabular-nums whitespace-nowrap shrink-0">ADC {s.adc ?? '--'}</span>
                  </div>
                  {soilProblems[s.idx] && (
                    <p className="text-xs text-amber-600">Tidak dipakai AI: {soilProblems[s.idx]}.</p>
                  )}
                  <div className="space-y-1">
                    <label htmlFor={`dry-${s.idx}`} className="text-xs font-medium text-gray-500">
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
                        className="h-11 w-full px-3 rounded-lg bg-white border border-gray-200 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-green-600"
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
                        className="h-11 px-3 rounded-lg bg-white border border-gray-200 text-xs font-semibold text-green-600 hover:bg-gray-100 disabled:opacity-40 shrink-0"
                      >
                        Ambil
                      </button>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label htmlFor={`wet-${s.idx}`} className="text-xs font-medium text-gray-500">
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
                        className="h-11 w-full px-3 rounded-lg bg-white border border-gray-200 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-green-600"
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
                        className="h-11 px-3 rounded-lg bg-white border border-gray-200 text-xs font-semibold text-green-600 hover:bg-gray-100 disabled:opacity-40 shrink-0"
                      >
                        Ambil
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <GreenhouseProfileSettings
            draft={draft}
            saved={config}
            onChange={(patch) => {
              setDraft({ ...draft, ...patch });
              setDirty(true);
            }}
          />

          {/* Thresholds & Device Labels */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <section className="rounded-xl bg-white border border-gray-200 shadow p-5 space-y-4">
              <h2 className="text-base font-bold text-gray-800">
                Batas Ideal
              </h2>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="cfg-dry-min" className="text-xs font-medium text-gray-500">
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
                    className="h-11 w-full px-3 rounded-lg bg-gray-50 border border-gray-200 text-sm tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-green-600"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="cfg-wet-max" className="text-xs font-medium text-gray-500">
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
                    className="h-11 w-full px-3 rounded-lg bg-gray-50 border border-gray-200 text-sm tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-green-600"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="cfg-temp-max" className="text-xs font-medium text-gray-500">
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
                    className="h-11 w-full px-3 rounded-lg bg-gray-50 border border-gray-200 text-sm tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-green-600"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="cfg-hum-max" className="text-xs font-medium text-gray-500">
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
                    className="h-11 w-full px-3 rounded-lg bg-gray-50 border border-gray-200 text-sm tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-green-600"
                  />
                </div>
                <div className="col-span-2 space-y-1.5 pt-2 border-t border-gray-100">
                  <label htmlFor="cfg-pln-tariff" className="text-xs font-medium text-gray-500">
                    Tarif Listrik PLN (Rp / kWh) untuk Hitung Penghematan
                  </label>
                  <input
                    id="cfg-pln-tariff"
                    type="number"
                    min={100}
                    max={10000}
                    step={0.1}
                    value={draft.pln_tariff_idr ?? 1444.7}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setDraft({
                        ...draft,
                        pln_tariff_idr: Number.isFinite(v) ? v : 1444.7,
                      });
                      setDirty(true);
                    }}
                    className="h-11 w-full px-3 rounded-lg bg-gray-50 border border-gray-200 text-sm tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-green-600"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { label: '900 VA (Rp 1.352)', val: 1352 },
                      { label: '1300/2200 VA (Rp 1.444,7)', val: 1444.7 },
                      { label: '3500+ VA / Bisnis (Rp 1.699,5)', val: 1699.53 },
                    ].map((p) => (
                      <button
                        key={p.val}
                        type="button"
                        onClick={() => {
                          setDraft({ ...draft, pln_tariff_idr: p.val });
                          setDirty(true);
                        }}
                        className={`px-2 py-1 rounded-md text-[11px] font-semibold border transition-colors ${
                          Math.abs((draft.pln_tariff_idr ?? 1444.7) - p.val) < 0.5
                            ? 'bg-green-600 text-white border-green-600'
                            : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </section>

            <section className="rounded-xl bg-white border border-gray-200 shadow p-5 space-y-4">
              <h2 className="text-base font-bold text-gray-800">
                Label &amp; Timer Pengambilan Data
              </h2>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="cfg-interval-sec" className="text-xs font-medium text-gray-500">
                    Interval Kirim ESP32 (detik)
                  </label>
                  <input
                    id="cfg-interval-sec"
                    type="number"
                    min={5}
                    max={3600}
                    step={1}
                    value={Math.round((draft.send_interval_ms || 10000) / 1000)}
                    onChange={(e) => {
                      const sec = Number(e.target.value);
                      setDraft({
                        ...draft,
                        send_interval_ms: Number.isFinite(sec) ? Math.round(sec * 1000) : 10000,
                      });
                      setDirty(true);
                    }}
                    className="h-11 w-full px-3 rounded-lg bg-gray-50 border border-gray-200 text-sm tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-green-600"
                  />
                  <p className="text-[11px] text-gray-400">Rentang 5–3600 detik (maks 1 jam)</p>
                </div>
                <div className="space-y-1">
                  <label htmlFor="cfg-web-refresh-sec" className="text-xs font-medium text-gray-500">
                    Interval Refresh Website (detik)
                  </label>
                  <input
                    id="cfg-web-refresh-sec"
                    type="number"
                    min={5}
                    max={300}
                    step={1}
                    value={draft.web_refresh_sec ?? 10}
                    onChange={(e) => {
                      const sec = Number(e.target.value);
                      setDraft({
                        ...draft,
                        web_refresh_sec: Number.isFinite(sec) ? Math.round(sec) : 10,
                      });
                      setDirty(true);
                    }}
                    className="h-11 w-full px-3 rounded-lg bg-gray-50 border border-gray-200 text-sm tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-green-600"
                  />
                  <p className="text-[11px] text-gray-400">Rentang 5–300 detik (hitung mundur Live)</p>
                </div>
                <div className="space-y-1">
                  <label htmlFor="cfg-lbl1" className="text-xs font-medium text-gray-500">
                    Label Zona 1
                  </label>
                  <input
                    id="cfg-lbl1"
                    value={draft.label_1}
                    onChange={(e) => {
                      setDraft({ ...draft, label_1: e.target.value });
                      setDirty(true);
                    }}
                    className="h-11 w-full px-3 rounded-lg bg-gray-50 border border-gray-200 text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-green-600"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="cfg-lbl2" className="text-xs font-medium text-gray-500">
                    Label Zona 2
                  </label>
                  <input
                    id="cfg-lbl2"
                    value={draft.label_2}
                    onChange={(e) => {
                      setDraft({ ...draft, label_2: e.target.value });
                      setDirty(true);
                    }}
                    className="h-11 w-full px-3 rounded-lg bg-gray-50 border border-gray-200 text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-green-600"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="cfg-lbl3" className="text-xs font-medium text-gray-500">
                    Label Zona 3
                  </label>
                  <input
                    id="cfg-lbl3"
                    value={draft.label_3}
                    onChange={(e) => {
                      setDraft({ ...draft, label_3: e.target.value });
                      setDirty(true);
                    }}
                    className="h-11 w-full px-3 rounded-lg bg-gray-50 border border-gray-200 text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-green-600"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="cfg-lbl4" className="text-xs font-medium text-gray-500">
                    Label Zona 4
                  </label>
                  <input
                    id="cfg-lbl4"
                    value={draft.label_4}
                    onChange={(e) => {
                      setDraft({ ...draft, label_4: e.target.value });
                      setDirty(true);
                    }}
                    className="h-11 w-full px-3 rounded-lg bg-gray-50 border border-gray-200 text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-green-600"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="cfg-lbl5" className="text-xs font-medium text-gray-500">
                    Label Zona 5
                  </label>
                  <input
                    id="cfg-lbl5"
                    value={draft.label_5}
                    onChange={(e) => {
                      setDraft({ ...draft, label_5: e.target.value });
                      setDirty(true);
                    }}
                    className="h-11 w-full px-3 rounded-lg bg-gray-50 border border-gray-200 text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-green-600"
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
              className="inline-flex items-center gap-2 h-11 px-5 rounded-lg bg-green-600 text-white text-sm font-semibold hover:bg-green-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-600 focus-visible:ring-offset-2 focus-visible:ring-offset-white transition-colors"
            >
              <Save className="w-4 h-4" strokeWidth={2} />
              {saving ? 'Menyimpan...' : 'Simpan Pengaturan'}
            </button>
          </div>
        </div>
      )}
    </div>
  );

  if (embedded) {
    return (
      <div className="space-y-6">
        <div className="bg-white rounded-xl shadow-lg p-4 md:p-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl md:text-2xl font-bold text-gray-800">Atamagri GH</h2>
            <p className="text-sm text-gray-500">Monitoring &amp; kendali greenhouse</p>
          </div>
          {controls}
        </div>
        {body}
      </div>
    );
  }

  return (
    <>
      <Head>
        <title>Atamagri GH | Monitoring Greenhouse</title>
      </Head>

      <div className="min-h-screen bg-neutral-50 text-gray-800">
        <header className="sticky top-0 z-30 bg-white border-b border-gray-200 shadow-sm">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <Link
                href="/dashboard"
                className="inline-flex items-center justify-center w-10 h-10 rounded-lg border border-gray-200 hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-600 transition-colors"
                aria-label="Kembali ke Dashboard"
              >
                <ArrowLeft className="w-4 h-4 text-green-700" strokeWidth={1.75} />
              </Link>
              <img src="/images/logo.png" alt="Atamagri" className="h-9 w-auto object-contain" />
              <div className="hidden sm:block h-6 w-px bg-gray-200" />
              <h1 className="text-lg sm:text-xl font-bold text-gray-800 leading-tight">Atamagri GH</h1>
            </div>
            {controls}
          </div>
        </header>

        <main className="max-w-6xl mx-auto px-4 sm:px-6 py-6">{body}</main>
      </div>
    </>
  );
}
