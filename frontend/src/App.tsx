import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLiveSocket } from "./hooks/useLiveSocket";
import { usePhoneGps } from "./hooks/usePhoneGps";
import { api, FriendlyApiError, friendlyAckReason } from "./services/api";
import {
  formatRunTimestamp,
  type AppView,
  type ChartTab,
  type ExperimentRecord,
  type LocalWaypoint,
  type MissionAction,
  type RobotAck,
  type RouteRecord,
  type ToastItem,
  type ToastTone,
} from "./types/telemetry";
import { LiveMonitorView } from "./components/LiveMonitorView";
import { PhoneGpsView } from "./components/PhoneGpsView";
import { RoutesAndRunsView } from "./components/RoutesAndRunsView";
import {
  ConfirmDeleteModal,
  ConfirmHomeActionModal,
  DesktopOfflineAlert,
  ImportRouteModal,
  RobotStatusPopover,
  RoutePickerModal,
  RunReplayModal,
  ToastStack,
} from "./components/ModalsAndPopups";

export function App() {
  const [view, setView] = useState<AppView>("monitor");
  const [chartTab, setChartTab] = useState<ChartTab>("speed");
  const [routes, setRoutes] = useState<RouteRecord[]>([]);
  const [experiments, setExperiments] = useState<ExperimentRecord[]>([]);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [offlineDismissed, setOfflineDismissed] = useState(false);
  const handledCmdIdsRef = useRef<Set<string>>(new Set());
  const isPhoneGpsStandalone =
    typeof window !== "undefined" &&
    window.location.pathname.replace(/\/+$/, "") === "/phone-gps";
  const phoneGps = usePhoneGps();

  // Modal & Popover states
  const [importOpen, setImportOpen] = useState(false);
  const [routePickerOpen, setRoutePickerOpen] = useState(false);
  const [returnModalOpen, setReturnModalOpen] = useState(false);
  const [statusPopoverOpen, setStatusPopoverOpen] = useState(false);
  const [replayExp, setReplayExp] = useState<ExperimentRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    kind: "route" | "experiment";
    id: string;
    title: string;
    subtitle: string;
  } | null>(null);

  const pushToast = useCallback((tone: ToastTone, message: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-2), { id, tone, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const handleAck = useCallback(
    (ack: RobotAck) => {
      // Skip duplicate toast if this browser tab already handled the same cmd_id via HTTP
      window.setTimeout(() => {
        if (handledCmdIdsRef.current.has(ack.cmd_id)) return;
        if (ack.accepted) {
          pushToast("lime", "Command confirmed | Robot ready");
        } else {
          pushToast("rose", friendlyAckReason(ack.reason));
        }
      }, 120);
    },
    [pushToast]
  );

  const {
    wsConnected,
    brokerConnected,
    wsClients,
    isRecording,
    robotStatus,
    displayTelemetry,
    storeRef,
    subscribeTelemetry,
    reconnect,
    refreshHealth,
    setRecordingHint,
    sendWsManual,
  } = useLiveSocket(handleAck);

  const loadWorkspaceData = useCallback(async () => {
    try {
      const [rList, eList] = await Promise.all([api.listRoutes(), api.listExperiments()]);
      setRoutes(rList);
      setExperiments(eList);
      setSelectedRouteId((prev) => prev ?? rList[0]?.id ?? null);
    } catch {
      // Initial offline fetch failure handled gracefully by Offline alert
    }
  }, []);

  useEffect(() => {
    void loadWorkspaceData();
  }, [loadWorkspaceData]);

  // Reset offline banner dismissal if connection drops again
  const isOffline = !wsConnected || !brokerConnected || robotStatus.conn_state === "OFFLINE";
  useEffect(() => {
    if (!isOffline) {
      setOfflineDismissed(false);
    }
  }, [isOffline]);

  // Live elapsed timer while recording or running
  const isRobotRunning = robotStatus.mission_state === "RUNNING";
  useEffect(() => {
    if (!isRecording && !isRobotRunning) {
      setElapsedSec(0);
      return;
    }
    const timer = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isRecording, isRobotRunning]);

  const activeRouteId = robotStatus.active_route_id ?? selectedRouteId;
  const activeRoute = useMemo(
    () => routes.find((r) => r.id === activeRouteId) ?? routes[0] ?? null,
    [routes, activeRouteId]
  );

  const handleErrorToast = useCallback(
    (err: unknown) => {
      if (err instanceof FriendlyApiError) {
        pushToast(err.kind === "locked" ? "periwinkle" : "rose", err.userMessage);
      } else {
        pushToast("rose", "Action failed | Try again");
      }
    },
    [pushToast]
  );

  const handleMissionAction = useCallback(
    async (action: MissionAction) => {
      setBusyAction(action);
      try {
        const res = await api.sendMissionCommand(action);
        handledCmdIdsRef.current.add(res.cmd_id);
        if (res.ack.accepted) {
          if (action === "START") {
            setRecordingHint(true);
            pushToast("lime", "Mission started | Recording active");
          } else if (action === "STOP" || action === "ESTOP") {
            setRecordingHint(false);
            pushToast("lime", "Robot stopped safely");
          } else if (action === "PAUSE") {
            pushToast("periwinkle", "Mission paused");
          } else if (action === "RESUME") {
            pushToast("lime", "Mission resumed");
          } else if (action === "RESET") {
            pushToast("lime", "Robot reset | Ready");
          } else if (action === "SET_HOME" || action === "SET_BACK") {
            pushToast("lime", "Home point saved here");
          } else if (action === "RETURN") {
            pushToast("lime", "Returning to home point");
          }
          void loadWorkspaceData();
          void refreshHealth();
        } else {
          pushToast("rose", friendlyAckReason(res.ack.reason));
        }
      } catch (err) {
        handleErrorToast(err);
      } finally {
        setBusyAction(null);
      }
    },
    [handleErrorToast, loadWorkspaceData, pushToast, refreshHealth, setRecordingHint]
  );

  const handleUploadRoute = useCallback(
    async (route: RouteRecord) => {
      try {
        const res = await api.uploadRoute(route.id);
        handledCmdIdsRef.current.add(res.cmd_id);
        if (res.ack.accepted) {
          setSelectedRouteId(route.id);
          pushToast("lime", "Route ready | Sent to robot");
          void refreshHealth();
        } else {
          pushToast("rose", friendlyAckReason(res.ack.reason));
        }
      } catch (err) {
        handleErrorToast(err);
        throw err;
      }
    },
    [handleErrorToast, pushToast, refreshHealth]
  );

  const handleSaveNewRoute = useCallback(
    async (name: string, waypoints: LocalWaypoint[], autoUpload: boolean) => {
      try {
        const created = await api.createRoute({
          name,
          coord_frame: "LOCAL_EN",
          waypoints,
        });
        setRoutes((prev) => [created, ...prev]);
        setSelectedRouteId(created.id);
        pushToast("lime", "Route saved");
        if (autoUpload) {
          await handleUploadRoute(created);
        }
      } catch (err) {
        handleErrorToast(err);
      }
    },
    [handleErrorToast, handleUploadRoute, pushToast]
  );

  const handleToggleRecording = useCallback(async () => {
    try {
      if (isRecording) {
        await api.stopManualRecording();
        setRecordingHint(false);
        pushToast("lime", "Recording saved");
      } else {
        await api.startManualRecording(activeRoute?.id ?? null);
        setRecordingHint(true);
        pushToast("lime", "Recording started");
      }
      void loadWorkspaceData();
      void refreshHealth();
    } catch (err) {
      handleErrorToast(err);
    }
  }, [activeRoute?.id, handleErrorToast, isRecording, loadWorkspaceData, pushToast, refreshHealth, setRecordingHint]);

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTarget) return;
    try {
      if (deleteTarget.kind === "route") {
        await api.deleteRoute(deleteTarget.id);
        setRoutes((prev) => prev.filter((r) => r.id !== deleteTarget.id));
        pushToast("lime", "Route removed");
      } else {
        await api.deleteExperiment(deleteTarget.id);
        setExperiments((prev) => prev.filter((e) => e.id !== deleteTarget.id));
        pushToast("lime", "Run removed");
      }
    } catch (err) {
      handleErrorToast(err);
    }
  }, [deleteTarget, handleErrorToast, pushToast]);

  const routeNameById = useMemo(
    () => new Map(routes.map((r) => [r.id, r.name])),
    [routes]
  );

  if (isPhoneGpsStandalone) {
    return (
      <PhoneGpsView
        phoneGps={phoneGps}
        robotOnline={wsConnected && brokerConnected && robotStatus.conn_state === "ONLINE"}
        compassReady={Boolean(robotStatus.cmps12_ready)}
      />
    );
  }

  return (
    <main className="min-h-[100dvh] w-full bg-[#CCD1D6] text-[#111318]">
      {view === "monitor" ? (
        <LiveMonitorView
          robotStatus={robotStatus}
          displayTelemetry={displayTelemetry}
          wsConnected={wsConnected}
          brokerConnected={brokerConnected}
          isRecording={isRecording}
          elapsedSec={elapsedSec}
          activeRoute={activeRoute}
          chartTab={chartTab}
          onChartTabChange={setChartTab}
          onSwitchView={setView}
          onMissionAction={(action) => void handleMissionAction(action)}
          onOpenReturnModal={() => setReturnModalOpen(true)}
          onOpenRoutePicker={() => setRoutePickerOpen(true)}
          onOpenStatusPopover={() => setStatusPopoverOpen(true)}
          onToggleRecording={() => void handleToggleRecording()}
          onReconnect={reconnect}
          storeRef={storeRef}
          subscribeTelemetry={subscribeTelemetry}
          busyAction={busyAction}
        />
      ) : (
        <RoutesAndRunsView
          routes={routes}
          experiments={experiments}
          activeRouteId={activeRouteId}
          robotStatus={robotStatus}
          phoneGps={phoneGps}
          sendWsManual={sendWsManual}
          storeRef={storeRef}
          subscribeTelemetry={subscribeTelemetry}
          isRobotRunning={isRobotRunning}
          isRecording={isRecording}
          onSwitchView={setView}
          onOpenImportModal={() => setImportOpen(true)}
          onSaveNewRoute={handleSaveNewRoute}
          onUploadRoute={handleUploadRoute}
          onRequestDeleteRoute={(route) =>
            setDeleteTarget({
              kind: "route",
              id: route.id,
              title: route.name,
              subtitle: `${route.waypoints.length} points`,
            })
          }
          onRequestDeleteExperiment={(exp) =>
            setDeleteTarget({
              kind: "experiment",
              id: exp.id,
              title: (exp.route_id && routeNameById.get(exp.route_id)) || "Manual Run",
              subtitle: formatRunTimestamp(exp.started_at),
            })
          }
          onOpenReplay={(exp) => setReplayExp(exp)}
          onToggleRecording={() => void handleToggleRecording()}
        />
      )}

      {/* All Popups, Modals & System States */}
      <ImportRouteModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={(route) => {
          setRoutes((prev) => [route, ...prev]);
          setSelectedRouteId(route.id);
          pushToast("lime", "Route imported | Ready to upload");
        }}
      />

      <RoutePickerModal
        open={routePickerOpen}
        onClose={() => setRoutePickerOpen(false)}
        routes={routes}
        activeRouteId={activeRouteId}
        originSet={Boolean(robotStatus.origin_set)}
        isRobotRunning={isRobotRunning}
        onUploadRoute={handleUploadRoute}
        onMissionAction={(action) => void handleMissionAction(action)}
      />

      <RunReplayModal
        experiment={replayExp}
        routeName={
          replayExp?.route_id ? routeNameById.get(replayExp.route_id) : undefined
        }
        onClose={() => setReplayExp(null)}
      />

      <ConfirmHomeActionModal
        open={returnModalOpen}
        onClose={() => setReturnModalOpen(false)}
        onConfirmAction={(action) => void handleMissionAction(action)}
      />

      <ConfirmDeleteModal
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirmDelete={handleConfirmDelete}
      />

      <RobotStatusPopover
        open={statusPopoverOpen}
        onClose={() => setStatusPopoverOpen(false)}
        wsConnected={wsConnected}
        brokerConnected={brokerConnected}
        wsClients={wsClients}
        robotStatus={robotStatus}
        phoneGps={phoneGps}
        onReconnect={() => {
          reconnect();
          void loadWorkspaceData();
        }}
      />

      <DesktopOfflineAlert
        visible={isOffline && !offlineDismissed && view === "monitor"}
        onRetry={() => {
          reconnect();
          void loadWorkspaceData();
        }}
        onDismiss={() => setOfflineDismissed(true)}
      />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </main>
  );
}

export default App;
