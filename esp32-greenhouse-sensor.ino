// Atamagri Greenhouse — ESP32 Hybrid AP + SIM7600G-H (4G LTE) + WiFi Cloud Firmware
// Sensors & IO:
//   - 3x Soil Moisture : GPIO 32, 33, 34
//   - DHT22            : GPIO 18
//   - Relay            : GPIO 19
//   - I2C (SDA=21,SCL=22): RTC DS3231, BH1750 (Lux), INA219 (V/mA/W), LCD 20x4 (0x27)
//   - SIM7600G-H       : RX=16, TX=17, PWRKEY=5, RESET=4
// Local AP : SSID = "Atamagri-Greenhouse" | PASS = "atamagri123" | http://atamagri.gh
// Cloud    : https://atamagri-v3.vercel.app/api/iot/sensor-data  (Dashboard: https://atamagri-v3.vercel.app/gh)

#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <ArduinoJson.h>
#include <time.h>

// --- Sensor & Peripheral Libraries ---
#include <DHT.h>
#include <RTClib.h>
#include <BH1750.h>
#include <Adafruit_INA219.h>
#include <LiquidCrystal_I2C.h>

// Internal ESP32 ROM PHY VDD33 reader (fallback tegangan rel 3.3V tanpa sensor eksternal)
extern "C" int rom_phy_get_vdd33();

// --- SIM7600G-H Cellular + TLS Libraries ---
#define TINY_GSM_MODEM_SIM7600
#define TINY_GSM_RX_BUFFER 1024
#include <TinyGsmClient.h>
#include <ESP_SSLClient.h>

// --- WIFI ACCESS POINT CONFIG ---
const char* AP_SSID = "Atamagri-Greenhouse";
const char* AP_PASS = "atamagri123";
const char* LOCAL_DOMAIN = "atamagri.gh";
const byte DNS_PORT = 53;

// --- KONFIGURASI PIN ---
const int PIN_SOIL_1 = 32;
const int PIN_SOIL_2 = 33;
const int PIN_SOIL_3 = 34;
#define DHTPIN_PRIMARY 18
#define DHTPIN_ALT 4
#define DHTTYPE DHT22
const int RELAY_PIN = 19;
const bool RELAY_ACTIVE_LOW = true; // Modul relay aktif saat LOW (LOW=ON, HIGH=OFF)

// --- PIN I2C BERSAMA (RTC DS3231, BH1750, INA219, LCD 20x4) ---
#define I2C_SDA 21
#define I2C_SCL 22

// --- PIN SIM7600G-H ---
#define SIM_TX 17
#define SIM_RX 16
#define SIM_PWRKEY 5
#define SIM_RESET 4
#define SIM_BAUD 115200

// --- INISIALISASI SENSOR & PERIPHERAL ---
DHT dht18(DHTPIN_PRIMARY, DHTTYPE);
DHT dht4(DHTPIN_ALT, DHTTYPE);
int activeDhtPin = DHTPIN_PRIMARY;
int dhtFailStreak = 0;
int bhFailStreak = 0;
float totalEnergyWh = 0.0f;
float totalLoadEnergyWh = 0.0f;
unsigned long lastEnergyMs = 0;
RTC_DS3231 rtc;
BH1750 lightMeter;
Adafruit_INA219 ina219_40(0x40);
Adafruit_INA219 ina219_41(0x41);
Adafruit_INA219 ina219_44(0x44);
Adafruit_INA219 ina219_45(0x45);
Adafruit_INA219* activeIna = nullptr;
const uint8_t LCD_ADDR = 0x27;
const uint8_t LCD_COLS = 20;
const uint8_t LCD_ROWS = 4;
LiquidCrystal_I2C lcd(LCD_ADDR, LCD_COLS, LCD_ROWS);

bool rtcOk = false;
bool bh1750Ok = false;
uint8_t bh1750Addr = 0x23;
bool ina219Ok = false;
uint8_t ina219Addr = 0x40;
bool lcdOk = false;

// --- OBJEK SIM7600G-H ---
HardwareSerial SerialAT(2);
TinyGsm modem(SerialAT);
TinyGsmClient gsmClient(modem);
ESP_SSLClient sslClient;

bool simModemReady = false;
bool simGprsConnected = false;
int simSignalCsq = 99;
long simDetectedBaud = SIM_BAUD;
int simActiveRx = SIM_RX;
int simActiveTx = SIM_TX;
String simOperator = "";
String simLocalIp = "";
String simDiagMsg = "Belum diinisialisasi";
String simCardState = "UNKNOWN";
float simVbatV = 0.0f;
bool simVbatValid = false;
float espVddEmaV = 0.0f;
int lastVdd33Raw = 0;

enum PowerSourceType : uint8_t {
  PWR_SRC_NONE = 0,
  PWR_SRC_INA219 = 1,
  PWR_SRC_ESP32_SIM = 2,
  PWR_SRC_ESP32_EST = 3
};

const char* getPowerSourceName(uint8_t src) {
  switch (src) {
    case PWR_SRC_INA219:    return "ina219";
    case PWR_SRC_ESP32_SIM: return "esp32_sim";
    case PWR_SRC_ESP32_EST: return "esp32_est";
    default:                return "none";
  }
}

// WiFi STA non-blocking connect guard (prevents STA scan from killing SoftAP!)
bool staConnecting = false;
unsigned long staConnectStartMs = 0;
const unsigned long STA_CONNECT_TIMEOUT_MS = 20000;
String staDiagMsg = "Belum diatur";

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
  float plnTariffIdr = 1444.7f; // Tarif PLN R-1 1300/2200 VA (Rp/kWh)
  // Network & SIM7600 settings
  String netMode = "auto"; // "auto" (WiFi fallback SIM7600), "sim", "wifi"
  String simApn = "internet";
  String simUser = "";
  String simPass = "";
  String staSsid = "";
  String staPass = "";
  // Cloud settings
  bool cloudEnabled = true;
  String cloudUrl = "https://atamagri-v3.vercel.app/api/iot/sensor-data";
  unsigned long cloudIntervalMs = 10000; // Upload ke cloud setiap 10 detik
  int configVersion = 0;
  // Relay settings
  bool relayAuto = false;
  // Kendali pompa dari web (tab AI Pompa): "local" = diatur alat, "manual" / "ai" = ikut perintah cloud
  String pumpMode = "local";
  bool cloudPumpOn = false;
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
  float lux;
  bool luxValid;
  float busVoltageV;
  float currentMa;
  float powerW;
  bool inaValid;
  bool inaReversed;
  bool powerValid;
  uint8_t powerSource;
  float loadVoltageV;
  float loadCurrentMa;
  float loadPowerW;
  uint8_t loadSource;
  float netPowerW;
  float backupRatioPct;
  float espVddV;
  bool espVddValid;
  float simVbatV;
  bool simVbatValid;
  bool relayOn;
  uint32_t rtcUnix;
};

SensorReading latest = {};

// Ring buffer for last 30 readings
const int HISTORY_SIZE = 30;
SensorReading historyBuf[HISTORY_SIZE];
int historyCount = 0;
int historyHead = 0;

unsigned long lastReadMs = 0;
unsigned long lastLcdMs = 0;
unsigned long lastCloudSendMs = 0;
unsigned long lastCmdPollMs = 0;
unsigned long lastStaRetryMs = 0;
unsigned long lastSimRetryMs = 0;
unsigned long lastSimPollMs = 0;

unsigned long lastFetchNowSeq = 0;
bool fetchSeqInitialized = false;
const unsigned long CMD_POLL_WIFI_MS = 4000;
const unsigned long CMD_POLL_SIM_MS = 12000;

const unsigned long READ_INTERVAL_MS = 2500;
const unsigned long LCD_INTERVAL_MS = 4000;
int lcdPage = 0;
unsigned int lcdRefreshCount = 0;

// Cloud & Relay status tracking
int lastCloudHttpCode = 0;
String lastCloudMsg = "Belum mengirim";
String lastCloudTransport = "-";
bool ntpConfigured = false;
bool rtcSyncedFromNtp = false;
bool relayState = false;
bool forceSimReconnect = false;

// --- HELPER FUNCTIONS ---
int readSoilAdcAvg(int pin) {
  long sum = 0;
  const int samples = 5;
  for (int i = 0; i < samples; i++) {
    sum += analogRead(pin);
    delay(2);
  }
  return (int)(sum / samples);
}

int convertAdcToPercent(int adc, int dryVal, int wetVal) {
  if (dryVal == wetVal) return 0;
  return constrain(map(adc, dryVal, wetVal, 0, 100), 0, 100);
}

void setRelayOutput(bool on) {
  relayState = on;
  latest.relayOn = on;
  digitalWrite(RELAY_PIN, RELAY_ACTIVE_LOW ? (on ? LOW : HIGH) : (on ? HIGH : LOW));
}

// Pulihkan bus I2C jika ada slave menahan SDA rendah setelah reset/upload
void recoverI2CBus() {
  pinMode(I2C_SDA, INPUT_PULLUP);
  pinMode(I2C_SCL, OUTPUT);
  for (int i = 0; i < 9; i++) {
    digitalWrite(I2C_SCL, HIGH);
    delayMicroseconds(10);
    digitalWrite(I2C_SCL, LOW);
    delayMicroseconds(10);
  }
  // STOP condition
  pinMode(I2C_SDA, OUTPUT);
  digitalWrite(I2C_SDA, LOW);
  delayMicroseconds(10);
  digitalWrite(I2C_SCL, HIGH);
  delayMicroseconds(10);
  digitalWrite(I2C_SDA, HIGH);
  delayMicroseconds(10);
}

void initI2CBus() {
  recoverI2CBus();
  Wire.begin(I2C_SDA, I2C_SCL);
  Wire.setClock(50000); // 50 kHz: jauh lebih stabil utk LCD 5V + RTC + BH1750 di bus 3.3V ESP32
  Wire.setTimeOut(50);
  delay(50);
}

bool checkI2CAddress(uint8_t addr) {
  Wire.beginTransmission(addr);
  return (Wire.endTransmission() == 0);
}

// Re-sinkronisasi cepat 4-bit HD44780 (PCF8574 0x27) tanpa memanggil Wire.begin() / delay 1000ms
void lcdWriteNibbleRaw(uint8_t upperNibble) {
  const uint8_t BL = 0x08;
  const uint8_t EN = 0x04;
  uint8_t data = (upperNibble & 0xF0) | BL;
  Wire.beginTransmission(LCD_ADDR);
  Wire.write(data);
  Wire.endTransmission();
  Wire.beginTransmission(LCD_ADDR);
  Wire.write(data | EN);
  Wire.endTransmission();
  delayMicroseconds(2);
  Wire.beginTransmission(LCD_ADDR);
  Wire.write(data);
  Wire.endTransmission();
  delayMicroseconds(60);
}

void resyncLcd4Bit() {
  Wire.setClock(50000);
  Wire.setTimeOut(50);
  if (!checkI2CAddress(LCD_ADDR)) {
    lcdOk = false;
    return;
  }
  lcdOk = true;
  // Urutan reset HD44780 datasheet Fig. 24: kembalikan sinkronisasi 4-bit jika sempat tergeser
  lcdWriteNibbleRaw(0x30);
  delay(5);
  lcdWriteNibbleRaw(0x30);
  delay(5);
  lcdWriteNibbleRaw(0x30);
  delayMicroseconds(200);
  lcdWriteNibbleRaw(0x20); // Masuk 4-bit mode
  delayMicroseconds(200);
  lcd.command(0x28); // Function set: 4-bit, multi-baris (20x4), 5x8
  delayMicroseconds(100);
  lcd.command(0x0C); // Display ON, cursor OFF, blink OFF
  delayMicroseconds(100);
  lcd.command(0x06); // Entry mode: kiri ke kanan, tanpa autoscroll/shift (S=0)
  delayMicroseconds(100);
  lcd.command(0x02); // Return Home: WAJIB mereset Display Shift kembali ke 0 (mencegah teks tergeser/terpotong antar baris)
  delay(3);
  lcd.backlight();
}

void initLcdDisplay() {
  lcdOk = checkI2CAddress(LCD_ADDR);
  if (!lcdOk) {
    Serial.println("[I2C] LCD 20x4 (0x27) tidak terdeteksi.");
    return;
  }
  lcd.init();
  // lcd.init() memanggil Wire.begin() yang mereset clock ke 100kHz; kembalikan ke 50kHz
  Wire.setClock(50000);
  Wire.setTimeOut(50);
  resyncLcd4Bit();
  lcd.clear();
  delay(5);
}

void scanI2CBus() {
  Serial.println("[I2C] Memindai bus I2C (SDA=" + String(I2C_SDA) + ", SCL=" + String(I2C_SCL) + ")...");
  int found = 0;
  for (uint8_t addr = 1; addr < 127; addr++) {
    if (checkI2CAddress(addr)) {
      found++;
      String name = "Perangkat I2C";
      if (addr == 0x23 || addr == 0x5C) name = "BH1750 (Sensor Cahaya)";
      else if (addr == 0x27 || addr == 0x3F) name = "LCD 20x4 I2C";
      else if (addr == 0x40 || addr == 0x41 || addr == 0x44 || addr == 0x45) name = "INA219 (Arus/Tegangan)";
      else if (addr == 0x68) name = "RTC DS3231";
      else if (addr == 0x57) name = "EEPROM AT24C32 (pada modul RTC)";
      char hexBuf[8];
      snprintf(hexBuf, sizeof(hexBuf), "0x%02X", addr);
      Serial.println("  -> Terdeteksi " + String(hexBuf) + " : " + name);
    }
  }
  if (found == 0) {
    Serial.println("  -> Tidak ada perangkat I2C ditemukan! Cek kabel SDA(21), SCL(22), VCC, GND.");
  }
}

bool initBH1750() {
  // Cek alamat default 0x23 (ADDR ke GND/kosong) lalu fallback 0x5C (ADDR ke 3.3V)
  const uint8_t addrs[2] = {0x23, 0x5C};
  for (int i = 0; i < 2; i++) {
    if (checkI2CAddress(addrs[i])) {
      if (lightMeter.begin(BH1750::CONTINUOUS_HIGH_RES_MODE, addrs[i], &Wire)) {
        bh1750Addr = addrs[i];
        bh1750Ok = true;
        char hexBuf[8];
        snprintf(hexBuf, sizeof(hexBuf), "0x%02X", bh1750Addr);
        Serial.println("[I2C] BH1750 aktif di alamat " + String(hexBuf));
        return true;
      }
    }
  }
  bh1750Ok = false;
  return false;
}

bool initINA219() {
  const uint8_t addrs[4] = {0x40, 0x41, 0x44, 0x45};
  Adafruit_INA219* devs[4] = {&ina219_40, &ina219_41, &ina219_44, &ina219_45};
  for (int i = 0; i < 4; i++) {
    if (checkI2CAddress(addrs[i])) {
      if (devs[i]->begin(&Wire)) {
        devs[i]->setCalibration_32V_2A();
        // Kembalikan clock I2C 50kHz setelah begin() agar bus bersama LCD/RTC/BH1750 tetap stabil
        Wire.setClock(50000);
        Wire.setTimeOut(50);
        activeIna = devs[i];
        ina219Addr = addrs[i];
        ina219Ok = true;
        char hexBuf[8];
        snprintf(hexBuf, sizeof(hexBuf), "0x%02X", ina219Addr);
        Serial.println("[I2C] INA219 Solar aktif di alamat " + String(hexBuf) + " (32V/2A)");
        return true;
      }
    }
  }
  Wire.setClock(50000);
  Wire.setTimeOut(50);
  activeIna = nullptr;
  ina219Ok = false;
  return false;
}

const char* getBackupStatusCode(bool inaOk, float solW, float loadW) {
  if (!inaOk) return "no_solar";
  if (loadW <= 0.001f) return (solW > 0.01f) ? "surplus" : "balanced";
  if (solW >= loadW * 1.05f) return "surplus";
  if (solW >= loadW * 0.90f) return "balanced";
  return "deficit";
}

String getISOTimestamp() {
  // Format ISO-8601 WIB (UTC+7): YYYY-MM-DDTHH:MM:SS+07:00
  // 1. Prioritaskan waktu NTP bila sudah sinkron
  time_t rawUtc = time(nullptr);
  if (rawUtc > 1600000000) {
    if (rtcOk && !rtcSyncedFromNtp) {
      struct tm utcTm;
      gmtime_r(&rawUtc, &utcTm);
      rtc.adjust(DateTime(utcTm.tm_year + 1900, utcTm.tm_mon + 1, utcTm.tm_mday,
                          utcTm.tm_hour, utcTm.tm_min, utcTm.tm_sec));
      rtcSyncedFromNtp = true;
      Serial.println("[RTC] Disinkronkan dengan waktu NTP (UTC).");
    }
    time_t wibTime = rawUtc + (7 * 3600);
    struct tm wibTm;
    gmtime_r(&wibTime, &wibTm);
    char buffer[32];
    snprintf(buffer, sizeof(buffer), "%04d-%02d-%02dT%02d:%02d:%02d+07:00",
             wibTm.tm_year + 1900, wibTm.tm_mon + 1, wibTm.tm_mday,
             wibTm.tm_hour, wibTm.tm_min, wibTm.tm_sec);
    return String(buffer);
  }

  // 2. Gunakan RTC DS3231 (RTC menyimpan UTC, konversi +7 jam ke WIB)
  if (rtcOk) {
    DateTime now = rtc.now() + TimeSpan(0, 7, 0, 0);
    if (now.year() >= 2020 && now.year() <= 2099) {
      char buffer[32];
      snprintf(buffer, sizeof(buffer), "%04d-%02d-%02dT%02d:%02d:%02d+07:00",
               now.year(), now.month(), now.day(),
               now.hour(), now.minute(), now.second());
      return String(buffer);
    }
  }

  // 3. Fallback uptime
  return String(millis());
}

String getFormattedClock() {
  time_t rawUtc = time(nullptr);
  if (rawUtc > 1600000000) {
    time_t wibTime = rawUtc + (7 * 3600);
    struct tm wibTm;
    gmtime_r(&wibTime, &wibTm);
    char buf[24];
    snprintf(buf, sizeof(buf), "%02d/%02d/%04d %02d:%02d:%02d",
             wibTm.tm_mday, wibTm.tm_mon + 1, wibTm.tm_year + 1900,
             wibTm.tm_hour, wibTm.tm_min, wibTm.tm_sec);
    return String(buf);
  }
  if (rtcOk) {
    // Tampilkan WIB (UTC+7) pada LCD & Serial, sementara RTC tetap menyimpan UTC untuk ISO timestamp
    DateTime now = rtc.now() + TimeSpan(0, 7, 0, 0);
    char buf[24];
    snprintf(buf, sizeof(buf), "%02d/%02d/%04d %02d:%02d:%02d",
             now.day(), now.month(), now.year(),
             now.hour(), now.minute(), now.second());
    return String(buf);
  }
  return "Uptime " + String(millis() / 1000) + "s";
}

// --- NVS PERSISTENCE ---
void saveConfig();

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
  cfg.plnTariffIdr    = prefs.getFloat("plnTariff", 1444.7f);
  if (isnan(cfg.plnTariffIdr) || cfg.plnTariffIdr < 100.0f || cfg.plnTariffIdr > 10000.0f) cfg.plnTariffIdr = 1444.7f;
  cfg.netMode         = prefs.getString("netMode", "auto");
  cfg.simApn          = prefs.getString("simApn", "internet");
  cfg.simUser         = prefs.getString("simUser", "");
  cfg.simPass         = prefs.getString("simPass", "");
  cfg.staSsid         = prefs.getString("staSsid", "");
  cfg.staPass         = prefs.getString("staPass", "");
  cfg.cloudEnabled    = prefs.getBool("cloudEn", true);
  cfg.cloudUrl        = prefs.getString("cloudUrl", "https://atamagri-v3.vercel.app/api/iot/sensor-data");
  cfg.cloudIntervalMs = prefs.getULong("cloudInt", 10000);
  cfg.configVersion   = prefs.getInt("cfgVer", 0);
  cfg.relayAuto       = prefs.getBool("relayAuto", false);
  cfg.pumpMode        = prefs.getString("pumpMode", "local");
  cfg.cloudPumpOn     = prefs.getBool("pumpOn", false);
  int fwMig           = prefs.getInt("fwMig", 0);
  prefs.end();

  // Perbaiki otomatis kalibrasi rusak, migrasi interval 10 detik, & migrasi URL cloud aktif
  bool needsSave = false;
  if (abs(cfg.dry1 - cfg.wet1) < 50) { cfg.dry1 = 3200; cfg.wet1 = 1200; needsSave = true; }
  if (abs(cfg.dry2 - cfg.wet2) < 50) { cfg.dry2 = 3200; cfg.wet2 = 1200; needsSave = true; }
  if (abs(cfg.dry3 - cfg.wet3) < 50) { cfg.dry3 = 3200; cfg.wet3 = 1200; needsSave = true; }
  if (cfg.soilDryMin <= 0 && cfg.soilWetMax <= 0) { cfg.soilDryMin = 30; cfg.soilWetMax = 75; needsSave = true; }
  if (cfg.tempMax <= 0) { cfg.tempMax = 35; needsSave = true; }
  if (cfg.humMax <= 0)  { cfg.humMax = 85; needsSave = true; }
  if (cfg.deviceId.length() == 0) { cfg.deviceId = "ESP32-GH-001"; needsSave = true; }
  if (cfg.cloudUrl.length() == 0) { cfg.cloudUrl = "https://atamagri-v3.vercel.app/api/iot/sensor-data"; needsSave = true; }
  if (fwMig < 2) {
    cfg.cloudIntervalMs = 10000; // Migrasi sekali ke interval upload 10 detik
    needsSave = true;
  }
  if (fwMig < 3) {
    if (cfg.cloudUrl == "https://www.atamagri.app/api/iot/sensor-data" ||
        cfg.cloudUrl == "https://atamagri.app/api/iot/sensor-data") {
      cfg.cloudUrl = "https://atamagri-v3.vercel.app/api/iot/sensor-data";
    }
    cfg.configVersion = 0; // Paksa sinkronisasi awal konfigurasi & status pompa dari server aktif
    needsSave = true;
  }
  if (needsSave) {
    saveConfig();
    prefs.begin("atamagri-gh", false);
    prefs.putInt("fwMig", 3);
    prefs.end();
    Serial.println("[CFG] Migrasi konfigurasi & endpoint cloud aktif disimpan ke Flash.");
  }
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
  prefs.putFloat("plnTariff", cfg.plnTariffIdr);
  prefs.putString("netMode", cfg.netMode);
  prefs.putString("simApn", cfg.simApn);
  prefs.putString("simUser", cfg.simUser);
  prefs.putString("simPass", cfg.simPass);
  prefs.putString("staSsid", cfg.staSsid);
  prefs.putString("staPass", cfg.staPass);
  prefs.putBool("cloudEn", cfg.cloudEnabled);
  prefs.putString("cloudUrl", cfg.cloudUrl);
  prefs.putULong("cloudInt", cfg.cloudIntervalMs);
  prefs.putInt("cfgVer", cfg.configVersion);
  prefs.putBool("relayAuto", cfg.relayAuto);
  prefs.putString("pumpMode", cfg.pumpMode);
  prefs.putBool("pumpOn", cfg.cloudPumpOn);
  prefs.end();
}

void resetConfigToDefault() {
  String savedSsid = cfg.staSsid;
  String savedPass = cfg.staPass;
  String savedApn  = cfg.simApn;
  String savedUser = cfg.simUser;
  String savedGprs = cfg.simPass;
  String savedMode = cfg.netMode;
  cfg = GreenhouseConfig();
  cfg.staSsid = savedSsid;
  cfg.staPass = savedPass;
  cfg.simApn  = savedApn;
  cfg.simUser = savedUser;
  cfg.simPass = savedGprs;
  cfg.netMode = savedMode;
  saveConfig();
}

// --- WIFI STA (Dibatasi timeout agar tidak mengganggu SoftAP) ---
void onWiFiEvent(WiFiEvent_t event, WiFiEventInfo_t info) {
  if (event == ARDUINO_EVENT_WIFI_STA_GOT_IP) {
    staConnecting = false;
    staDiagMsg = "Terhubung (" + WiFi.localIP().toString() + ")";
    Serial.println("[STA] WiFi Internet terhubung! IP: " + WiFi.localIP().toString());
  } else if (event == ARDUINO_EVENT_WIFI_STA_DISCONNECTED) {
    uint8_t r = info.wifi_sta_disconnected.reason;
    if (r == 201) staDiagMsg = "SSID tidak ditemukan (cek nama & 2.4GHz)";
    else if (r == 202 || r == 15 || r == 204) staDiagMsg = "Password salah / autentikasi gagal (" + String(r) + ")";
    else if (cfg.staSsid.length() > 0) staDiagMsg = "Terputus (kode " + String(r) + ")";
    Serial.println("[STA] Disconnected, reason=" + String(r) + " -> " + staDiagMsg);
  }
}

void connectStaWiFi() {
  if (cfg.staSsid.length() == 0 || cfg.netMode == "sim") {
    staConnecting = false;
    staDiagMsg = (cfg.staSsid.length() == 0) ? "Belum diatur" : "Mode SIM";
    return;
  }
  Serial.println("[STA] Menghubungkan ke WiFi Internet: " + cfg.staSsid);
  staDiagMsg = "Menghubungkan ke " + cfg.staSsid + "...";
  WiFi.disconnect(false);
  delay(80);
  WiFi.setMinSecurity(WIFI_AUTH_OPEN);
  if (cfg.staPass.length() > 0) {
    WiFi.begin(cfg.staSsid.c_str(), cfg.staPass.c_str());
  } else {
    WiFi.begin(cfg.staSsid.c_str());
  }
  staConnecting = true;
  staConnectStartMs = millis();
  lastStaRetryMs = millis();
}

void maintainStaWiFi() {
  if (!staConnecting) return;
  if (WiFi.status() == WL_CONNECTED) {
    staConnecting = false;
    staDiagMsg = "Terhubung (" + WiFi.localIP().toString() + ")";
    return;
  }
  // Hentikan scan STA setelah 20 detik agar radio kembali stabil memancarkan AP Atamagri-Greenhouse
  if (millis() - staConnectStartMs >= STA_CONNECT_TIMEOUT_MS) {
    staConnecting = false;
    WiFi.disconnect(false);
    if (staDiagMsg.startsWith("Menghubungkan")) {
      staDiagMsg = "Timeout konek ke " + cfg.staSsid;
    }
    Serial.println("[STA] Timeout koneksi '" + cfg.staSsid + "', menghentikan scan agar AP tetap stabil.");
  }
}

// --- SIM7600G-H MODEM MANAGEMENT ---
void powerOnSim7600() {
  Serial.println("[SIM7600] Pulse PWRKEY (GPIO " + String(SIM_PWRKEY) + ")...");
  pinMode(SIM_PWRKEY, OUTPUT);
  digitalWrite(SIM_PWRKEY, LOW);
  delay(100);
  digitalWrite(SIM_PWRKEY, HIGH);
  delay(1200);
  digitalWrite(SIM_PWRKEY, LOW);
  // SIM7600 butuh ~6-8 detik dari kondisi mati untuk siap merespons AT
  delay(5000);
}

bool serialAtStarted = false;

bool tryAtOnPins(int rxPin, int txPin, long baud, int tries) {
  if (serialAtStarted) {
    SerialAT.end();
    delay(50);
  }
  SerialAT.begin(baud, SERIAL_8N1, rxPin, txPin);
  serialAtStarted = true;
  delay(250);
  while (SerialAT.available()) SerialAT.read();

  for (int t = 0; t < tries; t++) {
    SerialAT.print("AT\r\n");
    unsigned long start = millis();
    String rx = "";
    while (millis() - start < 500) {
      while (SerialAT.available()) {
        char c = SerialAT.read();
        if (rx.length() < 120) rx += c;
      }
      if (rx.indexOf("OK") >= 0) {
        simActiveRx = rxPin;
        simActiveTx = txPin;
        simDetectedBaud = baud;
        Serial.println("[SIM7600] AT OK! (RX=" + String(rxPin) + ", TX=" + String(txPin) + ", " + String(baud) + " bps)");
        return true;
      }
    }
    delay(100);
  }
  return false;
}

bool probeSimBaudrate() {
  // 1. Utama: pin PCB Atamagri (RX=16, TX=17) @ 115200 lalu 9600
  if (tryAtOnPins(SIM_RX, SIM_TX, 115200, 5)) return true;
  if (tryAtOnPins(SIM_RX, SIM_TX, 9600, 2)) return true;
  // 2. Jika TX/RX tertukar di 16/17
  if (tryAtOnPins(SIM_TX, SIM_RX, 115200, 2)) {
    Serial.println("[SIM7600] Info: pin TX/RX 16-17 terbalik, otomatis disesuaikan.");
    return true;
  }
  // 3. Fallback pin panduan IoT Bhai (RX=27, TX=26) jika kabel dipindah ke sana
  if (tryAtOnPins(27, 26, 115200, 2)) {
    Serial.println("[SIM7600] Info: terdeteksi di pin RX=27, TX=26.");
    return true;
  }
  // Kembalikan ke default 16/17 @ 115200
  if (serialAtStarted) SerialAT.end();
  SerialAT.begin(SIM_BAUD, SERIAL_8N1, SIM_RX, SIM_TX);
  serialAtStarted = true;
  return false;
}

// Forward declaration for raw AT helper
String sendRawAT(const char* cmd, unsigned long timeoutMs = 1500);

// Baca tegangan suplai VBAT modem SIM7600G-H via AT+CBC (format: "+CBC: 3.925V" atau "+CBC: 0,100,4150")
bool readSim7600Vbat() {
  if (!simModemReady) {
    simVbatValid = false;
    return false;
  }
  String resp = sendRawAT("AT+CBC", 1000);
  int idx = resp.indexOf("+CBC:");
  if (idx < 0) return false;

  String line = resp.substring(idx + 5);
  int nl = line.indexOf('\n');
  if (nl >= 0) line = line.substring(0, nl);
  line.replace("\r", "");
  line.trim();

  float v = 0.0f;
  int lastComma = line.lastIndexOf(',');
  if (lastComma >= 0) {
    String mvStr = line.substring(lastComma + 1);
    mvStr.trim();
    v = mvStr.toFloat();
    if (v > 100.0f) v /= 1000.0f; // mV -> V
  } else {
    line.replace("V", "");
    line.replace("v", "");
    line.trim();
    v = line.toFloat();
    if (v > 100.0f) v /= 1000.0f;
  }

  if (v >= 2.5f && v <= 6.0f) {
    simVbatV = round(v * 100.0f) / 100.0f;
    simVbatValid = true;
    return true;
  }
  return false;
}

// Baca tegangan rel internal 3.3V ESP32 via ROM PHY VDD33 (tanpa komponen eksternal)
bool readEsp32InternalVdd(float &outV) {
  if (WiFi.getMode() == WIFI_OFF) return false;
  long sum = 0;
  int validCount = 0;
  for (int i = 0; i < 8; i++) {
    int raw = rom_phy_get_vdd33();
    if (raw >= 2400 && raw <= 9000) {
      sum += raw;
      validCount++;
    }
    delayMicroseconds(120);
  }
  if (validCount == 0) return false;

  int rawAvg = (int)(sum / validCount);
  lastVdd33Raw = rawAvg;

  float v = 0.0f;
  if (rawAvg >= 4500 && rawAvg <= 7800) {
    // Skala Q11 ROM PHY ESP32-D0WD-V3 (1/2048 V -> raw ~6832 ~= 3.34V)
    v = (float)rawAvg / 2048.0f;
  } else if (rawAvg >= 2400 && rawAvg <= 3700) {
    // Revisi silikon/SDK yang mengembalikan langsung dalam mV
    v = (float)rawAvg / 1000.0f;
  } else {
    return false;
  }

  v = constrain(v, 2.40f, 3.65f);
  if (espVddEmaV <= 0.1f) {
    espVddEmaV = v;
  } else {
    // Smoothing ringan untuk meredam ripple saat burst TX WiFi
    espVddEmaV = (0.30f * v) + (0.70f * espVddEmaV);
  }
  outV = round(espVddEmaV * 100.0f) / 100.0f;
  return true;
}

// Estimasi arus konsumsi sistem ESP32 (mA) berdasarkan subsistem aktif saat tanpa INA219
float estimateEsp32CurrentMa() {
  float estMa = 120.0f; // ESP32 @ 240MHz + WiFi SoftAP aktif (WiFi.setSleep(false))
  if (WiFi.status() == WL_CONNECTED) estMa += 25.0f;
  else if (staConnecting) estMa += 35.0f;
  estMa += (float)WiFi.softAPgetStationNum() * 6.0f;
  if (lcdOk) estMa += 25.0f;   // Backlight & controller LCD 20x4 I2C
  estMa += 12.0f;              // DHT22 + RTC DS3231 + BH1750 + 3x Soil Moisture
  if (relayState) estMa += 70.0f; // Kumparan relay 5V aktif
  if (simGprsConnected) estMa += 130.0f;
  else if (simModemReady) estMa += 45.0f;
  return round(estMa * 10.0f) / 10.0f;
}

void refreshSimStatus() {
  if (!simModemReady) {
    simGprsConnected = false;
    simSignalCsq = 99;
    simVbatValid = false;
    return;
  }
  simSignalCsq = modem.getSignalQuality();
  simGprsConnected = modem.isGprsConnected();
  readSim7600Vbat();
  if (simGprsConnected && simOperator.length() == 0) {
    simOperator = modem.getOperator();
  }
  if (simGprsConnected && simLocalIp.length() == 0) {
    simLocalIp = modem.getLocalIP();
  }
  if (simGprsConnected) {
    simDiagMsg = "4G Terhubung (" + (simOperator.length() ? simOperator : "OK") + ", CSQ " + String(simSignalCsq) + ")";
  }
}

// Helper: kirim perintah AT dan kembalikan respons singkat
String sendRawAT(const char* cmd, unsigned long timeoutMs) {
  while (SerialAT.available()) SerialAT.read();
  SerialAT.print(cmd);
  SerialAT.print("\r\n");
  unsigned long start = millis();
  String resp = "";
  while (millis() - start < timeoutMs) {
    while (SerialAT.available()) {
      resp += (char)SerialAT.read();
    }
    if (resp.indexOf("\r\nOK\r\n") >= 0 || resp.indexOf("ERROR") >= 0) break;
    delay(10);
  }
  resp.trim();
  return resp;
}

bool isRegisteredOnAnyTech() {
  // Cek 4G LTE (+CEREG), 2G/3G (+CGREG), CS (+CREG), dan status cell (+CPSI)
  const char* cmds[] = {"AT+CEREG?", "AT+CGREG?", "AT+CREG?"};
  for (int i = 0; i < 3; i++) {
    String r = sendRawAT(cmds[i], 800);
    if (r.indexOf(",1") >= 0 || r.indexOf(",5") >= 0) {
      return true;
    }
  }
  String cpsi = sendRawAT("AT+CPSI?", 800);
  if (cpsi.indexOf("LTE,Online") >= 0 || cpsi.indexOf("WCDMA,Online") >= 0 || cpsi.indexOf("GSM,Online") >= 0) {
    return true;
  }
  return false;
}

bool initAndConnectSim7600(bool doPowerPulse) {
  lastSimRetryMs = millis();
  if (cfg.netMode == "wifi") {
    simDiagMsg = "Nonaktif (Mode WiFi Saja)";
    return false;
  }

  // Cek dulu apakah modem sudah menyala (jangan mematikan modem yang sudah ON!)
  Serial.println("[SIM7600] Mengecek komunikasi UART (RX=" + String(SIM_RX) + ", TX=" + String(SIM_TX) + ")...");
  bool atOk = probeSimBaudrate();

  if (!atOk && doPowerPulse) {
    powerOnSim7600();
    atOk = probeSimBaudrate();
  }

  if (!atOk) {
    simModemReady = false;
    simGprsConnected = false;
    simVbatValid = false;
    simCardState = "NO_MODEM";
    simDiagMsg = "Tidak ada respons AT (cek daya 5V 2A, TX/RX silang, & LED PWR/NET)";
    Serial.println("[SIM7600] " + simDiagMsg);
    return false;
  }

  modem.init();
  simModemReady = true;
  readSim7600Vbat();
  String info = modem.getModemInfo();
  Serial.println("[SIM7600] Modem Info: " + info);

  // Aktifkan pesan error detail & cek kondisi radio
  sendRawAT("AT+CMEE=2", 1000);
  String cfun = sendRawAT("AT+CFUN?", 1000);
  if (cfun.indexOf("+CFUN: 1") < 0) {
    Serial.println("[SIM7600] CFUN bukan 1 (" + cfun + "), set AT+CFUN=1...");
    Serial.println("[SIM7600] AT+CFUN=1 -> " + sendRawAT("AT+CFUN=1", 4000));
  }
  sendRawAT("AT+CNMP=2", 1000);
  String pdpCmd = "AT+CGDCONT=1,\"IP\",\"" + cfg.simApn + "\"";
  sendRawAT(pdpCmd.c_str(), 1000);

  String copsCheck = sendRawAT("AT+COPS?", 1000);
  if (copsCheck.indexOf("+COPS: 2") >= 0) {
    Serial.println("[SIM7600] Mode +COPS: 2 terdeteksi, kirim AT+COPS=0...");
    String copsRes = sendRawAT("AT+COPS=0", 15000);
    copsRes.replace("\r\n", " ");
    Serial.println("[SIM7600] AT+COPS=0 -> " + copsRes);
  }

  // Cek status kartu SIM (CPIN)
  SimStatus simSt = modem.getSimStatus();
  if (simSt == SIM_READY) {
    simCardState = "READY";
    Serial.println("[SIM7600] Kartu SIM: READY");
  } else if (simSt == SIM_LOCKED) {
    simCardState = "PIN_LOCKED";
    simDiagMsg = "Kartu SIM terkunci PIN (matikan PIN SIM lewat HP)";
    Serial.println("[SIM7600] " + simDiagMsg);
    return false;
  } else {
    simCardState = "MISSING";
    simDiagMsg = "Kartu SIM tidak terbaca (cek posisi slot SIM & restart modem)";
    Serial.println("[SIM7600] " + simDiagMsg);
    return false;
  }

  simSignalCsq = modem.getSignalQuality();
  Serial.println("[SIM7600] Menunggu registrasi jaringan 4G/3G/2G (CSQ awal=" + String(simSignalCsq) + ")...");

  bool regOk = false;
  unsigned long regStart = millis();
  while (millis() - regStart < 20000L) {
    if (isRegisteredOnAnyTech()) {
      regOk = true;
      break;
    }
    delay(1000);
  }

  // Log status detail untuk diagnostik
  String cereg = sendRawAT("AT+CEREG?", 800);
  String cgreg = sendRawAT("AT+CGREG?", 800);
  String creg  = sendRawAT("AT+CREG?", 800);
  String cops  = sendRawAT("AT+COPS?", 1000);
  String cpsi  = sendRawAT("AT+CPSI?", 1000);
  String ceer  = sendRawAT("AT+CEER", 1000);
  cereg.replace("\r\n", " "); cgreg.replace("\r\n", " "); creg.replace("\r\n", " ");
  cops.replace("\r\n", " "); cpsi.replace("\r\n", " "); ceer.replace("\r\n", " ");
  Serial.println("[SIM7600] " + cereg + " | " + cgreg + " | " + creg);
  Serial.println("[SIM7600] " + cops + " | " + cpsi);
  Serial.println("[SIM7600] CEER: " + ceer);

  if (!regOk) {
    simGprsConnected = false;
    simSignalCsq = modem.getSignalQuality();
    simDiagMsg = "Belum terdaftar jaringan (CSQ=" + String(simSignalCsq) + ", cek registrasi/kuota SIM)";
    Serial.println("[SIM7600] " + simDiagMsg);
    return false;
  }

  simOperator = modem.getOperator();
  simSignalCsq = modem.getSignalQuality();
  Serial.println("[SIM7600] Terdaftar di: " + simOperator + " (CSQ=" + String(simSignalCsq) + ")");

  Serial.println("[SIM7600] Menghubungkan 4G/GPRS (APN: " + cfg.simApn + ")...");
  if (!modem.gprsConnect(cfg.simApn.c_str(), cfg.simUser.c_str(), cfg.simPass.c_str())) {
    simGprsConnected = false;
    simDiagMsg = "Gagal data 4G dengan APN '" + cfg.simApn + "' (cek pilihan operator & kuota)";
    Serial.println("[SIM7600] " + simDiagMsg);
    return false;
  }

  simGprsConnected = true;
  simLocalIp = modem.getLocalIP();
  readSim7600Vbat();
  simDiagMsg = "4G Terhubung (" + simOperator + ", IP " + simLocalIp + ")";
  Serial.println("[SIM7600] " + simDiagMsg);
  return true;
}

// --- REMOTE CLOUD CONFIG SYNC ---
void updateLcdDisplay();
void readSensors();

void applyRemoteCloudConfig(JsonObject remoteCfg) {
  if (remoteCfg.isNull()) return;
  if (remoteCfg.containsKey("fetch_now_seq")) {
    unsigned long seq = remoteCfg["fetch_now_seq"].as<unsigned long>();
    if (!fetchSeqInitialized || seq > lastFetchNowSeq) {
      lastFetchNowSeq = seq;
      fetchSeqInitialized = true;
    }
  }
  int newVer = remoteCfg["version"] | cfg.configVersion;
  bool prevRelay = relayState;

  if (newVer == cfg.configVersion) {
    // Tetap pastikan status relay sinkron saat mode manual dari web
    if (cfg.pumpMode == "manual" && remoteCfg.containsKey("pump_on")) {
      bool wantOn = remoteCfg["pump_on"].as<bool>();
      if (relayState != wantOn) {
        cfg.cloudPumpOn = wantOn;
        setRelayOutput(wantOn);
        saveConfig();
        updateLcdDisplay();
        Serial.println("[PUMP] Sinkronisasi ulang manual -> " + String(wantOn ? "ON" : "OFF"));
      }
    }
    return;
  }

  int nDry1 = remoteCfg.containsKey("dry_1") ? constrain(remoteCfg["dry_1"].as<int>(), 0, 4095) : cfg.dry1;
  int nWet1 = remoteCfg.containsKey("wet_1") ? constrain(remoteCfg["wet_1"].as<int>(), 0, 4095) : cfg.wet1;
  if (abs(nDry1 - nWet1) >= 50) { cfg.dry1 = nDry1; cfg.wet1 = nWet1; }

  int nDry2 = remoteCfg.containsKey("dry_2") ? constrain(remoteCfg["dry_2"].as<int>(), 0, 4095) : cfg.dry2;
  int nWet2 = remoteCfg.containsKey("wet_2") ? constrain(remoteCfg["wet_2"].as<int>(), 0, 4095) : cfg.wet2;
  if (abs(nDry2 - nWet2) >= 50) { cfg.dry2 = nDry2; cfg.wet2 = nWet2; }

  int nDry3 = remoteCfg.containsKey("dry_3") ? constrain(remoteCfg["dry_3"].as<int>(), 0, 4095) : cfg.dry3;
  int nWet3 = remoteCfg.containsKey("wet_3") ? constrain(remoteCfg["wet_3"].as<int>(), 0, 4095) : cfg.wet3;
  if (abs(nDry3 - nWet3) >= 50) { cfg.dry3 = nDry3; cfg.wet3 = nWet3; }
  if (remoteCfg.containsKey("send_interval_ms")) {
    unsigned long iv = remoteCfg["send_interval_ms"].as<unsigned long>();
    if (iv >= 5000UL && iv <= 3600000UL) cfg.cloudIntervalMs = iv;
  }
  if (remoteCfg.containsKey("soil_dry_min")) cfg.soilDryMin = constrain(remoteCfg["soil_dry_min"].as<int>(), 0, 100);
  if (remoteCfg.containsKey("soil_wet_max")) cfg.soilWetMax = constrain(remoteCfg["soil_wet_max"].as<int>(), 0, 100);
  if (remoteCfg.containsKey("temp_max")) cfg.tempMax = constrain(remoteCfg["temp_max"].as<int>(), 0, 80);
  if (remoteCfg.containsKey("humidity_max")) cfg.humMax = constrain(remoteCfg["humidity_max"].as<int>(), 0, 100);

  // Perintah pompa dari web: mode "manual" (petani), "ai" (decision making AI), atau "local"
  if (remoteCfg.containsKey("pump_mode")) {
    String pm = remoteCfg["pump_mode"].as<String>();
    if (pm == "manual" || pm == "ai") {
      cfg.pumpMode = pm;
      cfg.relayAuto = false;
      cfg.cloudPumpOn = remoteCfg["pump_on"] | false;
      setRelayOutput(cfg.cloudPumpOn);
      Serial.println("[PUMP] Cloud " + pm + " -> " + String(cfg.cloudPumpOn ? "ON" : "OFF"));
    } else if (pm == "local") {
      cfg.pumpMode = "local";
      Serial.println("[PUMP] Mode dikembalikan ke lokal (alat)");
    }
  }
  cfg.configVersion = newVer;
  saveConfig();
  Serial.println("[CLOUD] Remote config v" + String(cfg.configVersion) + " diterapkan & disimpan ke Flash!");

  if (relayState != prevRelay) {
    updateLcdDisplay();
    // Percepat laporan konfirmasi status relay baru ke web (~2 detik)
    if (cfg.cloudIntervalMs > 2000) {
      lastCloudSendMs = millis() - (cfg.cloudIntervalMs - 2000);
    }
  }
}

// --- BUILD TELEMETRY JSON (Matches /api/iot/sensor-data) ---
String buildTelemetryPayload(const char* transportName) {
  StaticJsonDocument<1536> doc;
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
  if (latest.luxValid) {
    doc["light_lux"] = latest.lux;
  }
  if (latest.powerValid) {
    doc["sol_voltage_V"] = latest.busVoltageV;
    doc["sol_current_mA"] = latest.currentMa;
    doc["sol_power_W"] = latest.powerW;
    doc["power_source"] = getPowerSourceName(latest.powerSource);
    doc["ina_valid"] = latest.inaValid;
    doc["ina_reversed"] = latest.inaReversed;
    doc["solar_energy_wh"] = round(totalEnergyWh * 1000.0f) / 1000.0f;
  }
  doc["load_voltage_V"] = latest.loadVoltageV;
  doc["load_current_mA"] = latest.loadCurrentMa;
  doc["load_power_W"] = latest.loadPowerW;
  doc["load_source"] = getPowerSourceName(latest.loadSource);
  doc["load_energy_wh"] = round(totalLoadEnergyWh * 1000.0f) / 1000.0f;
  doc["net_power_W"] = latest.netPowerW;
  doc["backup_ratio_pct"] = latest.backupRatioPct;
  doc["backup_status"] = getBackupStatusCode(latest.inaValid, latest.powerW, latest.loadPowerW);
  if (latest.espVddValid) {
    doc["esp_vdd_V"] = latest.espVddV;
  }
  if (latest.simVbatValid) {
    doc["sim_vbat_V"] = latest.simVbatV;
  }
  doc["relay_on"] = latest.relayOn;
  doc["net_mode"] = transportName;
  if (simModemReady && simSignalCsq != 99) {
    doc["sim_csq"] = simSignalCsq;
  }
  if (simOperator.length() > 0) {
    doc["sim_operator"] = simOperator;
  }

  String body;
  serializeJson(doc, body);
  return body;
}

// --- URL PARSER & CHUNKED DECODER FOR SIM7600 HTTPS ---
struct ParsedUrl {
  bool valid;
  bool isHttps;
  String host;
  uint16_t port;
  String path;
};

ParsedUrl parseHttpUrl(const String& url) {
  ParsedUrl u = {false, false, "", 80, "/"};
  String rest = url;
  rest.trim();

  if (rest.startsWith("https://")) {
    u.isHttps = true;
    u.port = 443;
    rest = rest.substring(8);
  } else if (rest.startsWith("http://")) {
    u.isHttps = false;
    u.port = 80;
    rest = rest.substring(7);
  } else {
    return u;
  }

  int slashIdx = rest.indexOf('/');
  String hostPort = (slashIdx >= 0) ? rest.substring(0, slashIdx) : rest;
  u.path = (slashIdx >= 0) ? rest.substring(slashIdx) : "/";

  int colonIdx = hostPort.indexOf(':');
  if (colonIdx >= 0) {
    u.host = hostPort.substring(0, colonIdx);
    u.port = hostPort.substring(colonIdx + 1).toInt();
  } else {
    u.host = hostPort;
  }

  u.valid = (u.host.length() > 0 && u.port > 0);
  return u;
}

String decodeChunkedBody(const String& raw) {
  String out;
  int pos = 0;
  int len = raw.length();
  while (pos < len) {
    int lineEnd = raw.indexOf("\r\n", pos);
    if (lineEnd < 0) break;
    String sizeStr = raw.substring(pos, lineEnd);
    int semi = sizeStr.indexOf(';');
    if (semi >= 0) sizeStr = sizeStr.substring(0, semi);
    sizeStr.trim();
    long chunkSize = strtol(sizeStr.c_str(), nullptr, 16);
    if (chunkSize <= 0) break;
    pos = lineEnd + 2;
    if (pos + chunkSize > len) {
      out += raw.substring(pos);
      break;
    }
    out += raw.substring(pos, pos + chunkSize);
    pos += chunkSize + 2; // skip trailing \r\n
  }
  return out;
}

bool sendToCloudViaSim(const String& body) {
  if (!simModemReady || !modem.isGprsConnected()) {
    simGprsConnected = false;
    lastCloudHttpCode = -10;
    lastCloudMsg = "SIM7600 GPRS belum terhubung";
    return false;
  }

  String targetUrl = cfg.cloudUrl;
  for (int hop = 0; hop < 3; hop++) {
    ParsedUrl u = parseHttpUrl(targetUrl);
    if (!u.valid) {
      lastCloudHttpCode = -11;
      lastCloudMsg = "URL Cloud tidak valid";
      return false;
    }

    sslClient.stop();
    sslClient.setInsecure();
    sslClient.setBufferSizes(4096, 1024);
    sslClient.setClient(&gsmClient, u.isHttps);

    Serial.println("[SIM7600] Menghubungi " + u.host + ":" + String(u.port) + u.path);
    if (!sslClient.connect(u.host.c_str(), u.port)) {
      lastCloudHttpCode = -12;
      lastCloudMsg = "SIM7600 gagal konek TLS/TCP";
      Serial.println("[SIM7600] Koneksi gagal ke " + u.host);
      sslClient.stop();
      return false;
    }

    String req;
    req.reserve(body.length() + 280);
    req += "POST " + u.path + " HTTP/1.1\r\n";
    req += "Host: " + u.host + "\r\n";
    req += "User-Agent: Atamagri-ESP32-SIM7600/1.0\r\n";
    req += "Content-Type: application/json\r\n";
    req += "Accept: application/json\r\n";
    req += "Accept-Encoding: identity\r\n";
    req += "Connection: close\r\n";
    req += "Content-Length: " + String(body.length()) + "\r\n\r\n";
    req += body;

    sslClient.print(req);

    // Baca respons HTTP dengan timeout 12 detik
    unsigned long startMs = millis();
    String rawResp;
    rawResp.reserve(1024);
    while (millis() - startMs < 12000) {
      while (sslClient.available()) {
        char c = sslClient.read();
        if (rawResp.length() < 4096) rawResp += c;
        startMs = millis(); // reset idle timeout saat data masuk
      }
      if (!sslClient.connected() && !sslClient.available()) break;
      delay(10);
    }
    sslClient.stop();

    int statusEnd = rawResp.indexOf("\r\n");
    if (statusEnd < 0) {
      lastCloudHttpCode = -13;
      lastCloudMsg = "SIM7600 timeout respons";
      return false;
    }

    String statusLine = rawResp.substring(0, statusEnd);
    int sp1 = statusLine.indexOf(' ');
    int httpCode = (sp1 > 0) ? statusLine.substring(sp1 + 1).toInt() : -14;
    lastCloudHttpCode = httpCode;

    int hdrEnd = rawResp.indexOf("\r\n\r\n");
    String headers = (hdrEnd > 0) ? rawResp.substring(statusEnd + 2, hdrEnd) : "";
    String respBody = (hdrEnd > 0) ? rawResp.substring(hdrEnd + 4) : "";

    // Tangani redirect (301/302/307/308)
    if (httpCode == 301 || httpCode == 302 || httpCode == 307 || httpCode == 308) {
      String lowerHdr = headers;
      lowerHdr.toLowerCase();
      int locPos = lowerHdr.indexOf("location:");
      if (locPos >= 0) {
        int locEnd = headers.indexOf("\r\n", locPos);
        String newLoc = (locEnd > 0)
                            ? headers.substring(locPos + 9, locEnd)
                            : headers.substring(locPos + 9);
        newLoc.trim();
        if (newLoc.startsWith("/")) {
          newLoc = String(u.isHttps ? "https://" : "http://") + u.host + newLoc;
        }
        Serial.println("[SIM7600] Redirect " + String(httpCode) + " -> " + newLoc);
        targetUrl = newLoc;
        continue;
      }
    }

    String lowerHdr = headers;
    lowerHdr.toLowerCase();
    if (lowerHdr.indexOf("transfer-encoding: chunked") >= 0) {
      respBody = decodeChunkedBody(respBody);
    }
    respBody.trim();

    if (httpCode == 200) {
      lastCloudTransport = "SIM7600 4G";
      lastCloudMsg = "Terkirim via SIM7600 (HTTP 200)";
      Serial.println("[CLOUD/SIM] OK: " + respBody);
      StaticJsonDocument<1536> respDoc;
      DeserializationError err = deserializeJson(respDoc, respBody);
      if (err) {
        Serial.println("[CLOUD/SIM] Gagal parse JSON respons: " + String(err.c_str()));
      } else if (respDoc.containsKey("config")) {
        applyRemoteCloudConfig(respDoc["config"].as<JsonObject>());
      }
      return true;
    } else {
      lastCloudMsg = "SIM7600 Gagal (HTTP " + String(httpCode) + ")";
      Serial.println("[CLOUD/SIM] Error HTTP " + String(httpCode) + ": " + respBody);
      return false;
    }
  }

  lastCloudHttpCode = -15;
  lastCloudMsg = "SIM7600 terlalu banyak redirect";
  return false;
}

bool sendToCloudViaWiFi(const String& body) {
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

  int code = http.POST(body);
  lastCloudHttpCode = code;

  if (code == 200) {
    String resp = http.getString();
    lastCloudTransport = "WiFi STA";
    lastCloudMsg = "Terkirim via WiFi (HTTP 200)";
    Serial.println("[CLOUD/WIFI] OK: " + resp);

    StaticJsonDocument<1536> respDoc;
    DeserializationError err = deserializeJson(respDoc, resp);
    if (err) {
      Serial.println("[CLOUD/WIFI] Gagal parse JSON respons: " + String(err.c_str()));
    } else if (respDoc.containsKey("config")) {
      applyRemoteCloudConfig(respDoc["config"].as<JsonObject>());
    }
    http.end();
    return true;
  } else {
    lastCloudMsg = "WiFi Gagal (HTTP " + String(code) + ")";
    Serial.println("[CLOUD/WIFI] Error HTTP " + String(code) + ": " + http.errorToString(code));
    http.end();
    return false;
  }
}

bool sendToCloud() {
  if (!cfg.cloudEnabled || cfg.cloudUrl.length() == 0) {
    lastCloudMsg = "Cloud sync nonaktif";
    return false;
  }

  bool wifiReady = (WiFi.status() == WL_CONNECTED);
  bool simReady = simModemReady && simGprsConnected;

  if (cfg.netMode == "sim") {
    if (!simReady) {
      lastCloudHttpCode = -10;
      lastCloudMsg = "Mode SIM: GPRS belum terhubung";
      return false;
    }
    return sendToCloudViaSim(buildTelemetryPayload("sim7600"));
  }

  if (cfg.netMode == "wifi") {
    if (!wifiReady) {
      lastCloudHttpCode = -1;
      lastCloudMsg = "Mode WiFi: STA belum terhubung";
      return false;
    }
    return sendToCloudViaWiFi(buildTelemetryPayload("wifi"));
  }

  // Mode "auto": prioritaskan SIM7600 jika GPRS aktif, atau WiFi STA jika tersedia
  if (wifiReady) {
    if (sendToCloudViaWiFi(buildTelemetryPayload("wifi"))) return true;
  }
  if (simReady) {
    return sendToCloudViaSim(buildTelemetryPayload("sim7600"));
  }

  lastCloudHttpCode = -1;
  lastCloudMsg = "Offline (WiFi & SIM7600 belum terhubung)";
  return false;
}

String buildCommandPollUrl() {
  String base = cfg.cloudUrl;
  int idx = base.indexOf("/api/iot/sensor-data");
  if (idx >= 0) {
    base = base.substring(0, idx);
  } else {
    int schemeEnd = base.indexOf("://");
    int pathStart = (schemeEnd >= 0) ? base.indexOf('/', schemeEnd + 3) : -1;
    if (pathStart >= 0) base = base.substring(0, pathStart);
  }
  return base + "/api/gh/fetch-now?device_id=" + cfg.deviceId;
}

bool fetchCommandJsonViaSim(const String& url, String& outBody) {
  if (!simModemReady || !modem.isGprsConnected()) return false;
  ParsedUrl u = parseHttpUrl(url);
  if (!u.valid) return false;

  sslClient.stop();
  sslClient.setInsecure();
  sslClient.setBufferSizes(2048, 512);
  sslClient.setClient(&gsmClient, u.isHttps);
  if (!sslClient.connect(u.host.c_str(), u.port)) {
    sslClient.stop();
    return false;
  }

  String req;
  req.reserve(256);
  req += "GET " + u.path + " HTTP/1.1\r\n";
  req += "Host: " + u.host + "\r\n";
  req += "User-Agent: Atamagri-ESP32-SIM7600/1.0\r\n";
  req += "Accept: application/json\r\n";
  req += "Accept-Encoding: identity\r\n";
  req += "Connection: close\r\n\r\n";
  sslClient.print(req);

  unsigned long startMs = millis();
  String rawResp;
  rawResp.reserve(512);
  while (millis() - startMs < 5000) {
    while (sslClient.available()) {
      char c = sslClient.read();
      if (rawResp.length() < 2048) rawResp += c;
      startMs = millis();
    }
    if (!sslClient.connected() && !sslClient.available()) break;
    delay(10);
  }
  sslClient.stop();

  int statusEnd = rawResp.indexOf("\r\n");
  if (statusEnd < 0) return false;
  String statusLine = rawResp.substring(0, statusEnd);
  int sp1 = statusLine.indexOf(' ');
  int httpCode = (sp1 > 0) ? statusLine.substring(sp1 + 1).toInt() : -1;
  if (httpCode != 200) return false;

  int hdrEnd = rawResp.indexOf("\r\n\r\n");
  if (hdrEnd < 0) return false;
  String headers = rawResp.substring(statusEnd + 2, hdrEnd);
  String body = rawResp.substring(hdrEnd + 4);
  String lowerHdr = headers;
  lowerHdr.toLowerCase();
  if (lowerHdr.indexOf("transfer-encoding: chunked") >= 0) {
    body = decodeChunkedBody(body);
  }
  body.trim();
  outBody = body;
  return outBody.length() > 0;
}

// Polling ringan perintah dari website ("Ambil Data Sekarang" / perubahan config saat interval lama)
void pollCloudCommand() {
  if (!cfg.cloudEnabled || cfg.cloudUrl.length() == 0) return;

  bool wifiReady = (WiFi.status() == WL_CONNECTED) && (cfg.netMode != "sim");
  bool simReady = simModemReady && simGprsConnected && (cfg.netMode != "wifi");
  String cmdUrl = buildCommandPollUrl();
  String body = "";

  if (wifiReady) {
    HTTPClient http;
    WiFiClientSecure secureClient;
    if (cmdUrl.startsWith("https://")) {
      secureClient.setInsecure();
      http.begin(secureClient, cmdUrl);
    } else {
      http.begin(cmdUrl);
    }
    http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
    http.setTimeout(3000);
    int code = http.GET();
    if (code == 200) {
      body = http.getString();
    }
    http.end();
  } else if (simReady && cfg.cloudIntervalMs > 15000UL) {
    fetchCommandJsonViaSim(cmdUrl, body);
  } else {
    return;
  }

  if (body.length() == 0) return;

  StaticJsonDocument<384> doc;
  if (deserializeJson(doc, body)) return;
  if (!doc["success"].as<bool>()) return;

  bool needImmediateUpload = false;

  if (doc.containsKey("fetch_now_seq")) {
    unsigned long seq = doc["fetch_now_seq"].as<unsigned long>();
    if (!fetchSeqInitialized) {
      lastFetchNowSeq = seq;
      fetchSeqInitialized = true;
    } else if (seq > lastFetchNowSeq) {
      lastFetchNowSeq = seq;
      needImmediateUpload = true;
      Serial.println("[CMD] Perintah 'Ambil Data Sekarang' diterima (seq=" + String(seq) + ")");
    }
  }

  if (doc.containsKey("version")) {
    int remoteVer = doc["version"].as<int>();
    if (remoteVer != cfg.configVersion) {
      needImmediateUpload = true;
      Serial.println("[CMD] Konfigurasi baru terdeteksi (v" + String(remoteVer) + "), sinkronisasi segera...");
    }
  }

  if (needImmediateUpload) {
    readSensors();
    updateLcdDisplay();
    lastCloudSendMs = millis();
    sendToCloud();
  }
}

// --- SENSOR READING & RELAY CONTROL ---
void readSensors() {
  int adc1 = readSoilAdcAvg(PIN_SOIL_1);
  int adc2 = readSoilAdcAvg(PIN_SOIL_2);
  int adc3 = readSoilAdcAvg(PIN_SOIL_3);

  int s1 = convertAdcToPercent(adc1, cfg.dry1, cfg.wet1);
  int s2 = convertAdcToPercent(adc2, cfg.dry2, cfg.wet2);
  int s3 = convertAdcToPercent(adc3, cfg.dry3, cfg.wet3);
  float avg = round(((s1 + s2 + s3) / 3.0f) * 10.0f) / 10.0f;

  // Baca DHT22 dengan auto-deteksi GPIO 18 & GPIO 4
  DHT* activeDht = (activeDhtPin == DHTPIN_ALT) ? &dht4 : &dht18;
  float t = activeDht->readTemperature();
  float h = activeDht->readHumidity();
  bool dOk = !(isnan(t) || isnan(h));

  if (!dOk) {
    dhtFailStreak++;
    // Jika pin aktif gagal, coba pin alternatif (GPIO 4 <-> GPIO 18)
    if (dhtFailStreak >= 2) {
      int altPin = (activeDhtPin == DHTPIN_PRIMARY) ? DHTPIN_ALT : DHTPIN_PRIMARY;
      DHT* altDht = (altPin == DHTPIN_ALT) ? &dht4 : &dht18;
      float tAlt = altDht->readTemperature();
      float hAlt = altDht->readHumidity();
      if (!(isnan(tAlt) || isnan(hAlt))) {
        activeDhtPin = altPin;
        t = tAlt;
        h = hAlt;
        dOk = true;
        dhtFailStreak = 0;
        Serial.println("[DHT22] Terdeteksi aktif di GPIO " + String(activeDhtPin) + "!");
      }
    }
  } else {
    dhtFailStreak = 0;
  }

  if (!dOk) {
    if (latest.dhtValid && dhtFailStreak <= 3) {
      // Tahan pembacaan valid terakhir saat 1-3x glitch DHT22 akibat interrupt WiFi
      t = latest.tempC;
      h = latest.humPct;
      dOk = true;
    } else {
      t = 0; h = 0;
    }
  } else {
    t = round(t * 10.0f) / 10.0f;
    h = round(h * 10.0f) / 10.0f;
  }

  float lux = 0.0f;
  bool lOk = false;
  if (!bh1750Ok) {
    // Coba deteksi ulang otomatis jika BH1750 baru saja dipasang di bus I2C
    static unsigned long lastBhRetryMs = 0;
    if (millis() - lastBhRetryMs >= 10000) {
      lastBhRetryMs = millis();
      initBH1750();
    }
  }
  if (bh1750Ok) {
    float rawLux = lightMeter.readLightLevel();
    if (!isnan(rawLux) && rawLux >= 0.0f) {
      lux = round(rawLux * 10.0f) / 10.0f;
      lOk = true;
      bhFailStreak = 0;
    } else {
      bhFailStreak++;
      if (latest.luxValid && bhFailStreak <= 2) {
        lux = latest.lux;
        lOk = true;
      } else {
        // Jika pembacaan gagal berulang (misal kabel sempat longgar), re-init pada siklus berikutnya
        bh1750Ok = false;
      }
    }
  }

  // Deteksi ulang INA219 berkala jika baru dipasang / sempat longgar di bus I2C
  if (!ina219Ok) {
    static unsigned long lastInaRetryMs = 0;
    if (millis() - lastInaRetryMs >= 8000) {
      lastInaRetryMs = millis();
      initINA219();
    }
  }

  float espVdd = 0.0f;
  bool espVddOk = readEsp32InternalVdd(espVdd);

  // 1) Selalu hitung konsumsi beban rangkaian (ESP32 + SIM7600 + LCD + Sensor + Relay)
  float loadV = 3.30f;
  uint8_t loadSrc = PWR_SRC_ESP32_EST;
  if (simVbatValid) {
    loadV = simVbatV;
    loadSrc = PWR_SRC_ESP32_SIM;
  } else if (espVddOk) {
    loadV = espVdd;
    loadSrc = PWR_SRC_ESP32_EST;
  }
  float loadMa = estimateEsp32CurrentMa();
  float loadW = round(((loadV * loadMa) / 1000.0f) * 100.0f) / 100.0f;

  // 2) Baca daya masuk Solar Panel nyata dari 1 modul INA219 (rata-rata 4 sampel agar stabil)
  float busV = 0.0f, currMa = 0.0f, pwrW = 0.0f;
  bool iOk = false;
  bool iRev = false;
  bool pOk = false;
  uint8_t pSrc = PWR_SRC_NONE;

  if (ina219Ok && activeIna != nullptr) {
    Wire.setClock(50000);
    if (!checkI2CAddress(ina219Addr)) {
      ina219Ok = false;
      activeIna = nullptr;
    } else {
      float sumV = 0.0f, sumI = 0.0f;
      int validSamples = 0;
      for (int s = 0; s < 4; s++) {
        float bv = activeIna->getBusVoltage_V();
        float sv = activeIna->getShuntVoltage_mV();
        float cm = activeIna->getCurrent_mA();
        if (!isnan(bv) && !isnan(sv) && !isnan(cm)) {
          float totalV = bv + (sv / 1000.0f);
          if (totalV < 0.0f) totalV = 0.0f;
          sumV += totalV;
          sumI += cm;
          validSamples++;
        }
        delay(2);
      }
      if (validSamples > 0) {
        busV = sumV / (float)validSamples;
        float rawCurr = sumI / (float)validSamples;
        if (fabs(rawCurr) < 1.0f) {
          rawCurr = 0.0f;
        } else if (rawCurr < -1.0f) {
          iRev = true;
          rawCurr = fabs(rawCurr);
        }
        busV = round(busV * 100.0f) / 100.0f;
        currMa = round(rawCurr * 10.0f) / 10.0f;
        pwrW = round(((busV * currMa) / 1000.0f) * 100.0f) / 100.0f;
        iOk = true;
        pOk = true;
        pSrc = PWR_SRC_INA219;
      } else {
        ina219Ok = false;
        activeIna = nullptr;
      }
    }
  }

  // Fallback jika INA219 terlepas: tetap laporkan daya rangkaian pada field utama agar kompatibel
  if (!iOk) {
    busV = loadV;
    currMa = loadMa;
    pwrW = loadW;
    pSrc = loadSrc;
    pOk = true;
  }

  // 3) Bandingkan Daya Solar (INA219) terhadap Daya Beban Rangkaian
  float netW = iOk ? round((pwrW - loadW) * 100.0f) / 100.0f : 0.0f;
  float ratioPct = (iOk && loadW > 0.001f) ? round((pwrW / loadW) * 1000.0f) / 10.0f : 0.0f;

  uint32_t unixTs = 0;
  time_t rawUtc = time(nullptr);
  if (rawUtc > 1600000000) {
    unixTs = (uint32_t)rawUtc;
  } else if (rtcOk) {
    unixTs = rtc.now().unixtime();
  }

  // Akumulasi energi (Wh) metode trapesium untuk Solar & Beban Rangkaian (maks celah 60 dtk)
  unsigned long nowEnergyMs = millis();
  if (pOk && lastEnergyMs > 0) {
    unsigned long dtMs = nowEnergyMs - lastEnergyMs;
    if (dtMs > 0 && dtMs <= 60000UL) {
      float dtH = (float)dtMs / 3600000.0f;
      if (iOk) {
        float prevSolW = latest.inaValid ? latest.powerW : pwrW;
        totalEnergyWh += ((prevSolW + pwrW) * 0.5f) * dtH;
      }
      float prevLoadW = (latest.loadPowerW > 0.0f) ? latest.loadPowerW : loadW;
      totalLoadEnergyWh += ((prevLoadW + loadW) * 0.5f) * dtH;
    }
  }
  if (pOk) lastEnergyMs = nowEnergyMs;

  // Kontrol otomatis relay dengan histeresis (jika mode auto aktif)
  if (cfg.relayAuto) {
    if (avg < cfg.soilDryMin && !relayState) {
      setRelayOutput(true);
      Serial.println("[RELAY] AUTO ON (Rata-rata tanah " + String(avg, 1) + "% < " + String(cfg.soilDryMin) + "%)");
    } else if (avg >= cfg.soilWetMax && relayState) {
      setRelayOutput(false);
      Serial.println("[RELAY] AUTO OFF (Rata-rata tanah " + String(avg, 1) + "% >= " + String(cfg.soilWetMax) + "%)");
    }
  }

  // Pengaman mode AI: jika tanah sudah basah, matikan pompa walau perintah cloud belum datang (mis. internet putus)
  if (cfg.pumpMode == "ai" && relayState && avg >= cfg.soilWetMax) {
    setRelayOutput(false);
    Serial.println("[PUMP] Pengaman AI: OFF (tanah " + String(avg, 1) + "% >= " + String(cfg.soilWetMax) + "%)");
  }

  latest.uptimeSec = millis() / 1000;
  latest.adc1 = adc1; latest.adc2 = adc2; latest.adc3 = adc3;
  latest.soil1 = s1;  latest.soil2 = s2;  latest.soil3 = s3;
  latest.soilAvg = avg;
  latest.tempC = t;
  latest.humPct = h;
  latest.dhtValid = dOk;
  latest.lux = lux;
  latest.luxValid = lOk;
  latest.busVoltageV = busV;
  latest.currentMa = currMa;
  latest.powerW = pwrW;
  latest.inaValid = iOk;
  latest.inaReversed = iRev;
  latest.powerValid = pOk;
  latest.powerSource = pSrc;
  latest.loadVoltageV = loadV;
  latest.loadCurrentMa = loadMa;
  latest.loadPowerW = loadW;
  latest.loadSource = loadSrc;
  latest.netPowerW = netW;
  latest.backupRatioPct = ratioPct;
  latest.espVddV = espVdd;
  latest.espVddValid = espVddOk;
  latest.simVbatV = simVbatV;
  latest.simVbatValid = simVbatValid;
  latest.relayOn = relayState;
  latest.rtcUnix = unixTs;

  historyBuf[historyHead] = latest;
  historyHead = (historyHead + 1) % HISTORY_SIZE;
  if (historyCount < HISTORY_SIZE) historyCount++;

  // Serial Monitor Log
  Serial.println("-------------------------------------------------");
  Serial.println("Waktu  : " + getFormattedClock());
  Serial.print("Tanah  : S1="); Serial.print(s1); Serial.print("% ("); Serial.print(adc1); Serial.print(") ");
  Serial.print("S2="); Serial.print(s2); Serial.print("% ("); Serial.print(adc2); Serial.print(") ");
  Serial.print("S3="); Serial.print(s3); Serial.print("% ("); Serial.print(adc3); Serial.println(")");
  Serial.print("Udara  : "); Serial.print(t, 1); Serial.print(" C | Lembab: "); Serial.print(h, 1);
  Serial.println("% (DHT22 GPIO " + String(activeDhtPin) + (dOk ? " OK)" : " ERR)"));
  Serial.print("Cahaya : "); Serial.print(lux, 1); Serial.print(" lux | Daya [");
  Serial.print(getPowerSourceName(pSrc)); Serial.print("]: ");
  Serial.print(busV, 2); Serial.print("V @ "); Serial.print(iOk ? "" : "~");
  Serial.print(currMa, 1); Serial.print("mA ("); Serial.print(iOk ? "" : "~");
  Serial.print(pwrW, 2); Serial.print("W)");
  if (iOk) {
    Serial.print(" vs Beban ~"); Serial.print(loadW, 2); Serial.print("W (");
    Serial.print(netW >= 0 ? "+" : ""); Serial.print(netW, 2); Serial.print("W / ");
    Serial.print(ratioPct, 0); Serial.print("%)");
    if (iRev) Serial.print(" [VIN+/- TERBALIK]");
  }
  if (espVddOk) {
    Serial.print(" | ESP_VDD="); Serial.print(espVdd, 2); Serial.print("V (raw:"); Serial.print(lastVdd33Raw); Serial.print(")");
  }
  if (simVbatValid) {
    Serial.print(" | SIM_VBAT="); Serial.print(simVbatV, 2); Serial.print("V");
  }
  Serial.println();
  Serial.print("Status : Relay="); Serial.print(relayState ? "ON" : "OFF");
  Serial.print(" | SIM="); Serial.print(simGprsConnected ? ("4G CSQ:" + String(simSignalCsq)) : "Offline");
  Serial.print(" | WiFi="); Serial.println(WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString() : "Offline");
}

void lcdPrintRow(uint8_t row, const char* text) {
  if (row >= LCD_ROWS) return;
  char buf[LCD_COLS + 1];
  int len = 0;
  while (len < LCD_COLS && text[len] != '\0') {
    char c = text[len];
    // Pastikan hanya karakter ASCII tercetak agar LCD tidak memunculkan simbol acak
    buf[len] = (c >= 32 && c <= 126) ? c : ' ';
    len++;
  }
  while (len < LCD_COLS) buf[len++] = ' ';
  buf[LCD_COLS] = '\0';
  lcd.setCursor(0, row);
  delayMicroseconds(80);
  lcd.print(buf);
  delayMicroseconds(80);
}

const char* getSoilStatusLabel(float avg) {
  if (avg < cfg.soilDryMin) return "KERING";
  if (avg >= cfg.soilWetMax) return "BASAH";
  return "IDEAL";
}

const char* getTempStatusLabel(float t) {
  if (t >= cfg.tempMax) return "PANAS";
  if (t < 20.0f) return "SEJUK";
  return "NORMAL";
}

const char* getHumStatusLabel(float h) {
  if (h >= cfg.humMax) return "LEMBAB";
  if (h < 40.0f) return "KERING";
  return "NORMAL";
}

const char* getLightStatusLabel(float lux) {
  if (lux < 50.0f) return "GELAP";
  if (lux < 500.0f) return "REDUP";
  if (lux < 10000.0f) return "TERANG";
  return "TERIK";
}

const char* getPumpModeShort() {
  if (cfg.pumpMode == "ai") return "AI";
  if (cfg.relayAuto) return "Auto";
  return "Man";
}

void updateLcdDisplay() {
  Wire.setClock(50000);
  if (!checkI2CAddress(LCD_ADDR)) {
    lcdOk = false;
    return;
  }
  if (!lcdOk) {
    // LCD baru terpasang kembali -> re-sinkronisasi otomatis
    resyncLcd4Bit();
  }
  // Re-sinkronisasi 4-bit berkala setiap ~60 detik agar kebal terhadap noise/lonjakan WiFi
  if (lcdRefreshCount > 0 && (lcdRefreshCount % 15 == 0)) {
    resyncLcd4Bit();
  }
  // Pastikan Display Shift HD44780 selalu 0 di tiap refresh (tanpa flicker seperti clear())
  lcd.command(0x06);
  delayMicroseconds(80);
  lcd.command(0x02);
  delay(2);
  lcdRefreshCount++;

  char line0[24];
  char line1[24];
  char line2[24];
  char line3[24];

  char clockStr[8] = "";
  if (rtcOk) {
    DateTime now = rtc.now() + TimeSpan(0, 7, 0, 0);
    snprintf(clockStr, sizeof(clockStr), "%02d:%02d", now.hour(), now.minute());
  }

  if (lcdPage == 0) {
    // Halaman 1: Kondisi Tanah & Pompa Air
    if (rtcOk) {
      snprintf(line0, sizeof(line0), "TANAH & POMPA  %s", clockStr);
    } else {
      snprintf(line0, sizeof(line0), "TANAH & POMPA  [1/3]");
    }
    snprintf(line1, sizeof(line1), "Tanah : %.0f%% (%s)",
             latest.soilAvg, getSoilStatusLabel(latest.soilAvg));
    if (latest.soil1 < 100 && latest.soil2 < 100 && latest.soil3 < 100) {
      snprintf(line2, sizeof(line2), "1:%2d%%  2:%2d%%  3:%2d%%",
               latest.soil1, latest.soil2, latest.soil3);
    } else {
      snprintf(line2, sizeof(line2), "1:%d%% 2:%d%% 3:%d%%",
               latest.soil1, latest.soil2, latest.soil3);
    }
    snprintf(line3, sizeof(line3), "Pompa : %-5s (%s)",
             relayState ? "NYALA" : "MATI", getPumpModeShort());
  } else if (lcdPage == 1) {
    // Halaman 2: Suhu, Kelembaban Udara & Cahaya
    if (rtcOk) {
      snprintf(line0, sizeof(line0), "CUACA & CAHAYA %s", clockStr);
    } else {
      snprintf(line0, sizeof(line0), "CUACA & CAHAYA [2/3]");
    }
    if (latest.dhtValid) {
      char tempBuf[8];
      char humBuf[8];
      snprintf(tempBuf, sizeof(tempBuf), "%.1fC", latest.tempC);
      snprintf(humBuf, sizeof(humBuf), "%.0f%%", latest.humPct);
      snprintf(line1, sizeof(line1), "Suhu  : %-5s %s", tempBuf, getTempStatusLabel(latest.tempC));
      snprintf(line2, sizeof(line2), "Udara : %-5s %s", humBuf, getHumStatusLabel(latest.humPct));
    } else {
      snprintf(line1, sizeof(line1), "Suhu  : Belum Siap");
      snprintf(line2, sizeof(line2), "Udara : Belum Siap");
    }
    if (latest.luxValid) {
      if (latest.lux < 1000.0f) {
        snprintf(line3, sizeof(line3), "Cahaya: %-6s %3.0flx",
                 getLightStatusLabel(latest.lux), latest.lux);
      } else {
        snprintf(line3, sizeof(line3), "Cahaya: %-6s %4.1fk",
                 getLightStatusLabel(latest.lux), latest.lux / 1000.0f);
      }
    } else {
      snprintf(line3, sizeof(line3), "Cahaya: Belum Siap");
    }
  } else {
    // Halaman 3: Status Sinyal, Pengiriman Data & Daya Alat
    if (rtcOk) {
      snprintf(line0, sizeof(line0), "STATUS ALAT    %s", clockStr);
    } else {
      snprintf(line0, sizeof(line0), "STATUS ALAT    [3/3]");
    }
    if (simGprsConnected) {
      const char* sigLabel = "Aktif";
      if (simSignalCsq >= 20 && simSignalCsq <= 31) sigLabel = "KUAT";
      else if (simSignalCsq >= 10 && simSignalCsq < 20) sigLabel = "SEDANG";
      else if (simSignalCsq >= 1 && simSignalCsq < 10) sigLabel = "LEMAH";
      snprintf(line1, sizeof(line1), "Sinyal: 4G %s", sigLabel);
    } else if (WiFi.status() == WL_CONNECTED) {
      snprintf(line1, sizeof(line1), "Sinyal: WiFi Aktif");
    } else {
      snprintf(line1, sizeof(line1), "Sinyal: Tidak Ada");
    }
    if (!cfg.cloudEnabled) {
      snprintf(line2, sizeof(line2), "Server: Mode Lokal");
    } else if (lastCloudHttpCode == 200) {
      snprintf(line2, sizeof(line2), "Server: Terkirim OK");
    } else if (lastCloudHttpCode == 0) {
      snprintf(line2, sizeof(line2), "Server: Menunggu...");
    } else if (lastCloudHttpCode < 0) {
      snprintf(line2, sizeof(line2), "Server: Gagal Kirim");
    } else {
      snprintf(line2, sizeof(line2), "Server: Gagal (%d)", lastCloudHttpCode);
    }
    if (latest.inaValid) {
      snprintf(line3, sizeof(line3), "PV:%.1fV %+.1fW %s",
               latest.busVoltageV, latest.netPowerW,
               latest.netPowerW >= 0.0f ? "OK" : "DEF");
    } else if (latest.powerValid) {
      if (latest.powerW >= 10.0f) {
        snprintf(line3, sizeof(line3), "Daya : %.2fV ~%.1fW", latest.busVoltageV, latest.powerW);
      } else {
        snprintf(line3, sizeof(line3), "Daya : %.2fV ~%.2fW", latest.busVoltageV, latest.powerW);
      }
    } else {
      snprintf(line3, sizeof(line3), "WiFi  : atamagri.gh");
    }
  }

  lcdPrintRow(0, line0);
  lcdPrintRow(1, line1);
  lcdPrintRow(2, line2);
  lcdPrintRow(3, line3);
  lcdPage = (lcdPage + 1) % 3;
}

// --- LOCAL REST API ---
void sendCorsHeaders() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type");
  server.sendHeader("Cache-Control", "no-store");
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
  c["pln_tariff_idr"] = round(cfg.plnTariffIdr * 100.0f) / 100.0f;
  c["net_mode"] = cfg.netMode;
  c["sim_apn"] = cfg.simApn;
  c["sim_user"] = cfg.simUser;
  c["sim_pass_set"] = cfg.simPass.length() > 0;
  c["sta_ssid"] = cfg.staSsid;
  c["sta_pass"] = cfg.staPass;
  c["sta_pass_set"] = cfg.staPass.length() > 0;
  c["cloud_enabled"] = cfg.cloudEnabled;
  c["cloud_url"] = cfg.cloudUrl;
  c["cloud_interval_ms"] = cfg.cloudIntervalMs;
  c["config_version"] = cfg.configVersion;
  c["relay_auto"] = cfg.relayAuto;
}

void handleApiSensorData() {
  sendCorsHeaders();
  // Buffer 20KB agar seluruh 30 item history + solar/beban + config tidak pernah overflow!
  DynamicJsonDocument doc(20480);
  doc["success"] = true;
  doc["device_id"] = cfg.deviceId;
  doc["config_version"] = cfg.configVersion;
  doc["pump_mode"] = cfg.pumpMode;
  doc["ap_ssid"] = AP_SSID;
  doc["ap_ip"] = WiFi.softAPIP().toString();
  doc["clients"] = WiFi.softAPgetStationNum();
  bool staConn = (WiFi.status() == WL_CONNECTED);
  doc["sta_connected"] = staConn;
  doc["sta_connecting"] = staConnecting;
  doc["sta_ssid"] = cfg.staSsid;
  doc["sta_ip"] = staConn ? WiFi.localIP().toString() : "";
  doc["sta_rssi"] = staConn ? WiFi.RSSI() : 0;
  doc["sta_diag"] = staDiagMsg;
  doc["sim_ready"] = simModemReady;
  doc["sim_connected"] = simGprsConnected;
  doc["sim_csq"] = simSignalCsq;
  doc["sim_operator"] = simOperator;
  doc["sim_ip"] = simLocalIp;
  doc["sim_card"] = simCardState;
  doc["sim_diag"] = simDiagMsg;
  doc["sim_baud"] = simDetectedBaud;
  doc["cloud_http"] = lastCloudHttpCode;
  doc["cloud_msg"] = lastCloudMsg;
  doc["cloud_transport"] = lastCloudTransport;
  doc["clock"] = getFormattedClock();
  doc["timestamp"] = getISOTimestamp();
  doc["dht_pin"] = activeDhtPin;
  doc["rtc_ok"] = rtcOk;
  doc["bh1750_ok"] = bh1750Ok;
  doc["ina219_ok"] = ina219Ok;
  doc["ina219_addr"] = ina219Addr;
  doc["energy_wh"] = round(totalEnergyWh * 1000.0f) / 1000.0f;
  doc["solar_energy_wh"] = round(totalEnergyWh * 1000.0f) / 1000.0f;
  doc["load_energy_wh"] = round(totalLoadEnergyWh * 1000.0f) / 1000.0f;

  JsonObject cur = doc.createNestedObject("latest");
  cur["uptime_s"] = latest.uptimeSec;
  cur["rtc_unix"] = latest.rtcUnix;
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
  cur["light_lux"] = latest.lux;
  cur["lux_valid"] = latest.luxValid;
  cur["sol_voltage_V"] = latest.busVoltageV;
  cur["sol_current_mA"] = latest.currentMa;
  cur["sol_power_W"] = latest.powerW;
  cur["ina_valid"] = latest.inaValid;
  cur["ina_reversed"] = latest.inaReversed;
  cur["power_valid"] = latest.powerValid;
  cur["power_source"] = getPowerSourceName(latest.powerSource);
  cur["load_voltage_V"] = latest.loadVoltageV;
  cur["load_current_mA"] = latest.loadCurrentMa;
  cur["load_power_W"] = latest.loadPowerW;
  cur["load_source"] = getPowerSourceName(latest.loadSource);
  cur["net_power_W"] = latest.netPowerW;
  cur["backup_ratio_pct"] = latest.backupRatioPct;
  cur["backup_status"] = getBackupStatusCode(latest.inaValid, latest.powerW, latest.loadPowerW);
  cur["esp_vdd_V"] = latest.espVddV;
  cur["esp_vdd_valid"] = latest.espVddValid;
  cur["sim_vbat_V"] = latest.simVbatV;
  cur["sim_vbat_valid"] = latest.simVbatValid;
  cur["relay_on"] = latest.relayOn;

  // Isi config SEBELUM history agar config dijamin selalu utuh
  fillConfigJson(doc.createNestedObject("config"));

  JsonArray hist = doc.createNestedArray("history");
  int startIdx = (historyCount == HISTORY_SIZE) ? historyHead : 0;
  for (int i = 0; i < historyCount; i++) {
    int idx = (startIdx + i) % HISTORY_SIZE;
    JsonObject item = hist.createNestedObject();
    item["u"] = historyBuf[idx].uptimeSec;
    item["ts"] = historyBuf[idx].rtcUnix;
    item["t"] = historyBuf[idx].tempC;
    item["h"] = historyBuf[idx].humPct;
    item["dv"] = historyBuf[idx].dhtValid;
    item["s1"] = historyBuf[idx].soil1;
    item["s2"] = historyBuf[idx].soil2;
    item["s3"] = historyBuf[idx].soil3;
    item["sa"] = historyBuf[idx].soilAvg;
    item["lx"] = historyBuf[idx].lux;
    item["lv"] = historyBuf[idx].luxValid;
    item["v"] = historyBuf[idx].busVoltageV;
    item["ma"] = historyBuf[idx].currentMa;
    item["w"] = historyBuf[idx].powerW;
    item["pv"] = historyBuf[idx].powerValid;
    item["iv"] = historyBuf[idx].inaValid;
    item["lv2"] = historyBuf[idx].loadVoltageV;
    item["lma"] = historyBuf[idx].loadCurrentMa;
    item["lw"] = historyBuf[idx].loadPowerW;
  }

  if (doc.overflowed()) {
    Serial.println("[API] Peringatan: JSON /api/sensor-data overflow!");
  }

  String out;
  out.reserve(4096);
  serializeJson(doc, out);
  server.send(200, "application/json", out);
}

void handleApiGetConfig() {
  sendCorsHeaders();
  StaticJsonDocument<1536> doc;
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

  StaticJsonDocument<1536> doc;
  if (deserializeJson(doc, server.arg("plain"))) {
    server.send(400, "application/json", "{\"success\":false,\"error\":\"Invalid JSON\"}");
    return;
  }

  bool wifiChanged = false;
  bool simChanged = false;

  if (doc.containsKey("device_id")) {
    String dev = doc["device_id"].as<String>();
    dev.trim();
    if (dev.length() > 0) cfg.deviceId = dev;
  }
  if (doc.containsKey("label_1") && doc["label_1"].as<String>().length() > 0) cfg.label1 = doc["label_1"].as<String>();
  if (doc.containsKey("label_2") && doc["label_2"].as<String>().length() > 0) cfg.label2 = doc["label_2"].as<String>();
  if (doc.containsKey("label_3") && doc["label_3"].as<String>().length() > 0) cfg.label3 = doc["label_3"].as<String>();
  {
    int nDry1 = doc.containsKey("dry_1") ? constrain(doc["dry_1"].as<int>(), 0, 4095) : cfg.dry1;
    int nWet1 = doc.containsKey("wet_1") ? constrain(doc["wet_1"].as<int>(), 0, 4095) : cfg.wet1;
    if (abs(nDry1 - nWet1) >= 50) { cfg.dry1 = nDry1; cfg.wet1 = nWet1; }

    int nDry2 = doc.containsKey("dry_2") ? constrain(doc["dry_2"].as<int>(), 0, 4095) : cfg.dry2;
    int nWet2 = doc.containsKey("wet_2") ? constrain(doc["wet_2"].as<int>(), 0, 4095) : cfg.wet2;
    if (abs(nDry2 - nWet2) >= 50) { cfg.dry2 = nDry2; cfg.wet2 = nWet2; }

    int nDry3 = doc.containsKey("dry_3") ? constrain(doc["dry_3"].as<int>(), 0, 4095) : cfg.dry3;
    int nWet3 = doc.containsKey("wet_3") ? constrain(doc["wet_3"].as<int>(), 0, 4095) : cfg.wet3;
    if (abs(nDry3 - nWet3) >= 50) { cfg.dry3 = nDry3; cfg.wet3 = nWet3; }
  }
  if (doc.containsKey("soil_dry_min")) {
    int v = constrain(doc["soil_dry_min"].as<int>(), 0, 100);
    if (v > 0 || (doc.containsKey("soil_wet_max") && doc["soil_wet_max"].as<int>() > 0)) cfg.soilDryMin = v;
  }
  if (doc.containsKey("soil_wet_max")) {
    int v = constrain(doc["soil_wet_max"].as<int>(), 0, 100);
    if (v > 0) cfg.soilWetMax = v;
  }
  if (doc.containsKey("temp_max")) {
    int v = constrain(doc["temp_max"].as<int>(), 0, 80);
    if (v > 0) cfg.tempMax = v;
  }
  if (doc.containsKey("humidity_max")) {
    int v = constrain(doc["humidity_max"].as<int>(), 0, 100);
    if (v > 0) cfg.humMax = v;
  }
  if (doc.containsKey("pln_tariff_idr")) {
    float tf = doc["pln_tariff_idr"].as<float>();
    if (!isnan(tf) && tf >= 100.0f && tf <= 10000.0f) {
      cfg.plnTariffIdr = round(tf * 100.0f) / 100.0f;
    }
  }
  if (doc.containsKey("relay_auto"))   cfg.relayAuto = doc["relay_auto"].as<bool>();

  if (doc.containsKey("net_mode")) {
    String nm = doc["net_mode"].as<String>();
    if (nm == "auto" || nm == "sim" || nm == "wifi") {
      if (nm != cfg.netMode) {
        cfg.netMode = nm;
        simChanged = true;
      }
    }
  }
  if (doc.containsKey("sim_apn")) {
    String apn = doc["sim_apn"].as<String>();
    if (apn.length() > 0 && apn != cfg.simApn) {
      cfg.simApn = apn;
      simChanged = true;
    }
  }
  if (doc.containsKey("sim_user")) {
    String u = doc["sim_user"].as<String>();
    if (u != cfg.simUser) {
      cfg.simUser = u;
      simChanged = true;
    }
  }
  if (doc.containsKey("sim_pass")) {
    String p = doc["sim_pass"].as<String>();
    if (p.length() > 0 && p != cfg.simPass) {
      cfg.simPass = p;
      simChanged = true;
    }
  }

  if (doc.containsKey("sta_ssid")) {
    String newSsid = doc["sta_ssid"].as<String>();
    newSsid.trim();
    if (newSsid != cfg.staSsid) {
      cfg.staSsid = newSsid;
      wifiChanged = true;
    }
  }
  if (doc.containsKey("sta_pass")) {
    String newPass = doc["sta_pass"].as<String>();
    if (newPass != cfg.staPass) {
      cfg.staPass = newPass;
      wifiChanged = true;
    }
  }
  if (doc.containsKey("cloud_enabled")) cfg.cloudEnabled = doc["cloud_enabled"].as<bool>();
  if (doc.containsKey("cloud_url")) {
    String u = doc["cloud_url"].as<String>();
    if (u.length() > 0) cfg.cloudUrl = u;
  }
  if (doc.containsKey("cloud_interval_sec")) {
    unsigned long ivSec = doc["cloud_interval_sec"].as<unsigned long>();
    cfg.cloudIntervalMs = constrain(ivSec, 5UL, 3600UL) * 1000UL;
  } else if (doc.containsKey("cloud_interval_ms")) {
    unsigned long iv = doc["cloud_interval_ms"].as<unsigned long>();
    cfg.cloudIntervalMs = constrain(iv, 5000UL, 3600000UL);
  }

  saveConfig();
  if (wifiChanged) connectStaWiFi();
  if (simChanged && cfg.netMode != "wifi") {
    forceSimReconnect = true;
  }

  StaticJsonDocument<1536> resp;
  resp["success"] = true;
  fillConfigJson(resp.createNestedObject("config"));
  String out;
  serializeJson(resp, out);
  server.send(200, "application/json", out);
}

void handleApiRelay() {
  sendCorsHeaders();
  if (!server.hasArg("plain")) {
    server.send(400, "application/json", "{\"success\":false,\"error\":\"Empty body\"}");
    return;
  }
  StaticJsonDocument<256> doc;
  if (deserializeJson(doc, server.arg("plain"))) {
    server.send(400, "application/json", "{\"success\":false,\"error\":\"Invalid JSON\"}");
    return;
  }
  if (doc.containsKey("auto")) {
    cfg.relayAuto = doc["auto"].as<bool>();
    cfg.pumpMode = "local"; // Kendali lokal mengambil alih dari perintah web
    saveConfig();
    updateLcdDisplay();
  }
  if (doc.containsKey("on")) {
    cfg.relayAuto = false;
    cfg.pumpMode = "local";
    setRelayOutput(doc["on"].as<bool>());
    saveConfig();
    updateLcdDisplay();
  }
  StaticJsonDocument<256> resp;
  resp["success"] = true;
  resp["relay_on"] = relayState;
  resp["relay_auto"] = cfg.relayAuto;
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
  readSensors();
  updateLcdDisplay();
  lastCloudSendMs = millis();
  bool ok = sendToCloud();
  StaticJsonDocument<256> resp;
  resp["success"] = ok;
  resp["http_code"] = lastCloudHttpCode;
  resp["message"] = lastCloudMsg;
  resp["transport"] = lastCloudTransport;
  String out;
  serializeJson(resp, out);
  server.send(200, "application/json", out);
}

void handleApiFetchNow() {
  sendCorsHeaders();
  readSensors();
  updateLcdDisplay();
  lastReadMs = millis();
  StaticJsonDocument<256> resp;
  resp["success"] = true;
  resp["uptime_s"] = latest.uptimeSec;
  resp["message"] = "Data sensor terbaru berhasil dibaca";
  String out;
  serializeJson(resp, out);
  server.send(200, "application/json", out);
}

void handleApiWifiScan() {
  sendCorsHeaders();
  if (staConnecting) {
    staConnecting = false;
    WiFi.disconnect(false);
    delay(80);
  }
  int n = WiFi.scanNetworks(false, false);
  DynamicJsonDocument doc(3072);
  doc["success"] = (n >= 0);
  JsonArray arr = doc.createNestedArray("networks");
  if (n > 0) {
    // Urutkan berdasarkan sinyal terkuat (RSSI tertinggi) & hilangkan duplikat SSID
    int indices[32];
    int count = (n > 32) ? 32 : n;
    for (int i = 0; i < count; i++) indices[i] = i;
    for (int i = 0; i < count - 1; i++) {
      for (int j = i + 1; j < count; j++) {
        if (WiFi.RSSI(indices[j]) > WiFi.RSSI(indices[i])) {
          int tmp = indices[i];
          indices[i] = indices[j];
          indices[j] = tmp;
        }
      }
    }
    String seen[15];
    int added = 0;
    for (int i = 0; i < count && added < 15; i++) {
      int idx = indices[i];
      String s = WiFi.SSID(idx);
      s.trim();
      if (s.length() == 0) continue;
      bool dup = false;
      for (int k = 0; k < added; k++) {
        if (seen[k] == s) { dup = true; break; }
      }
      if (dup) continue;
      seen[added++] = s;
      JsonObject net = arr.createNestedObject();
      net["ssid"] = s;
      net["rssi"] = WiFi.RSSI(idx);
      net["ch"] = WiFi.channel(idx);
      net["open"] = (WiFi.encryptionType(idx) == WIFI_AUTH_OPEN);
    }
  }
  WiFi.scanDelete();
  String out;
  serializeJson(doc, out);
  server.send(200, "application/json", out);
}

void handleApiWifiConnect() {
  sendCorsHeaders();
  String ssid = cfg.staSsid;
  String pass = cfg.staPass;

  if (server.hasArg("plain") && server.arg("plain").length() > 0) {
    StaticJsonDocument<512> doc;
    if (deserializeJson(doc, server.arg("plain"))) {
      server.send(400, "application/json", "{\"success\":false,\"message\":\"JSON tidak valid\"}");
      return;
    }
    if (doc.containsKey("ssid")) {
      ssid = doc["ssid"].as<String>();
      ssid.trim();
    }
    if (doc.containsKey("pass")) {
      pass = doc["pass"].as<String>();
    }
  }

  if (ssid.length() == 0) {
    server.send(400, "application/json", "{\"success\":false,\"message\":\"Nama WiFi (SSID) belum diisi\"}");
    return;
  }

  cfg.staSsid = ssid;
  cfg.staPass = pass;
  if (cfg.netMode == "sim") {
    // Otomatis alihkan ke mode auto agar WiFi STA diizinkan menyambung
    cfg.netMode = "auto";
  }
  saveConfig();
  connectStaWiFi();

  StaticJsonDocument<512> resp;
  resp["success"] = true;
  resp["sta_connecting"] = staConnecting;
  resp["sta_connected"] = (WiFi.status() == WL_CONNECTED);
  resp["sta_ssid"] = cfg.staSsid;
  resp["sta_ip"] = (WiFi.status() == WL_CONNECTED) ? WiFi.localIP().toString() : "";
  resp["sta_diag"] = staDiagMsg;
  resp["net_mode"] = cfg.netMode;
  resp["message"] = "Menghubungkan ke " + cfg.staSsid + "...";
  String out;
  serializeJson(resp, out);
  server.send(200, "application/json", out);
}

void handleApiWifiDisconnect() {
  sendCorsHeaders();
  staConnecting = false;
  WiFi.disconnect(false);
  staDiagMsg = "Diputuskan oleh pengguna";
  Serial.println("[STA] WiFi diputuskan oleh pengguna lewat web lokal.");

  StaticJsonDocument<256> resp;
  resp["success"] = true;
  resp["sta_connected"] = false;
  resp["sta_connecting"] = false;
  resp["sta_diag"] = staDiagMsg;
  resp["message"] = "Koneksi WiFi diputuskan";
  String out;
  serializeJson(resp, out);
  server.send(200, "application/json", out);
}

void handleApiSimReconnect() {
  sendCorsHeaders();
  bool ok = initAndConnectSim7600(true);
  StaticJsonDocument<384> resp;
  resp["success"] = ok;
  resp["sim_ready"] = simModemReady;
  resp["sim_connected"] = simGprsConnected;
  resp["sim_card"] = simCardState;
  resp["sim_csq"] = simSignalCsq;
  resp["message"] = simDiagMsg;
  String out;
  serializeJson(resp, out);
  server.send(200, "application/json", out);
}

// --- EMBEDDED OFFLINE DASHBOARD HTML (Atamagri Botanical Field Instrument) ---
const char DASHBOARD_HTML[] PROGMEM = R"rawliteral(
<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Atamagri Greenhouse | Lokal</title>
<style>
  :root{
    --bg:#F4F1E7;--card:#FFFFFF;--sub:#ECE8DC;--border:#DFDACE;
    --fg:#173822;--muted:#4E6254;--brand:#1F4D2E;--accent:#3B7A20;
    --sun:#F7E69B;--sun-ink:#5C4706;--danger:#B42318;--water:#1D5A8A;--warn:#9A5B04;
  }
  *{box-sizing:border-box;margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}
  body{background:var(--bg);color:var(--fg);padding-bottom:36px;font-variant-numeric:tabular-nums}
  h1,h2,h3{font-family:Georgia,'Times New Roman',serif;font-weight:700;color:var(--fg)}
  header{background:rgba(244,241,231,.96);border-bottom:1px solid var(--border);position:sticky;top:0;z-index:20}
  .wrap{max-width:1080px;margin:0 auto;padding:14px 16px}
  .hdr{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px}
  .brand{display:flex;align-items:center;gap:10px}
  .logo{width:38px;height:38px;border-radius:10px;background:var(--brand);display:grid;place-items:center;flex-shrink:0}
  .status-pill{display:inline-flex;align-items:center;gap:6px;height:38px;padding:0 12px;border-radius:10px;background:#E8F3E5;color:#2E6F24;border:1px solid #C5DFBE;font-size:12px;font-weight:600}
  .tabs{display:inline-flex;gap:4px;padding:4px;border-radius:12px;background:var(--sub);border:1px solid var(--border);margin:14px 0}
  .tab{border:none;background:transparent;color:var(--muted);min-height:40px;padding:0 16px;border-radius:9px;font-size:13px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:6px}
  .tab.on{background:#fff;color:var(--fg)}
  .btn{border:1px solid var(--border);background:#fff;color:var(--fg);min-height:42px;padding:0 14px;border-radius:10px;font-size:13px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px}
  .btn:disabled{opacity:.55;cursor:not-allowed}
  .btn.pri{background:var(--brand);border-color:var(--brand);color:#fff}
  .btn.dan{background:#FDECEB;border-color:#F5C2BE;color:var(--danger)}
  .btn.sm{min-height:34px;padding:0 11px;font-size:12px}
  .btn:focus-visible,.tab:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--brand);outline-offset:2px}
  .grid{display:grid;gap:14px}
  .hero-g{grid-template-columns:1.3fr 1fr}
  .g5{grid-template-columns:repeat(auto-fit,minmax(185px,1fr))}
  .g3{grid-template-columns:repeat(auto-fit,minmax(250px,1fr))}
  .g2{grid-template-columns:repeat(auto-fit,minmax(270px,1fr))}
  .g4{grid-template-columns:repeat(auto-fit,minmax(190px,1fr))}
  @media(max-width:820px){.hero-g{grid-template-columns:1fr}}
  .hero{background:linear-gradient(125deg,#173822 0%,#1F4D2E 65%,#2D633A 100%);color:#fff;border-radius:16px;padding:18px;display:flex;flex-direction:column;justify-content:space-between;gap:14px;border:1px solid #2A5638}
  .hero-top{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
  .hero-body{display:flex;align-items:center;gap:18px;flex-wrap:wrap}
  .gauge{position:relative;width:124px;height:124px;flex-shrink:0}
  .gauge svg{width:100%;height:100%;transform:rotate(-225deg)}
  .gauge-txt{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
  .gauge-val{font-size:28px;font-weight:700;line-height:1}
  .gauge-lbl{font-size:11px;color:#D8E5D3;margin-top:4px}
  .mini-grid{flex:1;display:grid;grid-template-columns:repeat(3,1fr);gap:8px;min-width:190px}
  .mini{background:rgba(255,255,255,.11);border:1px solid rgba(255,255,255,.16);border-radius:12px;padding:10px}
  .mini-k{font-size:11px;color:#D8E5D3;display:flex;align-items:center;gap:4px}
  .mini-v{font-size:18px;font-weight:700;margin-top:4px}
  .card{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:16px}
  .subcard{background:var(--bg);border:1px solid var(--border);border-radius:12px;padding:12px}
  .card-h{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap}
  .sec-h{display:flex;justify-content:space-between;align-items:center;margin:20px 0 10px;gap:8px;flex-wrap:wrap}
  .sec-h h2{font-size:15px;display:flex;align-items:center;gap:7px}
  .val{font-size:26px;font-weight:700;line-height:1.1}
  .badge{display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:600;padding:4px 8px;border-radius:7px;white-space:nowrap}
  .b-ok{background:#E8F3E5;color:#2E6F24}
  .b-dry{background:#FDECEB;color:var(--danger)}
  .b-wet{background:#E7F2FA;color:var(--water)}
  .b-warn{background:#FEF4DE;color:var(--warn)}
  .b-muted{background:var(--sub);color:var(--muted)}
  .track{position:relative;height:10px;background:var(--sub);border-radius:6px;overflow:hidden;margin:10px 0 6px}
  .band{position:absolute;top:0;bottom:0;background:rgba(59,122,32,.18);border-left:1px solid rgba(59,122,32,.45);border-right:1px solid rgba(59,122,32,.45)}
  .fill{position:relative;height:100%;border-radius:6px;transition:width .25s ease-out}
  .meta{display:flex;justify-content:space-between;font-size:12px;color:var(--muted);gap:6px;flex-wrap:wrap}
  .op-row{display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid var(--sub);gap:8px;flex-wrap:wrap}
  .op-row:last-child{border-bottom:none;padding-bottom:0}
  .bars{display:inline-flex;align-items:flex-end;gap:2.5px;height:14px}
  .bars span{width:3.5px;border-radius:1px;background:#D5D0C3}
  .bars span.on{background:var(--accent)}
  .field{display:flex;flex-direction:column;gap:5px;margin-bottom:10px}
  .field label{font-size:12px;font-weight:600;color:var(--muted)}
  .field input,.field select{height:40px;padding:0 11px;border:1px solid var(--border);border-radius:10px;font-size:13px;width:100%;background:var(--bg);color:var(--fg)}
  .field input:focus,.field select:focus{background:#fff}
  .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  .toast{padding:11px 14px;border-radius:12px;margin-bottom:12px;font-size:13px;font-weight:600;display:none}
  .toast.ok{background:#E8F3E5;border:1px solid #B8D9B0;color:var(--brand);display:block}
  .toast.err{background:#FDECEB;border:1px solid #F5C2BE;color:var(--danger);display:block}
  .wifi-box{background:var(--bg);border:1px solid var(--border);border-radius:12px;padding:12px;margin-top:8px}
  .wifi-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
  .air-split{display:grid;grid-template-columns:1fr 1fr;gap:12px}
  .air-col{min-width:0}
  .air-col + .air-col{border-left:1px solid var(--sub);padding-left:12px}
  .legend{display:flex;flex-wrap:wrap;gap:12px;font-size:11px;color:var(--muted);margin-bottom:8px}
  .leg-i{display:inline-flex;align-items:center;gap:5px;font-weight:600}
  .leg-dot{width:10px;height:10px;border-radius:3px;display:inline-block}
  svg.chart{width:100%;height:185px;display:block}
  .tbl-wrap{overflow-x:auto}
  table{width:100%;border-collapse:collapse;font-size:12px}
  th,td{padding:8px 10px;border-bottom:1px solid var(--sub);white-space:nowrap}
  th{text-align:right;color:var(--muted);font-weight:600;background:var(--bg)}
  th:first-child,td:first-child{text-align:left}
  td{text-align:right}
  tr:last-child td{border-bottom:none}
  .hidden{display:none}
</style>
</head>
<body>
<header>
  <div class="wrap hdr">
    <div class="brand">
      <div class="logo" aria-hidden="true">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#F7E69B" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/></svg>
      </div>
      <div>
        <h1 style="font-size:17px;line-height:1.15">Atamagri Greenhouse</h1>
        <div style="font-size:11px;color:var(--muted)"><span id="hdrDev">ESP32-GH-001</span> &middot; <span id="hdrVer">v0</span></div>
      </div>
    </div>
    <div class="row">
      <span class="status-pill"><span id="connStatus">Lokal Aktif</span></span>
      <button class="btn sm" id="btnFetchNow" onclick="fetchNowLocal()">Ambil Data Sekarang</button>
      <button class="btn sm pri" onclick="testCloud()">Kirim Cloud</button>
    </div>
  </div>
</header>

<div class="wrap">
  <div id="toast" class="toast" role="status"></div>

  <div class="tabs" role="tablist">
    <button id="tMon" class="tab on" role="tab" onclick="switchTab('mon')">Pantau</button>
    <button id="tCfg" class="tab" role="tab" onclick="switchTab('cfg')">Pengaturan</button>
  </div>

  <!-- TAB PANTAU -->
  <div id="tabMon">
    <div class="grid hero-g">
      <!-- Hero Field Summary -->
      <div class="hero">
        <div class="hero-top">
          <span id="ovBadge" class="badge b-ok">Kondisi Optimal</span>
          <span style="font-size:12px;color:#D8E5D3" id="hdrClk">--</span>
        </div>
        <div class="hero-body">
          <div class="gauge">
            <svg viewBox="0 0 128 128">
              <circle cx="64" cy="64" r="52" fill="none" stroke="rgba(255,255,255,.18)" stroke-width="10" stroke-dasharray="245 327" stroke-linecap="round"/>
              <circle id="gArc" cx="64" cy="64" r="52" fill="none" stroke="#A3E635" stroke-width="10" stroke-dasharray="0 327" stroke-linecap="round"/>
            </svg>
            <div class="gauge-txt">
              <div class="gauge-val" id="vAvg">--%</div>
              <div class="gauge-lbl">Rata-rata Tanah</div>
            </div>
          </div>
          <div class="mini-grid">
            <div class="mini">
              <div class="mini-k">Suhu</div>
              <div class="mini-v" id="valTemp">--&deg;C</div>
            </div>
            <div class="mini">
              <div class="mini-k">Lembab</div>
              <div class="mini-v" id="valHum">--%</div>
            </div>
            <div class="mini">
              <div class="mini-k">Cahaya</div>
              <div class="mini-v" id="valLux">-- lx</div>
            </div>
          </div>
        </div>
      </div>

      <!-- Operational Unit Panel -->
      <div class="card">
        <div class="op-row" style="padding-top:0">
          <div class="row" style="gap:8px">
            <span class="bars" id="sigBars"><span></span><span></span><span></span><span></span></span>
            <div>
              <div style="font-size:11px;color:var(--muted)">SIM7600 4G</div>
              <strong style="font-size:13px" id="simStatus">Mencari...</strong>
            </div>
          </div>
          <button class="btn sm" onclick="testSim()">Tes 4G</button>
        </div>
        <div style="font-size:11px;color:var(--muted);padding:4px 0 8px;border-bottom:1px solid var(--sub)" id="simDiag">Memeriksa modem...</div>

        <div class="op-row" style="display:block">
          <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px">
            <div class="row" style="gap:6px">
              <span style="font-size:11px;color:var(--muted)" id="pwrLabel">Daya</span>
              <span id="pwrSrcBadge" class="badge b-muted" style="font-size:10px;padding:2px 6px">--</span>
            </div>
            <strong style="font-size:15px" id="valVolt">-- V</strong>
          </div>
          <div class="track" style="height:7px;margin:6px 0 5px"><div id="barVolt" class="fill" style="width:0%;background:var(--accent)"></div></div>
          <div class="meta" style="font-size:11px">
            <span id="valCurr">-- mA</span>
            <span id="valPwr">-- W</span>
          </div>
          <div style="font-size:10px;color:var(--muted);margin-top:3px" id="valVsub"></div>
        </div>

        <div class="op-row">
          <div>
            <div style="font-size:11px;color:var(--muted)">Pompa / Relay</div>
            <div class="row" style="gap:5px;margin-top:4px">
              <span id="rlyBadge" class="badge b-muted">OFF</span>
              <span id="pumpModeBadge" class="badge b-muted" style="font-size:10px;padding:2px 6px">Lokal</span>
            </div>
          </div>
          <div class="row" style="gap:6px">
            <button class="btn sm pri" onclick="setRelay(true)">ON</button>
            <button class="btn sm dan" onclick="setRelay(false)">OFF</button>
            <button id="btnAuto" class="btn sm" onclick="toggleAuto()">Auto</button>
          </div>
        </div>

        <!-- Kotak WiFi Cepat + Tombol Konek Langsung -->
        <div class="op-row" style="display:block;padding-bottom:8px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <div style="min-width:0">
              <div style="font-size:11px;color:var(--muted)">WiFi Internet (2.4GHz)</div>
              <div class="row" style="gap:6px;margin-top:3px">
                <span class="badge b-muted" id="staStatus">WiFi Off</span>
                <span style="font-size:11px;color:var(--muted)" id="staRssiTxt"></span>
              </div>
            </div>
            <div class="row" style="gap:6px">
              <button type="button" class="btn sm pri" id="btnToggleQuickWifi" onclick="toggleQuickWifi()">Konek WiFi</button>
              <button type="button" class="btn sm dan hidden" id="btnQuickDisc" onclick="disconnectWifi()">Putus</button>
            </div>
          </div>
          <div style="font-size:11px;color:var(--muted);margin-top:4px" id="staDiagTxt">Belum diatur</div>

          <div id="quickWifiBox" class="wifi-box hidden">
            <div class="field" style="margin-bottom:8px">
              <label for="qStaSsid">Nama WiFi (SSID)</label>
              <div class="row">
                <input id="qStaSsid" placeholder="Pilih atau ketik SSID" style="flex:1;height:36px" oninput="syncWifiInputs('q')">
                <button type="button" class="btn sm" onclick="scanWifi('qWifiList','qStaSsid','qStaPass')">Scan</button>
              </div>
              <div id="qWifiList" class="wifi-chips"></div>
            </div>
            <div class="field" style="margin-bottom:8px">
              <label for="qStaPass">Password WiFi</label>
              <input id="qStaPass" type="text" autocomplete="off" placeholder="Kosongkan jika terbuka" style="height:36px" oninput="syncWifiInputs('q')">
            </div>
            <div class="row" style="justify-content:flex-end">
              <button type="button" class="btn sm" onclick="toggleQuickWifi(false)">Tutup</button>
              <button type="button" class="btn sm pri" id="btnQuickConnect" onclick="connectWifiFrom('q')">Konek Sekarang</button>
            </div>
          </div>
        </div>

        <div class="op-row" style="font-size:12px;color:var(--muted);padding-top:8px">
          <span id="cloudTransport">Cloud</span>
          <strong style="color:var(--fg)" id="cloudStatus">Belum mengirim</strong>
        </div>
      </div>
    </div>

    <!-- 5 Soil Zones (1-3 asli, 4-5 dummy — sama seperti web online) -->
    <div class="sec-h">
      <h2>Kelembaban Tanah</h2>
      <span style="font-size:12px;color:var(--muted)" id="targetRange">Ideal 30% - 75%</span>
    </div>
    <div class="grid g5">
      <div class="card">
        <div class="card-h"><strong style="font-size:13px" id="lbl1">Zona 1</strong><span id="bS1" class="badge b-ok">--</span></div>
        <div style="display:flex;justify-content:space-between;align-items:baseline">
          <div class="val" id="vS1">--%</div>
          <span style="font-size:12px;color:var(--muted)">ADC <b id="adc1">--</b></span>
        </div>
        <div class="track"><div id="band1" class="band"></div><div id="bar1" class="fill" style="width:0%;background:var(--accent)"></div></div>
      </div>
      <div class="card">
        <div class="card-h"><strong style="font-size:13px" id="lbl2">Zona 2</strong><span id="bS2" class="badge b-ok">--</span></div>
        <div style="display:flex;justify-content:space-between;align-items:baseline">
          <div class="val" id="vS2">--%</div>
          <span style="font-size:12px;color:var(--muted)">ADC <b id="adc2">--</b></span>
        </div>
        <div class="track"><div id="band2" class="band"></div><div id="bar2" class="fill" style="width:0%;background:var(--accent)"></div></div>
      </div>
      <div class="card">
        <div class="card-h"><strong style="font-size:13px" id="lbl3">Zona 3</strong><span id="bS3" class="badge b-ok">--</span></div>
        <div style="display:flex;justify-content:space-between;align-items:baseline">
          <div class="val" id="vS3">--%</div>
          <span style="font-size:12px;color:var(--muted)">ADC <b id="adc3">--</b></span>
        </div>
        <div class="track"><div id="band3" class="band"></div><div id="bar3" class="fill" style="width:0%;background:var(--accent)"></div></div>
      </div>
      <div class="card">
        <div class="card-h">
          <div class="row" style="gap:5px"><strong style="font-size:13px">Soil Sensor 4</strong><span class="badge b-muted" style="font-size:10px;padding:2px 6px">Dummy</span></div>
          <span class="badge b-muted">Kosong</span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:baseline">
          <div class="val">--</div>
          <span style="font-size:12px;color:var(--muted)">ADC <b>--</b></span>
        </div>
        <div class="track"><div id="band4" class="band"></div><div class="fill" style="width:0%;background:#C9C4B8"></div></div>
      </div>
      <div class="card">
        <div class="card-h">
          <div class="row" style="gap:5px"><strong style="font-size:13px">Soil Sensor 5</strong><span class="badge b-muted" style="font-size:10px;padding:2px 6px">Dummy</span></div>
          <span class="badge b-muted">Kosong</span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:baseline">
          <div class="val">--</div>
          <span style="font-size:12px;color:var(--muted)">ADC <b>--</b></span>
        </div>
        <div class="track"><div id="band5" class="band"></div><div class="fill" style="width:0%;background:#C9C4B8"></div></div>
      </div>
    </div>

    <!-- Microclimate, Light & Dummy pH Strip (sama seperti web online) -->
    <div class="sec-h">
      <h2>Iklim Mikro, Cahaya &amp; pH</h2>
      <span style="font-size:12px;color:var(--muted)" id="dhtPinTxt">DHT22</span>
    </div>
    <div class="grid g2">
      <!-- Suhu & Kelembaban Udara -->
      <div class="card">
        <div class="card-h">
          <strong style="font-size:14px">Suhu &amp; Kelembaban Udara</strong>
          <span id="bAir" class="badge b-ok">Normal</span>
        </div>
        <div class="air-split">
          <div class="air-col">
            <div style="font-size:11px;color:var(--muted)">Suhu Udara</div>
            <div class="val" style="margin-top:4px" id="vTempCard">--&deg;C</div>
            <div style="font-size:11px;color:var(--muted);margin-top:4px" id="tempMaxTxt">Max 35&deg;C</div>
          </div>
          <div class="air-col">
            <div style="font-size:11px;color:var(--muted)">Kelembaban</div>
            <div class="val" style="margin-top:4px" id="vHumCard">--%</div>
            <div style="font-size:11px;color:var(--muted);margin-top:4px" id="humMaxTxt">Max 85%</div>
          </div>
        </div>
      </div>

      <!-- Intensitas Cahaya -->
      <div class="card">
        <div class="card-h">
          <strong style="font-size:14px">Intensitas Cahaya (BH1750)</strong>
          <span id="bLux" class="badge b-warn">--</span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px">
          <div class="val" id="vLuxCard">-- <span style="font-size:14px;font-weight:600;color:var(--muted)">lux</span></div>
          <span style="font-size:11px;color:var(--muted)" id="luxNote">Sensor cahaya I2C</span>
        </div>
        <div class="track"><div id="barLux" class="fill" style="width:0%;background:#D97706"></div></div>
        <div class="meta"><span>Gelap</span><span>Teduh</span><span>Terang</span><span>Terik</span></div>
      </div>
    </div>

    <!-- Monitoring pH Tanah (Dummy) -->
    <div class="card" style="margin-top:14px">
      <div class="card-h">
        <div class="row" style="gap:6px">
          <strong style="font-size:14px">Monitoring pH Tanah</strong>
          <span class="badge b-muted" style="font-size:10px;padding:2px 6px">Dummy</span>
        </div>
        <span id="bPh" class="badge b-muted">Belum terpasang</span>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap">
        <div class="val"><span id="vPh">--</span> <span style="font-size:14px;font-weight:600;color:var(--muted)">pH</span></div>
        <span style="font-size:12px;color:var(--muted)" id="phNote">Ideal 5.5 - 7.5 pH &middot; Sensor belum terpasang</span>
      </div>
      <div class="track">
        <div class="band" style="left:39.29%;width:14.29%" title="Ideal pH 5.5 - 7.5"></div>
        <div id="barPh" class="fill" style="width:0%;background:var(--accent)"></div>
      </div>
      <div class="meta"><span>0 (Asam)</span><span>7 (Netral)</span><span>14 (Basa)</span></div>
    </div>

    <!-- Solar & Daya Monitoring (Perbandingan Solar INA219 vs Beban Rangkaian) -->
    <div class="sec-h">
      <h2>Solar &amp; Daya Monitoring</h2>
      <div class="row" style="gap:6px">
        <span id="solSrcBadge" class="badge b-warn">--</span>
        <span id="solLiveBadge" class="badge b-ok">Live</span>
      </div>
    </div>
    <div class="card">
      <div style="font-size:12px;color:var(--muted);margin-bottom:10px" id="solDesc">Perbandingan daya masuk panel surya (INA219) terhadap kebutuhan daya rangkaian.</div>

      <!-- Analisis Backup Solar vs Beban -->
      <div id="backupBox" class="subcard" style="margin-bottom:12px">
        <div class="card-h" style="margin-bottom:6px">
          <strong style="font-size:13px">Status Backup Solar vs Beban Rangkaian</strong>
          <span id="backupBadge" class="badge b-muted">Menunggu INA219</span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap">
          <div style="font-size:13px;font-weight:700" id="backupSummary">Solar -- W vs Beban -- W</div>
          <div style="font-size:12px;color:var(--muted)" id="backupEnergy">Energi: Solar -- Wh · Beban -- Wh</div>
        </div>
        <div class="track" style="height:9px;margin:8px 0 5px">
          <div id="barBackup" class="fill" style="width:0%;background:var(--accent)"></div>
        </div>
        <div class="meta" style="font-size:11px">
          <span id="backupNote">Menghitung cakupan solar terhadap kebutuhan rangkaian...</span>
          <span id="backupRatioTxt">Rasio: --%</span>
        </div>
        <div id="inaRevWarn" class="hidden" style="margin-top:6px;font-size:11px;font-weight:600;color:var(--warn)">Catatan: Polaritas kabel VIN+ / VIN- INA219 terbalik (arus ditampilkan absolut).</div>
      </div>

      <div class="grid g4" style="margin-bottom:14px">
        <div class="subcard">
          <div style="font-size:11px;color:var(--muted)" id="solVTtl">Tegangan Solar (INA219)</div>
          <div class="val" style="font-size:23px;margin-top:6px"><span id="solVVal">--</span> <span style="font-size:13px;color:var(--muted)">V</span></div>
          <div style="font-size:11px;color:var(--muted);margin-top:4px" id="solVNote">-- mA</div>
        </div>
        <div class="subcard">
          <div style="font-size:11px;color:var(--muted)" id="solWTtl">Daya Masuk Solar</div>
          <div class="val" style="font-size:23px;margin-top:6px"><span id="solWVal">--</span> <span style="font-size:13px;color:var(--muted)">W</span></div>
          <div style="font-size:11px;color:var(--muted);margin-top:4px" id="solWNote">Energi: -- Wh</div>
        </div>
        <div class="subcard">
          <div style="font-size:11px;color:var(--muted)" id="loadWTtl">Daya Beban Rangkaian</div>
          <div class="val" style="font-size:23px;margin-top:6px"><span id="loadWVal">--</span> <span style="font-size:13px;color:var(--muted)">W</span></div>
          <div style="font-size:11px;color:var(--muted);margin-top:4px" id="loadWNote">-- V · -- mA</div>
        </div>
        <div class="subcard">
          <div style="font-size:11px;color:var(--muted)">Selisih Daya (Backup)</div>
          <div class="val" style="font-size:23px;margin-top:6px"><span id="netWVal">--</span> <span style="font-size:13px;color:var(--muted)">W</span></div>
          <div style="font-size:11px;color:var(--muted);margin-top:4px" id="netWNote">Solar &minus; Beban</div>
        </div>
      </div>

      <!-- Penghematan Listrik & Estimasi Biaya Per Hari / Per Bulan (Data Real) -->
      <div class="subcard" style="background:#EFF7EC;border-color:#C5DFBE;margin-bottom:14px">
        <div class="card-h" style="margin-bottom:4px">
          <strong style="font-size:13px">Penghematan Listrik &amp; Estimasi Biaya (Data Real)</strong>
          <span id="rpTariffBadge" class="badge b-ok">Rp 1.444,7/kWh</span>
        </div>
        <div style="font-size:11px;color:var(--muted);margin-bottom:10px" id="rpAvgRealNote">Menghitung rata-rata daya real dari sensor...</div>
        <div class="grid g3">
          <div style="background:#fff;border:1px solid #D7E8D2;border-radius:10px;padding:10px">
            <div style="font-size:11px;font-weight:600;color:var(--muted)">Aktual Terkumpul (Sesi)</div>
            <div style="font-size:19px;font-weight:700;color:var(--brand);margin-top:4px" id="rpSolActual">Rp --</div>
            <div style="font-size:11px;color:var(--muted);margin-top:3px" id="rpSolActualNote">Menunggu INA219</div>
            <div style="font-size:11px;color:var(--fg);margin-top:6px;padding-top:6px;border-top:1px solid var(--sub)" id="rpActLoadNote">Biaya Beban: Rp --</div>
          </div>
          <div style="background:#fff;border:1px solid #D7E8D2;border-radius:10px;padding:10px">
            <div style="font-size:11px;font-weight:600;color:var(--muted)">Estimasi Per Hari</div>
            <div style="font-size:19px;font-weight:700;color:var(--brand);margin-top:4px" id="rpSolDay">Rp --</div>
            <div style="font-size:11px;color:var(--muted);margin-top:3px" id="rpSolDayNote">Solar 5 jam/hari</div>
            <div style="font-size:11px;color:var(--fg);margin-top:6px;padding-top:6px;border-top:1px solid var(--sub)" id="rpDayLoadNote">Beban PLN: Rp --/hari</div>
          </div>
          <div style="background:#fff;border:1px solid #D7E8D2;border-radius:10px;padding:10px">
            <div style="font-size:11px;font-weight:600;color:var(--muted)">Estimasi Per Bulan (30 Hari)</div>
            <div style="font-size:19px;font-weight:700;color:var(--brand);margin-top:4px" id="rpSolMonth">Rp --</div>
            <div style="font-size:11px;color:var(--muted);margin-top:3px" id="rpSolYearNote">Menunggu INA219</div>
            <div style="font-size:11px;color:var(--fg);margin-top:6px;padding-top:6px;border-top:1px solid var(--sub)" id="rpLoadMonthNote">Beban PLN: Rp --/bln</div>
          </div>
        </div>
      </div>

      <div class="card-h" style="margin-bottom:6px">
        <strong style="font-size:13px" id="solChartTitle">Kurva Daya Solar vs Beban</strong>
        <div class="row" style="gap:4px">
          <button id="solBtnW" class="btn sm pri" onclick="setSolChart('w')">Daya</button>
          <button id="solBtnV" class="btn sm" onclick="setSolChart('v')">Tegangan</button>
          <button id="solBtnA" class="btn sm" onclick="setSolChart('a')">Arus</button>
        </div>
      </div>
      <div id="solLegend" class="legend"></div>
      <svg id="chartSol" class="chart" viewBox="0 0 460 185"></svg>
    </div>

    <!-- Grafik Tren (3 Tab: Tanah, Udara, Cahaya) -->
    <div class="sec-h">
      <h2>Grafik Tren</h2>
      <div class="row" style="gap:4px">
        <button id="chSoilBtn" class="btn sm pri" onclick="setChart('soil')">Tanah</button>
        <button id="chAirBtn" class="btn sm" onclick="setChart('air')">Udara</button>
        <button id="chLightBtn" class="btn sm" onclick="setChart('light')">Cahaya</button>
      </div>
    </div>
    <div class="card">
      <div id="mainLegend" class="legend"></div>
      <svg id="chartMain" class="chart" viewBox="0 0 460 185"></svg>
    </div>

    <!-- Tabel Riwayat Data (sama seperti web online) -->
    <div class="sec-h">
      <h2>Riwayat (<span id="histCount">0</span>)</h2>
      <button type="button" class="btn sm hidden" id="btnHistMore" onclick="toggleHistMore()">Lihat semua</button>
    </div>
    <div class="card" style="padding:0;overflow:hidden">
      <div class="tbl-wrap">
        <table>
          <thead>
            <tr>
              <th>Waktu</th>
              <th>Tanah</th>
              <th>Suhu</th>
              <th>Lembab</th>
              <th>Cahaya</th>
              <th>Solar (V/W)</th>
              <th>Beban (W)</th>
            </tr>
          </thead>
          <tbody id="histBody">
            <tr><td colspan="7" style="text-align:center;color:var(--muted);padding:16px">Mengumpulkan data...</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>

  <!-- TAB PENGATURAN -->
  <div id="tabCfg" class="hidden">
    <!-- Kotak Khusus Koneksi WiFi dengan Tombol Konek Langsung -->
    <div class="card" style="margin-bottom:14px">
      <div class="card-h">
        <div>
          <h2 style="font-size:15px">Koneksi WiFi Internet (2.4GHz)</h2>
          <div style="font-size:12px;color:var(--muted);margin-top:2px" id="cfgWifiDiag">Belum diatur</div>
        </div>
        <span class="badge b-muted" id="cfgWifiBadge">WiFi Off</span>
      </div>
      <div class="wifi-box" style="margin-top:0">
        <div class="grid g2">
          <div class="field" style="margin-bottom:0">
            <label for="cStaSsid">Nama WiFi (SSID 2.4GHz)</label>
            <div class="row">
              <input id="cStaSsid" placeholder="Nama WiFi / Hotspot" style="flex:1" oninput="syncWifiInputs('c')">
              <button type="button" class="btn sm" onclick="scanWifi('wifiList','cStaSsid','cStaPass')">Scan WiFi</button>
            </div>
          </div>
          <div class="field" style="margin-bottom:0">
            <label for="cStaPass">Password WiFi (terlihat)</label>
            <input id="cStaPass" type="text" autocomplete="off" placeholder="Kosongkan jika tanpa password" oninput="syncWifiInputs('c')">
          </div>
        </div>
        <div id="wifiList" class="wifi-chips"></div>
        <div class="row" style="justify-content:flex-end;margin-top:10px">
          <button type="button" class="btn sm dan hidden" id="btnCfgDisc" onclick="disconnectWifi()">Putuskan WiFi</button>
          <button type="button" class="btn sm pri" id="btnCfgConnect" onclick="connectWifiFrom('c')">Konek WiFi</button>
        </div>
      </div>
    </div>

    <div class="card" style="margin-bottom:14px">
      <div class="card-h"><h2 style="font-size:15px">Jaringan SIM7600G-H &amp; Cloud</h2></div>
      <div class="grid g2">
        <div class="field">
          <label for="cNetMode">Mode Koneksi</label>
          <select id="cNetMode">
            <option value="auto">Auto (WiFi / SIM7600 4G)</option>
            <option value="sim">SIM7600G-H (4G Saja)</option>
            <option value="wifi">WiFi Saja</option>
          </select>
        </div>
        <div class="field">
          <label for="cSimOp">Kartu SIM / Operator Indonesia</label>
          <select id="cSimOp" onchange="applyOperatorPreset()">
            <option value="telkomsel">Telkomsel / by.U (APN: internet)</option>
            <option value="indosat">Indosat Ooredoo / IM3 (APN: indosatgprs)</option>
            <option value="tri">Tri / 3 Indonesia (APN: 3data)</option>
            <option value="xl">XL Axiata / Live.On (APN: internet)</option>
            <option value="xlgprs">XL Alternatif (APN: www.xlgprs.net)</option>
            <option value="axis">AXIS (APN: axis)</option>
            <option value="smartfren">Smartfren (APN: smartfren4g)</option>
            <option value="custom">Custom (Isi APN Manual)</option>
          </select>
        </div>
        <div class="field"><label for="cCloudUrl">Cloud URL</label><input id="cCloudUrl"></div>
        <div class="field"><label for="cCloudIntSec">Interval Kirim ESP32 (detik)</label><input id="cCloudIntSec" type="number" min="5" max="3600" step="1"></div>
      </div>

      <details id="advApn" style="margin-top:8px;background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:10px 12px">
        <summary style="cursor:pointer;font-size:12px;font-weight:600;color:var(--muted)">Pengaturan APN &amp; Login Operator Lanjutan (Otomatis terisi)</summary>
        <div class="grid g3" style="margin-top:10px">
          <div class="field" style="margin-bottom:0"><label for="cSimApn">APN</label><input id="cSimApn" placeholder="internet"></div>
          <div class="field" style="margin-bottom:0"><label for="cSimUser">Username (kosongkan)</label><input id="cSimUser" placeholder="Kosong"></div>
          <div class="field" style="margin-bottom:0"><label for="cSimPass">Password (kosongkan)</label><input id="cSimPass" type="text" autocomplete="off" placeholder="Kosong"></div>
        </div>
      </details>

      <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;margin-top:10px">
        <input type="checkbox" id="cCloudEn" style="width:18px;height:18px"> Sinkron Cloud Otomatis
      </label>
    </div>

    <div class="card" style="margin-bottom:14px">
      <div class="card-h"><h2 style="font-size:15px">Kalibrasi Sensor Tanah</h2></div>
      <div class="grid g3">
        <div class="subcard">
          <div class="card-h"><strong style="font-size:13px">Zona 1 (Pin 32)</strong><span style="font-size:12px;color:var(--muted)">ADC <b id="cAdc1">--</b></span></div>
          <div class="field"><label for="cDry1">Kering (0%)</label><div class="row"><input type="number" id="cDry1" style="flex:1"><button class="btn sm" onclick="grab('cDry1','adc1')">Ambil</button></div></div>
          <div class="field" style="margin-bottom:0"><label for="cWet1">Basah (100%)</label><div class="row"><input type="number" id="cWet1" style="flex:1"><button class="btn sm" onclick="grab('cWet1','adc1')">Ambil</button></div></div>
        </div>
        <div class="subcard">
          <div class="card-h"><strong style="font-size:13px">Zona 2 (Pin 33)</strong><span style="font-size:12px;color:var(--muted)">ADC <b id="cAdc2">--</b></span></div>
          <div class="field"><label for="cDry2">Kering (0%)</label><div class="row"><input type="number" id="cDry2" style="flex:1"><button class="btn sm" onclick="grab('cDry2','adc2')">Ambil</button></div></div>
          <div class="field" style="margin-bottom:0"><label for="cWet2">Basah (100%)</label><div class="row"><input type="number" id="cWet2" style="flex:1"><button class="btn sm" onclick="grab('cWet2','adc2')">Ambil</button></div></div>
        </div>
        <div class="subcard">
          <div class="card-h"><strong style="font-size:13px">Zona 3 (Pin 34)</strong><span style="font-size:12px;color:var(--muted)">ADC <b id="cAdc3">--</b></span></div>
          <div class="field"><label for="cDry3">Kering (0%)</label><div class="row"><input type="number" id="cDry3" style="flex:1"><button class="btn sm" onclick="grab('cDry3','adc3')">Ambil</button></div></div>
          <div class="field" style="margin-bottom:0"><label for="cWet3">Basah (100%)</label><div class="row"><input type="number" id="cWet3" style="flex:1"><button class="btn sm" onclick="grab('cWet3','adc3')">Ambil</button></div></div>
        </div>
      </div>
    </div>

    <div class="grid g2" style="margin-bottom:14px">
      <div class="card">
        <div class="card-h"><h2 style="font-size:15px">Batas Ideal</h2></div>
        <div class="grid g2">
          <div class="field"><label for="cDryMin">Tanah Min (%)</label><input type="number" id="cDryMin"></div>
          <div class="field"><label for="cWetMax">Tanah Max (%)</label><input type="number" id="cWetMax"></div>
          <div class="field"><label for="cTempMax">Suhu Max (&deg;C)</label><input type="number" id="cTempMax"></div>
          <div class="field"><label for="cHumMax">Lembab Max (%)</label><input type="number" id="cHumMax"></div>
        </div>
        <div class="field" style="margin-bottom:0;margin-top:4px">
          <label for="cPlnTariff">Tarif Listrik PLN (Rp / kWh)</label>
          <input type="number" id="cPlnTariff" min="100" max="10000" step="0.1" placeholder="1444.7">
          <div class="row" style="gap:5px;margin-top:4px">
            <button type="button" class="btn sm" onclick="$('cPlnTariff').value='1352'">900 VA</button>
            <button type="button" class="btn sm" onclick="$('cPlnTariff').value='1444.7'">1300/2200 VA</button>
            <button type="button" class="btn sm" onclick="$('cPlnTariff').value='1699.53'">3500+ VA</button>
          </div>
        </div>
      </div>
      <div class="card">
        <div class="card-h"><h2 style="font-size:15px">Identitas</h2></div>
        <div class="grid g2">
          <div class="field"><label for="cDevId">Device ID</label><input id="cDevId"></div>
          <div class="field"><label for="cLbl1">Label 1</label><input id="cLbl1"></div>
          <div class="field"><label for="cLbl2">Label 2</label><input id="cLbl2"></div>
          <div class="field"><label for="cLbl3">Label 3</label><input id="cLbl3"></div>
        </div>
      </div>
    </div>

    <div class="row" style="justify-content:space-between">
      <button class="btn" onclick="resetCfg()">Reset Default</button>
      <button class="btn pri" onclick="saveCfg()">Simpan Pengaturan</button>
    </div>
  </div>
</div>

<script>
let liveAdc = {adc1:0, adc2:0, adc3:0};
let cfgLoaded = false;
let curRelayAuto = false;
let chartMode = 'soil';
let solChartMode = 'w';
let lastHist = [];
let lastCfg = {label_1:'Zona 1', label_2:'Zona 2', label_3:'Zona 3', soil_dry_min:30, soil_wet_max:75, temp_max:35, humidity_max:85};
let showAllHist = false;
let quickWifiOpen = false;
let wifiDirty = false;
let wasStaConnecting = false;
let toastTimer = null;

function $(id){ return document.getElementById(id); }

function switchTab(t){
  $('tabMon').className = t==='mon'?'':'hidden';
  $('tabCfg').className = t==='cfg'?'':'hidden';
  $('tMon').className = t==='mon'?'tab on':'tab';
  $('tCfg').className = t==='cfg'?'tab on':'tab';
}

function setChart(m){
  chartMode = m;
  $('chSoilBtn').className = m==='soil'?'btn sm pri':'btn sm';
  $('chAirBtn').className = m==='air'?'btn sm pri':'btn sm';
  $('chLightBtn').className = m==='light'?'btn sm pri':'btn sm';
  renderMainChart();
}

function setSolChart(m){
  solChartMode = m;
  $('solBtnW').className = m==='w'?'btn sm pri':'btn sm';
  $('solBtnV').className = m==='v'?'btn sm pri':'btn sm';
  $('solBtnA').className = m==='a'?'btn sm pri':'btn sm';
  renderSolChart();
}

function toggleHistMore(){
  showAllHist = !showAllHist;
  renderHistTable();
}

function toggleQuickWifi(force){
  quickWifiOpen = (typeof force === 'boolean') ? force : !quickWifiOpen;
  $('quickWifiBox').className = quickWifiOpen ? 'wifi-box' : 'wifi-box hidden';
  if(quickWifiOpen){
    $('qStaSsid').focus();
  }
}

function syncWifiInputs(src){
  wifiDirty = true;
  if(src === 'q'){
    $('cStaSsid').value = $('qStaSsid').value;
    $('cStaPass').value = $('qStaPass').value;
  } else {
    $('qStaSsid').value = $('cStaSsid').value;
    $('qStaPass').value = $('cStaPass').value;
  }
}

function toast(ok, msg){
  const el = $('toast');
  el.className = 'toast ' + (ok?'ok':'err');
  el.textContent = msg;
  if(toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(()=>{ el.className='toast'; }, 4500);
}

function fmt2(v){
  const n = Number(v);
  return isFinite(n) ? String(Math.round((n + Number.EPSILON) * 100) / 100) : '--';
}

function fmtRp(v, signed){
  const n = Number(v);
  if(v == null || !isFinite(n)) return 'Rp --';
  const sign = n < 0 ? '-' : (signed && n > 0 ? '+' : '');
  const abs = Math.abs(n);
  if(abs === 0) return 'Rp 0';
  if(abs >= 100) return sign + 'Rp ' + Math.round(abs).toLocaleString('id-ID');
  return sign + 'Rp ' + abs.toFixed(2).replace('.', ',');
}

function grab(id, k){ $(id).value = liveAdc[k]; }

function soilBadge(v, min, max){
  if(v == null || !isFinite(Number(v))) return ['Kosong', 'b-muted', '#C9C4B8'];
  if(v < min) return ['Kering', 'b-dry', '#B42318'];
  if(v > max) return ['Basah', 'b-wet', '#1D5A8A'];
  return ['Optimal', 'b-ok', '#3B7A20'];
}

function lightInfo(lux, valid){
  if(!valid || lux == null || !isFinite(Number(lux))) return {lbl:'--', pct:0, cls:'b-muted'};
  const v = Number(lux);
  if(v < 50) return {lbl:'Gelap', pct:12, cls:'b-muted'};
  if(v < 500) return {lbl:'Teduh', pct:38, cls:'b-wet'};
  if(v < 5000) return {lbl:'Terang', pct:72, cls:'b-ok'};
  return {lbl:'Terik', pct:100, cls:'b-warn'};
}

function renderBars(csq, ok){
  const lvl = !ok ? 0 : (csq>=20?4:csq>=14?3:csq>=8?2:1);
  const hs = [25,50,75,100];
  $('sigBars').innerHTML = hs.map((h,i)=>`<span style="height:${h}%" class="${i<lvl?'on':''}"></span>`).join('');
}

function fmtHistTime(item){
  if(item.ts && item.ts > 1600000000){
    const dt = new Date((item.ts + 7 * 3600) * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())}`;
  }
  const s = Number(item.u || 0);
  const m = Math.floor(s / 60), rs = s % 60;
  return m > 0 ? `${m}m ${String(rs).padStart(2,'0')}d` : `${rs}d`;
}

function renderSvgChart(svgId, legId, series, opts){
  const svg = $(svgId);
  const leg = $(legId);
  leg.innerHTML = series.map(s=>`<span class="leg-i"><span class="leg-dot" style="background:${s.c}"></span>${s.name}</span>`).join('');
  if(!lastHist || lastHist.length < 2){
    svg.innerHTML = '<text x="230" y="96" text-anchor="middle" fill="#4E6254" font-size="12">Menunggu minimal 2 data...</text>';
    return;
  }
  const W=460, H=185, PL=38, PR=12, PT=16, PB=24;
  let minV = (opts && opts.fixedMin != null) ? opts.fixedMin : Infinity;
  let maxV = (opts && opts.fixedMax != null) ? opts.fixedMax : -Infinity;
  let validCount = 0;

  const seriesPts = series.map(s=>{
    const vals = lastHist.map(d=>{
      if(s.validKey && !d[s.validKey]) return null;
      const raw = s.fn ? s.fn(d) : d[s.k];
      const n = Number(raw);
      return (raw != null && isFinite(n)) ? n : null;
    });
    vals.forEach(v=>{
      if(v !== null){
        validCount++;
        if(opts && opts.fixedMin == null && v < minV) minV = v;
        if(opts && opts.fixedMax == null && v > maxV) maxV = v;
      }
    });
    return {s, vals};
  });

  if(validCount < 2){
    svg.innerHTML = '<text x="230" y="96" text-anchor="middle" fill="#4E6254" font-size="12">Menunggu data sensor aktif...</text>';
    return;
  }
  if(!isFinite(minV)) minV = 0;
  if(!isFinite(maxV)) maxV = 100;
  if(opts && opts.zeroBase && minV > 0) minV = 0;
  if(maxV - minV < 0.01){
    const pad = Math.max(Math.abs(maxV) * 0.2, 1);
    minV = Math.max(0, minV - pad);
    maxV = maxV + pad;
  } else if(!(opts && opts.fixedMax != null)){
    maxV = maxV + (maxV - minV) * 0.1;
  }

  let html = '';
  for(let i=0;i<=4;i++){
    const y = PT + (H-PT-PB)*(i/4);
    const lblVal = maxV - (maxV - minV)*(i/4);
    const lbl = maxV >= 1000 ? (lblVal >= 1000 ? fmt2(lblVal/1000)+'k' : String(Math.round(lblVal))) : fmt2(lblVal);
    html += `<line x1="${PL}" y1="${y.toFixed(1)}" x2="${W-PR}" y2="${y.toFixed(1)}" stroke="#ECE8DC" stroke-dasharray="3"/>`;
    html += `<text x="${PL-4}" y="${(y+3.5).toFixed(1)}" text-anchor="end" fill="#4E6254" font-size="10">${lbl}</text>`;
  }

  const firstT = fmtHistTime(lastHist[0]);
  const midT = fmtHistTime(lastHist[Math.floor(lastHist.length/2)]);
  const lastT = fmtHistTime(lastHist[lastHist.length-1]);
  html += `<text x="${PL}" y="${H-6}" fill="#4E6254" font-size="10">${firstT}</text>`;
  html += `<text x="${((PL+W-PR)/2).toFixed(1)}" y="${H-6}" text-anchor="middle" fill="#4E6254" font-size="10">${midT}</text>`;
  html += `<text x="${W-PR}" y="${H-6}" text-anchor="end" fill="#4E6254" font-size="10">${lastT}</text>`;

  const nPts = lastHist.length;
  seriesPts.forEach(({s, vals})=>{
    const coords = [];
    vals.forEach((v, idx)=>{
      if(v === null) return;
      const x = PL + (W-PL-PR)*(idx/(nPts-1));
      const ratio = (v - minV) / (maxV - minV);
      const y = (H-PB) - Math.min(Math.max(ratio, 0), 1)*(H-PT-PB);
      coords.push([x, y]);
    });
    if(coords.length < 2) return;
    const ptsStr = coords.map(p=>`${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
    if(s.fill){
      const baseY = (H-PB).toFixed(1);
      const areaPts = `${coords[0][0].toFixed(1)},${baseY} ${ptsStr} ${coords[coords.length-1][0].toFixed(1)},${baseY}`;
      html += `<polygon fill="${s.fill}" fill-opacity="0.35" points="${areaPts}"/>`;
    }
    html += `<polyline fill="none" stroke="${s.c}" stroke-width="2.2" stroke-linejoin="round" points="${ptsStr}"/>`;
  });
  svg.innerHTML = html;
}

function renderMainChart(){
  if(chartMode === 'soil'){
    renderSvgChart('chartMain', 'mainLegend', [
      {k:'s1', c:'#1F4D2E', name: lastCfg.label_1 || 'Zona 1'},
      {k:'s2', c:'#3B7A20', name: lastCfg.label_2 || 'Zona 2'},
      {k:'s3', c:'#7AA34B', name: lastCfg.label_3 || 'Zona 3'}
    ], {fixedMin:0, fixedMax:100});
  } else if(chartMode === 'air'){
    renderSvgChart('chartMain', 'mainLegend', [
      {k:'t', validKey:'dv', c:'#B42318', name:'Suhu (°C)'},
      {k:'h', validKey:'dv', c:'#1D5A8A', name:'Kelembaban (%)'}
    ], {fixedMin:0, fixedMax:100});
  } else {
    renderSvgChart('chartMain', 'mainLegend', [
      {k:'lx', validKey:'lv', c:'#D97706', fill:'#FDE68A', name:'Cahaya (lux)'}
    ], {zeroBase:true});
  }
}

function renderSolChart(){
  if(solChartMode === 'w'){
    renderSvgChart('chartSol', 'solLegend', [
      {k:'w', validKey:'pv', c:'#D97706', fill:'#FDE68A', name:'Daya Solar (W)'},
      {k:'lw', validKey:'pv', c:'#B42318', name:'Beban Rangkaian (W)'}
    ], {zeroBase:true});
  } else if(solChartMode === 'v'){
    renderSvgChart('chartSol', 'solLegend', [
      {k:'v', validKey:'pv', c:'#1F4D2E', fill:'#BBF7D0', name:'Tegangan Solar (V)'},
      {k:'lv2', validKey:'pv', c:'#1D5A8A', name:'Tegangan Rangkaian (V)'}
    ], {zeroBase:true});
  } else {
    renderSvgChart('chartSol', 'solLegend', [
      {fn:(d)=>d.ma!=null ? Number(d.ma)/1000 : null, validKey:'pv', c:'#D97706', fill:'#FDE68A', name:'Arus Solar (A)'},
      {fn:(d)=>d.lma!=null ? Number(d.lma)/1000 : null, validKey:'pv', c:'#1D5A8A', name:'Arus Beban (A)'}
    ], {zeroBase:true});
  }
}

function renderHistTable(){
  const tbody = $('histBody');
  const cnt = lastHist ? lastHist.length : 0;
  $('histCount').textContent = String(cnt);
  const moreBtn = $('btnHistMore');
  if(cnt > 8){
    moreBtn.className = 'btn sm';
    moreBtn.textContent = showAllHist ? 'Ringkas' : `Lihat semua (${cnt})`;
  } else {
    moreBtn.className = 'btn sm hidden';
  }
  if(!cnt){
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:16px">Belum ada data riwayat.</td></tr>';
    return;
  }
  const rows = lastHist.slice().reverse().slice(0, showAllHist ? 30 : 8);
  tbody.innerHTML = rows.map(r=>`<tr>
    <td style="color:var(--muted)">${fmtHistTime(r)}</td>
    <td style="font-weight:700;color:var(--brand)">${r.sa != null ? fmt2(r.sa)+'%' : '--'}</td>
    <td>${r.dv ? fmt2(r.t)+'&deg;C' : '--'}</td>
    <td>${r.dv ? fmt2(r.h)+'%' : '--'}</td>
    <td>${r.lv ? fmt2(r.lx)+' lx' : '--'}</td>
    <td>${r.pv ? `${fmt2(r.v)}V / ${fmt2(r.w)}W` : '--'}</td>
    <td>${r.lw != null ? '~'+fmt2(r.lw)+'W' : '--'}</td>
  </tr>`).join('');
}

const ID_OPERATORS = {
  telkomsel: { apn: 'internet', user: '', pass: '' },
  indosat:   { apn: 'indosatgprs', user: '', pass: '' },
  tri:       { apn: '3data', user: '', pass: '' },
  xl:        { apn: 'internet', user: '', pass: '' },
  xlgprs:    { apn: 'www.xlgprs.net', user: '', pass: '' },
  axis:      { apn: 'axis', user: '', pass: '' },
  smartfren: { apn: 'smartfren4g', user: '', pass: '' },
};

function applyOperatorPreset(){
  const op = $('cSimOp').value;
  const adv = $('advApn');
  if(op === 'custom'){ adv.open = true; return; }
  const p = ID_OPERATORS[op];
  if(p){
    $('cSimApn').value = p.apn;
    $('cSimUser').value = p.user;
    $('cSimPass').value = p.pass;
  }
}

function matchOperatorKey(apn){
  const a = (apn || '').trim().toLowerCase();
  if(a === 'internet') return 'telkomsel';
  if(a === 'indosatgprs') return 'indosat';
  if(a === '3data') return 'tri';
  if(a === 'www.xlgprs.net') return 'xlgprs';
  if(a === 'axis') return 'axis';
  if(a === 'smartfren4g') return 'smartfren';
  return 'custom';
}

function populateCfgForm(c){
  if(!c) return;
  $('cNetMode').value = c.net_mode || 'auto';
  $('cSimApn').value = c.sim_apn || 'internet';
  $('cSimOp').value = matchOperatorKey(c.sim_apn);
  $('cSimUser').value = c.sim_user || '';
  $('cSimPass').value = '';
  if(!wifiDirty){
    $('cStaSsid').value = c.sta_ssid || '';
    $('cStaPass').value = c.sta_pass || '';
    $('qStaSsid').value = c.sta_ssid || '';
    $('qStaPass').value = c.sta_pass || '';
  }
  $('cCloudUrl').value = c.cloud_url || '';
  $('cCloudIntSec').value = Math.round((c.cloud_interval_ms || 10000) / 1000);
  $('cCloudEn').checked = !!c.cloud_enabled;
  $('cDevId').value = c.device_id || 'ESP32-GH-001';
  $('cLbl1').value = c.label_1 || 'Zona 1';
  $('cLbl2').value = c.label_2 || 'Zona 2';
  $('cLbl3').value = c.label_3 || 'Zona 3';
  $('cDry1').value = c.dry_1 ?? 3200;
  $('cWet1').value = c.wet_1 ?? 1200;
  $('cDry2').value = c.dry_2 ?? 3200;
  $('cWet2').value = c.wet_2 ?? 1200;
  $('cDry3').value = c.dry_3 ?? 3200;
  $('cWet3').value = c.wet_3 ?? 1200;
  $('cDryMin').value = c.soil_dry_min ?? 30;
  $('cWetMax').value = c.soil_wet_max ?? 75;
  $('cTempMax').value = c.temp_max ?? 35;
  $('cHumMax').value = c.humidity_max ?? 85;
  $('cPlnTariff').value = c.pln_tariff_idr ?? 1444.7;
}

function updateWifiUi(j){
  const conn = !!j.sta_connected;
  const ing = !!j.sta_connecting;
  const ssid = j.sta_ssid || '';
  const diag = j.sta_diag || (conn ? ('Terhubung (' + j.sta_ip + ')') : 'Belum diatur');
  const badgeText = conn ? ('WiFi ' + j.sta_ip) : (ing ? 'Menghubungkan...' : 'WiFi Off');
  const badgeCls = 'badge ' + (conn ? 'b-ok' : (ing ? 'b-warn' : 'b-muted'));

  $('staStatus').textContent = badgeText;
  $('staStatus').className = badgeCls;
  $('staRssiTxt').textContent = (conn && j.sta_rssi) ? `${ssid} (${j.sta_rssi} dBm)` : (ssid && ing ? ssid : '');
  $('staDiagTxt').textContent = diag;

  $('cfgWifiBadge').textContent = badgeText;
  $('cfgWifiBadge').className = badgeCls;
  $('cfgWifiDiag').textContent = conn ? `Terhubung ke ${ssid || 'WiFi'} · IP ${j.sta_ip}${j.sta_rssi ? ' ('+j.sta_rssi+' dBm)' : ''}` : diag;

  $('btnQuickDisc').className = conn ? 'btn sm dan' : 'btn sm dan hidden';
  $('btnCfgDisc').className = conn ? 'btn sm dan' : 'btn sm dan hidden';
  $('btnToggleQuickWifi').textContent = quickWifiOpen ? 'Tutup' : (conn ? 'Ganti WiFi' : 'Konek WiFi');

  $('btnQuickConnect').disabled = ing;
  $('btnQuickConnect').textContent = ing ? 'Menghubungkan...' : 'Konek Sekarang';
  $('btnCfgConnect').disabled = ing;
  $('btnCfgConnect').textContent = ing ? 'Menghubungkan...' : 'Konek WiFi';

  if(wasStaConnecting && !ing){
    if(conn){
      toast(true, `Berhasil terhubung ke ${ssid || 'WiFi'} (${j.sta_ip})`);
      if(quickWifiOpen) toggleQuickWifi(false);
    } else {
      toast(false, diag || 'Gagal terhubung ke WiFi');
    }
  }
  wasStaConnecting = ing;
}

async function poll(){
  try{
    const r = await fetch('/api/sensor-data', {cache:'no-store'});
    if(!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const d = j.latest || {};
    const c = Object.assign({
      label_1:'Zona 1', label_2:'Zona 2', label_3:'Zona 3',
      soil_dry_min:30, soil_wet_max:75, temp_max:35, humidity_max:85,
      relay_auto:false, config_version:0
    }, j.config || {});
    lastCfg = c;

    $('hdrDev').textContent = j.device_id || 'ESP32-GH-001';
    $('hdrVer').textContent = 'v' + (j.config_version ?? c.config_version ?? 0);
    $('hdrClk').textContent = j.clock || ((d.uptime_s ?? 0) + 's');
    $('connStatus').textContent = 'Lokal Aktif';

    // SIM7600
    renderBars(j.sim_csq, j.sim_connected);
    $('simStatus').textContent = j.sim_connected
      ? ((j.sim_operator || '4G') + ' (CSQ ' + j.sim_csq + ')')
      : (j.sim_ready ? 'SIM ' + (j.sim_card || '') : 'Offline');
    $('simDiag').textContent = j.sim_diag || '';

    // WiFi & Cloud
    updateWifiUi(j);
    $('cloudTransport').textContent = j.cloud_transport && j.cloud_transport !== '-' ? ('Cloud · ' + j.cloud_transport) : 'Cloud';
    $('cloudStatus').textContent = j.cloud_msg || '-';

    // Hero mini tiles
    $('valTemp').textContent = d.dht_valid ? fmt2(d.temperature_C)+'°C' : '--';
    $('valHum').textContent = d.dht_valid ? fmt2(d.humidity_)+'%' : '--';
    $('valLux').textContent = d.lux_valid ? fmt2(d.light_lux)+' lx' : '--';

    // Daya (Operational Panel + Solar INA219 vs Beban Rangkaian)
    const pValid = !!(d.power_valid || d.ina_valid);
    const hasIna = !!d.ina_valid;
    const isEst = !hasIna && pValid;
    const inaHex = j.ina219_addr ? ('0x' + Number(j.ina219_addr).toString(16).toUpperCase()) : '0x40';
    const pSrcShort = !pValid ? '--' : (hasIna ? `INA219 (${inaHex})` : (d.power_source === 'esp32_sim' ? 'ESP32 + SIM (Est.)' : 'ESP32 3.3V (Est.)'));
    $('pwrLabel').textContent = hasIna ? 'Solar (INA219)' : 'Daya';
    $('pwrSrcBadge').textContent = pSrcShort;
    $('pwrSrcBadge').className = 'badge ' + (hasIna ? 'b-wet' : (pValid ? 'b-warn' : 'b-muted'));
    $('valVolt').textContent = pValid ? fmt2(d.sol_voltage_V)+' V' : '-- V';
    $('valCurr').textContent = pValid ? (isEst ? '~' : '') + fmt2(d.sol_current_mA)+' mA' : '-- mA';
    $('valPwr').textContent = pValid ? (isEst ? '~' : '') + fmt2(d.sol_power_W)+' W' : '-- W';
    const vPct = !pValid ? 0 : (
      d.power_source === 'esp32_est' ? Math.min(Math.max(((d.sol_voltage_V - 2.7)/0.7)*100, 5), 100)
      : d.power_source === 'esp32_sim' ? Math.min(Math.max(((d.sol_voltage_V - 3.3)/1.2)*100, 5), 100)
      : Math.min(Math.max((d.sol_voltage_V / 22.0)*100, 3), 100)
    );
    $('barVolt').style.width = vPct.toFixed(1) + '%';
    const subParts = [];
    if(hasIna && d.load_power_W != null) subParts.push('Beban ~' + fmt2(d.load_power_W) + 'W');
    if(d.esp_vdd_valid) subParts.push('VDD ' + fmt2(d.esp_vdd_V) + 'V');
    if(d.sim_vbat_valid) subParts.push('SIM ' + fmt2(d.sim_vbat_V) + 'V');
    $('valVsub').textContent = subParts.join(' · ');

    // Solar & Daya Monitoring + Analisis Backup
    const loadW = d.load_power_W != null ? Number(d.load_power_W) : null;
    const loadV = d.load_voltage_V != null ? Number(d.load_voltage_V) : null;
    const loadMa = d.load_current_mA != null ? Number(d.load_current_mA) : null;
    const solW = hasIna ? Number(d.sol_power_W || 0) : null;
    const netW = hasIna && d.net_power_W != null ? Number(d.net_power_W) : null;
    const ratio = hasIna && d.backup_ratio_pct != null ? Number(d.backup_ratio_pct) : null;
    const solWh = Number(j.solar_energy_wh ?? j.energy_wh ?? 0);
    const loadWh = Number(j.load_energy_wh ?? 0);

    $('solSrcBadge').textContent = hasIna ? `Solar INA219 (${inaHex}) vs Beban Est.` : pSrcShort;
    $('solSrcBadge').className = 'badge ' + (hasIna ? 'b-wet' : 'b-warn');
    $('solLiveBadge').textContent = hasIna ? 'INA219 Aktif' : 'INA219 Belum Terdeteksi';
    $('solLiveBadge').className = 'badge ' + (hasIna ? 'b-ok' : 'b-warn');
    $('solDesc').textContent = hasIna
      ? 'Membandingkan daya masuk Solar Panel (sensor INA219 nyata) terhadap kebutuhan daya rangkaian ESP32.'
      : 'INA219 belum terdeteksi di bus I2C (SDA=21, SCL=22). Menampilkan estimasi beban rangkaian.';

    const bBadge = $('backupBadge');
    const barBk = $('barBackup');
    if(!hasIna){
      bBadge.textContent = 'INA219 Belum Terdeteksi'; bBadge.className = 'badge b-muted';
      $('backupSummary').textContent = `Solar -- W  vs  Beban ~${loadW!=null?fmt2(loadW):'--'} W`;
      $('backupEnergy').textContent = `Energi sesi: Beban ~${fmt2(loadWh)} Wh`;
      $('backupNote').textContent = 'Pastikan kabel VCC(3.3V), GND, SDA(21), SCL(22) INA219 terpasang.';
      $('backupRatioTxt').textContent = 'Rasio: --%';
      barBk.style.width = '0%';
    } else {
      const st = d.backup_status || (netW >= 0 ? 'surplus' : 'deficit');
      if(st === 'surplus'){
        bBadge.textContent = 'Mampu Backup (Surplus)'; bBadge.className = 'badge b-ok';
        barBk.style.background = '#3B7A20';
        $('backupNote').textContent = 'Daya solar melebihi kebutuhan rangkaian (kelebihan mengisi baterai).';
      } else if(st === 'balanced'){
        bBadge.textContent = 'Seimbang (Pas-pasan)'; bBadge.className = 'badge b-warn';
        barBk.style.background = '#D97706';
        $('backupNote').textContent = 'Daya solar hampir sama dengan kebutuhan beban rangkaian.';
      } else {
        bBadge.textContent = 'Belum Cukup (Defisit)'; bBadge.className = 'badge b-dry';
        barBk.style.background = '#B42318';
        $('backupNote').textContent = 'Daya solar kurang dari beban rangkaian, kekurangan ditopang baterai.';
      }
      const sign = netW >= 0 ? '+' : '';
      $('backupSummary').textContent = `Solar ${fmt2(solW)} W  vs  Beban ~${fmt2(loadW)} W (${sign}${fmt2(netW)} W)`;
      const netWh = solWh - loadWh;
      $('backupEnergy').textContent = `Energi: Solar ${fmt2(solWh)} Wh · Beban ~${fmt2(loadWh)} Wh (${netWh>=0?'+':''}${fmt2(netWh)} Wh)`;
      $('backupRatioTxt').textContent = `Cakupan Solar: ${fmt2(ratio)}%`;
      barBk.style.width = Math.min(Math.max(ratio || 0, 0), 100).toFixed(1) + '%';
    }
    $('inaRevWarn').className = d.ina_reversed ? '' : 'hidden';

    $('solVTtl').textContent = hasIna ? 'Tegangan Solar (INA219)' : 'Tegangan Rangkaian';
    $('solVVal').textContent = pValid ? fmt2(d.sol_voltage_V) : '--';
    $('solVNote').textContent = pValid ? `Arus: ${isEst?'~':''}${fmt2(d.sol_current_mA)} mA (${fmt2(Number(d.sol_current_mA)/1000)} A)` : '-- mA';

    $('solWTtl').textContent = hasIna ? 'Daya Masuk Solar' : 'Daya Solar (Menunggu)';
    $('solWVal').textContent = hasIna ? fmt2(solW) : '--';
    $('solWNote').textContent = hasIna ? `Energi masuk: ${fmt2(solWh)} Wh` : 'Pasang INA219 di jalur + solar';

    $('loadWTtl').textContent = 'Daya Beban Rangkaian';
    $('loadWVal').textContent = loadW != null ? '~' + fmt2(loadW) : '--';
    $('loadWNote').textContent = loadV != null ? `${fmt2(loadV)} V · ~${fmt2(loadMa)} mA · ${fmt2(loadWh)} Wh` : '--';

    if(hasIna && netW != null){
      $('netWVal').textContent = (netW >= 0 ? '+' : '') + fmt2(netW);
      $('netWVal').style.color = netW >= 0 ? 'var(--accent)' : 'var(--danger)';
      $('netWNote').textContent = `Rasio ${fmt2(ratio)}% · ${netW >= 0 ? 'Surplus' : 'Defisit'}`;
    } else {
      $('netWVal').textContent = '--';
      $('netWVal').style.color = 'var(--fg)';
      $('netWNote').textContent = 'Solar − Beban';
    }

    // Konversi Penghematan Rupiah & Estimasi Per Hari / Per Bulan dari DATA REAL
    const tariff = Number(c.pln_tariff_idr || 1444.7);
    $('rpTariffBadge').textContent = 'Rp ' + tariff.toLocaleString('id-ID', {maximumFractionDigits:2}) + '/kWh';
    const histArr = j.history || [];
    const realSolPts = histArr.filter(x => x.iv && x.w != null && isFinite(Number(x.w))).map(x => Number(x.w));
    const avgSolW = realSolPts.length > 0
      ? (realSolPts.reduce((a,b)=>a+b,0) / realSolPts.length)
      : (hasIna && solW != null ? solW : null);
    const realLoadPts = histArr.filter(x => x.lw != null && isFinite(Number(x.lw))).map(x => Number(x.lw));
    const avgLoadW = realLoadPts.length > 0
      ? (realLoadPts.reduce((a,b)=>a+b,0) / realLoadPts.length)
      : loadW;

    $('rpAvgRealNote').textContent = `Rata-rata real: Solar ${avgSolW!=null?fmt2(avgSolW)+' W':'--'} (${realSolPts.length} data) · Beban ~${avgLoadW!=null?fmt2(avgLoadW)+' W':'--'} (${realLoadPts.length} data)`;

    const solRpAct = (solWh / 1000) * tariff;
    const loadRpAct = (loadWh / 1000) * tariff;
    const netRpAct = solRpAct - loadRpAct;
    $('rpSolActual').textContent = hasIna ? fmtRp(solRpAct) : 'Rp --';
    $('rpSolActualNote').textContent = hasIna ? `Solar: ${fmt2(solWh)} Wh (${fmt2(solWh/1000)} kWh)` : 'Menunggu INA219';
    $('rpActLoadNote').innerHTML = `Beban PLN: <b>${fmtRp(loadRpAct)}</b> (${fmt2(loadWh)} Wh)` + (hasIna ? `<br>Selisih: <b style="color:${netRpAct>=0?'var(--accent)':'var(--danger)'}">${fmtRp(netRpAct, true)}</b>` : '');

    const daySolWh = avgSolW != null ? Math.max(solWh, avgSolW * 5) : null;
    const daySolRp = daySolWh != null ? (daySolWh / 1000) * tariff : null;
    const dayLoadWh = avgLoadW != null ? Math.max(loadWh, avgLoadW * 24) : null;
    const dayLoadRp = dayLoadWh != null ? (dayLoadWh / 1000) * tariff : null;
    const dayNetRp = (daySolRp != null && dayLoadRp != null) ? (daySolRp - dayLoadRp) : null;
    $('rpSolDay').textContent = daySolRp != null ? (fmtRp(daySolRp) + '/hari') : 'Rp --';
    $('rpSolDayNote').textContent = daySolWh != null ? `Solar: ${fmt2(daySolWh)} Wh/hari (5 jam/hari)` : 'Menunggu INA219';
    $('rpDayLoadNote').innerHTML = `Beban PLN: <b>${dayLoadRp!=null?fmtRp(dayLoadRp)+'/hari':'Rp --'}</b>${dayLoadWh!=null?' ('+fmt2(dayLoadWh)+' Wh)':''}` + (dayNetRp != null ? `<br>Selisih: <b style="color:${dayNetRp>=0?'var(--accent)':'var(--danger)'}">${fmtRp(dayNetRp, true)}/hari</b>` : '');

    const monSolKwh = daySolWh != null ? (daySolWh * 30) / 1000 : null;
    const monSolRp = daySolRp != null ? daySolRp * 30 : null;
    const yrSolRp = daySolRp != null ? daySolRp * 365 : null;
    const monLoadKwh = dayLoadWh != null ? (dayLoadWh * 30) / 1000 : null;
    const monLoadRp = dayLoadRp != null ? dayLoadRp * 30 : null;
    const monNetRp = (monSolRp != null && monLoadRp != null) ? (monSolRp - monLoadRp) : null;
    $('rpSolMonth').textContent = monSolRp != null ? (fmtRp(monSolRp) + '/bln') : 'Rp --';
    $('rpSolYearNote').textContent = monSolKwh != null ? `Solar: ${fmt2(monSolKwh)} kWh/bln · ~${fmtRp(yrSolRp)}/thn` : 'Menunggu INA219';
    $('rpLoadMonthNote').innerHTML = `Beban PLN: <b>${monLoadRp!=null?fmtRp(monLoadRp)+'/bln':'Rp --'}</b>${monLoadKwh!=null?' ('+fmt2(monLoadKwh)+' kWh)':''}` + (monNetRp != null ? `<br>Selisih: <b style="color:${monNetRp>=0?'var(--accent)':'var(--danger)'}">${fmtRp(monNetRp, true)}/bln</b>` : '');

    $('solChartTitle').textContent = 'Kurva Daya Solar vs Beban Rangkaian';

    // Relay & Pump Mode
    const rb = $('rlyBadge');
    rb.textContent = d.relay_on ? 'ON' : 'OFF';
    rb.className = 'badge ' + (d.relay_on ? 'b-ok' : 'b-muted');
    curRelayAuto = !!c.relay_auto;
    const pm = j.pump_mode || 'local';
    const pmLabel = pm === 'ai' ? 'AI' : (pm === 'manual' ? 'Cloud' : (curRelayAuto ? 'Auto' : 'Lokal'));
    $('pumpModeBadge').textContent = pmLabel;
    $('pumpModeBadge').className = 'badge ' + (pm === 'ai' || curRelayAuto ? 'b-ok' : 'b-muted');
    const ba = $('btnAuto');
    ba.textContent = curRelayAuto ? 'Auto ON' : 'Auto';
    ba.className = curRelayAuto ? 'btn sm pri' : 'btn sm';

    // Radial gauge & overall status
    const avg = Math.min(Math.max(Number(d.soil_moisture || 0), 0), 100);
    const arc = $('gArc');
    arc.setAttribute('stroke-dasharray', `${(avg/100*245).toFixed(1)} 327`);
    arc.setAttribute('stroke', avg < c.soil_dry_min ? '#F97066' : avg > c.soil_wet_max ? '#60A5FA' : '#A3E635');
    $('vAvg').textContent = fmt2(avg) + '%';

    const ov = $('ovBadge');
    if(avg < c.soil_dry_min){ ov.textContent='Perlu Siram'; ov.className='badge b-dry'; }
    else if(d.dht_valid && d.temperature_C > c.temp_max){ ov.textContent='Suhu Tinggi'; ov.className='badge b-warn'; }
    else { ov.textContent='Kondisi Optimal'; ov.className='badge b-ok'; }

    // Soil cards (1-3 asli + target band 4-5 dummy)
    liveAdc = {adc1:d.soil_adc_1 ?? 0, adc2:d.soil_adc_2 ?? 0, adc3:d.soil_adc_3 ?? 0};
    $('cAdc1').textContent = liveAdc.adc1;
    $('cAdc2').textContent = liveAdc.adc2;
    $('cAdc3').textContent = liveAdc.adc3;

    [[1,d.soil_moisture_1,d.soil_adc_1,c.label_1],
     [2,d.soil_moisture_2,d.soil_adc_2,c.label_2],
     [3,d.soil_moisture_3,d.soil_adc_3,c.label_3]].forEach(([i,v,adc,lbl])=>{
      const [txt,cls,col] = soilBadge(v, c.soil_dry_min, c.soil_wet_max);
      $('lbl'+i).textContent = lbl;
      $('vS'+i).textContent = fmt2(v) + '%';
      $('adc'+i).textContent = adc ?? '--';
      const b = $('bS'+i); b.textContent=txt; b.className='badge '+cls;
      const bar = $('bar'+i); bar.style.width = Math.min(Math.max(Number(v||0),0),100)+'%'; bar.style.background=col;
      const bd = $('band'+i); bd.style.left=c.soil_dry_min+'%'; bd.style.width=Math.max(c.soil_wet_max-c.soil_dry_min,4)+'%';
    });
    [4,5].forEach(i=>{
      const bd = $('band'+i);
      if(bd){ bd.style.left=c.soil_dry_min+'%'; bd.style.width=Math.max(c.soil_wet_max-c.soil_dry_min,4)+'%'; }
    });
    $('targetRange').textContent = `Ideal ${c.soil_dry_min}% - ${c.soil_wet_max}%`;

    // Microclimate & Light detail cards
    $('dhtPinTxt').textContent = `DHT22 (GPIO ${j.dht_pin ?? 18}) · ${d.dht_valid ? 'Aktif' : 'Menunggu'}`;
    $('vTempCard').textContent = d.dht_valid ? fmt2(d.temperature_C)+'°C' : '--';
    $('vHumCard').textContent = d.dht_valid ? fmt2(d.humidity_)+'%' : '--';
    $('tempMaxTxt').textContent = `Max ${c.temp_max}°C`;
    $('humMaxTxt').textContent = `Max ${c.humidity_max}%`;
    const bAir = $('bAir');
    if(!d.dht_valid){ bAir.textContent='Menunggu'; bAir.className='badge b-muted'; }
    else if(d.temperature_C > c.temp_max){ bAir.textContent='Suhu Tinggi'; bAir.className='badge b-dry'; }
    else if(d.humidity_ > c.humidity_max){ bAir.textContent='Lembab Tinggi'; bAir.className='badge b-warn'; }
    else { bAir.textContent='Normal'; bAir.className='badge b-ok'; }

    const li = lightInfo(d.light_lux, d.lux_valid);
    $('vLuxCard').innerHTML = (d.lux_valid ? fmt2(d.light_lux) : '--') + ' <span style="font-size:14px;font-weight:600;color:var(--muted)">lux</span>';
    $('bLux').textContent = li.lbl;
    $('bLux').className = 'badge ' + li.cls;
    $('barLux').style.width = li.pct + '%';
    $('luxNote').textContent = d.lux_valid ? 'BH1750 I2C Aktif' : 'Sensor BH1750 belum terbaca';

    // pH Dummy card
    const rawPh = (d.ph_valid && d.ph != null) ? Number(d.ph) : (d.soil_ph != null ? Number(d.soil_ph) : null);
    const bPh = $('bPh');
    const barPh = $('barPh');
    if(rawPh !== null && isFinite(rawPh)){
      const clampedPh = Math.min(Math.max(rawPh, 0), 14);
      $('vPh').textContent = fmt2(clampedPh);
      const [ptxt,pcls,pcol] = clampedPh < 5.5 ? ['Asam','b-dry','#B42318'] : clampedPh > 7.5 ? ['Basa','b-wet','#1D5A8A'] : ['Optimal','b-ok','#3B7A20'];
      bPh.textContent = ptxt; bPh.className = 'badge ' + pcls;
      barPh.style.width = ((clampedPh / 14) * 100).toFixed(1) + '%';
      barPh.style.background = pcol;
      $('phNote').textContent = 'Ideal 5.5 - 7.5 pH';
    } else {
      $('vPh').textContent = '--';
      bPh.textContent = 'Belum terpasang'; bPh.className = 'badge b-muted';
      barPh.style.width = '0%';
      $('phNote').textContent = 'Ideal 5.5 - 7.5 pH · Sensor belum terpasang';
    }

    lastHist = j.history || [];
    renderSolChart();
    renderMainChart();
    renderHistTable();

    if(!cfgLoaded && j.config){ populateCfgForm(c); cfgLoaded = true; }
  }catch(e){
    $('connStatus').textContent = 'Menghubungkan...';
  }
}

async function connectWifiFrom(src){
  const ssid = (src === 'q' ? $('qStaSsid').value : $('cStaSsid').value).trim();
  const pass = (src === 'q' ? $('qStaPass').value : $('cStaPass').value);
  if(!ssid){
    toast(false, 'Isi atau pilih nama WiFi (SSID) terlebih dahulu');
    return;
  }
  syncWifiInputs(src);
  $('btnQuickConnect').disabled = true;
  $('btnCfgConnect').disabled = true;
  $('btnQuickConnect').textContent = 'Menghubungkan...';
  $('btnCfgConnect').textContent = 'Menghubungkan...';
  toast(true, 'Menghubungkan ESP32 ke ' + ssid + '...');
  try{
    const r = await fetch('/api/wifi-connect', {
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ssid, pass})
    });
    const j = await r.json();
    if(j.success){
      wifiDirty = false;
      wasStaConnecting = true;
      toast(true, j.message || ('Menghubungkan ke ' + ssid + '...'));
      setTimeout(poll, 1200);
    } else {
      toast(false, j.message || 'Gagal menyambung WiFi');
      poll();
    }
  }catch(e){
    toast(false, 'Gagal menghubungi ESP32');
    poll();
  }
}

async function disconnectWifi(){
  try{
    const r = await fetch('/api/wifi-disconnect', {method:'POST'});
    const j = await r.json();
    toast(!!j.success, j.message || 'WiFi diputuskan');
    poll();
  }catch(e){ toast(false, 'Gagal memutuskan WiFi'); }
}

async function setRelay(on){
  try{
    const r = await fetch('/api/relay',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({on})});
    const j = await r.json();
    if(j.success){ toast(true,'Pompa ' + (j.relay_on?'ON':'OFF')); poll(); }
  }catch(e){ toast(false,'Gagal mengubah relay'); }
}

async function toggleAuto(){
  try{
    const r = await fetch('/api/relay',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({auto:!curRelayAuto})});
    const j = await r.json();
    if(j.success){ toast(true,'Auto Relay ' + (j.relay_auto?'ON':'OFF')); poll(); }
  }catch(e){ toast(false,'Gagal mengubah mode'); }
}

async function saveCfg(){
  const numVal = (id) => {
    const raw = $(id).value;
    return raw === '' ? undefined : Number(raw);
  };
  const payload = {
    net_mode: $('cNetMode').value,
    sim_apn: $('cSimApn').value.trim(),
    sim_user: $('cSimUser').value.trim(),
    sim_pass: $('cSimPass').value,
    sta_ssid: $('cStaSsid').value.trim(),
    sta_pass: $('cStaPass').value,
    cloud_url: $('cCloudUrl').value.trim(),
    cloud_enabled: $('cCloudEn').checked,
    device_id: $('cDevId').value.trim(),
    label_1: $('cLbl1').value,
    label_2: $('cLbl2').value,
    label_3: $('cLbl3').value,
  };
  const intSec = numVal('cCloudIntSec');
  if(intSec !== undefined && !isNaN(intSec)) payload.cloud_interval_sec = Math.round(intSec);
  const optNums = [
    ['dry_1','cDry1'],['wet_1','cWet1'],
    ['dry_2','cDry2'],['wet_2','cWet2'],
    ['dry_3','cDry3'],['wet_3','cWet3'],
    ['soil_dry_min','cDryMin'],['soil_wet_max','cWetMax'],
    ['temp_max','cTempMax'],['humidity_max','cHumMax'],
    ['pln_tariff_idr','cPlnTariff']
  ];
  optNums.forEach(([k,id])=>{ const v = numVal(id); if(v !== undefined && !isNaN(v)) payload[k] = v; });
  try{
    const r = await fetch('/api/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
    const j = await r.json();
    if(j.success){ wifiDirty = false; populateCfgForm(j.config); toast(true,'Tersimpan di ESP32'); poll(); }
    else toast(false,'Gagal menyimpan');
  }catch(e){ toast(false,'Koneksi terputus'); }
}

async function fetchNowLocal(){
  const btn = $('btnFetchNow');
  if(btn) btn.disabled = true;
  toast(true,'Mengambil data sensor sekarang...');
  try{
    const r = await fetch('/api/fetch-now',{method:'POST'});
    const j = await r.json();
    await poll();
    toast(!!j.success, j.message || 'Data terbaru diperbarui');
  }catch(e){ toast(false,'Gagal mengambil data'); }
  finally{ if(btn) btn.disabled = false; }
}

async function testCloud(){
  toast(true,'Mengirim data...');
  try{
    const r = await fetch('/api/cloud-test',{method:'POST'});
    const j = await r.json();
    toast(j.success, j.message || 'Selesai');
    poll();
  }catch(e){ toast(false,'Gagal kirim'); }
}

async function testSim(){
  toast(true,'Mengecek & menyambung SIM7600G-H...');
  try{
    const r = await fetch('/api/sim-reconnect',{method:'POST'});
    const j = await r.json();
    toast(j.success, j.message || 'Selesai');
    poll();
  }catch(e){ toast(false,'Gagal tes SIM7600'); }
}

async function scanWifi(listId, ssidInputId, passInputId){
  const box = $(listId || 'wifiList');
  box.innerHTML = '<span style="font-size:12px;color:var(--muted)">Memindai WiFi 2.4GHz...</span>';
  try{
    const r = await fetch('/api/wifi-scan', {cache:'no-store'});
    const j = await r.json();
    if(!j.networks || !j.networks.length){
      box.innerHTML = '<span style="font-size:12px;color:var(--muted)">Tidak ada WiFi 2.4GHz ditemukan</span>';
      return;
    }
    box.innerHTML = '';
    j.networks.forEach(n=>{
      if(!n.ssid) return;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn sm';
      b.textContent = n.ssid + (n.open ? ' (Terbuka)' : '') + ' (' + n.rssi + ' dBm)';
      b.onclick = ()=>{
        $(ssidInputId || 'cStaSsid').value = n.ssid;
        syncWifiInputs(ssidInputId === 'qStaSsid' ? 'q' : 'c');
        if(n.open && passInputId){
          $(passInputId).value = '';
          syncWifiInputs(ssidInputId === 'qStaSsid' ? 'q' : 'c');
        }
        toast(true,'Dipilih: ' + n.ssid + (n.open ? ' — klik Konek' : ' — isi password lalu klik Konek'));
        if(passInputId && !n.open) $(passInputId).focus();
      };
      box.appendChild(b);
    });
  }catch(e){ box.innerHTML = '<span style="font-size:12px;color:var(--danger)">Gagal scan WiFi</span>'; }
}

async function resetCfg(){
  try{
    const r = await fetch('/api/config/reset',{method:'POST'});
    const j = await r.json();
    if(j.success){ wifiDirty = false; populateCfgForm(j.config); toast(true,'Dikembalikan ke default'); poll(); }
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
  delay(300);

  loadConfig();

  // Konfigurasi ADC 12-bit penuh (0 - 3.3V -> 0 - 4095) untuk 3 sensor tanah
  analogReadResolution(12);
  analogSetAttenuation(ADC_11db);
  pinMode(PIN_SOIL_1, INPUT);
  pinMode(PIN_SOIL_2, INPUT);
  pinMode(PIN_SOIL_3, INPUT);

  // Relay default OFF saat boot (tulis level non-aktif sebelum OUTPUT agar active-low tidak berkedip ON)
  digitalWrite(RELAY_PIN, RELAY_ACTIVE_LOW ? HIGH : LOW);
  pinMode(RELAY_PIN, OUTPUT);
  setRelayOutput(false);
  // Pulihkan perintah pompa terakhir dari web (mode manual/AI) setelah restart
  if ((cfg.pumpMode == "manual" || cfg.pumpMode == "ai") && cfg.cloudPumpOn) {
    setRelayOutput(true);
    Serial.println("[PUMP] Memulihkan perintah cloud: ON (" + cfg.pumpMode + ")");
  }

  // Inisialisasi I2C Bersama (SDA=21, SCL=22 @ 50kHz + Bus Recovery) & Sensor
  initI2CBus();
  scanI2CBus();

  dht18.begin();
  dht4.begin();
  delay(2200); // Warmup wajib DHT22 >= 2 detik sebelum pembacaan pertama
  // Deteksi awal DHT22 di GPIO 18 lalu GPIO 4
  if (!isnan(dht18.readTemperature())) {
    activeDhtPin = DHTPIN_PRIMARY;
    Serial.println("[DHT22] Terdeteksi di GPIO 18");
  } else if (!isnan(dht4.readTemperature())) {
    activeDhtPin = DHTPIN_ALT;
    Serial.println("[DHT22] Terdeteksi di GPIO 4");
  } else {
    Serial.println("[DHT22] Belum merespons di GPIO 18 maupun GPIO 4 (cek kabel VCC/GND/DATA)");
  }

  rtcOk = rtc.begin();
  if (!rtcOk) {
    Serial.println("[I2C] RTC DS3231 tidak terdeteksi.");
  } else if (rtc.lostPower()) {
    Serial.println("[I2C] RTC kehilangan daya, set ke waktu kompilasi (konversi ke UTC).");
    rtc.adjust(DateTime(F(__DATE__), F(__TIME__)) - TimeSpan(0, 7, 0, 0));
  }

  if (!initBH1750()) {
    Serial.println("[I2C] BH1750 tidak terdeteksi di 0x23 maupun 0x5C (cek VCC 3.3V, GND, SDA=21, SCL=22).");
  }

  if (!initINA219()) {
    Serial.println("[I2C] INA219 tidak terdeteksi di 0x40/0x41/0x44/0x45 (cek VCC 3.3V, GND, SDA=21, SCL=22).");
  }

  initLcdDisplay();
  if (lcdOk) {
    lcdPrintRow(0, "== ATAMAGRI SMART ==");
    lcdPrintRow(1, "  Greenhouse System");
    lcdPrintRow(2, "Menyiapkan sensor...");
    lcdPrintRow(3, "WiFi: atamagri.gh");
  }

  // Mode WiFi Hybrid: Local AP (http://atamagri.gh) + STA opsional
  // Kunci channel AP & matikan autoReconnect STA agar SSID Atamagri-Greenhouse selalu muncul stabil!
  WiFi.persistent(false);
  WiFi.setAutoReconnect(false);
  WiFi.setSleep(false);
  WiFi.onEvent(onWiFiEvent);
  WiFi.mode(WIFI_AP_STA);
  bool apStarted = WiFi.softAP(AP_SSID, AP_PASS, 1, 0, 4);
  delay(250);

  IPAddress apIP = WiFi.softAPIP();
  Serial.println("\n[AP] SoftAP '" + String(AP_SSID) + "' " + (apStarted ? "AKTIF" : "GAGAL") + " | IP: " + apIP.toString());

  dnsServer.setErrorReplyCode(DNSReplyCode::NoError);
  dnsServer.start(DNS_PORT, "*", apIP);

  if (MDNS.begin("atamagri")) {
    MDNS.addService("http", "tcp", 80);
  }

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
  server.on("/api/fetch-now", HTTP_POST, handleApiFetchNow);
  server.on("/api/fetch-now", HTTP_OPTIONS, []() { sendCorsHeaders(); server.send(200); });
  server.on("/api/sim-reconnect", HTTP_POST, handleApiSimReconnect);
  server.on("/api/sim-reconnect", HTTP_OPTIONS, []() { sendCorsHeaders(); server.send(200); });
  server.on("/api/wifi-scan", HTTP_GET, handleApiWifiScan);
  server.on("/api/wifi-scan", HTTP_OPTIONS, []() { sendCorsHeaders(); server.send(200); });
  server.on("/api/wifi-connect", HTTP_POST, handleApiWifiConnect);
  server.on("/api/wifi-connect", HTTP_OPTIONS, []() { sendCorsHeaders(); server.send(200); });
  server.on("/api/wifi-disconnect", HTTP_POST, handleApiWifiDisconnect);
  server.on("/api/wifi-disconnect", HTTP_OPTIONS, []() { sendCorsHeaders(); server.send(200); });
  server.on("/api/relay", HTTP_POST, handleApiRelay);
  server.on("/api/relay", HTTP_OPTIONS, []() { sendCorsHeaders(); server.send(200); });
  server.onNotFound([]() {
    server.sendHeader("Location", String("http://") + LOCAL_DOMAIN + "/", true);
    server.send(302, "text/plain", "");
  });
  server.begin();

  connectStaWiFi();

  // Inisialisasi SIM7600G-H setelah AP & WebServer aktif
  if (cfg.netMode != "wifi") {
    initAndConnectSim7600(true);
  }

  Serial.println("\n=== ATAMAGRI GREENHOUSE (ESP32 + SIM7600G-H 4G + AP) ===");
  Serial.print("Local WiFi : "); Serial.println(AP_SSID);
  Serial.print("Local URL  : http://"); Serial.println(LOCAL_DOMAIN);
  Serial.print("Local IP   : http://"); Serial.println(apIP);
  Serial.print("Cloud API  : "); Serial.println(cfg.cloudUrl);
  Serial.print("Cloud Intv : "); Serial.print(cfg.cloudIntervalMs / 1000); Serial.println(" detik (Timestamp WIB UTC+7)");
  Serial.printf("Kalibrasi  : S1(%d..%d) S2(%d..%d) S3(%d..%d)\n", cfg.dry1, cfg.wet1, cfg.dry2, cfg.wet2, cfg.dry3, cfg.wet3);
  Serial.println("Pins: Soil=32,33,34 | DHT22=18/4 | Relay=19 | I2C=21,22 (50kHz) | SIM=RX16,TX17,PWR5");
  Serial.println("-------------------------------------------------");

  // Re-sinkronisasi LCD setelah WiFi AP/STA & SIM aktif (mencegah random char / shift akibat lonjakan arus saat boot)
  if (lcdOk) {
    resyncLcd4Bit();
    lcd.clear();
    delay(3);
  }

  readSensors();
  updateLcdDisplay();

  // Jika 4G SIM7600 atau WiFi sudah siap saat boot, langsung kirim 1x telemetri uji ke Cloud
  if (cfg.cloudEnabled && (simGprsConnected || WiFi.status() == WL_CONNECTED)) {
    lastCloudSendMs = millis();
    sendToCloud();
  }
}

void loop() {
  dnsServer.processNextRequest();
  server.handleClient();
  maintainStaWiFi();

  // Serial AT Passthrough untuk diagnostik cepat (ketik AT... di Serial Monitor)
  if (Serial.available()) {
    String cmd = Serial.readStringUntil('\n');
    cmd.trim();
    if (cmd.startsWith("AT") || cmd.startsWith("at")) {
      Serial.println("[AT>>] " + cmd);
      String r = sendRawAT(cmd.c_str(), 10000);
      Serial.println("[AT<<] " + r);
    }
  }

  unsigned long now = millis();

  // 1. Baca semua sensor setiap 2 detik
  if (now - lastReadMs >= READ_INTERVAL_MS) {
    lastReadMs = now;
    readSensors();
  }

  // 2. Rotasi halaman LCD setiap 4 detik (termasuk auto-detect jika LCD sempat dilepas)
  if (now - lastLcdMs >= LCD_INTERVAL_MS) {
    lastLcdMs = now;
    updateLcdDisplay();
  }

  // 3. Reconnect WiFi STA berkala (setiap 60 detik, max 10 detik scan agar AP tetap stabil)
  if (cfg.netMode != "sim" && cfg.staSsid.length() > 0 && WiFi.status() != WL_CONNECTED && !staConnecting && (now - lastStaRetryMs >= 60000)) {
    connectStaWiFi();
  }

  // 4. Refresh status & reconnect SIM7600G-H (interval 90 detik agar tidak memblokir WebServer AP)
  if (cfg.netMode != "wifi") {
    if (simModemReady && (now - lastSimPollMs >= 20000)) {
      lastSimPollMs = now;
      refreshSimStatus();
    }
    if (forceSimReconnect || (!simGprsConnected && (now - lastSimRetryMs >= 90000))) {
      bool pulse = forceSimReconnect;
      forceSimReconnect = false;
      initAndConnectSim7600(pulse);
    }
  }

  // 5. Kirim telemetri ke Cloud secara berkala
  if (cfg.cloudEnabled) {
    bool wifiReady = (WiFi.status() == WL_CONNECTED);
    bool simReady = (simModemReady && simGprsConnected);
    bool hasInternet = (cfg.netMode == "sim") ? simReady : (cfg.netMode == "wifi" ? wifiReady : (wifiReady || simReady));
    if (hasInternet) {
      if (now - lastCloudSendMs >= cfg.cloudIntervalMs) {
        lastCloudSendMs = now;
        lastCmdPollMs = now;
        sendToCloud();
      } else {
        // 6. Cek perintah ringan dari website ("Ambil Data Sekarang" / perubahan config) saat menunggu interval kirim
        unsigned long cmdInterval = (wifiReady && cfg.netMode != "sim") ? CMD_POLL_WIFI_MS : CMD_POLL_SIM_MS;
        unsigned long remainingMs = cfg.cloudIntervalMs - (now - lastCloudSendMs);
        if (remainingMs > 3000UL && (now - lastCmdPollMs >= cmdInterval)) {
          lastCmdPollMs = now;
          pollCloudCommand();
        }
      }
    }
  }
}
