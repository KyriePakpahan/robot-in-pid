#pragma once

// Kompas CMPS12 lewat I2C. Hanya dipakai dari task kontrol (core 1).
void compassBegin();          // mulai I2C
bool compassConnect();        // cek CMPS12 (maks 10 kali coba, dengan pemulihan bus)
void compassUpdate();         // baca bearing terbaru
float compassHeading();       // derajat 0..360
bool compassReady();          // true jika ada pembacaan sukses dalam CMPS12_STALE_MS terakhir
