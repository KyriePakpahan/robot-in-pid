#pragma once
#include <stddef.h>

// Parser kalimat NMEA 0183 minimal: GGA (posisi, kualitas, satelit, HDOP), GSA (tipe fix),
// dan RMC (kecepatan tanah & Course Over Ground / COG untuk navigasi GPS tanpa kompas).
// Murni logika tanpa ketergantungan perangkat keras, sehingga bisa diuji di komputer.
struct NmeaResult {
  enum Kind { NONE, GGA, GSA, RMC } kind = NONE;
  // GGA
  bool   ggaFix = false;      // kualitas > 0
  double lat = 0, lon = 0;    // derajat desimal
  int    sats = 0;
  float  hdop = 99.9f;
  // GSA
  int    gsaFixType = 0;      // 1 = tanpa fix, 2 = 2D, 3 = 3D
  // RMC
  bool   rmcValid = false;    // status 'A'
  float  speedMps = 0.0f;     // kecepatan tanah (m/s)
  bool   hasCog = false;
  float  cogDeg = 0.0f;       // Course Over Ground (0..360 deg searah jarum jam dari Utara)
};

// `line` berupa satu kalimat tanpa CR/LF, diawali '$'. Mengembalikan true jika checksum benar
// dan kalimatnya GGA atau GSA (dari talker mana pun: GP, GN, ...).
bool nmeaParse(const char *line, NmeaResult &out);
