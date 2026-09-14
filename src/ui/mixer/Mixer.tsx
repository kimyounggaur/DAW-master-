import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { ChannelStrip } from "./ChannelStrip";
import { isPerfOverlayEnabled, recordRender } from "@/lib/perf";
import s from "./Mixer.module.css";

const PERF_ENABLED = isPerfOverlayEnabled();

export function Mixer() {
  if (PERF_ENABLED) recordRender("Mixer");
  const tracks = useProjectStore((state) => state.project.tracks);
  const addTrack = useProjectStore((state) => state.addTrack);
  const selectTrack = useUiStore((state) => state.selectTrack);
  const master = tracks.find((track) => track.type === "master");
  const nonMaster = tracks.filter((track) => track.type !== "master");
  const routingTargets = tracks.filter(
    (track) => track.type === "bus" || track.type === "master",
  );

  const createBus = (): void => {
    const busId = addTrack("bus");
    selectTrack(busId);
  };

  return (
    <div className={s.root}>
      <div className={s.toolbar}>
        <button type="button" className={s.addBus} onClick={createBus}>
          + Bus
        </button>
        <span className={s.toolbarHint}>Pre/Post send와 Master 출력을 여기서 조절합니다.</span>
      </div>
      <div className={s.strips}>
        {nonMaster.map((track) => (
          <ChannelStrip key={track.id} track={track} routingTargets={routingTargets} />
        ))}
        {master ? (
          <>
            <div className={s.masterDivider} aria-hidden="true" />
            <ChannelStrip key={master.id} track={master} routingTargets={routingTargets} />
          </>
        ) : null}
      </div>
    </div>
  );
}
