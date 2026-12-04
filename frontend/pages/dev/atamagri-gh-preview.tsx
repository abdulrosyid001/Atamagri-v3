// Pratinjau lokal menu ATAMAGRI-GH dengan data simulasi, tanpa login.
// Hanya tersedia saat `npm run dev`; di production halaman ini mengembalikan 404.
import React, { useEffect, useState } from 'react';
import Head from 'next/head';
import { Home, Plane, Sprout, Settings, LogOut, ArrowLeft } from 'lucide-react';
import GreenhouseDashboard from '../../components/greenhouse/GreenhouseDashboard';
import { generateDemoReadings } from '../../lib/greenhouse';
import { useGreenhouseControl } from '../../lib/greenhouse-control';

export async function getServerSideProps() {
  if (process.env.NODE_ENV === 'production') return { notFound: true };
  return { props: {} };
}

export default function AtamagriGhPreview() {
  // Dibuat setelah mount agar waktu simulasi tidak berbeda antara server dan browser.
  const [readings, setReadings] = useState<ReturnType<typeof generateDemoReadings>>([]);
  useEffect(() => setReadings(generateDemoReadings('GH-DEMO')), []);
  const control = useGreenhouseControl('GH-DEMO', { demo: true });

  const item = (icon: React.ReactNode, label: string, active = false) => (
    <div className={`flex items-center gap-3 px-3 py-2 rounded-md text-base text-green-900 ${active ? 'bg-white/80 shadow-sm' : 'opacity-70'}`}>
      {icon}
      <span className="truncate">{label}</span>
    </div>
  );

  return (
    <div className="min-h-screen bg-neutral-50">
      <Head><title>Pratinjau ATAMAGRI-GH</title></Head>
      <aside className="hidden lg:flex fixed inset-y-0 left-0 w-64 bg-[#2ecc71] border-r border-green-300 shadow-md flex-col py-6 px-4">
        <div className="mb-8 text-white font-bold text-lg">Atamagri</div>
        <nav className="flex flex-col gap-1">
          <div className="flex items-center gap-3 px-3 py-2 rounded-md text-green-900 mb-2 border border-green-600 opacity-70">
            <ArrowLeft className="w-5 h-5" /> Back to Home
          </div>
          {item(<Home className="w-5 h-5" />, 'Dashboard')}
          {item(<Plane className="w-5 h-5" />, 'Drone Control')}
          <div className="mt-3 mb-1 text-xs font-semibold uppercase tracking-wide text-green-100">Green House</div>
          {item(<Sprout className="w-5 h-5" />, 'ATAMAGRI-GH', true)}
        </nav>
        <div className="mt-auto space-y-1 text-white/80 text-sm px-3">
          <div className="flex items-center gap-2"><Settings className="w-4 h-4" /> Settings</div>
          <div className="flex items-center gap-2"><LogOut className="w-4 h-4" /> Logout</div>
        </div>
      </aside>
      <main className="lg:ml-64 min-h-screen p-4 sm:p-6 md:p-8 lg:p-12">
        <div className="mb-4 rounded-lg bg-gray-800 text-white text-xs px-3 py-2">
          Pratinjau lokal (hanya di mode development). Sidebar di sini tiruan; menu aslinya ada di /dashboard.
        </div>
        <GreenhouseDashboard
          readings={readings}
          devices={['GH-DEMO']}
          selectedDevice="GH-DEMO"
          isDemo
          control={control}
          demoReason="Data sensor contoh 7 hari. Tanaman target, kontrol aktuator, dan catatan aktuator disimulasikan (ESP32 tiruan merespons dalam ±3 detik)."
        />
      </main>
    </div>
  );
}
