#include "motors.h"
#include <Arduino.h>

static void standby(bool on) {
  digitalWrite(cfg::STBY_FRONT, on ? LOW : HIGH);
  digitalWrite(cfg::STBY_REAR,  on ? LOW : HIGH);
}

static void drive(const cfg::MotorPins &m, int speed) {
  speed = constrain(speed, -255, 255);
  if (speed == 0) {
    digitalWrite(m.in1, LOW);  digitalWrite(m.in2, LOW);
  } else if (speed < 0) {
    digitalWrite(m.in1, LOW);  digitalWrite(m.in2, HIGH);
    speed = -speed;
  } else {
    digitalWrite(m.in1, HIGH); digitalWrite(m.in2, LOW);
  }
  analogWrite(m.pwm, speed);
}

void motorsBegin() {
  // Level diset sebelum pin menjadi output agar tidak ada glitch HIGH pada STBY.
  digitalWrite(cfg::STBY_FRONT, LOW);
  digitalWrite(cfg::STBY_REAR, LOW);
  pinMode(cfg::STBY_FRONT, OUTPUT);
  pinMode(cfg::STBY_REAR, OUTPUT);
  for (const auto &m : cfg::WHEEL_PINS) {
    digitalWrite(m.in1, LOW);
    digitalWrite(m.in2, LOW);
    pinMode(m.pwm, OUTPUT);
    pinMode(m.in1, OUTPUT);
    pinMode(m.in2, OUTPUT);
    analogWrite(m.pwm, 0);
  }
}

void motorsDrivePwm(const int pwm[cfg::WHEEL_COUNT]) {
  bool any = false;
  for (int i = 0; i < cfg::WHEEL_COUNT; i++) {
    drive(cfg::WHEEL_PINS[i], pwm[i]);
    any |= pwm[i] != 0;
  }
  standby(!any);   // STBY aktif hanya saat ada perintah gerak
}

void motorsDriveNormalized(const float u[cfg::WHEEL_COUNT]) {
  int pwm[cfg::WHEEL_COUNT];
  for (int i = 0; i < cfg::WHEEL_COUNT; i++) {
    float a = fabsf(u[i]);
    if (a < 0.001f) { pwm[i] = 0; continue; }
    a = min(a, 1.0f);
    // Terapkan WHEEL_GAIN setelah pemetaan PWM agar gain > 1.0 (misal RL 1.20) tidak terpotong di PWM_LIMIT.
    float basePwm = cfg::PWM_MIN_START + a * (cfg::PWM_LIMIT - cfg::PWM_MIN_START);
    int p = (int)(basePwm * cfg::WHEEL_GAIN[i] + 0.5f);
    p = constrain(p, cfg::PWM_MIN_START, cfg::PWM_GAIN_CEILING);
    pwm[i] = u[i] < 0 ? -p : p;
  }
  motorsDrivePwm(pwm);
}

void motorsStop() {
  const int zero[cfg::WHEEL_COUNT] = {0, 0, 0, 0};
  motorsDrivePwm(zero);
}
