#pragma once
#include <stdint.h>
#include "gps.h"
#include "kinematics.h"

// Estimasi posisi lokal (East, North) dalam meter relatif terhadap titik asal SET_HOME.
// Memakai Sensor Fusion 2D:
// - Prediksi 50 Hz dari perintah gerak bodi (vx, vy) * skala kecepatan + heading CMPS12 50 Hz.
// - ZUPT (Zero-Velocity Update) saat diam / berputar di tempat di mode RUNNING.
// - Koreksi GPS 1-5 Hz berbobot HDOP dengan gerbang inovasi (tolak outlier/jitter).
// - Jembatan prediksi CMPS12 hingga GPS_BRIDGE_MAX_MS (5 s) bila GPS hilang sesaat.
struct LocalPose {
  bool  valid;           // false jika titik asal belum diset atau GPS hilang melewati GPS_BRIDGE_MAX_MS
  float east_m, north_m;
};

void localizationSetOrigin(double lat, double lon);     // juga mereset estimasi
void localizationReset();
void localizationPredict(const BodyCmd &appliedCmd, float compassHeadingDeg, float dt);
void localizationUpdate(const GpsData &g, const BodyCmd &appliedCmd, bool zuptActive, uint32_t nowMs);
LocalPose localizationPose(uint32_t nowMs);
float localizationSpeedScale();

// Proyeksi bidang singgung (PRD 4.1 butir 2).
void geoToLocal(double originLat, double originLon, double lat, double lon, float &east, float &north);
