# Firmware Smart Mecanum Transporter (ESP32)

Firmware ESP32 DevKitC-32U untuk robot mecanum 4 roda, mengikuti
[PRD Control dan Navigasi](../docs/prd/prd-control-navigation.md) dan
[PRD Backend IoT](../docs/prd/prd-backend-iot-dashboard.md). Dibangun dengan PlatformIO.

Basis kodenya direkonstruksi dari firmware robot lama (dump flash, Ghidra). Pin dan polaritas motor
dipertahankan dari robot lama dan cocok dengan skematik PCB `general-purpose-mobile-robot-pcb`.
Kontrol PS4, servo, stepper, dan OLED robot lama tidak dipakai di sini.

## Status (v0.2)

| Bagian | Status |
| :--- | :--- |
| Boot safety (`STBY` LOW paling awal) | Ada, **belum diuji di unit fisik** |
| CMPS12 (heading, pemulihan bus I2C) | Ada |
| Motor open-loop + pembatas laju + batas PWM | Ada |
| Kontrol manual `robot/cmd/manual` + heading-hold PD | Ada |
| MQTT: status/LWT, telemetri 10 Hz, ack, heartbeat, state machine, watchdog | Ada, belum diuji dengan Mosquitto |
| Encoder dan PID roda | Kerangka nonaktif (PCB tidak punya jalur encoder) |
| GPS NEO-7M (J10): UBX 5 Hz / fallback NMEA 1 Hz, `SET_HOME`, posisi lokal East/North | Ada, **belum diuji di unit fisik** |
| Sensor fusion dengan odometry, path following | Belum. `START` ditolak (`NAV_NOT_AVAILABLE`) |

## Struktur

```
firmware/
├── platformio.ini
├── include/
│   ├── config.h            ← semua pin, batas, dan konstanta (ubah di sini)
│   ├── secrets.example.h   ← contoh kredensial; salin menjadi secrets.h
│   ├── types.h             ← MissionState, Command, Ack, Snapshot
│   ├── bus.h               ← antrean dan snapshot antar-core
│   ├── mission.h           ← state machine misi
│   ├── control.h           ← task kontrol (core 1)
│   ├── comms.h             ← task komunikasi Wi-Fi/MQTT (core 0)
│   ├── kinematics.h        ← mixing mecanum + slew-rate limiter
│   ├── gps.h, nmea.h, ubx.h ← GPS: task UART, parser NMEA, pesan UBX
│   ├── localization.h      ← posisi lokal East/North dari GPS
│   ├── motors.h            ← 2x TB6612FNG
│   ├── compass.h           ← CMPS12
│   ├── encoder.h, pid.h    ← encoder dan PID roda (nonaktif)
└── src/                    ← implementasi, satu .cpp per header + main.cpp
```

## Arsitektur

- **Core 1, `loop()`:** `controlStep()` setiap 20 ms (50 Hz): baca CMPS12, proses perintah, watchdog,
  heading-hold, pembatas laju, mixing mecanum, motor. Tidak pernah menunggu jaringan.
- **Core 0, `gpsTask`:** membaca UART2 (J10), mengonfigurasi NEO-7M, mem-parse GGA/GSA.
- **Core 0, `commsTask`:** Wi-Fi STA, klien MQTT (esp-mqtt, mendukung QoS 1 dan LWT), parsing JSON,
  publikasi status/telemetri/ack.
- **`bus`:** satu-satunya jalur antar-core (antrean `Command`/`Ack` dan snapshot berpagar mutex).

## Mulai Cepat

1. Pasang ekstensi **PlatformIO IDE** di VS Code, lalu buka folder `firmware/`.
2. Salin kredensial dan isi dengan jaringan lapangan:

   ```bash
   cp include/secrets.example.h include/secrets.h
   ```

   Isi `WIFI_SSID`, `WIFI_PASSWORD`, dan `MQTT_BROKER_HOST` (IP laptop). `secrets.h` ada di `.gitignore`.
3. Build, upload, dan monitor:

   ```bash
   pio run
   pio run -t upload
   pio device monitor
   ```

## Kontrol dari HP (mode manual)

Kirim `robot/cmd/manual` 10 sampai 20 Hz (lihat PRD Bab 5.2 G), misalnya dari Dashboard backend:

```json
{ "cmd_id": "cmd-001", "vx": 0.5, "vy": 0.0, "wz": 0.0 }
```

Nilai `-1..1`, `+vx` maju, `+vy` kiri, `+wz` berlawanan jarum jam. Tanpa paket baru selama 500 ms robot
berhenti. Mode manual hanya aktif pada `IDLE`, `ROUTE_LOADED`, `COMPLETED`, dan `STOPPED`.

## GPS (NEO-7M / GY-GPS6MU2 pada J10)

- Pengkabelan (J10): pin 1 `+5V`, pin 2 `GND`, pin 3 ESP32 TX (GPIO22) ke RX modul, pin 4 ESP32 RX (GPIO23) dari TX modul.
- Saat boot firmware mencoba 38400 bps, lalu 9600 bps, dan mengirim UBX: matikan kalimat GLL/GSV/VTG/RMC,
  naikkan baud ke 38400, atur 5 Hz. Tanpa ACK UBX, firmware turun ke NMEA 9600 bps 1 Hz dan tetap berjalan
  (lihat `GPS mode:` di serial monitor dan `gps_mode` di `robot/status`).
- Status GPS dicetak tiap 5 detik di serial monitor (`GPS: FIX ...` atau `GPS: belum fix ...`). Atur lewat
  `GPS_LOG_PERIOD_MS` di `config.h`, `0` untuk mematikan. Uji modul terpisah ada di `../tools/gps-test`.
- **`SET_HOME`** merata-ratakan 5 fix terakhir (HDOP <= 3, semua dalam 6 detik, simpangan <= 3 m) dan mengunci
  titik asal. Ditolak dengan `GPS_NO_FIX`, `GPS_HDOP_HIGH`, atau `GPS_UNSTABLE`. Lakukan di area terbuka,
  setelah satelit terkunci (biasanya 1 sampai 2 menit saat cold start).
- Posisi lokal `east_m`/`north_m` memakai fix GPS yang lolos gerbang HDOP dan loncatan lalu diperhalus. Ketelitian NEO-7M
  tanpa RTK hanya skala meter, dan posisi akan tertinggal saat robot cepat karena odometry belum digabung.
- Batas ada di `config.h` (`GPS_HDOP_MAX`, `GPS_JUMP_GATE_M`, `HOME_*`).

## Sebelum Menyalakan Roda

Lakukan semua ini dengan **roda terangkat** dan baterai terpasang:

1. Reset dan boot berulang kali. Roda tidak boleh berputar sedikit pun (gerbang Tahap 1, PRD Bab 3).
2. Cek `I2C_SCL` di `config.h`: PRD memakai GPIO18 (slot sensor PCB), robot lama memakai GPIO21.
3. Kirim perintah manual kecil per arah (`vx`, `vy`, `wz`) dan pastikan arah tiap roda benar. Polaritas
   mengikuti robot lama; bila ada roda terbalik, tukar `in1`/`in2` pada `WHEEL_PINS`.
4. `PWM_LIMIT` bawaan 150 dari 255. Naikkan bertahap.

Bila GPIO12 (strapping) membuat ESP32 gagal boot saat motor terpasang, lepas konektor motor RL lalu boot.

## Mengaktifkan Encoder dan PID Roda

1. Tentukan pin kanal A/B tiap roda dan isi `ENCODER_PIN_A/B`, lalu ukur `ENCODER_CPR` dan `WHEEL_RPM_MAX`.
2. Setel `WHEEL_KFF`, `WHEEL_KS`, `WHEEL_KP`, `WHEEL_KI`, `WHEEL_KD` (inner-loop dulu, PRD Bab 4.5).
3. Ubah `ENCODER_ENABLED` menjadi `true`. Telemetri `target_rpm` dan `meas_rpm` terisi otomatis.

## Catatan

- Platform dikunci ke `54.03.20` (Arduino-ESP32 3.2.0 / ESP-IDF 5.4.1). Platform `stable` sekarang Arduino 4.x / IDF 6.x dan tidak diuji.
- Ketidakcocokan dengan `backend/app/schemas.py` (belum diubah): enum `MissionState` backend memakai `PATH_LOADED` dan `COMMS_LOST` serta tidak punya `ESTOP`, sedangkan PRD memakai `ROUTE_LOADED`, `PAUSED_COMMS_LOSS`, dan `ESTOP`. Aksi backend `SET_BACK`/`RETURN` juga tidak ada di PRD. Firmware mengikuti PRD. Skema telemetri backend juga masih mewajibkan `lat`, `lon`, dan `meas_*` non-null.
