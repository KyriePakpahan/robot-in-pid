#include "encoder.h"
#include <Arduino.h>

static bool active = false;
static volatile int32_t counts[cfg::WHEEL_COUNT];
static int32_t lastCounts[cfg::WHEEL_COUNT];
static float rpm[cfg::WHEEL_COUNT];

static void IRAM_ATTR onEdgeA(void *arg) {
  int w = (int)(intptr_t)arg;
  bool a = digitalRead(cfg::ENCODER_PIN_A[w]);
  bool b = digitalRead(cfg::ENCODER_PIN_B[w]);
  counts[w] += (a == b) ? 1 : -1;
}

void encoderBegin() {
  if (!cfg::ENCODER_ENABLED || cfg::ENCODER_CPR <= 0) return;
  for (int w = 0; w < cfg::WHEEL_COUNT; w++) {
    if (cfg::ENCODER_PIN_A[w] < 0 || cfg::ENCODER_PIN_B[w] < 0) return;   // konfigurasi belum lengkap
  }
  for (int w = 0; w < cfg::WHEEL_COUNT; w++) {
    pinMode(cfg::ENCODER_PIN_A[w], INPUT_PULLUP);
    pinMode(cfg::ENCODER_PIN_B[w], INPUT_PULLUP);
    attachInterruptArg(cfg::ENCODER_PIN_A[w], onEdgeA, (void *)(intptr_t)w, CHANGE);
  }
  active = true;
}

bool encoderEnabled() { return active; }

void encoderUpdate(float dt) {
  if (!active || dt <= 0) return;
  for (int w = 0; w < cfg::WHEEL_COUNT; w++) {
    int32_t c = counts[w];
    float turns = (c - lastCounts[w]) / (cfg::ENCODER_CPR * 2.0f);   // CHANGE = 2 hitungan per siklus A
    lastCounts[w] = c;
    float inst = turns / dt * 60.0f;
    rpm[w] += cfg::RPM_FILTER_ALPHA * (inst - rpm[w]);
  }
}

float encoderRpm(int wheel) { return active ? rpm[wheel] : 0.0f; }
