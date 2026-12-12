#pragma once
#include <stddef.h>

// Parser kalimat NMEA 0183 minimal: hanya GGA (posisi, kualitas, satelit, HDOP) dan GSA (tipe fix).
// Murni logika tanpa ketergantungan perangkat keras, sehingga bisa diuji di komputer.
struct NmeaResult {
  enum Kind { NONE, GGA, GSA } kind = NONE;
  // GGA
  bool   ggaFix = false;      // kualitas > 0
  double lat = 0, lon = 0;    // derajat desimal
  int    sats = 0;
  float  hdop = 99.9f;
  // GSA
  int    gsaFixType = 0;      // 1 = tanpa fix, 2 = 2D, 3 = 3D
};

// `line` berupa satu kalimat tanpa CR/LF, diawali '$'. Mengembalikan true jika checksum benar
// dan kalimatnya GGA atau GSA (dari talker mana pun: GP, GN, ...).
bool nmeaParse(const char *line, NmeaResult &out);
