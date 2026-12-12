#pragma once
#include "gps.h"
#include "types.h"

// State machine misi (PRD Kontrol 5.3 / PRD Backend 4.3). Hanya dipakai dari task kontrol.
struct MissionResult {
  bool accepted;
  const char *reason;      // nullptr jika diterima
};

// Masukan keadaan sensor yang dibutuhkan untuk memvalidasi perintah.
struct MissionInputs {
  bool linkOk;
  bool cmpsReady;
  int  gpsFix;
  HomeFix home;        // hanya diisi untuk SET_HOME
};

void missionBegin();
MissionState missionState();

MissionResult missionHandleAction(MissionAction a, const MissionInputs &in);
MissionResult missionLoadRoute(const Route &r);
void missionTick(bool linkOk, bool cmpsReady);   // watchdog komunikasi dan sensor

bool missionManualAllowed();         // manual hanya di luar misi otonom, ESTOP, dan FAULT
bool missionRouteLoaded();
const char *missionRouteId();
const Route &missionRoute();
void missionComplete();
bool missionOriginSet();
void missionOrigin(double &lat, double &lon);
uint32_t missionOriginVersion();     // naik setiap SET_HOME berhasil
const char *missionFaultCode();      // "" jika tidak ada
