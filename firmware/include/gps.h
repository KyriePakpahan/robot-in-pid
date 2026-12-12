#pragma once
#include <stdint.h>

// Modul GPS u-blox NEO-7M (GY-GPS6MU2) pada UART2 / konektor J10.
// Berjalan di task sendiri pada core 0 (PRD 4.6) dan dibaca dari task kontrol lewat salinan berpagar mutex.

enum class GpsMode : uint8_t { OFF, UBX_5HZ, NMEA_1HZ };
const char *gpsModeName(GpsMode m);

struct GpsData {
  int      fixType;       // 0 = tanpa fix atau data basi, 2 = 2D, 3 = 3D
  int      sats;
  float    hdop;          // 99.9 jika tidak diketahui
  double   lat, lon;      // hanya bermakna jika fixType >= 2
  uint32_t seq;           // naik setiap fix baru yang diterima
  uint32_t fixMs;         // millis() saat fix terakhir
};

// Hasil permintaan SET_HOME: rata-rata fix terakhir, atau alasan penolakan.
struct HomeFix {
  bool        ok;
  const char *reason;     // nullptr jika ok
  double      lat, lon;
};

void gpsBegin();                 // buat mutex dan task GPS; konfigurasi UBX dilakukan di dalam task
GpsData gpsRead();
GpsMode gpsMode();
HomeFix gpsHomeFix();
