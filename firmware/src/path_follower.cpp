#include "path_follower.h"
#include <Arduino.h>
#include <math.h>
#include "config.h"

static constexpr float DEG2RAD = M_PI / 180.0f;

static bool  poseReady = false;
static float estEast = 0.0f;
static float estNorth = 0.0f;
static float refHeading = 0.0f;

static int   activeIdx = 0;
static float segStartE = 0.0f;
static float segStartN = 0.0f;
static int   activeWpId = 0;
static float lastCte = 0.0f;

static float prevYawErr = 0.0f;

static float wrap180(float deg) {
  while (deg < -180.0f) deg += 360.0f;
  while (deg > 180.0f) deg -= 360.0f;
  return deg;
}

static float wrap360(float deg) {
  while (deg < 0.0f) deg += 360.0f;
  while (deg >= 360.0f) deg -= 360.0f;
  return deg;
}

// Hitung cross-track error bertanda terhadap segmen (sE, sN) -> (tE, tN).
static float computeSegmentCte(float sE, float sN, float tE, float tN, float pE, float pN) {
  float dx = tE - sE;
  float dy = tN - sN;
  float segLen = hypotf(dx, dy);
  if (segLen < 1e-3f) return hypotf(pE - tE, pN - tN);
  return ((pE - sE) * dy - (pN - sN) * dx) / segLen;
}

void pathFollowerReset(float refHeadingDeg) {
  poseReady = true;
  estEast = 0.0f;
  estNorth = 0.0f;
  refHeading = cfg::REQUIRE_GPS_FOR_PATH ? 0.0f : wrap360(refHeadingDeg);
  activeIdx = 0;
  segStartE = 0.0f;
  segStartN = 0.0f;
  activeWpId = 0;
  lastCte = 0.0f;
  prevYawErr = 0.0f;
}

void pathFollowerStart(const Route &route, bool resumeFromPause) {
  if (!resumeFromPause) {
    activeIdx = 0;
    segStartE = estEast;
    segStartN = estNorth;
    // Jika waypoint pertama tepat di posisi awal (< radius), langsung maju ke waypoint kedua.
    if (route.count > 1) {
      float d0 = hypotf(route.wp[0].east_m - estEast, route.wp[0].north_m - estNorth);
      if (d0 <= cfg::WAYPOINT_RADIUS_M) {
        segStartE = route.wp[0].east_m;
        segStartN = route.wp[0].north_m;
        activeIdx = 1;
      }
    }
  }
  prevYawErr = 0.0f;
  activeWpId = (activeIdx < route.count) ? route.wp[activeIdx].id : 0;
  lastCte = 0.0f;
}

float pathFollowerLocalHeading(float compassHeadingDeg) {
  return wrap360(compassHeadingDeg - refHeading);
}

PathStepResult pathFollowerStep(const Route &route, float compassHeadingDeg, float dt) {
  PathStepResult out = {{0.0f, 0.0f, 0.0f}, activeWpId, 0.0f, false};
  if (route.count <= 0 || activeIdx >= route.count) {
    out.completed = true;
    return out;
  }

  // Majukan indeks bila waypoint aktif sudah tercapai.
  while (activeIdx < route.count) {
    const Waypoint &wp = route.wp[activeIdx];
    float dist = hypotf(wp.east_m - estEast, wp.north_m - estNorth);
    if (dist <= cfg::WAYPOINT_RADIUS_M) {
      segStartE = wp.east_m;
      segStartN = wp.north_m;
      activeIdx++;
    } else {
      break;
    }
  }

  if (activeIdx >= route.count) {
    activeWpId = route.wp[route.count - 1].id;
    lastCte = 0.0f;
    out.waypointId = activeWpId;
    out.completed = true;
    return out;
  }

  const Waypoint &wp = route.wp[activeIdx];
  activeWpId = wp.id;

  float dE = wp.east_m - estEast;
  float dN = wp.north_m - estNorth;
  float dist = hypotf(dE, dN);
  lastCte = computeSegmentCte(segStartE, segStartN, wp.east_m, wp.north_m, estEast, estNorth);

  // Kecepatan dunia (m/s) dibatasi OPENLOOP_MAX_SPEED_MPS + perlambatan halus di waypoint terakhir.
  float speedMps = fminf(wp.speed_mps, cfg::OPENLOOP_MAX_SPEED_MPS);
  if (activeIdx == route.count - 1 && dist < cfg::PATH_SLOWDOWN_DIST_M) {
    float scale = dist / cfg::PATH_SLOWDOWN_DIST_M;
    speedMps = fmaxf(speedMps * scale, cfg::OPENLOOP_MIN_SPEED_MPS);
  }

  float vE = (dist > 1e-4f) ? (dE / dist) * speedMps : 0.0f;
  float vN = (dist > 1e-4f) ? (dN / dist) * speedMps : 0.0f;

  // Transformasi frame dunia (East, North) -> frame bodi (+vx maju, +vy kiri).
  // Heading lokal 0 deg = +North, naik searah jarum jam (+90 deg = +East).
  float localHeading = pathFollowerLocalHeading(compassHeadingDeg);
  float rad = localHeading * DEG2RAD;
  float s = sinf(rad);
  float c = cosf(rad);

  float vxMps = vE * s + vN * c;
  float vyMps = -vE * c + vN * s;

  float invMax = (cfg::OPENLOOP_MAX_SPEED_MPS > 1e-3f) ? (1.0f / cfg::OPENLOOP_MAX_SPEED_MPS) : 0.0f;
  out.cmd.vx = constrain(vxMps * invMax, -1.0f, 1.0f);
  out.cmd.vy = constrain(vyMps * invMax, -1.0f, 1.0f);

  // Kunci arah hadap menggunakan CMPS12 PD (target_heading_deg jika ada, default 0 deg lokal).
  float targetHeading = wp.hasHeading ? wrap360(wp.heading_deg) : 0.0f;
  float yawErr = wrap180(targetHeading - localHeading);
  float dYawErr = (dt > 1e-4f) ? (yawErr - prevYawErr) * (cfg::HEADING_KD_REF_S / dt) : 0.0f;
  prevYawErr = yawErr;
  float rotPwm = cfg::HEADING_KP * yawErr + cfg::HEADING_KD * dYawErr;
  out.cmd.wz = constrain(-rotPwm / 255.0f, -cfg::HEADING_HOLD_MAX, cfg::HEADING_HOLD_MAX);

  out.waypointId = activeWpId;
  out.cte_m = lastCte;
  return out;
}

void pathFollowerIntegrate(const BodyCmd &appliedCmd, float compassHeadingDeg, float dt) {
  if (!poseReady || dt <= 0.0f) return;
  float vxMps = appliedCmd.vx * cfg::OPENLOOP_MAX_SPEED_MPS;
  float vyMps = appliedCmd.vy * cfg::OPENLOOP_MAX_SPEED_MPS;
  float rad = pathFollowerLocalHeading(compassHeadingDeg) * DEG2RAD;
  float s = sinf(rad);
  float c = cosf(rad);

  float vE = vxMps * s - vyMps * c;
  float vN = vxMps * c + vyMps * s;
  estEast += vE * dt;
  estNorth += vN * dt;
}

bool  pathFollowerPoseValid() { return poseReady; }
float pathFollowerEast() { return estEast; }
float pathFollowerNorth() { return estNorth; }
int   pathFollowerWaypointId() { return activeWpId; }
float pathFollowerCte() { return lastCte; }
