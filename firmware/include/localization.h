#pragma once
#include <stdint.h>
#include "gps.h"

// Estimasi posisi lokal (East, North) dalam meter relatif terhadap titik asal SET_HOME.
// Selama odometry encoder belum ada (Tahap 3), estimasi hanya memakai fix GPS yang lolos
// gerbang kualitas (PRD 4.1 butir 3) dan diperhalus dengan bobot berbanding terbalik terhadap HDOP.
struct LocalPose {
  bool  valid;           // false jika titik asal belum diset atau tidak ada fix yang diterima baru-baru ini
  float east_m, north_m;
};

void localizationSetOrigin(double lat, double lon);     // juga mereset estimasi
void localizationReset();
void localizationUpdate(const GpsData &g, uint32_t nowMs);   // panggil tiap siklus; hanya memproses fix baru
LocalPose localizationPose(uint32_t nowMs);

// Proyeksi bidang singgung (PRD 4.1 butir 2).
void geoToLocal(double originLat, double originLon, double lat, double lon, float &east, float &north);
