import { useCallback, useEffect, useRef, useState } from "react";
import type {
  HealthResponse,
  RobotAck,
  RobotStatus,
  RobotTelemetry,
  WsEnvelope,
} from "../types/telemetry";
import { api } from "../services/api";

const MAX_BUFFER_POINTS = 600; // 60 seconds @ 10 Hz
const MAX_TRAIL_POINTS = 2400; // 4 minutes of 2D path trail

export interface TrailPoint {
  east: number;
  north: number;
  rawEast: number | null;
  rawNorth: number | null;
}

export interface LiveTelemetryStore {
  /** Imperative ring buffer for 10 Hz uPlot charts */
  times: number[];
  targetSpeed: number[];
  measSpeed: number[];
  measVx: number[];
  measVy: number[];
  rpmFL: number[];
  rpmFR: number[];
  rpmRL: number[];
  rpmRR: number[];
  cte: number[];
  /** Imperative trail buffer for 2D East-North Canvas */
  trail: TrailPoint[];
  latest: RobotTelemetry | null;
  packetCount: number;
  version: number;
}

export type TelemetryListener = (store: LiveTelemetryStore) => void;

function createEmptyStore(): LiveTelemetryStore {
  return {
    times: [],
    targetSpeed: [],
    measSpeed: [],
    measVx: [],
    measVy: [],
    rpmFL: [],
    rpmFR: [],
    rpmRL: [],
    rpmRR: [],
    cte: [],
    trail: [],
    latest: null,
    packetCount: 0,
    version: 0,
  };
}

const DEFAULT_STATUS: RobotStatus = {
  conn_state: "OFFLINE",
  mission_state: null,
  active_route_id: null,
  gps_fix_type: null,
  gps_sats: null,
  gps_hdop: null,
  cmps12_ready: null,
  origin_set: null,
  origin_lat: null,
  origin_lon: null,
  fault_code: null,
  ts_ms: null,
};

export interface UseLiveSocketResult {
  wsConnected: boolean;
  brokerConnected: boolean;
  wsClients: number;
  isRecording: boolean;
  robotStatus: RobotStatus;
  displayTelemetry: RobotTelemetry | null;
  lastAck: RobotAck | null;
  storeRef: React.MutableRefObject<LiveTelemetryStore>;
  subscribeTelemetry: (listener: TelemetryListener) => () => void;
  clearTrail: () => void;
  reconnect: () => void;
  refreshHealth: () => Promise<void>;
  setRecordingHint: (recording: boolean) => void;
  sendWsManual: (vx: number, vy: number, wz: number) => boolean;
}

export function useLiveSocket(onAck?: (ack: RobotAck) => void): UseLiveSocketResult {
  const [wsConnected, setWsConnected] = useState(false);
  const [brokerConnected, setBrokerConnected] = useState(false);
  const [wsClients, setWsClients] = useState(1);
  const [isRecording, setIsRecording] = useState(false);
  const [robotStatus, setRobotStatus] = useState<RobotStatus>(DEFAULT_STATUS);
  const [displayTelemetry, setDisplayTelemetry] = useState<RobotTelemetry | null>(null);
  const [lastAck, setLastAck] = useState<RobotAck | null>(null);

  const storeRef = useRef<LiveTelemetryStore>(createEmptyStore());
  const listenersRef = useRef<Set<TelemetryListener>>(new Set());
  const wsRef = useRef<WebSocket | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const retryCountRef = useRef(0);
  const lastUiSyncRef = useRef(0);
  const onAckRef = useRef(onAck);
  onAckRef.current = onAck;

  const subscribeTelemetry = useCallback((listener: TelemetryListener) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const clearTrail = useCallback(() => {
    const s = storeRef.current;
    s.trail.length = 0;
    s.version += 1;
    listenersRef.current.forEach((fn) => fn(s));
  }, []);

  const refreshHealth = useCallback(async () => {
    try {
      const h: HealthResponse = await api.getHealth();
      setBrokerConnected(h.broker_connected);
      setWsClients(h.ws_clients);
      setIsRecording(h.is_recording);
      if (h.robot_status) {
        setRobotStatus(h.robot_status);
      }
    } catch {
      setBrokerConnected(false);
    }
  }, []);

  const pushTelemetrySample = useCallback((t: RobotTelemetry) => {
    const s = storeRef.current;
    const nowSec = (t.server_ts_unix_ms ?? Date.now()) / 1000;
    const tSpeed = Math.hypot(t.target_vx ?? 0, t.target_vy ?? 0);
    const mSpeed = Math.hypot(t.meas_vx ?? 0, t.meas_vy ?? 0);
    const rpm = t.meas_rpm ?? [0, 0, 0, 0];

    s.times.push(nowSec);
    s.targetSpeed.push(tSpeed);
    s.measSpeed.push(mSpeed);
    s.measVx.push(t.meas_vx ?? 0);
    s.measVy.push(t.meas_vy ?? 0);
    s.rpmFL.push(rpm[0] ?? 0);
    s.rpmFR.push(rpm[1] ?? 0);
    s.rpmRL.push(rpm[2] ?? 0);
    s.rpmRR.push(rpm[3] ?? 0);
    s.cte.push(t.cross_track_error_m ?? 0);

    if (s.times.length > MAX_BUFFER_POINTS) {
      s.times.shift();
      s.targetSpeed.shift();
      s.measSpeed.shift();
      s.measVx.shift();
      s.measVy.shift();
      s.rpmFL.shift();
      s.rpmFR.shift();
      s.rpmRL.shift();
      s.rpmRR.shift();
      s.cte.shift();
    }

    if (t.east_m !== null && t.north_m !== null) {
      s.trail.push({
        east: t.east_m,
        north: t.north_m,
        rawEast: t.raw_gps_east_m ?? null,
        rawNorth: t.raw_gps_north_m ?? null,
      });
      if (s.trail.length > MAX_TRAIL_POINTS) {
        s.trail.shift();
      }
    }

    s.latest = t;
    s.packetCount += 1;
    s.version += 1;

    // Notify imperative canvas & chart subscribers immediately (zero React overhead)
    listenersRef.current.forEach((fn) => fn(s));

    // Throttle React state updates to ~4 Hz so numbers stay calm & readable
    const nowMs = performance.now();
    if (nowMs - lastUiSyncRef.current >= 220) {
      lastUiSyncRef.current = nowMs;
      setDisplayTelemetry(t);
    }
  }, []);

  const connect = useCallback(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }

    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore close errors
      }
      wsRef.current = null;
    }

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${window.location.host}/ws/live`;

    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      setWsConnected(false);
      return;
    }

    wsRef.current = ws;

    ws.onopen = () => {
      retryCountRef.current = 0;
      setWsConnected(true);
      void refreshHealth();
    };

    ws.onmessage = (event) => {
      try {
        const env = JSON.parse(event.data as string) as WsEnvelope;
        if (env.type === "status") {
          setRobotStatus(env.data);
          // Sync recording status on terminal state transitions
          if (
            env.data.mission_state === "COMPLETED" ||
            env.data.mission_state === "STOPPED" ||
            env.data.mission_state === "FAULT"
          ) {
            setIsRecording(false);
          }
        } else if (env.type === "telemetry") {
          pushTelemetrySample(env.data);
        } else if (env.type === "ack") {
          setLastAck(env.data);
          onAckRef.current?.(env.data);
        }
      } catch {
        // Ignore malformed frame safely
      }
    };

    ws.onclose = () => {
      setWsConnected(false);
      const delayMs = Math.min(5000, 800 * Math.pow(1.4, retryCountRef.current));
      retryCountRef.current += 1;
      retryTimerRef.current = window.setTimeout(() => {
        connect();
      }, delayMs);
    };

    ws.onerror = () => {
      ws.close();
    };
  }, [pushTelemetrySample, refreshHealth]);

  useEffect(() => {
    void refreshHealth();
    connect();
    const healthPoll = window.setInterval(() => {
      void refreshHealth();
    }, 5000);

    return () => {
      window.clearInterval(healthPoll);
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
      }
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
      }
    };
  }, [connect, refreshHealth]);

  const reconnect = useCallback(() => {
    retryCountRef.current = 0;
    connect();
    void refreshHealth();
  }, [connect, refreshHealth]);

  const sendWsManual = useCallback((vx: number, vy: number, wz: number): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify({ type: "manual", vx, vy, wz }));
      return true;
    } catch {
      return false;
    }
  }, []);

  return {
    wsConnected,
    brokerConnected,
    wsClients,
    isRecording,
    robotStatus,
    displayTelemetry,
    lastAck,
    storeRef,
    subscribeTelemetry,
    clearTrail,
    reconnect,
    refreshHealth,
    setRecordingHint: setIsRecording,
    sendWsManual,
  };
}
