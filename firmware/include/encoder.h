#pragma once
#include "config.h"

// Encoder kuadratur roda (x1, kanal A dengan arah dari kanal B). Nonaktif selama
// cfg::ENCODER_ENABLED == false atau pin/CPR belum diisi di config.h.
void encoderBegin();
bool encoderEnabled();
void encoderUpdate(float dt);              // hitung RPM terfilter; panggil tiap siklus kontrol
float encoderRpm(int wheel);               // RPM terukur (+ = maju), 0 jika nonaktif
