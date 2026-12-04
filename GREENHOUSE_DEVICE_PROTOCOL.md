# ATAMAGRI-GH — Protokol ESP32 Green House

Dokumen ini menjelaskan cara ESP32 green house berkomunikasi dengan website atamagri.app.
Semua lewat HTTP (WiFi atau SIM7600), tanpa MQTT.

## Ringkasan alur

```
ESP32 ──POST /api/iot/sensor-data (tiap 5 mnt)──▶ sensor_data         ──▶ dashboard + notifikasi
ESP32 ──GET  /api/iot/greenhouse  (tiap 15–30 dtk)◀── rentang ideal, mode, perintah
ESP32 ──POST /api/iot/greenhouse  (saat aktuator berubah)──▶ actuator_log, status perintah, notifikasi
```

- **Keputusan otomatis tetap di ESP32** (if-else sederhana memakai rentang ideal dari website),
  sehingga green house tetap aman walau sinyal putus.
- **Website** mengatur tanaman target, mode aktuator (Otomatis/Manual), dan mengirim perintah manual.
- **AI** hanya memberi ringkasan dan saran rentang; tidak pernah menyalakan aktuator.

`device_id` wajib berawalan `GH-` (mis. `GH-001`). Bila env `IOT_DEVICE_KEY` diisi di server,
setiap request ke `/api/iot/greenhouse` wajib membawa header `x-device-key: <nilai yang sama>`.

## 1. Kirim data sensor

`POST https://www.atamagri.app/api/iot/sensor-data`

```json
{
  "device_id": "GH-001",
  "timestamp": "2026-12-03 10:15:00",
  "temperature_C": 27.4,
  "humidity_": 71,
  "light_lux": 32000,
  "soil_moisture_pct": 63,
  "ina3221_ch1_voltage_V": 18.6, "ina3221_ch1_current_mA": 820,
  "ina3221_ch2_voltage_V": 12.9, "ina3221_ch2_current_mA": 410,
  "ina3221_ch3_voltage_V": 12.7, "ina3221_ch3_current_mA": 300
}
```

CH1 = panel surya, CH2 = baterai (arus + berarti mengisi), CH3 = beban.

## 2. Ambil pengaturan & perintah

`GET https://www.atamagri.app/api/iot/greenhouse?device_id=GH-001`

```json
{
  "ok": true,
  "server_time": 1764730500000,
  "crop": "tomat",
  "configured": true,
  "temp_min": 20, "temp_max": 30,
  "hum_min": 60,  "hum_max": 80,
  "light_min": 25000, "light_max": 50000,
  "soil_min": 60, "soil_max": 80,
  "modes":    { "pump": "auto", "fan": "auto", "mist": "manual", "light": "auto" },
  "max_on_s": { "pump": 600, "fan": 1800, "mist": 120, "light": 3600 },
  "commands": [ { "id": "-Nab12", "actuator": "mist", "action": "on", "duration_s": 60 } ]
}
```

- Perintah yang ada di `commands` langsung ditandai `delivered`; jalankan sekali saja.
- Perintah yang tidak diambil dalam 2 menit menjadi `expired` dan tidak dikirim.
- Simpan rentang & mode terakhir di memori/EEPROM agar tetap bekerja saat offline.

### Aturan otomatis yang disarankan (mode `auto`)

| Aktuator | Nyala | Mati |
|---|---|---|
| `pump` | tanah < `soil_min` | tanah ≥ (`soil_min`+`soil_max`)/2 |
| `fan`  | suhu > `temp_max` | suhu < `temp_max` − 1 |
| `mist` | kelembapan < `hum_min` | setelah ±60 dtk |
| `light`| 06.00–18.00 dan cahaya < `light_min` | cahaya cukup atau di luar jam |

Selalu matikan aktuator setelah `max_on_s` (laporkan dengan `source: "safety"`).
Pada mode `manual`, aturan otomatis tidak dijalankan; aktuator hanya mengikuti perintah.

## 3. Laporkan perubahan aktuator

`POST https://www.atamagri.app/api/iot/greenhouse`

```json
{
  "device_id": "GH-001",
  "events": [
    { "actuator": "pump", "state": "on", "source": "auto", "reason": "Tanah 52% < 60%", "duration_s": 600 },
    { "actuator": "mist", "state": "on", "source": "manual", "command_id": "-Nab12", "ok": true, "duration_s": 60 },
    { "actuator": "fan",  "state": "on", "source": "manual", "command_id": "-Nab13", "ok": false, "error": "Relay tidak merespons" }
  ]
}
```

- `source`: `auto` (aturan ESP32), `manual` (perintah website), `safety` (batas `max_on_s`).
- Sertakan `command_id` bila event berasal dari perintah website agar statusnya menjadi `done`/`failed`.
- Notifikasi dikirim ke pengguna saat: aktuator menyala otomatis, dimatikan pengaman, atau perintah gagal.

## Contoh kerangka Arduino (WiFi)

```cpp
#include <WiFi.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>

const char* DEVICE_ID = "GH-001";
const char* BASE = "https://www.atamagri.app";
// const char* DEVICE_KEY = "...";  // isi bila server memakai IOT_DEVICE_KEY (jangan commit ke repo)

struct Ranges { float tMin, tMax, hMin, hMax, lMin, lMax, sMin, sMax; } R = {20,30,60,80,25000,50000,60,80};
bool autoMode[4] = {true, true, true, true};   // pump, fan, mist, light

void reportEvent(const char* act, bool on, const char* source, const char* reason, const char* cmdId, bool ok) {
  HTTPClient http;
  http.begin(String(BASE) + "/api/iot/greenhouse");
  http.addHeader("Content-Type", "application/json");
  JsonDocument doc;
  doc["device_id"] = DEVICE_ID;
  JsonObject ev = doc["events"].add<JsonObject>();
  ev["actuator"] = act; ev["state"] = on ? "on" : "off"; ev["source"] = source;
  if (reason) ev["reason"] = reason;
  if (cmdId)  ev["command_id"] = cmdId;
  ev["ok"] = ok;
  String body; serializeJson(doc, body);
  http.POST(body);
  http.end();
}

void pollWebsite() {
  HTTPClient http;
  http.begin(String(BASE) + "/api/iot/greenhouse?device_id=" + DEVICE_ID);
  if (http.GET() != 200) { http.end(); return; }      // offline: tetap pakai rentang terakhir
  JsonDocument doc;
  deserializeJson(doc, http.getStream());
  R.sMin = doc["soil_min"]; R.sMax = doc["soil_max"];
  R.tMin = doc["temp_min"]; R.tMax = doc["temp_max"];
  R.hMin = doc["hum_min"];  R.hMax = doc["hum_max"];
  R.lMin = doc["light_min"]; R.lMax = doc["light_max"];
  autoMode[0] = doc["modes"]["pump"] == "auto";
  // ... fan, mist, light
  for (JsonObject c : doc["commands"].as<JsonArray>()) {
    bool ok = setRelay(c["actuator"], c["action"] == "on", c["duration_s"] | 0);   // fungsi relay Anda
    reportEvent(c["actuator"], c["action"] == "on", "manual", nullptr, c["id"], ok);
  }
  http.end();
}
```

## Struktur Realtime Database

```
greenhouse/{deviceId}/settings            tanaman, rentang ideal, mode & batas durasi aktuator
greenhouse/{deviceId}/commands/{id}       perintah website (pending → delivered → done/failed/expired)
greenhouse/{deviceId}/actuators/{key}     status aktuator terakhir
greenhouse/{deviceId}/actuator_log/{id}   catatan nyala/mati
greenhouse/{deviceId}/notify/{uid}        pengguna yang menerima notifikasi perangkat ini
push_subscriptions/{uid}/{id}             langganan Web Push per browser
```

## Variabel lingkungan server (Vercel → Settings → Environment Variables)

| Nama | Keterangan |
|---|---|
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Kunci Web Push (salin dari `frontend/.env.local`, jangan di-commit) |
| `FIREBASE_SERVICE_ACCOUNT_KEY` | JSON service account; dibutuhkan server untuk mengirim notifikasi |
| `GEMINI_API_KEY` | Opsional; tanpa ini Analisis AI memakai analisis aturan |
| `IOT_DEVICE_KEY` | Opsional; kunci bersama ESP32 untuk `/api/iot/greenhouse` |
