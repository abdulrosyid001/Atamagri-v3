// Atamagri Greenhouse — ESP32 Hybrid AP + Cloud (STA) Firmware
// Sensors: 3x Soil Moisture (Pin 32, 33, 34) + DHT22 (Pin 4)
// Local AP : SSID = "Atamagri-Greenhouse" | PASS = "atamagri123" | http://atamagri.gh
// Cloud    : https://www.atamagri.app/api/iot/sensor-data  (Dashboard: https://www.atamagri.app/gh)

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <time.h>

// --- WIFI ACCESS POINT CONFIG ---
const char* AP_SSID = "Atamagri-Greenhouse";
const char* AP_PASS = "atamagri123";
const char* LOCAL_DOMAIN = "atamagri.gh";
const byte DNS_PORT = 53;

// --- PIN SENSOR TANAH ---
const int PIN_SOIL_1 = 32;
const int PIN_SOIL_2 = 33;
const int PIN_SOIL_3 = 34;

// --- PIN SENSOR DHT22 ---
#define DHTPIN 4
#define DHTTYPE DHT22
DHT dht(DHTPIN, DHTTYPE);

// --- WEB SERVER, DNS & NVS STORAGE ---
WebServer server(80);
DNSServer dnsServer;
Preferences prefs;

// --- CONFIG STRUCT (Persisted in NVS Flash) ---
struct GreenhouseConfig {
  String deviceId = "ESP32-GH-001";
  String label1 = "Soil Sensor 1 (Pin 32)";
  String label2 = "Soil Sensor 2 (Pin 33)";
  String label3 = "Soil Sensor 3 (Pin 34)";
  int dry1 = 3200, wet1 = 1200;
  int dry2 = 3200, wet2 = 1200;
  int dry3 = 3200, wet3 = 1200;
  int soilDryMin = 30;
  int soilWetMax = 75;
  int tempMax = 35;
  int humMax = 85;
  // Internet / Cloud settings
  String staSsid = "";
  String staPass = "";
  bool cloudEnabled = true;
  String cloudUrl = "https://www.atamagri.app/api/iot/sensor-data";
  unsigned long cloudIntervalMs = 15000;
  int configVersion = 0;
};

GreenhouseConfig cfg;

// --- LIVE SENSOR STATE ---
struct SensorReading {
  unsigned long uptimeSec;
  int adc1, adc2, adc3;
  int soil1, soil2, soil3;
  float soilAvg;
  float tempC;
  float humPct;
  bool dhtValid;
};

SensorReading latest = {0, 0, 0, 0, 0, 0, 0, 0.0f, 0.0f, 0.0f, false};

// Ring buffer for last 30 readings
const int HISTORY_SIZE = 30;
SensorReading historyBuf[HISTORY_SIZE];
int historyCount = 0;
int historyHead = 0;

unsigned long lastReadMs = 0;
unsigned long lastCloudSendMs = 0;
unsigned long lastStaRetryMs = 0;
const unsigned long READ_INTERVAL_MS = 2000;

// Cloud status tracking
int lastCloudHttpCode = 0;
String lastCloudMsg = "Belum mengirim";
bool ntpConfigured = false;

int convertAdcToPercent(int adc, int dryVal, int wetVal) {
  if (dryVal == wetVal) return 0;
  return constrain(map(adc, dryVal, wetVal, 0, 100), 0, 100);
}

String getISOTimestamp() {
  struct tm timeinfo;
  if (getLocalTime(&timeinfo, 200)) {
    char buffer[30];
    strftime(buffer, sizeof(buffer), "%Y-%m-%dT%H:%M:%SZ", &timeinfo);
    return String(buffer);
  }
  return String(millis());
}

void loadConfig() {
  prefs.begin("atamagri-gh", true);
  cfg.deviceId        = prefs.getString("deviceId", "ESP32-GH-001");
  cfg.label1          = prefs.getString("label1", "Soil Sensor 1 (Pin 32)");
  cfg.label2          = prefs.getString("label2", "Soil Sensor 2 (Pin 33)");
  cfg.label3          = prefs.getString("label3", "Soil Sensor 3 (Pin 34)");
  cfg.dry1            = prefs.getInt("dry1", 3200);
  cfg.wet1            = prefs.getInt("wet1", 1200);
  cfg.dry2            = prefs.getInt("dry2", 3200);
  cfg.wet2            = prefs.getInt("wet2", 1200);
  cfg.dry3            = prefs.getInt("dry3", 3200);
  cfg.wet3            = prefs.getInt("wet3", 1200);
  cfg.soilDryMin      = prefs.getInt("soilDryMin", 30);
  cfg.soilWetMax      = prefs.getInt("soilWetMax", 75);
  cfg.tempMax         = prefs.getInt("tempMax", 35);
  cfg.humMax          = prefs.getInt("humMax", 85);
  cfg.staSsid         = prefs.getString("staSsid", "");
  cfg.staPass         = prefs.getString("staPass", "");
  cfg.cloudEnabled    = prefs.getBool("cloudEn", true);
  cfg.cloudUrl        = prefs.getString("cloudUrl", "https://www.atamagri.app/api/iot/sensor-data");
  cfg.cloudIntervalMs = prefs.getULong("cloudInt", 15000);
  cfg.configVersion   = prefs.getInt("cfgVer", 0);
  prefs.end();
}

void saveConfig() {
  prefs.begin("atamagri-gh", false);
  prefs.putString("deviceId", cfg.deviceId);
  prefs.putString("label1", cfg.label1);
  prefs.putString("label2", cfg.label2);
  prefs.putString("label3", cfg.label3);
  prefs.putInt("dry1", cfg.dry1);
  prefs.putInt("wet1", cfg.wet1);
  prefs.putInt("dry2", cfg.dry2);
  prefs.putInt("wet2", cfg.wet2);
  prefs.putInt("dry3", cfg.dry3);
  prefs.putInt("wet3", cfg.wet3);
  prefs.putInt("soilDryMin", cfg.soilDryMin);
  prefs.putInt("soilWetMax", cfg.soilWetMax);
  prefs.putInt("tempMax", cfg.tempMax);
  prefs.putInt("humMax", cfg.humMax);
  prefs.putString("staSsid", cfg.staSsid);
  prefs.putString("staPass", cfg.staPass);
  prefs.putBool("cloudEn", cfg.cloudEnabled);
  prefs.putString("cloudUrl", cfg.cloudUrl);
  prefs.putULong("cloudInt", cfg.cloudIntervalMs);
  prefs.putInt("cfgVer", cfg.configVersion);
  prefs.end();
}

void resetConfigToDefault() {
  String savedSsid = cfg.staSsid;
  String savedPass = cfg.staPass;
  cfg = GreenhouseConfig();
  cfg.staSsid = savedSsid;
  cfg.staPass = savedPass;
  saveConfig();
}

void connectStaWiFi() {
  if (cfg.staSsid.length() == 0) {
    lastCloudMsg = "WiFi Internet belum diatur";
    return;
  }
  Serial.println("[STA] Menghubungkan ke WiFi Internet: " + cfg.staSsid);
  WiFi.begin(cfg.staSsid.c_str(), cfg.staPass.c_str());
  lastStaRetryMs = millis();
}

void applyRemoteCloudConfig(JsonObject remoteCfg) {
  if (remoteCfg.isNull()) return;
  int newVer = remoteCfg["version"] | cfg.configVersion;
  if (newVer <= cfg.configVersion) return;

  if (remoteCfg.containsKey("dry_1")) cfg.dry1 = constrain(remoteCfg["dry_1"].as<int>(), 0, 4095);
  if (remoteCfg.containsKey("wet_1")) cfg.wet1 = constrain(remoteCfg["wet_1"].as<int>(), 0, 4095);
  if (remoteCfg.containsKey("dry_2")) cfg.dry2 = constrain(remoteCfg["dry_2"].as<int>(), 0, 4095);
  if (remoteCfg.containsKey("wet_2")) cfg.wet2 = constrain(remoteCfg["wet_2"].as<int>(), 0, 4095);
  if (remoteCfg.containsKey("dry_3")) cfg.dry3 = constrain(remoteCfg["dry_3"].as<int>(), 0, 4095);
  if (remoteCfg.containsKey("wet_3")) cfg.wet3 = constrain(remoteCfg["wet_3"].as<int>(), 0, 4095);
  if (remoteCfg.containsKey("send_interval_ms")) {
    unsigned long iv = remoteCfg["send_interval_ms"].as<unsigned long>();
    if (iv >= 5000 && iv <= 300000) cfg.cloudIntervalMs = iv;
  }
  if (remoteCfg.containsKey("soil_dry_min")) cfg.soilDryMin = constrain(remoteCfg["soil_dry_min"].as<int>(), 0, 100);
  if (remoteCfg.containsKey("soil_wet_max")) cfg.soilWetMax = constrain(remoteCfg["soil_wet_max"].as<int>(), 0, 100);
  if (remoteCfg.containsKey("temp_max")) cfg.tempMax = constrain(remoteCfg["temp_max"].as<int>(), 0, 80);
  if (remoteCfg.containsKey("humidity_max")) cfg.humMax = constrain(remoteCfg["humidity_max"].as<int>(), 0, 100);
  cfg.configVersion = newVer;
  saveConfig();
  Serial.println("[CLOUD] Remote config v" + String(cfg.configVersion) + " diterapkan & disimpan ke Flash!");
}

bool sendToCloud() {
  if (!cfg.cloudEnabled || cfg.cloudUrl.length() == 0) {
    lastCloudMsg = "Cloud sync nonaktif";
    return false;
  }
  if (WiFi.status() != WL_CONNECTED) {
    lastCloudHttpCode = -1;
    lastCloudMsg = "WiFi Internet belum terhubung";
    return false;
  }

  if (!ntpConfigured) {
    configTime(0, 0, "pool.ntp.org", "time.nist.gov");
    ntpConfigured = true;
  }

  HTTPClient http;
  WiFiClientSecure secureClient;

  if (cfg.cloudUrl.startsWith("https://")) {
    secureClient.setInsecure();
    http.begin(secureClient, cfg.cloudUrl);
  } else {
    http.begin(cfg.cloudUrl);
  }

  http.addHeader("Content-Type", "application/json");
  http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  http.setTimeout(8000);

  StaticJsonDocument<512> doc;
  doc["device_id"] = cfg.deviceId;
  doc["timestamp"] = getISOTimestamp();
  doc["config_version"] = cfg.configVersion;
  doc["soil_moisture_1"] = latest.soil1;
  doc["soil_moisture_2"] = latest.soil2;
  doc["soil_moisture_3"] = latest.soil3;
  doc["soil_moisture"] = latest.soilAvg;
  doc["soil_adc_1"] = latest.adc1;
  doc["soil_adc_2"] = latest.adc2;
  doc["soil_adc_3"] = latest.adc3;
  if (latest.dhtValid) {
    doc["temperature_C"] = latest.tempC;
    doc["humidity_"] = latest.humPct;
  }

  String body;
  serializeJson(doc, body);

  int code = http.POST(body);
  lastCloudHttpCode = code;

  if (code == 200) {
    String resp = http.getString();
    lastCloudMsg = "Terkirim (HTTP 200)";
    Serial.println("[CLOUD] OK: " + resp);

    StaticJsonDocument<1024> respDoc;
    if (!deserializeJson(respDoc, resp) && respDoc.containsKey("config")) {
      applyRemoteCloudConfig(respDoc["config"].as<JsonObject>());
    }
    http.end();
    return true;
  } else {
    lastCloudMsg = "Gagal (HTTP " + String(code) + ")";
    Serial.println("[CLOUD] Error HTTP " + String(code) + ": " + http.errorToString(code));
    http.end();
    return false;
  }
}

void readSensors() {
  int adc1 = analogRead(PIN_SOIL_1);
  int adc2 = analogRead(PIN_SOIL_2);
  int adc3 = analogRead(PIN_SOIL_3);

  int s1 = convertAdcToPercent(adc1, cfg.dry1, cfg.wet1);
  int s2 = convertAdcToPercent(adc2, cfg.dry2, cfg.wet2);
  int s3 = convertAdcToPercent(adc3, cfg.dry3, cfg.wet3);
  float avg = round(((s1 + s2 + s3) / 3.0f) * 10.0f) / 10.0f;

  float t = dht.readTemperature();
  float h = dht.readHumidity();
  bool ok = !(isnan(t) || isnan(h));
  if (!ok) {
    t = 0; h = 0;
  } else {
    t = round(t * 10.0f) / 10.0f;
    h = round(h * 10.0f) / 10.0f;
  }

  latest.uptimeSec = millis() / 1000;
  latest.adc1 = adc1; latest.adc2 = adc2; latest.adc3 = adc3;
  latest.soil1 = s1;  latest.soil2 = s2;  latest.soil3 = s3;
  latest.soilAvg = avg;
  latest.tempC = t;
  latest.humPct = h;
  latest.dhtValid = ok;

  historyBuf[historyHead] = latest;
  historyHead = (historyHead + 1) % HISTORY_SIZE;
  if (historyCount < HISTORY_SIZE) historyCount++;

  Serial.print("S1: "); Serial.print(adc1); Serial.print(" ("); Serial.print(s1); Serial.print("%) | ");
  Serial.print("S2: "); Serial.print(adc2); Serial.print(" ("); Serial.print(s2); Serial.print("%) | ");
  Serial.print("S3: "); Serial.print(adc3); Serial.print(" ("); Serial.print(s3); Serial.println("%)");
  Serial.print("Suhu: "); Serial.print(t, 1); Serial.print(" C | Lembab: ");
  Serial.print(h, 1); Serial.print("% | STA: ");
  Serial.println(WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString() : "Offline");
  Serial.println("-------------------------------------------------");
}

void sendCorsHeaders() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type");
}

void fillConfigJson(JsonObject c) {
  c["device_id"] = cfg.deviceId;
  c["label_1"] = cfg.label1;
  c["label_2"] = cfg.label2;
  c["label_3"] = cfg.label3;
  c["dry_1"] = cfg.dry1; c["wet_1"] = cfg.wet1;
  c["dry_2"] = cfg.dry2; c["wet_2"] = cfg.wet2;
  c["dry_3"] = cfg.dry3; c["wet_3"] = cfg.wet3;
  c["soil_dry_min"] = cfg.soilDryMin;
  c["soil_wet_max"] = cfg.soilWetMax;
  c["temp_max"] = cfg.tempMax;
  c["humidity_max"] = cfg.humMax;
  c["sta_ssid"] = cfg.staSsid;
  c["sta_pass_set"] = cfg.staPass.length() > 0;
  c["cloud_enabled"] = cfg.cloudEnabled;
  c["cloud_url"] = cfg.cloudUrl;
  c["cloud_interval_ms"] = cfg.cloudIntervalMs;
  c["config_version"] = cfg.configVersion;
}

void handleApiSensorData() {
  sendCorsHeaders();
  DynamicJsonDocument doc(4096);
  doc["success"] = true;
  doc["device_id"] = cfg.deviceId;
  doc["ap_ssid"] = AP_SSID;
  doc["ap_ip"] = WiFi.softAPIP().toString();
  doc["clients"] = WiFi.softAPgetStationNum();
  doc["sta_connected"] = (WiFi.status() == WL_CONNECTED);
  doc["sta_ip"] = (WiFi.status() == WL_CONNECTED) ? WiFi.localIP().toString() : "";
  doc["cloud_http"] = lastCloudHttpCode;
  doc["cloud_msg"] = lastCloudMsg;

  JsonObject cur = doc.createNestedObject("latest");
  cur["uptime_s"] = latest.uptimeSec;
  cur["temperature_C"] = latest.tempC;
  cur["humidity_"] = latest.humPct;
  cur["dht_valid"] = latest.dhtValid;
  cur["soil_moisture_1"] = latest.soil1;
  cur["soil_moisture_2"] = latest.soil2;
  cur["soil_moisture_3"] = latest.soil3;
  cur["soil_moisture"] = latest.soilAvg;
  cur["soil_adc_1"] = latest.adc1;
  cur["soil_adc_2"] = latest.adc2;
  cur["soil_adc_3"] = latest.adc3;

  JsonArray hist = doc.createNestedArray("history");
  int startIdx = (historyCount == HISTORY_SIZE) ? historyHead : 0;
  for (int i = 0; i < historyCount; i++) {
    int idx = (startIdx + i) % HISTORY_SIZE;
    JsonObject item = hist.createNestedObject();
    item["u"] = historyBuf[idx].uptimeSec;
    item["t"] = historyBuf[idx].tempC;
    item["h"] = historyBuf[idx].humPct;
    item["s1"] = historyBuf[idx].soil1;
    item["s2"] = historyBuf[idx].soil2;
    item["s3"] = historyBuf[idx].soil3;
    item["sa"] = historyBuf[idx].soilAvg;
  }

  fillConfigJson(doc.createNestedObject("config"));

  String out;
  serializeJson(doc, out);
  server.send(200, "application/json", out);
}

void handleApiGetConfig() {
  sendCorsHeaders();
  StaticJsonDocument<1024> doc;
  doc["success"] = true;
  fillConfigJson(doc.createNestedObject("config"));
  String out;
  serializeJson(doc, out);
  server.send(200, "application/json", out);
}

void handleApiPostConfig() {
  sendCorsHeaders();
  if (!server.hasArg("plain")) {
    server.send(400, "application/json", "{\"success\":false,\"error\":\"Empty body\"}");
    return;
  }

  StaticJsonDocument<1024> doc;
  if (deserializeJson(doc, server.arg("plain"))) {
    server.send(400, "application/json", "{\"success\":false,\"error\":\"Invalid JSON\"}");
    return;
  }

  bool wifiChanged = false;

  if (doc.containsKey("device_id"))    cfg.deviceId = doc["device_id"].as<String>();
  if (doc.containsKey("label_1"))      cfg.label1 = doc["label_1"].as<String>();
  if (doc.containsKey("label_2"))      cfg.label2 = doc["label_2"].as<String>();
  if (doc.containsKey("label_3"))      cfg.label3 = doc["label_3"].as<String>();
  if (doc.containsKey("dry_1"))        cfg.dry1 = constrain(doc["dry_1"].as<int>(), 0, 4095);
  if (doc.containsKey("wet_1"))        cfg.wet1 = constrain(doc["wet_1"].as<int>(), 0, 4095);
  if (doc.containsKey("dry_2"))        cfg.dry2 = constrain(doc["dry_2"].as<int>(), 0, 4095);
  if (doc.containsKey("wet_2"))        cfg.wet2 = constrain(doc["wet_2"].as<int>(), 0, 4095);
  if (doc.containsKey("dry_3"))        cfg.dry3 = constrain(doc["dry_3"].as<int>(), 0, 4095);
  if (doc.containsKey("wet_3"))        cfg.wet3 = constrain(doc["wet_3"].as<int>(), 0, 4095);
  if (doc.containsKey("soil_dry_min")) cfg.soilDryMin = constrain(doc["soil_dry_min"].as<int>(), 0, 100);
  if (doc.containsKey("soil_wet_max")) cfg.soilWetMax = constrain(doc["soil_wet_max"].as<int>(), 0, 100);
  if (doc.containsKey("temp_max"))     cfg.tempMax = constrain(doc["temp_max"].as<int>(), 0, 80);
  if (doc.containsKey("humidity_max")) cfg.humMax = constrain(doc["humidity_max"].as<int>(), 0, 100);

  if (doc.containsKey("sta_ssid")) {
    String newSsid = doc["sta_ssid"].as<String>();
    if (newSsid != cfg.staSsid) {
      cfg.staSsid = newSsid;
      wifiChanged = true;
    }
  }
  if (doc.containsKey("sta_pass")) {
    String newPass = doc["sta_pass"].as<String>();
    if (newPass.length() > 0 && newPass != cfg.staPass) {
      cfg.staPass = newPass;
      wifiChanged = true;
    }
  }
  if (doc.containsKey("cloud_enabled")) cfg.cloudEnabled = doc["cloud_enabled"].as<bool>();
  if (doc.containsKey("cloud_url")) {
    String u = doc["cloud_url"].as<String>();
    if (u.length() > 0) cfg.cloudUrl = u;
  }
  if (doc.containsKey("cloud_interval_ms")) {
    unsigned long iv = doc["cloud_interval_ms"].as<unsigned long>();
    cfg.cloudIntervalMs = constrain(iv, 5000UL, 300000UL);
  }

  saveConfig();
  if (wifiChanged) {
    connectStaWiFi();
  }

  StaticJsonDocument<1024> resp;
  resp["success"] = true;
  fillConfigJson(resp.createNestedObject("config"));
  String out;
  serializeJson(resp, out);
  server.send(200, "application/json", out);
}

void handleApiResetConfig() {
  sendCorsHeaders();
  resetConfigToDefault();
  handleApiGetConfig();
}

void handleApiCloudTest() {
  sendCorsHeaders();
  bool ok = sendToCloud();
  StaticJsonDocument<256> resp;
  resp["success"] = ok;
  resp["http_code"] = lastCloudHttpCode;
  resp["message"] = lastCloudMsg;
  String out;
  serializeJson(resp, out);
  server.send(200, "application/json", out);
}

// --- EMBEDDED OFFLINE DASHBOARD HTML ---
const char DASHBOARD_HTML[] PROGMEM = R"rawliteral(
<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Atamagri Greenhouse — ESP32 Local &amp; Cloud</title>
<style>
  :root{--bg:#f8fafc;--card:#fff;--border:#e2e8f0;--text:#0f172a;--muted:#64748b;--green:#059669;--green-soft:#ecfdf5;--red:#dc2626;--blue:#2563eb;--amber:#d97706}
  *{box-sizing:border-box;margin:0;padding:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
  body{background:var(--bg);color:var(--text);padding-bottom:40px}
  header{background:#fff;border-bottom:1px solid var(--border);position:sticky;top:0;z-index:20}
  .wrap{max-width:1080px;margin:0 auto;padding:16px}
  .hdr{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}
  .brand{display:flex;align-items:center;gap:10px}
  .logo{width:38px;height:38px;border-radius:10px;background:var(--green);color:#fff;display:grid;place-items:center;font-weight:800;font-size:18px}
  .pill{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;padding:5px 11px;border-radius:999px;background:var(--green-soft);color:var(--green)}
  .dot{width:8px;height:8px;border-radius:50%;background:var(--green)}
  .tabs{display:flex;gap:8px;margin:16px 0;border-bottom:1px solid var(--border);padding-bottom:12px}
  .btn{border:1px solid var(--border);background:#fff;color:var(--text);padding:8px 14px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer}
  .btn.primary{background:var(--green);border-color:var(--green);color:#fff}
  .btn.sm{padding:5px 10px;font-size:12px}
  .btn:hover{opacity:.9}
  .sec-title{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:18px 0 10px}
  .grid{display:grid;gap:14px}
  .g2{grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}
  .g4{grid-template-columns:repeat(auto-fit,minmax(220px,1fr))}
  .g3{grid-template-columns:repeat(auto-fit,minmax(270px,1fr))}
  .card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:16px}
  .card.avg{background:var(--green-soft);border-color:#a7f3d0}
  .card-h{display:flex;justify-content:space-between;align-items:center;font-size:13px;font-weight:600;color:var(--muted);margin-bottom:8px}
  .val{font-size:30px;font-weight:800;letter-spacing:-.02em}
  .badge{font-size:11px;font-weight:700;padding:3px 8px;border-radius:999px}
  .b-ok{background:#dcfce7;color:#166534}
  .b-dry{background:#fee2e2;color:#991b1b}
  .b-wet{background:#dbeafe;color:#1e40af}
  .b-warn{background:#fef3c7;color:#92400e}
  .bar{height:8px;background:#e2e8f0;border-radius:999px;overflow:hidden;margin:10px 0 8px}
  .bar > div{height:100%;transition:width .3s}
  .meta{display:flex;justify-content:space-between;font-size:12px;color:var(--muted)}
  .banner{background:#0f172a;color:#fff;border-radius:12px;padding:14px 16px;display:flex;flex-wrap:wrap;justify-content:space-between;gap:12px;font-size:13px}
  .banner code{background:#1e293b;color:#34d399;padding:3px 8px;border-radius:6px;font-family:monospace}
  .field{display:flex;flex-direction:column;gap:5px;margin-bottom:10px}
  .field label{font-size:12px;font-weight:600;color:var(--muted)}
  .field input{padding:8px 10px;border:1px solid var(--border);border-radius:8px;font-size:14px;width:100%}
  .row{display:flex;gap:8px;align-items:center}
  .toast{padding:11px 14px;border-radius:8px;margin-bottom:14px;font-size:13px;font-weight:600;display:none}
  .toast.ok{background:#ecfdf5;border:1px solid #a7f3d0;color:#065f46;display:block}
  .toast.err{background:#fef2f2;border:1px solid #fecaca;color:#991b1b;display:block}
  svg.chart{width:100%;height:190px;display:block}
  .legend{display:flex;flex-wrap:wrap;gap:12px;font-size:12px;color:var(--muted);margin-top:6px}
  .lg{display:inline-flex;align-items:center;gap:5px}
  .sw{width:10px;height:10px;border-radius:3px;display:inline-block}
  .hidden{display:none}
</style>
</head>
<body>
<header>
  <div class="wrap hdr">
    <div class="brand">
      <div class="logo">A</div>
      <div>
        <div style="font-weight:800;font-size:17px">Atamagri Greenhouse</div>
        <div style="font-size:12px;color:var(--muted)">Hybrid ESP32: Local AP + Cloud (atamagri.app/gh)</div>
      </div>
    </div>
    <div class="pill"><span class="dot"></span><span id="connStatus">Live • atamagri.gh</span></div>
  </div>
</header>

<div class="wrap">
  <div id="toast" class="toast"></div>

  <div class="banner">
    <div>
      <div style="color:#34d399;font-size:11px;font-weight:700;text-transform:uppercase">WiFi Lokal &amp; Status Cloud Internet</div>
      <div style="margin-top:4px">Lokal: <code>http://atamagri.gh</code> &nbsp; Cloud: <code>atamagri.app/gh</code></div>
      <div style="margin-top:6px;font-size:12px;color:#cbd5e1">
        WiFi Internet: <b id="staStatus">Belum diatur</b> &nbsp;|&nbsp; Cloud: <b id="cloudStatus">Belum mengirim</b>
      </div>
    </div>
    <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap">
      <div><div style="color:#94a3b8;font-size:11px">Device ID</div><strong id="hdrDev">ESP32-GH-001</strong></div>
      <div><div style="color:#94a3b8;font-size:11px">Uptime</div><strong id="hdrUp">0s</strong></div>
      <button class="btn sm primary" onclick="testCloud()">Kirim ke Cloud</button>
    </div>
  </div>

  <div class="tabs">
    <button id="tMon" class="btn primary" onclick="switchTab('mon')">Live Monitoring</button>
    <button id="tCfg" class="btn" onclick="switchTab('cfg')">Konfigurasi, WiFi &amp; Kalibrasi</button>
  </div>

  <!-- TAB MONITORING -->
  <div id="tabMon">
    <div class="sec-title">Kondisi Udara (DHT22 • Pin 4)</div>
    <div class="grid g2">
      <div class="card">
        <div class="card-h"><span>Suhu Udara</span><span id="tempBadge" class="badge b-ok">Normal</span></div>
        <div class="val" id="valTemp">-- °C</div>
      </div>
      <div class="card">
        <div class="card-h"><span>Kelembaban Udara</span><span id="humBadge" class="badge b-ok">Normal</span></div>
        <div class="val" id="valHum">-- %</div>
      </div>
    </div>

    <div class="sec-title">Kelembaban Tanah (3 Titik Sensor)</div>
    <div class="grid g4">
      <div class="card">
        <div class="card-h"><span id="lbl1">Soil Sensor 1</span><span id="bS1" class="badge b-ok">--</span></div>
        <div class="val" id="vS1">--%</div>
        <div class="bar"><div id="bar1" style="width:0%;background:var(--green)"></div></div>
        <div class="meta"><span>ADC: <b id="adc1">--</b></span><span id="cal1">3200/1200</span></div>
      </div>
      <div class="card">
        <div class="card-h"><span id="lbl2">Soil Sensor 2</span><span id="bS2" class="badge b-ok">--</span></div>
        <div class="val" id="vS2">--%</div>
        <div class="bar"><div id="bar2" style="width:0%;background:var(--green)"></div></div>
        <div class="meta"><span>ADC: <b id="adc2">--</b></span><span id="cal2">3200/1200</span></div>
      </div>
      <div class="card">
        <div class="card-h"><span id="lbl3">Soil Sensor 3</span><span id="bS3" class="badge b-ok">--</span></div>
        <div class="val" id="vS3">--%</div>
        <div class="bar"><div id="bar3" style="width:0%;background:var(--green)"></div></div>
        <div class="meta"><span>ADC: <b id="adc3">--</b></span><span id="cal3">3200/1200</span></div>
      </div>
      <div class="card avg">
        <div class="card-h"><span>Rata-rata Tanah</span><span id="bAvg" class="badge b-ok">--</span></div>
        <div class="val" id="vAvg">--%</div>
        <div class="bar"><div id="barAvg" style="width:0%;background:var(--green)"></div></div>
        <div class="meta"><span id="targetRange">Target: 30% - 75%</span><span>3 Sensor</span></div>
      </div>
    </div>

    <div class="sec-title">Grafik Tren Realtime (30 Pembacaan Terakhir)</div>
    <div class="grid g2">
      <div class="card">
        <div class="card-h"><span>Suhu (°C) &amp; Kelembaban Udara (%)</span></div>
        <svg id="chartAir" class="chart" viewBox="0 0 400 180"></svg>
        <div class="legend">
          <span class="lg"><span class="sw" style="background:#ef4444"></span>Suhu (°C)</span>
          <span class="lg"><span class="sw" style="background:#3b82f6"></span>Lembab Udara (%)</span>
        </div>
      </div>
      <div class="card">
        <div class="card-h"><span>Kelembaban Tanah S1, S2, S3 (%)</span></div>
        <svg id="chartSoil" class="chart" viewBox="0 0 400 180"></svg>
        <div class="legend">
          <span class="lg"><span class="sw" style="background:#10b981"></span>Soil 1</span>
          <span class="lg"><span class="sw" style="background:#16a34a"></span>Soil 2</span>
          <span class="lg"><span class="sw" style="background:#0d9488"></span>Soil 3</span>
        </div>
      </div>
    </div>
  </div>

  <!-- TAB KONFIGURASI -->
  <div id="tabCfg" class="hidden">
    <div class="sec-title">Koneksi WiFi Internet &amp; Cloud (atamagri.app/gh)</div>
    <div class="card">
      <div class="grid g2">
        <div class="field"><label>Nama WiFi Internet (SSID Router / Hotspot)</label><input id="cStaSsid" placeholder="Contoh: WiFi_Greenhouse"></div>
        <div class="field"><label>Password WiFi Internet (kosongkan jika tidak ganti)</label><input id="cStaPass" type="password" placeholder="Password WiFi"></div>
        <div class="field"><label>Cloud API Endpoint</label><input id="cCloudUrl"></div>
        <div class="field"><label>Interval Kirim ke Cloud (ms, min 5000)</label><input id="cCloudInt" type="number" min="5000" max="300000" step="1000"></div>
      </div>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;margin-top:4px">
        <input type="checkbox" id="cCloudEn" style="width:auto"> Aktifkan pengiriman otomatis ke Cloud (atamagri.app)
      </label>
    </div>

    <div class="sec-title">Identitas &amp; Label Sensor</div>
    <div class="card">
      <div class="grid g2">
        <div class="field"><label>Device ID</label><input id="cDevId"></div>
        <div class="field"><label>Label Soil 1 (Pin 32)</label><input id="cLbl1"></div>
        <div class="field"><label>Label Soil 2 (Pin 33)</label><input id="cLbl2"></div>
        <div class="field"><label>Label Soil 3 (Pin 34)</label><input id="cLbl3"></div>
      </div>
    </div>

    <div class="sec-title">Kalibrasi 3 Sensor Tanah (ADC 0–4095)</div>
    <div class="grid g3">
      <div class="card">
        <div class="card-h"><span>Sensor 1 (Pin 32)</span><span>ADC: <b id="cAdc1">--</b></span></div>
        <div class="field"><label>DRY (0%)</label><div class="row"><input type="number" id="cDry1"><button class="btn sm" onclick="grab('cDry1','adc1')">Ambil DRY</button></div></div>
        <div class="field"><label>WET (100%)</label><div class="row"><input type="number" id="cWet1"><button class="btn sm" onclick="grab('cWet1','adc1')">Ambil WET</button></div></div>
      </div>
      <div class="card">
        <div class="card-h"><span>Sensor 2 (Pin 33)</span><span>ADC: <b id="cAdc2">--</b></span></div>
        <div class="field"><label>DRY (0%)</label><div class="row"><input type="number" id="cDry2"><button class="btn sm" onclick="grab('cDry2','adc2')">Ambil DRY</button></div></div>
        <div class="field"><label>WET (100%)</label><div class="row"><input type="number" id="cWet2"><button class="btn sm" onclick="grab('cWet2','adc2')">Ambil WET</button></div></div>
      </div>
      <div class="card">
        <div class="card-h"><span>Sensor 3 (Pin 34)</span><span>ADC: <b id="cAdc3">--</b></span></div>
        <div class="field"><label>DRY (0%)</label><div class="row"><input type="number" id="cDry3"><button class="btn sm" onclick="grab('cDry3','adc3')">Ambil DRY</button></div></div>
        <div class="field"><label>WET (100%)</label><div class="row"><input type="number" id="cWet3"><button class="btn sm" onclick="grab('cWet3','adc3')">Ambil WET</button></div></div>
      </div>
    </div>

    <div class="sec-title">Ambang Batas Peringatan</div>
    <div class="card">
      <div class="grid g4">
        <div class="field"><label>Tanah Kering Min (%)</label><input type="number" id="cDryMin"></div>
        <div class="field"><label>Tanah Basah Max (%)</label><input type="number" id="cWetMax"></div>
        <div class="field"><label>Suhu Tinggi Max (°C)</label><input type="number" id="cTempMax"></div>
        <div class="field"><label>Lembab Udara Max (%)</label><input type="number" id="cHumMax"></div>
      </div>
    </div>

    <div class="row" style="justify-content:space-between;margin-top:16px">
      <button class="btn" onclick="resetCfg()">Reset Kalibrasi Default</button>
      <button class="btn primary" onclick="saveCfg()">Simpan ke ESP32</button>
    </div>
  </div>
</div>

<script>
let liveAdc = {adc1:0, adc2:0, adc3:0};
let cfgLoaded = false;

function switchTab(t){
  document.getElementById('tabMon').className = t==='mon'?'':'hidden';
  document.getElementById('tabCfg').className = t==='cfg'?'':'hidden';
  document.getElementById('tMon').className = t==='mon'?'btn primary':'btn';
  document.getElementById('tCfg').className = t==='cfg'?'btn primary':'btn';
}

function toast(ok, msg){
  const el = document.getElementById('toast');
  el.className = 'toast ' + (ok?'ok':'err');
  el.textContent = msg;
  setTimeout(()=>el.className='toast', 4500);
}

function grab(inputId, adcKey){
  document.getElementById(inputId).value = liveAdc[adcKey];
}

function soilBadge(v, min, max){
  if(v < min) return ['Kering', 'b-dry', '#dc2626'];
  if(v > max) return ['Basah', 'b-wet', '#2563eb'];
  return ['Optimal', 'b-ok', '#059669'];
}

function drawChart(svgId, hist, series, yMin, yMax){
  const svg = document.getElementById(svgId);
  if(!hist || hist.length < 2){ svg.innerHTML = '<text x="200" y="95" text-anchor="middle" fill="#94a3b8" font-size="12">Mengumpulkan data...</text>'; return; }
  const W=400, H=180, P=24;
  let html = '';
  for(let i=0;i<=4;i++){
    const y = P + (H-2*P)*(i/4);
    const lbl = Math.round(yMax - (yMax-yMin)*(i/4));
    html += `<line x1="${P}" y1="${y}" x2="${W-10}" y2="${y}" stroke="#e2e8f0" stroke-dasharray="3"/>`;
    html += `<text x="2" y="${y+4}" fill="#94a3b8" font-size="10">${lbl}</text>`;
  }
  series.forEach(s=>{
    const pts = hist.map((d,idx)=>{
      const x = P + (W-P-10)*(idx/(hist.length-1));
      const v = Math.min(Math.max(Number(d[s.k]||0), yMin), yMax);
      const y = H - P - ((v-yMin)/(yMax-yMin))*(H-2*P);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    html += `<polyline fill="none" stroke="${s.c}" stroke-width="2.2" points="${pts}"/>`;
  });
  svg.innerHTML = html;
}

function populateCfgForm(c){
  document.getElementById('cStaSsid').value = c.sta_ssid || '';
  document.getElementById('cStaPass').value = '';
  document.getElementById('cCloudUrl').value = c.cloud_url || '';
  document.getElementById('cCloudInt').value = c.cloud_interval_ms || 15000;
  document.getElementById('cCloudEn').checked = !!c.cloud_enabled;
  document.getElementById('cDevId').value = c.device_id;
  document.getElementById('cLbl1').value = c.label_1;
  document.getElementById('cLbl2').value = c.label_2;
  document.getElementById('cLbl3').value = c.label_3;
  document.getElementById('cDry1').value = c.dry_1;
  document.getElementById('cWet1').value = c.wet_1;
  document.getElementById('cDry2').value = c.dry_2;
  document.getElementById('cWet2').value = c.wet_2;
  document.getElementById('cDry3').value = c.dry_3;
  document.getElementById('cWet3').value = c.wet_3;
  document.getElementById('cDryMin').value = c.soil_dry_min;
  document.getElementById('cWetMax').value = c.soil_wet_max;
  document.getElementById('cTempMax').value = c.temp_max;
  document.getElementById('cHumMax').value = c.humidity_max;
}

async function poll(){
  try{
    const r = await fetch('/api/sensor-data');
    const j = await r.json();
    const d = j.latest, c = j.config;
    document.getElementById('hdrDev').textContent = j.device_id;
    document.getElementById('hdrUp').textContent = d.uptime_s + 's';
    document.getElementById('staStatus').textContent = j.sta_connected ? ('Terhubung (' + j.sta_ip + ')') : (c.sta_ssid ? 'Menghubungkan ke ' + c.sta_ssid + '...' : 'Belum diatur');
    document.getElementById('cloudStatus').textContent = j.cloud_msg || '-';

    document.getElementById('valTemp').textContent = d.dht_valid ? d.temperature_C.toFixed(1)+' °C' : 'Err';
    document.getElementById('valHum').textContent = d.dht_valid ? d.humidity_.toFixed(1)+' %' : 'Err';

    const tb = document.getElementById('tempBadge');
    tb.textContent = d.temperature_C > c.temp_max ? 'Panas' : 'Normal';
    tb.className = 'badge ' + (d.temperature_C > c.temp_max ? 'b-dry' : 'b-ok');

    const hb = document.getElementById('humBadge');
    hb.textContent = d.humidity_ > c.humidity_max ? 'Tinggi' : 'Normal';
    hb.className = 'badge ' + (d.humidity_ > c.humidity_max ? 'b-warn' : 'b-ok');

    liveAdc = {adc1:d.soil_adc_1, adc2:d.soil_adc_2, adc3:d.soil_adc_3};
    document.getElementById('cAdc1').textContent = d.soil_adc_1;
    document.getElementById('cAdc2').textContent = d.soil_adc_2;
    document.getElementById('cAdc3').textContent = d.soil_adc_3;

    [[1,d.soil_moisture_1,d.soil_adc_1,c.label_1,c.dry_1,c.wet_1],
     [2,d.soil_moisture_2,d.soil_adc_2,c.label_2,c.dry_2,c.wet_2],
     [3,d.soil_moisture_3,d.soil_adc_3,c.label_3,c.dry_3,c.wet_3]].forEach(([i,v,adc,lbl,dr,wt])=>{
      const [txt,cls,col] = soilBadge(v, c.soil_dry_min, c.soil_wet_max);
      document.getElementById('lbl'+i).textContent = lbl;
      document.getElementById('vS'+i).textContent = v + '%';
      document.getElementById('adc'+i).textContent = adc;
      document.getElementById('cal'+i).textContent = dr+'/'+wt;
      const b = document.getElementById('bS'+i); b.textContent=txt; b.className='badge '+cls;
      const bar = document.getElementById('bar'+i); bar.style.width=v+'%'; bar.style.background=col;
    });

    const [at,ac,acol] = soilBadge(d.soil_moisture, c.soil_dry_min, c.soil_wet_max);
    document.getElementById('vAvg').textContent = d.soil_moisture.toFixed(1)+'%';
    const ba = document.getElementById('bAvg'); ba.textContent=at; ba.className='badge '+ac;
    const barA = document.getElementById('barAvg'); barA.style.width=d.soil_moisture+'%'; barA.style.background=acol;
    document.getElementById('targetRange').textContent = `Target: ${c.soil_dry_min}% - ${c.soil_wet_max}%`;

    drawChart('chartAir', j.history, [{k:'t',c:'#ef4444'},{k:'h',c:'#3b82f6'}], 0, 100);
    drawChart('chartSoil', j.history, [{k:'s1',c:'#10b981'},{k:'s2',c:'#16a34a'},{k:'s3',c:'#0d9488'}], 0, 100);

    if(!cfgLoaded){ populateCfgForm(c); cfgLoaded = true; }
  }catch(e){
    document.getElementById('connStatus').textContent = 'Reconnecting...';
  }
}

async function saveCfg(){
  const payload = {
    sta_ssid: document.getElementById('cStaSsid').value.trim(),
    sta_pass: document.getElementById('cStaPass').value,
    cloud_url: document.getElementById('cCloudUrl').value.trim(),
    cloud_interval_ms: Number(document.getElementById('cCloudInt').value),
    cloud_enabled: document.getElementById('cCloudEn').checked,
    device_id: document.getElementById('cDevId').value.trim(),
    label_1: document.getElementById('cLbl1').value,
    label_2: document.getElementById('cLbl2').value,
    label_3: document.getElementById('cLbl3').value,
    dry_1: Number(document.getElementById('cDry1').value),
    wet_1: Number(document.getElementById('cWet1').value),
    dry_2: Number(document.getElementById('cDry2').value),
    wet_2: Number(document.getElementById('cWet2').value),
    dry_3: Number(document.getElementById('cDry3').value),
    wet_3: Number(document.getElementById('cWet3').value),
    soil_dry_min: Number(document.getElementById('cDryMin').value),
    soil_wet_max: Number(document.getElementById('cWetMax').value),
    temp_max: Number(document.getElementById('cTempMax').value),
    humidity_max: Number(document.getElementById('cHumMax').value),
  };
  try{
    const r = await fetch('/api/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
    const j = await r.json();
    if(j.success){ populateCfgForm(j.config); toast(true,'Konfigurasi & WiFi tersimpan di ESP32!'); poll(); }
    else toast(false,'Gagal menyimpan konfigurasi');
  }catch(e){ toast(false,'Koneksi ke ESP32 terputus'); }
}

async function testCloud(){
  toast(true,'Mengirim data ke cloud...');
  try{
    const r = await fetch('/api/cloud-test',{method:'POST'});
    const j = await r.json();
    toast(j.success, j.message || 'Selesai');
    poll();
  }catch(e){ toast(false,'Gagal tes kirim cloud'); }
}

async function resetCfg(){
  try{
    const r = await fetch('/api/config/reset',{method:'POST'});
    const j = await r.json();
    if(j.success){ populateCfgForm(j.config); toast(true,'Kalibrasi dikembalikan ke default (WiFi tetap tersimpan)'); poll(); }
  }catch(e){ toast(false,'Gagal reset'); }
}

poll();
setInterval(poll, 2000);
</script>
</body>
</html>
)rawliteral";

void handleRoot() {
  server.send_P(200, "text/html", DASHBOARD_HTML);
}

void setup() {
  Serial.begin(115200);
  delay(500);

  loadConfig();
  dht.begin();
  delay(2000);

  // Mode Hybrid: AP (lokal http://atamagri.gh) + STA (internet untuk atamagri.app/gh)
  WiFi.mode(WIFI_AP_STA);
  WiFi.softAP(AP_SSID, AP_PASS);
  delay(200);

  IPAddress apIP = WiFi.softAPIP();

  dnsServer.setErrorReplyCode(DNSReplyCode::NoError);
  dnsServer.start(DNS_PORT, "*", apIP);

  if (MDNS.begin("atamagri")) {
    MDNS.addService("http", "tcp", 80);
  }

  connectStaWiFi();

  Serial.println("\n=== ATAMAGRI GREENHOUSE (HYBRID AP + CLOUD) ===");
  Serial.print("Local WiFi : "); Serial.println(AP_SSID);
  Serial.print("Local URL  : http://"); Serial.println(LOCAL_DOMAIN);
  Serial.print("Cloud API  : "); Serial.println(cfg.cloudUrl);
  Serial.println("S1 = Pin 32 | S2 = Pin 33 | S3 = Pin 34 | DHT22 = Pin 4");
  Serial.println("-------------------------------------------------");

  server.on("/", HTTP_GET, handleRoot);
  server.on("/api/sensor-data", HTTP_GET, handleApiSensorData);
  server.on("/api/sensor-data", HTTP_OPTIONS, []() { sendCorsHeaders(); server.send(200); });
  server.on("/api/config", HTTP_GET, handleApiGetConfig);
  server.on("/api/config", HTTP_POST, handleApiPostConfig);
  server.on("/api/config", HTTP_OPTIONS, []() { sendCorsHeaders(); server.send(200); });
  server.on("/api/config/reset", HTTP_POST, handleApiResetConfig);
  server.on("/api/config/reset", HTTP_OPTIONS, []() { sendCorsHeaders(); server.send(200); });
  server.on("/api/cloud-test", HTTP_POST, handleApiCloudTest);
  server.on("/api/cloud-test", HTTP_OPTIONS, []() { sendCorsHeaders(); server.send(200); });
  server.onNotFound([]() {
    server.sendHeader("Location", String("http://") + LOCAL_DOMAIN + "/", true);
    server.send(302, "text/plain", "");
  });
  server.begin();

  readSensors();
}

void loop() {
  dnsServer.processNextRequest();
  server.handleClient();

  unsigned long now = millis();

  if (now - lastReadMs >= READ_INTERVAL_MS) {
    lastReadMs = now;
    readSensors();
  }

  // Reconnect STA WiFi setiap 30 detik jika belum tersambung tapi SSID sudah diisi
  if (cfg.staSsid.length() > 0 && WiFi.status() != WL_CONNECTED && (now - lastStaRetryMs >= 30000)) {
    connectStaWiFi();
  }

  // Kirim data ke Cloud secara berkala jika WiFi Internet tersambung
  if (cfg.cloudEnabled && WiFi.status() == WL_CONNECTED && (now - lastCloudSendMs >= cfg.cloudIntervalMs)) {
    lastCloudSendMs = now;
    sendToCloud();
  }
}
