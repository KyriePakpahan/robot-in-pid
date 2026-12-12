#include "compass.h"
#include <Arduino.h>
#include <Wire.h>
#include "config.h"

static float heading = 0;
static uint32_t lastOkMs = 0;

static void startI2C() {
  Wire.begin(cfg::I2C_SDA, cfg::I2C_SCL);
  Wire.setClock(cfg::I2C_CLOCK_HZ);
  Wire.setTimeOut(20);   // bus macet tidak boleh menahan siklus kontrol
}

// Bebaskan bus jika slave menahan SDA: 9 pulsa clock lalu kondisi STOP.
static void i2cBusRecover() {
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
  Serial.print("Connecting to CMPS12...");
  for (int i = 0; i < cfg::CMPS12_CONNECT_TRIES; i++) {
    Wire.beginTransmission(cfg::CMPS12_ADDR);
    if (Wire.endTransmission() == 0) {
      Serial.println(" CONNECTED!");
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

void compassUpdate() {
  uint32_t now = millis();
  if (!compassReady() && (now - lastTryMs < 1000)) return;
  lastTryMs = now;

  Wire.beginTransmission(cfg::CMPS12_ADDR);
  Wire.write(cfg::CMPS12_REG_BEARING16);
  if (Wire.endTransmission(false) != 0) return;
  if (Wire.requestFrom(cfg::CMPS12_ADDR, (uint8_t)2) != 2) return;
  uint8_t hi = Wire.read();
  uint8_t lo = Wire.read();
  heading = ((hi << 8) | lo) / 10.0f;
  lastOkMs = millis();
}

float compassHeading() { return heading; }

bool compassReady() {
  return lastOkMs != 0 && millis() - lastOkMs < cfg::CMPS12_STALE_MS;
}
