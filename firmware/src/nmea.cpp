#include "nmea.h"
#include <stdlib.h>
#include <string.h>

static int hexVal(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return -1;
}

static bool checksumOk(const char *line) {
  if (line[0] != '$') return false;
  unsigned char x = 0;
  const char *p = line + 1;
  while (*p && *p != '*') x ^= (unsigned char)*p++;
  if (*p != '*') return false;
  int hi = hexVal(p[1]), lo = hexVal(p[2]);
  return hi >= 0 && lo >= 0 && x == (unsigned char)(hi * 16 + lo);
}

// ddmm.mmmm (atau dddmm.mmmm) + hemisfer -> derajat desimal.
static bool coord(const char *v, const char *hemi, double &deg) {
  if (!v[0] || !hemi[0]) return false;
  double raw = atof(v);
  int d = (int)(raw / 100.0);
  deg = d + (raw - d * 100.0) / 60.0;
  if (hemi[0] == 'S' || hemi[0] == 'W') deg = -deg;
  return true;
}

bool nmeaParse(const char *line, NmeaResult &out) {
  if (!checksumOk(line)) return false;

  char buf[128];
  size_t n = strlen(line);
  if (n >= sizeof(buf)) return false;
  memcpy(buf, line, n + 1);
  char *star = strchr(buf, '*');
  if (star) *star = 0;

  // Pisahkan per koma, termasuk field kosong.
  const char *f[20];
  int nf = 0;
  char *p = buf;
  while (nf < 20) {
    f[nf++] = p;
    char *c = strchr(p, ',');
    if (!c) break;
    *c = 0;
    p = c + 1;
  }
  if (strlen(f[0]) < 6) return false;
  const char *type = f[0] + 3;   // buang "$GP", "$GN", dst.

  if (strncmp(type, "GGA", 3) == 0 && nf >= 9) {
    NmeaResult r;
    r.kind = NmeaResult::GGA;
    r.ggaFix = atoi(f[6]) > 0;
    r.sats = atoi(f[7]);
    r.hdop = f[8][0] ? (float)atof(f[8]) : 99.9f;
    if (r.ggaFix && !(coord(f[2], f[3], r.lat) && coord(f[4], f[5], r.lon))) return false;
    out = r;
    return true;
  }
  if (strncmp(type, "GSA", 3) == 0 && nf >= 3) {
    NmeaResult r;
    r.kind = NmeaResult::GSA;
    r.gsaFixType = atoi(f[2]);
    out = r;
    return true;
  }
  if (strncmp(type, "RMC", 3) == 0 && nf >= 9) {
    NmeaResult r;
    r.kind = NmeaResult::RMC;
    r.rmcValid = (f[2][0] == 'A');
    if (r.rmcValid && f[7][0]) {
      r.speedMps = (float)atof(f[7]) * 0.514444f;   // knot -> m/s
    }
    if (r.rmcValid && f[8][0]) {
      r.hasCog = true;
      r.cogDeg = (float)atof(f[8]);
    }
    out = r;
    return true;
  }
  return false;
}
