#pragma once
#include <stdint.h>

// Sumber GPS: Full Phone GPS (robot/gps/ext) saat GPS_STRICT_PHONE_MODE=true,
// atau fallback ke modul NEO-7M (UART2 / konektor J10) bila dinonaktifkan.

enum class GpsMode : uint8_t { OFF, UBX_5HZ, NMEA_1HZ, PHONE_GPS };
const char *gpsModeName(GpsMode m);

struct GpsData {
  int      fixType;       // 0 = tanpa fix atau data basi, 2 = 2D, 3 = 3D
  int      sats;
  float    hdop;          // 99.9 jika tidak diketahui
  double   lat, lon;      // hanya bermakna jika fixType >= 2
  float    speedMps;      // kecepatan tanah (m/s)
  float    cogDeg;        // Course Over Ground (0..360 deg CW dari Utara)
  bool     cogValid;      // true bila COG valid dan kecepatan cukup tinggi
  uint32_t seq;           // naik setiap fix baru yang diterima
  uint32_t fixMs;         // millis() saat fix terakhir
};

// Hasil permintaan SET_HOME: rata-rata fix terakhir, atau alasan penolakan.
struct HomeFix {
  bool        ok;
  const char *reason;     // nullptr jika ok
  double      lat, lon;
};

void gpsBegin();                 // inisialisasi mutex (+ task NEO-7M hanya bila !GPS_STRICT_PHONE_MODE)
void gpsInjectExternal(double lat, double lon, float hdop, float speedMps,
                       float cogDeg, bool cogValid, int satsEst, uint32_t now);
bool gpsExternalActive(uint32_t now);
GpsData gpsRead();
GpsMode gpsMode();
HomeFix gpsHomeFix();
