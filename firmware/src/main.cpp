#include <Arduino.h>
#include "bus.h"
#include "comms.h"
#include "compass.h"
#include "control.h"
#include "gps.h"
#include "motors.h"

void setup() {
  // STBY TB6612 harus LOW sedini mungkin agar roda tidak berputar saat boot.
  motorsBegin();

  Serial.begin(cfg::SERIAL_BAUD);
  delay(1000);

  busBegin();
  compassBegin();
  compassConnect();
  controlBegin();
  gpsBegin();
  commsBegin();

  Serial.println("System Ready.");
}

// loop() berjalan di core 1 sebagai task kontrol; komunikasi ada di core 0.
void loop() { controlStep(); }
