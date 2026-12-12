#include "localization.h"
#include <math.h>
#include "config.h"

static const double R_EARTH = 6371000.0;
static const double DEG = M_PI / 180.0;

static bool originSet = false;
static double originLat = 0, originLon = 0;
static bool havePose = false;
static float east = 0, north = 0;
static uint32_t lastAcceptMs = 0;
static uint32_t rejectingSinceMs = 0;
static uint32_t lastSeq = 0;

void geoToLocal(double oLat, double oLon, double lat, double lon, float &e, float &n) {
  n = (float)((lat - oLat) * DEG * R_EARTH);
  e = (float)((lon - oLon) * DEG * R_EARTH * cos(oLat * DEG));
}

void localizationReset() {
  havePose = false;
  rejectingSinceMs = 0;
}

void localizationSetOrigin(double lat, double lon) {
  originSet = true;
  originLat = lat;
  originLon = lon;
  localizationReset();
}

void localizationUpdate(const GpsData &g, uint32_t now) {
  if (!originSet || g.seq == lastSeq) return;
  lastSeq = g.seq;

  // Gerbang kualitas GNSS: fix 2D/3D dan HDOP di bawah batas.
  if (g.fixType < 2 || g.hdop > cfg::GPS_HDOP_MAX) return;

  float ge, gn;
  geoToLocal(originLat, originLon, g.lat, g.lon, ge, gn);

  if (!havePose) {
    east = ge; north = gn;
    havePose = true;
    lastAcceptMs = now;
    rejectingSinceMs = 0;
    return;
  }

  // Gerbang loncatan: toleransi tetap ditambah jarak yang wajar ditempuh sejak fix terakhir yang diterima.
  float dt = (now - lastAcceptMs) / 1000.0f;
  float jump = hypotf(ge - east, gn - north);
  if (jump > cfg::GPS_JUMP_GATE_M + cfg::GPS_MAX_SPEED_MPS * dt) {
    if (rejectingSinceMs == 0) rejectingSinceMs = now;
    // Bila terus ditolak, estimasi lama kemungkinan salah: terima fix baru agar tidak terkunci.
    if (now - rejectingSinceMs < cfg::GPS_REACQUIRE_MS) return;
    east = ge; north = gn;
  } else {
    float alpha = constrain(cfg::GPS_ALPHA_MAX / fmaxf(g.hdop, 1.0f), cfg::GPS_ALPHA_MIN, 1.0f);
    east += alpha * (ge - east);
    north += alpha * (gn - north);
  }
  lastAcceptMs = now;
  rejectingSinceMs = 0;
}

LocalPose localizationPose(uint32_t now) {
  bool fresh = havePose && (now - lastAcceptMs) <= cfg::GPS_STALE_MS;
  return {fresh, east, north};
}
