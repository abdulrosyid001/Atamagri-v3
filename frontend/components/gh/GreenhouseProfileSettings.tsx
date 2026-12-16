import React from 'react';
import type { CloudGreenhouseConfig } from '../../pages/api/gh/config';
import { GROWTH_STAGES } from '../../lib/gh-pump-logic';
import {
  CROP_NAMES,
  PLANT_NUMBER_LABELS,
  plantInfoPatch,
  plantLabel,
  resolvePlantProfile,
  sameNumbers,
} from '../../lib/gh-plant-profile';
import type { PlantInfo } from '../../lib/gh-plant-profile';

interface Props {
  draft: CloudGreenhouseConfig;
  /** Pengaturan yang tersimpan, untuk menunjukkan angka mana yang berubah */
  saved: CloudGreenhouseConfig;
  onChange: (patch: Partial<CloudGreenhouseConfig>) => void;
}

const input =
  'h-11 w-full px-3 rounded-lg bg-gray-50 border border-gray-200 text-sm tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-green-600';
const labelCls = 'text-xs font-medium text-gray-500';
const card = 'rounded-xl bg-white border border-gray-200 shadow p-5 space-y-4';

type NumKey = 'pump_max_auto_min' | 'pump_max_manual_min' | 'pump_cooldown_min' | 'pump_flow_lpm';

/** Profil tanaman, batas pompa, dan penentu keputusan. Semuanya diproses di server, bukan di ESP32. */
export default function GreenhouseProfileSettings({ draft, saved, onChange }: Props) {
  const profile = resolvePlantProfile(draft);
  const setPlant = (patch: PlantInfo) => onChange(plantInfoPatch(draft, patch));
  const numberField = (key: NumKey, label: string, min: number, max: number, step = 1) => (
    <div className="space-y-1">
      <label htmlFor={`cfg-${key}`} className={labelCls}>{label}</label>
      <input
        id={`cfg-${key}`}
        type="number"
        min={min}
        max={max}
        step={step}
        value={draft[key] ?? 0}
        onChange={(e) => onChange({ [key]: Number(e.target.value) })}
        className={input}
      />
    </div>
  );
  const coordField = (key: 'latitude' | 'longitude', label: string, limit: number) => (
    <div className="space-y-1">
      <label htmlFor={`cfg-${key}`} className={labelCls}>{label}</label>
      <input
        id={`cfg-${key}`}
        type="number"
        min={-limit}
        max={limit}
        step="any"
        value={draft[key] ?? ''}
        onChange={(e) => onChange({ [key]: e.target.value === '' ? null : Number(e.target.value) })}
        className={input}
      />
    </div>
  );

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      <section className={card}>
        <h2 className="text-base font-bold text-gray-800">Profil Tanaman</h2>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="cfg-crop" className={labelCls}>Jenis Tanaman</label>
            <input
              id="cfg-crop"
              list="gh-crops"
              maxLength={60}
              placeholder="mis. Melon"
              value={draft.crop_type || ''}
              onChange={(e) => setPlant({ crop_type: e.target.value })}
              className={input}
            />
            <datalist id="gh-crops">
              {CROP_NAMES.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </div>
          <div className="space-y-1">
            <label htmlFor="cfg-stage" className={labelCls}>Fase</label>
            <select
              id="cfg-stage"
              value={draft.growth_stage || ''}
              onChange={(e) => setPlant({ growth_stage: e.target.value })}
              className={input}
            >
              <option value="">Belum diisi</option>
              {GROWTH_STAGES.map((s) => (
                <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>
              ))}
            </select>
          </div>
          <div className="col-span-2 space-y-1">
            <label htmlFor="cfg-medium" className={labelCls}>Media Tanam</label>
            <input
              id="cfg-medium"
              maxLength={60}
              placeholder="mis. Cocopeat dan sekam"
              value={draft.growing_medium || ''}
              onChange={(e) => setPlant({ growing_medium: e.target.value })}
              className={input}
            />
          </div>
          {draft.crop_type && !profile && (
            <p role="status" className="col-span-2 text-sm text-amber-600">
              Belum ada profil untuk {draft.crop_type}. Angka tidak diubah, silakan isi sendiri.
            </p>
          )}
          {profile && (
            <div role="status" className="col-span-2 rounded-lg bg-green-50 p-4 space-y-3">
              <p className="text-sm font-semibold text-gray-800">Angka untuk {plantLabel(draft)}</p>
              <dl className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {PLANT_NUMBER_LABELS.map(({ key, label, unit }) => (
                  <div key={key}>
                    <dt className="text-xs text-gray-500">{label}</dt>
                    <dd className="text-sm font-semibold text-gray-800 tabular-nums">
                      {profile.numbers[key]}{unit}
                      {saved[key] !== profile.numbers[key] && (
                        <span className="block text-xs font-normal text-gray-500">sebelumnya {saved[key]}{unit}</span>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
              {sameNumbers(draft, profile.numbers) ? (
                <p className="text-xs text-gray-500">
                  {sameNumbers(saved, profile.numbers)
                    ? 'Angka ini sedang dipakai.'
                    : 'Sudah diisikan ke form. Tekan Simpan Pengaturan agar dipakai.'}{' '}
                  Ini titik awal, sesuaikan dengan kondisi tanaman Anda.
                </p>
              ) : (
                <button
                  type="button"
                  onClick={() => onChange(profile.numbers)}
                  className="h-10 px-3.5 rounded-lg bg-white border border-gray-200 text-sm font-semibold text-green-600 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-600"
                >
                  Pakai angka ini
                </button>
              )}
            </div>
          )}
          {coordField('latitude', 'Lintang (opsional)', 90)}
          {coordField('longitude', 'Bujur (opsional)', 180)}
          <p className="col-span-2 text-xs text-gray-500">
            Jika koordinat diisi, AI memakai prakiraan cuaca 12 jam dari Open-Meteo. Lokasi dikirim dengan ketelitian sekitar 1 km.
          </p>
        </div>
      </section>

      <section className={card}>
        <h2 className="text-base font-bold text-gray-800">Penyiraman</h2>
        <div className="grid grid-cols-2 gap-3">
          {numberField('pump_max_auto_min', 'Maks Otomatis (menit)', 1, 60)}
          {numberField('pump_max_manual_min', 'Maks Manual (menit)', 1, 120)}
          {numberField('pump_cooldown_min', 'Jeda Meresap (menit)', 0, 240)}
          {numberField('pump_flow_lpm', 'Debit Pompa (L/menit)', 0, 1000, 0.1)}
          <div className="col-span-2 space-y-1">
            <label htmlFor="cfg-strategy" className={labelCls}>Penentu Mode Otomatis</label>
            <select
              id="cfg-strategy"
              value={draft.ai_strategy || 'llm'}
              onChange={(e) => onChange({ ai_strategy: e.target.value === 'rule' ? 'rule' : 'llm' })}
              className={input}
            >
              <option value="llm">AI (dengan pengaman batas tanah)</option>
              <option value="rule">Aturan batas tanah saja (pembanding)</option>
            </select>
          </div>
          <p className="col-span-2 text-xs text-gray-500">
            Batas waktu hanya bekerja saat alat terhubung internet. Isi debit 0 jika belum diketahui.
          </p>
        </div>
      </section>
    </div>
  );
}
