export type ConnState = "ONLINE" | "OFFLINE";

export type MissionState =
  | "IDLE"
  | "PATH_LOADED"
  | "ROUTE_LOADED"
  | "RUNNING"
  | "COMPLETED"
  | "PAUSED"
  | "PAUSED_COMMS_LOSS"
  | "COMMS_LOST"
  | "STOPPED"
  | "ESTOP"
  | "FAULT";

export type MissionAction =
  | "SET_HOME"
  | "SET_BACK"
  | "START"
  | "PAUSE"
  | "RESUME"
  | "RETURN"
  | "STOP"
  | "ESTOP"
  | "RESET";

export type CoordFrame = "LOCAL_EN" | "GEO_LATLON";

export interface RobotStatus {
  conn_state: ConnState;
  mission_state: MissionState | null;
  active_route_id: string | null;
  gps_fix_type: number | null;
  gps_sats: number | null;
  gps_hdop: number | null;
  cmps12_ready: boolean | null;
  origin_set: boolean | null;
  origin_lat: number | null;
  origin_lon: number | null;
  gps_mode?: string | null;
  wifi_rssi?: number | null;
  fault_code: string | null;
  ts_ms: number | null;
}

export interface RobotTelemetry {
  ts_ms: number;
  seq: number;
  mission_state: MissionState;
  waypoint_id: number;
  lat: number | null;
  lon: number | null;
  fix_type: number | null;
  sats: number | null;
  hdop: number | null;
  east_m: number | null;
  north_m: number | null;
  heading_deg: number | null;
  yaw_rate_dps: number | null;
  target_vx: number | null;
  target_vy: number | null;
  target_wz: number | null;
  meas_vx: number | null;
  meas_vy: number | null;
  meas_wz: number | null;
  target_rpm: [number, number, number, number] | null;
  meas_rpm: [number, number, number, number] | null;
  cross_track_error_m: number | null;
  battery_v: number | null;
  motor_current_a?: number | null;
  server_ts_unix_ms?: number;
  raw_gps_east_m?: number | null;
  raw_gps_north_m?: number | null;
}

export interface RobotAck {
  cmd_id: string;
  accepted: boolean;
  reason: string | null;
  mission_state: MissionState;
  ts_ms: number;
}

export interface LocalWaypoint {
  wp_id: number;
  east_m: number;
  north_m: number;
  target_speed_mps: number;
  target_heading_deg?: number | null;
}

export interface GeoWaypoint {
  wp_id: number;
  lat: number;
  lon: number;
  target_speed_mps: number;
  target_heading_deg?: number | null;
}

export type AnyWaypoint = LocalWaypoint | GeoWaypoint;

export interface RouteRecord {
  id: string;
  name: string;
  coord_frame: CoordFrame;
  waypoints: AnyWaypoint[];
  created_at: string;
}

export interface RouteCreatePayload {
  name: string;
  coord_frame: CoordFrame;
  waypoints: AnyWaypoint[];
}

export interface ExperimentRecord {
  id: string;
  route_id: string | null;
  started_at: string;
  ended_at: string | null;
  final_state: string | null;
  csv_path: string | null;
  parquet_path: string | null;
  sample_count: number;
  rmse_cte_m: number | null;
  max_cte_m: number | null;
  mean_heading_err_deg: number | null;
  mean_speed_mps: number | null;
  duration_s: number | null;
}

export interface TelemetrySampleRow {
  server_ts_unix_ms?: number | null;
  ts_ms?: number | null;
  seq?: number | null;
  mission_state?: string | null;
  waypoint_id?: number | null;
  east_m?: number | null;
  north_m?: number | null;
  raw_gps_east_m?: number | null;
  raw_gps_north_m?: number | null;
  heading_deg?: number | null;
  meas_vx?: number | null;
  meas_vy?: number | null;
  cross_track_error_m?: number | null;
  battery_v?: number | null;
}

export interface ExperimentTelemetryResponse {
  experiment: ExperimentRecord;
  samples: TelemetrySampleRow[];
}

export interface PhoneGpsPayload {
  lat: number;
  lon: number;
  accuracy_m: number;
  speed_mps?: number | null;
  heading_deg?: number | null;
  ts_ms?: number;
}

export interface PhoneGpsStatus {
  active: boolean;
  accuracy_m: number | null;
  hdop: number | null;
  sats: number | null;
  lat: number | null;
  lon: number | null;
  age_ms: number | null;
  fix_count: number;
}

export interface PhoneGpsIngestResponse {
  accepted: boolean;
  forwarded?: boolean;
  reason?: string;
  accuracy_m?: number;
  max_accuracy_m?: number;
  status: PhoneGpsStatus;
}

export interface HealthResponse {
  status: string;
  broker_connected: boolean;
  robot_status: RobotStatus;
  ws_clients: number;
  is_recording: boolean;
  phone_gps?: PhoneGpsStatus;
}

export type WsEnvelope =
  | { type: "status"; data: RobotStatus }
  | { type: "telemetry"; data: RobotTelemetry }
  | { type: "ack"; data: RobotAck };

export type ToastTone = "lime" | "rose" | "periwinkle";

export interface ToastItem {
  id: string;
  tone: ToastTone;
  message: string;
}

export type PathRecordMode = "static" | "continuous";
export type GpsCaptureQuality = "good" | "warn" | "poor";

export interface RawTrailPoint {
  east_m: number;
  north_m: number;
}

export interface StaticCaptureResult {
  wp_id: number;
  east_m: number;
  north_m: number;
  raw_east_m: number;
  raw_north_m: number;
  lat: number | null;
  lon: number | null;
  target_speed_mps: number;
  sample_count: number;
  kept_count: number;
  rejected_count: number;
  stdev_m: number;
  stdev_east_m: number;
  stdev_north_m: number;
  hdop_mean: number | null;
  quality: GpsCaptureQuality;
}

export interface PathRecordStats {
  raw_count: number;
  filtered_count: number;
  rejected_outliers: number;
  simplified_count: number;
  total_length_m: number;
  mean_stdev_m?: number | null;
  mean_hdop: number | null;
  epsilon_m: number | null;
}

export interface PathRecordResult {
  mode: PathRecordMode;
  raw_trail: RawTrailPoint[];
  waypoints: LocalWaypoint[];
  captured_points?: StaticCaptureResult[];
  stats: PathRecordStats;
}

export interface PathRecorderStatus {
  active: boolean;
  mode: PathRecordMode;
  capturing_point: boolean;
  sample_count: number;
  point_count: number;
  pending_point: StaticCaptureResult | null;
  latest_pose: {
    east_m: number;
    north_m: number;
    hdop: number | null;
    sats: number;
    fix_type: number;
  } | null;
}

export type AppView = "monitor" | "routes";
export type ChartTab = "speed" | "wheels" | "drift";
export type MapMode = "local" | "satellite";

export function isLocalWaypoint(wp: AnyWaypoint): wp is LocalWaypoint {
  return "east_m" in wp && "north_m" in wp;
}

export function speedFromVector(vx: number | null | undefined, vy: number | null | undefined): number {
  return Math.hypot(vx ?? 0, vy ?? 0);
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatRunTimestamp(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "Recent";
  const now = new Date();
  const sameDay =
    dt.getFullYear() === now.getFullYear() &&
    dt.getMonth() === now.getMonth() &&
    dt.getDate() === now.getDate();
  const timePart = dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  if (sameDay) return `Today, ${timePart}`;
  const datePart = dt.toLocaleDateString([], { month: "short", day: "numeric" });
  return `${datePart}, ${timePart}`;
}
