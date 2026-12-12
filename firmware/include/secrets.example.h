#pragma once

// Salin file ini menjadi include/secrets.h lalu isi sesuai jaringan lapangan.
// secrets.h sudah di-gitignore; jangan commit kredensial asli.

constexpr const char *WIFI_SSID = "isi-ssid-hotspot";
constexpr const char *WIFI_PASSWORD = "isi-password";

// Alamat IP laptop yang menjalankan Mosquitto (lihat PRD Backend 2.3).
constexpr const char *MQTT_BROKER_HOST = "192.168.43.100";
constexpr int MQTT_BROKER_PORT = 1883;

// Kosongkan jika broker tanpa autentikasi.
constexpr const char *MQTT_USERNAME = "";
constexpr const char *MQTT_PASSWORD = "";
