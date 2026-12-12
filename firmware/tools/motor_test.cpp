// Uji gerak terbatas: maju-mundur sebanyak CYCLES kali, lalu berhenti dan diam selamanya.
//
// Keselamatan:
//  - Berjalan sekali dari setup(); loop() hanya diam, jadi tidak pernah mengulang sendiri.
//    Mengulang uji hanya dengan menekan tombol EN (reset).
//  - Waktu gerak dibatasi LEG_MS per arah dan kecepatan dibatasi TEST_SPEED, tanpa Wi-Fi/MQTT/GPS.
//  - Ada hitung mundur START_DELAY_MS sebelum gerak, supaya robot sempat diletakkan di lantai.
//  - Ada batas waktu total MAX_TOTAL_MS; bila terlampaui, motor dihentikan.
//  - Jarak tidak diukur (belum ada encoder), jadi jarak ditentukan oleh TEST_SPEED dan LEG_MS.
#include <Arduino.h>
#include "config.h"
#include "kinematics.h"
#include "motors.h"

constexpr float    TEST_SPEED = 0.45f;        // satuan perintah 0..1 (PWM sekitar 30 + 0.45 * 120)
constexpr uint32_t LEG_MS = 700;              // lama tiap gerak maju atau mundur
constexpr uint32_t PAUSE_MS = 1500;           // jeda antar gerakan
constexpr int      CYCLES = 2;                // jumlah siklus maju lalu mundur
constexpr uint32_t START_DELAY_MS = 5000;     // hitung mundur sebelum gerak
constexpr uint32_t MAX_TOTAL_MS = 20000;      // batas keras waktu gerak seluruh uji
constexpr uint32_t STEP_MS = 20;

static uint32_t testStart;

static void halt(const char *why) {
  motorsStop();
  slewReset();
  Serial.print("STOP: ");
  Serial.println(why);
  for (;;) delay(1000);                       // diam selamanya sampai di-reset
}

// Terapkan kecepatan maju `vx` (negatif = mundur) selama `ms`, dengan rampa dari pembatas laju.
static void drive(float vx, uint32_t ms) {
  uint32_t t0 = millis(), last = t0;
  while (millis() - t0 < ms) {
    if (millis() - testStart > MAX_TOTAL_MS) halt("batas waktu total");
    uint32_t now = millis();
    float dt = (now - last) / 1000.0f;
    last = now;
    float u[cfg::WHEEL_COUNT];
    mecanumMix(slewLimit({vx, 0, 0}, dt), u);
    motorsDriveNormalized(u);
    delay(STEP_MS);
  }
}

// Turunkan kecepatan ke nol lewat pembatas laju, lalu matikan driver.
static void brake() {
  uint32_t last = millis();
  for (int i = 0; i < 50; i++) {              // maksimum 1 detik
    uint32_t now = millis();
    float dt = (now - last) / 1000.0f;
    last = now;
    BodyCmd c = slewLimit({0, 0, 0}, dt);
    float u[cfg::WHEEL_COUNT];
    mecanumMix(c, u);
    motorsDriveNormalized(u);
    if (fabsf(c.vx) < 0.001f) break;
    delay(STEP_MS);
  }
  motorsStop();
  slewReset();
}

void setup() {
  motorsBegin();                              // STBY LOW dan semua keluaran nol

  Serial.begin(cfg::SERIAL_BAUD);
  delay(500);
  Serial.println("\n=== UJI GERAK MAJU-MUNDUR ===");
  Serial.printf("Kecepatan %.2f, %u ms per arah, %d siklus. Robot akan bergerak.\n",
                TEST_SPEED, (unsigned)LEG_MS, CYCLES);
  Serial.println("Tekan EN untuk membatalkan atau mengulang. Cabut daya motor untuk henti darurat.");

  for (int s = START_DELAY_MS / 1000; s > 0; s--) {
    Serial.printf("Mulai dalam %d...\n", s);
    delay(1000);
  }

  testStart = millis();
  for (int c = 1; c <= CYCLES; c++) {
    Serial.printf("Siklus %d/%d: MAJU\n", c, CYCLES);
    drive(+TEST_SPEED, LEG_MS);
    brake();
    delay(PAUSE_MS);

    Serial.printf("Siklus %d/%d: MUNDUR\n", c, CYCLES);
    drive(-TEST_SPEED, LEG_MS);
    brake();
    delay(PAUSE_MS);
  }
  halt("uji selesai");
}

void loop() {}
