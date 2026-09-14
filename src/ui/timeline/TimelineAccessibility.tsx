import type { KeyboardEvent } from "react";
import type { Project } from "@/model/project";
import type { SnapValue } from "@/state/uiStore";
import { beatsToBarPos } from "@/model/time";
import { useHistoryStore } from "@/state/historyStore";
import { useMissingSamplesStore } from "@/state/missingSamplesStore";
import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { clipTypeForTrack, isClipTrackCompatible } from "./ClipDragHandler";
import type { TimelineAccessibilityFocus } from "./TimelineCanvas";
import s from "./Timeline.module.css";

type MoveDirection = "left" | "right" | "up" | "down";

export interface AccessibleClipMove {
  readonly startBeat: number;
  readonly trackId: string;
}

interface Props {
  onFocusChange: (focus: TimelineAccessibilityFocus | null) => void;
}

export function resolveAccessibleClipMove(
  project: Project,
  clipId: string,
  direction: MoveDirection,
  snap: SnapValue,
): AccessibleClipMove | null {
  const clip = project.clips[clipId];
  if (!clip) return null;
  if (direction === "left" || direction === "right") {
    const step = snap === "bar" ? project.meta.timeSig[0] : snap === "beat" ? 1 : 0.25;
    return {
      startBeat: Math.max(0, clip.startBeat + (direction === "left" ? -step : step)),
      trackId: clip.trackId,
    };
  }
  const sourceIndex = project.tracks.findIndex((track) => track.id === clip.trackId);
  const increment = direction === "up" ? -1 : 1;
  for (
    let index = sourceIndex + increment;
    index >= 0 && index < project.tracks.length;
    index += increment
  ) {
    const target = project.tracks[index];
    if (target && isClipTrackCompatible(clip.type, target.type)) {
      return { startBeat: clip.startBeat, trackId: target.id };
    }
  }
  return { startBeat: clip.startBeat, trackId: clip.trackId };
}

export function TimelineAccessibility({ onFocusChange }: Props) {
  const project = useProjectStore((state) => state.project);
  const selectedTrackId = useUiStore((state) => state.selectedTrackId);
  const selectedClipIds = useUiStore((state) => state.selectedClipIds);
  const snap = useUiStore((state) => state.snap);
  const missingSampleIds = useMissingSamplesStore((state) => state.missingSampleIds);

  const openClipEditor = (clipId: string): void => {
    const clip = useProjectStore.getState().project.clips[clipId];
    if (!clip) return;
    const ui = useUiStore.getState();
    ui.selectTrack(clip.trackId);
    ui.selectClips([clip.id], "replace");
    ui.setBottomTab(
      clip.type === "pattern" ? "pattern" : clip.type === "midi" ? "piano" : "device",
    );
  };

  const onClipKeyDown = (event: KeyboardEvent<HTMLButtonElement>, clipId: string): void => {
    const keyToDirection: Partial<Record<string, MoveDirection>> = {
      ArrowLeft: "left",
      ArrowRight: "right",
      ArrowUp: "up",
      ArrowDown: "down",
    };
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      openClipEditor(clipId);
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      event.stopPropagation();
      useHistoryStore.getState().pushBefore("키보드로 클립 삭제");
      useProjectStore.getState().deleteClips([clipId]);
      useUiStore.getState().selectClips([], "replace");
      onFocusChange(null);
      return;
    }
    const direction = keyToDirection[event.key];
    if (!direction) return;
    const currentProject = useProjectStore.getState().project;
    const move = resolveAccessibleClipMove(currentProject, clipId, direction, snap);
    const clip = currentProject.clips[clipId];
    if (!move || !clip || (move.startBeat === clip.startBeat && move.trackId === clip.trackId))
      return;
    event.preventDefault();
    event.stopPropagation();
    useHistoryStore.getState().pushBefore("키보드로 클립 이동");
    useProjectStore.getState().updateClips([
      {
        clipId,
        patch: { startBeat: move.startBeat, trackId: move.trackId },
      },
    ]);
    const ui = useUiStore.getState();
    ui.selectTrack(move.trackId);
    ui.selectClips([clipId], "replace");
    onFocusChange({ trackId: move.trackId, clipId });
  };

  const createClip = (trackId: string): void => {
    const current = useProjectStore.getState().project;
    const track = current.tracks.find((candidate) => candidate.id === trackId);
    const clipType = track ? clipTypeForTrack(track.type) : null;
    if (!track || !clipType) return;
    useHistoryStore.getState().pushBefore("키보드로 클립 만들기");
    const clipId = useProjectStore
      .getState()
      .addClip(track.id, clipType, 0, current.meta.timeSig[0]);
    const ui = useUiStore.getState();
    ui.selectTrack(track.id);
    ui.selectClips([clipId], "replace");
    ui.setBottomTab(clipType === "pattern" ? "pattern" : clipType === "midi" ? "piano" : "device");
  };

  return (
    <div className={s.srOnly} role="group" aria-label="타임라인 접근성 탐색 목록">
      <p id="timeline-keyboard-help">
        탭 키로 트랙과 클립을 이동합니다. 엔터 키로 편집하고 화살표 키로 클립을 옮깁니다.
      </p>
      <ul aria-describedby="timeline-keyboard-help">
        {project.tracks.map((track) => (
          <li key={track.id}>
            <button
              type="button"
              data-a11y-track={track.id}
              aria-pressed={selectedTrackId === track.id}
              aria-label={`${track.name} 트랙, ${track.timelineClips.length}개 클립`}
              onFocus={() => onFocusChange({ trackId: track.id, clipId: null })}
              onBlur={() => onFocusChange(null)}
              onClick={() => useUiStore.getState().selectTrack(track.id)}
            >
              {track.name} 트랙
            </button>
            {track.timelineClips.length > 0 ? (
              <ul>
                {track.timelineClips.flatMap((clipId) => {
                  const clip = project.clips[clipId];
                  if (!clip) return [];
                  const position = beatsToBarPos(clip.startBeat, project.meta.timeSig);
                  const missing = clip.type === "audio" && missingSampleIds.has(clip.sampleId);
                  const label = `${clip.name} 클립, ${position.bar}마디 ${position.beat}박, 길이 ${clip.lengthBeats.toFixed(2)}박${missing ? ", 샘플 없음" : ""}`;
                  return [
                    <li key={clip.id}>
                      <button
                        type="button"
                        data-a11y-clip={clip.id}
                        aria-label={label}
                        aria-pressed={selectedClipIds.has(clip.id)}
                        onFocus={() => onFocusChange({ trackId: track.id, clipId: clip.id })}
                        onBlur={() => onFocusChange(null)}
                        onClick={() => {
                          const ui = useUiStore.getState();
                          ui.selectTrack(track.id);
                          ui.selectClips([clip.id], "replace");
                        }}
                        onKeyDown={(event) => onClipKeyDown(event, clip.id)}
                      >
                        {label}
                      </button>
                    </li>,
                  ];
                })}
              </ul>
            ) : null}
            {track.type === "instrument" || track.type === "drum" ? (
              <button
                type="button"
                data-a11y-create-clip={track.id}
                aria-label={`${track.name} 트랙에 클립 만들기`}
                onFocus={() => onFocusChange({ trackId: track.id, clipId: null })}
                onBlur={() => onFocusChange(null)}
                onClick={() => createClip(track.id)}
              >
                클립 만들기
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
