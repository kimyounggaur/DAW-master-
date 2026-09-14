import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { useLauncherStore } from "@/state/launcherStore";
import { newId } from "@/lib/id";
import { AlertTriangle } from "lucide-react";
import { useMissingSamplesStore } from "@/state/missingSamplesStore";
import s from "./ClipLauncher.module.css";

export function ClipLauncher() {
  const tracks = useProjectStore((st) => st.project.tracks).filter((t) => t.type !== "master");
  const scenes = useProjectStore((st) => st.project.scenes);
  const clips = useProjectStore((st) => st.project.clips);
  const timeSig = useProjectStore((st) => st.project.meta.timeSig);
  const setLauncherSlot = useProjectStore((st) => st.setLauncherSlot);
  const addClip = useProjectStore((st) => st.addClip);
  const active = useLauncherStore((st) => st.active);
  const pending = useLauncherStore((st) => st.pending);
  const queueLaunch = useLauncherStore((st) => st.queueLaunch);
  const queueStopAll = useLauncherStore((st) => st.queueStopAll);
  const missingSampleIds = useMissingSamplesStore((state) => state.missingSampleIds);
  const beatsPerBar = timeSig[0];

  const launchScene = (sceneIndex: number): void => {
    queueLaunch(
      tracks.map((track) => ({
        trackId: track.id,
        clipId: track.launcherSlots[sceneIndex] ?? null,
      })),
      { immediate: false, beatsPerBar },
    );
  };

  const onSlotClick = (trackId: string, sceneIndex: number, ev: React.MouseEvent) => {
    const t = tracks.find((x) => x.id === trackId);
    if (!t) return;
    const clipId = t.launcherSlots[sceneIndex];
    if (!clipId) {
      // create empty pattern/midi/audio depending on type
      const type: "pattern" | "midi" | "audio" =
        t.type === "drum" ? "pattern" : t.type === "instrument" ? "midi" : "audio";
      if (type === "audio") {
        useUiStore.getState().showToast("오디오 클립은 파일 드롭으로 만드세요", "info");
        return;
      }
      const newClipId = newId();
      addClip(trackId, type, 0, 4, { id: newClipId, name: `${t.name} ${sceneIndex + 1}` });
      const justAdded = useProjectStore.getState().project.clips;
      const realId = Object.values(justAdded).find(
        (c) => c.trackId === trackId && c.name === `${t.name} ${sceneIndex + 1}`,
      )?.id;
      if (realId) setLauncherSlot(trackId, sceneIndex, realId);
      return;
    }
    useUiStore.getState().selectClip(clipId);
    queueLaunch([{ trackId, clipId }], { immediate: ev.ctrlKey || ev.metaKey, beatsPerBar });
  };

  return (
    <div className={s.root} role="region" aria-label="클립 런처">
      <div className={s.grid} style={{ ["--cols" as string]: tracks.length }}>
        <div className={s.headerCell}>Scene</div>
        {tracks.map((t) => (
          <div key={t.id} className={s.headerCell} style={{ borderTop: `3px solid ${t.color}` }}>
            {t.name}
          </div>
        ))}
        <div className={s.headerCell}>Master</div>

        {scenes.map((scene, sIdx) => (
          <div key={scene.id} style={{ display: "contents" }}>
            <div className={s.sceneHeader}>
              <span>{scene.name}</span>
              <button
                type="button"
                className={s.sceneLaunch}
                onClick={() => launchScene(sIdx)}
                title="씬 런치"
                aria-label={`${scene.name} 전체 재생`}
              >
                ▶
              </button>
            </div>
            {tracks.map((t) => {
              const clipId = t.launcherSlots[sIdx];
              const clip = clipId ? clips[clipId] : null;
              const isPlaying = active[t.id]?.clipId === clipId && clipId != null;
              const isPending = pending[t.id]?.clipId === clipId && clipId != null;
              const isMissing = clip?.type === "audio" && missingSampleIds.has(clip.sampleId);
              return (
                <button
                  type="button"
                  key={t.id + "-" + sIdx}
                  className={`${s.cell} ${clip ? s.filled : ""} ${isPlaying ? s.playing : ""} ${isPending ? s.pending : ""} ${isMissing ? s.missing : ""}`}
                  onClick={(ev) => onSlotClick(t.id, sIdx, ev)}
                  aria-label={`${t.name}, ${scene.name}, ${clip?.name ?? "빈 슬롯"}${isPlaying ? ", 재생 중" : ""}${isPending ? ", 재생 대기 중" : ""}${isMissing ? ", 샘플 없음" : ""}`}
                  aria-pressed={isPlaying}
                  aria-busy={isPending}
                  title={
                    isMissing
                      ? `${clip.name} — 샘플 없음`
                      : clip
                        ? `${clip.name} (Ctrl+클릭: 즉시)`
                        : "비어있음 (클릭으로 생성)"
                  }
                >
                  {clip ? (
                    <>
                      <span className={s.cellName}>{clip.name}</span>
                      {isPlaying ? <span className={s.stateText}>▶ 재생</span> : null}
                      {isPending ? <span className={s.stateText}>… 대기</span> : null}
                      {isMissing ? (
                        <AlertTriangle className={s.missingIcon} size={14} aria-label="샘플 없음" />
                      ) : null}
                    </>
                  ) : (
                    <span className={s.empty}>+</span>
                  )}
                </button>
              );
            })}
            <div className={s.masterCol}>
              <button
                type="button"
                className={s.sceneLaunch}
                style={{ width: "100%", borderRadius: 4 }}
                onClick={() => queueStopAll(tracks.map((track) => track.id))}
                aria-label={`${scene.name}의 모든 클립 정지`}
              >
                Stop
              </button>
            </div>
          </div>
        ))}
      </div>
      <div style={{ marginTop: 12, fontSize: 11, color: "var(--fg-2)" }}>
        클릭 = 다음 마디에서 launch · Ctrl+클릭 = 즉시 · ▶ = 씬 launch
      </div>
    </div>
  );
}
