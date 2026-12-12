#include "types.h"
#include <string.h>

static const char *const STATE_NAMES[] = {
  "IDLE", "ROUTE_LOADED", "RUNNING", "PAUSED", "PAUSED_COMMS_LOSS",
  "COMPLETED", "STOPPED", "ESTOP", "FAULT"
};

static const char *const ACTION_NAMES[] = {
  "SET_HOME", "START", "PAUSE", "RESUME", "STOP", "ESTOP", "RESET"
};

const char *missionStateName(MissionState s) { return STATE_NAMES[(int)s]; }

bool parseMissionAction(const char *name, MissionAction &out) {
  if (!name) return false;
  for (int i = 0; i < (int)(sizeof(ACTION_NAMES) / sizeof(ACTION_NAMES[0])); i++) {
    if (strcmp(name, ACTION_NAMES[i]) == 0) { out = (MissionAction)i; return true; }
  }
  return false;
}
