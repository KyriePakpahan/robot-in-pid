#include "gps.h"
#include <Arduino.h>
#include <math.h>
#include "config.h"
#include "nmea.h"
#include "ubx.h"

static SemaphoreHandle_t mtx;
static GpsData data = {0, 0, 99.9f, 0, 0, 0.0f, 0.0f, false, 0, 0};
static GpsData extData = {0, 0, 99.9f, 0, 0, 0.0f, 0.0f, false, 0, 0};
static uint32_t extLastMs = 0;
static bool ringFromExt = false;
static GpsMode mode = GpsMode::OFF;
static int gsaFix = 0;
static uint32_t gsaMs = 0;
static uint32_t rxBytesTotal = 0;
static uint32_t nmeaSentenceTotal = 0;
static uint32_t lastNmeaMs = 0;

// Fix terbaru yang lolos gerbang kualitas, untuk rata-rata SET_HOME.
struct Sample { double lat, lon; uint32_t ms; };
static Sample ring[cfg::HOME_SAMPLES];
static int ringCount = 0, ringHead = 0;

static HardwareSerial &uart = Serial2;

const char *gpsModeName(GpsMode m) {
  switch (m) {
    case GpsMode::PHONE_GPS: return "PHONE_GPS";
    case GpsMode::UBX_5HZ: return "UBX_5HZ";
    case GpsMode::NMEA_1HZ: return "NMEA_1HZ";
    default: return "OFF";
  }
}

// ---------- Konfigurasi UBX ----------

static void sendUbx(const uint8_t *msg, size_t n) {
  uart.write(msg, n);
  uart.flush();
}

// Tunggu UBX-ACK-ACK (B5 62 05 01 02 00 cls id) untuk pesan konfigurasi (cls, id).
static bool waitAck(uint8_t cls, uint8_t id, uint32_t timeoutMs) {
  const uint8_t want[8] = {0xB5, 0x62, 0x05, 0x01, 0x02, 0x00, cls, id};
  uint8_t win[8] = {};
  uint32_t t0 = millis();
  while (millis() - t0 < timeoutMs) {
    while (uart.available()) {
      memmove(win, win + 1, 7);
      win[7] = (uint8_t)uart.read();
      if (memcmp(win, want, 8) == 0) return true;
    }
    vTaskDelay(1);
  }
  return false;
}

static void openUart(uint32_t baud) {
  uart.end();
  uart.setRxBufferSize(1024);
  uart.begin(baud, SERIAL_8N1, cfg::GPS_RX_PIN, cfg::GPS_TX_PIN);
  vTaskDelay(pdMS_TO_TICKS(50));
  while (uart.available()) uart.read();
}

static bool setRate(uint16_t ms) {
  uint8_t msg[16];
  size_t n = ubxCfgRate(ms, msg);
  for (int i = 0; i < 3; i++) {
    sendUbx(msg, n);
    if (waitAck(UBX_CLS_CFG, UBX_CFG_RATE, cfg::GPS_ACK_TIMEOUT_MS)) return true;
    vTaskDelay(pdMS_TO_TICKS(50));
  }
  return false;
}

// Buka UART pada `baud` dan minta modul memakai laju `ms`; true jika modul mengirim ACK.
static bool probe(uint32_t baud, uint16_t ms) {
  openUart(baud);
  return setRate(ms);
}

static void nmeaOnlyGgaGsa() {
  uint8_t msg[16];
  // Pertahankan GGA, GSA, dan RMC (untuk speed + Course Over Ground); matikan sisanya.
  const uint8_t off[] = {NMEA_ID_GLL, NMEA_ID_GSV, NMEA_ID_VTG};
  for (uint8_t id : off) {
    sendUbx(msg, ubxCfgNmeaRate(id, 0, msg));
    waitAck(UBX_CLS_CFG, UBX_CFG_MSG, cfg::GPS_ACK_TIMEOUT_MS);
  }
}

// PRD 2.2: UBX 5 Hz + baud tinggi, atau fallback NMEA 9600 bps 1 Hz tanpa menghentikan sistem.
static void configureModule() {
  // Beri waktu cold-boot NEO-7M selesai sebelum mengirim perintah UBX.
  vTaskDelay(pdMS_TO_TICKS(cfg::GPS_BOOT_DELAY_MS));

  // Modul bisa sudah berada di baud cepat bila ESP32 di-reset tanpa memutus daya GPS.
  if (probe(cfg::GPS_BAUD_FAST, cfg::GPS_RATE_MS)) {
    nmeaOnlyGgaGsa();
    mode = GpsMode::UBX_5HZ;
    return;
  }
  if (probe(cfg::GPS_BAUD_DEFAULT, cfg::GPS_RATE_MS)) {
    uint8_t msg[32];
    sendUbx(msg, ubxCfgPrtUart1(cfg::GPS_BAUD_FAST, msg));
    vTaskDelay(pdMS_TO_TICKS(150));
    if (probe(cfg::GPS_BAUD_FAST, cfg::GPS_RATE_MS)) {
      nmeaOnlyGgaGsa();
      mode = GpsMode::UBX_5HZ;
      return;
    }
    // Pindah baud gagal: kembali ke 9600 dan laju 1 Hz agar saluran NMEA muat.
    if (probe(cfg::GPS_BAUD_DEFAULT, 1000)) {
      Serial.println("GPS: peningkatan baud gagal, fallback NMEA 9600 bps 1 Hz");
      mode = GpsMode::NMEA_1HZ;
      return;
    }
  }
  Serial.println("GPS: tidak ada ACK UBX, menunggu kalimat NMEA pada 9600 bps");
  openUart(cfg::GPS_BAUD_DEFAULT);
  mode = GpsMode::OFF;   // naik ke NMEA_1HZ otomatis begitu kalimat NMEA valid masuk
}

// ---------- Pembacaan NMEA ----------

static float distanceM(double lat1, double lon1, double lat2, double lon2) {
  const double R = 6371000.0, k = M_PI / 180.0;
  double n = (lat2 - lat1) * k * R;
  double e = (lon2 - lon1) * k * R * cos(lat1 * k);
  return (float)sqrt(n * n + e * e);
}

static void onSentence(const char *line, uint32_t now) {
  NmeaResult r;
  if (!nmeaParse(line, r)) return;

  nmeaSentenceTotal++;
  lastNmeaMs = now;
  if (mode == GpsMode::OFF) mode = GpsMode::NMEA_1HZ;

  xSemaphoreTake(mtx, portMAX_DELAY);
  if (r.kind == NmeaResult::GSA) {
    // Hindari GSA konstelasi kosong (fix=1) menimpa GSA 2D/3D yang masih segar.
    bool gsaFresh = gsaMs != 0 && now - gsaMs < cfg::GPS_STALE_MS;
    if (r.gsaFixType >= 2 || !gsaFresh) {
      gsaFix = r.gsaFixType;
      gsaMs = now;
    }
  } else if (r.kind == NmeaResult::RMC) {
    if (r.rmcValid) {
      data.speedMps = r.speedMps;
      if (r.hasCog && r.speedMps >= cfg::GPS_COG_MIN_SPEED_MPS) {
        data.cogDeg = r.cogDeg;
        data.cogValid = true;
      } else if (r.speedMps < cfg::GPS_COG_MIN_SPEED_MPS * 0.5f) {
        data.cogValid = false;
      }
    } else {
      data.speedMps = 0.0f;
      data.cogValid = false;
    }
  } else if (r.kind == NmeaResult::GGA) {
    bool gsaFresh = gsaMs != 0 && now - gsaMs < cfg::GPS_STALE_MS;
    // Jika GGA sudah menyatakan fix valid, jangan dinolkan oleh GSA < 2.
    int fix = r.ggaFix ? ((gsaFresh && gsaFix >= 2) ? gsaFix : 2) : 0;
    data.fixType = fix;
    data.sats = r.sats;
    data.hdop = r.hdop;
    data.fixMs = now;
    data.seq++;
    if (fix >= 2) {
      data.lat = r.lat;
      data.lon = r.lon;
      bool extFresh = (extLastMs != 0 && (now - extLastMs) <= cfg::EXT_GPS_TIMEOUT_MS);
      if (!cfg::GPS_STRICT_PHONE_MODE && !extFresh && r.hdop <= cfg::GPS_HDOP_MAX) {
        if (ringFromExt) {
          ringCount = 0;
          ringHead = 0;
          ringFromExt = false;
        }
        ring[ringHead] = {r.lat, r.lon, now};
        ringHead = (ringHead + 1) % cfg::HOME_SAMPLES;
        if (ringCount < cfg::HOME_SAMPLES) ringCount++;
      }
    }
  }
  xSemaphoreGive(mtx);
}

// Satu baris status berkala agar kondisi GPS terlihat di serial monitor tanpa MQTT.
static void logStatus() {
  GpsData d = gpsRead();
  if (rxBytesTotal == 0) {
    Serial.println("GPS: 0 byte di UART2 (cek kabel TX/RX J10 GPIO22/23 & daya 5V)");
  } else if (nmeaSentenceTotal == 0) {
    Serial.printf("GPS: %lu byte masuk tapi belum ada kalimat NMEA valid (cek baud/wiring)\n",
                  (unsigned long)rxBytesTotal);
  } else if (d.fixType >= 2) {
    Serial.printf("GPS: FIX %s mode=%s sat=%d HDOP=%.1f lat=%.6f lon=%.6f\n",
                  d.fixType == 3 ? "3D" : "2D", gpsModeName(mode), d.sats, d.hdop, d.lat, d.lon);
  } else {
    Serial.printf("GPS: belum fix mode=%s sat=%d (NMEA=%lu)\n",
                  gpsModeName(mode), d.sats, (unsigned long)nmeaSentenceTotal);
  }
}

static void gpsTask(void *) {
  configureModule();
  Serial.print("GPS mode: ");
  Serial.println(gpsModeName(mode));

  char line[128];
  size_t len = 0;
  uint32_t lastLogMs = millis();
  for (;;) {
    uint32_t now = millis();
    if (mode != GpsMode::OFF && lastNmeaMs != 0 && now - lastNmeaMs > cfg::GPS_NO_DATA_MS) {
      mode = GpsMode::OFF;   // sinyal UART GPS terputus
    }
    if (cfg::GPS_LOG_PERIOD_MS && now - lastLogMs >= cfg::GPS_LOG_PERIOD_MS) {
      lastLogMs = now;
      logStatus();
    }
    while (uart.available()) {
      rxBytesTotal++;
      char c = (char)uart.read();
      if (c == '$') len = 0;                       // awal kalimat baru
      if (c == '\n' || c == '\r') {
        if (len > 0) {
          line[len] = 0;
          onSentence(line, millis());
          len = 0;
        }
      } else if (len < sizeof(line) - 1) {
        line[len++] = c;
      } else {
        len = 0;                                   // kalimat terlalu panjang: buang
      }
    }
    vTaskDelay(pdMS_TO_TICKS(5));
  }
}

// ---------- API ----------

void gpsBegin() {
  mtx = xSemaphoreCreateMutex();
  if (cfg::GPS_STRICT_PHONE_MODE) {
    Serial.println("GPS mode: PHONE_GPS (strict external via robot/gps/ext, NEO-7M disabled)");
    return;
  }
  xTaskCreatePinnedToCore(gpsTask, "gps", cfg::GPS_TASK_STACK, nullptr, 1, nullptr, cfg::GPS_TASK_CORE);
}

void gpsInjectExternal(double lat, double lon, float hdop, float speedMps,
                       float cogDeg, bool cogValid, int satsEst, uint32_t now) {
  if (!mtx) return;
  xSemaphoreTake(mtx, portMAX_DELAY);
  extData.fixType = 3;
  extData.sats = satsEst;
  extData.hdop = hdop;
  extData.lat = lat;
  extData.lon = lon;
  extData.speedMps = speedMps;
  extData.cogDeg = cogDeg;
  extData.cogValid = cogValid;
  extData.seq++;
  extData.fixMs = now;
  extLastMs = now;

  if (hdop <= cfg::GPS_HDOP_MAX) {
    if (!ringFromExt) {
      ringCount = 0;
      ringHead = 0;
      ringFromExt = true;
    }
    ring[ringHead] = {lat, lon, now};
    ringHead = (ringHead + 1) % cfg::HOME_SAMPLES;
    if (ringCount < cfg::HOME_SAMPLES) ringCount++;
  }
  xSemaphoreGive(mtx);
}

bool gpsExternalActive(uint32_t now) {
  if (!mtx) return false;
  xSemaphoreTake(mtx, portMAX_DELAY);
  bool ok = (extLastMs != 0) && ((now - extLastMs) <= cfg::EXT_GPS_TIMEOUT_MS);
  xSemaphoreGive(mtx);
  return ok;
}

GpsData gpsRead() {
  uint32_t now = millis();
  xSemaphoreTake(mtx, portMAX_DELAY);
  bool extFresh = (extLastMs != 0) && ((now - extLastMs) <= cfg::EXT_GPS_TIMEOUT_MS);
  GpsData d;
  if (cfg::GPS_STRICT_PHONE_MODE) {
    d = extData;
    if (!extFresh) d.fixType = 0;
  } else if (extFresh) {
    d = extData;
  } else {
    d = data;
    if (now - d.fixMs > cfg::GPS_STALE_MS) d.fixType = 0;    // data basi
  }
  xSemaphoreGive(mtx);
  return d;
}

GpsMode gpsMode() {
  if (gpsExternalActive(millis())) return GpsMode::PHONE_GPS;
  if (cfg::GPS_STRICT_PHONE_MODE) return GpsMode::OFF;
  return mode;
}

HomeFix gpsHomeFix() {
  GpsData d = gpsRead();
  if (d.fixType < 2) return {false, "GPS_NO_FIX", 0, 0};
  if (d.hdop > cfg::GPS_HDOP_MAX) return {false, "GPS_HDOP_HIGH", 0, 0};

  Sample s[cfg::HOME_SAMPLES];
  int n = 0;
  uint32_t now = millis();
  xSemaphoreTake(mtx, portMAX_DELAY);
  if (ringCount == cfg::HOME_SAMPLES) {
    for (int i = 0; i < cfg::HOME_SAMPLES; i++) s[n++] = ring[i];
  }
  xSemaphoreGive(mtx);
  if (n < cfg::HOME_SAMPLES) return {false, "GPS_UNSTABLE", 0, 0};   // belum cukup sampel

  const uint32_t windowMs =
      (mode == GpsMode::UBX_5HZ) ? cfg::HOME_WINDOW_UBX_MS : cfg::HOME_WINDOW_NMEA_MS;
  double lat0 = 0, lon0 = 0;
  for (int i = 0; i < n; i++) {
    if (now - s[i].ms > windowMs) return {false, "GPS_UNSTABLE", 0, 0};
    lat0 += s[i].lat;
    lon0 += s[i].lon;
  }
  lat0 /= n;
  lon0 /= n;

  // Sigma-clipping (> HOME_SIGMA_CLIP * stdev) agar 1 outlier tidak menggeser atau menolak SET_HOME.
  float dists[cfg::HOME_SAMPLES];
  float sumSq = 0.0f;
  for (int i = 0; i < n; i++) {
    dists[i] = distanceM(lat0, lon0, s[i].lat, s[i].lon);
    sumSq += dists[i] * dists[i];
  }
  float stdev = sqrtf(sumSq / n);
  float clipLimit = fmaxf(cfg::HOME_SIGMA_CLIP * stdev, 0.5f);

  double lat = 0, lon = 0;
  int kept = 0;
  bool keep[cfg::HOME_SAMPLES];
  for (int i = 0; i < n; i++) {
    keep[i] = (dists[i] <= clipLimit);
    if (keep[i]) {
      lat += s[i].lat;
      lon += s[i].lon;
      kept++;
    }
  }
  int minKept = (cfg::HOME_SAMPLES >= 4) ? 3 : 2;
  if (kept < minKept) return {false, "GPS_UNSTABLE", 0, 0};
  lat /= kept;
  lon /= kept;

  for (int i = 0; i < n; i++) {
    if (keep[i] && distanceM(lat, lon, s[i].lat, s[i].lon) > cfg::HOME_MAX_SPREAD_M) {
      return {false, "GPS_UNSTABLE", 0, 0};
    }
  }
  return {true, nullptr, lat, lon};
}
