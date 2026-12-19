#include "localization.h"
#include <Arduino.h>
#include <math.h>
#include "config.h"

static constexpr double R_EARTH = 6371000.0;
static constexpr double DEG = M_PI / 180.0;
static constexpr float  DEG2RAD_F = (float)(M_PI / 180.0);

static bool     originSet = false;
static double   originLat = 0.0, originLon = 0.0;
static bool     havePose = false;
static float    east = 0.0f, north = 0.0f;
static uint32_t lastAcceptMs = 0;
static uint32_t rejectingSinceMs = 0;
static uint32_t lastSeq = 0;
static bool     hasPredicted = false;
static float    estSpeedScale = cfg::FUSION_SPEED_INIT_MPS;

void geoToLocal(double oLat, double oLon, double lat, double lon, float &e, float &n) {
  n = (float)((lat - oLat) * DEG * R_EARTH);
  e = (float)((lon - oLon) * DEG * R_EARTH * cos(oLat * DEG));
}

void localizationReset() {
  havePose = false;
  east = 0.0f;
  north = 0.0f;
  lastAcceptMs = 0;
  rejectingSinceMs = 0;
  hasPredicted = false;
}

void localizationSetOrigin(double lat, double lon) {
  originSet = true;
  originLat = lat;
  originLon = lon;
  localizationReset();
}

void localizationPredict(const BodyCmd &appliedCmd, float compassHeadingDeg, float dt) {
  if (!originSet || !havePose || dt <= 0.0f || dt > 0.25f) return;

  // ZUPT: saat perintah translasi nol (diam atau putar di tempat), tahan posisi prediksi.
  if (fabsf(appliedCmd.vx) < 0.02f && fabsf(appliedCmd.vy) < 0.02f) return;

  float vxMps = appliedCmd.vx * estSpeedScale;
  // Roda mecanum bergerak menyamping sedikit lebih lambat (~0.75x) dari maju lurus.
  float vyMps = appliedCmd.vy * estSpeedScale * 0.75f;
  float rad = compassHeadingDeg * DEG2RAD_F;
  float s = sinf(rad);
  float c = cosf(rad);

  float vE = vxMps * s - vyMps * c;
  float vN = vxMps * c + vyMps * s;
  east += vE * dt;
  north += vN * dt;
  hasPredicted = true;
}

void localizationUpdate(const GpsData &g, const BodyCmd &appliedCmd, bool zuptActive, uint32_t now) {
  if (!originSet || g.seq == lastSeq) return;
  lastSeq = g.seq;

  // Gerbang kualitas GNSS: fix 2D/3D dan HDOP di bawah batas.
  if (g.fixType < 2 || g.hdop > cfg::GPS_HDOP_MAX) return;

  // Kalibrasi online skala kecepatan open-loop saat melaju lurus dan sinyal GPS bersih.
  bool straightMove = fabsf(appliedCmd.vx) > 0.40f && fabsf(appliedCmd.vy) < 0.10f &&
                      fabsf(appliedCmd.wz) < 0.10f;
  if (straightMove && g.hdop <= 2.5f && g.speedMps >= 0.35f) {
    float measScale = constrain(g.speedMps / fabsf(appliedCmd.vx),
                                cfg::FUSION_SPEED_MIN_MPS, cfg::FUSION_SPEED_MAX_MPS);
    estSpeedScale += cfg::FUSION_SPEED_ALPHA * (measScale - estSpeedScale);
  }

  float ge, gn;
  geoToLocal(originLat, originLon, g.lat, g.lon, ge, gn);

  if (!havePose) {
    east = ge;
    north = gn;
    havePose = true;
    lastAcceptMs = now;
    rejectingSinceMs = 0;
    return;
  }

  // ZUPT aktif (mis. saat berputar di tempat pada sudut waypoint):
  // perbarui timestamp kesegaran GPS, tapi jangan biarkan jitter statis menggeser posisi sudut.
  if (zuptActive) {
    lastAcceptMs = now;
    rejectingSinceMs = 0;
    return;
  }

  // Gerbang inovasi / outlier: tolak loncatan GPS mendadak di atas toleransi gerak wajar.
  float dt = (now - lastAcceptMs) / 1000.0f;
  float jump = hypotf(ge - east, gn - north);
  if (jump > cfg::GPS_JUMP_GATE_M + cfg::GPS_MAX_SPEED_MPS * dt) {
    if (rejectingSinceMs == 0) rejectingSinceMs = now;
    if (now - rejectingSinceMs < cfg::GPS_REACQUIRE_MS) return;
    // Bila terus ditolak selama GPS_REACQUIRE_MS, posisi prediksi kemungkinan drift: terima fix baru.
    east = ge;
    north = gn;
  } else {
    // Saat prediksi 50 Hz aktif (sedang bergerak), pakai gain koreksi halus (<= 0.25) agar jitter teredam.
    float maxGain = hasPredicted ? cfg::GPS_FUSION_GAIN_MAX : cfg::GPS_ALPHA_MAX;
    float baseGain = hasPredicted ? cfg::GPS_FUSION_GAIN : cfg::GPS_ALPHA_MAX;
    float gain = constrain(baseGain / fmaxf(g.hdop, 1.0f), cfg::GPS_ALPHA_MIN, maxGain);
    east += gain * (ge - east);
    north += gain * (gn - north);
  }
  lastAcceptMs = now;
  rejectingSinceMs = 0;
  hasPredicted = false;
}

LocalPose localizationPose(uint32_t now) {
  // Jembatan prediksi CMPS12 (Opsi 1): tetap valid hingga GPS_BRIDGE_MAX_MS (5 s) jika GPS hilang sesaat.
  bool fresh = havePose && (now - lastAcceptMs) <= cfg::GPS_BRIDGE_MAX_MS;
  return {fresh, east, north};
}

float localizationSpeedScale() { return estSpeedScale; }
