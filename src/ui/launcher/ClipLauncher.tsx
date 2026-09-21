import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { useLauncherStore } from "@/state/launcherStore";
import { newId } from "@/lib/id";
import { AlertTriangle } from "lucide-react";
import { useMissingSamplesStore } from "@/state/missingSamplesStore";
import { t } from "@/i18n";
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

  const activateSlot = (trackId: string, sceneIndex: number, immediate: boolean): void => {
    const track = tracks.find((candidate) => candidate.id === trackId);
    if (!track) return;
    const clipId = track.launcherSlots[sceneIndex];
    if (!clipId) {
      // create empty pattern/midi/audio depending on type
      const type: "pattern" | "midi" | "audio" =
        track.type === "drum" ? "pattern" : track.type === "instrument" ? "midi" : "audio";
      if (type === "audio") {
        useUiStore.getState().showToast(t("launcher.audioDropHint"), "info");
        return;
      }
      const newClipId = newId();
      addClip(trackId, type, 0, 4, {
        id: newClipId,
        name: `${track.name} ${sceneIndex + 1}`,
      });
      const justAdded = useProjectStore.getState().project.clips;
      const realId = Object.values(justAdded).find(
        (c) => c.trackId === trackId && c.name === `${track.name} ${sceneIndex + 1}`,
      )?.id;
      if (realId) setLauncherSlot(trackId, sceneIndex, realId);
      return;
    }
    useUiStore.getState().selectClip(clipId);
    queueLaunch([{ trackId, clipId }], { immediate, beatsPerBar });
  };

  return (
    <div className={s.root} role="region" aria-label={t("workspace.clipLauncher")}>
      <div className={s.grid} style={{ ["--cols" as string]: tracks.length }}>
        <div className={s.headerCell}>{t("launcher.scene")}</div>
        {tracks.map((track) => (
          <div
            key={track.id}
            className={s.headerCell}
            style={{ borderTop: `3px solid ${track.color}` }}
          >
            {track.name}
          </div>
        ))}
        <div className={s.headerCell}>{t("launcher.master")}</div>

        {scenes.map((scene, sIdx) => (
          <div key={scene.id} style={{ display: "contents" }}>
            <div className={s.sceneHeader}>
              <span>{scene.name}</span>
              <button
                type="button"
                className={s.sceneLaunch}
                onClick={() => launchScene(sIdx)}
                title={t("launcher.sceneLaunch")}
                aria-label={t("launcher.playScene", { scene: scene.name })}
              >
                ▶
              </button>
            </div>
            {tracks.map((track) => {
              const clipId = track.launcherSlots[sIdx];
              const clip = clipId ? clips[clipId] : null;
              const isPlaying = active[track.id]?.clipId === clipId && clipId != null;
              const isPending = pending[track.id]?.clipId === clipId && clipId != null;
              const isMissing = clip?.type === "audio" && missingSampleIds.has(clip.sampleId);
              return (
                <button
                  type="button"
                  key={track.id + "-" + sIdx}
                  className={`${s.cell} ${clip ? s.filled : ""} ${isPlaying ? s.playing : ""} ${isPending ? s.pending : ""} ${isMissing ? s.missing : ""}`}
                  onClick={(event) =>
                    activateSlot(track.id, sIdx, event.ctrlKey || event.metaKey)
                  }
                  aria-label={t("launcher.slotLabel", {
                    track: track.name,
                    scene: scene.name,
                    clip: clip?.name ?? t("launcher.emptySlot"),
                    playing: isPlaying ? t("launcher.playingSuffix") : "",
                    pending: isPending ? t("launcher.pendingSuffix") : "",
                    missing: isMissing ? t("launcher.missingSuffix") : "",
                  })}
                  aria-pressed={isPlaying}
                  aria-busy={isPending}
                  title={
                    isMissing
                      ? t("launcher.missingTitle", { name: clip.name })
                      : clip
                        ? t("launcher.immediateTitle", { name: clip.name })
                        : t("launcher.createTitle")
                  }
                >
                  {clip ? (
                    <>
                      <span className={s.cellName}>{clip.name}</span>
                      {isPlaying ? (
                        <span className={s.stateText}>{t("launcher.playing")}</span>
                      ) : null}
                      {isPending ? (
                        <span className={s.stateText}>{t("launcher.pending")}</span>
                      ) : null}
                      {isMissing ? (
                        <AlertTriangle
                          className={s.missingIcon}
                          size={14}
                          aria-label={t("launcher.sampleMissing")}
                        />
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
                aria-label={t("launcher.stopScene", { scene: scene.name })}
              >
                {t("launcher.stop")}
              </button>
            </div>
          </div>
        ))}
      </div>
      <div style={{ marginTop: 12, fontSize: 11, color: "var(--fg-2)" }}>
        {t("launcher.hint")}
      </div>
    </div>
  );
}
