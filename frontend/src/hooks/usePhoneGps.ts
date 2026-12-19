import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../services/api";

export interface UsePhoneGpsResult {
  active: boolean;
  supported: boolean;
  secureContext: boolean;
  wakeLockActive: boolean;
  accuracyM: number | null;
  speedMps: number | null;
  lat: number | null;
  lon: number | null;
  fixesSent: number;
  lowAccuracyCount: number;
  forwarded: boolean;
  lastUpdateMs: number | null;
  errorMsg: string | null;
  start: () => void;
  stop: () => void;
  toggle: () => void;
}

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
}

const MIN_SEND_INTERVAL_MS = 800;

export function usePhoneGps(): UsePhoneGpsResult {
  const supported = typeof navigator !== "undefined" && "geolocation" in navigator;
  const secureContext = typeof window !== "undefined" ? window.isSecureContext : true;

  const [active, setActive] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [accuracyM, setAccuracyM] = useState<number | null>(null);
  const [speedMps, setSpeedMps] = useState<number | null>(null);
  const [lat, setLat] = useState<number | null>(null);
  const [lon, setLon] = useState<number | null>(null);
  const [fixesSent, setFixesSent] = useState(0);
  const [lowAccuracyCount, setLowAccuracyCount] = useState(0);
  const [forwarded, setForwarded] = useState(false);
  const [lastUpdateMs, setLastUpdateMs] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const watchIdRef = useRef<number | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const lastSendMsRef = useRef<number>(0);
  const activeRef = useRef<boolean>(false);

  const releaseWakeLock = useCallback(() => {
    const wl = wakeLockRef.current;
    wakeLockRef.current = null;
    setWakeLockActive(false);
    if (wl && !wl.released) {
      void wl.release().catch(() => {});
    }
  }, []);

  const requestWakeLock = useCallback(async () => {
    try {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> };
      };
      if (!nav.wakeLock) return;
      const sentinel = await nav.wakeLock.request("screen");
      wakeLockRef.current = sentinel;
      setWakeLockActive(true);
    } catch {
      setWakeLockActive(false);
    }
  }, []);

  const stop = useCallback(() => {
    activeRef.current = false;
    setActive(false);
    if (watchIdRef.current !== null && supported) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    releaseWakeLock();
  }, [releaseWakeLock, supported]);

  const start = useCallback(() => {
    setErrorMsg(null);
    if (!supported) {
      setErrorMsg("GPS not supported in this browser");
      return;
    }
    if (!secureContext) {
      setErrorMsg("Open over HTTPS (:8443) to share phone GPS");
      return;
    }
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }

    activeRef.current = true;
    setActive(true);
    setFixesSent(0);
    setLowAccuracyCount(0);
    lastSendMsRef.current = 0;
    void requestWakeLock();

    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        if (!activeRef.current) return;
        const now = Date.now();
        if (now - lastSendMsRef.current < MIN_SEND_INTERVAL_MS) return;
        lastSendMsRef.current = now;

        const { latitude, longitude, accuracy, speed, heading } = pos.coords;
        setLat(latitude);
        setLon(longitude);
        setAccuracyM(Number.isFinite(accuracy) ? accuracy : null);
        setSpeedMps(speed !== null && Number.isFinite(speed) && speed >= 0 ? speed : 0);
        setLastUpdateMs(now);
        setErrorMsg(null);

        void api
          .sendPhoneGps({
            lat: latitude,
            lon: longitude,
            accuracy_m: Number.isFinite(accuracy) && accuracy > 0 ? accuracy : 25.0,
            speed_mps: speed !== null && Number.isFinite(speed) && speed >= 0 ? speed : 0,
            heading_deg:
              heading !== null && Number.isFinite(heading) && heading >= 0 && heading <= 360
                ? heading
                : null,
            ts_ms: pos.timestamp || now,
          })
          .then((res) => {
            if (!activeRef.current) return;
            if (res.accepted) {
              setFixesSent((c) => c + 1);
              setForwarded(Boolean(res.forwarded));
            } else if (res.reason === "low_accuracy") {
              setLowAccuracyCount((c) => c + 1);
            }
          })
          .catch(() => {
            if (activeRef.current) {
              setErrorMsg("Server unreachable | Check hotspot Wi-Fi");
            }
          });
      },
      (err) => {
        if (!activeRef.current) return;
        if (err.code === err.PERMISSION_DENIED) {
          setErrorMsg("Location permission denied | Allow GPS in browser");
          stop();
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setErrorMsg("Waiting for GPS satellites | Move outdoors");
        } else {
          setErrorMsg("GPS fix timed out | Waiting for signal");
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 1000,
        timeout: 8000,
      }
    );
  }, [requestWakeLock, secureContext, stop, supported]);

  const toggle = useCallback(() => {
    if (activeRef.current) stop();
    else start();
  }, [start, stop]);

  // Re-acquire Wake Lock automatically if user returns to the tab while streaming
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "visible" && activeRef.current) {
        void requestWakeLock();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [requestWakeLock]);

  useEffect(() => {
    return () => {
      if (watchIdRef.current !== null && supported) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
      releaseWakeLock();
    };
  }, [releaseWakeLock, supported]);

  return {
    active,
    supported,
    secureContext,
    wakeLockActive,
    accuracyM,
    speedMps,
    lat,
    lon,
    fixesSent,
    lowAccuracyCount,
    forwarded,
    lastUpdateMs,
    errorMsg,
    start,
    stop,
    toggle,
  };
}
