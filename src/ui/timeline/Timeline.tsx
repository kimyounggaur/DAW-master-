import { useCallback, useEffect, useRef, useState } from "react";
import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { useTransportStore } from "@/state/transportStore";
import { TimelineCanvas, type HitResult } from "./TimelineCanvas";
import { HEADER_W } from "./timelineGeom";
import { attachClipDragHandler } from "./ClipDragHandler";
import { TrackHeaders } from "./TrackHeaders";
import { TimelineAccessibility } from "./TimelineAccessibility";
import { putSample, getDecodedSample, getSampleMeta } from "@/storage/opfs";
import { preloadPeaks } from "@/storage/peakCache";
import { engine } from "@/audio/engine";
import { DEVICE_LABELS } from "@/audio/devices/registry";
import { getPositionBeats, subscribePosition } from "@/audio/positionBus";
import { t } from "@/i18n";
import { secondsToBeats, snapBeat } from "@/model/time";
import { useHistoryStore } from "@/state/historyStore";
import { useMissingSamplesStore } from "@/state/missingSamplesStore";
import { isPerfOverlayEnabled, recordRender } from "@/lib/perf";
import type { Project } from "@/model/project";
import type { TrackType } from "@/model/track";
import s from "./Timeline.module.css";

const SAMPLE_TRANSFER_TYPE = "application/x-flowdaw-sample";
const DEVICE_TRANSFER_TYPE = "application/x-flowdaw-device";
const PERF_ENABLED = isPerfOverlayEnabled();

export function Timeline() {
  if (PERF_ENABLED) recordRender("Timeline");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const backgroundCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const contentCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const tcRef = useRef<TimelineCanvas | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    clipId: string | null;
    trackId: string | null;
  } | null>(null);
  const addTrack = useProjectStore((st) => st.addTrack);
  const setInstrument = useProjectStore((st) => st.setInstrument);
  const addClip = useProjectStore((st) => st.addClip);
  const onAccessibilityFocus = useCallback(
    (focus: Parameters<TimelineCanvas["setAccessibilityFocus"]>[0]) => {
      tcRef.current?.setAccessibilityFocus(focus);
    },
    [],
  );

  useEffect(() => {
    const background = backgroundCanvasRef.current;
    const content = contentCanvasRef.current;
    const overlay = overlayCanvasRef.current;
    if (!background || !content || !overlay) return;
    const tc = new TimelineCanvas(
      { background, content, overlay },
      {
        getProject: () => useProjectStore.getState().project,
        getZoomX: () => useUiStore.getState().zoomX,
        getZoomY: () => useUiStore.getState().zoomY,
        getScrollX: () => useUiStore.getState().scrollX,
        getScrollY: () => useUiStore.getState().scrollY,
        getPositionBeats,
        subscribePosition,
        getSelectedClipIds: () => useUiStore.getState().selectedClipIds,
        getExpandedAutomationLaneIds: () => useUiStore.getState().expandedAutomationLaneIds,
        getMissingSampleIds: () => useMissingSamplesStore.getState().missingSampleIds,
        getLoop: () => useTransportStore.getState().loop,
      },
    );
    tcRef.current = tc;

    const unsubProject = useProjectStore.subscribe((state, previous) => {
      if (state.project === previous.project) return;
      if (hasBackgroundLayoutChanged(previous.project, state.project)) {
        tc.invalidateBackground();
      }
      tc.invalidateContent();
    });
    const unsubUi = useUiStore.subscribe((state, previous) => {
      if (
        state.zoomX !== previous.zoomX ||
        state.zoomY !== previous.zoomY ||
        state.scrollX !== previous.scrollX ||
        state.scrollY !== previous.scrollY ||
        state.expandedAutomationLaneIds !== previous.expandedAutomationLaneIds
      ) {
        tc.invalidateViewport();
      } else if (
        state.selectedClipIds !== previous.selectedClipIds ||
        state.selectedTrackId !== previous.selectedTrackId
      ) {
        tc.invalidateContent();
      }
    });
    const unsubMissingSamples = useMissingSamplesStore.subscribe((state, previous) => {
      if (state.missingSampleIds !== previous.missingSampleIds) {
        tc.invalidateContent();
      }
    });

    const ro = new ResizeObserver(() => tc.resize());
    if (containerRef.current) ro.observe(containerRef.current);

    const detach = attachClipDragHandler(overlay, tc, {
      focusTarget: containerRef.current,
      onContextMenu: (e, hit) => {
        e.preventDefault();
        setCtxMenu({
          x: e.clientX,
          y: e.clientY,
          clipId: hit.kind === "clip" ? hit.clipId : null,
          trackId:
            hit.kind === "track-header" || hit.kind === "empty"
              ? hit.trackId
              : hit.kind === "clip"
                ? (useProjectStore.getState().project.clips[hit.clipId]?.trackId ?? null)
                : null,
        });
      },
    });

    return () => {
      detach();
      tc.destroy();
      ro.disconnect();
      unsubProject();
      unsubUi();
      unsubMissingSamples();
    };
  }, []);

  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const ui = useUiStore.getState();
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 0.9 : 1.1;
      ui.setZoom(ui.zoomX * factor, undefined);
    } else if (e.shiftKey) {
      ui.setScroll(ui.scrollX + e.deltaY, undefined);
    } else {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        ui.setScroll(ui.scrollX + e.deltaX, undefined);
      } else {
        ui.setScroll(undefined, ui.scrollY + e.deltaY);
      }
    }
  };

  const onAddTrack = (type: "audio" | "instrument" | "drum") => {
    const id = addTrack(type);
    if (type === "instrument") setInstrument(id, "simpleSynth");
    if (type === "drum") setInstrument(id, "drumSampler");
    useUiStore.getState().selectTrack(id);
  };

  const onAddDemoDrum = () => {
    const id = addTrack("drum", t("timeline.demoDrums"));
    setInstrument(id, "drumSampler");
    // 4-on-the-floor pattern across 2 bars
    const clipId = addClip(id, "pattern", 0, 8, {
      name: t("timeline.demoBeat"),
      stepCount: 16,
    });
    const project = useProjectStore.getState().project;
    const clip = project.clips[clipId];
    if (clip && clip.type === "pattern") {
      const steps = clip.steps.map((row) => row.map((cell) => ({ ...cell })));
      const kick = steps[0];
      const snare = steps[1];
      const hh = steps[2];
      if (kick && snare && hh) {
        for (let i = 0; i < 16; i += 4) {
          const s = kick[i];
          if (s) {
            s.on = true;
            s.velocity = 1;
          }
        }
        for (let i = 4; i < 16; i += 8) {
          const s = snare[i];
          if (s) {
            s.on = true;
            s.velocity = 0.9;
          }
        }
        for (let i = 0; i < 16; i += 2) {
          const s = hh[i];
          if (s) {
            s.on = true;
            s.velocity = 0.7;
          }
        }
      }
      useProjectStore.getState().setClipSteps(clipId, steps);
      useProjectStore.getState().setLauncherSlot(id, 0, clipId);
    }
    useUiStore.getState().selectTrack(id);
  };

  const onDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    const transferTypes = Array.from(e.dataTransfer.types);
    const hasFiles = transferTypes.includes("Files");
    const hasInternalSample = transferTypes.includes(SAMPLE_TRANSFER_TYPE);
    const hasDevice = transferTypes.includes(DEVICE_TRANSFER_TYPE);
    if (!hasFiles && !hasInternalSample && !hasDevice) return;

    e.preventDefault();
    tcRef.current?.setDropOverlay(null);
    const files = hasFiles ? Array.from(e.dataTransfer.files) : [];
    const internalSampleId = hasInternalSample
      ? e.dataTransfer.getData(SAMPLE_TRANSFER_TYPE).trim()
      : "";
    const device = hasDevice
      ? parseDevicePayload(e.dataTransfer.getData(DEVICE_TRANSFER_TYPE))
      : null;
    if (!files.length && !internalSampleId && !device) return;

    const canvas = overlayCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const ui = useUiStore.getState();
    const project = useProjectStore.getState().project;
    const beatRaw = Math.max(0, (x - HEADER_W + ui.scrollX) / ui.zoomX);
    const beat = snapBeat(beatRaw, ui.snap, project.meta.timeSig);
    const tc = tcRef.current;
    const dropTrackId = tc ? trackIdFromHit(tc.hitTest(x, y), project) : null;
    const hoveredTrack = project.tracks.find((track) => track.id === dropTrackId);

    if (device) {
      if (!hoveredTrack || !canDropDevice(device, hoveredTrack.type)) {
        ui.showToast(t("timeline.deviceDropRejected"), "error");
        return;
      }
      useHistoryStore.getState().beginGroup(t("history.deviceAdd"));
      if (device.category === "instrument") {
        useProjectStore.getState().setInstrument(hoveredTrack.id, device.kind);
      } else {
        useProjectStore.getState().upsertDevice(hoveredTrack.id, device.kind);
      }
      useHistoryStore.getState().endGroup();
      ui.selectTrack(hoveredTrack.id);
      ui.showToast(
        t("timeline.deviceAdded", { device: deviceDisplayName(device.kind) }),
        "success",
      );
      return;
    }

    if (hoveredTrack && hoveredTrack.type !== "audio") {
      ui.showToast(t("timeline.audioTrackOnly"), "error");
      return;
    }
    await engine.init();
    let audioTrackId: string;
    if (hoveredTrack) {
      audioTrackId = hoveredTrack.id;
    } else {
      audioTrackId = useProjectStore.getState().addTrack("audio");
    }

    if (internalSampleId) {
      const meta = getSampleMeta(internalSampleId);
      const originalName =
        meta?.name || t("timeline.defaultSampleName", { id: internalSampleId.slice(0, 8) });
      try {
        const buf = await getDecodedSample(internalSampleId);
        if (!buf) throw new Error("Sample not found");
        const lengthBeats = secondsToBeats(buf.duration, project.meta.bpm);
        useHistoryStore.getState().beginGroup(t("history.sampleAdd"));
        const clipId = useProjectStore
          .getState()
          .addClip(audioTrackId, "audio", beat, lengthBeats, {
            name: originalName.replace(/\.[^/.]+$/, ""),
            sampleId: internalSampleId,
          });
        useHistoryStore.getState().endGroup();
        void preloadPeaks(internalSampleId);
        ui.selectTrack(audioTrackId);
        ui.selectClips([clipId], "replace");
        ui.showToast(t("timeline.sampleAdded", { name: originalName }), "success");
      } catch {
        useHistoryStore.getState().endGroup();
        ui.showToast(t("timeline.sampleAddFailed", { name: originalName }), "error");
      }
      return;
    }

    useHistoryStore.getState().beginGroup(t("history.audioFileImport"));
    const importedClipIds: string[] = [];
    for (const file of files) {
      try {
        const sampleId = await putSample(file, file.name);
        const buf = await getDecodedSample(sampleId);
        if (!buf) continue;
        const lengthBeats = secondsToBeats(buf.duration, project.meta.bpm);
        const clipId = useProjectStore
          .getState()
          .addClip(audioTrackId, "audio", beat, lengthBeats, {
            name: file.name.replace(/\.[^/.]+$/, ""),
            sampleId,
          });
        importedClipIds.push(clipId);
        void preloadPeaks(sampleId);
        ui.showToast(
          t("timeline.importCompleted", { name: file.name, duration: buf.duration.toFixed(2) }),
          "success",
        );
      } catch {
        ui.showToast(t("timeline.importFailed", { name: file.name }), "error");
      }
    }
    useHistoryStore.getState().endGroup();
    if (importedClipIds.length > 0) {
      ui.selectTrack(audioTrackId);
      ui.selectClips(importedClipIds, "replace");
    }
  };

  const onDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    const transferTypes = Array.from(e.dataTransfer.types);
    const hasFiles = transferTypes.includes("Files");
    const hasSample = transferTypes.includes(SAMPLE_TRANSFER_TYPE);
    const hasDevice = transferTypes.includes(DEVICE_TRANSFER_TYPE);
    if (!hasFiles && !hasSample && !hasDevice) return;
    e.preventDefault();

    const canvas = overlayCanvasRef.current;
    const timeline = tcRef.current;
    if (!canvas || !timeline) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const project = useProjectStore.getState().project;
    const ui = useUiStore.getState();
    const trackId = trackIdFromHit(timeline.hitTest(x, y), project);
    const track = project.tracks.find((candidate) => candidate.id === trackId);
    const beat = snapBeat(
      Math.max(0, (x - HEADER_W + ui.scrollX) / ui.zoomX),
      ui.snap,
      project.meta.timeSig,
    );

    if (!track) {
      timeline.setDropOverlay(null);
      e.dataTransfer.dropEffect = hasDevice ? "none" : "copy";
      return;
    }
    const device = hasDevice
      ? parseDevicePayload(e.dataTransfer.getData(DEVICE_TRANSFER_TYPE))
      : null;
    const valid = device ? canDropDevice(device, track.type) : track.type === "audio";
    const sampleId = hasSample ? e.dataTransfer.getData(SAMPLE_TRANSFER_TYPE).trim() : "";
    const sampleMeta = sampleId ? getSampleMeta(sampleId) : null;
    const lengthBeats = sampleMeta?.duration
      ? secondsToBeats(sampleMeta.duration, project.meta.bpm)
      : project.meta.timeSig[0];
    timeline.setDropOverlay({
      trackId: track.id,
      startBeat: beat,
      lengthBeats,
      invalid: !valid,
      label: device
        ? deviceDisplayName(device.kind)
        : hasFiles
          ? t("timeline.audioFile")
          : t("timeline.sample"),
      fullTrack: Boolean(device),
    });
    e.dataTransfer.dropEffect = valid ? "copy" : "none";
  };

  const onDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    const next = e.relatedTarget;
    if (next instanceof Node && e.currentTarget.contains(next)) return;
    tcRef.current?.setDropOverlay(null);
  };

  return (
    <div
      ref={containerRef}
      className={s.root}
      onWheel={onWheel}
      onClick={() => setCtxMenu(null)}
      onDrop={onDrop}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      role="application"
      aria-label={t("timeline.editor")}
      aria-describedby="timeline-keyboard-help"
      tabIndex={-1}
    >
      <canvas
        ref={backgroundCanvasRef}
        className={s.canvas}
        data-timeline-layer="background"
        aria-hidden="true"
      />
      <canvas
        ref={contentCanvasRef}
        className={s.canvas}
        data-timeline-layer="content"
        aria-hidden="true"
      />
      <canvas
        ref={overlayCanvasRef}
        className={`${s.canvas} ${s.overlayCanvas}`}
        data-timeline-layer="overlay"
        tabIndex={-1}
        aria-hidden="true"
      />
      <TimelineAccessibility onFocusChange={onAccessibilityFocus} />
      <TrackHeaders />
      <div className={s.addTrack}>
        <button className={s.addBtn} onClick={() => onAddTrack("instrument")}>
          {t("timeline.addInstrument")}
        </button>
        <button className={s.addBtn} onClick={() => onAddTrack("audio")}>
          {t("timeline.addAudio")}
        </button>
        <button className={s.addBtn} onClick={() => onAddTrack("drum")}>
          {t("timeline.addDrum")}
        </button>
        <button className={`${s.addBtn} ${s.demoBtn}`} onClick={onAddDemoDrum}>
          {t("timeline.addDemoDrums")}
        </button>
      </div>
      {ctxMenu && (
        <div
          className={s.contextMenu}
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onClick={(e) => e.stopPropagation()}
          role="menu"
          aria-label={t("timeline.actionMenu")}
        >
          {ctxMenu.clipId && (
            <>
              <button
                className={s.contextMenuItem}
                role="menuitem"
                onClick={() => {
                  const clipId = ctxMenu.clipId;
                  const clip = clipId ? useProjectStore.getState().project.clips[clipId] : null;
                  if (clip) {
                    useUiStore.getState().selectTrack(clip.trackId);
                    useUiStore.getState().selectClips([clip.id], "replace");
                  }
                  setCtxMenu(null);
                }}
              >
                {t("timeline.select")}
              </button>
              <button
                className={s.contextMenuItem}
                role="menuitem"
                onClick={() => {
                  if (ctxMenu.clipId) {
                    const project = useProjectStore.getState().project;
                    const c = project.clips[ctxMenu.clipId];
                    if (c) {
                      useHistoryStore.getState().beginGroup(t("history.clipDuplicate"));
                      const [newId] = useProjectStore
                        .getState()
                        .duplicateClips([c.id], { beatOffset: c.lengthBeats });
                      useHistoryStore.getState().endGroup();
                      if (newId) useUiStore.getState().selectClips([newId], "replace");
                    }
                  }
                  setCtxMenu(null);
                }}
              >
                {t("timeline.duplicate")}
              </button>
              <button
                className={`${s.contextMenuItem} ${s.danger}`}
                role="menuitem"
                onClick={() => {
                  if (ctxMenu.clipId) {
                    useHistoryStore.getState().beginGroup(t("history.clipDelete"));
                    useProjectStore.getState().deleteClips([ctxMenu.clipId]);
                    useHistoryStore.getState().endGroup();
                    useUiStore.getState().selectClips([], "replace");
                  }
                  setCtxMenu(null);
                }}
              >
                {t("timeline.delete")}
              </button>
            </>
          )}
          {ctxMenu.trackId && (
            <button
              className={`${s.contextMenuItem} ${s.danger}`}
              role="menuitem"
              onClick={() => {
                if (ctxMenu.trackId) useProjectStore.getState().removeTrack(ctxMenu.trackId);
                setCtxMenu(null);
              }}
            >
              {t("timeline.deleteTrack")}
            </button>
          )}
        </div>
      )}
      <span
        style={{
          position: "absolute",
          left: 4,
          top: 4,
          fontSize: 10,
          color: "var(--fg-2)",
          pointerEvents: "none",
        }}
      >
        {t("timeline.touchHint")}
      </span>
    </div>
  );
}

interface DeviceDragPayload {
  kind: string;
  category: "effect" | "instrument";
}

function parseDevicePayload(raw: string): DeviceDragPayload | null {
  const value = raw.trim();
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Partial<DeviceDragPayload>;
    if (
      typeof parsed.kind === "string" &&
      (parsed.category === "effect" || parsed.category === "instrument")
    ) {
      return { kind: parsed.kind, category: parsed.category };
    }
  } catch {
    return { kind: value, category: "effect" };
  }
  return null;
}

function canDropDevice(payload: DeviceDragPayload, trackType: TrackType): boolean {
  if (payload.category === "effect") return true;
  return payload.kind === "drumSampler" ? trackType === "drum" : trackType === "instrument";
}

function deviceDisplayName(kind: string): string {
  if (kind === "simpleSynth") return t("browser.simpleSynth");
  if (kind === "drumSampler") return t("browser.drumSampler");
  return DEVICE_LABELS[kind] ?? kind;
}

function trackIdFromHit(hit: HitResult, project: Project): string | null {
  if (hit.kind === "track-header" || hit.kind === "empty") return hit.trackId;
  if (hit.kind === "clip") return project.clips[hit.clipId]?.trackId ?? null;
  return null;
}

function hasBackgroundLayoutChanged(
  previous: import("@/model/project").Project,
  next: import("@/model/project").Project,
): boolean {
  if (
    previous.meta.timeSig[0] !== next.meta.timeSig[0] ||
    previous.meta.timeSig[1] !== next.meta.timeSig[1] ||
    previous.tracks.length !== next.tracks.length ||
    previous.automation.length !== next.automation.length
  ) {
    return true;
  }
  for (let index = 0; index < next.tracks.length; index += 1) {
    const before = previous.tracks[index];
    const after = next.tracks[index];
    if (!before || !after || before.id !== after.id || before.height !== after.height) {
      return true;
    }
  }
  for (let index = 0; index < next.automation.length; index += 1) {
    const before = previous.automation[index];
    const after = next.automation[index];
    if (
      !before ||
      !after ||
      before.id !== after.id ||
      before.target.trackId !== after.target.trackId
    ) {
      return true;
    }
  }
  return false;
}
