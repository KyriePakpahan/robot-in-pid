#pragma once
#include <Arduino.h>

// Semua pin, batas, dan konstanta firmware ada di sini.
// Pin mengikuti PCB (docs: schematics.pdf, repo general-purpose-mobile-robot-pcb)
// dan pemetaan polaritas motor robot lama.

namespace cfg {

constexpr unsigned long SERIAL_BAUD = 115200;

// ---- I2C & kompas CMPS12 (slot sensor PCB: SDA=GPIO32, SCL=GPIO18) ----
constexpr int      I2C_SDA = 32;
constexpr int      I2C_SCL = 18;
constexpr uint32_t I2C_CLOCK_HZ = 50000;       // 50 kHz lebih kebal noise MINI560 & clock stretching BNO055/CMPS12
constexpr uint8_t  CMPS12_ADDR = 0x60;
constexpr uint8_t  CMPS12_REG_SW_VER = 0;      // revisi firmware CMPS12 (1 byte)
constexpr uint8_t  CMPS12_REG_BEARING16 = 2;   // bearing 16-bit, satuan 0.1 derajat
constexpr uint8_t  CMPS12_REG_CAL = 30;        // status kalibrasi S/G/A/M (1 byte)
constexpr float    COMPASS_OFFSET_DEG = 0.0f;  // offset pemasangan fisik (+searah jarum jam) bila 0 deg tidak sejajar hidung robot
constexpr int      CMPS12_CONNECT_TRIES = 10;
constexpr uint32_t CMPS12_STALE_MS = 1500;     // beri ruang recovery I2C (1.5 s) terhadap spike noise motor
constexpr uint32_t CMPS12_RETRY_MS = 150;      // jeda retry cepat saat recovery I2C
constexpr uint32_t CMPS12_FREEZE_MS = 600;     // batas heading macet 0.0 deg saat motor diperintah berputar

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
constexpr int PWM_LIMIT = 175;          // PWM maksimum dasar sebelum pengali trim per roda (dari 255)
constexpr int PWM_GAIN_CEILING = 195;   // batas atas PWM absolut setelah WHEEL_GAIN > 1.0 (kurangi lonjakan arus stepdown +5V)
constexpr int PWM_MIN_START = 40;       // PWM minimum agar motor mulai berputar halus tanpa hentakan
// Trim pengali tiap roda [FL, FR, RL, RR] untuk mengompensasi beda RPM motor DC open-loop (0.80..1.25).
constexpr float WHEEL_GAIN[WHEEL_COUNT] = {0.90f, 0.90f, 1.20f, 0.90f};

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

// ---- Sumber GPS: Full GPS HP (robot/gps/ext) atau onboard NEO-7M (J10) ----
// true = Full GPS HP (abaikan UART NEO-7M sepenuhnya agar loncatan EMI NEO-7M tidak pernah masuk).
constexpr bool     GPS_STRICT_PHONE_MODE = true;
constexpr uint32_t EXT_GPS_TIMEOUT_MS = 3500;       // batas kesegaran paket GPS HP sebelum dianggap tidak aktif
constexpr float    EXT_GPS_MAX_ACCURACY_M = 25.0f;  // referensi batas akurasi GPS HP (m)
// Pin NEO-7M dilihat dari ESP32 (hanya aktif bila GPS_STRICT_PHONE_MODE = false): TX GPIO22, RX GPIO23.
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

// Gerbang kualitas GNSS (PRD 4.1 butir 3) dan Sensor Fusion 2D (GPS + CMPS12 50 Hz).
constexpr float    GPS_HDOP_MAX = 3.8f;
constexpr float    GPS_JUMP_GATE_M = 3.5f;          // loncatan posisi maksimum antar fix yang diterima (outlier gate)
constexpr float    GPS_MAX_SPEED_MPS = 1.5f;        // menambah toleransi loncatan seiring waktu
constexpr uint32_t GPS_REACQUIRE_MS = 5000;         // fix ditolak terus selama ini: terima fix baru
constexpr uint32_t GPS_BRIDGE_MAX_MS = 5000;        // jembatan prediksi CMPS12 maks 5 s saat GPS hilang sesaat
constexpr float    GPS_FUSION_GAIN = 0.22f;         // bobot koreksi GPS saat bergerak (redam jitter ~0.2x)
constexpr float    GPS_FUSION_GAIN_MAX = 0.25f;     // batas atas koreksi GPS saat bergerak
constexpr float    GPS_ALPHA_MAX = 0.50f;           // bobot fix saat diam/IDLE (tanpa prediksi kecepatan)
constexpr float    GPS_ALPHA_MIN = 0.05f;
constexpr float    FUSION_SPEED_INIT_MPS = 0.80f;   // estimasi awal kecepatan maju pada perintah 1.0 (tanpa encoder)
constexpr float    FUSION_SPEED_MIN_MPS = 0.45f;    // batas bawah kalibrasi skala kecepatan otomatis
constexpr float    FUSION_SPEED_MAX_MPS = 1.35f;    // batas atas kalibrasi skala kecepatan otomatis
constexpr float    FUSION_SPEED_ALPHA = 0.05f;      // laju adaptasi kalibrasi kecepatan dari gps.speedMps

// SET_HOME: rata-rata sejumlah fix terakhir dengan sigma-clipping (> 2 sigma dibuang).
constexpr int      HOME_SAMPLES = 3;
constexpr float    HOME_SIGMA_CLIP = 2.0f;          // buang outlier > 2 * stdev sebelum rata-rata akhir
constexpr uint32_t HOME_WINDOW_UBX_MS = 6000;       // sampel pada 5 Hz (~1 s)
constexpr uint32_t HOME_WINDOW_NMEA_MS = 12000;     // sampel pada fallback 1 Hz (~3-5 s + toleransi HDOP)
constexpr float    HOME_MAX_SPREAD_M = 4.0f;        // simpangan maksimum sampel tersisa terhadap rata-rata

// Navigasi otonom outdoor: GPS (posisi E/N) + CMPS12 9-DoF (heading 50 Hz + Sensor Fusion + Pure Pursuit).
// Ubah REQUIRE_GPS_FOR_PATH = false bila ingin mode indoor CMPS12 saja (tanpa GPS).
constexpr bool  REQUIRE_GPS_FOR_PATH = true;
constexpr bool  REQUIRE_COMPASS_FOR_PATH = true;
constexpr bool  PATH_FOLLOWING_ENABLED = true;

// Parameter navigasi GPS + CMPS12 (Full Holonomic Drive-While-Turning + Sensor Fusion 50 Hz + Pure Pursuit).
constexpr float    COMPASS_YAW_DEADBAND_DEG = 2.5f;   // error sudut <= 2.5 deg: bekukan integral, pertahankan bias wz
constexpr float    HOLONOMIC_TURN_SLOW_DEG = 60.0f;   // bila |yawErr| > 60 deg, sedikit perlambat translasi agar wz punya ruang PWM
constexpr float    HOLONOMIC_TURN_SPEED_SCALE = 0.65f;// skala kecepatan translasi saat belokan tajam (tetap jalan, tidak stop-pivot)
constexpr float    PURE_PURSUIT_LOOKAHEAD_M = 2.5f;   // jarak titik kejar di depan proyeksi segmen (redam jitter GPS)
constexpr float    PURE_PURSUIT_HEADING_SLEW_DPS = 45.0f; // batas laju perubahan target heading saat melaju (deg/s)
constexpr float    GPS_ALONG_PASS_MARGIN_M = 0.25f;   // pindah waypoint bila proyeksi sudah melewati ujung segmen - 0.25 m
constexpr float    GPS_ALONG_PASS_MAX_CTE_M = 2.50f;  // batas lateral agar cek along-track tidak salah picu

// Parameter navigasi GPS (kecepatan, radius waypoint, dan fallback COG bila CMPS12 nonaktif).
constexpr float    GPS_CRUISE_SPEED_MPS = 1.00f;      // kecepatan target yang dipetakan ke perintah maju 1.0
constexpr float    GPS_MIN_FWD_CMD = 0.45f;           // perintah maju minimum agar robot tetap melaju (tidak berputar di tempat)
constexpr float    GPS_WAYPOINT_RADIUS_M = 1.00f;     // radius perpindahan waypoint GPS + CMPS12 50 Hz (m)
constexpr float    GPS_SLOWDOWN_DIST_M = 3.00f;      // jarak mulai perlambatan di waypoint akhir (m)
constexpr float    GPS_COG_MIN_SPEED_MPS = 0.45f;    // kecepatan minimum RMC agar COG dianggap andal
constexpr float    GPS_COG_MIN_DIST_M = 0.70f;       // perpindahan minimum (> jitter statis) untuk hitung COG cadangan
constexpr uint32_t GPS_COG_STALE_MS = 3000;          // COG kedaluwarsa setelah 3 s tanpa gerak baru -> kembali lurus
constexpr uint32_t GPS_STEER_PULSE_MS = 1000;        // durasi maksimum 1 koreksi belok sebelum ukur ulang COG lurus
constexpr float    GPS_STEER_DEADBAND_DEG = 12.0f;   // error sudut <= 12 deg dianggap sudah lurus
constexpr float    GPS_STEER_KP = 0.006f;            // belokan halus (wz per derajat error)
constexpr float    GPS_STEER_MAX = 0.28f;            // batas belok maksimum agar lintasan melengkung lebar, tidak mutar di tempat

// Parameter cadangan untuk mode dead reckoning lokal (bila REQUIRE_GPS_FOR_PATH = false).
// true = 0 deg (+North di peta) mengikuti Utara kompas CMPS12 asli (sinkron dengan panah Live Map).
// false = 0 deg (+North di peta) mengikuti arah hadap robot saat menekan SET_HOME.
constexpr bool  DEADRECKONING_USE_COMPASS_NORTH = true;
constexpr float OPENLOOP_MAX_SPEED_MPS = 0.80f;
constexpr float OPENLOOP_MIN_SPEED_MPS = 0.18f;
constexpr float WAYPOINT_RADIUS_M = 0.20f;
constexpr float PATH_SLOWDOWN_DIST_M = 0.60f;

// ---- Siklus kontrol dan pembatas dinamika ----
constexpr uint32_t CONTROL_PERIOD_MS = 20;        // 50 Hz
constexpr float SLEW_V_PER_S  = 2.0f;             // laju perubahan vx, vy (satuan perintah/detik)
constexpr float SLEW_WZ_PER_S = 3.0f;

// ---- Heading-hold PID (manual & otonom; KI cukup kuat untuk mengompensasi bias motor RL hingga ±0.35 wz) ----
constexpr float HEADING_KP = 2.6f;                // PWM per derajat
constexpr float HEADING_KI = 1.5f;                // PWM per (derajat * detik)
constexpr float HEADING_I_MAX = 60.0f;            // batas anti-windup integral (derajat * detik -> maks ±90 PWM / ±0.35 wz)
constexpr float HEADING_KD = 12.0f;               // PWM per (derajat per 10 ms), diredam agar tidak goyang
constexpr float HEADING_KD_REF_S = 0.010f;        // loop lama berjalan tiap 10 ms
constexpr float HEADING_HOLD_MAX = 0.55f;         // koreksi wz maksimum (satuan perintah)
constexpr float HOLD_TRANSLATE_MIN = 0.05f;       // hold aktif jika |vx| atau |vy| di atas ini
constexpr float HOLD_ROTATE_MAX = 0.10f;          // |wz| manual di atas ini membatalkan hold

// ---- Mode manual dan watchdog (PRD 5.3) ----
constexpr uint32_t MANUAL_WATCHDOG_MS = 1200;     // tahan jitter Wi-Fi hotspot + HTTPS tanpa rem mendadak (lepas tombol tetap stop instan)
constexpr uint32_t COMMS_WATCHDOG_MS = 10000;     // 10 detik tahan lag Wi-Fi outdoor; PAUSED_COMMS_LOSS otomatis lanjut saat link pulih

// ---- Rute ----
constexpr int MAX_WAYPOINTS = 64;

// ---- Jaringan dan MQTT ----
constexpr const char *MQTT_CLIENT_ID = "mecanum-esp32";
constexpr int MQTT_KEEPALIVE_S = 15;               // tahan jitter singkat hotspot HP tanpa disconnect palsu
constexpr int MQTT_BUFFER_BYTES = 8192;            // memuat rute 64 waypoint
constexpr uint32_t WIFI_RECONNECT_MS = 8000;       // paksa WiFi.begin ulang bila terputus selama ini
constexpr uint32_t TELEMETRY_PERIOD_MS = 100;      // 10 Hz saat RUNNING atau kontrol manual aktif
constexpr uint32_t TELEMETRY_IDLE_PERIOD_MS = 250; // 4 Hz saat IDLE/PAUSED/STOPPED (hemat bandwidth Wi-Fi)
constexpr uint32_t STATUS_REFRESH_MS = 5000;       // status diterbitkan ulang berkala (kualitas GPS & RSSI)
constexpr int COMMS_TASK_STACK = 12288;
constexpr int COMMS_TASK_CORE = 0;

constexpr const char *TOPIC_STATUS    = "robot/status";
constexpr const char *TOPIC_TELEMETRY = "robot/telemetry";
constexpr const char *TOPIC_CMD_ROUTE = "robot/cmd/route";
constexpr const char *TOPIC_CMD_MISSION = "robot/cmd/mission";
constexpr const char *TOPIC_CMD_MANUAL  = "robot/cmd/manual";
constexpr const char *TOPIC_ACK       = "robot/ack";
constexpr const char *TOPIC_HEARTBEAT = "robot/heartbeat";
constexpr const char *TOPIC_GPS_EXT   = "robot/gps/ext";

}  // namespace cfg
