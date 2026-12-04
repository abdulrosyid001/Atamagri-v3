// ATAMAGRI-GH: pengaturan tanaman target, perintah aktuator, dan log aktuator.
//
// Struktur di Realtime Database (per perangkat green house):
//   greenhouse/{deviceId}/settings            tanaman target, rentang ideal, mode aktuator
//   greenhouse/{deviceId}/commands/{id}       perintah dari website -> diambil ESP32 lewat /api/iot/greenhouse
//   greenhouse/{deviceId}/actuators/{key}     status aktuator terakhir yang dilaporkan ESP32
//   greenhouse/{deviceId}/actuator_log/{id}   catatan setiap aktuator menyala/mati
//
// Mode demo memakai state lokal dan mensimulasikan respons ESP32, tanpa menulis ke Firebase.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ref, onValue, push, set, update, query, limitToLast, orderByKey } from 'firebase/database';
import { db } from './firebase';
import {
  ActuatorCommand, ActuatorKey, ActuatorLogEntry, ActuatorMode, ActuatorState, ACTUATORS,
  COMMAND_TTL_MS, GreenhouseSettings, defaultSettings, findCrop, normalizeSettings,
} from './greenhouse';

export interface ControlUser {
  uid: string;
  name?: string;
}

export interface GreenhouseControl {
  ready: boolean;
  settings: GreenhouseSettings;
  hasSettings: boolean;
  actuators: Partial<Record<ActuatorKey, ActuatorState>>;
  commands: ActuatorCommand[];
  log: ActuatorLogEntry[];
  saveSettings: (s: GreenhouseSettings) => Promise<void>;
  setMode: (key: ActuatorKey, mode: ActuatorMode) => Promise<void>;
  sendCommand: (key: ActuatorKey, action: 'on' | 'off', durationSec?: number) => Promise<void>;
  cancelCommand: (id: string) => Promise<void>;
  error?: string;
}

const LOG_LIMIT = 100;
const COMMAND_LIMIT = 20;

function toList<T>(val: any): (T & { id: string })[] {
  if (!val || typeof val !== 'object') return [];
  return Object.keys(val).map((id) => ({ id, ...val[id] }));
}

export function useGreenhouseControl(deviceId: string, opts: { demo?: boolean; user?: ControlUser | null }): GreenhouseControl {
  const demo = !!opts.demo || !db || !deviceId;
  const firebase = useFirebaseControl(demo ? '' : deviceId, opts.user || null);
  const local = useDemoControl(demo);
  return demo ? local : firebase;
}

// ---------- Firebase ----------

function useFirebaseControl(deviceId: string, user: ControlUser | null): GreenhouseControl {
  const [settings, setSettings] = useState<GreenhouseSettings>(defaultSettings());
  const [hasSettings, setHasSettings] = useState(false);
  const [actuators, setActuators] = useState<Partial<Record<ActuatorKey, ActuatorState>>>({});
  const [commands, setCommands] = useState<ActuatorCommand[]>([]);
  const [log, setLog] = useState<ActuatorLogEntry[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!db || !deviceId) return;
    setReady(false);
    const base = `greenhouse/${deviceId}`;
    const onErr = (e: Error) => {
      console.error('ATAMAGRI-GH:', e);
      setError('Tidak dapat membaca pengaturan green house. Periksa izin akun Anda.');
    };
    const unsubs = [
      onValue(ref(db, `${base}/settings`), (s) => {
        setHasSettings(s.exists());
        setSettings(normalizeSettings(s.val()));
        setReady(true);
      }, onErr),
      onValue(ref(db, `${base}/actuators`), (s) => setActuators(s.val() || {}), onErr),
      onValue(query(ref(db, `${base}/commands`), orderByKey(), limitToLast(COMMAND_LIMIT)), (s) => {
        setCommands(toList<ActuatorCommand>(s.val()).sort((a, b) => b.created_at - a.created_at));
      }, onErr),
      onValue(query(ref(db, `${base}/actuator_log`), orderByKey(), limitToLast(LOG_LIMIT)), (s) => {
        setLog(toList<ActuatorLogEntry>(s.val()).sort((a, b) => b.at - a.at));
      }, onErr),
    ];
    return () => unsubs.forEach((u) => u());
  }, [deviceId]);

  const base = `greenhouse/${deviceId}`;

  const saveSettings = useCallback(async (s: GreenhouseSettings) => {
    if (!db) return;
    await set(ref(db, `${base}/settings`), {
      ...s,
      crop_name: s.crop_name || null,
      updated_at: Date.now(),
      updated_by: user?.uid || null,
    });
  }, [base, user?.uid]);

  const setMode = useCallback(async (key: ActuatorKey, mode: ActuatorMode) => {
    if (!db) return;
    if (!hasSettings) {
      // Simpan pengaturan lengkap sekali agar ESP32 punya rentang ideal.
      const next = { ...settings, actuators: { ...settings.actuators, [key]: { ...settings.actuators[key], mode } } };
      await saveSettings(next);
      return;
    }
    await update(ref(db, `${base}/settings`), {
      [`actuators/${key}/mode`]: mode,
      updated_at: Date.now(),
      updated_by: user?.uid || null,
    });
  }, [base, hasSettings, settings, saveSettings, user?.uid]);

  const sendCommand = useCallback(async (key: ActuatorKey, action: 'on' | 'off', durationSec?: number) => {
    if (!db) return;
    const now = Date.now();
    const cmd: Omit<ActuatorCommand, 'id'> = {
      actuator: key,
      action,
      status: 'pending',
      created_at: now,
      expires_at: now + COMMAND_TTL_MS,
      ...(action === 'on' && durationSec ? { duration_s: durationSec } : {}),
      ...(user ? { created_by: user.uid, created_by_name: user.name || '' } : {}),
    };
    await push(ref(db, `${base}/commands`), cmd);
  }, [base, user]);

  const cancelCommand = useCallback(async (id: string) => {
    if (!db) return;
    await update(ref(db, `${base}/commands/${id}`), { status: 'cancelled', updated_at: Date.now() });
  }, [base]);

  return { ready, settings, hasSettings, actuators, commands, log, saveSettings, setMode, sendCommand, cancelCommand, error };
}

// ---------- Demo (simulasi ESP32) ----------

function useDemoControl(active: boolean): GreenhouseControl {
  const [settings, setSettings] = useState<GreenhouseSettings>(() => ({ ...defaultSettings(), crop: 'tomat', ranges: findCrop('tomat')!.ranges }));
  const [hasSettings, setHasSettings] = useState(true);
  const [actuators, setActuators] = useState<Partial<Record<ActuatorKey, ActuatorState>>>({});
  const [commands, setCommands] = useState<ActuatorCommand[]>([]);
  const [log, setLog] = useState<ActuatorLogEntry[]>([]);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  // Riwayat contoh supaya tabel log tidak kosong.
  useEffect(() => {
    if (!active) return;
    const now = Date.now();
    const h = 3600000;
    const sample: ActuatorLogEntry[] = [
      { id: 'd1', actuator: 'pump', state: 'off', source: 'auto', reason: 'Tanah 71% (titik tengah tercapai)', at: now - 1.2 * h },
      { id: 'd2', actuator: 'pump', state: 'on', source: 'auto', reason: 'Tanah 58% di bawah batas 60%', at: now - 1.4 * h, duration_s: 600 },
      { id: 'd3', actuator: 'fan', state: 'off', source: 'auto', reason: 'Suhu turun ke 30,8 °C', at: now - 2.5 * h },
      { id: 'd4', actuator: 'fan', state: 'on', source: 'auto', reason: 'Suhu 32,4 °C di atas batas 32 °C', at: now - 3.1 * h },
      { id: 'd5', actuator: 'mist', state: 'off', source: 'safety', reason: 'Batas durasi 2 menit tercapai', at: now - 5 * h },
      { id: 'd6', actuator: 'mist', state: 'on', source: 'manual', by: 'Demo', at: now - 5.03 * h, duration_s: 120 },
    ];
    setLog(sample);
    setActuators({
      pump: { state: 'off', source: 'auto', updated_at: now - 1.2 * h },
      fan: { state: 'off', source: 'auto', updated_at: now - 2.5 * h },
      mist: { state: 'off', source: 'safety', updated_at: now - 5 * h },
      light: { state: 'off', source: 'auto', updated_at: now - 8 * h },
    });
    return () => timers.current.forEach(clearTimeout);
  }, [active]);

  const later = (ms: number, fn: () => void) => { timers.current.push(setTimeout(fn, ms)); };

  const saveSettings = useCallback(async (s: GreenhouseSettings) => {
    setSettings({ ...s, updated_at: Date.now() });
    setHasSettings(true);
  }, []);

  const setMode = useCallback(async (key: ActuatorKey, mode: ActuatorMode) => {
    setSettings((s) => ({ ...s, actuators: { ...s.actuators, [key]: { ...s.actuators[key], mode } } }));
  }, []);

  const sendCommand = useCallback(async (key: ActuatorKey, action: 'on' | 'off', durationSec?: number) => {
    const now = Date.now();
    const id = `demo-cmd-${now}`;
    const cmd: ActuatorCommand = {
      id, actuator: key, action, status: 'pending', created_at: now, expires_at: now + COMMAND_TTL_MS,
      created_by_name: 'Demo', ...(action === 'on' && durationSec ? { duration_s: durationSec } : {}),
    };
    setCommands((c) => [cmd, ...c].slice(0, COMMAND_LIMIT));
    const patch = (p: Partial<ActuatorCommand>) =>
      setCommands((c) => c.map((x) => (x.id === id && x.status !== 'cancelled' ? { ...x, ...p, updated_at: Date.now() } : x)));
    // ESP32 mengambil perintah pada polling berikutnya, lalu melaporkan hasilnya.
    later(1500, () => patch({ status: 'delivered' }));
    later(3000, () => {
      setCommands((c) => {
        const current = c.find((x) => x.id === id);
        if (!current || current.status === 'cancelled') return c;
        const at = Date.now();
        setActuators((a) => ({ ...a, [key]: { state: action, source: 'manual', updated_at: at, ...(durationSec && action === 'on' ? { until: at + durationSec * 1000 } : {}) } }));
        setLog((l) => [{ id: `demo-log-${at}`, actuator: key, state: action, source: 'manual' as const, by: 'Demo', at, command_id: id, ...(durationSec && action === 'on' ? { duration_s: durationSec } : {}) }, ...l]);
        return c.map((x) => (x.id === id ? { ...x, status: 'done', updated_at: at } : x));
      });
      if (action === 'on' && durationSec) {
        later(Math.min(durationSec, 20) * 1000, () => {
          const at = Date.now();
          setActuators((a) => (a[key]?.state === 'on' ? { ...a, [key]: { state: 'off', source: 'manual', updated_at: at } } : a));
          setLog((l) => [{ id: `demo-log-${at}`, actuator: key, state: 'off', source: 'manual', reason: `Durasi ${Math.round(durationSec / 60)} menit selesai (dipercepat di demo)`, at }, ...l]);
        });
      }
    });
  }, []);

  const cancelCommand = useCallback(async (id: string) => {
    setCommands((c) => c.map((x) => (x.id === id && (x.status === 'pending') ? { ...x, status: 'cancelled', updated_at: Date.now() } : x)));
  }, []);

  return { ready: true, settings, hasSettings, actuators, commands, log, saveSettings, setMode, sendCommand, cancelCommand };
}

export const ACTUATOR_KEYS = ACTUATORS.map((a) => a.key);
