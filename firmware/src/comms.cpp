#include "comms.h"
#include <Arduino.h>
#include <ArduinoJson.h>
#include <WiFi.h>
#include <mqtt_client.h>
#include "bus.h"
#include "config.h"
#include "secrets.h"

static esp_mqtt_client_handle_t client;
static uint32_t telemetrySeq = 0;
static uint32_t publishedStatusVersion = 0;
static bool statusDirty = true;

// ---------- Publikasi ----------

static void publish(const char *topic, const JsonDocument &doc, int qos, bool retain) {
  char buf[1024];
  size_t n = serializeJson(doc, buf, sizeof(buf));
  esp_mqtt_client_publish(client, topic, buf, (int)n, qos, retain);
}

static void setNullable(JsonDocument &d, const char *key, const char *value) {
  if (value && value[0]) d[key] = value; else d[key] = nullptr;
}

static void publishStatus(const Snapshot &s) {
  JsonDocument d;
  d["conn_state"] = "ONLINE";
  d["mission_state"] = missionStateName(s.state);
  setNullable(d, "active_route_id", s.routeLoaded ? s.routeId : nullptr);
  d["gps_fix_type"] = s.gpsFix;
  d["gps_sats"] = s.gpsSats;
  if (s.gpsPosValid) d["gps_hdop"] = s.gpsHdop; else d["gps_hdop"] = nullptr;
  d["cmps12_ready"] = s.cmpsReady;
  d["origin_set"] = s.originSet;
  if (s.originSet) { d["origin_lat"] = s.originLat; d["origin_lon"] = s.originLon; }
  else { d["origin_lat"] = nullptr; d["origin_lon"] = nullptr; }
  d["gps_mode"] = s.gpsMode;
  setNullable(d, "fault_code", s.faultCode);
  d["manual_active"] = s.manualActive;
  d["ts_ms"] = millis();
  publish(cfg::TOPIC_STATUS, d, 1, true);
}

static void publishTelemetry(const Snapshot &s) {
  JsonDocument d;
  d["ts_ms"] = millis();
  d["seq"] = telemetrySeq++;
  d["mission_state"] = missionStateName(s.state);
  d["waypoint_id"] = s.waypointId;
  // Tanpa fix, posisi null (bukan angka buatan).
  if (s.gpsPosValid) { d["lat"] = s.lat; d["lon"] = s.lon; d["hdop"] = s.gpsHdop; }
  else { d["lat"] = nullptr; d["lon"] = nullptr; d["hdop"] = nullptr; }
  d["fix_type"] = s.gpsFix;
  d["sats"] = s.gpsSats;
  if (s.poseValid) { d["east_m"] = s.east_m; d["north_m"] = s.north_m; }
  else { d["east_m"] = nullptr; d["north_m"] = nullptr; }
  if (s.cmpsReady) d["heading_deg"] = s.heading_deg; else d["heading_deg"] = nullptr;
  d["yaw_rate_dps"] = s.yawRate_dps;
  d["target_vx"] = s.targetVx;
  d["target_vy"] = s.targetVy;
  d["target_wz"] = s.targetWz;
  if (s.measVelValid) { d["meas_vx"] = s.measVx; d["meas_vy"] = s.measVy; d["meas_wz"] = s.measWz; }
  else { d["meas_vx"] = nullptr; d["meas_vy"] = nullptr; d["meas_wz"] = nullptr; }
  if (s.rpmValid) {
    JsonArray t = d["target_rpm"].to<JsonArray>();
    JsonArray m = d["meas_rpm"].to<JsonArray>();
    for (int i = 0; i < cfg::WHEEL_COUNT; i++) { t.add(s.targetRpm[i]); m.add(s.measRpm[i]); }
  } else {
    d["target_rpm"] = nullptr;
    d["meas_rpm"] = nullptr;
  }
  if (s.cteValid) d["cross_track_error_m"] = s.cte_m; else d["cross_track_error_m"] = nullptr;
  d["battery_v"] = nullptr;
  d["motor_current_a"] = nullptr;
  publish(cfg::TOPIC_TELEMETRY, d, 0, false);
}

static void publishAck(const Ack &a) {
  JsonDocument d;
  d["cmd_id"] = a.cmdId;
  d["accepted"] = a.accepted;
  setNullable(d, "reason", a.reason);
  d["mission_state"] = missionStateName(a.state);
  d["ts_ms"] = a.tsMs;
  publish(cfg::TOPIC_ACK, d, 1, false);
}

// ---------- Parsing perintah masuk ----------

static void rejectNow(const char *cmdId, const char *reason) {
  Ack a = {};
  strncpy(a.cmdId, cmdId ? cmdId : "", sizeof(a.cmdId) - 1);
  a.accepted = false;
  strncpy(a.reason, reason, sizeof(a.reason) - 1);
  a.state = busReadSnapshot().state;
  a.tsMs = millis();
  busPostAck(a);
}

static void copyStr(char *dst, size_t n, const char *src) {
  if (!src) { dst[0] = 0; return; }
  strncpy(dst, src, n - 1);
  dst[n - 1] = 0;
}

static void onMission(const JsonDocument &d) {
  Command c = {};
  c.kind = Command::MISSION;
  copyStr(c.cmdId, sizeof(c.cmdId), d["cmd_id"] | "");
  if (!parseMissionAction(d["action"] | "", c.action)) { rejectNow(c.cmdId, "UNKNOWN_ACTION"); return; }
  if (!busPostCommand(c)) rejectNow(c.cmdId, "BUSY");
}

static void onManual(const JsonDocument &d) {
  Command c = {};
  c.kind = Command::MANUAL;
  copyStr(c.cmdId, sizeof(c.cmdId), d["cmd_id"] | "");
  if (!d["vx"].is<float>() || !d["vy"].is<float>() || !d["wz"].is<float>()) {
    rejectNow(c.cmdId, "BAD_PAYLOAD");
    return;
  }
  c.vx = d["vx"]; c.vy = d["vy"]; c.wz = d["wz"];
  busPostCommand(c);    // paket manual berkala: yang terbuang diganti paket berikutnya
}

static void onRoute(const JsonDocument &d) {
  char cmdId[40];
  copyStr(cmdId, sizeof(cmdId), d["cmd_id"] | "");

  JsonArrayConst wps = d["waypoints"];
  if (strcmp(d["coord_frame"] | "", "LOCAL_EN") != 0 || wps.isNull() || wps.size() < 1 ||
      wps.size() > (size_t)cfg::MAX_WAYPOINTS) {
    rejectNow(cmdId, "ROUTE_INVALID");
    return;
  }
  Route *r = new Route();
  copyStr(r->id, sizeof(r->id), d["route_id"] | "");
  for (JsonObjectConst w : wps) {
    float speed = w["target_speed_mps"] | 0.0f;
    if (!w["wp_id"].is<int>() || !w["east_m"].is<float>() || !w["north_m"].is<float>() || speed <= 0) {
      delete r;
      rejectNow(cmdId, "ROUTE_INVALID");
      return;
    }
    Waypoint &p = r->wp[r->count++];
    p.id = w["wp_id"];
    p.east_m = w["east_m"];
    p.north_m = w["north_m"];
    p.speed_mps = speed;
    p.hasHeading = w["target_heading_deg"].is<float>();
    p.heading_deg = p.hasHeading ? w["target_heading_deg"].as<float>() : 0.0f;
  }
  Command c = {};
  c.kind = Command::ROUTE;
  copyStr(c.cmdId, sizeof(c.cmdId), cmdId);
  c.route = r;
  if (!busPostCommand(c)) { delete r; rejectNow(cmdId, "BUSY"); }
}

static bool topicIs(const esp_mqtt_event_handle_t e, const char *t) {
  return e->topic_len == (int)strlen(t) && strncmp(e->topic, t, e->topic_len) == 0;
}

static void onData(esp_mqtt_event_handle_t e) {
  if (topicIs(e, cfg::TOPIC_HEARTBEAT)) { busMarkHeartbeat(); return; }
  if (e->total_data_len != e->data_len) {      // payload terfragmentasi: melebihi MQTT_BUFFER_BYTES
    if (e->current_data_offset == 0) rejectNow("", "PAYLOAD_TOO_LARGE");
    return;
  }
  JsonDocument d;
  if (deserializeJson(d, e->data, e->data_len)) { rejectNow("", "BAD_JSON"); return; }
  if (topicIs(e, cfg::TOPIC_CMD_MISSION)) onMission(d);
  else if (topicIs(e, cfg::TOPIC_CMD_MANUAL)) onManual(d);
  else if (topicIs(e, cfg::TOPIC_CMD_ROUTE)) onRoute(d);
}

// ---------- MQTT ----------

static void onMqttEvent(void *, esp_event_base_t, int32_t id, void *data) {
  auto e = (esp_mqtt_event_handle_t)data;
  switch ((esp_mqtt_event_id_t)id) {
    case MQTT_EVENT_CONNECTED:
      esp_mqtt_client_subscribe(client, cfg::TOPIC_CMD_ROUTE, 1);
      esp_mqtt_client_subscribe(client, cfg::TOPIC_CMD_MISSION, 1);
      esp_mqtt_client_subscribe(client, cfg::TOPIC_CMD_MANUAL, 0);
      esp_mqtt_client_subscribe(client, cfg::TOPIC_HEARTBEAT, 0);
      busSetLinkUp(true);
      statusDirty = true;      // status ONLINE (retained) segera dipublikasikan ulang
      Serial.println("MQTT connected");
      break;
    case MQTT_EVENT_DISCONNECTED:
      busSetLinkUp(false);
      Serial.println("MQTT disconnected");
      break;
    case MQTT_EVENT_DATA:
      onData(e);
      break;
    default:
      break;
  }
}

static void startMqtt() {
  static char uri[64];
  snprintf(uri, sizeof(uri), "mqtt://%s:%d", MQTT_BROKER_HOST, MQTT_BROKER_PORT);
  static const char willMsg[] = "{\"conn_state\":\"OFFLINE\"}";

  esp_mqtt_client_config_t c = {};
  c.broker.address.uri = uri;
  c.credentials.client_id = cfg::MQTT_CLIENT_ID;
  if (MQTT_USERNAME[0]) {
    c.credentials.username = MQTT_USERNAME;
    c.credentials.authentication.password = MQTT_PASSWORD;
  }
  c.session.keepalive = cfg::MQTT_KEEPALIVE_S;
  c.session.last_will.topic = cfg::TOPIC_STATUS;
  c.session.last_will.msg = willMsg;
  c.session.last_will.msg_len = sizeof(willMsg) - 1;
  c.session.last_will.qos = 1;
  c.session.last_will.retain = true;
  c.network.reconnect_timeout_ms = 2000;
  c.buffer.size = cfg::MQTT_BUFFER_BYTES;
  c.buffer.out_size = 1536;

  client = esp_mqtt_client_init(&c);
  esp_mqtt_client_register_event(client, MQTT_EVENT_ANY, onMqttEvent, nullptr);
  esp_mqtt_client_start(client);
}

// ---------- Task ----------

static void commsTask(void *) {
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);          // latensi rendah untuk perintah manual
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("WiFi connecting\n");
  while (WiFi.status() != WL_CONNECTED) { Serial.print("."); vTaskDelay(pdMS_TO_TICKS(500)); }
  Serial.print(" OK ");
  Serial.println(WiFi.localIP());
  startMqtt();

  uint32_t nextTelemetry = millis();
  uint32_t nextStatus = millis();
  for (;;) {
    uint32_t now = millis();
    if (busLinkUp()) {
      Snapshot s = busReadSnapshot();
      if (statusDirty || s.statusVersion != publishedStatusVersion ||
          (int32_t)(now - nextStatus) >= 0) {
        publishStatus(s);
        publishedStatusVersion = s.statusVersion;
        statusDirty = false;
        nextStatus = now + cfg::STATUS_REFRESH_MS;
      }
      Ack a;
      while (busNextAck(a)) publishAck(a);
      if ((int32_t)(now - nextTelemetry) >= 0) {
        publishTelemetry(s);
        nextTelemetry = now + cfg::TELEMETRY_PERIOD_MS;
      }
    }
    vTaskDelay(pdMS_TO_TICKS(5));
  }
}

void commsBegin() {
  xTaskCreatePinnedToCore(commsTask, "comms", cfg::COMMS_TASK_STACK, nullptr, 1, nullptr,
                          cfg::COMMS_TASK_CORE);
}
