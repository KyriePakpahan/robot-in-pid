#pragma once
#include <stddef.h>
#include <stdint.h>

// Pembangun pesan protokol biner u-blox UBX (NEO-7M). Murni logika, dapat diuji di komputer.
// Mengembalikan panjang total pesan (8 + len). `out` minimal 8 + len byte.
size_t ubxBuild(uint8_t cls, uint8_t id, const uint8_t *payload, uint16_t len, uint8_t *out);

constexpr uint8_t UBX_CLS_CFG = 0x06;
constexpr uint8_t UBX_CFG_RATE = 0x08;
constexpr uint8_t UBX_CFG_PRT = 0x00;
constexpr uint8_t UBX_CFG_MSG = 0x01;

// UBX-CFG-RATE: periode pengukuran `ms`, satu solusi per pengukuran, waktu referensi GPS.
size_t ubxCfgRate(uint16_t ms, uint8_t *out);

// UBX-CFG-PRT untuk UART1: 8N1, protokol masuk dan keluar UBX+NMEA, baud `baud`.
size_t ubxCfgPrtUart1(uint32_t baud, uint8_t *out);

// UBX-CFG-MSG: laju keluaran satu pesan NMEA (0xF0, id) pada port saat ini; 0 = mati.
size_t ubxCfgNmeaRate(uint8_t nmeaId, uint8_t rate, uint8_t *out);

// ID pesan NMEA standar untuk ubxCfgNmeaRate.
constexpr uint8_t NMEA_ID_GGA = 0x00, NMEA_ID_GLL = 0x01, NMEA_ID_GSA = 0x02,
                  NMEA_ID_GSV = 0x03, NMEA_ID_RMC = 0x04, NMEA_ID_VTG = 0x05;
