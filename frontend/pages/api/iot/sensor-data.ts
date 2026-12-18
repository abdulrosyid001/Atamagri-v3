import type { NextApiRequest, NextApiResponse } from 'next';
import { db } from '../../../lib/firebase';
import { ref, push, serverTimestamp, get, query, orderByChild, limitToLast } from 'firebase/database';
import { processTelemetry, runPumpDecision, withDefaults } from '../../../lib/gh-pump-ai';
import { isFanDecisionDue, runFanDecision } from '../../../lib/gh-fan-ai';
import { vercelWaitUntil } from '../../../lib/wait-until';

// Keputusan AI boleh selesai setelah balasan ke ESP32 terkirim
export const config = { maxDuration: 30 };

interface SensorData {
  device_id: string;
  timestamp: string;
  wind_m_s?: number;
  wind_kmh?: number;
  rainrate_mm_h?: number;
  temperature_C?: number;
  humidity_?: number;
  'humidity_%'?: number; // Support both formats
  light_lux?: number;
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
  soil_moisture?: number;
  soil_moisture_1?: number;
  soil_moisture_2?: number;
  soil_moisture_3?: number;
  soil_adc_1?: number;
  soil_adc_2?: number;
  soil_adc_3?: number;
  ph?: number;
  soil_ph?: number;
  relay_on?: boolean;
  net_mode?: string;
  sim_csq?: number;
  sim_operator?: string;
  signature?: string;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  // Debug logging
  console.log('API Request:', { method: req.method, url: req.url });

  // Check if Firebase is configured
  if (!db) {
    return res.status(503).json({
      success: false,
      error: 'Firebase not configured - service unavailable'
    });
  }

  if (req.method === 'GET') {
    return handleGetRequest(req, res);
  } else if (req.method === 'POST') {
    return handlePostRequest(req, res);
  } else {
    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({
      success: false,
      error: 'Method Not Allowed',
      received_method: req.method,
      expected_methods: ['GET', 'POST']
    });
  }
}

async function handleGetRequest(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const { device_id, limit = '50' } = req.query;
    const limitNum = parseInt(limit as string) || 50;

    console.log('📥 GET request:', { device_id, limit: limitNum });

    const sensorDataRef = ref(db, 'sensor_data');
    const snapshot = await get(sensorDataRef);
    const data: any[] = [];

    if (snapshot.exists()) {
      snapshot.forEach((childSnapshot) => {
        const record = childSnapshot.val();
        // Filter by device_id if specified
        if (!device_id || record.device_id === device_id) {
          data.push({
            id: childSnapshot.key,
            ...record
          });
        }
      });
    }

    // Sort by received_at descending (most recent first)
    data.sort((a, b) => {
      const timeA = new Date(a.received_at || a.timestamp || 0).getTime();
      const timeB = new Date(b.received_at || b.timestamp || 0).getTime();
      return timeB - timeA;
    });

    // Apply limit after sorting
    const limitedData = data.slice(0, limitNum);

    console.log('✅ Retrieved sensor data:', {
      device_id: device_id || 'all',
      count: limitedData.length,
      total: data.length,
      latest_timestamp: limitedData[0]?.received_at || limitedData[0]?.timestamp
    });

    return res.status(200).json({
      success: true,
      data: limitedData,
      count: limitedData.length,
      total: data.length,
      device_id: device_id || 'all'
    });

  } catch (error: any) {
    console.error('❌ Error retrieving sensor data:', error);
    return res.status(500).json({
      success: false,
      error: 'Internal server error',
      message: error.message
    });
  }
}

async function handlePostRequest(req: NextApiRequest, res: NextApiResponse) {
  try {
    const data: SensorData = req.body;

    // Log incoming data for debugging
    console.log('📡 Incoming sensor data:', {
      device_id: data.device_id,
      timestamp: data.timestamp,
      fields: Object.keys(data).filter(k => k !== 'signature')
    });

    // Validasi basic
    if (!data.device_id) {
      console.error('❌ Missing device_id');
      return res.status(400).json({
        success: false,
        error: 'device_id is required'
      });
    }

    if (!data.timestamp) {
      console.error('❌ Missing timestamp');
      return res.status(400).json({
        success: false,
        error: 'timestamp is required'
      });
    }

    // Validasi signature sederhana (opsional untuk keamanan basic)
    const expectedSignature = generateSignature(data.device_id);
    if (data.signature && data.signature !== expectedSignature) {
      console.error('❌ Invalid signature for device:', data.device_id);
      return res.status(401).json({
        success: false,
        error: 'Invalid signature'
      });
    }

    // Normalize humidity field (handle both humidity_% and humidity_)
    const normalizedData: any = { ...data };
    if (data['humidity_%'] !== undefined && data.humidity_ === undefined) {
      normalizedData.humidity_ = data['humidity_%'];
      delete normalizedData['humidity_%'];
      console.log('✓ Normalized humidity_% to humidity_');
    }

    // Compute average soil_moisture if individual soil sensors are sent without average
    if (normalizedData.soil_moisture === undefined) {
      const soilReadings = [
        normalizedData.soil_moisture_1,
        normalizedData.soil_moisture_2,
        normalizedData.soil_moisture_3,
      ].filter((v): v is number => typeof v === 'number' && !isNaN(v));

      if (soilReadings.length > 0) {
        const avg = soilReadings.reduce((sum, v) => sum + v, 0) / soilReadings.length;
        normalizedData.soil_moisture = Math.round(avg * 10) / 10;
      }
    }

    // Tambah timestamp server dalam WIB (UTC+7) - keep original timestamp from ESP32
    const wibMs = Date.now() + 7 * 60 * 60 * 1000;
    const receivedAtWib = new Date(wibMs).toISOString().replace('Z', '+07:00');
    const sensorRecord = {
      ...normalizedData,
      server_timestamp: serverTimestamp(),
      received_at: receivedAtWib
    };

    // Log sensor values
    console.log('📊 Sensor values:', {
      temperature: sensorRecord.temperature_C,
      humidity: sensorRecord.humidity_,
      soil_moisture: sensorRecord.soil_moisture,
      soil_moisture_1: sensorRecord.soil_moisture_1,
      soil_moisture_2: sensorRecord.soil_moisture_2,
      soil_moisture_3: sensorRecord.soil_moisture_3,
      wind_ms: sensorRecord.wind_m_s,
      wind_kmh: sensorRecord.wind_kmh,
      rain: sensorRecord.rainrate_mm_h,
      light: sensorRecord.light_lux,
      voltage: sensorRecord.sol_voltage_V,
      current: sensorRecord.sol_current_mA,
      power: sensorRecord.sol_power_W,
      power_source: sensorRecord.power_source,
      esp_vdd_V: sensorRecord.esp_vdd_V,
      sim_vbat_V: sensorRecord.sim_vbat_V
    });

    // Simpan ke Realtime Database
    const sensorDataRef = ref(db, 'sensor_data');
    const newDataRef = await push(sensorDataRef, sensorRecord);

    // Catat tren & penyiraman, terapkan batas waktu pompa, lalu jalankan keputusan AI bila sudah waktunya.
    // Di Vercel keputusan berjalan di latar; hasilnya diambil ESP32 pada pengecekan perintah berikutnya.
    // Di luar Vercel dibatasi 4 detik agar balasan tetap di bawah timeout HTTP firmware (8 detik).
    try {
      const { config: ghConfig, decisionDue } = await processTelemetry(db, data.device_id, sensorRecord);
      // Kipas masih simulasi di website; keputusannya tidak dikirim ke ESP32
      const fanDue = await isFanDecisionDue(db, data.device_id, sensorRecord, withDefaults(ghConfig)).catch(() => false);
      if (decisionDue || fanDue) {
        // Keduanya berjalan bersamaan agar tetap di bawah batas waktu fungsi
        const run = (timeoutMs: number) =>
          Promise.all([
            decisionDue &&
              runPumpDecision(db, data.device_id, { timeoutMs, force: false }).catch((e) => {
                console.warn('AI pump decision failed:', e?.message);
              }),
            fanDue &&
              runFanDecision(db, data.device_id, { timeoutMs, force: false }).catch((e) => {
                console.warn('AI fan decision failed:', e?.message);
              }),
          ]);
        const waitUntil = vercelWaitUntil();
        if (waitUntil) waitUntil(run(20000));
        else await run(4000);
      }
    } catch (aiErr) {
      console.warn('AI pump decision skipped:', aiErr);
    }

    // Ambil remote config jika ada (untuk sinkronisasi kalibrasi ESP32 jarak jauh)
    let remoteConfig: any = undefined;
    try {
      const safeKey = data.device_id.replace(/[.#$/[\]]/g, '_');
      const cfgSnap = await get(ref(db, `greenhouse_config/${safeKey}`));
      if (cfgSnap.exists()) {
        // Kirim ke ESP32 hanya field yang dipakai firmware (applyRemoteCloudConfig).
        // Label & sensor 4-5 tidak dikirim agar balasan tetap muat di buffer JSON 1024 byte firmware.
        const full = cfgSnap.val() || {};
        const deviceKeys = [
          'version', 'send_interval_ms', 'fetch_now_seq',
          'dry_1', 'wet_1', 'dry_2', 'wet_2', 'dry_3', 'wet_3',
          'soil_dry_min', 'soil_wet_max', 'temp_max', 'humidity_max',
          'pump_mode', 'pump_on',
        ];
        remoteConfig = Object.fromEntries(
          deviceKeys.filter((k) => full[k] !== undefined).map((k) => [k, full[k]])
        );
      }
    } catch (cfgErr) {
      console.warn('Could not fetch greenhouse_config:', cfgErr);
    }

    console.log('✅ Data saved successfully:', {
      id: newDataRef.key,
      device_id: data.device_id
    });

    return res.status(200).json({
      success: true,
      id: newDataRef.key,
      message: 'Data saved successfully',
      device_id: data.device_id,
      received_at: sensorRecord.received_at,
      ...(remoteConfig ? { config: remoteConfig } : {})
    });

  } catch (error: any) {
    console.error('❌ Error saving sensor data:', error);
    return res.status(500).json({
      success: false,
      error: 'Internal server error',
      message: error.message
    });
  }
}

// Simple signature generation untuk validasi basic
function generateSignature(device_id: string): string {
  const secret = process.env.IOT_SECRET || 'default-secret';
  return Buffer.from(device_id + secret).toString('base64').slice(0, 16);
}