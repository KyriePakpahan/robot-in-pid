#pragma once

// Kompas CMPS12 lewat I2C. Hanya dipakai dari task kontrol (core 1).
void compassBegin();                            // mulai I2C
bool compassConnect();                          // cek CMPS12 (maks 10 kali coba, dengan pemulihan bus)
void compassUpdate(float commandedWz = 0.0f);   // baca bearing terbaru + deteksi freeze 0.0 deg
float compassHeading();                         // derajat 0..360
bool compassReady();                            // true jika ada pembacaan sukses dalam CMPS12_STALE_MS terakhir
