#pragma once
#include "config.h"

// Kecepatan bodi dalam satuan perintah -1..1 (r, lx, ly belum diukur, jadi belum m/s).
// Konvensi PRD: +vx maju, +vy geser kiri, +wz putar berlawanan jarum jam.
struct BodyCmd { float vx, vy, wz; };

// Pembatas laju perubahan (PRD 4.3 butir 1).
BodyCmd slewLimit(const BodyCmd &target, float dt);
void slewReset();                                    // untuk henti darurat: keluaran langsung nol

// Mecanum X-config, urutan [FL, FR, RL, RR], dinormalisasi agar maksimum |u| <= 1.
void mecanumMix(const BodyCmd &b, float u[cfg::WHEEL_COUNT]);
