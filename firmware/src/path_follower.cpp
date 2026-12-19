#include "path_follower.h"
#include <Arduino.h>
#include <math.h>
#include "config.h"

static constexpr float DEG2RAD = M_PI / 180.0f;
static constexpr float RAD2DEG = 180.0f / M_PI;

static bool  poseReady = false;
static float estEast = 0.0f;
static float estNorth = 0.0f;
static float refHeading = 0.0f;

static int   activeIdx = 0;
static float routeOffsetE = 0.0f;
static float routeOffsetN = 0.0f;
static float segStartE = 0.0f;
static float segStartN = 0.0f;
static int   activeWpId = 0;
static float lastCte = 0.0f;

// Slew target heading agar jitter mikro GPS tidak bikin goyang saat Drive-While-Turning.
static bool     hasSmoothHeading = false;
static float    smoothTargetHeading = 0.0f;

// State COG GPS (untuk navigasi tanpa CMPS12).
static bool     hasCog = false;
static float    estCogDeg = 0.0f;
static uint32_t cogUpdateMs = 0;
static uint32_t steerStartMs = 0;
static bool     hasCogAnchor = false;
static float    cogAnchorE = 0.0f;
static float    cogAnchorN = 0.0f;

// PID heading otonom (P + I + D): integral mempelajari bias motor open-loop secara otomatis.
static float prevYawErr = 0.0f;
static bool  hasPrevYawErr = false;
static float yawInt = 0.0f;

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

static float computeSegmentCte(float sE, float sN, float tE, float tN, float pE, float pN) {
  float dx = tE - sE;
  float dy = tN - sN;
  float segLen = hypotf(dx, dy);
  if (segLen < 1e-3f) return hypotf(pE - tE, pN - tN);
  return ((pE - sE) * dy - (pN - sN) * dx) / segLen;
}

static float wpEast(const Waypoint &wp) { return wp.east_m - routeOffsetE; }
static float wpNorth(const Waypoint &wp) { return wp.north_m - routeOffsetN; }

static float computeHeadingPidWz(float yawErr, float dt) {
  float dYawErr = (hasPrevYawErr && dt > 1e-4f)
                      ? (yawErr - prevYawErr) * (cfg::HEADING_KD_REF_S / dt)
                      : 0.0f;
  prevYawErr = yawErr;
  hasPrevYawErr = true;

  if (fabsf(yawErr) <= cfg::COMPASS_YAW_DEADBAND_DEG) {
    // Bekukan integral di dalam deadband dan tetap pertahankan bias wz untuk melawan bias motor RL.
    float wzBias = -(cfg::HEADING_KI * yawInt) / 255.0f;
    return constrain(wzBias, -cfg::HEADING_HOLD_MAX, cfg::HEADING_HOLD_MAX);
  }
  if (dt > 0.0f) {
    yawInt = constrain(yawInt + yawErr * dt, -cfg::HEADING_I_MAX, cfg::HEADING_I_MAX);
  }
  float rotPwm = cfg::HEADING_KP * yawErr + cfg::HEADING_KI * yawInt + cfg::HEADING_KD * dYawErr;
  // Bearing CMPS12 naik searah jarum jam; yawErr > 0 berarti harus belok kanan (wz < 0).
  return constrain(-rotPwm / 255.0f, -cfg::HEADING_HOLD_MAX, cfg::HEADING_HOLD_MAX);
}

void pathFollowerReset(float refHeadingDeg) {
  poseReady = !cfg::REQUIRE_GPS_FOR_PATH;
  estEast = 0.0f;
  estNorth = 0.0f;
  bool useCompassNorth = cfg::REQUIRE_GPS_FOR_PATH || cfg::DEADRECKONING_USE_COMPASS_NORTH;
  refHeading = useCompassNorth ? 0.0f : wrap360(refHeadingDeg);
  activeIdx = 0;
  routeOffsetE = 0.0f;
  routeOffsetN = 0.0f;
  segStartE = 0.0f;
  segStartN = 0.0f;
  activeWpId = 0;
  lastCte = 0.0f;
  hasSmoothHeading = false;
  smoothTargetHeading = 0.0f;
  hasCog = false;
  estCogDeg = 0.0f;
  cogUpdateMs = 0;
  steerStartMs = 0;
  hasCogAnchor = false;
  cogAnchorE = 0.0f;
  cogAnchorN = 0.0f;
  prevYawErr = 0.0f;
  hasPrevYawErr = false;
  yawInt = 0.0f;
}

void pathFollowerStart(const Route &route, const LocalPose &pose, bool resumeFromPause) {
  float curE = (cfg::REQUIRE_GPS_FOR_PATH && pose.valid) ? pose.east_m : estEast;
  float curN = (cfg::REQUIRE_GPS_FOR_PATH && pose.valid) ? pose.north_m : estNorth;

  if (!resumeFromPause) {
    // SET_HOME langsung menjadi posisi WP1 di semua mode (GPS+CMPS12, GPS-only, CMPS12-only).
    if (route.count > 0) {
      routeOffsetE = route.wp[0].east_m;
      routeOffsetN = route.wp[0].north_m;
    } else {
      routeOffsetE = 0.0f;
      routeOffsetN = 0.0f;
    }
    if (!cfg::REQUIRE_GPS_FOR_PATH) {
      estEast = 0.0f;
      estNorth = 0.0f;
      curE = 0.0f;
      curN = 0.0f;
    }
    segStartE = 0.0f;
    segStartN = 0.0f;
    activeIdx = (route.count > 1) ? 1 : 0;

    hasCog = false;
    cogUpdateMs = 0;
    steerStartMs = 0;
    hasCogAnchor = pose.valid;
    cogAnchorE = curE;
    cogAnchorN = curN;
    yawInt = 0.0f;
  }
  hasSmoothHeading = false;
  smoothTargetHeading = 0.0f;
  prevYawErr = 0.0f;
  hasPrevYawErr = false;
  activeWpId = (activeIdx < route.count) ? route.wp[activeIdx].id : 0;
  lastCte = 0.0f;
}

float pathFollowerLocalHeading(float compassHeadingDeg) {
  return wrap360(compassHeadingDeg - refHeading);
}

// ---------- Mode 1: GPS-Only Outdoor Navigation (Anti-Spin Pulse COG Steering) ----------

static void updateGpsCog(const LocalPose &pose, const GpsData &gps, uint32_t now) {
  // Kedaluwarsakan COG lama jika tidak ada pembaruan gerak selama GPS_COG_STALE_MS
  // agar robot tidak pernah terjebak berputar terus-menerus karena COG basi.
  if (hasCog && now - cogUpdateMs > cfg::GPS_COG_STALE_MS) {
    hasCog = false;
    steerStartMs = 0;
    if (pose.valid) {
      hasCogAnchor = true;
      cogAnchorE = pose.east_m;
      cogAnchorN = pose.north_m;
    }
  }

  // 1. Sumber utama: Course Over Ground langsung dari NMEA RMC saat kecepatan cukup tinggi.
  if (gps.cogValid && gps.speedMps >= cfg::GPS_COG_MIN_SPEED_MPS) {
    if (!hasCog) {
      estCogDeg = wrap360(gps.cogDeg);
      hasCog = true;
    } else {
      float diff = wrap180(gps.cogDeg - estCogDeg);
      estCogDeg = wrap360(estCogDeg + 0.35f * diff);
    }
    cogUpdateMs = now;
    steerStartMs = 0;
  }

  // 2. Sumber cadangan: arah perpindahan (dE, dN) setiap robot berpindah >= GPS_COG_MIN_DIST_M.
  if (pose.valid) {
    if (!hasCogAnchor) {
      hasCogAnchor = true;
      cogAnchorE = pose.east_m;
      cogAnchorN = pose.north_m;
    } else {
      float dE = pose.east_m - cogAnchorE;
      float dN = pose.north_m - cogAnchorN;
      float step = hypotf(dE, dN);
      if (step >= cfg::GPS_COG_MIN_DIST_M) {
        float dispCog = wrap360(atan2f(dE, dN) * RAD2DEG);
        if (!hasCog) {
          estCogDeg = dispCog;
          hasCog = true;
        } else if (!gps.cogValid) {
          float diff = wrap180(dispCog - estCogDeg);
          estCogDeg = wrap360(estCogDeg + 0.45f * diff);
        }
        cogUpdateMs = now;
        steerStartMs = 0;
        cogAnchorE = pose.east_m;
        cogAnchorN = pose.north_m;
      }
    }
  }
}

PathStepResult pathFollowerStepGps(const Route &route, const LocalPose &pose, const GpsData &gps,
                                   bool cmpsReady, float compassHeadingDeg, uint32_t now, float dt) {
  PathStepResult out = {{0.0f, 0.0f, 0.0f}, activeWpId, lastCte, false};
  if (route.count <= 0 || activeIdx >= route.count) {
    out.completed = true;
    return out;
  }

  // Jangan gerakkan motor jika pose fusi kedaluwarsa (GPS hilang > GPS_BRIDGE_MAX_MS).
  if (!pose.valid) {
    return out;
  }

  // Majukan waypoint bila masuk radius GPS atau proyeksi sudah melewati ujung segmen (anti mutar balik).
  int prevIdx = activeIdx;
  while (activeIdx < route.count) {
    const Waypoint &wp = route.wp[activeIdx];
    float tE = wpEast(wp);
    float tN = wpNorth(wp);
    float dist = hypotf(tE - pose.east_m, tN - pose.north_m);
    float sDx = tE - segStartE;
    float sDy = tN - segStartN;
    float sLen = hypotf(sDx, sDy);
    float along = (sLen > 1e-3f)
                      ? (((pose.east_m - segStartE) * sDx + (pose.north_m - segStartN) * sDy) / sLen)
                      : 0.0f;
    float cte = computeSegmentCte(segStartE, segStartN, tE, tN, pose.east_m, pose.north_m);
    bool passedEnd = (sLen > 1.0f) &&
                     (along >= sLen - cfg::GPS_ALONG_PASS_MARGIN_M) &&
                     (fabsf(cte) <= cfg::GPS_ALONG_PASS_MAX_CTE_M);
    if (dist <= cfg::GPS_WAYPOINT_RADIUS_M || passedEnd) {
      segStartE = tE;
      segStartN = tN;
      activeIdx++;
    } else {
      break;
    }
  }
  if (activeIdx != prevIdx) {
    hasPrevYawErr = false;   // hindari derivative kick saat pindah waypoint (yawInt dipertahankan)
    hasSmoothHeading = false;
  }

  if (activeIdx >= route.count) {
    activeWpId = route.wp[route.count - 1].id;
    lastCte = 0.0f;
    out.waypointId = activeWpId;
    out.cte_m = 0.0f;
    out.completed = true;
    return out;
  }

  const Waypoint &wp = route.wp[activeIdx];
  activeWpId = wp.id;

  float tE = wpEast(wp);
  float tN = wpNorth(wp);
  float dE = tE - pose.east_m;
  float dN = tN - pose.north_m;
  float dist = hypotf(dE, dN);
  lastCte = computeSegmentCte(segStartE, segStartN, tE, tN, pose.east_m, pose.north_m);

  // Pure Pursuit: hitung titik kejar (lookahead) sejauh PURE_PURSUIT_LOOKAHEAD_M sepanjang segmen.
  float segDx = tE - segStartE;
  float segDy = tN - segStartN;
  float segLen = hypotf(segDx, segDy);
  float lookE = tE;
  float lookN = tN;
  if (segLen > 1e-3f) {
    float along = ((pose.east_m - segStartE) * segDx + (pose.north_m - segStartN) * segDy) / segLen;
    float lookAlong = constrain(along, 0.0f, segLen) + cfg::PURE_PURSUIT_LOOKAHEAD_M;
    if (lookAlong < segLen) {
      lookE = segStartE + (segDx / segLen) * lookAlong;
      lookN = segStartN + (segDy / segLen) * lookAlong;
    }
  }
  float ldE = lookE - pose.east_m;
  float ldN = lookN - pose.north_m;
  float ldDist = hypotf(ldE, ldN);
  float targetBearing = (ldDist > 1e-3f)
                            ? wrap360(atan2f(ldE, ldN) * RAD2DEG)
                            : wrap360(atan2f(dE, dN) * RAD2DEG);
  float baseSpeed = constrain(wp.speed_mps / cfg::GPS_CRUISE_SPEED_MPS, cfg::GPS_MIN_FWD_CMD, 1.0f);

  // Perlambatan halus mendekati waypoint terakhir.
  if (activeIdx == route.count - 1 && dist < cfg::GPS_SLOWDOWN_DIST_M) {
    float scale = dist / cfg::GPS_SLOWDOWN_DIST_M;
    baseSpeed = fmaxf(baseSpeed * scale, cfg::GPS_MIN_FWD_CMD);
  }

  // ---------- Mode Utama: Full Holonomic Drive-While-Turning (GPS + CMPS12 50 Hz + Pure Pursuit) ----------
  if (cmpsReady) {
    float heading = wrap360(compassHeadingDeg);
    float rawTargetHeading = wp.hasHeading ? wrap360(wp.heading_deg) : targetBearing;
    float targetHeading = rawTargetHeading;
    if (!wp.hasHeading) {
      if (!hasSmoothHeading) {
        smoothTargetHeading = rawTargetHeading;
        hasSmoothHeading = true;
      } else if (dt > 0.0f) {
        // Batasi laju belok target heading saat melaju agar jitter mikro GPS tidak bikin zig-zag.
        float diff = wrap180(rawTargetHeading - smoothTargetHeading);
        float maxStep = cfg::PURE_PURSUIT_HEADING_SLEW_DPS * dt;
        smoothTargetHeading = wrap360(smoothTargetHeading + constrain(diff, -maxStep, maxStep));
      }
      targetHeading = smoothTargetHeading;
    }

    float yawErr = wrap180(targetHeading - heading);
    float wz = computeHeadingPidWz(yawErr, dt);

    // Selalu langsung proyeksi vektor arah Pure Pursuit ke (vx, vy) bodi robot (tanpa stop-pivot).
    float vx = 0.0f;
    float vy = 0.0f;
    if (ldDist > 1e-3f) {
      float driveSpeed = baseSpeed;
      if (fabsf(yawErr) > cfg::HOLONOMIC_TURN_SLOW_DEG) {
        driveSpeed = fmaxf(baseSpeed * cfg::HOLONOMIC_TURN_SPEED_SCALE, cfg::GPS_MIN_FWD_CMD * 0.8f);
      }
      float uE = ldE / ldDist;
      float uN = ldN / ldDist;
      float rad = heading * DEG2RAD;
      float s = sinf(rad);
      float c = cosf(rad);
      vx = constrain((uE * s + uN * c) * driveSpeed, -1.0f, 1.0f);
      vy = constrain((-uE * c + uN * s) * driveSpeed, -1.0f, 1.0f);
    }

    out.cmd = {vx, vy, wz};
    out.waypointId = activeWpId;
    out.cte_m = lastCte;
    return out;
  }

  // ---------- Fallback: GPS-Only COG (aktif bila REQUIRE_COMPASS_FOR_PATH = false) ----------
  if (gps.fixType < 2) {
    return out;
  }
  updateGpsCog(pose, gps, now);

  // Sebelum COG segar terkunci, maju lurus (wz = 0) agar GPS mengukur arah gerak sebenarnya.
  if (!hasCog) {
    out.cmd.vx = fmaxf(fminf(baseSpeed, 0.65f), cfg::GPS_MIN_FWD_CMD);
    out.cmd.vy = 0.0f;
    out.cmd.wz = 0.0f;
    out.waypointId = activeWpId;
    out.cte_m = lastCte;
    return out;
  }

  // Batasi satu pulsa belok maksimum GPS_STEER_PULSE_MS lalu wajib lurus lagi untuk re-measure COG.
  float errDeg = wrap180(targetBearing - estCogDeg);
  float wz = 0.0f;
  if (fabsf(errDeg) > cfg::GPS_STEER_DEADBAND_DEG) {
    if (steerStartMs == 0) steerStartMs = now;
    if (now - steerStartMs >= cfg::GPS_STEER_PULSE_MS) {
      hasCog = false;
      steerStartMs = 0;
      cogAnchorE = pose.east_m;
      cogAnchorN = pose.north_m;
      wz = 0.0f;
    } else {
      wz = constrain(-cfg::GPS_STEER_KP * errDeg, -cfg::GPS_STEER_MAX, cfg::GPS_STEER_MAX);
    }
  } else {
    steerStartMs = 0;
  }

  out.cmd.vx = fmaxf(baseSpeed, cfg::GPS_MIN_FWD_CMD);
  out.cmd.vy = 0.0f;
  out.cmd.wz = wz;
  out.waypointId = activeWpId;
  out.cte_m = lastCte;
  return out;
}

// ---------- Mode Cadangan: Dead Reckoning Lokal (tanpa GPS) ----------

PathStepResult pathFollowerStepDeadReckoning(const Route &route, float compassHeadingDeg, float dt) {
  PathStepResult out = {{0.0f, 0.0f, 0.0f}, activeWpId, 0.0f, false};
  if (route.count <= 0 || activeIdx >= route.count) {
    out.completed = true;
    return out;
  }

  int prevIdx = activeIdx;
  while (activeIdx < route.count) {
    const Waypoint &wp = route.wp[activeIdx];
    float tE = wpEast(wp);
    float tN = wpNorth(wp);
    float dist = hypotf(tE - estEast, tN - estNorth);
    if (dist <= cfg::WAYPOINT_RADIUS_M) {
      segStartE = tE;
      segStartN = tN;
      activeIdx++;
    } else {
      break;
    }
  }
  if (activeIdx != prevIdx) {
    hasPrevYawErr = false;   // hindari derivative kick saat pindah waypoint (yawInt dipertahankan)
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

  float tE = wpEast(wp);
  float tN = wpNorth(wp);
  float dE = tE - estEast;
  float dN = tN - estNorth;
  float dist = hypotf(dE, dN);
  lastCte = computeSegmentCte(segStartE, segStartN, tE, tN, estEast, estNorth);

  float localHeading = pathFollowerLocalHeading(compassHeadingDeg);
  float targetBearing = wrap360(atan2f(dE, dN) * RAD2DEG);
  float targetHeading = wp.hasHeading ? wrap360(wp.heading_deg) : targetBearing;

  float yawErr = wrap180(targetHeading - localHeading);
  float wz = computeHeadingPidWz(yawErr, dt);

  float vx = 0.0f;
  float vy = 0.0f;
  if (dist > 1e-4f) {
    float speedMps = fminf(wp.speed_mps, cfg::OPENLOOP_MAX_SPEED_MPS);
    if (activeIdx == route.count - 1 && dist < cfg::PATH_SLOWDOWN_DIST_M) {
      float scale = dist / cfg::PATH_SLOWDOWN_DIST_M;
      speedMps = fmaxf(speedMps * scale, cfg::OPENLOOP_MIN_SPEED_MPS);
    }
    if (fabsf(yawErr) > cfg::HOLONOMIC_TURN_SLOW_DEG) {
      speedMps = fmaxf(speedMps * cfg::HOLONOMIC_TURN_SPEED_SCALE, cfg::OPENLOOP_MIN_SPEED_MPS);
    }

    float vE = (dE / dist) * speedMps;
    float vN = (dN / dist) * speedMps;
    float rad = localHeading * DEG2RAD;
    float s = sinf(rad);
    float c = cosf(rad);

    float vxMps = vE * s + vN * c;
    float vyMps = -vE * c + vN * s;
    float invMax = (cfg::OPENLOOP_MAX_SPEED_MPS > 1e-3f) ? (1.0f / cfg::OPENLOOP_MAX_SPEED_MPS) : 0.0f;
    vx = constrain(vxMps * invMax, -1.0f, 1.0f);
    vy = constrain(vyMps * invMax, -1.0f, 1.0f);
  }

  out.cmd = {vx, vy, wz};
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
bool  pathFollowerCogValid() { return hasCog; }
float pathFollowerCog() { return estCogDeg; }
int   pathFollowerWaypointId() { return activeWpId; }
float pathFollowerCte() { return lastCte; }
