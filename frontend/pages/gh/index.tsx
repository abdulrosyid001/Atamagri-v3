import React, { useState, useEffect, useCallback } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import {
  Thermometer,
  Droplets,
  Sprout,
  Activity,
  RefreshCw,
  Wifi,
  WifiOff,
  Save,
  Sliders,
  AlertTriangle,
  ArrowLeft,
  Cloud,
  CheckCircle2,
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
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../../components/ui/card';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import type { CloudGreenhouseConfig } from '../api/gh/config';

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
  soil_moisture?: number;
  soil_adc_1?: number;
  soil_adc_2?: number;
  soil_adc_3?: number;
  config_version?: number;
}

const DEFAULT_CFG: CloudGreenhouseConfig = {
  device_id: 'ESP32-GH-001',
  send_interval_ms: 15000,
  dry_1: 3200,
  wet_1: 1200,
  dry_2: 3200,
  wet_2: 1200,
  dry_3: 3200,
  wet_3: 1200,
  soil_dry_min: 30,
  soil_wet_max: 75,
  temp_max: 35,
  humidity_max: 85,
  label_1: 'Soil Sensor 1 (Pin 32)',
  label_2: 'Soil Sensor 2 (Pin 33)',
  label_3: 'Soil Sensor 3 (Pin 34)',
  version: 1,
  updated_at: '',
};

export default function GreenhouseOnlineDashboard() {
  const [activeTab, setActiveTab] = useState<'monitor' | 'config'>('monitor');
  const [deviceId, setDeviceId] = useState('ESP32-GH-001');
  const [readings, setReadings] = useState<SensorRecord[]>([]);
  const [config, setConfig] = useState<CloudGreenhouseConfig>(DEFAULT_CFG);
  const [draft, setDraft] = useState<CloudGreenhouseConfig>(DEFAULT_CFG);
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);

  const notify = (ok: boolean, text: string) => {
    setToast({ ok, text });
    setTimeout(() => setToast(null), 4500);
  };

  const fetchAll = useCallback(async () => {
    try {
      const [dataRes, cfgRes] = await Promise.all([
        fetch(`/api/iot/sensor-data?device_id=${encodeURIComponent(deviceId)}&limit=60`),
        fetch(`/api/gh/config?device_id=${encodeURIComponent(deviceId)}`),
      ]);

      if (dataRes.ok) {
        const dj = await dataRes.json();
        setReadings(dj.data || []);
      }
      if (cfgRes.ok) {
        const cj = await cfgRes.json();
        if (cj.config) {
          setConfig(cj.config);
          setDraft((prev) => (dirty ? prev : cj.config));
        }
      }
    } catch (err) {
      console.error('Error loading cloud greenhouse data:', err);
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

  const isOnline = () => {
    if (!latest?.received_at) return false;
    const diff = Date.now() - new Date(latest.received_at).getTime();
    return diff < Math.max(config.send_interval_ms * 3, 60000);
  };

  const computeAvg = (r?: SensorRecord | null) => {
    if (!r) return undefined;
    if (r.soil_moisture != null) return r.soil_moisture;
    const vals = [r.soil_moisture_1, r.soil_moisture_2, r.soil_moisture_3].filter(
      (v): v is number => typeof v === 'number' && !isNaN(v)
    );
    if (!vals.length) return undefined;
    return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
  };

  const soilStatus = (v?: number) => {
    if (v == null) return { label: 'No data', cls: 'bg-slate-100 text-slate-600', bar: 'bg-slate-300' };
    if (v < config.soil_dry_min) return { label: 'Kering • Perlu Siram', cls: 'bg-red-100 text-red-700', bar: 'bg-red-500' };
    if (v > config.soil_wet_max) return { label: 'Basah', cls: 'bg-blue-100 text-blue-700', bar: 'bg-blue-500' };
    return { label: 'Optimal', cls: 'bg-emerald-100 text-emerald-700', bar: 'bg-emerald-500' };
  };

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
      notify(true, `Konfigurasi cloud v${json.config.version} tersimpan! ESP32 akan sinkron otomatis pada kiriman berikutnya.`);
    } catch (e: any) {
      notify(false, e.message || 'Gagal menyimpan konfigurasi');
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
        soilAvg: computeAvg(r),
      };
    });

  const online = isOnline();
  const latestAvg = computeAvg(latest);
  const synced = latest?.config_version != null && latest.config_version === config.version;

  return (
    <>
      <Head>
        <title>Atamagri Greenhouse — Online Dashboard (atamagri.app/gh)</title>
      </Head>

      <div className="min-h-screen bg-slate-50 text-slate-900">
        <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-sm">
                <Sprout className="w-6 h-6" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-xl font-bold text-slate-900">Atamagri Greenhouse</h1>
                  <Badge className="bg-emerald-600 hover:bg-emerald-600 text-white">
                    <Cloud className="w-3 h-3 mr-1" /> Online
                  </Badge>
                </div>
                <p className="text-xs text-slate-500">
                  atamagri.app/gh • Monitoring 3 Sensor Tanah + DHT22 via Internet
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5">
                <Label htmlFor="gh-device" className="text-xs text-slate-500">Device:</Label>
                <Input
                  id="gh-device"
                  value={deviceId}
                  onChange={(e) => setDeviceId(e.target.value)}
                  className="h-8 w-36 text-xs font-mono"
                />
              </div>

              <div
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium ${
                  online ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {online ? <Wifi className="w-3.5 h-3.5 text-emerald-600" /> : <WifiOff className="w-3.5 h-3.5 text-slate-400" />}
                <span>{online ? 'ESP32 Online' : 'Menunggu Data'}</span>
              </div>

              <Button
                variant={autoRefresh ? 'default' : 'outline'}
                size="sm"
                onClick={() => setAutoRefresh(!autoRefresh)}
                className={autoRefresh ? 'bg-emerald-600 hover:bg-emerald-700' : ''}
              >
                <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${autoRefresh ? 'animate-spin' : ''}`} />
                {autoRefresh ? 'Live (5s)' : 'Paused'}
              </Button>

              <Link href="/">
                <Button variant="ghost" size="sm">
                  <ArrowLeft className="w-3.5 h-3.5 mr-1.5" />
                  Home
                </Button>
              </Link>
            </div>
          </div>
        </header>

        <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
          {toast && (
            <div
              className={`p-3.5 rounded-lg border text-sm flex items-center justify-between ${
                toast.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-800'
              }`}
            >
              <span>{toast.text}</span>
              <button onClick={() => setToast(null)} className="text-xs underline ml-4">Tutup</button>
            </div>
          )}

          {/* Status Banner */}
          <Card className="bg-slate-900 text-white border-slate-800">
            <CardContent className="p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
              <div>
                <div className="uppercase tracking-wider text-emerald-400 font-semibold">
                  Cloud Telemetry Endpoint
                </div>
                <code className="text-emerald-300 font-mono text-sm">
                  https://www.atamagri.app/api/iot/sensor-data
                </code>
              </div>
              <div className="flex flex-wrap gap-3">
                <div className="bg-slate-800 px-3 py-2 rounded-lg">
                  <div className="text-slate-400">Config Cloud</div>
                  <div className="font-semibold flex items-center gap-1.5">
                    <span>v{config.version}</span>
                    {latest && (
                      <span className={`px-1.5 py-0.5 rounded text-[10px] ${synced ? 'bg-emerald-600' : 'bg-amber-500 text-slate-950'}`}>
                        {synced ? 'Synced' : 'Pending ESP32'}
                      </span>
                    )}
                  </div>
                </div>
                <div className="bg-slate-800 px-3 py-2 rounded-lg">
                  <div className="text-slate-400">Data Terakhir</div>
                  <div className="font-semibold">
                    {latest?.received_at
                      ? new Date(latest.received_at).toLocaleString('id-ID')
                      : 'Belum ada'}
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Tabs */}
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
              Konfigurasi &amp; Kalibrasi Jarak Jauh
              {dirty && <span className="ml-2 w-2 h-2 rounded-full bg-amber-400" />}
            </Button>
          </div>

          {loading ? (
            <div className="text-center py-16 text-slate-500">Memuat data cloud Greenhouse...</div>
          ) : activeTab === 'monitor' ? (
            <div className="space-y-6">
              {/* Air Conditions */}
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
                    <CardContent className="flex items-baseline justify-between">
                      <div className="text-3xl font-bold">
                        {latest?.temperature_C != null ? `${latest.temperature_C.toFixed(1)} °C` : '--'}
                      </div>
                      {latest?.temperature_C != null && latest.temperature_C > config.temp_max ? (
                        <Badge className="bg-red-100 text-red-700 hover:bg-red-100">
                          <AlertTriangle className="w-3 h-3 mr-1" /> Panas
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-emerald-700 bg-emerald-50 border-emerald-200">Normal</Badge>
                      )}
                    </CardContent>
                  </Card>

                  <Card className="bg-white">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm font-medium text-slate-600 flex items-center justify-between">
                        <span>Kelembaban Udara</span>
                        <Droplets className="w-5 h-5 text-blue-500" />
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="flex items-baseline justify-between">
                      <div className="text-3xl font-bold">
                        {latest?.humidity_ != null ? `${latest.humidity_.toFixed(1)} %` : '--'}
                      </div>
                      {latest?.humidity_ != null && latest.humidity_ > config.humidity_max ? (
                        <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100">
                          <AlertTriangle className="w-3 h-3 mr-1" /> Tinggi
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-blue-700 bg-blue-50 border-blue-200">Normal</Badge>
                      )}
                    </CardContent>
                  </Card>
                </div>
              </div>

              {/* Soil Moisture */}
              <div>
                <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500 mb-3">
                  Kelembaban Tanah (3 Titik Sensor)
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {[
                    { lbl: config.label_1, v: latest?.soil_moisture_1, adc: latest?.soil_adc_1, dr: config.dry_1, wt: config.wet_1 },
                    { lbl: config.label_2, v: latest?.soil_moisture_2, adc: latest?.soil_adc_2, dr: config.dry_2, wt: config.wet_2 },
                    { lbl: config.label_3, v: latest?.soil_moisture_3, adc: latest?.soil_adc_3, dr: config.dry_3, wt: config.wet_3 },
                  ].map((s, idx) => {
                    const st = soilStatus(s.v);
                    return (
                      <Card key={idx} className="bg-white">
                        <CardHeader className="pb-2">
                          <CardTitle className="text-sm font-medium text-slate-600 flex items-center justify-between">
                            <span className="truncate">{s.lbl}</span>
                            <Sprout className="w-4 h-4 text-emerald-600" />
                          </CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-2.5">
                          <div className="flex items-baseline justify-between">
                            <div className="text-3xl font-bold">{s.v != null ? `${s.v.toFixed(0)}%` : '--'}</div>
                            <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${st.cls}`}>{st.label}</span>
                          </div>
                          <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                            <div className={`h-full ${st.bar}`} style={{ width: `${Math.min(Math.max(s.v ?? 0, 0), 100)}%` }} />
                          </div>
                          <div className="flex justify-between text-xs text-slate-500">
                            <span>ADC: {s.adc ?? '--'}</span>
                            <span>{s.dr}/{s.wt}</span>
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}

                  {(() => {
                    const st = soilStatus(latestAvg);
                    return (
                      <Card className="bg-emerald-50/60 border-emerald-200">
                        <CardHeader className="pb-2">
                          <CardTitle className="text-sm font-medium text-emerald-900 flex items-center justify-between">
                            <span>Rata-rata Tanah</span>
                            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                          </CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-2.5">
                          <div className="flex items-baseline justify-between">
                            <div className="text-3xl font-bold text-emerald-950">
                              {latestAvg != null ? `${latestAvg.toFixed(1)}%` : '--'}
                            </div>
                            <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${st.cls}`}>{st.label}</span>
                          </div>
                          <div className="w-full h-2 bg-emerald-100 rounded-full overflow-hidden">
                            <div className={`h-full ${st.bar}`} style={{ width: `${Math.min(Math.max(latestAvg ?? 0, 0), 100)}%` }} />
                          </div>
                          <div className="text-xs text-emerald-800">
                            Target: {config.soil_dry_min}% – {config.soil_wet_max}%
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })()}
                </div>
              </div>

              {/* Charts */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <Card className="bg-white">
                  <CardHeader>
                    <CardTitle className="text-base">Tren Suhu &amp; Kelembaban Udara</CardTitle>
                    <CardDescription>30 data terbaru dari Firebase Cloud</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <ResponsiveContainer width="100%" height={280}>
                      <LineChart data={chartData}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="time" tick={{ fontSize: 11 }} />
                        <YAxis />
                        <Tooltip />
                        <Legend />
                        <Line type="monotone" dataKey="temperature" stroke="#ef4444" name="Suhu (°C)" strokeWidth={2} dot={false} />
                        <Line type="monotone" dataKey="humidity" stroke="#3b82f6" name="Kelembaban (%)" strokeWidth={2} dot={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>

                <Card className="bg-white">
                  <CardHeader>
                    <CardTitle className="text-base">Tren Kelembaban Tanah (S1, S2, S3)</CardTitle>
                    <CardDescription>Perbandingan 3 sensor tanah (%)</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <ResponsiveContainer width="100%" height={280}>
                      <LineChart data={chartData}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="time" tick={{ fontSize: 11 }} />
                        <YAxis domain={[0, 100]} />
                        <Tooltip />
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

              {/* Recent Table */}
              <Card className="bg-white">
                <CardHeader>
                  <CardTitle className="text-base">Riwayat Pembacaan Cloud ({readings.length} data)</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-slate-200 text-sm">
                      <thead className="bg-slate-50">
                        <tr>
                          <th className="px-3 py-2 text-left text-xs font-semibold text-slate-500 uppercase">Waktu</th>
                          <th className="px-3 py-2 text-left text-xs font-semibold text-slate-500 uppercase">Suhu</th>
                          <th className="px-3 py-2 text-left text-xs font-semibold text-slate-500 uppercase">Lembab Udara</th>
                          <th className="px-3 py-2 text-left text-xs font-semibold text-slate-500 uppercase">Soil 1</th>
                          <th className="px-3 py-2 text-left text-xs font-semibold text-slate-500 uppercase">Soil 2</th>
                          <th className="px-3 py-2 text-left text-xs font-semibold text-slate-500 uppercase">Soil 3</th>
                          <th className="px-3 py-2 text-left text-xs font-semibold text-slate-500 uppercase">Avg</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {readings.slice(0, 15).map((r) => {
                          const avg = computeAvg(r);
                          return (
                            <tr key={r.id} className="hover:bg-slate-50">
                              <td className="px-3 py-2 whitespace-nowrap text-slate-600">
                                {new Date(r.received_at || r.timestamp || '').toLocaleString('id-ID')}
                              </td>
                              <td className="px-3 py-2">{r.temperature_C != null ? `${r.temperature_C.toFixed(1)}°C` : '--'}</td>
                              <td className="px-3 py-2">{r.humidity_ != null ? `${r.humidity_.toFixed(1)}%` : '--'}</td>
                              <td className="px-3 py-2">{r.soil_moisture_1 != null ? `${r.soil_moisture_1}%` : '--'}</td>
                              <td className="px-3 py-2">{r.soil_moisture_2 != null ? `${r.soil_moisture_2}%` : '--'}</td>
                              <td className="px-3 py-2">{r.soil_moisture_3 != null ? `${r.soil_moisture_3}%` : '--'}</td>
                              <td className="px-3 py-2 font-semibold text-emerald-700">{avg != null ? `${avg.toFixed(1)}%` : '--'}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {readings.length === 0 && (
                      <div className="text-center py-10 text-slate-500 text-sm">
                        Belum ada data masuk untuk <strong>{deviceId}</strong>. Sambungkan WiFi Internet di dashboard lokal ESP32 (<code>http://atamagri.gh</code>).
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            </div>
          ) : (
            /* Remote Configuration Tab */
            <div className="space-y-6">
              <Card className="bg-white">
                <CardHeader>
                  <CardTitle className="text-base">Pengaturan &amp; Kalibrasi Jarak Jauh ({deviceId})</CardTitle>
                  <CardDescription>
                    Disimpan di Firebase dan otomatis disinkronkan ke ESP32 setiap kali ESP32 mengirim data ke cloud.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <Label>Interval Kirim Cloud (ms, min 5000)</Label>
                      <Input
                        type="number"
                        min={5000}
                        max={300000}
                        step={1000}
                        value={draft.send_interval_ms}
                        onChange={(e) => { setDraft({ ...draft, send_interval_ms: Number(e.target.value) }); setDirty(true); }}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>Label Soil 1</Label>
                      <Input value={draft.label_1} onChange={(e) => { setDraft({ ...draft, label_1: e.target.value }); setDirty(true); }} />
                    </div>
                    <div className="space-y-1.5">
                      <Label>Label Soil 2</Label>
                      <Input value={draft.label_2} onChange={(e) => { setDraft({ ...draft, label_2: e.target.value }); setDirty(true); }} />
                    </div>
                    <div className="space-y-1.5">
                      <Label>Label Soil 3</Label>
                      <Input value={draft.label_3} onChange={(e) => { setDraft({ ...draft, label_3: e.target.value }); setDirty(true); }} />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
                    {(
                      [
                        { idx: 1, dk: 'dry_1', wk: 'wet_1', adc: latest?.soil_adc_1, lbl: draft.label_1 },
                        { idx: 2, dk: 'dry_2', wk: 'wet_2', adc: latest?.soil_adc_2, lbl: draft.label_2 },
                        { idx: 3, dk: 'dry_3', wk: 'wet_3', adc: latest?.soil_adc_3, lbl: draft.label_3 },
                      ] as const
                    ).map((s) => (
                      <div key={s.idx} className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-3">
                        <div className="flex justify-between text-sm font-semibold">
                          <span>{s.lbl}</span>
                          <span className="font-mono text-xs text-slate-500">ADC: {s.adc ?? '--'}</span>
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">DRY (0%)</Label>
                          <div className="flex gap-2">
                            <Input
                              type="number"
                              value={draft[s.dk]}
                              onChange={(e) => { setDraft({ ...draft, [s.dk]: Number(e.target.value) }); setDirty(true); }}
                            />
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={s.adc == null}
                              onClick={() => { if (s.adc != null) { setDraft({ ...draft, [s.dk]: s.adc }); setDirty(true); } }}
                            >
                              Ambil DRY
                            </Button>
                          </div>
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">WET (100%)</Label>
                          <div className="flex gap-2">
                            <Input
                              type="number"
                              value={draft[s.wk]}
                              onChange={(e) => { setDraft({ ...draft, [s.wk]: Number(e.target.value) }); setDirty(true); }}
                            />
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={s.adc == null}
                              onClick={() => { if (s.adc != null) { setDraft({ ...draft, [s.wk]: s.adc }); setDirty(true); } }}
                            >
                              Ambil WET
                            </Button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pt-2">
                    <div className="space-y-1">
                      <Label className="text-xs">Tanah Kering Min (%)</Label>
                      <Input type="number" value={draft.soil_dry_min} onChange={(e) => { setDraft({ ...draft, soil_dry_min: Number(e.target.value) }); setDirty(true); }} />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Tanah Basah Max (%)</Label>
                      <Input type="number" value={draft.soil_wet_max} onChange={(e) => { setDraft({ ...draft, soil_wet_max: Number(e.target.value) }); setDirty(true); }} />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Suhu Tinggi Max (°C)</Label>
                      <Input type="number" value={draft.temp_max} onChange={(e) => { setDraft({ ...draft, temp_max: Number(e.target.value) }); setDirty(true); }} />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Lembab Udara Max (%)</Label>
                      <Input type="number" value={draft.humidity_max} onChange={(e) => { setDraft({ ...draft, humidity_max: Number(e.target.value) }); setDirty(true); }} />
                    </div>
                  </div>

                  <div className="flex justify-end pt-2">
                    <Button onClick={handleSave} disabled={saving} className="bg-emerald-600 hover:bg-emerald-700">
                      <Save className="w-4 h-4 mr-2" />
                      {saving ? 'Menyimpan...' : 'Simpan & Sinkronkan ke ESP32'}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}
        </main>
      </div>
    </>
  );
}
