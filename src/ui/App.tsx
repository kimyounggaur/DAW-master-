import { useEffect, useState } from "react";
import { ExportDialog } from "./common/ExportDialog";
import { Onboarding } from "./onboarding/Onboarding";
import { TopBar } from "./layout/TopBar";
import { LeftBrowser } from "./layout/LeftBrowser";
import { RightInspector } from "./layout/RightInspector";
import { BottomPanel } from "./layout/BottomPanel";
import { MainArea } from "./layout/MainArea";
import { useUiStore } from "@/state/uiStore";
import { useTransportStore } from "@/state/transportStore";
import { engine } from "@/audio/engine";
import { startTransportClock, stopTransportClock } from "@/audio/transport";
import { startScheduler, stopScheduler, resyncScheduleAt } from "@/audio/scheduler";
import { installMetronome } from "@/audio/metronome";
import { subscribeMixerSync } from "@/audio/tracks/trackGraph";
import { installClipScheduler } from "@/audio/clipScheduler";
import { ensureAllInstruments } from "@/audio/instruments/hosting";
import { subscribeDeviceSync } from "@/audio/devices/chain";
import { startAutosave, loadLatestProject } from "@/storage/autosave";
import { loadSampleMetadata } from "@/storage/opfs";
import { useHistoryStore } from "@/state/historyStore";
import { useProjectStore } from "@/state/projectStore";
import { subscribePositionDiscontinuity } from "@/audio/positionBus";
import {
  cleanupPlayback,
  handlePlaybackDiscontinuity,
} from "@/audio/playbackLifecycle";
import { subscribeTrackLifecycle } from "@/audio/tracks/lifecycle";
import { installLauncherController } from "@/audio/launcherController";
import { installSamplePrefetch } from "@/audio/samplePrefetch";
import { subscribeAudioClipEditLifecycle } from "@/audio/clipEditLifecycle";
import s from "./App.module.css";

export function App() {
  const toast = useUiStore((st) => st.toast);
  const bottomVisible = useUiStore((st) => st.bottomVisible);
  const [exportOpen, setExportOpen] = useState(false);

  useEffect(() => {
    const btn = document.getElementById("export-btn");
    if (!btn) return;
    const onClick = () => setExportOpen(true);
    btn.addEventListener("click", onClick);
    return () => btn.removeEventListener("click", onClick);
  }, []);

  useEffect(() => {
    const unsubTransport = subscribePositionDiscontinuity((event) =>
      handlePlaybackDiscontinuity(event, resyncScheduleAt),
    );
    const unsubTrackLifecycle = subscribeTrackLifecycle();
    const stopLauncherController = installLauncherController();
    const stopSamplePrefetch = installSamplePrefetch();
    const unsubAudioClipEdits = subscribeAudioClipEditLifecycle();
    void loadSampleMetadata();
    void loadLatestProject();
    const stopAutosave = startAutosave();
    let stop: (() => void) | null = null;
    let stopMetronome: (() => void) | null = null;
    const stopMixer = subscribeMixerSync();
    const stopDevices = subscribeDeviceSync();
    let stopClipScheduler: (() => void) | null = null;
    const unsub = engine.onReady(() => {
      stop = startTransportClock();
      stopMetronome = installMetronome();
      stopClipScheduler = installClipScheduler();
      ensureAllInstruments();
      startScheduler();
    });
    return () => {
      unsub();
      unsubTransport();
      unsubTrackLifecycle();
      stopLauncherController();
      stopSamplePrefetch();
      unsubAudioClipEdits();
      if (stop) stop();
      else stopTransportClock();
      stopMetronome?.();
      stopScheduler();
      cleanupPlayback();
      stopMixer();
      stopDevices();
      stopClipScheduler?.();
      stopAutosave();
    };
  }, []);

  useEffect(() => {
    let last = JSON.stringify(useProjectStore.getState().project);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = useProjectStore.subscribe(() => {
      if (!useHistoryStore.getState().recording) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const cur = JSON.stringify(useProjectStore.getState().project);
        if (cur === last) return;
        // Save the previous state so undo restores it
        useHistoryStore.setState((s) => {
          const undoStack = s.undoStack.slice();
          undoStack.push({
            project: JSON.parse(last),
            label: "edit",
            ts: Date.now(),
          });
          while (undoStack.length > 200) undoStack.shift();
          return { undoStack, redoStack: [] };
        });
        last = cur;
      }, 400);
    });
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    const onKey = async (e: KeyboardEvent) => {
      const tgt = e.target;
      if (tgt instanceof HTMLInputElement || tgt instanceof HTMLTextAreaElement) return;
      const isCmd = e.ctrlKey || e.metaKey;
      if (isCmd && (e.key === "z" || e.key === "Z")) {
        e.preventDefault();
        if (e.shiftKey) useHistoryStore.getState().redo();
        else useHistoryStore.getState().undo();
        return;
      }
      if (isCmd && (e.key === "y" || e.key === "Y")) {
        e.preventDefault();
        useHistoryStore.getState().redo();
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        const t = useTransportStore.getState();
        if (t.isPlaying) t.stop();
        else {
          await engine.init();
          t.play();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toastClass =
    toast?.kind === "error" ? s.error : toast?.kind === "success" ? s.success : "";

  return (
    <div
      className={s.root}
      style={{ ["--bottom-h" as string]: bottomVisible ? "240px" : "32px" }}
    >
      <div className={s.topbar}>
        <TopBar />
      </div>
      <div className={s.left}>
        <LeftBrowser />
      </div>
      <div className={s.main}>
        <MainArea />
      </div>
      <div className={s.right}>
        <RightInspector />
      </div>
      <div className={s.bottom}>
        <BottomPanel />
      </div>
      {toast && <div className={`${s.toast} ${toastClass}`}>{toast.message}</div>}
      <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} />
      <Onboarding />
    </div>
  );
}
