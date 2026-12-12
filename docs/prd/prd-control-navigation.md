# PRD Control, Lokalisasi, dan Navigasi: Smart Mecanum Transporter

| Atribut | Nilai |
| :--- | :--- |
| Dokumen | Product Requirements Document (Track Control & Navigasi) |
| Proyek | Smart Mecanum Transporter (GPS-Assisted Continuous Path Navigation) |
| Versi | 0.2 (Draft untuk Review) |
| Tanggal | 11 Desember 2026 |
| Pemilik Track | Tim Control & Embedded Firmware |
| Dokumen Pasangan | [PRD Backend IoT, Telemetry Logger, dan Dashboard Monitoring](prd-backend-iot-dashboard.md) |

---

## 1. Ringkasan dan Tujuan Teknis

Dokumen ini menetapkan persyaratan teknis untuk integrasi sensor Global Navigation Satellite System (GNSS), estimasi posisi dan orientasi (*localization*), algoritma *continuous path following*, kontrol gerak empat roda Mecanum, serta antarmuka komunikasi MQTT pada platform Smart Mecanum Transporter.

Berdasarkan kondisi proyek saat ini, perakitan mekanik robot, Printed Circuit Board (PCB) kontroler, empat motor DC gear PG16/18, dua penggerak motor (*motor driver*) TB6612FNG, serta sensor kompas/inersia CMPS12 sudah tersedia pada unit fisik. Pekerjaan utama yang diatur oleh PRD ini mencakup:
1. Integrasi perangkat keras dan pembacaan data modul GPS **u-blox NEO-7M (`GY-GPS6MU2`)** melalui konektor UART **J10**.
2. Validasi sinyal *encoder*, batas arus penggerak motor, dan keamanan pin *boot* ESP32 sebelum mengaktifkan kontrol kecepatan *closed-loop*.
3. Implementasi estimasi posisi tergabung (*sensor fusion*) dari *encoder odometry*, CMPS12, dan GPS NEO-7M.
4. Implementasi kinematika Mecanum, *continuous path following* berbasis *waypoint*, kontrol PID kecepatan roda, serta *state machine* keselamatan otonom pada ESP32 DevKitC-32U.
5. Kepatuhan penuh terhadap **Interface Contract** MQTT agar robot dapat dipantau dan dikendalikan oleh subsistem Backend IoT di Laptop.

### Batasan Operasional Penting
1. Target kecepatan di atas **1 m/s** merupakan sasaran desain yang belum tervalidasi pada pengujian lapangan. Pengujian harus dimulai dari kecepatan rendah dan dinaikkan bertahap setelah kestabilan kontrol dan batas termal terverifikasi.
2. Modul GNSS u-blox NEO-7M merupakan penerima standar tanpa koreksi *Real-Time Kinematic* (RTK) sehingga memiliki akurasi posisi pada skala meter. Sistem dirancang untuk navigasi *waypoint* di area terbuka 10 sampai 30 meter dengan toleransi realistis, bukan penentuan posisi presisi tingkat sentimeter.
3. Kontrol gerak otonom sepenuhnya berada di ESP32. Gangguan Wi-Fi atau laptop tidak boleh membuat robot terus bergerak tanpa kendali.

---

## 2. Inventaris Perangkat Keras dan Pemetaan Antarmuka PCB

### 2.1 Perangkat Keras Eksisting
1. **Kontroler Utama:** ESP32 DevKitC-32U (konektivitas Wi-Fi 2,4 GHz).
2. **Penggerak Motor:** 2 x TB6612FNG *dual H-bridge* pada PCB (4 kanal H-bridge total: TB6612FNG #1 mengendalikan dua motor belakang, TB6612FNG #2 mengendalikan dua motor depan).
3. **Aktuator:** 4 x motor DC gear PG16/18 bertegangan nominal 12 V dengan *encoder* terintegrasi di badan motor.
4. **Sensor Orientasi dan Inersia:** CMPS12 terpasang pada slot sensor I2C (sebelumnya untuk BMI160) dengan pemetaan pin PCB `SDA: GPIO32` dan `SCL: GPIO18`.
5. **Tahap Daya:** *Step-down converter* MINI560 dengan jalur input 12 V dan output 5 V sesuai rancangan PCB.

### 2.2 Integrasi Modul GPS u-blox NEO-7M (`GY-GPS6MU2`) pada Konektor J10
Modul `GY-GPS6MU2` dihubungkan ke konektor UART eksternal J10 pada PCB dengan pemetaan tetap berikut.

| Pin J10 (PCB) | Sinyal PCB | Koneksi ke `GY-GPS6MU2` | Catatan Verifikasi Fisik |
| :--- | :--- | :--- | :--- |
| J10 Pin 1 | `+5 V` | `VCC` | Pastikan regulator onboard `GY-GPS6MU2` mendukung input 5 V sebelum menyalakan daya. |
| J10 Pin 2 | `GND` | `GND` | Ground bersama dengan sistem PCB. |
| J10 Pin 3 | `ESP32 TX / GPIO22` | `RX` modul GPS | Jalur kirim perintah konfigurasi UBX dari ESP32 ke NEO-7M. |
| J10 Pin 4 | `ESP32 RX / GPIO23` | `TX` modul GPS | Jalur terima kalimat NMEA/UBX dari NEO-7M ke ESP32. |

**Persyaratan Konfigurasi Komunikasi GPS:**
1. Koneksi UART pada J10 wajib terpasang dua arah penuh (TX dan RX disilang) agar ESP32 dapat mengonfigurasi modul saat *boot*.
2. Pada fase inisialisasi, firmware ESP32 mengirim perintah protokol biner **UBX** untuk mengatur laju pembaruan posisi NEO-7M dari bawaan 1 Hz menjadi **5 Hz** serta menaikkan *baud rate* UART (misalnya ke 38400 atau 115200 bps) apabila didukung stabil oleh jalur kabel.
3. Apabila konfigurasi UBX 5 Hz tidak mendapat balasan ACK dalam batas waktu inisialisasi, firmware wajib melakukan *fallback* otomatis ke pembacaan standar **NMEA 0183 @ 9600 bps (1 Hz)** sambil mencatat status peringatan pada diagnostik internal tanpa menghentikan sistem.

---

### 2.3 Pemetaan Pin PCB (Diverifikasi dari `schematics.pdf`)
Pemetaan berikut dibaca dari skematik PCB (repo `general-purpose-mobile-robot-pcb`) dan sama dengan pin pada robot lama. Urutan roda mengikuti PRD `[FL, FR, RL, RR]`.

| Roda | Nama Net PCB | Driver / Kanal | PWM | IN1 | IN2 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| FL | `LF` | U3 kanal A | GPIO15 | GPIO0 | GPIO2 |
| FR | `RF` | U3 kanal B | GPIO5 | GPIO16 | GPIO17 |
| RL | `LB` | U2 kanal B | GPIO13 | GPIO14 | GPIO12 |
| RR | `RB` | U2 kanal A | GPIO33 | GPIO25 | GPIO26 |

| Sinyal | GPIO | Catatan |
| :--- | :--- | :--- |
| `R_STBY` (U3: FL, FR) | GPIO4 | LOW = *standby*. |
| `L_STBY` (U2: RL, RR) | GPIO27 | LOW = *standby*. |
| I2C `SDA` / `SCL` | GPIO32 / GPIO18 | Slot sensor (sebelumnya BMI160) untuk CMPS12. |
| UART J10 `RX` / `TX` | GPIO23 / GPIO22 | Modul GPS. |
| Soket servo `J1`, `J2`, `J3` | `SDA` (GPIO32), `SCL` (GPIO18), GPIO19 | `J1` dan `J2` berbagi jalur dengan I2C. |
| Soket GPIO `J11`, `J12`, `J13` | GPIO1, GPIO3, GPIO21 | GPIO1 dan GPIO3 adalah UART0 (USB serial). |

Polaritas motor mengikuti robot lama: pada kanal RR, `IN1 = GPIO25` dan `IN2 = GPIO26`, kebalikan dari label net `RB_AIN1`/`RB_AIN2` pada PCB, dan pemetaan itu dipertahankan.

---

## 3. Gerbang Verifikasi Keselamatan Pra-Kontrol (*Hardware Verification Gates*)

Meskipun unit robot fisik telah tersedia, seluruh butir berikut wajib diverifikasi dan dicatat hasilnya sebelum firmware *closed-loop* PID dan uji jalan di atas 1 m/s dijalankan.

1. **Verifikasi Antarmuka *Encoder* PG16/18:** Konektor motor eksisting baru mengekspos dua kabel daya motor. Tim Control wajib mengidentifikasi konektor *encoder* terintegrasi pada motor, jumlah saluran (kanal A/B kuadratur atau tunggal), jenis output (*open-collector* atau *push-pull*), level tegangan (wajib aman 3,3 V saat masuk ke GPIO ESP32), serta nilai *Pulses Per Revolution* (PPR) / *Counts Per Revolution* (CPR) untuk kalibrasi *odometry* dan PID. Kabel sinyal *encoder* dilarang keras tersambung ke terminal daya motor.
2. **Validasi Arus Motor terhadap Batas TB6612FNG:** Tidak boleh mengasumsikan driver TB6612FNG aman hanya dari kesamaan rating tegangan 12 V. Tim wajib mengukur arus operasi normal dan menentukan arus *stall* (atau menetapkan batas pembatasan tugas PWM / arus aman) keempat motor PG16/18 terhadap kapasitas arus kontinu serta puncak TB6612FNG agar driver tidak mengalami *thermal shutdown* saat akselerasi.
3. **Keamanan *Boot* dan *Strapping Pins* ESP32:** Karena beberapa sinyal kontrol motor pada PCB eksisting menggunakan pin *strapping* ESP32, firmware dan rangkaian wajib diverifikasi agar saat ESP32 mengalami reset atau *boot*, pin `STBY` kedua TB6612FNG berada dalam kondisi *disabled* secara *default* sehingga roda tidak berputar sesaat ketika sistem dinyalakan.
4. **Verifikasi Level Logika dan Interferensi Sensor:**
   - Pastikan *pull-up* I2C CMPS12 tidak menarik tegangan `SDA`/`SCL` di atas 3,3 V pada pin ESP32.
   - Pastikan level logika pin TX/RX `GY-GPS6MU2` kompatibel dengan 3,3 V GPIO ESP32.
   - Pastikan kabel daya motor berarus tinggi ditempatkan terpisah dari antena keramik/eksternal GPS dan modul kompas CMPS12 untuk menekan gangguan elektromagnetik (*EMI*).
5. **Ketiadaan Sensor Daya:** Karena PCB belum memiliki pembagi tegangan baterai ke ADC ESP32 maupun modul sensor arus, firmware wajib mengisi field `battery_v` dan `motor_current_a` dengan nilai `null` dalam JSON telemetri.

6. **Ketiadaan Jalur *Encoder*:** Skematik PCB tidak memiliki konektor atau pin untuk sinyal *encoder*. Pin ESP32 yang masih bebas hanya GPIO19 (`J3`), GPIO21 (`J13`), serta GPIO1 dan GPIO3 (UART0); pin input-only (GPIO34, 35, 36, 39) tidak dihubungkan ke header. Jumlah ini tidak cukup untuk empat *encoder* kuadratur. Firmware v0.2 karenanya berjalan *open-loop* (PWM) dan menyediakan modul *encoder* serta PID roda yang nonaktif sampai pin, CPR, dan RPM maksimum ditetapkan di `config.h`.
7. **Pin *Strapping* dan `STBY` Tanpa *Pull-Down*:** Skematik tidak menunjukkan *pull-down* pada `L_STBY` (GPIO27) dan `R_STBY` (GPIO4), sehingga kondisi `STBY` saat ESP32 reset/boot bergantung pada firmware dan kondisi pin. Firmware menurunkan kedua `STBY` ke LOW sebagai instruksi pertama `setup()`, tetapi ini belum melindungi periode *bootloader*. Pengujian dengan roda terangkat wajib membuktikan roda tidak berputar saat reset dan *boot*; bila berputar, tambahkan *pull-down* fisik. GPIO12 (`RL IN2`) adalah pin *strapping* tegangan flash (MTDI): bila terbaca HIGH saat *boot*, ESP32 dapat gagal *boot*, sehingga perlu diuji pada unit fisik.
8. **Lokasi CMPS12:** PRD menetapkan CMPS12 pada `SDA: GPIO32`, `SCL: GPIO18` (slot sensor PCB). Robot lama memakai `SCL: GPIO21`. Verifikasi pengkabelan fisik sebelum uji; konstanta `I2C_SCL` ada di `config.h`.

---

## 4. Arsitektur Firmware dan Rekomendasi Model Kontrol

Bagian ini menetapkan kerangka kerja arsitektur kontrol bertingkat (*cascaded control*) serta beberapa opsi algoritma rekomendasi pada tiap lapisan. Tim Control berwenang memilih dan memvalidasi varian algoritma akhir pada unit fisik, sepanjang sistem tetap mematuhi batasan keselamatan Bab 3, mendukung mode *Tangent-Aligned* serta `target_heading_deg` opsional, dan mengirimkan seluruh field telemetri pada **Interface Contract** Bab 5.

```mermaid
flowchart LR
    WP["Rute Waypoints\n(LOCAL_EN)"] --> OUT["Outer-Loop\nPath & Heading Control"]
    OUT -->|"target_vx, target_vy, target_wz"| SRL["Slew-Rate &\nVelocity Limiter"]
    SRL --> IK["Mecanum Inverse\nKinematics (X-Config)"]
    IK -->|"target_rpm[FL,FR,RL,RR]"| INN["Inner-Loop\nWheel Speed Control"]
    INN -->|"PWM[4] + STBY"| DRV["2x TB6612FNG\n+ 4x PG16/18"]
    DRV -->|"Encoder Pulses"| FK["Mecanum Forward\nKinematics (Odometry)"]
    FK -->|"meas_vx, meas_vy, meas_wz"| FUS["Sensor Fusion\n(20-50 Hz)"]
    CMPS["CMPS12 (I2C)\nHeading & Yaw Rate"] --> FUS
    GPS["NEO-7M (J10 UART)\n1-5 Hz + HDOP Gate"] --> FUS
    FUS -->|"east_m, north_m, heading_deg"| OUT
    FUS -->|"meas_rpm[4]"| INN
```

### 4.1 Konversi Koordinat dan Rekomendasi Model *Sensor Fusion*
1. **Penetapan Titik Asal (`SET_HOME`):** Ketika operator mengirim perintah `SET_HOME` dan kualitas GPS memenuhi syarat minimal (`fix_type >= 2`), ESP32 mengunci koordinat rata-rata saat itu sebagai `(origin_lat, origin_lon)` dan mengatur posisi lokal awal `(east_m = 0.0, north_m = 0.0)`. Nilai `origin_lat` dan `origin_lon` wajib dipublikasikan pada topik `robot/status`.
2. **Konversi Geografis ke Lokal:** Koordinat `(lat, lon)` dari NEO-7M dikonversi ke proyeksi bidang datar lokal `(East, North)` dalam meter relatif terhadap `(origin_lat, origin_lon)`:
   - `north_m = (lat - origin_lat) * (pi / 180) * R_earth`
   - `east_m = (lon - origin_lon) * (pi / 180) * R_earth * cos(origin_lat_rad)`
   Aproksimasi bidang singgung ini memadai untuk rentang pengujian 10 sampai 30 meter.
3. **Gerbang Validasi Data GPS (*GNSS Quality Gate*):** Sebelum data GPS dipakai untuk mengoreksi estimasi posisi, firmware wajib memeriksa tiga syarat: `fix_type >= 2`, `hdop <= hdop_max`, dan besarnya inovasi posisi `sqrt((east_gps - east_est)^2 + (north_gps - north_est)^2) <= jump_gate_m` untuk menolak lompatan sinyal sesaat.
4. **Opsi Model *Sensor Fusion* untuk Dipilih Tim Control:**
   - **Opsi 1A (Rekomendasi Awal): *Complementary Filter* Berbobot HDOP (20-50 Hz).** Pada setiap siklus kontrol `dt`, estimasi posisi memprediksi pergerakan menggunakan *forward kinematics odometry* dari empat *encoder* roda dan sudut `heading_deg` dari CMPS12. Ketika paket GPS baru lolos gerbang validasi, posisi dikoreksi dengan persamaan `p_est = (1 - alpha_gps) * p_est + alpha_gps * p_gps`, di mana `alpha_gps` disesuaikan berbanding terbalik terhadap nilai `hdop`. Model ini ringan di ESP32 dan mudah diuji di lapangan.
   - **Opsi 1B (Rekomendasi Lanjutan): *2D Extended Kalman Filter* (EKF).** Menggunakan vektor *state* `[east_m, north_m, heading_rad, vx, vy]` dengan matriks kovarians proses `Q` (ketidakpastian *odometry* dan CMPS12) serta kovarians pengukuran `R` (ketidakpastian GPS berdasarkan `hdop`). Model ini memberikan estimasi optimal secara statistik, namun memerlukan penyetelan matriks kovarians lebih lanjut.

### 4.2 Rekomendasi Model *Outer-Loop Path Following*
Rute diterima melalui `robot/cmd/route` dalam koordinat lokal `LOCAL_EN` dan diinterpolasi menjadi lintasan kontinu sehingga robot tetap bergerak tanpa berhenti patah di setiap titik perantara. Untuk menghasilkan perintah kecepatan bodi `(target_vx, target_vy, target_wz)`, Tim Control dapat memilih salah satu pendekatan berikut.

1. **Opsi 2A (Rekomendasi Utama): *Pure Pursuit Lookahead* + Koreksi Lateral `Vy` + *Heading* PID.**
   - Controller menghitung proyeksi terdekat robot pada segmen rute aktif untuk memperoleh `cross_track_error_m` (`e_lat`), lalu menentukan titik kejar (*lookahead point*) pada jarak `L_d` di sepanjang lintasan (dibatasi `L_d_min <= L_d <= L_d_max`).
   - Kecepatan maju `target_vx` mengikuti `target_speed_mps` dari *waypoint* dengan perlambatan linier atau trapesium menjelang titik tujuan akhir.
   - Kecepatan menyamping `target_vy` dihasilkan oleh pengontrol PI terhadap kesalahan lateral di bingkai bodi (`e_lat_body`) guna menjaga robot menempel pada garis lintasan tanpa berayun tajam.
   - Laju rotasi `target_wz` dihasilkan oleh pengontrol PID sudut terhadap `e_theta = wrap_to_pi(theta_ref - heading_rad)` dengan memanfaatkan pengukuran laju putar dari CMPS12 sebagai peredam suku derivatif. Pada mode bawaan (`target_heading_deg == null`), `theta_ref` mengarah ke garis singgung menuju titik *lookahead* (*Tangent-Aligned*); apabila `target_heading_deg` diisi, `theta_ref` mengikuti nilai sudut tersebut dan komponen `(target_vx, target_vy)` diputar sesuai selisih orientasi bodi terhadap lintasan.
2. **Opsi 2B (Alternatif): *Stanley Controller* + Koreksi Lateral `Vy`.**
   - Menggunakan kesalahan sudut garis singgung segmen terdekat ditambah suku koreksi nonlinier `atan2(k * e_lat, v_robot)` untuk `target_wz`, serta kontrol PI pada `target_vy`. Cocok apabila Tim Control mengutamakan konvergensi *cross-track error* pada segmen lurus panjang.
3. **Opsi 2C (Baseline Uji Awal): *Point-to-Point Cartesian PID*.**
   - Menghitung selisih koordinat langsung `(e_east, e_north)` menuju *waypoint* aktif, memproyeksikannya ke bingkai bodi robot, lalu menerapkan PID terpisah pada `vx`, `vy`, dan `wz`. Sederhana untuk validasi gerakan awal, namun transisi belok antar segmen kurang kontinu dibanding Opsi 2A atau 2B.

### 4.3 Kinematika Mecanum dan Pembatas Dinamika
1. **Pembatas Akselerasi (*Slew-Rate Limiter*):** Sebelum masuk ke matriks kinematika, perintah `(target_vx, target_vy, target_wz)` wajib melewati pembatas laju perubahan (`dvx_max/dt`, `dvy_max/dt`, `dwz_max/dt`) serta batas kecepatan maksimum agar motor PG16/18 tidak menarik arus *stall* mendadak yang memicu proteksi termal TB6612FNG.
2. **Acuan Matriks Kinematika (*X-Configuration*, Tampak Atas):** Dengan parameter fisik radius roda `r` (meter), setengah jarak sumbu depan-belakang `lx` (meter), dan setengah lebar trek kiri-kanan `ly` (meter), serta definisi `L = lx + ly` dan urutan roda `[FL, FR, RL, RR]` dengan kecepatan sudut roda `w_i` (rad/s):
   - **Inverse Kinematics (`[vx, vy, wz]` ke kecepatan sudut roda `[w_FL, w_FR, w_RL, w_RR]`):**
     ```text
     w_FL = (1 / r) * (vx - vy - L * wz)
     w_FR = (1 / r) * (vx + vy + L * wz)
     w_RL = (1 / r) * (vx + vy - L * wz)
     w_RR = (1 / r) * (vx - vy + L * wz)
     target_rpm[i] = w_i * (60 / (2 * pi))
     ```
   - **Forward Kinematics (`meas_rpm[4]` ke kecepatan bodi terukur `[meas_vx, meas_vy, meas_wz]`):**
     ```text
     meas_w[i] = meas_rpm[i] * (2 * pi / 60)
     meas_vx = (r / 4) * ( meas_w[FL] + meas_w[FR] + meas_w[RL] + meas_w[RR])
     meas_vy = (r / 4) * (-meas_w[FL] + meas_w[FR] + meas_w[RL] - meas_w[RR])
     meas_wz = (r / (4 * L)) * (-meas_w[FL] + meas_w[FR] - meas_w[RL] + meas_w[RR])
     ```
   - **Syarat Verifikasi Fisik:** Persamaan di atas mengasumsikan konfigurasi *roller* membentuk huruf X jika dilihat dari atas (*X-configuration*) dengan arah positif maju (`+vx`), geser kiri (`+vy`), dan putar berlawanan jarum jam (`+wz`). Tim Control wajib memverifikasi susunan *roller* fisik dan polaritas tiap motor pada uji roda individu sebelum memakai matriks ini secara *closed-loop*.

### 4.4 Rekomendasi Model *Inner-Loop Wheel Speed Control*
Setelah sinyal dan nilai PPR/CPR *encoder* terverifikasi, keempat motor dikendalikan secara *closed-loop* pada laju tetap (20 sampai 50 Hz) dengan keluaran sinyal PWM yang disaturasi aman `[-PWM_max, +PWM_max]`.

1. **Opsi 3A (Rekomendasi Utama): *Feedforward* + Anti-Windup PID (dengan `Kd = 0` secara bawaan).**
   - Keluaran PWM per roda dirumuskan sebagai `u_pwm = (K_ff * target_rpm + K_s * sign(target_rpm)) + K_p * e_rpm + K_i * int_e_rpm + K_d * d(e_rpm)/dt`.
   - Suku *Feedforward* (`K_ff` dan kompensasi gesekan statis `K_s` saat `|target_rpm| > 0`) menyediakan daya dasar proporsional terhadap RPM target sehingga loop umpan balik cukup mengoreksi gangguan beban lapangan dan penurunan baterai.
   - Nilai `K_d` ditetapkan nol pada awal pengujian karena pembacaan RPM dari pulsa *encoder* pada kecepatan rendah rentan terhadap derau kuantisasi, dan hanya diaktifkan apabila pembacaan kecepatan telah melewati *low-pass filter*.
   - Mekanisme *anti-windup* (*clamping* atau *back-calculation*) wajib diaktifkan agar nilai integrator berhenti menumpuk ketika PWM menyentuh batas saturasi.
2. **Opsi 3B (Baseline Klasik / Pembanding): PI atau PID Murni tanpa *Feedforward*.**
   - Menggunakan `K_ff = 0` dan `K_s = 0` sehingga seluruh daya PWM dibangkitkan dari error umpan balik `target_rpm - meas_rpm_filtered` dengan *anti-windup* dan penyaringan *low-pass*. Dapat dipilih oleh Tim Control sebagai garis dasar (*baseline*) apabila karakteristik tegangan-ke-RPM motor belum dipetakan.

### 4.5 Ringkasan Matriks Keputusan dan Urutan Kalibrasi Tim Control

| Lapisan Kontrol | Opsi Tersedia | Parameter Kunci yang Wajib Diukur / Di-tuning | Keputusan Tim Control |
| :--- | :--- | :--- | :--- |
| Sensor Fusion | Opsi 1A (*Complementary + HDOP Gate*) atau Opsi 1B (*2D EKF*) | `alpha_gps`, `hdop_max`, `jump_gate_m` (atau matriks `Q`, `R`) | `[Ditentukan Tim Control]` |
| Path Following | Opsi 2A (*Pure Pursuit + Vy PI + Heading PID*), Opsi 2B (*Stanley*), atau Opsi 2C (*Cartesian PID*) | `L_d_min`, `L_d_max`, gain lateral, gain *heading*, toleransi radius *waypoint* | `[Ditentukan Tim Control]` |
| Kinematika | *X-Configuration* (`r`, `lx`, `ly`) + *Slew-Rate Limiter* | `r`, `lx`, `ly`, `dvx_max/dt`, `dvy_max/dt`, `dwz_max/dt` | `[Wajib diukur dari unit fisik]` |
| Wheel Speed | Opsi 3A (*Feedforward + Anti-Windup PI/PID*) atau Opsi 3B (*PI/PID Murni*) | `PPR/CPR`, konstanta filter RPM, `K_ff`, `K_s`, `K_p`, `K_i`, `K_d` | `[Ditentukan Tim Control]` |

**Urutan Kalibrasi yang Disarankan:** Penyetelan wajib dilakukan dari lapisan terdalam ke terluar: (1) validasi dimensi `r, lx, ly`, polaritas motor, dan PPR encoder; (2) kalibrasi *Inner-Loop* kecepatan per roda pada kondisi terangkat (*no-load*) lalu di lantai datar; (3) validasi *Forward Kinematics Odometry* dan kalibrasi CMPS12; (4) validasi *GNSS Quality Gate* dan fusi posisi statis/berjalan; dan (5) penyetelan *Outer-Loop* lintasan lurus sebelum tikungan dan kecepatan tinggi.

### 4.6 Isolasi Tugas FreeRTOS pada ESP32
Untuk menjaga determinisme waktu nyata pada ESP32 *dual-core*:
1. **Core 1 (Control Task, Prioritas Tinggi):** Menjalankan pembacaan *encoder*, pembacaan I2C CMPS12, fusi sensor, *path following*, kinematika, kontrol kecepatan roda, serta pemeriksaan *watchdog* keselamatan pada laju periodik tetap (20 sampai 50 Hz) tanpa pernah menunggu operasi jaringan.
2. **Core 0 (Comms & GNSS Task, Prioritas Menengah/Rendah):** Menjalankan koneksi Wi-Fi STA ke *hotspot smartphone*, klien MQTT (menerima `cmd/*` dan `heartbeat`, mengirim `telemetry` 10 Hz dan `status`), serta pembacaan buffer UART GPS J10. Pertukaran data antar *core* menggunakan struktur data terlindungi (*mutex* atau *FreeRTOS queue*).

### 4.7 Cakupan Implementasi Firmware v0.2

| Tahap PRD | Status pada firmware | Keterangan |
| :--- | :--- | :--- |
| Tahap 1: *boot safety* dan CMPS12 | Terimplementasi, belum diuji di unit fisik | `STBY` LOW paling awal, CMPS12 dengan pemulihan bus I2C, gerbang uji tetap di Bab 3. |
| Tahap 2: GPS `GY-GPS6MU2` pada J10 | Terimplementasi, belum diuji di unit fisik | UART2 pada GPIO22/23, konfigurasi UBX 5 Hz 38400 bps dengan fallback NMEA 9600 bps 1 Hz, parser GGA/GSA, `SET_HOME` dengan rata-rata 5 fix, proyeksi `LOCAL_EN`, gerbang HDOP dan loncatan. Posisi lokal berasal dari GPS yang diperhalus (belum digabung odometry). |
| Tahap 3: kontrol roda *closed-loop* | Kerangka nonaktif | Modul *encoder* dan PID roda ada di firmware, tetapi `ENCODER_ENABLED = false` karena PCB tidak punya jalur *encoder*. Mode berjalan: PWM *open-loop* dengan pembatas laju dan batas PWM. |
| Tahap 4: MQTT dan backend | Terimplementasi, belum diuji dengan Mosquitto | Seluruh topik Bab 5.1 termasuk `robot/cmd/manual`, LWT, *state machine*, *watchdog* 3 detik dan 500 ms. |
| Tahap 5: navigasi lapangan | Belum | *Path following* belum ada; `START` ditolak dengan `NAV_NOT_AVAILABLE`. Posisi dan jejak robot sudah dapat dipantau lewat telemetri. |

Kendali dilakukan dari Backend; kontrol manual dari Smartphone memakai `robot/cmd/manual`. Pengendali PS4 pada robot lama tidak dipakai lagi.

---

## 5. Interface Contract (Sinkron dengan Track Backend/IoT)

Bagian ini merupakan perjanjian antarmuka resmi antara firmware ESP32 (Track Control) dan sistem Backend IoT di Laptop (Track Backend). Seluruh nama topik, format payload JSON, dan aturan transisi status wajib identik dengan [PRD Backend IoT](prd-backend-iot-dashboard.md).

### 5.1 Daftar Topik MQTT
ESP32 terhubung sebagai klien ke Eclipse Mosquitto Broker pada Laptop (port TCP `1883`).

| Topik | Arah | QoS | Flag Khusus | Pemicu / Laju | Deskripsi |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `robot/status` | ESP32 -> Backend | 1 | `Retained = true`, `LWT` | Saat konek, putus, atau ganti state | Status koneksi dan state misi terkini robot. |
| `robot/telemetry` | ESP32 -> Backend | 0 | `Retained = false` | Periodik 10 Hz (setiap 100 ms) | Paket data sensor, estimasi posisi, kontrol, dan error. |
| `robot/cmd/route` | Backend -> ESP32 | 1 | `Retained = false` | Saat operator unggah rute | Mengirimkan daftar *waypoint* rute misi dalam JSON. |
| `robot/cmd/mission` | Backend -> ESP32 | 1 | `Retained = false` | Saat ada aksi operator | Perintah misi (`SET_HOME`, `START`, `PAUSE`, `RESUME`, `STOP`, `ESTOP`, `RESET`). |
| `robot/cmd/manual` | Backend -> ESP32 | 0 | `Retained = false` | Berkala 10 sampai 20 Hz selama joystick aktif | Perintah kecepatan bodi untuk mode uji manual (kalibrasi, uji roda, teleoperasi dari Smartphone). |
| `robot/ack` | ESP32 -> Backend | 1 | `Retained = false` | Setelah menerima `cmd/*` | Konfirmasi penerimaan atau penolakan perintah berdasarkan `cmd_id`. |
| `robot/heartbeat` | Backend -> ESP32 | 0 | `Retained = false` | Periodik 1 Hz (setiap 1000 ms) | Sinyal hidup dari Backend untuk *watchdog* koneksi ESP32. |

### 5.2 Skema Payload JSON Resmi

#### A. `robot/status` (ESP32 -> Backend)
Saat terhubung ke broker, ESP32 wajib mendaftarkan pesan *Last Will and Testament* (LWT) ke topik `robot/status` dengan isi `{"conn_state": "OFFLINE"}` dan `retained = true`.

```json
{
  "conn_state": "ONLINE",
  "mission_state": "ROUTE_LOADED",
  "active_route_id": "route-001",
  "gps_fix_type": 3,
  "gps_sats": 9,
  "gps_hdop": 1.15,
  "cmps12_ready": true,
  "origin_set": true,
  "origin_lat": -6.914744,
  "origin_lon": 107.609810,
  "fault_code": null,
  "manual_active": false,
  "gps_mode": "UBX_5HZ",
  "ts_ms": 145200
}
```

#### B. `robot/telemetry` (ESP32 -> Backend, 10 Hz)
Urutan indeks larik empat roda pada `target_rpm` dan `meas_rpm` adalah `[FL, FR, RL, RR]`. Field `battery_v` dan `motor_current_a` bernilai `null` karena sensor belum terpasang.

```json
{
  "ts_ms": 145300,
  "seq": 1024,
  "mission_state": "RUNNING",
  "waypoint_id": 2,
  "lat": -6.914712,
  "lon": 107.609845,
  "fix_type": 3,
  "sats": 9,
  "hdop": 1.15,
  "east_m": 3.85,
  "north_m": 3.54,
  "heading_deg": 42.3,
  "yaw_rate_dps": 1.8,
  "target_vx": 1.05,
  "target_vy": 0.04,
  "target_wz": 0.03,
  "meas_vx": 1.01,
  "meas_vy": 0.02,
  "meas_wz": 0.03,
  "target_rpm": [182.0, 185.0, 182.0, 185.0],
  "meas_rpm": [179.5, 183.1, 178.8, 184.0],
  "cross_track_error_m": 0.09,
  "battery_v": null,
  "motor_current_a": null
}
```

#### C. `robot/cmd/route` (Backend -> ESP32)

```json
{
  "cmd_id": "cmd-20261115-001",
  "route_id": "route-square-10m",
  "coord_frame": "LOCAL_EN",
  "waypoints": [
    { "wp_id": 1, "east_m": 0.0, "north_m": 0.0, "target_speed_mps": 0.8, "target_heading_deg": null },
    { "wp_id": 2, "east_m": 10.0, "north_m": 0.0, "target_speed_mps": 1.1, "target_heading_deg": null },
    { "wp_id": 3, "east_m": 10.0, "north_m": 10.0, "target_speed_mps": 1.1, "target_heading_deg": null }
  ]
}
```

#### D. `robot/cmd/mission` (Backend -> ESP32)

```json
{
  "cmd_id": "cmd-20261115-002",
  "action": "START",
  "experiment_id": "exp-20261115-01"
}
```

#### E. `robot/ack` (ESP32 -> Backend)

```json
{
  "cmd_id": "cmd-20261115-002",
  "accepted": false,
  "reason": "GPS_NO_FIX",
  "mission_state": "ROUTE_LOADED",
  "ts_ms": 145100
}
```

#### F. `robot/heartbeat` (Backend -> ESP32, 1 Hz)

```json
{
  "seq": 88,
  "ts_unix_ms": 1794678200123
}
```

#### G. `robot/cmd/manual` (Backend -> ESP32, mode uji manual)
Dipakai operator untuk menggerakkan robot dari joystick Dashboard di Smartphone saat kalibrasi, uji roda, atau teleoperasi. Dikirim berkala (disarankan 10 sampai 20 Hz) selama joystick digeser; QoS 0 karena hanya nilai terbaru yang relevan.

```json
{
  "cmd_id": "cmd-20261211-010",
  "vx": 0.5,
  "vy": 0.0,
  "wz": 0.0
}
```

1. `vx`, `vy`, `wz` berupa **satuan perintah dinormalisasi `-1.0..1.0`** (bukan m/s), dengan konvensi sumbu PRD: `+vx` maju, `+vy` geser kiri, `+wz` putar berlawanan jarum jam. ESP32 membatasi nilai di luar rentang dan menerapkan batas PWM keselamatannya sendiri.
2. Paket dengan ketiga nilai nol langsung menghentikan robot. Tanpa paket baru selama **500 ms** ESP32 menolkan perintah dan menonaktifkan driver (*command watchdog*).
3. Perintah manual hanya diterima pada state `IDLE`, `ROUTE_LOADED`, `COMPLETED`, dan `STOPPED`. Pada state lain (`RUNNING`, `PAUSED`, `PAUSED_COMMS_LOSS`, `ESTOP`, `FAULT`) ESP32 menolak lewat `robot/ack` (`accepted: false`, `reason: "INVALID_STATE"`, dibatasi satu ack per detik).
4. ESP32 hanya mengirim `robot/ack` untuk paket manual pertama setelah robot diam (`accepted: true`) dan untuk penolakan; paket berkala berikutnya tidak di-ack.
5. Saat bergerak lurus tanpa perintah putar, ESP32 menahan arah dengan PD *heading-hold* dari CMPS12. Status `manual_active` pada `robot/status` bernilai `true` selama mode manual berjalan.

#### Catatan Kontrak v0.2
1. **Aksi `RESET`:** `robot/cmd/mission` menerima `RESET` untuk keluar dari `ESTOP`, `FAULT`, `COMPLETED`, `STOPPED`, atau `ROUTE_LOADED` menuju `IDLE` (rute dihapus). `ESTOP` hanya dapat di-reset setelah E-STOP fisik dilepas.
2. **Alasan penolakan `robot/ack`:** `GPS_NO_FIX`, `GPS_HDOP_HIGH`, `GPS_UNSTABLE`, `ORIGIN_NOT_SET`, `CMPS12_NOT_READY`, `NAV_NOT_AVAILABLE`, `NO_ROUTE`, `INVALID_STATE`, `ROUTE_INVALID`, `COMMS_LOST`, `UNKNOWN_ACTION`, `BAD_JSON`, `BAD_PAYLOAD`, `PAYLOAD_TOO_LARGE`, `BUSY`.
3. **Field opsional `null`:** `lat`, `lon`, dan `hdop` bernilai `null` selama `fix_type < 2` atau data GPS basi (tanpa kalimat GGA baru lebih dari 2 detik); `east_m` dan `north_m` bernilai `null` sampai `SET_HOME` berhasil dan ada fix yang lolos gerbang kualitas. Selama *encoder* belum terpasang, `meas_vx`, `meas_vy`, `meas_wz`, `target_rpm`, `meas_rpm` bernilai `null`, dan `cross_track_error_m` bernilai `null` sampai *path following* tersedia. `heading_deg` juga `null` bila CMPS12 tidak siap, serta `battery_v` dan `motor_current_a` selalu `null`. Backend wajib menerima `null` pada seluruh field tersebut.
4. **Satuan `target_vx`, `target_vy`, `target_wz`:** selama `r`, `lx`, `ly` belum diukur, ketiganya berupa satuan perintah `-1..1` sehingga sama dengan nilai pada `robot/cmd/manual`. Setelah kinematika terkalibrasi, satuannya menjadi m/s dan rad/s sesuai Bab 4.
5. **Field baru `manual_active`** (boolean) pada `robot/status`.
6. **Field baru `gps_mode`** (string) pada `robot/status`: `UBX_5HZ` (konfigurasi UBX berhasil, 38400 bps, 5 Hz), `NMEA_1HZ` (fallback 9600 bps, 1 Hz sesuai PRD Kontrol 2.2), atau `OFF` (belum dikonfigurasi). `robot/status` juga diterbitkan ulang setiap 5 detik karena kualitas GPS berubah-ubah.
7. **`SET_HOME`:** ESP32 merata-ratakan 5 fix terakhir yang lolos gerbang (`hdop <= 3.0`, semuanya dalam 6 detik terakhir, simpangan terhadap rata-rata <= 3 m). Alasan penolakan: `GPS_NO_FIX` (`fix_type < 2` atau basi), `GPS_HDOP_HIGH`, `GPS_UNSTABLE` (sampel belum cukup atau menyebar). Setelah diterima, `origin_lat`/`origin_lon` pada `robot/status` terisi.
8. **`START` pada firmware v0.2:** *path following* belum tersedia, sehingga `START` yang lolos seluruh prasyarat (`ORIGIN_NOT_SET`, `CMPS12_NOT_READY`, `GPS_NO_FIX`) ditolak dengan `NAV_NOT_AVAILABLE`.

---

### 5.3 State Machine Misi dan Aturan Keselamatan

| State | Kondisi Motor dan Driver | Transisi Diizinkan |
| :--- | :--- | :--- |
| `IDLE` | `STBY` nonaktif, PWM = 0, belum ada rute dimuat. | -> `ROUTE_LOADED`, -> `FAULT`, -> `ESTOP` |
| `ROUTE_LOADED` | `STBY` nonaktif, PWM = 0, rute valid siap dijalankan. | -> `RUNNING` (perintah `START` lolos prasyarat), -> `IDLE`, -> `ESTOP` |
| `RUNNING` | `STBY` aktif, loop PID dan *path following* berjalan otonom. | -> `PAUSED`, -> `PAUSED_COMMS_LOSS`, -> `COMPLETED`, -> `STOPPED`, -> `ESTOP`, -> `FAULT` |
| `PAUSED` | PWM = 0, motor berhenti aman atas perintah `PAUSE`. | -> `RUNNING` (`RESUME`), -> `STOPPED`, -> `ESTOP` |
| `PAUSED_COMMS_LOSS` | PWM = 0, `STBY` dinonaktifkan otomatis karena *heartbeat*/MQTT hilang > 3 detik saat `RUNNING`. | -> `RUNNING` (`RESUME` setelah koneksi pulih), -> `STOPPED`, -> `ESTOP` |
| `COMPLETED` | PWM = 0, `STBY` dinonaktifkan setelah seluruh *waypoint* dicapai. | -> `ROUTE_LOADED`, -> `IDLE` |
| `STOPPED` | PWM = 0, `STBY` dinonaktifkan atas perintah `STOP`. | -> `ROUTE_LOADED`, -> `IDLE` |
| `ESTOP` | Motor diputus seketika melalui hardware E-STOP atau perintah `ESTOP`. | -> `IDLE` (hanya setelah hardware E-STOP dilepas dan reset eksplisit) |
| `FAULT` | PWM = 0, `STBY` dinonaktifkan akibat kegagalan sensor atau driver. | -> `IDLE` (setelah kondisi normal kembali dan di-reset) |

**Aturan Validasi dan *Watchdog* pada Firmware:**
1. **Validasi Pra-`START`:** ESP32 wajib menolak perintah `START` (mengirim `accepted: false` ke `robot/ack`) apabila `origin_set == false`, rute belum dimuat, sensor CMPS12 tidak merespons I2C, atau kualitas GPS tidak memenuhi syarat minimal (`gps_fix_type < 2`).
2. **Watchdog Komunikasi Misi:** Selama berada di state `RUNNING`, jika selisih waktu sejak paket `robot/heartbeat` terakhir diterima (atau sejak koneksi MQTT terputus) melebihi **3 detik**, ESP32 wajib menonaktifkan output motor dan berpindah ke `PAUSED_COMMS_LOSS`.
3. **Watchdog Mode Uji Manual:** Apabila firmware menyertakan mode uji gerak manual (*teleoperation* kecepatan langsung), perintah kecepatan manual wajib direset ke nol secara otomatis jika tidak menerima pembaruan paket dalam **500 ms**.
4. **Henti Darurat Fisik:** Robot wajib memiliki sakelar pemutus daya motor (*hardware emergency stop*) pada badan robot yang tetap bekerja meskipun ESP32 mengalami *hang*.

---

## 6. Tahapan Pengembangan dan Kriteria Penerimaan Lapangan

Pelaksanaan di sisi Control mengikuti urutan bertahap agar risiko kerusakan perangkat keras dapat dicegah sejak awal.

1. **Tahap 1 (Gerbang Perangkat Keras & Boot Safety):** Verifikasi `STBY` tetap nonaktif saat ESP32 reset/boot, verifikasi arus PG16/18 dan termal TB6612FNG, kalibrasi kompas CMPS12, serta identifikasi lengkap pinout, level tegangan, dan PPR/CPR *encoder*.
2. **Tahap 2 (Integrasi GPS `GY-GPS6MU2` pada J10):** Pengkabelan silang UART J10 terverifikasi aman di 3,3 V, ESP32 berhasil mengonfigurasi NEO-7M ke 5 Hz (atau membuktikan mekanisme *fallback* 1 Hz NMEA berjalan bersih), dan nilai `lat`, `lon`, `fix_type`, `sats`, serta `hdop` valid di area terbuka.
3. **Tahap 3 (Kontrol Roda *Closed-Loop* dan *Odometry*):** Pengukuran `meas_rpm` keempat roda akurat, *inverse/forward kinematics* Mecanum tervalidasi pada arah maju, menyamping, dan rotasi di tempat, serta respons PID roda stabil tanpa osilasi berbahaya.
4. **Tahap 4 (Integrasi MQTT & Uji Koneksi ke Backend Laptop):** ESP32 terhubung ke *hotspot smartphone* 2,4 GHz, mengirim `robot/status` (termasuk LWT) dan `robot/telemetry` 10 Hz secara stabil ke Mosquitto, serta merespons seluruh perintah `robot/cmd/*` lewat `robot/ack`.
5. **Tahap 5 (Uji Navigasi Lapangan Bertahap 10-30 Meter):**
   - Uji pertama dilakukan pada kecepatan aman (misalnya 0,4 sampai 0,6 m/s) mengikuti pola garis lurus dan persegi menggunakan mode *Tangent-Aligned + koreksi lateral `Vy`*.
   - Uji *fail-safe* wajib dibuktikan di lapangan: mematikan Backend/Wi-Fi di tengah misi menyebabkan robot berhenti aman masuk `PAUSED_COMMS_LOSS` dalam kurang dari 4 detik.
   - Uji peningkatan kecepatan mendekati dan di atas target desain 1 m/s dilakukan hanya setelah seluruh tahap sebelumnya lulus tanpa anomali driver maupun mekanik.
