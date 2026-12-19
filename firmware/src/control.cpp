#include "control.h"
#include <Arduino.h>
#include "bus.h"
#include "compass.h"
#include "config.h"
#include "encoder.h"
#include "gps.h"
#include "kinematics.h"
#include "localization.h"
#include "mission.h"
#include "motors.h"
#include "path_follower.h"
#include "pid.h"

// ---- Keadaan mode manual ----
static BodyCmd manualTarget = {0, 0, 0};
static bool manualActive = false;
static uint32_t lastManualMs = 0;
static uint32_t lastRejectAckMs = 0;

// ---- Heading-hold PID ----
static float lockTarget = -1;      // -1 = belum ada target
static float prevErr = 0;
static float headingInt = 0;

// ---- Keadaan siklus ----
static uint32_t lastStepMs = 0;
static TickType_t lastWakeTick = 0;
static BodyCmd lastAppliedCmd = {0, 0, 0};
static float prevHeading = 0;
static float yawRate = 0;
static Snapshot snap;
static WheelPid wheelPid[cfg::WHEEL_COUNT];
static uint32_t seenOriginVersion = 0;

static float wrap180(float a) {
  while (a < -180.0f) a += 360.0f;
  while (a > 180.0f) a -= 360.0f;
  return a;
}

static void holdReset() { lockTarget = -1; prevErr = 0; headingInt = 0; }

// Koreksi wz (+ = berlawanan jarum jam) untuk menjaga arah saat bergerak lurus. Bearing CMPS12
// naik searah jarum jam, jadi error positif berarti robot harus berputar searah jarum jam (wz negatif).
static float headingHoldWz(float heading, float dt) {
  if (lockTarget < 0) lockTarget = heading;
  float err = wrap180(lockTarget - heading);
  if (fabsf(err) <= cfg::COMPASS_YAW_DEADBAND_DEG) {
    // Bekukan integral di dalam deadband dan tetap pertahankan bias wz untuk melawan bias motor RL.
    prevErr = err;
    float wzBias = -(cfg::HEADING_KI * headingInt) / 255.0f;
    return constrain(wzBias, -cfg::HEADING_HOLD_MAX, cfg::HEADING_HOLD_MAX);
  }
  headingInt = constrain(headingInt + err * dt, -cfg::HEADING_I_MAX, cfg::HEADING_I_MAX);
  float dErr = (err - prevErr) * (cfg::HEADING_KD_REF_S / dt);   // setara per 10 ms seperti robot lama
  prevErr = err;
  float rotPwm = cfg::HEADING_KP * err + cfg::HEADING_KI * headingInt + cfg::HEADING_KD * dErr;
  float wz = -rotPwm / 255.0f;
  return constrain(wz, -cfg::HEADING_HOLD_MAX, cfg::HEADING_HOLD_MAX);
}

static void haltAll() {
  manualActive = false;
  manualTarget = {0, 0, 0};
  lastAppliedCmd = {0, 0, 0};
  holdReset();
  slewReset();
  for (auto &p : wheelPid) p.reset();
  motorsStop();
}

static void postAck(const char *cmdId, bool accepted, const char *reason) {
  Ack a = {};
  strncpy(a.cmdId, cmdId, sizeof(a.cmdId) - 1);
  a.accepted = accepted;
  if (reason) strncpy(a.reason, reason, sizeof(a.reason) - 1);
  a.state = missionState();
  a.tsMs = millis();
  busPostAck(a);
}

static bool linkOk(uint32_t now) {
  return busLinkUp() && (now - busLastHeartbeatMs()) <= cfg::COMMS_WATCHDOG_MS;
}

static void handleManual(const Command &c, uint32_t now) {
  if (!missionManualAllowed()) {
    manualActive = false;
    if (now - lastRejectAckMs > 1000) {     // batasi ack penolakan agar tidak membanjiri broker
      lastRejectAckMs = now;
      postAck(c.cmdId, false, "INVALID_STATE");
    }
    return;
  }
  bool was = manualActive;
  manualTarget = {constrain(c.vx, -1.0f, 1.0f), constrain(c.vy, -1.0f, 1.0f), constrain(c.wz, -1.0f, 1.0f)};
  lastManualMs = now;
  manualActive = fabsf(manualTarget.vx) > 0.001f || fabsf(manualTarget.vy) > 0.001f ||
                 fabsf(manualTarget.wz) > 0.001f;
  if (!was && manualActive) postAck(c.cmdId, true, nullptr);
}

static void handleCommand(const Command &c, uint32_t now) {
  MissionState before = missionState();
  switch (c.kind) {
    case Command::MISSION: {
      GpsData g = gpsRead();
      MissionInputs in = {linkOk(now), compassReady(), g.fixType, {false, "GPS_NO_FIX", 0, 0}};
      if (c.action == MissionAction::SET_HOME && cfg::REQUIRE_GPS_FOR_PATH) in.home = gpsHomeFix();
      MissionResult r = missionHandleAction(c.action, in);
      if (r.accepted && c.action == MissionAction::START) {
        pathFollowerStart(missionRoute(), localizationPose(now), false);
      } else if (r.accepted && c.action == MissionAction::RESUME) {
        pathFollowerStart(missionRoute(), localizationPose(now), true);
      }
      postAck(c.cmdId, r.accepted, r.reason);
      break;
    }
    case Command::ROUTE: {
      MissionResult r = missionLoadRoute(*c.route);
      postAck(c.cmdId, r.accepted, r.reason);
      break;
    }
    case Command::MANUAL:
      handleManual(c, now);
      break;
  }
  if (missionState() != before && !missionManualAllowed()) haltAll();
}

static void updateStatus(uint32_t now, float dt) {
  MissionState prevState = snap.state;
  bool prevRoute = snap.routeLoaded, prevCmps = snap.cmpsReady, prevManual = snap.manualActive;
  int prevFix = snap.gpsFix, prevSats = snap.gpsSats;
  bool prevOrigin = snap.originSet;
  char prevMode[sizeof(snap.gpsMode)];
  memcpy(prevMode, snap.gpsMode, sizeof(prevMode));
  char prevFault[sizeof(snap.faultCode)];
  memcpy(prevFault, snap.faultCode, sizeof(prevFault));

  snap.state = missionState();
  snap.routeLoaded = missionRouteLoaded();
  strncpy(snap.routeId, missionRouteId(), sizeof(snap.routeId) - 1);
  snap.cmpsReady = compassReady();
  snap.originSet = missionOriginSet();
  missionOrigin(snap.originLat, snap.originLon);

  GpsData g = gpsRead();
  snap.gpsFix = g.fixType;
  snap.gpsSats = g.sats;
  snap.gpsHdop = g.hdop;
  snap.gpsPosValid = g.fixType >= 2;
  snap.lat = g.lat;
  snap.lon = g.lon;
  strncpy(snap.gpsMode, gpsModeName(gpsMode()), sizeof(snap.gpsMode) - 1);
  LocalPose p = localizationPose(now);
  if (!cfg::REQUIRE_GPS_FOR_PATH && pathFollowerPoseValid()) {
    snap.poseValid = true;
    snap.east_m = pathFollowerEast();
    snap.north_m = pathFollowerNorth();
    snap.waypointId = pathFollowerWaypointId();
    snap.cteValid = true;
    snap.cte_m = pathFollowerCte();
  } else {
    snap.poseValid = p.valid;
    snap.east_m = p.east_m;
    snap.north_m = p.north_m;
    snap.waypointId = pathFollowerWaypointId();
    snap.cteValid = (snap.state == MissionState::RUNNING && p.valid);
    snap.cte_m = pathFollowerCte();
  }
  snap.manualActive = manualActive;
  strncpy(snap.faultCode, missionFaultCode(), sizeof(snap.faultCode) - 1);

  float h = 0.0f;
  if (snap.cmpsReady) {
    h = compassHeading();
    snap.headingValid = true;
  } else if (pathFollowerCogValid()) {
    h = pathFollowerCog();
    snap.headingValid = true;
  } else if (g.cogValid) {
    h = g.cogDeg;
    snap.headingValid = true;
  } else {
    snap.headingValid = false;
  }
  snap.heading_deg = h;
  if (snap.headingValid && dt > 0) yawRate += 0.2f * (wrap180(h - prevHeading) / dt - yawRate);
  else yawRate = 0.0f;
  prevHeading = h;
  snap.yawRate_dps = yawRate;

  if (snap.state != prevState || snap.routeLoaded != prevRoute || snap.cmpsReady != prevCmps ||
      snap.manualActive != prevManual || strcmp(snap.faultCode, prevFault) != 0 ||
      snap.gpsFix != prevFix || snap.gpsSats != prevSats ||
      strcmp(snap.gpsMode, prevMode) != 0 || snap.originSet != prevOrigin)
    snap.statusVersion++;
  busPublishSnapshot(snap);
}

void controlBegin() {
  missionBegin();
  encoderBegin();
  for (auto &p : wheelPid)
    p = {cfg::WHEEL_KFF, cfg::WHEEL_KS, cfg::WHEEL_KP, cfg::WHEEL_KI, cfg::WHEEL_KD, (float)cfg::PWM_LIMIT};
  memset(&snap, 0, sizeof(snap));
  snap.state = MissionState::IDLE;
  snap.statusVersion = 1;
  lastStepMs = millis();
  lastWakeTick = xTaskGetTickCount();
  lastAppliedCmd = {0, 0, 0};
}

void controlStep() {
  vTaskDelayUntil(&lastWakeTick, pdMS_TO_TICKS(cfg::CONTROL_PERIOD_MS));
  uint32_t now = millis();
  float dt = (now - lastStepMs) / 1000.0f;
  if (dt <= 0.0f || dt > 0.25f) dt = cfg::CONTROL_PERIOD_MS / 1000.0f;
  lastStepMs = now;

  compassUpdate(lastAppliedCmd.wz);
  encoderUpdate(dt);

  // Titik asal baru (SET_HOME) mereset estimasi; prediksi 50 Hz + koreksi GPS difusikan ke estimasi posisi.
  if (missionOriginVersion() != seenOriginVersion) {
    seenOriginVersion = missionOriginVersion();
    double oLat, oLon;
    missionOrigin(oLat, oLon);
    localizationSetOrigin(oLat, oLon);
    pathFollowerReset(compassHeading());
  }
  if (compassReady() && (missionState() == MissionState::RUNNING || manualActive)) {
    localizationPredict(lastAppliedCmd, compassHeading(), dt);
  }
  bool zuptActive = (missionState() == MissionState::RUNNING) &&
                    (fabsf(lastAppliedCmd.vx) < 0.02f && fabsf(lastAppliedCmd.vy) < 0.02f);
  localizationUpdate(gpsRead(), lastAppliedCmd, zuptActive, now);

  // Perintah masuk dari task komunikasi.
  Command c;
  while (busNextCommand(c)) {
    handleCommand(c, now);
    delete c.route;    // nullptr kecuali untuk ROUTE; delete nullptr aman
  }

  // Watchdog: komunikasi (RUNNING & auto-resume PAUSED_COMMS_LOSS), sensor, dan perintah manual.
  MissionState before = missionState();
  missionTick(linkOk(now), compassReady());
  if (missionState() != before && missionState() != MissionState::RUNNING && !missionManualAllowed()) haltAll();

  if (manualActive && (now - lastManualMs > cfg::MANUAL_WATCHDOG_MS || !missionManualAllowed())) {
    haltAll();     // perintah manual tidak boleh tertinggal aktif
  }

  // Target kecepatan bodi.
  GpsData gpsNow = gpsRead();
  BodyCmd target = {0, 0, 0};
  if (missionState() == MissionState::RUNNING) {
    PathStepResult step = cfg::REQUIRE_GPS_FOR_PATH
                              ? pathFollowerStepGps(missionRoute(), localizationPose(now), gpsNow,
                                                    compassReady(), compassHeading(), now, dt)
                              : pathFollowerStepDeadReckoning(missionRoute(), compassHeading(), dt);
    if (step.completed) {
      missionComplete();
      haltAll();
    } else {
      target = step.cmd;
    }
  } else if (manualActive) {
    target = manualTarget;
    bool translating = fabsf(target.vx) > cfg::HOLD_TRANSLATE_MIN || fabsf(target.vy) > cfg::HOLD_TRANSLATE_MIN;
    bool rotating = fabsf(target.wz) > cfg::HOLD_ROTATE_MAX;
    if (translating && !rotating && compassReady()) target.wz += headingHoldWz(compassHeading(), dt);
    else holdReset();
  }

  BodyCmd cmd = slewLimit(target, dt);
  lastAppliedCmd = cmd;
  if (!cfg::REQUIRE_GPS_FOR_PATH && missionState() == MissionState::RUNNING) {
    pathFollowerIntegrate(cmd, compassHeading(), dt);
  }
  float u[cfg::WHEEL_COUNT];
  mecanumMix(cmd, u);

  bool closedLoop = encoderEnabled() && cfg::WHEEL_RPM_MAX > 0;
  snap.rpmValid = closedLoop;
  if (closedLoop) {
    int pwm[cfg::WHEEL_COUNT];
    for (int i = 0; i < cfg::WHEEL_COUNT; i++) {
      snap.targetRpm[i] = u[i] * cfg::WHEEL_RPM_MAX;
      snap.measRpm[i] = encoderRpm(i);
      pwm[i] = (int)wheelPid[i].update(snap.targetRpm[i], snap.measRpm[i], dt);
      if (u[i] == 0) { pwm[i] = 0; wheelPid[i].reset(); }
    }
    motorsDrivePwm(pwm);
  } else {
    motorsDriveNormalized(u);
  }

  if (cfg::REQUIRE_GPS_FOR_PATH) {
    snap.targetVx = target.vx * cfg::GPS_CRUISE_SPEED_MPS;
    snap.targetVy = target.vy * cfg::GPS_CRUISE_SPEED_MPS;
    snap.targetWz = target.wz;
    snap.measVelValid = (gpsNow.fixType >= 2);
    snap.measVx = gpsNow.speedMps;
    snap.measVy = 0.0f;
    snap.measWz = cmd.wz;
  } else {
    snap.targetVx = target.vx * cfg::OPENLOOP_MAX_SPEED_MPS;
    snap.targetVy = target.vy * cfg::OPENLOOP_MAX_SPEED_MPS;
    snap.targetWz = target.wz;
    snap.measVelValid = true;
    snap.measVx = cmd.vx * cfg::OPENLOOP_MAX_SPEED_MPS;
    snap.measVy = cmd.vy * cfg::OPENLOOP_MAX_SPEED_MPS;
    snap.measWz = cmd.wz;
  }
  updateStatus(now, dt);
}
