#include "mission.h"
#include <Arduino.h>

static MissionState state = MissionState::IDLE;
static Route route;
static bool routeLoaded = false;
static bool originSet = false;
static double originLat = 0, originLon = 0;
static uint32_t originVersion = 0;
static char faultCode[24] = "";

void missionBegin() {
  state = MissionState::IDLE;
  routeLoaded = false;
  originSet = false;
  originVersion = 0;
  faultCode[0] = 0;
}

MissionState missionState() { return state; }

static MissionResult ok() { return {true, nullptr}; }
static MissionResult no(const char *why) { return {false, why}; }

static void enterFault(const char *code) {
  strncpy(faultCode, code, sizeof(faultCode) - 1);
  faultCode[sizeof(faultCode) - 1] = 0;
  state = MissionState::FAULT;
}

static bool isIn(MissionState s, std::initializer_list<MissionState> set) {
  for (auto x : set) if (x == s) return true;
  return false;
}

MissionResult missionHandleAction(MissionAction a, const MissionInputs &in) {
  using S = MissionState;
  switch (a) {
    case MissionAction::ESTOP:
      state = S::ESTOP;
      return ok();

    case MissionAction::RESET:
      if (!isIn(state, {S::ROUTE_LOADED, S::COMPLETED, S::STOPPED, S::ESTOP, S::FAULT}))
        return no("INVALID_STATE");
      routeLoaded = false;
      faultCode[0] = 0;
      state = S::IDLE;
      return ok();

    case MissionAction::SET_HOME:
      if (!isIn(state, {S::IDLE, S::ROUTE_LOADED, S::COMPLETED, S::STOPPED})) return no("INVALID_STATE");
      if (cfg::REQUIRE_GPS_FOR_PATH) {
        if (!in.home.ok) return no(in.home.reason);
        originLat = in.home.lat;
        originLon = in.home.lon;
      } else {
        if (cfg::REQUIRE_COMPASS_FOR_PATH && !in.cmpsReady) return no("CMPS12_NOT_READY");
        originLat = 0.0;
        originLon = 0.0;
      }
      originSet = true;
      originVersion++;
      return ok();

    case MissionAction::START:
      if (state == S::IDLE) return no("NO_ROUTE");
      if (state != S::ROUTE_LOADED) return no("INVALID_STATE");
      if (!originSet) return no("ORIGIN_NOT_SET");
      if (cfg::REQUIRE_COMPASS_FOR_PATH && !in.cmpsReady) return no("CMPS12_NOT_READY");
      if (cfg::REQUIRE_GPS_FOR_PATH && in.gpsFix < 2) return no("GPS_NO_FIX");
      if (!cfg::PATH_FOLLOWING_ENABLED) return no("NAV_NOT_AVAILABLE");
      faultCode[0] = 0;
      state = S::RUNNING;
      return ok();

    case MissionAction::PAUSE:
      if (state != S::RUNNING) return no("INVALID_STATE");
      state = S::PAUSED;
      return ok();

    case MissionAction::RESUME:
      if (!isIn(state, {S::PAUSED, S::PAUSED_COMMS_LOSS})) return no("INVALID_STATE");
      if (!in.linkOk) return no("COMMS_LOST");
      if (cfg::REQUIRE_COMPASS_FOR_PATH && !in.cmpsReady) return no("CMPS12_NOT_READY");
      faultCode[0] = 0;
      state = S::RUNNING;
      return ok();

    case MissionAction::STOP:
      if (!isIn(state, {S::RUNNING, S::PAUSED, S::PAUSED_COMMS_LOSS})) return no("INVALID_STATE");
      state = S::STOPPED;
      return ok();
  }
  return no("UNKNOWN_ACTION");
}

MissionResult missionLoadRoute(const Route &r) {
  using S = MissionState;
  if (!isIn(state, {S::IDLE, S::ROUTE_LOADED, S::COMPLETED, S::STOPPED})) return no("INVALID_STATE");
  route = r;
  routeLoaded = true;
  state = S::ROUTE_LOADED;
  return ok();
}

void missionTick(bool linkOk, bool cmpsReady) {
  // Auto-resume HANYA untuk PAUSED_COMMS_LOSS saat sinyal MQTT pulih & kompas siap.
  // PAUSED manual dari operator (laptop) tetap berhenti sampai operator klik Resume.
  if (state == MissionState::PAUSED_COMMS_LOSS) {
    if (linkOk && (!cfg::REQUIRE_COMPASS_FOR_PATH || cmpsReady)) {
      state = MissionState::RUNNING;
    }
    return;
  }
  if (state != MissionState::RUNNING) return;
  if (!linkOk) state = MissionState::PAUSED_COMMS_LOSS;
  else if (cfg::REQUIRE_COMPASS_FOR_PATH && !cmpsReady) {
    // Pause aman (bisa di-Resume setelah CMPS12 pulih) alih-alih FAULT permanen.
    strncpy(faultCode, "CMPS12_LOST", sizeof(faultCode) - 1);
    faultCode[sizeof(faultCode) - 1] = 0;
    state = MissionState::PAUSED;
  }
}

bool missionManualAllowed() {
  return isIn(state, {MissionState::IDLE, MissionState::ROUTE_LOADED,
                      MissionState::COMPLETED, MissionState::STOPPED});
}

bool missionRouteLoaded() { return routeLoaded; }
const char *missionRouteId() { return routeLoaded ? route.id : ""; }
const Route &missionRoute() { return route; }
void missionComplete() {
  if (state == MissionState::RUNNING) state = MissionState::COMPLETED;
}
bool missionOriginSet() { return originSet; }
void missionOrigin(double &lat, double &lon) { lat = originLat; lon = originLon; }
uint32_t missionOriginVersion() { return originVersion; }
const char *missionFaultCode() { return faultCode; }
