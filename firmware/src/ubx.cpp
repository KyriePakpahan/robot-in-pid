#include "ubx.h"
#include <string.h>

size_t ubxBuild(uint8_t cls, uint8_t id, const uint8_t *payload, uint16_t len, uint8_t *out) {
  out[0] = 0xB5;
  out[1] = 0x62;
  out[2] = cls;
  out[3] = id;
  out[4] = len & 0xFF;
  out[5] = len >> 8;
  if (len) memcpy(out + 6, payload, len);
  uint8_t a = 0, b = 0;      // checksum Fletcher-8 atas class..payload
  for (size_t i = 2; i < 6u + len; i++) {
    a += out[i];
    b += a;
  }
  out[6 + len] = a;
  out[7 + len] = b;
  return 8u + len;
}

size_t ubxCfgRate(uint16_t ms, uint8_t *out) {
  const uint8_t p[6] = {(uint8_t)(ms & 0xFF), (uint8_t)(ms >> 8), 0x01, 0x00, 0x01, 0x00};
  return ubxBuild(UBX_CLS_CFG, UBX_CFG_RATE, p, sizeof(p), out);
}

size_t ubxCfgPrtUart1(uint32_t baud, uint8_t *out) {
  uint8_t p[20] = {};
  p[0] = 0x01;                          // portID UART1
  const uint32_t mode = 0x000008D0;     // 8 bit, tanpa paritas, 1 stop bit
  memcpy(p + 4, &mode, 4);              // ESP32 little-endian
  memcpy(p + 8, &baud, 4);
  p[12] = 0x03; p[13] = 0x00;           // inProtoMask: UBX + NMEA
  p[14] = 0x03; p[15] = 0x00;           // outProtoMask: UBX + NMEA
  return ubxBuild(UBX_CLS_CFG, UBX_CFG_PRT, p, sizeof(p), out);
}

size_t ubxCfgNmeaRate(uint8_t nmeaId, uint8_t rate, uint8_t *out) {
  const uint8_t p[3] = {0xF0, nmeaId, rate};
  return ubxBuild(UBX_CLS_CFG, UBX_CFG_MSG, p, sizeof(p), out);
}
