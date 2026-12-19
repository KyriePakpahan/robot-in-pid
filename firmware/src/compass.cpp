#include "compass.h"
#include <Arduino.h>
#include <Wire.h>
#include "config.h"

static float heading = 0.0f;
static uint32_t lastOkMs = 0;

static float wrap360(float deg) {
  while (deg < 0.0f) deg += 360.0f;
  while (deg >= 360.0f) deg -= 360.0f;
  return deg;
}

static bool readRegBytes(uint8_t reg, uint8_t *buf, uint8_t len) {
  Wire.beginTransmission(cfg::CMPS12_ADDR);
  Wire.write(reg);
  // STOP lalu requestFrom (terbukti 0 error pada uji CMPS12 dengan clock stretching BNO055).
  if (Wire.endTransmission(true) != 0) return false;
  if (Wire.requestFrom((int)cfg::CMPS12_ADDR, (int)len, (int)true) != len) {
    while (Wire.available()) Wire.read();
    return false;
  }
  for (uint8_t i = 0; i < len; i++) buf[i] = Wire.read();
  return true;
}

static void startI2C() {
  Wire.end();
  Wire.begin(cfg::I2C_SDA, cfg::I2C_SCL);
  Wire.setClock(cfg::I2C_CLOCK_HZ);
  Wire.setTimeOut(50);   // beri ruang untuk clock stretching BNO055 tanpa menahan loop terlalu lama
}

// Bebaskan bus jika slave menahan SDA: 9 pulsa clock lalu kondisi STOP.
static void i2cBusRecover() {
  Wire.end();
  pinMode(cfg::I2C_SDA, INPUT_PULLUP);
  pinMode(cfg::I2C_SCL, OUTPUT);
  for (int i = 0; i < 9; i++) {
    digitalWrite(cfg::I2C_SCL, HIGH); delayMicroseconds(10);
    digitalWrite(cfg::I2C_SCL, LOW);  delayMicroseconds(10);
  }
  pinMode(cfg::I2C_SDA, OUTPUT);
  digitalWrite(cfg::I2C_SDA, LOW);  delayMicroseconds(10);
  digitalWrite(cfg::I2C_SCL, HIGH); delayMicroseconds(10);
  digitalWrite(cfg::I2C_SDA, HIGH); delayMicroseconds(10);
}

void compassBegin() { startI2C(); }

bool compassConnect() {
  Serial.printf("Connecting to CMPS12 (SDA=%d, SCL=%d, addr=0x%02X)...",
                cfg::I2C_SDA, cfg::I2C_SCL, cfg::CMPS12_ADDR);
  for (int i = 0; i < cfg::CMPS12_CONNECT_TRIES; i++) {
    Wire.beginTransmission(cfg::CMPS12_ADDR);
    if (Wire.endTransmission(true) == 0) {
      uint8_t rev = 0, cal = 0;
      bool gotRev = readRegBytes(cfg::CMPS12_REG_SW_VER, &rev, 1);
      bool gotCal = readRegBytes(cfg::CMPS12_REG_CAL, &cal, 1);
      Serial.print(" CONNECTED!");
      if (gotRev) Serial.printf(" rev=%u", rev);
      if (gotCal) {
        Serial.printf(" cal=S:%u G:%u A:%u M:%u",
                      (cal >> 6) & 3, (cal >> 4) & 3, (cal >> 2) & 3, cal & 3);
      }
      Serial.println();
      return true;
    }
    Serial.print(".");
    i2cBusRecover();
    startI2C();
    delay(200);
  }
  Serial.println(" NOT FOUND");
  return false;
}

static uint32_t lastTryMs = 0;
static int failStreak = 0;
static bool hadNonZeroHeading = false;
static uint32_t zeroFreezeSinceMs = 0;

void compassUpdate(float commandedWz) {
  uint32_t now = millis();
  if (!compassReady() && (now - lastTryMs < cfg::CMPS12_RETRY_MS)) return;
  lastTryMs = now;

  uint8_t buf[2];
  if (!readRegBytes(cfg::CMPS12_REG_BEARING16, buf, 2)) {
    failStreak++;
    // Pulihkan bus I2C otomatis cepat (setelah 3x gagal = 60 ms) jika terkena spike motor / buck converter.
    if (!compassReady() || failStreak >= 3) {
      i2cBusRecover();
      startI2C();
      failStreak = 0;
    }
    return;
  }
  uint16_t raw = ((uint16_t)buf[0] << 8) | buf[1];
  if (raw > 3599) return;   // abaikan paket I2C korup di luar rentang 0..359.9 deg

  // Deteksi BNO055 reset/freeze ke 0x0000 (0.0 deg) akibat ripple daya +5V saat motor jalan:
  // 1) Tolak loncatan mendadak > 30 deg langsung ke tepat 0.0 deg dalam 1 siklus.
  // 2) Jika macet di 0.0 deg >= CMPS12_FREEZE_MS saat robot diperintah berputar, pulihkan I2C & jeda aman.
  if (raw == 0) {
    float distFromZero = fminf(heading, 360.0f - heading);
    if (compassReady() && hadNonZeroHeading && distFromZero > 30.0f) {
      failStreak++;
      if (failStreak >= 5) {
        i2cBusRecover();
        startI2C();
        lastOkMs = 0;
        failStreak = 0;
      }
      return;
    }
    if (fabsf(commandedWz) > 0.15f) {
      if (zeroFreezeSinceMs == 0) zeroFreezeSinceMs = now;
      if (now - zeroFreezeSinceMs >= cfg::CMPS12_FREEZE_MS) {
        Serial.println("CMPS12 freeze 0.0 deg terdeteksi -> recovery I2C");
        i2cBusRecover();
        startI2C();
        lastOkMs = 0;
        zeroFreezeSinceMs = 0;
        failStreak = 0;
        return;
      }
    } else {
      zeroFreezeSinceMs = 0;
    }
  } else {
    hadNonZeroHeading = true;
    zeroFreezeSinceMs = 0;
  }

  failStreak = 0;
  heading = wrap360((raw / 10.0f) + cfg::COMPASS_OFFSET_DEG);
  lastOkMs = now;
}

float compassHeading() { return heading; }

bool compassReady() {
  return lastOkMs != 0 && millis() - lastOkMs < cfg::CMPS12_STALE_MS;
}
