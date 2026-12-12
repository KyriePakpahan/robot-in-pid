#include "kinematics.h"
#include <Arduino.h>

static BodyCmd current = {0, 0, 0};

static float approach(float cur, float target, float maxStep) {
  float d = target - cur;
  if (d > maxStep) return cur + maxStep;
  if (d < -maxStep) return cur - maxStep;
  return target;
}

BodyCmd slewLimit(const BodyCmd &target, float dt) {
  current.vx = approach(current.vx, target.vx, cfg::SLEW_V_PER_S * dt);
  current.vy = approach(current.vy, target.vy, cfg::SLEW_V_PER_S * dt);
  current.wz = approach(current.wz, target.wz, cfg::SLEW_WZ_PER_S * dt);
  return current;
}

void slewReset() { current = {0, 0, 0}; }

// Sama dengan matriks PRD 4.3 tanpa faktor 1/r dan L (dinormalisasi), dan identik dengan
// mixing robot lama (x = -vy, y = vx, rot searah jarum jam = -wz).
void mecanumMix(const BodyCmd &b, float u[cfg::WHEEL_COUNT]) {
  u[cfg::FL] = b.vx - b.vy - b.wz;
  u[cfg::FR] = b.vx + b.vy + b.wz;
  u[cfg::RL] = b.vx + b.vy - b.wz;
  u[cfg::RR] = b.vx - b.vy + b.wz;

  float m = 0;
  for (int i = 0; i < cfg::WHEEL_COUNT; i++) m = max(m, fabsf(u[i]));
  if (m > 1.0f)
    for (int i = 0; i < cfg::WHEEL_COUNT; i++) u[i] /= m;
}
