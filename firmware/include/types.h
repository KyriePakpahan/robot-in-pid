#pragma once
#include <Arduino.h>
#include "config.h"

// Tipe bersama antara task kontrol (core 1) dan task komunikasi (core 0).

enum class MissionState : uint8_t {
  IDLE, ROUTE_LOADED, RUNNING, PAUSED, PAUSED_COMMS_LOSS, COMPLETED, STOPPED, ESTOP, FAULT
};

const char *missionStateName(MissionState s);

enum class MissionAction : uint8_t { SET_HOME, START, PAUSE, RESUME, STOP, ESTOP, RESET };

// Mengembalikan false jika nama tidak dikenal.
bool parseMissionAction(const char *name, MissionAction &out);

struct Waypoint {
  int   id;
  float east_m, north_m, speed_mps;
  bool  hasHeading;
  float heading_deg;
};

struct Route {
  char id[32];
  int  count;
  Waypoint wp[cfg::MAX_WAYPOINTS];
};

struct Command {
  enum Kind : uint8_t { MISSION, ROUTE, MANUAL } kind;
  char cmdId[40];
  MissionAction action;       // MISSION
  float vx, vy, wz;           // MANUAL, -1..1
  Route *route;               // ROUTE: dimiliki penerima, harus di-delete
};

struct Ack {
  char cmdId[40];
  bool accepted;
  char reason[24];
  MissionState state;
  uint32_t tsMs;
};

// Potret keadaan robot untuk status dan telemetri.
struct Snapshot {
  MissionState state;
  char routeId[32];
  bool routeLoaded;
  bool cmpsReady;
  bool originSet;
  int  gpsFix;
  int  gpsSats;
  float gpsHdop;                          // 99.9 jika tidak diketahui
  bool gpsPosValid;                       // lat/lon valid (fix >= 2D dan tidak basi)
  double lat, lon;
  bool poseValid;                         // east/north valid
  float east_m, north_m;
  int   waypointId;
  bool  cteValid;
  float cte_m;
  double originLat, originLon;
  char gpsMode[12];
  bool manualActive;
  char faultCode[24];
  bool headingValid;
  float heading_deg, yawRate_dps;
  float targetVx, targetVy, targetWz;
  bool  measVelValid;
  float measVx, measVy, measWz;
  bool  rpmValid;
  float targetRpm[cfg::WHEEL_COUNT];
  float measRpm[cfg::WHEEL_COUNT];
  uint32_t statusVersion;                 // naik setiap ada perubahan yang perlu dipublikasikan
};
