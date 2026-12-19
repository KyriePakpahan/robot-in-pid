# Smart Mecanum Transporter Deployment Guide

This repository contains the software stack and embedded firmware for the Smart Mecanum Transporter, an omnidirectional four-wheel mobile robot controlled by an ESP32 microcontroller. The system operates on a local area network (LAN) without internet access during field runs. A laptop or single-board computer hosts the Message Queuing Telemetry Transport (MQTT) broker, the FastAPI backend, the SQLite database, and the static React dashboard. Operators open the dashboard in a desktop or mobile browser over the same Wi-Fi hotspot.

## System Architecture

The deployment consists of four components connected over a local Wi-Fi network:

```text
[Browser / Mobile UI] <-- HTTP REST + WebSocket (/ws/live) --> [FastAPI Backend :8000]
                                                                      |   |
                                                              SQLite + CSV/Parquet
                                                                      |
                                                                TCP MQTT (:1883)
                                                                      |
                                                          [Eclipse Mosquitto Broker]
                                                                      |
                                                                Wi-Fi STA (:1883)
                                                                      |
                                                               [ESP32 Firmware]
```

1. **Eclipse Mosquitto broker** routes MQTT messages on TCP port `1883` between the backend and the ESP32.
2. **FastAPI backend** bridges MQTT topics to the WebSocket stream (`/ws/live`), enforces mission safety locks, converts geographic routes into local East-North coordinates, records telemetry at 10 Hz into Comma-Separated Values (CSV) and Apache Parquet files, computes tracking metrics, and serves the built frontend on port `8000`.
3. **React dashboard** renders live 2D trajectories, a 10 Hz velocity and wheel-speed chart, a radial speed gauge, a route editor, and mission controls from a local offline bundle (`frontend/dist/`).
4. **ESP32 firmware** executes motor control at 50 Hz on Core 1, reads the CMPS12 compass and NEO-7M Global Positioning System (GPS) module, and handles Wi-Fi and MQTT communication on Core 0.

## Repository Layout

| Path | Purpose |
| :--- | :--- |
| `deploy/mosquitto.conf` | Eclipse Mosquitto configuration binding port `1883` on all interfaces |
| `backend/app/` | FastAPI application, MQTT bridge, SQLite storage, telemetry recorder, and metrics calculator |
| `backend/tests/` | Automated unit and API integration tests (`pytest`) |
| `backend/scripts/stress_test_e2e.py` | End-to-end MQTT, REST, and 20-client WebSocket stress test script |
| `frontend/` | React, Vite, TypeScript, and Tailwind CSS dashboard source and build output (`frontend/dist/`) |
| `firmware/` | PlatformIO project for ESP32 DevKitC-32U (`esp32dev` and `motor_test` environments) |
| `docs/prd/` | Product requirement documents for control navigation and the IoT backend |
| `docs/design/` | Light-theme design specification (`DESIGN.md`) and FigCraft mockup (`dashboard-mockup.figcraft`) |

## Prerequisites

Install the following software on the host machine (Ubuntu/Debian Linux is assumed for package commands):

| Component | Minimum Version | Purpose |
| :--- | :--- | :--- |
| Python | 3.10 or newer (3.12 recommended) | Runs FastAPI, Uvicorn, Pydantic v2, and analytics libraries |
| Node.js and npm | Node 20+ (verified on Node 22.23) | Builds the offline React production bundle |
| Eclipse Mosquitto | 2.0+ | Local MQTT 3.1.1 broker on port `1883` |
| PlatformIO Core or IDE | Latest stable | Compiles and flashes ESP32 firmware (`pioarduino 54.03.20`) |

Install Eclipse Mosquitto and its command-line diagnostic tools on Debian or Ubuntu:

```bash
sudo apt update
sudo apt install -y mosquitto mosquitto-clients
```

## 1. Local Network Setup

All devices must share one local subnet so the ESP32 can reach the broker and operator phones can open the dashboard.

1. Connect the host laptop and the ESP32 to the same Wi-Fi router or mobile hotspot.
2. Find the host laptop IPv4 address on that network:

```bash
hostname -I
```

3. Allow TCP ports `1883` (MQTT) and `8000` (HTTP and WebSocket) through the host firewall if `ufw` is active:

```bash
sudo ufw allow 1883/tcp
sudo ufw allow 8000/tcp
```

Record the host IPv4 address (for example, `192.168.1.50`). You will enter this address into `firmware/include/secrets.h`.

## 2. Deploy the MQTT Broker (Eclipse Mosquitto)

The repository includes a minimal broker configuration in `deploy/mosquitto.conf`:

```conf
listener 1883 0.0.0.0
allow_anonymous true
```

Binding to `0.0.0.0` allows external clients such as the ESP32 to connect over Wi-Fi rather than restricting access to `127.0.0.1`. Use this anonymous configuration only on a private field hotspot or isolated laboratory LAN.

### Option A: Run Mosquitto in the foreground (recommended for field sessions)

Stop the default system daemon if it already occupies port `1883`, then launch Mosquitto with the repository configuration:

```bash
sudo systemctl stop mosquitto
mosquitto -c deploy/mosquitto.conf -v
```

### Option B: Run Mosquitto as a persistent systemd service

Copy the configuration into Mosquitto's system directory and restart the service:

```bash
sudo cp deploy/mosquitto.conf /etc/mosquitto/conf.d/mecanum.conf
sudo systemctl enable --now mosquitto
sudo systemctl restart mosquitto
```

### Verify the broker

Confirm that Mosquitto listens on `0.0.0.0:1883` and relays messages:

```bash
ss -tlnp | grep 1883
mosquitto_sub -h 127.0.0.1 -p 1883 -t "robot/#" -v
```

## 3. Build the Offline Frontend Dashboard

FastAPI serves the compiled static files from `frontend/dist/` automatically at `/`. All fonts (`@fontsource/plus-jakarta-sans`), scripts, and stylesheets are bundled locally so the browser requires zero internet access at runtime.

```bash
cd frontend
npm install
npm run build
```

A successful build writes `frontend/dist/index.html` and `frontend/dist/assets/`. You only need to rerun `npm run build` after modifying files inside `frontend/src/`.

For active frontend development with hot reload, run the Vite development server while the FastAPI backend is running on port `8000`:

```bash
cd frontend
npm run dev
```

The configuration in `frontend/vite.config.ts` proxies `/api` and `/ws` requests from port `5173` to `http://127.0.0.1:8000`.

## 4. Configure and Deploy the FastAPI Backend

### Create the Python virtual environment

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install --upgrade pip
pip install -r requirements.txt
```

### Configure environment variables

The backend loads runtime settings from `backend/.env` through `pydantic-settings` (`backend/app/config.py`). All settings have working defaults, so creating `backend/.env` is optional unless you need to override them.

| Variable | Default | Description |
| :--- | :--- | :--- |
| `APP_HOST` | `0.0.0.0` | Network interface bound by Uvicorn |
| `APP_PORT` | `8000` | HTTP and WebSocket server port |
| `MQTT_BROKER_HOST` | `127.0.0.1` | Hostname or IPv4 address of the Mosquitto broker |
| `MQTT_BROKER_PORT` | `1883` | TCP port of the Mosquitto broker |
| `MQTT_CLIENT_ID` | `mecanum-backend` | Client identifier sent to the MQTT broker |
| `MQTT_USERNAME` | unset | Optional MQTT username if broker authentication is enabled |
| `MQTT_PASSWORD` | unset | Optional MQTT password if broker authentication is enabled |
| `MQTT_RECONNECT_INTERVAL_S` | `2.0` | Delay in seconds between automatic broker reconnect attempts |
| `HEARTBEAT_INTERVAL_S` | `1.0` | Interval in seconds for publishing `robot/heartbeat` |
| `ACK_TIMEOUT_S` | `3.0` | Timeout in seconds when waiting for an acknowledgment (`robot/ack`) |

Do not commit `backend/.env` to version control.

### Start the backend server

Run Uvicorn from the `backend/` directory:

```bash
cd backend
.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000
```

During local code changes, add `--reload` so Uvicorn restarts when Python files change:

```bash
.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

On startup, FastAPI creates `backend/data/mecanum.db` and `backend/data/exports/` automatically, connects to Mosquitto, subscribes to robot topics, starts the 1 Hz heartbeat task, and mounts `frontend/dist/` at `/`.

Open the dashboard at:

- Host machine: `http://localhost:8000`
- Smartphone or tablet on the same Wi-Fi network: `http://<HOST_IP>:8000`

### Check backend health

```bash
curl http://127.0.0.1:8000/api/health
```

A healthy deployment with an online robot returns `"status": "ok"`, `"broker_connected": true`, and `"conn_state": "ONLINE"`.

## 5. Configure and Flash the ESP32 Firmware

The firmware targets the ESP32 DevKitC-32U and locks the PlatformIO platform to `pioarduino 54.03.20` (Arduino-ESP32 3.2.0 and ESP-IDF 5.4.1).

1. Create the local credentials header from the template:

```bash
cd firmware
cp include/secrets.example.h include/secrets.h
```

2. Edit `firmware/include/secrets.h` and set `WIFI_SSID`, `WIFI_PASSWORD`, and `MQTT_BROKER_HOST` to the host laptop IPv4 address from Step 1. The file `secrets.h` is ignored by Git.
3. Review hardware pin definitions and limits in `firmware/include/config.h` (for example, `I2C_SCL` and `PWM_LIMIT`, which defaults to `150` out of `255`).
4. Compile, flash, and monitor serial output over USB:

```bash
cd firmware
pio run
pio run -t upload
pio device monitor -b 115200
```

To verify motor direction without Wi-Fi, MQTT, or GPS (keep all four wheels lifted off the ground):

```bash
pio run -e motor_test -t upload
```

Flash the primary firmware again afterward with `pio run -e esp32dev -t upload`. See `firmware/README.md` for detailed hardware wiring and encoder calibration notes.

## 6. Verification and Stress Testing

### Unit and API tests

Run the backend test suite covering route create, read, update, and delete (CRUD) operations, GeoJSON and CSV route parsing, metrics calculation, recorder CSV and Parquet export, and running-state safety locks:

```bash
cd backend
.venv/bin/pytest -v
```

### End-to-end connection and 50 Hz stress test

While FastAPI is running on `http://127.0.0.1:8000`, execute the end-to-end verification script:

```bash
cd backend
.venv/bin/python scripts/stress_test_e2e.py --ws-clients 20 --burst-packets 500 --burst-hz 50
```

If no broker is listening on port `1883`, the script starts an isolated local MQTT 3.1.1 broker automatically for the test run. If Mosquitto is already running on `1883`, the script uses it directly.

Measured baseline on this repository (500 packets at 50 Hz, 20 concurrent `/ws/live` clients, and 100 concurrent REST requests):

| Metric | Measured Value |
| :--- | :--- |
| Telemetry fan-out delivery | 10,000 / 10,000 messages (100.00%) |
| End-to-end telemetry latency (MQTT to WebSocket) | P50: 5.73 ms, P95: 27.53 ms, P99: 29.49 ms |
| Concurrent REST requests (100 calls under 50 Hz stream) | 0 errors, P50: 1.86 ms, P95: 3.10 ms |
| Route upload ACK round-trip | 7.5 ms |
| Recorder output integrity | 500 / 500 rows written to SQLite, CSV, and Parquet |

## Protocol and API Reference

### MQTT Topics

All MQTT topics use the Quality of Service (QoS) level and retain flag specified below.

| Topic | Direction | QoS | Retain | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `robot/status` | ESP32 -> Backend | 1 | Yes | Online and Last Will and Testament (LWT) offline state, mission state, GPS fix, CMPS12 readiness, and home origin |
| `robot/telemetry` | ESP32 -> Backend | 0 | No | 10 Hz pose, velocity, wheel revolutions per minute (RPM), Cross-Track Error (CTE), and sensor state |
| `robot/cmd/route` | Backend -> ESP32 | 1 | No | Local East-North waypoint upload |
| `robot/cmd/mission` | Backend -> ESP32 | 1 | No | Mission commands (`START`, `PAUSE`, `RESUME`, `STOP`, `RETURN`, `SET_BACK`) |
| `robot/ack` | ESP32 -> Backend | 1 | No | Command acknowledgment (ACK) linked by `cmd_id` |
| `robot/heartbeat` | Backend -> ESP32 | 0 | No | 1 Hz backend watchdog heartbeat |

### Backend HTTP and WebSocket Endpoints

| Endpoint | Method | Purpose |
| :--- | :--- | :--- |
| `/api/health` | `GET` | Broker status, latest robot status, WebSocket client count, and recording state |
| `/api/routes` | `GET`, `POST` | List saved routes or create a `LOCAL_EN` or `GEO_LATLON` route |
| `/api/routes/import` | `POST` | Upload a `.csv`, `.json`, or `.geojson` route file |
| `/api/routes/{route_id}` | `DELETE` | Delete a saved route (blocked with HTTP `409` while robot is `RUNNING`) |
| `/api/missions/upload-route` | `POST` | Convert route to `LOCAL_EN`, publish to `robot/cmd/route`, and wait up to 3 s for ACK |
| `/api/missions/command` | `POST` | Publish mission action, wait for ACK, and synchronize automatic experiment recording |
| `/api/experiments` | `GET` | List recorded runs with summary tracking metrics |
| `/api/experiments/{exp_id}/telemetry` | `GET` | Retrieve recorded telemetry rows for 2D replay |
| `/api/experiments/{exp_id}/export` | `GET` | Download run data as `format=csv` or `format=parquet` |
| `/api/recording/start`, `/api/recording/stop` | `POST` | Start or stop manual telemetry recording |
| `/api/experiments/{exp_id}` | `DELETE` | Remove SQLite metadata and exported CSV/Parquet files (blocked with HTTP `409` while active) |
| `/ws/live` | `WebSocket` | Streams JSON envelopes (`type` set to `status`, `telemetry`, or `ack`) to all connected clients |

## Pre-Run Field Safety Checklist

Complete these checks before commanding autonomous or manual motion on physical hardware:

1. Lift all four wheels off the ground during initial power-on and verify that no wheel rotates at boot.
2. Confirm `"broker_connected": true` and `"conn_state": "ONLINE"` on `/api/health` and in the dashboard status pill.
3. For outdoor GPS navigation, wait until the GPS module acquires a 3D fix (`gps_fix_type >= 2`) and the compass reports `cmps12_ready: true`.
4. Confirm that the red `STOP` button in the dashboard sends a command without a confirmation dialog and stops the robot immediately.

## Troubleshooting

| Symptom | Cause and Resolution |
| :--- | :--- |
| `broker_connected: false` in `/api/health` | Confirm Mosquitto is running (`ss -tlnp \| grep 1883`) and verify that `MQTT_BROKER_HOST` and `MQTT_BROKER_PORT` in `backend/.env` match the broker address. |
| ESP32 fails to connect to Mosquitto | Confirm the host firewall allows TCP port `1883`, the broker binds `0.0.0.0` instead of `127.0.0.1`, and `MQTT_BROKER_HOST` in `firmware/include/secrets.h` matches the current laptop IPv4 address. |
| Dashboard shows `Online \| Waiting for GPS` | Expected indoors when the NEO-7M receiver has no satellite lock (`gps_fix_type: 0`). Move to an open outdoor area and wait 1 to 2 minutes for a cold-start fix. Local East-North routes (`LOCAL_EN`) can be uploaded without a GPS fix; geographic routes (`GEO_LATLON`) require a saved home origin (`origin_set: true`). |
| HTTP `409` on route upload or deletion | The backend blocks route and experiment modifications while `mission_state` is `RUNNING`. Stop the mission first, then retry. |
| HTTP `504` on route upload or mission command | The backend published the command to Mosquitto but did not receive a matching `robot/ack` within `ACK_TIMEOUT_S` (3 s). Inspect live MQTT traffic with `mosquitto_sub -h 127.0.0.1 -t "robot/#" -v` and check the ESP32 serial monitor. |
| Browser loads an outdated UI after rebuilding `frontend/` | Perform a hard refresh (`Ctrl+Shift+R`) after `npm run build` so the browser fetches the newly hashed JavaScript bundle from `frontend/dist/assets/`. |
