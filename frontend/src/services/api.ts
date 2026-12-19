import type {
  ExperimentRecord,
  ExperimentTelemetryResponse,
  HealthResponse,
  LocalWaypoint,
  MissionAction,
  PathRecordMode,
  PathRecordResult,
  PathRecorderStatus,
  PhoneGpsIngestResponse,
  PhoneGpsPayload,
  PhoneGpsStatus,
  RobotAck,
  RouteCreatePayload,
  RouteRecord,
  StaticCaptureResult,
} from "../types/telemetry";

export type ApiErrorKind = "locked" | "origin" | "offline" | "timeout" | "validation" | "not_found" | "unknown";

export class FriendlyApiError extends Error {
  readonly status: number;
  readonly kind: ApiErrorKind;
  readonly userMessage: string;

  constructor(status: number, kind: ApiErrorKind, userMessage: string) {
    super(userMessage);
    this.status = status;
    this.kind = kind;
    this.userMessage = userMessage;
  }
}

/**
 * Translate backend HTTP status & detail into plain everyday English
 * with zero protocol or backend jargon.
 */
function toFriendlyError(status: number, rawDetail: string): FriendlyApiError {
  const d = rawDetail.toLowerCase();

  if (status === 409) {
    if (d.includes("recording is already active")) {
      return new FriendlyApiError(status, "locked", "Recording already active");
    }
    if (d.includes("no active recording")) {
      return new FriendlyApiError(status, "locked", "No active recording");
    }
    return new FriendlyApiError(status, "locked", "Locked | Stop robot first");
  }

  if (status === 400) {
    if (d.includes("origin")) {
      return new FriendlyApiError(status, "origin", "Set home point before using a GPS path");
    }
    if (d.includes("no gps") || d.includes("capture window") || d.includes("no position samples")) {
      return new FriendlyApiError(status, "validation", "Waiting for GPS signal | Try outdoors");
    }
    if (d.includes("static recording session")) {
      return new FriendlyApiError(status, "validation", "Press Start before capturing a point");
    }
    if (d.includes("already in progress")) {
      return new FriendlyApiError(status, "validation", "Capture already running");
    }
    if (d.includes("no continuous trail")) {
      return new FriendlyApiError(status, "validation", "No recorded samples to simplify");
    }
    return new FriendlyApiError(status, "validation", "Invalid file | Check route columns");
  }

  if (status === 503) {
    return new FriendlyApiError(status, "offline", "Robot offline | Check connection");
  }

  if (status === 504) {
    return new FriendlyApiError(status, "timeout", "Robot did not reply | Try again");
  }

  if (status === 404) {
    return new FriendlyApiError(status, "not_found", "Item not found");
  }

  return new FriendlyApiError(status, "unknown", "Action failed | Try again");
}

export function friendlyAckReason(reason: string | null | undefined): string {
  if (!reason) return "Command declined | Check robot state";
  const r = reason.toLowerCase();
  if (r.includes("gps_hdop_high")) return "GPS accuracy low | Wait for stronger signal";
  if (r.includes("gps_unstable")) return "GPS signal unstable | Hold robot still";
  if (r.includes("gps") || r.includes("fix")) return "Waiting for GPS signal | Try outdoors";
  if (r.includes("cmps12")) return "Compass not ready | Check sensor";
  if (r.includes("nav_not_available")) return "Auto drive not enabled in firmware";
  if (r.includes("origin")) return "Set home point first";
  if (r.includes("no_route") || r.includes("path") || r.includes("route")) return "Upload a route before starting";
  if (r.includes("comms_lost")) return "Robot link lost | Reconnect first";
  if (r.includes("invalid_state")) return "Action not available right now";
  if (r.includes("running") || r.includes("busy")) return "Locked | Stop robot first";
  if (r.includes("fault")) return "Robot safety check active";
  if (r.includes("unknown_action")) return "Command not supported by firmware";
  return "Command declined | Check robot state";
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new FriendlyApiError(0, "offline", "Cannot reach robot server | Check Wi-Fi");
  }

  if (!res.ok) {
    let detail = "";
    try {
      const body = (await res.json()) as { detail?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      detail = res.statusText;
    }
    throw toFriendlyError(res.status, detail);
  }

  return (await res.json()) as T;
}

export const api = {
  getHealth(): Promise<HealthResponse> {
    return requestJson<HealthResponse>("/api/health");
  },

  listRoutes(): Promise<RouteRecord[]> {
    return requestJson<RouteRecord[]>("/api/routes");
  },

  createRoute(payload: RouteCreatePayload): Promise<RouteRecord> {
    return requestJson<RouteRecord>("/api/routes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  },

  importRoute(file: File, name?: string): Promise<RouteRecord> {
    const form = new FormData();
    form.append("file", file);
    if (name && name.trim().length > 0) {
      form.append("name", name.trim());
    }
    return requestJson<RouteRecord>("/api/routes/import", {
      method: "POST",
      body: form,
    });
  },

  deleteRoute(routeId: string): Promise<{ deleted: boolean; route_id: string }> {
    return requestJson(`/api/routes/${encodeURIComponent(routeId)}`, {
      method: "DELETE",
    });
  },

  uploadRoute(routeId: string): Promise<{ cmd_id: string; ack: RobotAck }> {
    return requestJson("/api/missions/upload-route", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ route_id: routeId }),
    });
  },

  sendMissionCommand(action: MissionAction): Promise<{
    cmd_id: string;
    experiment_id: string | null;
    ack: RobotAck;
  }> {
    return requestJson("/api/missions/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
  },

  sendManualCommand(vx: number, vy: number, wz: number): Promise<{ sent: boolean; cmd_id: string }> {
    return requestJson("/api/missions/manual", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vx, vy, wz }),
    });
  },

  listExperiments(): Promise<ExperimentRecord[]> {
    return requestJson<ExperimentRecord[]>("/api/experiments");
  },

  getExperimentTelemetry(expId: string): Promise<ExperimentTelemetryResponse> {
    return requestJson<ExperimentTelemetryResponse>(
      `/api/experiments/${encodeURIComponent(expId)}/telemetry`
    );
  },

  exportExperimentUrl(expId: string, format: "csv" | "parquet"): string {
    return `/api/experiments/${encodeURIComponent(expId)}/export?format=${format}`;
  },

  startManualRecording(routeId?: string | null): Promise<ExperimentRecord> {
    return requestJson<ExperimentRecord>("/api/recording/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ route_id: routeId ?? null }),
    });
  },

  stopManualRecording(): Promise<{
    experiment_id: string | null;
    sample_count: number;
    metrics: Record<string, number | null>;
  }> {
    return requestJson("/api/recording/stop", {
      method: "POST",
    });
  },

  deleteExperiment(expId: string): Promise<{ deleted: boolean; experiment_id: string }> {
    return requestJson(`/api/experiments/${encodeURIComponent(expId)}`, {
      method: "DELETE",
    });
  },

  getPathRecorderStatus(): Promise<PathRecorderStatus> {
    return requestJson<PathRecorderStatus>("/api/path-recorder/status");
  },

  startPathRecorder(mode: PathRecordMode): Promise<PathRecorderStatus> {
    return requestJson<PathRecorderStatus>("/api/path-recorder/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode }),
    });
  },

  captureStaticPoint(durationSec = 4.0, targetSpeedMps = 0.8): Promise<StaticCaptureResult> {
    return requestJson<StaticCaptureResult>("/api/path-recorder/capture-point", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ duration_s: durationSec, target_speed_mps: targetSpeedMps }),
    });
  },

  acceptStaticPoint(): Promise<{
    accepted: StaticCaptureResult;
    waypoints: LocalWaypoint[];
    point_count: number;
  }> {
    return requestJson("/api/path-recorder/accept-point", {
      method: "POST",
    });
  },

  stopPathRecorder(epsilonM = 1.0, targetSpeedMps = 0.8): Promise<PathRecordResult> {
    return requestJson<PathRecordResult>("/api/path-recorder/stop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ epsilon_m: epsilonM, target_speed_mps: targetSpeedMps }),
    });
  },

  simplifyRecordedPath(epsilonM = 1.0, targetSpeedMps = 0.8): Promise<PathRecordResult> {
    return requestJson<PathRecordResult>("/api/path-recorder/simplify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ epsilon_m: epsilonM, target_speed_mps: targetSpeedMps }),
    });
  },

  sendPhoneGps(payload: PhoneGpsPayload): Promise<PhoneGpsIngestResponse> {
    return requestJson<PhoneGpsIngestResponse>("/api/gps/phone", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  },

  getPhoneGpsStatus(): Promise<PhoneGpsStatus> {
    return requestJson<PhoneGpsStatus>("/api/gps/phone/status");
  },
};
