#pragma once
#include <Arduino.h>

// Semua pin, batas, dan konstanta firmware ada di sini.
// Pin mengikuti PCB (docs: schematics.pdf, repo general-purpose-mobile-robot-pcb)
// dan pemetaan polaritas motor robot lama.

namespace cfg {

constexpr unsigned long SERIAL_BAUD = 115200;

// ---- I2C & kompas CMPS12 (slot sensor BMI160 pada PCB) ----
// Konfigurasi robot lama (CMPS12 di J13 / GPIO21). PRD dan slot sensor PCB memakai GPIO18.
constexpr int      I2C_SDA = 32;
constexpr int      I2C_SCL = 21;
constexpr uint32_t I2C_CLOCK_HZ = 100000;
constexpr uint8_t  CMPS12_ADDR = 0x60;
constexpr uint8_t  CMPS12_REG_BEARING16 = 2;   // bearing 16-bit, satuan 0.1 derajat
constexpr int      CMPS12_CONNECT_TRIES = 10;
constexpr uint32_t CMPS12_STALE_MS = 500;      // pembacaan lebih tua dari ini dianggap tidak siap

// ---- Roda: urutan [FL, FR, RL, RR] sesuai PRD ----
enum Wheel : int { FL = 0, FR = 1, RL = 2, RR = 3, WHEEL_COUNT = 4 };

struct MotorPins { int pwm, in1, in2; };

// Pin dan polaritas (in1/in2) dari robot lama (M1..M4), dicocokkan dengan net PCB:
//   FL = M1 = LF (U3 kanal A), FR = M2 = RF (U3 kanal B),
//   RL = M3 = LB (U2 kanal B), RR = M4 = RB (U2 kanal A).
// RR: in1 = 25 / in2 = 26, kebalikan dari label net RB_AIN1/AIN2 pada PCB. Itu disengaja,
// polaritas lama dipertahankan.
constexpr MotorPins WHEEL_PINS[WHEEL_COUNT] = {
  {15, 0, 2},    // FL
  {5, 16, 17},   // FR
  {13, 14, 12},  // RL
  {33, 25, 26},  // RR
};

// STBY TB6612FNG: LOW = standby (roda tidak bisa berputar). Wajib LOW saat boot (PRD Bab 3 butir 3).
constexpr int STBY_FRONT = 4;    // R_STBY -> U3 (FL, FR)
constexpr int STBY_REAR  = 27;   // L_STBY -> U2 (RL, RR)

// Batas keamanan PWM selama bring-up. Naikkan bertahap setelah uji terangkat dan uji lantai lulus.
constexpr int PWM_LIMIT = 150;       // PWM maksimum (dari 255)
constexpr int PWM_MIN_START = 30;    // PWM minimum agar motor mulai berputar

// ---- Encoder (Tahap 3, belum tersedia di PCB) ----
// Atur ENCODER_ENABLED = true setelah pin, CPR, dan RPM maksimum diukur dan pin diisi.
constexpr bool  ENCODER_ENABLED = false;
constexpr int   ENCODER_PIN_A[WHEEL_COUNT] = {-1, -1, -1, -1};
constexpr int   ENCODER_PIN_B[WHEEL_COUNT] = {-1, -1, -1, -1};
constexpr float ENCODER_CPR = 0.0f;           // count per putaran roda (belum diukur)
constexpr float RPM_FILTER_ALPHA = 0.3f;      // low-pass pada RPM terukur
constexpr float WHEEL_RPM_MAX = 0.0f;         // RPM roda pada perintah 1.0 (belum diukur)

// PID kecepatan roda (PRD 4.4 Opsi 3A). Nol = belum disetel; keluaran PWM tetap 0.
constexpr float WHEEL_KFF = 0.0f, WHEEL_KS = 0.0f;
constexpr float WHEEL_KP = 0.0f, WHEEL_KI = 0.0f, WHEEL_KD = 0.0f;

// ---- GPS u-blox NEO-7M (GY-GPS6MU2) pada J10 ----
// Pin dilihat dari ESP32: TX GPIO22 -> RX modul, RX GPIO23 <- TX modul.
constexpr int      GPS_TX_PIN = 22;
constexpr int      GPS_RX_PIN = 23;
constexpr uint32_t GPS_BAUD_DEFAULT = 9600;       // bawaan NEO-7M dan baud fallback NMEA 1 Hz
constexpr uint32_t GPS_BAUD_FAST = 38400;         // baud setelah konfigurasi UBX
constexpr uint16_t GPS_RATE_MS = 200;             // 5 Hz
constexpr uint32_t GPS_BOOT_DELAY_MS = 800;       // jeda cold-boot NEO-7M sebelum probe UBX
constexpr uint32_t GPS_ACK_TIMEOUT_MS = 700;      // cukup panjang saat NMEA 9600 bps sedang aktif
constexpr uint32_t GPS_STALE_MS = 2000;           // tanpa GGA baru selama ini: fix dianggap hilang
constexpr uint32_t GPS_NO_DATA_MS = 5000;         // tanpa kalimat NMEA selama ini: mode turun ke OFF
constexpr uint32_t GPS_LOG_PERIOD_MS = 5000;      // log status GPS ke serial monitor; 0 = mati
constexpr int      GPS_TASK_STACK = 4096;
constexpr int      GPS_TASK_CORE = 0;

// Gerbang kualitas GNSS (PRD 4.1 butir 3) dan estimasi posisi tanpa odometry.
constexpr float GPS_HDOP_MAX = 3.0f;
constexpr float GPS_JUMP_GATE_M = 3.0f;           // loncatan posisi maksimum antar fix yang diterima
constexpr float GPS_MAX_SPEED_MPS = 1.5f;         // menambah toleransi loncatan seiring waktu
constexpr uint32_t GPS_REACQUIRE_MS = 5000;       // fix ditolak terus selama ini: terima fix baru
constexpr float GPS_ALPHA_MAX = 0.5f;             // bobot fix pada HDOP 1; berbanding terbalik dengan HDOP
constexpr float GPS_ALPHA_MIN = 0.05f;

// SET_HOME: rata-rata sejumlah fix terakhir yang lolos gerbang.
constexpr int      HOME_SAMPLES = 5;
constexpr uint32_t HOME_WINDOW_UBX_MS = 6000;     // 5 sampel pada 5 Hz (~1 s)
constexpr uint32_t HOME_WINDOW_NMEA_MS = 12000;   // 5 sampel pada fallback 1 Hz (~5 s + toleransi HDOP)
constexpr float    HOME_MAX_SPREAD_M = 3.0f;      // simpangan maksimum sampel terhadap rata-rata

// Navigasi otonom (path following):
// REQUIRE_GPS_FOR_PATH = false -> jalan mengikuti rute LOCAL_EN memakai dead reckoning + CMPS12
// tanpa perlu sinyal GPS; ubah ke true saat pengujian lapangan berbasis GPS.
constexpr bool  REQUIRE_GPS_FOR_PATH = false;
constexpr bool  PATH_FOLLOWING_ENABLED = true;
constexpr float OPENLOOP_MAX_SPEED_MPS = 0.80f;   // kecepatan fisik pada perintah 1.0 (kalibrasi di lantai)
constexpr float OPENLOOP_MIN_SPEED_MPS = 0.18f;   // kecepatan minimum saat mendekati waypoint akhir
constexpr float WAYPOINT_RADIUS_M = 0.20f;        // radius perpindahan ke waypoint berikutnya (m)
constexpr float PATH_SLOWDOWN_DIST_M = 0.60f;     // jarak mulai perlambatan di waypoint terakhir (m)

// ---- Siklus kontrol dan pembatas dinamika ----
constexpr uint32_t CONTROL_PERIOD_MS = 20;        // 50 Hz
constexpr float SLEW_V_PER_S  = 2.0f;             // laju perubahan vx, vy (satuan perintah/detik)
constexpr float SLEW_WZ_PER_S = 3.0f;

// ---- Heading-hold PD (dari robot lama, di-skala ke waktu agar tak bergantung laju loop) ----
constexpr float HEADING_KP = 3.0f;                // PWM per derajat
constexpr float HEADING_KD = 15.0f;               // PWM per (derajat per 10 ms)
constexpr float HEADING_KD_REF_S = 0.010f;        // loop lama berjalan tiap 10 ms
constexpr float HEADING_HOLD_MAX = 0.5f;          // koreksi wz maksimum (satuan perintah)
constexpr float HOLD_TRANSLATE_MIN = 0.05f;       // hold aktif jika |vx| atau |vy| di atas ini
constexpr float HOLD_ROTATE_MAX = 0.10f;          // |wz| manual di atas ini membatalkan hold

// ---- Mode manual dan watchdog (PRD 5.3) ----
constexpr uint32_t MANUAL_WATCHDOG_MS = 500;
constexpr uint32_t COMMS_WATCHDOG_MS = 3000;

// ---- Rute ----
constexpr int MAX_WAYPOINTS = 64;

// ---- Jaringan dan MQTT ----
constexpr const char *MQTT_CLIENT_ID = "mecanum-esp32";
constexpr int MQTT_KEEPALIVE_S = 5;
constexpr int MQTT_BUFFER_BYTES = 8192;           // memuat rute 64 waypoint
constexpr uint32_t TELEMETRY_PERIOD_MS = 100;     // 10 Hz
constexpr uint32_t STATUS_REFRESH_MS = 5000;     // status diterbitkan ulang berkala (kualitas GPS berubah-ubah)
constexpr int COMMS_TASK_STACK = 12288;
constexpr int COMMS_TASK_CORE = 0;

constexpr const char *TOPIC_STATUS    = "robot/status";
constexpr const char *TOPIC_TELEMETRY = "robot/telemetry";
constexpr const char *TOPIC_CMD_ROUTE = "robot/cmd/route";
constexpr const char *TOPIC_CMD_MISSION = "robot/cmd/mission";
constexpr const char *TOPIC_CMD_MANUAL  = "robot/cmd/manual";
constexpr const char *TOPIC_ACK       = "robot/ack";
constexpr const char *TOPIC_HEARTBEAT = "robot/heartbeat";

}  // namespace cfg
