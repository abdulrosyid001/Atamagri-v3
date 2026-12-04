import React, { useEffect, useMemo, useState } from 'react';
import { ref, query, orderByChild, equalTo, limitToLast, onValue } from 'firebase/database';
import { db } from '../../lib/firebase';
import GreenhouseDashboard, { DashboardUser } from './GreenhouseDashboard';
import { GreenhouseReading, generateDemoReadings, isGreenhouseDevice } from '../../lib/greenhouse';
import { useGreenhouseControl } from '../../lib/greenhouse-control';

// 7 hari data dengan interval 5 menit
const MAX_READINGS = 7 * 24 * 12;

interface Props {
  userDevices: string[];
  user?: DashboardUser | null;
}

// Mengambil data perangkat green house milik pengguna dari /sensor_data.
// Bila pengguna belum punya perangkat GH-xxx atau belum ada data, tampilkan data simulasi.
export default function GreenhouseSection({ userDevices, user }: Props) {
  const ghDevices = useMemo(() => (userDevices || []).filter(isGreenhouseDevice), [userDevices]);
  const [selected, setSelected] = useState<string>(ghDevices[0] || '');
  const [readings, setReadings] = useState<GreenhouseReading[]>([]);
  const [loading, setLoading] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!ghDevices.includes(selected)) setSelected(ghDevices[0] || '');
  }, [ghDevices, selected]);

  useEffect(() => {
    if (!db || !selected) {
      setReadings([]);
      return;
    }
    setLoading(true);
    const q = query(ref(db, 'sensor_data'), orderByChild('device_id'), equalTo(selected), limitToLast(MAX_READINGS));
    const unsubscribe = onValue(
      q,
      (snapshot) => {
        const val = snapshot.val() || {};
        setReadings(Object.keys(val).map((id) => ({ id, ...val[id] })));
        setLoading(false);
      },
      (error) => {
        console.error('Gagal memuat data green house:', error);
        setReadings([]);
        setLoading(false);
      }
    );
    return () => unsubscribe();
  }, [selected, reloadKey]);

  const demo = useMemo(() => generateDemoReadings('GH-DEMO'), []);
  // Pengaturan tanaman & aktuator tetap memakai Firebase selama pengguna punya perangkat GH,
  // walau perangkat belum mengirim data sensor.
  const control = useGreenhouseControl(selected, { demo: ghDevices.length === 0, user });

  if (ghDevices.length === 0) {
    return (
      <GreenhouseDashboard
        readings={demo}
        devices={['GH-DEMO']}
        selectedDevice="GH-DEMO"
        isDemo
        control={control}
        user={user}
        demoReason="Akun Anda belum memiliki perangkat green house (ID berawalan GH-). Minta admin menambahkan perangkat, misalnya GH-001."
      />
    );
  }

  if (!loading && readings.length === 0) {
    return (
      <GreenhouseDashboard
        readings={demo}
        devices={ghDevices}
        selectedDevice={selected}
        onSelectDevice={setSelected}
        isDemo
        demoReason={`Perangkat ${selected} belum mengirim data sensor. Grafik memakai data contoh; tanaman target, kontrol aktuator, dan notifikasi sudah tersambung ke ${selected}.`}
        control={control}
        user={user}
        onRefresh={() => setReloadKey((k) => k + 1)}
      />
    );
  }

  return (
    <GreenhouseDashboard
      readings={readings}
      devices={ghDevices}
      selectedDevice={selected}
      onSelectDevice={setSelected}
      loading={loading}
      onRefresh={() => setReloadKey((k) => k + 1)}
      control={control}
      user={user}
    />
  );
}
