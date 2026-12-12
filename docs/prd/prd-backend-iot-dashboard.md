# PRD Backend IoT, Telemetry Logger, dan Dashboard Monitoring: Smart Mecanum Transporter

| Atribut | Nilai |
| :--- | :--- |
| Dokumen | Product Requirements Document (Track Backend/IoT & Dashboard) |
| Proyek | Smart Mecanum Transporter (GPS-Assisted Continuous Path Navigation) |
| Versi | 0.2 (Draft untuk Review) |
| Tanggal | 11 Desember 2026 |
| Pemilik Track | Tim Backend IoT & Dashboard |
| Dokumen Pasangan | [PRD Control dan Navigasi](prd-control-navigation.md) |

---

## 1. Ringkasan dan Tujuan Produk

Smart Mecanum Transporter merupakan platform robot mobile empat roda Mecanum berbasis mikrokontroler ESP32 DevKitC-32U untuk pengujian navigasi *outdoor* pada lintasan 10 sampai 30 meter. Dokumen ini mengatur seluruh kebutuhan sistem di sisi Backend Internet of Things (IoT), penyimpanan data pengujian, dan antarmuka *dashboard* operator pada laptop serta *smartphone*.

Tujuan utama subsistem Backend IoT dan Dashboard pada rilis ini meliputi empat hal berikut.
1. Menyediakan kendali misi jarak jauh berbasis jaringan Wi-Fi lokal agar operator dapat mengunggah rute *waypoint* serta menjalankan perintah mulai, jeda, lanjut, henti, dan henti darurat dari *smartphone* maupun laptop.
2. Menerima, memvisualisasikan, dan mencatat data telemetri robot secara *real-time* dengan frekuensi 10 Hz tanpa mengganggu otonomi kontrol gerak di ESP32.
3. Menyajikan perbandingan visual antara lintasan target, estimasi posisi tergabung (*fused position*), dan koordinat mentah Global Navigation Satellite System (GNSS) dalam tampilan ganda (*Dual-View*).
4. Menghasilkan dataset terstruktur berformat CSV atau Parquet serta ringkasan metrik evaluasi performa pasca-misi.

### Batasan Ruang Lingkup (*Out of Scope*)
1. Implementasi kecerdasan buatan atau pembelajaran mesin (AI/ML), seperti deteksi anomali otomatis, tidak termasuk dalam rilis ini. Sistem hanya menyiapkan dataset bersih untuk kebutuhan analisis lanjutan pada tahap berikutnya.
2. Pemantauan tegangan baterai (`battery_v`) dan arus motor (`motor_current_a`) tidak diaktifkan karena perangkat keras PCB saat ini belum memiliki rangkaian pembagi tegangan maupun sensor arus. Kedua kolom data tersebut tetap disediakan dalam kontrak antarmuka sebagai nilai opsional (`null`).
3. Konfigurasi fisik sensor, pembacaan data serial *Universal Asynchronous Receiver-Transmitter* (UART) modul GPS u-blox NEO-7M (`GY-GPS6MU2`), sensor fusi, dan algoritma kontrol gerak menjadi tanggung jawab penuh dokumen [PRD Control dan Navigasi](prd-control-navigation.md).

---

## 2. Arsitektur Sistem dan Topologi Jaringan Lapangan

### 2.1 Topologi Jaringan Wi-Fi Lokal
Pengujian lapangan dilakukan di area terbuka tanpa jaminan akses internet yang stabil. Seluruh perangkat terhubung dalam satu jaringan lokal menggunakan *hotspot smartphone* pada pita frekuensi 2,4 GHz.

1. **Access Point (AP):** *Smartphone* operator mengaktifkan mode *personal hotspot* pada pita 2,4 GHz (ESP32 tidak mendukung Wi-Fi 5 GHz).
2. **Node Robot (Wi-Fi Station):** ESP32 DevKitC-32U terhubung ke *hotspot smartphone* dan berperan murni sebagai *MQTT Client*.
3. **Server Lapangan (Wi-Fi Station):** Laptop operator terhubung ke *hotspot* yang sama dan menjalankan tiga layanan lokal: *Eclipse Mosquitto MQTT Broker*, *Backend Server FastAPI*, serta penyajian file statis *Frontend Dashboard React*.
4. **Klien Antarmuka:** Browser pada laptop mengakses `http://localhost:8000` (atau IP lokal laptop), sedangkan browser pada *smartphone* mengakses IP lokal laptop pada jaringan *hotspot* yang sama.

```mermaid
flowchart LR
    ESP["ESP32 DevKitC-32U\n(MQTT Client)"] -->|"Wi-Fi 2.4 GHz\nMQTT (1883)"| BROKER["Eclipse Mosquitto\n(Laptop)"]
    BROKER -->|"Pub/Sub\nTelemetri & Command"| BE["Backend FastAPI\n(Laptop)"]
    BE -->|"Simpan Metadata\n& Log Sesi"| DB["SQLite + File\nCSV / Parquet"]
    BE -->|"HTTP REST + WebSocket\nStatic React Build"| LAPTOP["Browser Laptop\n(Engineering View)"]
    BE -->|"HTTP REST + WebSocket\nStatic React Build"| HP["Browser Smartphone\n(Operator View)"]
```

### 2.2 Pemilihan Protokol Komunikasi
Sistem memisahkan protokol berdasarkan peran masing-masing jalur agar beban komputasi ESP32 tetap ringan dan antarmuka aplikasi tetap mudah dikembangkan.

1. **MQTT (ESP32 ke dan dari Backend via Mosquitto):** Dipilih untuk komunikasi perangkat karena ukuran *header* paketnya minimal, mendukung tingkat jaminan pengiriman *Quality of Service* (QoS) yang dapat disesuaikan per topik, serta memiliki fitur *Last Will and Testament* (LWT) untuk mendeteksi putusnya koneksi robot secara otomatis.
2. **HTTP REST (Dashboard ke Backend):** Dipilih untuk operasi manajemen sumber daya seperti penyimpanan rute, pengambilan daftar riwayat eksperimen, pengiriman perintah misi, dan pengunduhan dataset.
3. **WebSocket (Backend ke Dashboard):** Dipilih untuk mendorong aliran data telemetri 10 Hz dan perubahan status misi secara *real-time* ke layar laptop dan *smartphone* tanpa proses *polling* HTTP berulang.

### 2.3 Ketentuan Penemuan Alamat (*Host Discovery*)
Karena IP DHCP pada *hotspot smartphone* dapat berubah antar sesi, dokumen operasional lapangan mewajibkan salah satu dari dua mekanisme berikut sebelum uji coba dimulai:
1. Penggunaan layanan mDNS lokal (misalnya `mecanum-base.local`) apabila sistem operasi laptop dan jaringan *hotspot* mengizinkan lalu lintas multicast UDP port 5353.
2. Pengaturan IP statis atau parameter konfigurasi alamat IP broker pada firmware ESP32 yang dicocokkan dengan alamat IP laptop sebelum pengujian berjalan.

---

## 3. Kebutuhan Fungsional Berdasarkan Peran Perangkat

### 3.1 Antarmuka *Smartphone* (Mode Operator Lapangan)
Tampilan pada layar *smartphone* dirancang responsif tanpa luapan horizontal (*horizontal overflow*) dengan ukuran tombol sentuh minimal 44 piksel agar nyaman digunakan di luar ruangan.

1. **Panel Status Ringkas:** Menampilkan status koneksi robot (`ONLINE` atau `OFFLINE` dari LWT), status misi aktif, kondisi kunci GPS (`NO FIX`, `2D FIX`, atau `3D FIX`), jumlah satelit, nilai *Horizontal Dilution of Precision* (HDOP), dan nama rute aktif.
2. **Kontrol Eksekusi Misi:** Menyediakan tombol aksi `SET_HOME` (mengunci titik nol koordinat lokal), pemilihan rute tersimpan beserta tombol unggah ke robot, serta tombol kendali `START`, `PAUSE`, `RESUME`, `STOP`, dan `ESTOP` (henti darurat).
3. **Kontrol Manual (Joystick):** Dua joystick virtual (translasi `vx`/`vy` dan rotasi `wz`) dengan tombol sentuh minimal 44 piksel yang mengirim `robot/cmd/manual` pada 10 sampai 20 Hz selama disentuh dan mengirim paket nol saat dilepas. Panel dinonaktifkan dengan keterangan alasan bila `mission_state` berada di `RUNNING`, `PAUSED`, `PAUSED_COMMS_LOSS`, `ESTOP`, atau `FAULT`. Tombol `RESET` tersedia untuk keluar dari `ESTOP` dan `FAULT`.
4. **Peta Status Ringkas:** Menampilkan posisi terkini robot terhadap jalur *waypoint* secara sederhana agar operator dapat memantau progres di lapangan tanpa memakan ruang layar berlebih.

### 3.2 Antarmuka Laptop (Mode Engineering dan Evaluasi)
Tampilan pada layar laptop berfungsi sebagai pusat perencanaan rute, pemantauan teknis detail, dan manajemen data eksperimen.

1. **Pembuat dan Pengunggah Rute (3 Mode Input):**
   - **Editor Kanvas 2D:** Operator dapat mengeklik titik *waypoint* langsung pada bidang Kartesius lokal `(East, North)` dalam satuan meter dengan kecepatan target per segmen serta opsi input `target_heading_deg` (kosong secara bawaan untuk mode *Tangent-Aligned*).
   - **Preset Pola Uji:** Generator otomatis untuk pola uji terstandar guna menjaga konsistensi eksperimen berulang, mencakup lintasan garis lurus (10 sampai 30 m), pola huruf L, dan pola persegi.
   - **Import Berkas CSV atau JSON:** Pengunggahan daftar *waypoint* dari berkas eksternal yang mendukung format koordinat lokal `(east_m, north_m)` maupun koordinat geografis `(lat, lon)`.
2. **Visualisasi Telemetri Langsung (*Live Charts*):** Grafik deret waktu untuk memantau target melawan pengukuran kecepatan tubuh (`Vx`, `Vy`, dan laju rotasi `yaw_rate`), target melawan pengukuran kecepatan putar empat roda (`FL`, `FR`, `RL`, `RR` dalam RPM), serta grafik *cross-track error* dalam meter.
3. **Manajemen Sesi dan Riwayat Eksperimen:** Tabel daftar pengujian yang tersimpan di SQLite, tombol untuk memulai atau menghentikan perekaman dataset (otomatis mengikuti siklus misi atau manual), penampil ringkasan metrik performa pasca-misi, serta tombol unduh berkas CSV atau Parquet.

### 3.3 Tampilan Peta Ganda (*Dual-View Map & Canvas*)
Untuk menyeimbangkan kebutuhan presisi skala pendek (10 sampai 30 meter) dan ketiadaan internet di lapangan, *dashboard* menyediakan dua tab visualisasi posisi yang dapat diganti kapan saja.

1. **Mode Utama: Kanvas 2D Lokal East-North (100% Offline):**
   - Bekerja penuh tanpa koneksi internet.
   - Menampilkan garis lintasan target dari *waypoint* dalam satuan meter relatif terhadap titik asal `(0, 0)`.
   - Menampilkan **jejak estimasi posisi tergabung** (`east_m`, `north_m`) dari ESP32 berupa garis kontinu beserta arah hadap robot (`heading_deg`).
   - Menampilkan **titik atau jejak GPS mentah** yang dihitung Backend dari koordinat `lat` dan `lon` relatif terhadap `origin_lat` dan `origin_lon` (diterima saat `SET_HOME` berhasil). Perbandingan kedua jejak ini memungkinkan evaluasi visual terhadap *jitter* GPS mentah dan kinerja *sensor fusion*.
2. **Mode Sekunder: Peta Geografis Leaflet (Online atau *Pre-Cached*):**
   - Menggunakan pustaka Leaflet dengan sumber peta OpenStreetMap atau citra satelit apabila laptop memiliki akses internet melalui *hotspot smartphone*, atau membaca *tile* peta lokal yang sudah diunduh sebelumnya (*pre-cached tiles*) untuk area pengujian.
   - Memplot koordinat `lat` dan `lon` robot serta konversi *waypoint* di atas peta wilayah nyata. Apabila *tile* gagal dimuat karena tidak ada internet dan tidak ada *cache*, UI menampilkan pesan status jelas dan mengarahkan pengguna ke Kanvas 2D Lokal tanpa mengganggu fungsi kendali.

### 3.4 Penanganan Nilai Sensor Opsional (`null`)
Karena robot fisik saat ini belum memasang pembagi tegangan baterai maupun sensor arus motor:
1. Backend menyimpan nilai `battery_v` dan `motor_current_a` sebagai `null` di basis data dan berkas ekspor apabila ESP32 mengirimkan `null`.
2. Antarmuka Dashboard menampilkan keterangan `"Tidak Terpasang (N/A)"` pada panel daya tanpa memicu peringatan kesalahan atau nilai angka buatan.
3. Aturan yang sama berlaku bagi modul yang belum tersedia atau belum memiliki data valid: Backend wajib menerima `null` pada `lat`, `lon`, `hdop`, `east_m`, `north_m`, `meas_vx`, `meas_vy`, `meas_wz`, `target_rpm`, `meas_rpm`, dan `cross_track_error_m` (lihat Catatan Kontrak v0.2), menyimpannya sebagai `null`, dan menampilkan `N/A` pada panel dan grafik terkait. Posisi GPS hanya `null` saat belum ada fix.

---

## 4. Interface Contract (Sinkron dengan Track Control)

Bagian ini merupakan perjanjian antarmuka resmi antara sistem Backend IoT (Track Backend) dan firmware ESP32 (Track Control). Perubahan pada nama topik, nama field, satuan, atau aturan transisi status harus disetujui kedua pihak.

### 4.1 Daftar Topik MQTT
Broker berjalan di Laptop pada port TCP standar `1883`.

| Topik | Arah | QoS | Flag Khusus | Pemicu / Laju | Deskripsi |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `robot/status` | ESP32 -> Backend | 1 | `Retained = true`, `LWT` | Saat konek, putus, atau ganti state | Status koneksi dan state misi terkini robot. |
| `robot/telemetry` | ESP32 -> Backend | 0 | `Retained = false` | Periodik 10 Hz (setiap 100 ms) | Paket data sensor, estimasi posisi, kontrol, dan error. |
| `robot/cmd/route` | Backend -> ESP32 | 1 | `Retained = false` | Saat operator unggah rute | Mengirimkan daftar *waypoint* rute misi dalam JSON. |
| `robot/cmd/mission` | Backend -> ESP32 | 1 | `Retained = false` | Saat ada aksi operator | Perintah misi (`SET_HOME`, `START`, `PAUSE`, `RESUME`, `STOP`, `ESTOP`, `RESET`). |
| `robot/cmd/manual` | Backend -> ESP32 | 0 | `Retained = false` | Berkala 10 sampai 20 Hz selama joystick aktif | Perintah kecepatan bodi untuk mode uji manual (kalibrasi, uji roda, teleoperasi dari Smartphone). |
| `robot/ack` | ESP32 -> Backend | 1 | `Retained = false` | Setelah menerima `cmd/*` | Konfirmasi penerimaan atau penolakan perintah berdasarkan `cmd_id`. |
| `robot/heartbeat` | Backend -> ESP32 | 0 | `Retained = false` | Periodik 1 Hz (setiap 1000 ms) | Sinyal hidup dari Backend untuk *watchdog* koneksi ESP32. |

### 4.2 Skema Payload JSON Resmi

#### A. `robot/status` (ESP32 -> Backend)
Saat ESP32 terhubung ke broker, ia mendaftarkan pesan *Last Will and Testament* (LWT) pada topik ini dengan isi `{"conn_state": "OFFLINE"}` dan `retained = true`.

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
Satuan yang digunakan secara konsisten adalah meter (`m`), meter per detik (`m/s`), derajat (`deg`), derajat per detik (`dps`), dan putaran per menit (`rpm`).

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

Urutan indeks larik empat roda pada `target_rpm` dan `meas_rpm` ditetapkan secara tetap sebagai `[FL, FR, RL, RR]` (*Front-Left, Front-Right, Rear-Left, Rear-Right*).

#### C. `robot/cmd/route` (Backend -> ESP32)
Field `target_heading_deg` bersifat opsional (`null`). Apabila bernilai `null`, firmware kontrol menjalankan mode bawaan **Tangent-Aligned dengan koreksi lateral `Vy`**.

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

Catatan untuk impor koordinat geografis (`lat, lon`): sebelum mengirim `robot/cmd/route` ke ESP32, Backend dapat mengonversi `lat, lon` menggunakan titik referensi `(origin_lat, origin_lon)` menjadi `(east_m, north_m)` sehingga ESP32 selalu menerima format koordinat lokal `LOCAL_EN` yang seragam.

#### D. `robot/cmd/mission` (Backend -> ESP32)

```json
{
  "cmd_id": "cmd-20261115-002",
  "action": "START",
  "experiment_id": "exp-20261115-01"
}
```

Nilai `action` yang valid adalah `SET_HOME`, `START`, `PAUSE`, `RESUME`, `STOP`, `ESTOP`, dan `RESET`.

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

### 4.3 State Machine Misi dan Aturan Keselamatan Komunikasi

| State | Arti Operasional | Transisi Diizinkan |
| :--- | :--- | :--- |
| `IDLE` | Robot siap, motor nonaktif, belum ada rute dimuat. | -> `ROUTE_LOADED` (unggah rute valid), -> `FAULT`, -> `ESTOP` |
| `ROUTE_LOADED` | Rute valid tersimpan di memori ESP32, menunggu `START`. | -> `RUNNING` (perintah `START` lolos prasyarat), -> `IDLE`, -> `ESTOP` |
| `RUNNING` | Robot mengeksekusi *continuous path following* secara otonom. | -> `PAUSED`, -> `PAUSED_COMMS_LOSS`, -> `COMPLETED`, -> `STOPPED`, -> `ESTOP`, -> `FAULT` |
| `PAUSED` | Misi dijeda oleh operator, motor dihentikan aman, indeks rute dipertahankan. | -> `RUNNING` (`RESUME`), -> `STOPPED` (`STOP`), -> `ESTOP` |
| `PAUSED_COMMS_LOSS` | Motor dihentikan otomatis karena koneksi atau *heartbeat* hilang > 3 detik saat `RUNNING`. | -> `RUNNING` (`RESUME` setelah koneksi pulih), -> `STOPPED`, -> `ESTOP` |
| `COMPLETED` | Seluruh *waypoint* rute selesai dicapai, motor berhenti aman. | -> `ROUTE_LOADED` (unggah rute baru), -> `IDLE` |
| `STOPPED` | Misi dihentikan operator sebelum selesai, motor nonaktif. | -> `ROUTE_LOADED`, -> `IDLE` |
| `ESTOP` | Henti darurat perangkat keras atau perangkat lunak aktif, driver motor dinonaktifkan. | -> `IDLE` (hanya setelah E-STOP fisik dilepas dan reset eksplisit) |
| `FAULT` | Terjadi kesalahan sensor/aktuator atau *watchdog* kritis. | -> `IDLE` (setelah penyebab gangguan teratasi dan reset) |

**Aturan *Watchdog* yang Mengikat Kedua Sisi:**
1. Backend wajib mengirim `robot/heartbeat` setiap 1 detik selama aplikasi berjalan.
2. Apabila ESP32 tidak menerima paket *heartbeat* maupun koneksi broker selama lebih dari **3 detik** saat berada di state `RUNNING`, ESP32 wajib menghentikan seluruh motor, menonaktifkan driver, dan berpindah ke `PAUSED_COMMS_LOSS`.
3. Apabila mode uji gerak manual diaktifkan untuk keperluan kalibrasi, ESP32 menerapkan *command watchdog* **500 ms** agar perintah kecepatan manual tidak pernah tertinggal aktif jika jaringan terputus.

---

## 5. Spesifikasi Teknis Backend, API, dan Penyimpanan Data

### 5.1 Stack Teknologi yang Disepakati
1. **MQTT Broker:** Eclipse Mosquitto (berjalan lokal di laptop pada port 1883).
2. **Backend Server:** Python 3.11+ dengan kerangka kerja **FastAPI**, klien MQTT asinkron (`aiomqtt` atau `paho-mqtt` dengan antrean *thread-safe*), dan validasi skema menggunakan **Pydantic**.
3. **Penyimpanan Data:** **SQLite** untuk metadata rute dan sesi pengujian, ditambah penulisan langsung berkas deret waktu **CSV** dan **Parquet** per eksperimen untuk kebutuhan analisis dan dataset masa depan.
4. **Frontend Dashboard:** **React + Vite + TypeScript**, dibangun menjadi berkas statis (`dist/`) dan disajikan langsung oleh FastAPI (`StaticFiles`) pada port yang sama (`8000`) sehingga operator cukup menjalankan satu proses server backend di lapangan.

### 5.2 Daftar Endpoint HTTP REST API
1. `GET /api/health` -> Mengembalikan status server FastAPI, status koneksi ke Mosquitto Broker, dan status terakhir robot (`ONLINE`/`OFFLINE`).
2. `GET /api/routes` dan `POST /api/routes` -> Membaca daftar rute dan menyimpan rute baru (dari editor kanvas, preset, atau import CSV/JSON).
3. `DELETE /api/routes/{route_id}` -> Menghapus rute tersimpan.
4. `POST /api/missions/upload-route` -> Mengonversi koordinat rute (jika perlu) dan mem-*publish* rute terpilih ke topik MQTT `robot/cmd/route` serta menunggu `robot/ack` dengan batas waktu 3 detik.
5. `POST /api/missions/command` -> Menerima `{ "action": "SET_HOME|START|PAUSE|RESUME|STOP|ESTOP|RESET" }`, mem-*publish* ke `robot/cmd/mission`, membuka atau menutup sesi logging di Backend sesuai aksi, dan mengembalikan status `robot/ack`.
6. `GET /api/experiments` -> Mengembalikan daftar seluruh sesi eksperimen beserta ringkasan metrik pasca-misi.
7. `GET /api/experiments/{exp_id}/telemetry` -> Mengambil sampel data lintasan untuk keperluan *replay* atau peninjauan ulang di Dashboard Laptop.
8. `GET /api/experiments/{exp_id}/export?format=csv|parquet` -> Mengunduh berkas dataset mentah satu sesi pengujian.

### 5.3 Kontrak WebSocket (`/ws/live`)
Backend membuka satu endpoint WebSocket `ws://<laptop-ip>:8000/ws/live` untuk melayani browser Laptop dan Smartphone secara bersamaan. Setiap pesan berformat JSON dengan tipe amplop seragam:
- `type: "telemetry"` -> Meneruskan paket `robot/telemetry` terbaru disertai `server_ts_unix_ms` dan posisi GPS mentah terkonversi `(raw_gps_east_m, raw_gps_north_m)` apabila `origin_lat`/`origin_lon` tersedia.
- `type: "status"` -> Meneruskan perubahan `robot/status` (termasuk status LWT `OFFLINE` saat robot hilang kontak).
- `type: "ack"` -> Meneruskan balasan `robot/ack` ke UI agar operator menerima umpan balik instan jika perintah ditolak ESP32.
- Pesan masuk dari browser `type: "manual"` dengan `data: {vx, vy, wz}` -> Backend mem-*publish* ke `robot/cmd/manual` (QoS 0) dengan `cmd_id` yang dibangkitkan Backend. Backend menolak pesan di luar rentang `-1..1` dan tidak mem-*publish* saat tidak ada koneksi ke broker.

### 5.4 Skema Penyimpanan dan Metrik Evaluasi Pasca-Misi
1. **Tabel SQLite `routes`:** `id`, `name`, `coord_frame`, `waypoints_json`, `created_at`.
2. **Tabel SQLite `experiments`:** `id`, `route_id`, `started_at`, `ended_at`, `final_state`, `csv_path`, `parquet_path`, `sample_count`, `rmse_cte_m`, `max_cte_m`, `mean_heading_err_deg`, `mean_speed_mps`, `duration_s`.
3. **Kolom Berkas CSV/Parquet:** Mencatat seluruh field `robot/telemetry` ditambah `server_ts_unix_ms`, `raw_gps_east_m`, dan `raw_gps_north_m` per baris (laju pencatatan mengikuti aliran masuk 10 Hz).
4. **Perhitungan Metrik Evaluasi:** Saat misi selesai (`COMPLETED`, `STOPPED`, atau `ESTOP`), Backend menghitung metrik dari data terekam menggunakan Python (`pandas` atau `numpy`):
   - *Cross-track error* RMSE dan nilai maksimum (dalam meter).
   - Rata-rata kesalahan orientasi (*heading error* dalam derajat) antara arah lintasan target dan `heading_deg`.
   - Kesalahan pelacakan kecepatan tubuh (`target_vx` terhadap `meas_vx` dan `target_vy` terhadap `meas_vy`).
   - Rata-rata serta penyimpangan pelacakan RPM empat roda dan total durasi misi (dalam detik).

---

## 6. Kebutuhan Non-Fungsional dan Penanganan Keadaan UI

1. **Ketahanan Offline:** Seluruh paket font, ikon antarmuka, pustaka grafik, dan kode aplikasi React harus dibundel secara lokal dalam hasil *build* tanpa memanggil URL CDN eksternal.
2. **Kelengkapan Keadaan Antarmuka:** Setiap panel data pada Dashboard wajib memiliki tiga keadaan yang teruji: *empty state* (belum ada rute atau belum ada data eksperimen), *loading state* (menunggu respons `robot/ack` atau proses ekspor), dan *error state* (Mosquitto mati, WebSocket terputus, atau ESP32 LWT `OFFLINE`).
3. **Perlindungan Aksi Kritis:** Tombol `ESTOP` harus dapat diakses langsung dari tampilan *smartphone* maupun laptop dalam satu ketukan, sementara perintah penghapusan dataset atau penggantian rute saat robot `RUNNING` harus diblokir di UI dan Backend.

---

## 7. Kriteria Penerimaan dan Rencana Pengujian

Pengujian subsistem Backend IoT dan Dashboard dirancang agar dapat diverifikasi secara mandiri menggunakan **Skrip Simulator ESP32 (Python MQTT)** sebelum pengujian bersama perangkat keras robot di lapangan.

1. **Uji Kontrak MQTT dan LWT:** Simulator mengirim telemetri 10 Hz dan memutus koneksi TCP secara paksa. Backend wajib mendeteksi status `OFFLINE` melalui LWT dalam kurang dari 5 detik dan menampilkannya di Dashboard Laptop serta *Smartphone*.
2. **Uji Alur Rute dan Perintah Misi:** Operator membuat rute persegi 10x10 m di Kanvas 2D Laptop, mengunggah rute dari *Smartphone*, menekan `START`, `PAUSE`, `RESUME`, dan `STOP`. Setiap aksi menghasilkan HTTP status `200`, pesan MQTT terkirim dengan QoS 1, dan status balasan `robot/ack` muncul di UI.
3. **Uji Pencatatan Dataset dan Metrik:** Sesi simulasi berdurasi minimal 30 detik (sekitar 300 baris pada 10 Hz) menghasilkan berkas CSV dan Parquet yang dapat diunduh tanpa kolom korup, serta nilai metrik RMSE *cross-track error* dan durasi misi tersimpan di SQLite.
4. **Uji Penanganan Nilai `null`:** Simulator mengirim `battery_v: null` dan `motor_current_a: null` secara terus-menerus. Backend dan Dashboard berjalan tanpa *exception* maupun gangguan grafik.
5. **Uji Responsivitas *Smartphone* dan Ketahanan Offline:** Dashboard dibuka pada layar *smartphone* (lebar 360-430 px) dengan akses internet dimatikan. Seluruh kontrol misi berfungsi penuh, tidak ada guliran horizontal, dan Kanvas 2D East-North tetap memplot jejak posisi *fused* maupun posisi GPS mentah dengan benar.
