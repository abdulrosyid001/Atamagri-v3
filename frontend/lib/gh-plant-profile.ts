// Angka awal greenhouse berdasarkan tanaman, fase, dan media tanam.
//
// Batas kering mengikuti urutan kepekaan terhadap kekeringan di FAO-56 Tabel 22 (fraksi deplesi p):
// makin kecil p, makin cepat tanaman harus disiram. Persentasenya sendiri adalah pendekatan, karena sensor
// di sini memakai skala relatif (0% = sensor kering, 100% = tanah basah saat kalibrasi), bukan kadar air tanah.
// Angka suhu, kelembapan, dan durasi juga titik awal yang perlu disesuaikan di lapangan.

export interface PlantNumbers {
  soil_dry_min: number;
  soil_wet_max: number;
  temp_max: number;
  humidity_max: number;
  pump_max_auto_min: number;
  pump_cooldown_min: number;
}

export interface PlantProfile {
  crop: string;
  numbers: PlantNumbers;
}

export interface PlantInfo {
  crop_type?: string;
  growth_stage?: string;
  growing_medium?: string;
}

interface Crop {
  name: string;
  aliases: string[];
  dry: number;
  wet: number;
  temp: number;
  hum: number;
}

// Urutan penting: nama yang lebih khusus didahulukan
const CROPS: Crop[] = [
  { name: 'Paprika', aliases: ['paprika'], dry: 45, wet: 75, temp: 30, hum: 80 },
  { name: 'Cabai', aliases: ['cabai', 'cabe', 'rawit'], dry: 45, wet: 75, temp: 32, hum: 80 },
  { name: 'Tomat', aliases: ['tomat'], dry: 35, wet: 75, temp: 30, hum: 80 },
  { name: 'Melon', aliases: ['melon'], dry: 35, wet: 70, temp: 32, hum: 75 },
  { name: 'Semangka', aliases: ['semangka'], dry: 35, wet: 70, temp: 35, hum: 75 },
  { name: 'Mentimun', aliases: ['mentimun', 'timun', 'ketimun'], dry: 35, wet: 80, temp: 32, hum: 85 },
  { name: 'Terong', aliases: ['terong', 'terung'], dry: 30, wet: 75, temp: 33, hum: 85 },
  { name: 'Selada', aliases: ['selada', 'lettuce'], dry: 45, wet: 80, temp: 28, hum: 80 },
  { name: 'Bayam', aliases: ['bayam'], dry: 50, wet: 80, temp: 32, hum: 85 },
  { name: 'Kangkung', aliases: ['kangkung'], dry: 55, wet: 85, temp: 34, hum: 85 },
  { name: 'Sawi', aliases: ['sawi', 'pakcoy', 'pakcoi', 'pokcoy', 'caisim'], dry: 45, wet: 80, temp: 30, hum: 85 },
  { name: 'Kubis', aliases: ['kubis', 'kol'], dry: 30, wet: 75, temp: 27, hum: 85 },
  { name: 'Stroberi', aliases: ['stroberi', 'strawberry', 'strawberi'], dry: 50, wet: 80, temp: 28, hum: 80 },
  { name: 'Bawang merah', aliases: ['bawang'], dry: 45, wet: 75, temp: 32, hum: 75 },
  { name: 'Kentang', aliases: ['kentang'], dry: 40, wet: 75, temp: 27, hum: 80 },
  { name: 'Krisan', aliases: ['krisan'], dry: 40, wet: 75, temp: 28, hum: 80 },
];

export const CROP_NAMES = CROPS.map((c) => c.name).sort();

const words = (s?: string) => (s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

function findCrop(name?: string): Crop | undefined {
  const w = words(name);
  return CROPS.find((c) => c.aliases.some((a) => w.includes(a)));
}

const STAGES: Record<string, { dry: number; wet: number; hum: number; maxMinutes?: number }> = {
  // Akar bibit masih dangkal: jaga lembap, siram sebentar
  semai: { dry: 10, wet: 5, hum: 5, maxMinutes: 2 },
  vegetatif: { dry: 0, wet: 0, hum: 0 },
  // Kekeringan saat berbunga/berbuah menurunkan hasil; udara terlalu lembap memicu jamur
  berbunga: { dry: 5, wet: 0, hum: -5 },
  berbuah: { dry: 5, wet: 0, hum: 0 },
  panen: { dry: -5, wet: -10, hum: -5 },
};

function mediumOf(medium?: string): { dry: number; wet: number; minutes: number; cooldown: number } {
  const w = words(medium);
  const has = (...k: string[]) => k.some((x) => w.includes(x));
  const fast = { dry: 5, wet: 0, minutes: 3, cooldown: 10 };
  // Tanah berat: air meresap lambat dan mudah tergenang
  if (has('liat', 'lempung')) return { dry: 0, wet: -5, minutes: 5, cooldown: 30 };
  if (has('pasir', 'berpasir')) return fast;
  if (has('tanah')) return { dry: 0, wet: 0, minutes: 5, cooldown: 15 };
  // Media ringan: simpanan air sedikit, siram lebih singkat dan lebih sering
  if (has('cocopeat', 'sekam', 'rockwool', 'perlit', 'perlite', 'hidroton', 'kerikil')) return fast;
  return { dry: 0, wet: 0, minutes: 5, cooldown: 15 };
}

const clampInt = (v: number, min: number, max: number) => Math.round(Math.min(Math.max(v, min), max));

/** Angka untuk tanaman yang dikenal; undefined bila belum ada profilnya */
export function resolvePlantProfile(info: PlantInfo): PlantProfile | undefined {
  const crop = findCrop(info.crop_type);
  if (!crop) return undefined;
  const stage = STAGES[info.growth_stage || ''] || STAGES.vegetatif;
  const medium = mediumOf(info.growing_medium);
  const dry = clampInt(crop.dry + stage.dry + medium.dry, 20, 70);
  return {
    crop: crop.name,
    numbers: {
      soil_dry_min: dry,
      // Selalu sisakan rentang ideal minimal 15%
      soil_wet_max: clampInt(Math.max(crop.wet + stage.wet + medium.wet, dry + 15), 0, 90),
      temp_max: crop.temp,
      humidity_max: clampInt(crop.hum + stage.hum, 60, 90),
      pump_max_auto_min: Math.min(medium.minutes, stage.maxMinutes ?? medium.minutes),
      pump_cooldown_min: medium.cooldown,
    },
  };
}

export const PLANT_NUMBER_LABELS: { key: keyof PlantNumbers; label: string; unit: string }[] = [
  { key: 'soil_dry_min', label: 'Tanah Min', unit: '%' },
  { key: 'soil_wet_max', label: 'Tanah Max', unit: '%' },
  { key: 'temp_max', label: 'Suhu Max', unit: '°C' },
  { key: 'humidity_max', label: 'Lembab Max', unit: '%' },
  { key: 'pump_max_auto_min', label: 'Maks Otomatis', unit: ' menit' },
  { key: 'pump_cooldown_min', label: 'Jeda Meresap', unit: ' menit' },
];

export function sameNumbers(a: Partial<PlantNumbers>, b: Partial<PlantNumbers>): boolean {
  return PLANT_NUMBER_LABELS.every(({ key }) => a[key] === b[key]);
}

/**
 * Perubahan yang harus diterapkan ke form saat informasi tanaman diubah.
 * Angka hanya diganti bila hasil profilnya berubah, jadi koreksi manual tidak hilang saat mengetik hal lain.
 */
export function plantInfoPatch<T extends PlantInfo>(current: T, patch: PlantInfo): PlantInfo & Partial<PlantNumbers> {
  const before = resolvePlantProfile(current);
  const after = resolvePlantProfile({ ...current, ...patch });
  if (!after || (before && sameNumbers(before.numbers, after.numbers))) return patch;
  return { ...patch, ...after.numbers };
}

/** "Melon, fase berbuah" atau string kosong bila belum diisi */
export function plantLabel(info: PlantInfo): string {
  if (!info.crop_type) return '';
  return `${info.crop_type}${info.growth_stage ? `, fase ${info.growth_stage}` : ''}`;
}
