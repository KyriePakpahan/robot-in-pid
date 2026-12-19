// Alat diagnostik dan monitor serial untuk modul kompas CMPS12 (I2C).
// Tanpa Wi-Fi/MQTT/GPS, dan driver motor dikunci dalam mode standby (STBY LOW) demi keamanan.
//
// Cara pakai dari direktori firmware/:
//   pio run -e cmps12_debug -t upload -t monitor
// Kembali ke firmware utama setelah selesai:
//   pio run -e esp32dev -t upload
#include <Arduino.h>
#include <Wire.h>
#include "config.h"

namespace {

struct PinPair {
  int sda;
  int scl;
  const char *label;
};

constexpr PinPair PIN_PAIRS[] = {
  {cfg::I2C_SDA, cfg::I2C_SCL, "config.h / J13 (SDA=32, SCL=21)"},
  {21, 22,                     "Slot PCB BMI160 (SDA=32, SCL=18)"},
};
constexpr int PIN_PAIR_COUNT = sizeof(PIN_PAIRS) / sizeof(PIN_PAIRS[0]);

constexpr uint32_t I2C_CLOCKS[] = {100000, 50000, 10000};
constexpr int I2C_CLOCK_COUNT = sizeof(I2C_CLOCKS) / sizeof(I2C_CLOCKS[0]);

constexpr uint32_t SAMPLE_PERIOD_MS = 200;  // 5 Hz agar mudah dibaca di Serial Monitor

int pairIdx = 0;
int clockIdx = 0;
uint8_t activeAddr = cfg::CMPS12_ADDR;  // default 0x60 (7-bit)
bool useRepeatedStart = false;          // false = STOP lalu requestFrom (lebih aman untuk CMPS12)
bool showRawSensors = false;
bool streaming = true;

uint32_t okCount = 0;
uint32_t errCount = 0;
uint32_t lastSampleMs = 0;

const char *i2cErrName(uint8_t code) {
  switch (code) {
    case 0: return "OK";
    case 1: return "DATA_TOO_LONG";
    case 2: return "NACK_ADDR (sensor tidak merespons alamat)";
    case 3: return "NACK_DATA (register ditolak)";
    case 4: return "OTHER_ERROR (bus error/noise)";
    case 5: return "TIMEOUT (bus macet / clock stretching terlalu lama)";
    default: return "UNKNOWN";
  }
}

void lockMotorsSafe() {
  pinMode(cfg::STBY_FRONT, OUTPUT);
  pinMode(cfg::STBY_REAR, OUTPUT);
  digitalWrite(cfg::STBY_FRONT, LOW);
  digitalWrite(cfg::STBY_REAR, LOW);
}

void checkLineLevels(int sda, int scl) {
  Wire.end();
  pinMode(sda, INPUT);
  pinMode(scl, INPUT);
  delay(5);
  int sdaRaw = digitalRead(sda);
  int sclRaw = digitalRead(scl);

  pinMode(sda, INPUT_PULLUP);
  pinMode(scl, INPUT_PULLUP);
  delay(5);
  int sdaPull = digitalRead(sda);
  int sclPull = digitalRead(scl);

  Serial.printf("[LINE] SDA(GPIO%d): raw=%d pullup=%d | SCL(GPIO%d): raw=%d pullup=%d\n",
                sda, sdaRaw, sdaPull, scl, sclRaw, sclPull);

  if (sdaRaw == LOW || sclRaw == LOW) {
    if (sdaPull == LOW || sclPull == LOW) {
      Serial.println("  [PERINGATAN] Jalur tetap LOW meski internal pull-up aktif!");
      Serial.println("               Cek: kabel short ke GND, modul belum dapat VCC 3.3V/5V,");
      Serial.println("               SDA/SCL tertukar, atau slave menahan bus.");
    } else {
      Serial.println("  [INFO] Jalur mengambang tanpa pull-up eksternal, tetapi naik ke HIGH dengan pull-up internal.");
      Serial.println("         Pastikan resistor pull-up I2C (4.7k) atau modul CMPS12 terpasang.");
    }
  }
}

void recoverBus(int sda, int scl) {
  Wire.end();
  pinMode(sda, INPUT_PULLUP);
  pinMode(scl, OUTPUT);
  for (int i = 0; i < 9; i++) {
    digitalWrite(scl, HIGH);
    delayMicroseconds(15);
    digitalWrite(scl, LOW);
    delayMicroseconds(15);
  }
  pinMode(sda, OUTPUT);
  digitalWrite(sda, LOW);
  delayMicroseconds(15);
  digitalWrite(scl, HIGH);
  delayMicroseconds(15);
  digitalWrite(sda, HIGH);
  delayMicroseconds(15);
  Serial.println("[I2C] Bus recovery (9 pulsa clock + STOP) selesai.");
}

void startWire() {
  const PinPair &p = PIN_PAIRS[pairIdx];
  uint32_t hz = I2C_CLOCKS[clockIdx];
  Wire.end();
  Wire.begin(p.sda, p.scl);
  Wire.setClock(hz);
  Wire.setTimeOut(50);  // beri ruang untuk clock stretching BNO055 di dalam CMPS12
  Serial.printf("[I2C] Aktif: %s | Clock=%lu Hz | Method=%s\n",
                p.label, (unsigned long)hz,
                useRepeatedStart ? "REPEATED_START" : "STOP_THEN_READ");
}

bool readRegs(uint8_t addr, uint8_t startReg, uint8_t *buf, uint8_t len, uint8_t &txErr, uint8_t &got) {
  Wire.beginTransmission(addr);
  Wire.write(startReg);
  txErr = Wire.endTransmission(!useRepeatedStart);
  if (txErr != 0) {
    got = 0;
    return false;
  }
  got = Wire.requestFrom((int)addr, (int)len, (int)true);
  if (got != len) {
    while (Wire.available()) Wire.read();
    return false;
  }
  for (uint8_t i = 0; i < len; i++) {
    buf[i] = Wire.read();
  }
  return true;
}

int16_t be16s(const uint8_t *b, int idx) {
  return (int16_t)((uint16_t(b[idx]) << 8) | b[idx + 1]);
}

uint16_t be16u(const uint8_t *b, int idx) {
  return (uint16_t)((uint16_t(b[idx]) << 8) | b[idx + 1]);
}

int scanBus(bool autoSelectAddr) {
  const PinPair &p = PIN_PAIRS[pairIdx];
  checkLineLevels(p.sda, p.scl);
  startWire();

  Serial.printf("[SCAN] Memindai alamat I2C 0x08..0x77 pada %s...\n", p.label);
  int found = 0;
  uint8_t firstCmpsCandidate = 0;

  for (uint8_t addr = 0x08; addr <= 0x77; addr++) {
    Wire.beginTransmission(addr);
    uint8_t err = Wire.endTransmission(true);
    if (err == 0) {
      found++;
      Serial.printf("  -> DITEMUKAN perangkat di 0x%02X", addr);
      if (addr == 0x60) {
        Serial.print("  <-- Alamat default CMPS12!");
        firstCmpsCandidate = addr;
      } else if (addr >= 0x61 && addr <= 0x67) {
        Serial.print("  <-- Alamat alternatif CMPS12 (0x61..0x67)");
        if (firstCmpsCandidate == 0) firstCmpsCandidate = addr;
      } else if (addr == 0x28 || addr == 0x29) {
        Serial.print("  <-- Kemungkinan BNO055 langsung");
      } else if (addr == 0x68 || addr == 0x69) {
        Serial.print("  <-- Kemungkinan MPU6050 / BMI160");
      }
      Serial.println();
    } else if (err == 5) {
      Serial.printf("  -> TIMEOUT pada 0x%02X (bus mungkin macet/noise)\n", addr);
      break;
    }
  }

  if (found == 0) {
    Serial.println("[SCAN] Tidak ada perangkat I2C yang merespons.");
    Serial.println("       Checklist fisik CMPS12:");
    Serial.println("       1. Pin VCC (3.6V-5V) dan GND benar-benar masuk ke modul (ukur dengan multimeter).");
    Serial.println("       2. Pin MODE pada CMPS12 TIDAK terhubung ke GND (jika ke GND = mode Serial, bukan I2C).");
    Serial.println("       3. Jalur SDA/SCL tidak tertukar dan tidak putus.");
    Serial.println("       4. Coba tekan 'p' untuk cek pin alternatif (GPIO18), atau 'f' untuk turunkan clock ke 50kHz.");
  } else if (autoSelectAddr && firstCmpsCandidate != 0) {
    activeAddr = firstCmpsCandidate;
    uint8_t ver = 0, txErr = 0, got = 0;
    if (readRegs(activeAddr, 0x00, &ver, 1, txErr, got)) {
      Serial.printf("[CMPS12] Terhubung di 0x%02X | Firmware Rev = %u (0x%02X)\n",
                    activeAddr, ver, ver);
      if (ver == 0 || ver == 0xFF) {
        Serial.println("  [PERINGATAN] Nilai revisi 0 atau 0xFF mencurigakan (cek pull-up/power modul).");
      }
    }
  }

  return found;
}

void printHelp() {
  Serial.println("\n=== PERINTAH SERIAL MONITOR (ketik 1 huruf lalu Enter) ===");
  Serial.println("  s : Scan ulang bus I2C + cek level tegangan SDA/SCL");
  Serial.println("  p : Ganti pasangan pin (SDA=32,SCL=21 <-> SDA=32,SCL=18) lalu scan");
  Serial.println("  f : Ganti kecepatan clock I2C (100kHz -> 50kHz -> 10kHz)");
  Serial.println("  m : Ganti metode baca (STOP_THEN_READ <-> REPEATED_START)");
  Serial.println("  r : Jalankan I2C bus recovery (9 pulsa clock + STOP)");
  Serial.println("  d : Tampilkan / sembunyikan data raw (Mag, Acc, Gyro, Temp)");
  Serial.println("  x : Pause / lanjutkan live monitoring");
  Serial.println("  h : Tampilkan menu bantuan ini\n");
}

void handleSerialInput() {
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\r' || c == '\n' || c == ' ') continue;
    switch (c) {
      case 's':
      case 'S':
        scanBus(true);
        break;
      case 'p':
      case 'P':
        pairIdx = (pairIdx + 1) % PIN_PAIR_COUNT;
        okCount = 0;
        errCount = 0;
        scanBus(true);
        break;
      case 'f':
      case 'F':
        clockIdx = (clockIdx + 1) % I2C_CLOCK_COUNT;
        startWire();
        break;
      case 'm':
      case 'M':
        useRepeatedStart = !useRepeatedStart;
        startWire();
        break;
      case 'r':
      case 'R':
        recoverBus(PIN_PAIRS[pairIdx].sda, PIN_PAIRS[pairIdx].scl);
        scanBus(true);
        break;
      case 'd':
      case 'D':
        showRawSensors = !showRawSensors;
        Serial.printf("[VIEW] Raw sensor dump: %s\n", showRawSensors ? "ON" : "OFF");
        break;
      case 'x':
      case 'X':
        streaming = !streaming;
        Serial.printf("[VIEW] Live monitoring: %s\n", streaming ? "AKTIF" : "PAUSE");
        break;
      case 'h':
      case 'H':
      case '?':
        printHelp();
        break;
      default:
        Serial.printf("[INFO] Perintah '%c' tidak dikenal. Ketik 'h' untuk bantuan.\n", c);
        break;
    }
  }
}

void sampleCmps12() {
  // Baca blok register 0x00..0x1E (31 byte) sesuai datasheet Devantech CMPS12.
  uint8_t reg[31];
  uint8_t txErr = 0, got = 0;
  if (!readRegs(activeAddr, 0x00, reg, sizeof(reg), txErr, got)) {
    errCount++;
    Serial.printf("[ERR #%lu] Gagal baca 0x%02X | txErr=%u (%s) | bytes=%u/31\n",
                  (unsigned long)errCount, activeAddr, txErr, i2cErrName(txErr), got);
    return;
  }

  okCount++;
  uint8_t swVer = reg[0];
  uint8_t bear8 = reg[1];
  uint16_t bear16Raw = be16u(reg, 2);
  float bear16 = bear16Raw / 10.0f;
  int8_t pitch = (int8_t)reg[4];
  int8_t roll = (int8_t)reg[5];

  uint16_t bearBnoRaw = be16u(reg, 26);
  float bearBno = bearBnoRaw / 10.0f;
  int16_t pitch16 = be16s(reg, 28);

  uint8_t cal = reg[30];
  uint8_t calSys = (cal >> 6) & 0x03;
  uint8_t calGyr = (cal >> 4) & 0x03;
  uint8_t calAcc = (cal >> 2) & 0x03;
  uint8_t calMag = cal & 0x03;

  Serial.printf(
      "[OK #%lu | err=%lu] rev=%u | bear16=%5.1f deg (raw=%4u, b8=%3u) | bno=%5.1f | P=%3d R=%3d (P16=%3d) | CAL S:%u G:%u A:%u M:%u\n",
      (unsigned long)okCount, (unsigned long)errCount, swVer,
      bear16, bear16Raw, bear8, bearBno,
      pitch, roll, pitch16,
      calSys, calGyr, calAcc, calMag);

  if (bear16Raw > 3599) {
    Serial.println("  [PERINGATAN] bear16Raw > 3599 -> data I2C korup atau bukan modul CMPS12!");
  }

  if (showRawSensors) {
    int16_t mx = be16s(reg, 6),  my = be16s(reg, 8),  mz = be16s(reg, 10);
    int16_t ax = be16s(reg, 12), ay = be16s(reg, 14), az = be16s(reg, 16);
    int16_t gx = be16s(reg, 18), gy = be16s(reg, 20), gz = be16s(reg, 22);
    int16_t tempC = be16s(reg, 24);
    Serial.printf(
        "  RAW | MAG=(%6d,%6d,%6d) | ACC=(%6d,%6d,%6d) | GYR=(%6d,%6d,%6d) | T=%d C\n",
        mx, my, mz, ax, ay, az, gx, gy, gz, tempC);
  }
}

}  // namespace

void setup() {
  lockMotorsSafe();
  Serial.begin(cfg::SERIAL_BAUD);
  delay(800);

  Serial.println("\n====================================================");
  Serial.println("      CMPS12 I2C DIAGNOSTIC & SERIAL MONITOR");
  Serial.println("====================================================");
  Serial.println("Motor dikunci STANDBY (STBY=LOW). Ketik 'h' untuk menu.");

  // Coba scan pin default (config.h: SDA=32, SCL=21).
  int found = scanBus(true);

  // Jika tidak ditemukan di pin default, otomatis cek pasangan pin alternatif PCB (GPIO18).
  if (found == 0) {
    Serial.println("\n[AUTO] Mencoba pasangan pin kedua pada PCB (SDA=32, SCL=18)...");
    pairIdx = 1;
    found = scanBus(true);
    if (found == 0) {
      // Kembalikan ke pin config.h agar konsisten dengan firmware utama.
      pairIdx = 0;
      startWire();
    }
  }

  printHelp();
}

void loop() {
  handleSerialInput();

  uint32_t now = millis();
  if (streaming && (now - lastSampleMs >= SAMPLE_PERIOD_MS)) {
    lastSampleMs = now;
    sampleCmps12();
  }
}
