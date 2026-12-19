#pragma once
#include "gps.h"
#include "kinematics.h"
#include "localization.h"
#include "types.h"

// Pengikut lintasan (path follower):
// - Mode utama (REQUIRE_GPS_FOR_PATH = true, CMPS12 aktif): posisi GPS (E, N) + heading CMPS12 50 Hz
//   dengan PD heading-hold dan gerak holonomic / nose-first.
// - Fallback (REQUIRE_COMPASS_FOR_PATH = false, CMPS12 tidak aktif): maju + belok menggunakan COG GPS.
// - Mode cadangan (REQUIRE_GPS_FOR_PATH = false): dead reckoning lokal + CMPS12.

struct PathStepResult {
  BodyCmd cmd;            // perintah ternormalisasi vx, vy, wz (-1..1)
  int     waypointId;     // ID waypoint aktif (1..N)
  float   cte_m;          // cross-track error terhadap segmen aktif (m)
  bool    completed;      // true bila waypoint terakhir telah tercapai
};

void pathFollowerReset(float refHeadingDeg);
void pathFollowerStart(const Route &route, const LocalPose &pose, bool resumeFromPause);

// Navigasi outdoor berbasis GPS (memakai CMPS12 50 Hz bila cmpsReady=true, fallback COG bila false).
PathStepResult pathFollowerStepGps(const Route &route, const LocalPose &pose, const GpsData &gps,
                                   bool cmpsReady, float compassHeadingDeg, uint32_t now, float dt);

// Mode cadangan: Dead reckoning lokal (tanpa GPS).
PathStepResult pathFollowerStepDeadReckoning(const Route &route, float compassHeadingDeg, float dt);
void pathFollowerIntegrate(const BodyCmd &appliedCmd, float compassHeadingDeg, float dt);

bool  pathFollowerPoseValid();
float pathFollowerEast();
float pathFollowerNorth();
float pathFollowerLocalHeading(float compassHeadingDeg);
bool  pathFollowerCogValid();
float pathFollowerCog();
int   pathFollowerWaypointId();
float pathFollowerCte();
