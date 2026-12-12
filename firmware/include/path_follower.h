#pragma once
#include "kinematics.h"
#include "types.h"

// Pengikut lintasan (path follower) lokal berbasis dead reckoning + kompas CMPS12.
// Digunakan saat REQUIRE_GPS_FOR_PATH = false (atau fallback tanpa GPS).

struct PathStepResult {
  BodyCmd cmd;            // perintah ternormalisasi vx, vy, wz (-1..1)
  int     waypointId;     // ID waypoint aktif (1..N)
  float   cte_m;          // cross-track error terhadap segmen aktif (m)
  bool    completed;      // true bila waypoint terakhir telah tercapai
};

void pathFollowerReset(float refHeadingDeg);
void pathFollowerStart(const Route &route, bool resumeFromPause);
PathStepResult pathFollowerStep(const Route &route, float compassHeadingDeg, float dt);

// Integrasikan kecepatan bodi aktual (hasil slew limiter) ke estimasi posisi lokal (East, North).
void pathFollowerIntegrate(const BodyCmd &appliedCmd, float compassHeadingDeg, float dt);

bool  pathFollowerPoseValid();
float pathFollowerEast();
float pathFollowerNorth();
float pathFollowerLocalHeading(float compassHeadingDeg);
int   pathFollowerWaypointId();
float pathFollowerCte();
