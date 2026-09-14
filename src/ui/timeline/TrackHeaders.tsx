import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { HEADER_W, RULER_H } from "./timelineGeom";
import s from "./TrackHeaders.module.css";

export function TrackHeaders() {
  const tracks = useProjectStore((st) => st.project.tracks);
  const scrollY = useUiStore((st) => st.scrollY);
  const selectedTrackId = useUiStore((st) => st.selectedTrackId);
  const updateMixer = useProjectStore((st) => st.updateTrackMixer);
  const renameTrack = useProjectStore((st) => st.renameTrack);
  const selectTrack = useUiStore((st) => st.selectTrack);

  let y = 0;
  return (
    <div
      className={s.layer}
      style={{
        top: RULER_H,
        width: HEADER_W,
      }}
      role="group"
      aria-label="트랙 헤더"
    >
      <div className={s.content} style={{ transform: `translateY(${-scrollY}px)` }}>
        {tracks.map((t) => {
          const rowY = y;
          y += t.height;
          return (
            <div
              key={t.id}
              className={`${s.row} ${selectedTrackId === t.id ? s.selected : ""}`}
              style={{ top: rowY, height: t.height }}
              onPointerDown={() => selectTrack(t.id)}
            >
              <div className={s.color} style={{ background: t.color }} />
              <input
                className={s.name}
                value={t.name}
                aria-label={`${t.name} 트랙 이름`}
                onChange={(e) => renameTrack(t.id, e.target.value)}
                onClick={(e) => e.stopPropagation()}
              />
              <div className={s.controls}>
                <button
                  type="button"
                  className={`${s.btn} ${t.mixer.muted ? s.muted : ""}`}
                  title="음소거"
                  aria-label={`${t.name} 음소거 ${t.mixer.muted ? "켜짐" : "꺼짐"}`}
                  aria-pressed={t.mixer.muted}
                  onClick={(e) => {
                    e.stopPropagation();
                    updateMixer(t.id, { muted: !t.mixer.muted });
                  }}
                >
                  {t.mixer.muted ? "M ✓" : "M"}
                </button>
                <button
                  type="button"
                  className={`${s.btn} ${t.mixer.soloed ? s.soloed : ""}`}
                  title="솔로"
                  aria-label={`${t.name} 솔로 ${t.mixer.soloed ? "켜짐" : "꺼짐"}`}
                  aria-pressed={t.mixer.soloed}
                  onClick={(e) => {
                    e.stopPropagation();
                    updateMixer(t.id, { soloed: !t.mixer.soloed });
                  }}
                >
                  {t.mixer.soloed ? "S ✓" : "S"}
                </button>
                {(t.type === "audio" || t.type === "instrument" || t.type === "drum") && (
                  <button
                    type="button"
                    className={`${s.btn} ${s.recordBtn} ${t.mixer.armed ? s.armed : ""}`}
                    title="녹음 대기"
                    aria-label={`${t.name} 녹음 대기 ${t.mixer.armed ? "켜짐" : "꺼짐"}`}
                    aria-pressed={t.mixer.armed}
                    onClick={(e) => {
                      e.stopPropagation();
                      updateMixer(t.id, { armed: !t.mixer.armed });
                    }}
                  >
                    {t.mixer.armed ? "R ●" : "R"}
                  </button>
                )}
              </div>
              {t.height >= 56 && (
                <div className={s.faderWrap}>
                  <input
                    className={s.fader}
                    type="range"
                    min={-60}
                    max={6}
                    step={0.1}
                    value={t.mixer.volumeDb}
                    aria-label={`${t.name} 볼륨`}
                    aria-valuetext={
                      t.mixer.volumeDb <= -60
                        ? "음소거 수준"
                        : `${t.mixer.volumeDb.toFixed(1)} 데시벨`
                    }
                    onChange={(e) => updateMixer(t.id, { volumeDb: Number(e.target.value) })}
                    onClick={(e) => e.stopPropagation()}
                  />
                </div>
              )}
              {t.height >= 56 && (
                <div className={s.panWrap}>
                  <span>P</span>
                  <input
                    className={s.pan}
                    type="range"
                    min={-1}
                    max={1}
                    step={0.01}
                    value={t.mixer.pan}
                    aria-label={`${t.name} 팬`}
                    aria-valuetext={
                      t.mixer.pan === 0
                        ? "가운데"
                        : t.mixer.pan < 0
                          ? `왼쪽 ${Math.round(Math.abs(t.mixer.pan) * 100)} 퍼센트`
                          : `오른쪽 ${Math.round(t.mixer.pan * 100)} 퍼센트`
                    }
                    onChange={(e) => updateMixer(t.id, { pan: Number(e.target.value) })}
                    onClick={(e) => e.stopPropagation()}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
