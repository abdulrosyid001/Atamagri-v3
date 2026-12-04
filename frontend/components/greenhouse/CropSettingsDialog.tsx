import React, { useEffect, useState } from 'react';
import { X, Check } from 'lucide-react';
import {
  CROP_PRESETS, CUSTOM_CROP_ID, GreenhouseSettings, METRICS, METRIC_ORDER, MetricKey, Thresholds, findCrop,
} from '../../lib/greenhouse';

interface Props {
  open: boolean;
  deviceId: string;
  settings: GreenhouseSettings;
  onClose: () => void;
  onSave: (s: GreenhouseSettings) => Promise<void>;
}

const STEP: Record<MetricKey, number> = { temperature: 0.5, humidity: 1, light: 1000, soil: 1 };

export function rangesDiffer(a: Thresholds, b: Thresholds) {
  return METRIC_ORDER.some((k) => a[k].min !== b[k].min || a[k].max !== b[k].max);
}

// Dialog memilih tanaman target per green house. Rentang ideal mengikuti tanaman yang dipilih
// dan boleh disesuaikan; hasilnya disimpan di greenhouse/{deviceId}/settings.
export default function CropSettingsDialog({ open, deviceId, settings, onClose, onSave }: Props) {
  const [crop, setCrop] = useState(settings.crop);
  const [cropName, setCropName] = useState(settings.crop_name || '');
  const [ranges, setRanges] = useState<Thresholds>(settings.ranges);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setCrop(settings.crop);
    setCropName(settings.crop_name || '');
    setRanges(settings.ranges);
    setError('');
  }, [open, settings]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const pickPreset = (id: string) => {
    setCrop(id);
    const p = findCrop(id);
    if (p) setRanges(p.ranges);
  };

  const setBound = (key: MetricKey, which: 'min' | 'max', v: string) => {
    const n = Number(v.replace(',', '.'));
    setRanges((r) => ({ ...r, [key]: { ...r[key], [which]: Number.isFinite(n) ? n : r[key][which] } }));
  };

  const preset = findCrop(crop);
  const adjusted = preset ? rangesDiffer(preset.ranges, ranges) : false;

  const save = async () => {
    if (!crop) return setError('Pilih tanaman terlebih dahulu.');
    if (crop === CUSTOM_CROP_ID && !cropName.trim()) return setError('Isi nama tanaman.');
    const bad = METRIC_ORDER.find((k) => !(ranges[k].min < ranges[k].max));
    if (bad) return setError(`Batas bawah ${METRICS[bad].label.toLowerCase()} harus lebih kecil dari batas atas.`);
    setSaving(true);
    setError('');
    try {
      await onSave({ ...settings, crop, crop_name: crop === CUSTOM_CROP_ID ? cropName.trim() : undefined, ranges });
      onClose();
    } catch (e: any) {
      setError(e?.message?.includes('PERMISSION') ? 'Akun Anda tidak memiliki izin mengubah green house ini.' : 'Gagal menyimpan. Coba lagi.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="crop-dialog-title"
        className="w-full sm:max-w-2xl max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b bg-white px-5 py-4">
          <div>
            <h2 id="crop-dialog-title" className="text-lg font-semibold text-gray-900">Tanaman target · {deviceId}</h2>
            <p className="text-sm text-gray-500">Status sensor, peringatan, notifikasi, dan aturan otomatis ESP32 mengikuti rentang ini.</p>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-gray-500 hover:bg-gray-100" aria-label="Tutup">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-6 px-5 py-5">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {[...CROP_PRESETS, { id: CUSTOM_CROP_ID, name: 'Kustom', emoji: '✏️', note: 'Tanaman lain, atur sendiri.' }].map((c) => {
              const selected = crop === c.id;
              return (
                <button
                  key={c.id}
                  onClick={() => (c.id === CUSTOM_CROP_ID ? setCrop(CUSTOM_CROP_ID) : pickPreset(c.id))}
                  aria-pressed={selected}
                  className={`relative rounded-xl border p-3 text-left transition ${selected ? 'border-green-500 ring-1 ring-green-500 bg-green-50/50' : 'border-gray-200 hover:border-gray-300'}`}
                >
                  {selected && <Check className="absolute right-2 top-2 w-4 h-4 text-green-600" />}
                  <div className="text-2xl leading-none">{c.emoji}</div>
                  <div className="mt-2 font-medium text-gray-900">{c.name}</div>
                </button>
              );
            })}
          </div>

          {crop === CUSTOM_CROP_ID && (
            <label className="block">
              <span className="text-sm font-medium text-gray-700">Nama tanaman</span>
              <input
                value={cropName}
                onChange={(e) => setCropName(e.target.value)}
                maxLength={40}
                placeholder="mis. Kangkung"
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-green-500"
              />
            </label>
          )}

          {preset && <p className="rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-600">{preset.emoji} {preset.note}</p>}

          <div>
            <div className="mb-2 flex items-baseline justify-between">
              <h3 className="font-medium text-gray-900">Rentang ideal</h3>
              {preset && adjusted && (
                <button onClick={() => setRanges(preset.ranges)} className="text-sm font-medium text-green-700 hover:text-green-800">
                  Kembalikan ke acuan {preset.name}
                </button>
              )}
            </div>
            <div className="divide-y rounded-xl border">
              {METRIC_ORDER.map((k) => {
                const m = METRICS[k];
                return (
                  <div key={k} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div>
                      <div className="text-sm font-medium text-gray-900">{m.label}</div>
                      <div className="text-xs text-gray-500">{m.sensor}{k === 'light' ? ' · dinilai siang hari saja' : ''}</div>
                    </div>
                    <div className="flex items-center gap-2 text-sm">
                      <input
                        type="number" inputMode="decimal" step={STEP[k]} aria-label={`${m.label} minimum`}
                        value={ranges[k].min}
                        onChange={(e) => setBound(k, 'min', e.target.value)}
                        className="w-24 rounded-lg border px-2 py-1.5 text-right tabular-nums outline-none focus:ring-2 focus:ring-green-500"
                      />
                      <span className="text-gray-400">–</span>
                      <input
                        type="number" inputMode="decimal" step={STEP[k]} aria-label={`${m.label} maksimum`}
                        value={ranges[k].max}
                        onChange={(e) => setBound(k, 'max', e.target.value)}
                        className="w-24 rounded-lg border px-2 py-1.5 text-right tabular-nums outline-none focus:ring-2 focus:ring-green-500"
                      />
                      <span className="w-8 text-gray-500">{m.unit}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        </div>

        <div className="sticky bottom-0 flex justify-end gap-2 border-t bg-white px-5 py-4">
          <button onClick={onClose} className="rounded-lg px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100">Batal</button>
          <button
            onClick={save}
            disabled={saving}
            className="rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-60"
          >
            {saving ? 'Menyimpan…' : 'Simpan'}
          </button>
        </div>
      </div>
    </div>
  );
}
