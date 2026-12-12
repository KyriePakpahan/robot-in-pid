#pragma once

// Task kontrol (core 1): kompas, perintah masuk, watchdog, kinematika, motor, dan snapshot.
void controlBegin();
void controlStep();      // panggil terus-menerus dari loop(); berjalan pada CONTROL_PERIOD_MS
