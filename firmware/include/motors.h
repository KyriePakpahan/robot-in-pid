#pragma once
#include "config.h"

// Empat motor roda mecanum lewat 2x TB6612FNG, urutan [FL, FR, RL, RR].
void motorsBegin();                                   // STBY LOW paling awal, panggil pertama di setup()
void motorsDriveNormalized(const float u[cfg::WHEEL_COUNT]);   // -1..1, memakai PWM_MIN_START dan PWM_LIMIT
void motorsDrivePwm(const int pwm[cfg::WHEEL_COUNT]);          // -255..255 langsung (jalur PID roda)
void motorsStop();                                    // PWM 0, arah LOW, STBY LOW
