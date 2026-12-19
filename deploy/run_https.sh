#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CERT_DIR="${ROOT_DIR}/deploy/certs"
CERT_FILE="${CERT_DIR}/server.crt"
KEY_FILE="${CERT_DIR}/server.key"
IP_FILE="${CERT_DIR}/last_ip.txt"
PORT="${HTTPS_PORT:-8443}"

# Detect primary LAN / hotspot IP of this laptop
LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
if [[ -z "${LAN_IP}" ]]; then
  LAN_IP="127.0.0.1"
fi

mkdir -p "${CERT_DIR}"

PREV_IP=""
if [[ -f "${IP_FILE}" ]]; then
  PREV_IP="$(cat "${IP_FILE}")"
fi

if [[ ! -f "${CERT_FILE}" || ! -f "${KEY_FILE}" || "${PREV_IP}" != "${LAN_IP}" ]]; then
  echo "[HTTPS] Generating local self-signed certificate for ${LAN_IP} & localhost..."
  SAN="DNS:localhost,IP:127.0.0.1"
  if [[ "${LAN_IP}" != "127.0.0.1" ]]; then
    SAN="${SAN},IP:${LAN_IP}"
  fi
  openssl req -x509 -newkey rsa:2048 -nodes \
    -keyout "${KEY_FILE}" \
    -out "${CERT_FILE}" \
    -days 365 \
    -subj "/CN=smart-mecanum-local" \
    -addext "subjectAltName=${SAN}" >/dev/null 2>&1
  echo "${LAN_IP}" > "${IP_FILE}"
fi

# Stop any existing backend uvicorn instance (e.g. old :8000 or :8443) so only 1 MQTT client runs
OLD_PIDS="$(pgrep -f "uvicorn.*app\.main:app" || true)"
if [[ -n "${OLD_PIDS}" ]]; then
  echo "[HTTPS] Stopping previous backend instance(s): ${OLD_PIDS}"
  kill ${OLD_PIDS} 2>/dev/null || true
  sleep 0.6
  REMAINING="$(pgrep -f "uvicorn.*app\.main:app" || true)"
  if [[ -n "${REMAINING}" ]]; then
    kill -9 ${REMAINING} 2>/dev/null || true
    sleep 0.2
  fi
fi

echo "================================================================"
echo "  Smart Mecanum HTTPS Server (Phone GPS Ready)"
echo "  Laptop Dashboard : https://localhost:${PORT}"
echo "  Phone GPS Only   : https://${LAN_IP}:${PORT}/phone-gps"
echo "  Phone Full UI    : https://${LAN_IP}:${PORT}"
echo "  (On first open in browser, tap Advanced -> Proceed once)"
echo "================================================================"

cd "${ROOT_DIR}/backend"
exec "${ROOT_DIR}/backend/.venv/bin/uvicorn" app.main:app \
  --host 0.0.0.0 \
  --port "${PORT}" \
  --ssl-keyfile "${KEY_FILE}" \
  --ssl-certfile "${CERT_FILE}"
