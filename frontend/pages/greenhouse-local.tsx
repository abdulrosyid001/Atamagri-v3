import React, { useState, useEffect, useCallback } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import {
  Thermometer,
  Droplets,
  Sprout,
  Settings,
  Activity,
  RefreshCw,
  Wifi,
  WifiOff,
  Save,
  RotateCcw,
  Trash2,
  Copy,
  Check,
  FlaskConical,
  AlertTriangle,
  ArrowLeft,
  Sliders,
} from 'lucide-react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../components/ui/card';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import type { GreenhouseConfig, LocalSensorRecord } from '../lib/local-greenhouse-store';

function fmtNum(v?: number | null): string {
  if (v == null || !Number.isFinite(v)) return '--';
  return String(Math.round((v + Number.EPSILON) * 100) / 100);
}

const DEFAULT_CONFIG: GreenhouseConfig = {
  device_id: 'ESP32-GH-001',
  send_interval_ms: 5000,
  calibration: {
    dry_1: 3200,
    wet_1: 1200,
    dry_2: 3200,
    wet_2: 1200,
    dry_3: 3200,
    wet_3: 1200,
  },
  thresholds: {
    soil_dry_min: 30,
    soil_wet_max: 75,
    temp_max: 35,
    humidity_max: 85,
  },
  sensor_labels: {
    soil_1: 'Soil Sensor 1 (Pin 32)',
    soil_2: 'Soil Sensor 2 (Pin 33)',
    soil_3: 'Soil Sensor 3 (Pin 34)',
  },
  version: 1,
  updated_at: '',
};

export default function GreenhouseLocalDashboard() {
  const [activeTab, setActiveTab] = useState<'monitor' | 'config'>('monitor');
  const [readings, setReadings] = useState<LocalSensorRecord[]>([]);
  const [latest, setLatest] = useState<LocalSensorRecord | null>(null);
  const [config, setConfig] = useState<GreenhouseConfig>(DEFAULT_CONFIG);
  const [draftConfig, setDraftConfig] = useState<GreenhouseConfig>(DEFAULT_CONFIG);
  const [configDirty, setConfigDirty] = useState(false);
  const [serverIps, setServerIps] = useState<string[]>([]);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const showToast = (type: 'success' | 'error', text: string) => {
    setStatusMessage({ type, text });
    setTimeout(() => setStatusMessage(null), 4000);
  };

  const fetchData = useCallback(async () => {
    try {
      const res = await fetch('/api/local/sensor-data?limit=60');
      if (!res.ok) throw new Error('Gagal mengambil data lokal');
      const json = await res.json();
      setReadings(json.data || []);
      setLatest(json.latest || null);
      if (json.config) {
        setConfig(json.config);
        setDraftConfig((prev) => (configDirty ? prev : json.config));
      }
      if (Array.isArray(json.server_ips)) {
        setServerIps(json.server_ips);
      }
    } catch (err) {
      console.error('Error fetching local data:', err);
    } finally {
      setLoading(false);
    }
  }, [configDirty]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    if (!autoRefresh) return;
    const interval = setInterval(fetchData, 2000);
    return () => clearInterval(interval);
  }, [autoRefresh, fetchData]);

  const isDeviceOnline = () => {
    if (!latest?.received_at) return false;
    const diffMs = Date.now() - new Date(latest.received_at).getTime();
    const timeoutMs = Math.max(config.send_interval_ms * 3, 20000);
    return diffMs < timeoutMs;
  };

  const getSoilStatus = (moisture?: number) => {
    if (moisture == null) return { label: 'Belum ada data', badge: 'bg-gray-100 text-gray-600', bar: 'bg-gray-300' };
    if (moisture < config.thresholds.soil_dry_min) {
      return { label: 'Kering • Perlu Siram', badge: 'bg-red-100 text-red-700', bar: 'bg-red-500' };
    }
    if (moisture > config.thresholds.soil_wet_max) {
      return { label: 'Basah', badge: 'bg-blue-100 text-blue-700', bar: 'bg-blue-500' };
    }
    return { label: 'Optimal', badge: 'bg-emerald-100 text-emerald-700', bar: 'bg-emerald-500' };
  };

  const handleSaveConfig = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/local/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draftConfig),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'Gagal menyimpan konfigurasi');
      setConfig(json.config);
      setDraftConfig(json.config);
      setConfigDirty(false);
      showToast('success', `Konfigurasi v${json.config.version} tersimpan! ESP32 akan sinkron otomatis pada kiriman berikutnya.`);
    } catch (err: any) {
      showToast('error', err.message || 'Gagal menyimpan konfigurasi');
    } finally {
      setSaving(false);
    }
  };

  const handleResetConfig = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/local/config', { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error('Gagal reset konfigurasi');
      setConfig(json.config);
      setDraftConfig(json.config);
      setConfigDirty(false);
      showToast('success', 'Konfigurasi dikembalikan ke default (DRY=3200, WET=1200).');
    } catch (err: any) {
      showToast('error', err.message || 'Gagal reset konfigurasi');
    } finally {
      setSaving(false);
    }
  };

  const handleClearHistory = async () => {
    try {
      const res = await fetch('/api/local/sensor-data', { method: 'DELETE' });
      if (!res.ok) throw new Error('Gagal menghapus riwayat');
      setReadings([]);
      setLatest(null);
      showToast('success', 'Riwayat data lokal berhasil dibersihkan.');
    } catch (err: any) {
      showToast('error', err.message || 'Gagal menghapus riwayat');
    }
  };

  const handleSimulateEsp = async () => {
    setSimulating(true);
    try {
      const adc1 = Math.floor(1500 + Math.random() * 1400);
      const adc2 = Math.floor(1500 + Math.random() * 1400);
      const adc3 = Math.floor(1500 + Math.random() * 1400);
      const mapAdc = (adc: number, dry: number, wet: number) => {
        if (dry === wet) return 50;
        const pct = Math.round(((adc - dry) * 100) / (wet - dry));
        return Math.min(Math.max(pct, 0), 100);
      };

      const s1 = mapAdc(adc1, config.calibration.dry_1, config.calibration.wet_1);
      const s2 = mapAdc(adc2, config.calibration.dry_2, config.calibration.wet_2);
      const s3 = mapAdc(adc3, config.calibration.dry_3, config.calibration.wet_3);

      const res = await fetch('/api/local/sensor-data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          device_id: config.device_id,
          timestamp: new Date().toISOString(),
          temperature_C: Number((25 + Math.random() * 7).toFixed(1)),
          humidity_: Number((55 + Math.random() * 25).toFixed(1)),
          soil_moisture_1: s1,
          soil_moisture_2: s2,
          soil_moisture_3: s3,
          soil_adc_1: adc1,
          soil_adc_2: adc2,
          soil_adc_3: adc3,
          config_version: config.version,
          source: 'simulator',
        }),
      });
      if (!res.ok) throw new Error('Gagal mengirim data simulasi');
      await fetchData();
      showToast('success', 'Data simulasi ESP32 berhasil dikirim.');
    } catch (err: any) {
      showToast('error', err.message || 'Gagal simulasi');
    } finally {
      setSimulating(false);
    }
  };

  const primaryIp = serverIps[0] || 'localhost';
  const espEndpointUrl = `http://${primaryIp}:3000/api/local/sensor-data`;

  const handleCopyUrl = () => {
    navigator.clipboard.writeText(espEndpointUrl);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 2000);
  };

  const chartData = readings
    .slice(0, 30)
    .reverse()
    .map((r) => {
      const date = new Date(r.received_at || r.timestamp);
      const time = !isNaN(date.getTime())
        ? date.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
        : '--';
      const r2 = (v?: number | null) =>
        v != null && Number.isFinite(v) ? Math.round((v + Number.EPSILON) * 100) / 100 : undefined;
      return {
        time,
        temperature: r2(r.temperature_C),
        humidity: r2(r.humidity_),
        soil1: r2(r.soil_moisture_1),
        soil2: r2(r.soil_moisture_2),
        soil3: r2(r.soil_moisture_3),
        soilAvg: r2(r.soil_moisture),
      };
    });

  const online = isDeviceOnline();
  const isConfigSynced = latest?.config_version != null && latest.config_version === config.version;

  return (
    <>
      <Head>
        <title>Atamagri Greenhouse — Local Dashboard</title>
      </Head>

      <div className="min-h-screen bg-slate-50 text-slate-900">
        {/* Top Bar */}
        <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-sm">
                <Sprout className="w-6 h-6" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-xl font-bold text-slate-900">Atamagri Greenhouse</h1>
                  <Badge variant="outline" className="border-emerald-300 text-emerald-700 bg-emerald-50">
                    Local Mode
                  </Badge>
                </div>
                <p className="text-xs text-slate-500">
                  Monitoring 3 Sensor Tanah + DHT22 &amp; Konfigurasi ESP32 Lokal
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium ${
                  online ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {online ? <Wifi className="w-3.5 h-3.5 text-emerald-600" /> : <WifiOff className="w-3.5 h-3.5 text-slate-400" />}
                <span>{online ? 'ESP32 Online' : 'Menunggu ESP32'}</span>
              </div>

              <Button
                variant={autoRefresh ? 'default' : 'outline'}
                size="sm"
                onClick={() => setAutoRefresh(!autoRefresh)}
                className={autoRefresh ? 'bg-emerald-600 hover:bg-emerald-700' : ''}
              >
                <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${autoRefresh ? 'animate-spin' : ''}`} />
                {autoRefresh ? 'Live (2s)' : 'Auto-Refresh Off'}
              </Button>

              <Button
                variant="outline"
                size="sm"
                onClick={handleSimulateEsp}
                disabled={simulating}
              >
                <FlaskConical className="w-3.5 h-3.5 mr-1.5" />
                {simulating ? 'Mengirim...' : 'Test Simulasi'}
              </Button>

              <Link href="/dashboard">
                <Button variant="ghost" size="sm">
                  <ArrowLeft className="w-3.5 h-3.5 mr-1.5" />
                  Cloud Dashboard
                </Button>
              </Link>
            </div>
          </div>
        </header>

        <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
          {/* Status Toast */}
          {statusMessage && (
            <div
              className={`p-3.5 rounded-lg border text-sm flex items-center justify-between ${
                statusMessage.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-800'
              }`}
            >
              <span>{statusMessage.text}</span>
              <button onClick={() => setStatusMessage(null)} className="text-xs underline ml-4">
                Tutup
              </button>
            </div>
          )}

          {/* ESP32 Endpoint Info Bar */}
          <Card className="bg-slate-900 text-white border-slate-800">
            <CardContent className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="text-xs uppercase tracking-wider text-emerald-400 font-semibold">
                  Local Endpoint untuk ESP32 (Satu Jaringan WiFi)
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="bg-slate-800 px-3 py-1 rounded text-sm font-mono text-emerald-300">
                    {espEndpointUrl}
                  </code>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={handleCopyUrl}
                    className="h-7 text-xs bg-slate-700 hover:bg-slate-600 text-white border-0"
                  >
                    {copiedUrl ? <Check className="w-3.5 h-3.5 mr-1" /> : <Copy className="w-3.5 h-3.5 mr-1" />}
                    {copiedUrl ? 'Tersalin' : 'Salin URL'}
                  </Button>
                </div>
                {serverIps.length > 1 && (
                  <p className="text-xs text-slate-400">
                    IP LAN lain terdeteksi: {serverIps.slice(1).join(', ')}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs">
                <div className="bg-slate-800 px-3 py-2 rounded-lg">
                  <div className="text-slate-400">Device ID</div>
                  <div className="font-mono font-semibold text-white">{latest?.device_id || config.device_id}</div>
                </div>
                <div className="bg-slate-800 px-3 py-2 rounded-lg">
                  <div className="text-slate-400">Config Version</div>
                  <div className="font-semibold flex items-center gap-1.5">
                    <span>v{config.version}</span>
                    {latest && (
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] ${
                          isConfigSynced ? 'bg-emerald-600 text-white' : 'bg-amber-500 text-slate-950'
                        }`}
                      >
                        {isConfigSynced ? 'Synced' : 'Pending ESP32'}
                      </span>
                    )}
                  </div>
                </div>
                <div className="bg-slate-800 px-3 py-2 rounded-lg">
                  <div className="text-slate-400">Update Terakhir</div>
                  <div className="font-semibold text-white">
                    {latest?.received_at
                      ? new Date(latest.received_at).toLocaleTimeString('id-ID')
                      : 'Belum ada'}
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Navigation Tabs */}
          <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
            <Button
              variant={activeTab === 'monitor' ? 'default' : 'ghost'}
              onClick={() => setActiveTab('monitor')}
              className={activeTab === 'monitor' ? 'bg-emerald-600 hover:bg-emerald-700' : ''}
            >
              <Activity className="w-4 h-4 mr-2" />
              Live Monitoring
            </Button>
            <Button
              variant={activeTab === 'config' ? 'default' : 'ghost'}
              onClick={() => setActiveTab('config')}
              className={activeTab === 'config' ? 'bg-emerald-600 hover:bg-emerald-700' : ''}
            >
              <Sliders className="w-4 h-4 mr-2" />
              Konfigurasi &amp; Kalibrasi ESP32
              {configDirty && <span className="ml-2 w-2 h-2 rounded-full bg-amber-400" />}
            </Button>
          </div>

          {loading ? (
            <div className="text-center py-16 text-slate-500">Memuat data lokal...</div>
          ) : activeTab === 'monitor' ? (
            <div className="space-y-6">
              {/* Air Conditions (DHT22) */}
              <div>
                <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500 mb-3">
                  Kondisi Udara (DHT22 • Pin 4)
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Card className="bg-white">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm font-medium text-slate-600 flex items-center justify-between">
                        <span>Suhu Udara</span>
                        <Thermometer className="w-5 h-5 text-red-500" />
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <div className="flex items-baseline justify-between">
                        <div className="text-3xl font-bold text-slate-900">
                          {latest?.temperature_C != null ? `${latest.temperature_C.toFixed(1)} °C` : '--'}
                        </div>
                        {latest?.temperature_C != null && latest.temperature_C > config.thresholds.temp_max ? (
                          <Badge className="bg-red-100 text-red-700 hover:bg-red-100">
                            <AlertTriangle className="w-3 h-3 mr-1" /> Panas (&gt;{config.thresholds.temp_max}°C)
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="text-emerald-700 border-emerald-200 bg-emerald-50">
                            Normal
                          </Badge>
                        )}
                      </div>
                    </CardContent>
                  </Card>

                  <Card className="bg-white">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm font-medium text-slate-600 flex items-center justify-between">
                        <span>Kelembaban Udara</span>
                        <Droplets className="w-5 h-5 text-blue-500" />
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <div className="flex items-baseline justify-between">
                        <div className="text-3xl font-bold text-slate-900">
                          {latest?.humidity_ != null ? `${latest.humidity_.toFixed(1)} %` : '--'}
                        </div>
                        {latest?.humidity_ != null && latest.humidity_ > config.thresholds.humidity_max ? (
                          <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100">
                            <AlertTriangle className="w-3 h-3 mr-1" /> Lembab Tinggi (&gt;{config.thresholds.humidity_max}%)
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="text-blue-700 border-blue-200 bg-blue-50">
                            Normal
                          </Badge>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                </div>
              </div>

              {/* Soil Moisture Sensors */}
              <div>
                <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500 mb-3">
                  Kelembaban Tanah (3 Titik Sensor)
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {[
                    {
                      label: config.sensor_labels.soil_1,
                      value: latest?.soil_moisture_1,
                      adc: latest?.soil_adc_1,
                      dry: config.calibration.dry_1,
                      wet: config.calibration.wet_1,
                    },
                    {
                      label: config.sensor_labels.soil_2,
                      value: latest?.soil_moisture_2,
                      adc: latest?.soil_adc_2,
                      dry: config.calibration.dry_2,
                      wet: config.calibration.wet_2,
                    },
                    {
                      label: config.sensor_labels.soil_3,
                      value: latest?.soil_moisture_3,
                      adc: latest?.soil_adc_3,
                      dry: config.calibration.dry_3,
                      wet: config.calibration.wet_3,
                    },
                  ].map((sensor, idx) => {
                    const status = getSoilStatus(sensor.value);
                    return (
                      <Card key={idx} className="bg-white">
                        <CardHeader className="pb-2">
                          <CardTitle className="text-sm font-medium text-slate-600 flex items-center justify-between">
                            <span className="truncate">{sensor.label}</span>
                            <Sprout className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                          </CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-2.5">
                          <div className="flex items-baseline justify-between">
                            <div className="text-3xl font-bold text-slate-900">
                              {sensor.value != null ? `${sensor.value.toFixed(0)}%` : '--'}
                            </div>
                            <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${status.badge}`}>
                              {status.label}
                            </span>
                          </div>
                          <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                            <div
                              className={`h-full transition-all duration-300 ${status.bar}`}
                              style={{ width: `${Math.min(Math.max(sensor.value ?? 0, 0), 100)}%` }}
                            />
                          </div>
                          <div className="flex items-center justify-between text-xs text-slate-500">
                            <span>ADC: {sensor.adc != null ? sensor.adc : '--'}</span>
                            <span>DRY {sensor.dry} / WET {sensor.wet}</span>
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}

                  {/* Average Soil Card */}
                  {(() => {
                    const avgStatus = getSoilStatus(latest?.soil_moisture);
                    return (
                      <Card className="bg-emerald-50/60 border-emerald-200">
                        <CardHeader className="pb-2">
                          <CardTitle className="text-sm font-medium text-emerald-900 flex items-center justify-between">
                            <span>Rata-rata Tanah</span>
                            <Droplets className="w-4 h-4 text-emerald-600" />
                          </CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-2.5">
                          <div className="flex items-baseline justify-between">
                            <div className="text-3xl font-bold text-emerald-950">
                              {latest?.soil_moisture != null ? `${latest.soil_moisture.toFixed(1)}%` : '--'}
                            </div>
                            <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${avgStatus.badge}`}>
                              {avgStatus.label}
                            </span>
                          </div>
                          <div className="w-full h-2 bg-emerald-100 rounded-full overflow-hidden">
                            <div
                              className={`h-full transition-all duration-300 ${avgStatus.bar}`}
                              style={{ width: `${Math.min(Math.max(latest?.soil_moisture ?? 0, 0), 100)}%` }}
                            />
                          </div>
                          <div className="text-xs text-emerald-800">
                            Target: {config.thresholds.soil_dry_min}% – {config.thresholds.soil_wet_max}%
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })()}
                </div>
              </div>

              {/* Live Charts */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <Card className="bg-white">
                  <CardHeader>
                    <CardTitle className="text-base">Grafik Suhu &amp; Kelembaban Udara</CardTitle>
                    <CardDescription>30 pembacaan terakhir (realtime lokal)</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <ResponsiveContainer width="100%" height={280}>
                      <LineChart data={chartData}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="time" tick={{ fontSize: 11 }} />
                        <YAxis tickFormatter={(v) => (typeof v === 'number' ? fmtNum(v) : v)} />
                        <Tooltip formatter={(v: any) => (typeof v === 'number' ? fmtNum(v) : v)} />
                        <Legend />
                        <Line type="monotone" dataKey="temperature" stroke="#ef4444" name="Suhu (°C)" strokeWidth={2} dot={false} />
                        <Line type="monotone" dataKey="humidity" stroke="#3b82f6" name="Kelembaban (%)" strokeWidth={2} dot={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>

                <Card className="bg-white">
                  <CardHeader>
                    <CardTitle className="text-base">Grafik Kelembaban Tanah (S1, S2, S3)</CardTitle>
                    <CardDescription>Perbandingan 3 titik sensor tanah (%)</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <ResponsiveContainer width="100%" height={280}>
                      <LineChart data={chartData}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="time" tick={{ fontSize: 11 }} />
                        <YAxis domain={[0, 100]} tickFormatter={(v) => (typeof v === 'number' ? fmtNum(v) : v)} />
                        <Tooltip formatter={(v: any) => (typeof v === 'number' ? fmtNum(v) : v)} />
                        <Legend />
                        <Line type="monotone" dataKey="soil1" stroke="#10b981" name="Soil 1 (%)" strokeWidth={2} dot={false} />
                        <Line type="monotone" dataKey="soil2" stroke="#16a34a" name="Soil 2 (%)" strokeWidth={2} dot={false} />
                        <Line type="monotone" dataKey="soil3" stroke="#0d9488" name="Soil 3 (%)" strokeWidth={2} dot={false} />
                        <Line type="monotone" dataKey="soilAvg" stroke="#84cc16" name="Rata-rata (%)" strokeWidth={2} strokeDasharray="5 5" dot={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
              </div>

              {/* Recent Data Table */}
              <Card className="bg-white">
                <CardHeader className="flex flex-row items-center justify-between">
                  <div>
                    <CardTitle className="text-base">Log Pembacaan Terbaru ({readings.length} data)</CardTitle>
                    <CardDescription>Data masuk dari ESP32 &amp; simulator tersimpan lokal</CardDescription>
                  </div>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" onClick={fetchData}>
                      <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                      Refresh
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleClearHistory}
                      className="text-red-600 hover:bg-red-50"
                      disabled={readings.length === 0}
                    >
                      <Trash2 className="w-3.5 h-3.5 mr-1.5" />
                      Hapus Log
                    </Button>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-slate-200 text-sm">
                      <thead className="bg-slate-50">
                        <tr>
                          <th className="px-3 py-2 text-left text-xs font-semibold text-slate-500 uppercase">Waktu</th>
                          <th className="px-3 py-2 text-left text-xs font-semibold text-slate-500 uppercase">Device</th>
                          <th className="px-3 py-2 text-left text-xs font-semibold text-slate-500 uppercase">Suhu</th>
                          <th className="px-3 py-2 text-left text-xs font-semibold text-slate-500 uppercase">Lembab Udara</th>
                          <th className="px-3 py-2 text-left text-xs font-semibold text-slate-500 uppercase">Soil 1 (ADC)</th>
                          <th className="px-3 py-2 text-left text-xs font-semibold text-slate-500 uppercase">Soil 2 (ADC)</th>
                          <th className="px-3 py-2 text-left text-xs font-semibold text-slate-500 uppercase">Soil 3 (ADC)</th>
                          <th className="px-3 py-2 text-left text-xs font-semibold text-slate-500 uppercase">Avg Tanah</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {readings.slice(0, 15).map((r) => (
                          <tr key={r.id} className="hover:bg-slate-50">
                            <td className="px-3 py-2 whitespace-nowrap text-slate-600">
                              {new Date(r.received_at || r.timestamp).toLocaleTimeString('id-ID')}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <span className="font-medium text-slate-900">{r.device_id}</span>
                              {r.source === 'simulator' && (
                                <Badge variant="outline" className="ml-1.5 text-[10px] py-0">sim</Badge>
                              )}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              {r.temperature_C != null ? `${r.temperature_C.toFixed(1)}°C` : '--'}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              {r.humidity_ != null ? `${r.humidity_.toFixed(1)}%` : '--'}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              {r.soil_moisture_1 != null ? `${fmtNum(r.soil_moisture_1)}%` : '--'}
                              {r.soil_adc_1 != null && <span className="text-xs text-slate-400 ml-1">({r.soil_adc_1})</span>}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              {r.soil_moisture_2 != null ? `${fmtNum(r.soil_moisture_2)}%` : '--'}
                              {r.soil_adc_2 != null && <span className="text-xs text-slate-400 ml-1">({r.soil_adc_2})</span>}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              {r.soil_moisture_3 != null ? `${fmtNum(r.soil_moisture_3)}%` : '--'}
                              {r.soil_adc_3 != null && <span className="text-xs text-slate-400 ml-1">({r.soil_adc_3})</span>}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap font-semibold text-emerald-700">
                              {r.soil_moisture != null ? `${r.soil_moisture.toFixed(1)}%` : '--'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {readings.length === 0 && (
                      <div className="text-center py-10 text-slate-500 text-sm">
                        Belum ada data masuk. Arahkan ESP32 ke <code className="bg-slate-100 px-1.5 py-0.5 rounded">{espEndpointUrl}</code> atau klik <strong>Test Simulasi</strong> di kanan atas.
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            </div>
          ) : (
            /* Configuration & Calibration Tab */
            <div className="space-y-6">
              {/* Device & Interval */}
              <Card className="bg-white">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Settings className="w-4 h-4 text-emerald-600" />
                    Pengaturan Perangkat &amp; Interval Pengiriman
                  </CardTitle>
                  <CardDescription>
                    Perubahan disimpan secara lokal dan otomatis dikirim ke ESP32 setiap kali ESP32 melakukan POST data.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <Label htmlFor="device_id">Device ID</Label>
                      <Input
                        id="device_id"
                        value={draftConfig.device_id}
                        onChange={(e) => {
                          setDraftConfig({ ...draftConfig, device_id: e.target.value });
                          setConfigDirty(true);
                        }}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="send_interval">Interval Kirim ESP32 (ms, min 2000ms)</Label>
                      <Input
                        id="send_interval"
                        type="number"
                        min={2000}
                        max={300000}
                        step={1000}
                        value={draftConfig.send_interval_ms}
                        onChange={(e) => {
                          setDraftConfig({ ...draftConfig, send_interval_ms: Number(e.target.value) });
                          setConfigDirty(true);
                        }}
                      />
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {[
                          { label: '2 detik', ms: 2000 },
                          { label: '5 detik', ms: 5000 },
                          { label: '10 detik', ms: 10000 },
                          { label: '30 detik', ms: 30000 },
                          { label: '60 detik', ms: 60000 },
                        ].map((preset) => (
                          <Button
                            key={preset.ms}
                            type="button"
                            size="sm"
                            variant={draftConfig.send_interval_ms === preset.ms ? 'default' : 'outline'}
                            className={`h-7 text-xs ${draftConfig.send_interval_ms === preset.ms ? 'bg-emerald-600 hover:bg-emerald-700' : ''}`}
                            onClick={() => {
                              setDraftConfig({ ...draftConfig, send_interval_ms: preset.ms });
                              setConfigDirty(true);
                            }}
                          >
                            {preset.label}
                          </Button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Custom Sensor Labels */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
                    <div className="space-y-1.5">
                      <Label>Label Sensor Tanah 1 (Pin 32)</Label>
                      <Input
                        value={draftConfig.sensor_labels.soil_1}
                        onChange={(e) => {
                          setDraftConfig({
                            ...draftConfig,
                            sensor_labels: { ...draftConfig.sensor_labels, soil_1: e.target.value },
                          });
                          setConfigDirty(true);
                        }}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>Label Sensor Tanah 2 (Pin 33)</Label>
                      <Input
                        value={draftConfig.sensor_labels.soil_2}
                        onChange={(e) => {
                          setDraftConfig({
                            ...draftConfig,
                            sensor_labels: { ...draftConfig.sensor_labels, soil_2: e.target.value },
                          });
                          setConfigDirty(true);
                        }}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>Label Sensor Tanah 3 (Pin 34)</Label>
                      <Input
                        value={draftConfig.sensor_labels.soil_3}
                        onChange={(e) => {
                          setDraftConfig({
                            ...draftConfig,
                            sensor_labels: { ...draftConfig.sensor_labels, soil_3: e.target.value },
                          });
                          setConfigDirty(true);
                        }}
                      />
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Soil Calibration */}
              <Card className="bg-white">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Sprout className="w-4 h-4 text-emerald-600" />
                    Kalibrasi 3 Sensor Kelembaban Tanah (ADC 0–4095)
                  </CardTitle>
                  <CardDescription>
                    Keringkan sensor di udara lalu klik <strong>Ambil DRY</strong>, atau celupkan ke air lalu klik <strong>Ambil WET</strong> menggunakan nilai ADC realtime dari ESP32.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {(
                      [
                        { idx: 1, pin: 32, dryKey: 'dry_1', wetKey: 'wet_1', adc: latest?.soil_adc_1, label: draftConfig.sensor_labels.soil_1 },
                        { idx: 2, pin: 33, dryKey: 'dry_2', wetKey: 'wet_2', adc: latest?.soil_adc_2, label: draftConfig.sensor_labels.soil_2 },
                        { idx: 3, pin: 34, dryKey: 'dry_3', wetKey: 'wet_3', adc: latest?.soil_adc_3, label: draftConfig.sensor_labels.soil_3 },
                      ] as const
                    ).map((s) => (
                      <div key={s.idx} className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-3">
                        <div className="flex items-center justify-between">
                          <div className="font-semibold text-sm text-slate-800">{s.label}</div>
                          <Badge variant="outline">Pin {s.pin}</Badge>
                        </div>

                        <div className="text-xs bg-white border border-slate-200 rounded-lg px-3 py-2 flex items-center justify-between">
                          <span className="text-slate-500">ADC Aktif:</span>
                          <span className="font-mono font-bold text-slate-900">
                            {s.adc != null ? s.adc : 'Menunggu data'}
                          </span>
                        </div>

                        <div className="space-y-1">
                          <Label className="text-xs">Nilai DRY (0%)</Label>
                          <div className="flex gap-2">
                            <Input
                              type="number"
                              min={0}
                              max={4095}
                              value={draftConfig.calibration[s.dryKey]}
                              onChange={(e) => {
                                setDraftConfig({
                                  ...draftConfig,
                                  calibration: {
                                    ...draftConfig.calibration,
                                    [s.dryKey]: Number(e.target.value),
                                  },
                                });
                                setConfigDirty(true);
                              }}
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={s.adc == null}
                              onClick={() => {
                                if (s.adc == null) return;
                                setDraftConfig({
                                  ...draftConfig,
                                  calibration: {
                                    ...draftConfig.calibration,
                                    [s.dryKey]: s.adc,
                                  },
                                });
                                setConfigDirty(true);
                              }}
                              title="Isi dari ADC saat ini"
                            >
                              Ambil DRY
                            </Button>
                          </div>
                        </div>

                        <div className="space-y-1">
                          <Label className="text-xs">Nilai WET (100%)</Label>
                          <div className="flex gap-2">
                            <Input
                              type="number"
                              min={0}
                              max={4095}
                              value={draftConfig.calibration[s.wetKey]}
                              onChange={(e) => {
                                setDraftConfig({
                                  ...draftConfig,
                                  calibration: {
                                    ...draftConfig.calibration,
                                    [s.wetKey]: Number(e.target.value),
                                  },
                                });
                                setConfigDirty(true);
                              }}
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={s.adc == null}
                              onClick={() => {
                                if (s.adc == null) return;
                                setDraftConfig({
                                  ...draftConfig,
                                  calibration: {
                                    ...draftConfig.calibration,
                                    [s.wetKey]: s.adc,
                                  },
                                });
                                setConfigDirty(true);
                              }}
                              title="Isi dari ADC saat ini"
                            >
                              Ambil WET
                            </Button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>

              {/* Alert Thresholds */}
              <Card className="bg-white">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <AlertTriangle className="w-4 h-4 text-amber-500" />
                    Ambang Batas Status &amp; Peringatan
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="space-y-1.5">
                      <Label>Batas Kering Tanah (%)</Label>
                      <Input
                        type="number"
                        min={0}
                        max={100}
                        value={draftConfig.thresholds.soil_dry_min}
                        onChange={(e) => {
                          setDraftConfig({
                            ...draftConfig,
                            thresholds: { ...draftConfig.thresholds, soil_dry_min: Number(e.target.value) },
                          });
                          setConfigDirty(true);
                        }}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>Batas Basah Tanah (%)</Label>
                      <Input
                        type="number"
                        min={0}
                        max={100}
                        value={draftConfig.thresholds.soil_wet_max}
                        onChange={(e) => {
                          setDraftConfig({
                            ...draftConfig,
                            thresholds: { ...draftConfig.thresholds, soil_wet_max: Number(e.target.value) },
                          });
                          setConfigDirty(true);
                        }}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>Batas Suhu Tinggi (°C)</Label>
                      <Input
                        type="number"
                        min={0}
                        max={80}
                        value={draftConfig.thresholds.temp_max}
                        onChange={(e) => {
                          setDraftConfig({
                            ...draftConfig,
                            thresholds: { ...draftConfig.thresholds, temp_max: Number(e.target.value) },
                          });
                          setConfigDirty(true);
                        }}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>Batas Kelembaban Udara (%)</Label>
                      <Input
                        type="number"
                        min={0}
                        max={100}
                        value={draftConfig.thresholds.humidity_max}
                        onChange={(e) => {
                          setDraftConfig({
                            ...draftConfig,
                            thresholds: { ...draftConfig.thresholds, humidity_max: Number(e.target.value) },
                          });
                          setConfigDirty(true);
                        }}
                      />
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Save / Reset Action Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-4 rounded-xl border border-slate-200">
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleResetConfig}
                  disabled={saving}
                >
                  <RotateCcw className="w-4 h-4 mr-2" />
                  Reset ke Default
                </Button>

                <div className="flex items-center gap-3">
                  {configDirty && (
                    <span className="text-xs text-amber-600 font-medium">Ada perubahan belum disimpan</span>
                  )}
                  <Button
                    type="button"
                    onClick={handleSaveConfig}
                    disabled={saving}
                    className="bg-emerald-600 hover:bg-emerald-700"
                  >
                    <Save className="w-4 h-4 mr-2" />
                    {saving ? 'Menyimpan...' : 'Simpan & Sinkronkan ke ESP32'}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </>
  );
}
