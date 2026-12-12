#include "bus.h"
#include <Arduino.h>

static QueueHandle_t cmdQueue, ackQueue;
static SemaphoreHandle_t snapMutex;
static Snapshot snap;
static volatile bool linkUp = false;
static volatile uint32_t lastHeartbeat = 0;

void busBegin() {
  cmdQueue = xQueueCreate(8, sizeof(Command));
  ackQueue = xQueueCreate(16, sizeof(Ack));
  snapMutex = xSemaphoreCreateMutex();
  memset(&snap, 0, sizeof(snap));
  snap.state = MissionState::IDLE;
}

bool busPostCommand(const Command &c) { return xQueueSend(cmdQueue, &c, 0) == pdTRUE; }
bool busNextCommand(Command &c) { return xQueueReceive(cmdQueue, &c, 0) == pdTRUE; }

bool busPostAck(const Ack &a) { return xQueueSend(ackQueue, &a, 0) == pdTRUE; }
bool busNextAck(Ack &a) { return xQueueReceive(ackQueue, &a, 0) == pdTRUE; }

void busPublishSnapshot(const Snapshot &s) {
  xSemaphoreTake(snapMutex, portMAX_DELAY);
  snap = s;
  xSemaphoreGive(snapMutex);
}

Snapshot busReadSnapshot() {
  Snapshot s;
  xSemaphoreTake(snapMutex, portMAX_DELAY);
  s = snap;
  xSemaphoreGive(snapMutex);
  return s;
}

void busSetLinkUp(bool up) {
  linkUp = up;
  if (up) lastHeartbeat = millis();   // beri waktu 3 detik untuk heartbeat pertama
}
bool busLinkUp() { return linkUp; }
void busMarkHeartbeat() { lastHeartbeat = millis(); }
uint32_t busLastHeartbeatMs() { return lastHeartbeat; }
