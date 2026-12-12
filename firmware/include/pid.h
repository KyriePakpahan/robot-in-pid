#pragma once
#include <Arduino.h>

// PID kecepatan roda: feedforward + gesekan statis + PID dengan anti-windup (clamping).
// Turunan dihitung pada pengukuran (bukan error) agar tidak melonjak saat target berubah.
// Keluaran dalam satuan PWM (-outMax..outMax). 
struct WheelPid {
  float kff, ks, kp, ki, kd, outMax;
  float integ = 0, prevMeas = 0;
  bool  primed = false;

  void reset() { integ = 0; primed = false; }

  float update(float target, float meas, float dt) {
    float err = target - meas;
    float d = primed ? -(meas - prevMeas) / dt : 0.0f;
    prevMeas = meas;
    primed = true;

    float ff = kff * target + (target > 0 ? ks : (target < 0 ? -ks : 0.0f));
    float u = ff + kp * err + ki * integ + kd * d;
    float sat = constrain(u, -outMax, outMax);
    // Integrator hanya bertambah jika tidak jenuh, atau jika error menarik keluaran ke dalam batas.
    if (u == sat || (u > 0) != (err > 0)) integ += err * dt;
    return sat;
  }
};
