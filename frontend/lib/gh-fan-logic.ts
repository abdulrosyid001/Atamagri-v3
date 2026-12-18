// Logika murni kipas greenhouse: tanpa Firebase, jaringan, atau secret.
// Kipas saat ini hanya simulasi di website (belum ada kipas fisik / pin di ESP32).

import { MAX_CHECK_MIN, MIN_CHECK_MIN, Urgency, clamp } from './gh-pump-logic';

export type FanMode = 'manual' | 'ai';
export type FanAction = 'ON' | 'OFF';

export interface FanLimits {
  /** Lama menyala maksimal per keputusan AI (menit) */
  fan_max_auto_min: number;
  /** Lama menyala maksimal di mode manual (menit) */
  fan_max_manual_min: number;
}

export const FAN_DEFAULTS: FanLimits = {
  fan_max_auto_min: 20,
  fan_max_manual_min: 30,
};

/** Kipas mati bila suhu dan kelembapan sudah turun sejauh ini di bawah batas */
export const FAN_TEMP_MARGIN = 2;
export const FAN_HUM_MARGIN = 5;

/** Status kipas simulasi yang disimpan di greenhouse_fan/{device} */
export interface FanState {
  mode: FanMode;
  on: boolean;
  /** Waktu kipas mati sendiri (epoch ms) */
  until?: number | null;
  since?: number | null;
  /** Suhu saat kipas mulai menyala */
  temp_since?: number | null;
  /** Yang menyalakan: 'llm' | 'rule' | 'manual' */
  by?: string | null;
  updated_at?: string;
}

export interface FanRun {
  start: number;
  end: number;
  minutes: number;
  temp_before?: number;
  temp_after?: number;
  by: string;
}

export function normalizeFanState(raw: any): FanState {
  return {
    mode: raw?.mode === 'ai' ? 'ai' : 'manual',
    on: !!raw?.on,
    until: raw?.until ?? null,
    since: raw?.since ?? null,
    temp_since: raw?.temp_since ?? null,
    by: raw?.by ?? null,
    updated_at: raw?.updated_at,
  };
}

/** True bila kipas sedang menyala dan batas waktunya belum habis */
export function fanRunning(state: FanState | null | undefined, now: number): boolean {
  return !!state?.on && (!state.until || now < state.until);
}

export function fanMinutesLeft(state: FanState | null | undefined, now: number): number | null {
  if (!fanRunning(state, now) || !state?.until) return null;
  return Math.max(0, Math.ceil((state.until - now) / 60000));
}

export interface FanProposal {
  action: FanAction;
  duration_min?: number;
  next_check_min?: number;
  urgency?: Urgency;
  reason: string;
}

/** Aturan batas biasa: cadangan saat AI gagal */
export function ruleFanDecision(
  temp: number | undefined,
  hum: number | undefined,
  fanOn: boolean,
  tempMax: number,
  humMax: number
): FanProposal {
  if (temp == null && hum == null) {
    return { action: 'OFF', reason: 'Suhu dan kelembapan udara belum terbaca.' };
  }
  if (temp != null && temp > tempMax) {
    return { action: 'ON', urgency: 'tinggi', reason: `Suhu ${temp}°C di atas batas ${tempMax}°C.` };
  }
  if (hum != null && hum > humMax) {
    return { action: 'ON', urgency: 'sedang', reason: `Kelembapan udara ${hum}% di atas batas ${humMax}%.` };
  }
  const cool = (temp == null || temp <= tempMax - FAN_TEMP_MARGIN) && (hum == null || hum <= humMax - FAN_HUM_MARGIN);
  if (cool) {
    return { action: 'OFF', urgency: 'rendah', reason: 'Suhu dan kelembapan udara sudah di bawah batas.' };
  }
  return {
    action: fanOn ? 'ON' : 'OFF',
    urgency: 'rendah',
    reason: 'Suhu dan kelembapan mendekati batas, status kipas dipertahankan.',
  };
}

export interface FanGuardContext {
  temp?: number;
  hum?: number;
  tempMax: number;
  humMax: number;
  maxAutoMin: number;
}

export interface GuardedFanDecision {
  action: FanAction;
  duration_min: number;
  next_check_min: number;
  urgency: Urgency;
  reason: string;
  guard?: 'sensor' | 'hot' | 'humid';
}

/** Pengaman: hasil akhirnya selalu mematuhi batas ini, apa pun usulan AI */
export function guardFanDecision(p: FanProposal, c: FanGuardContext): GuardedFanDecision {
  const maxMin = c.maxAutoMin;
  const out: GuardedFanDecision = {
    action: p.action,
    duration_min: Math.round(clamp(p.duration_min, 1, maxMin, maxMin)),
    next_check_min: Math.round(clamp(p.next_check_min, MIN_CHECK_MIN, MAX_CHECK_MIN, MIN_CHECK_MIN)),
    urgency: p.urgency || 'sedang',
    reason: p.reason,
  };
  if (c.temp == null && c.hum == null) {
    return {
      ...out,
      action: 'OFF',
      duration_min: 0,
      urgency: 'tinggi',
      reason: 'Pengaman aktif: suhu dan kelembapan udara tidak terbaca, kipas otomatis dimatikan.',
      guard: 'sensor',
    };
  }
  if (out.action === 'OFF' && c.temp != null && c.temp > c.tempMax) {
    return {
      ...out,
      action: 'ON',
      duration_min: maxMin,
      urgency: 'tinggi',
      reason: `Pengaman aktif: suhu ${c.temp}°C di atas batas ${c.tempMax}°C, kipas wajib menyala.`,
      guard: 'hot',
    };
  }
  if (out.action === 'OFF' && c.hum != null && c.hum > c.humMax) {
    return {
      ...out,
      action: 'ON',
      duration_min: maxMin,
      urgency: 'sedang',
      reason: `Pengaman aktif: kelembapan udara ${c.hum}% di atas batas ${c.humMax}%, kipas wajib menyala.`,
      guard: 'humid',
    };
  }
  if (out.action === 'OFF') out.duration_min = 0;
  return out;
}
