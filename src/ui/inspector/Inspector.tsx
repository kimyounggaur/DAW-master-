import s from "@/ui/layout/RightInspector.module.css";
import type { AudioClip, Clip } from "@/model/clip";
import { useProjectStore } from "@/state/projectStore";
import { primarySelectedClipId, useUiStore } from "@/state/uiStore";
import { t } from "@/i18n";
import { DEVICE_LABELS } from "@/audio/devices/registry";
import type { Track } from "@/model/track";

const AUDIO_GAIN_DB_MIN = -60;
const AUDIO_GAIN_DB_MAX = 12;
const AUDIO_OFFSET_BEATS_MAX = 4096;
const AUDIO_PITCH_SEMITONES_MIN = -24;
const AUDIO_PITCH_SEMITONES_MAX = 24;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function updateBoundedNumber(
  value: number,
  min: number,
  max: number,
  update: (value: number) => void,
): void {
  if (!Number.isFinite(value)) return;
  update(clamp(value, min, max));
}

function trackTypeLabel(type: Track["type"]): string {
  return t(`track.type.${type}`);
}

export function Inspector() {
  const selectedTrackId = useUiStore((st) => st.selectedTrackId);
  const selectedClipId = useUiStore(primarySelectedClipId);
  const project = useProjectStore((st) => st.project);

  const clip = selectedClipId ? project.clips[selectedClipId] : null;
  const track = selectedTrackId ? project.tracks.find((t) => t.id === selectedTrackId) : null;

  if (clip) return <ClipInspector clipId={clip.id} />;
  if (track) return <TrackInspector trackId={track.id} />;
  return <ProjectInspector />;
}

function ProjectInspector() {
  const project = useProjectStore((st) => st.project);
  const setBpm = useProjectStore((st) => st.setBpm);
  const setLengthBars = useProjectStore((st) => st.setLengthBars);

  return (
    <>
      <div className={s.section}>{t("inspector.project")}</div>
      <div className={s.row}>
        <label>{t("inspector.title")}</label>
        <span>{project.meta.title}</span>
      </div>
      <div className={s.row}>
        <label>{t("inspector.bpm")}</label>
        <input
          type="number"
          min={20}
          max={300}
          value={project.meta.bpm}
          onChange={(e) => setBpm(Number(e.target.value))}
        />
      </div>
      <div className={s.row}>
        <label>{t("inspector.timeSignature")}</label>
        <span>
          {project.meta.timeSig[0]}/{project.meta.timeSig[1]}
        </span>
      </div>
      <div className={s.row}>
        <label>{t("inspector.key")}</label>
        <span>
          {project.meta.key.tonic} {project.meta.key.scale}
        </span>
      </div>
      <div className={s.row}>
        <label>{t("inspector.lengthBars")}</label>
        <input
          type="number"
          min={4}
          max={256}
          value={project.arrangement.lengthBars}
          onChange={(e) => setLengthBars(Number(e.target.value))}
        />
      </div>
      <div className={s.row}>
        <label>{t("inspector.trackCount")}</label>
        <span>{project.tracks.length}</span>
      </div>
      <div className={s.placeholder} style={{ marginTop: 16 }}>
        {t("inspector.selectionHint")}
      </div>
    </>
  );
}

function TrackInspector({ trackId }: { trackId: string }) {
  const track = useProjectStore((st) => st.project.tracks.find((t) => t.id === trackId));
  const renameTrack = useProjectStore((st) => st.renameTrack);
  if (!track) return <div className={s.placeholder}>{t("inspector.trackNotFound")}</div>;

  return (
    <>
      <div className={s.section}>{t("inspector.track")}</div>
      <div className={s.row}>
        <label>{t("inspector.name")}</label>
        <input value={track.name} onChange={(e) => renameTrack(track.id, e.target.value)} />
      </div>
      <div className={s.row}>
        <label>{t("inspector.type")}</label>
        <span>{trackTypeLabel(track.type)}</span>
      </div>
      <div className={s.row}>
        <label>{t("inspector.color")}</label>
        <span style={{ display: "inline-block", width: 14, height: 14, background: track.color, borderRadius: 3 }} />
      </div>
      <div className={s.section}>{t("editor.deviceChain")}</div>
      {track.devices.length === 0 ? (
        <div className={s.placeholder}>{t("inspector.noEffects")}</div>
      ) : (
        track.devices.map((d) => (
          <div key={d.id} className={s.card}>
            <div className={s.cardHeader}>
              <span className={s.title}>{DEVICE_LABELS[d.kind] ?? d.kind}</span>
            </div>
          </div>
        ))
      )}
    </>
  );
}

function ClipInspector({ clipId }: { clipId: string }) {
  const clip = useProjectStore((st) => st.project.clips[clipId]);
  const moveClip = useProjectStore((st) => st.moveClip);
  const resizeClip = useProjectStore((st) => st.resizeClip);
  const updateClip = useProjectStore((st) => st.updateClip);

  if (!clip) return <div className={s.placeholder}>{t("inspector.clipNotFound")}</div>;

  const update = (patch: Partial<Clip>) => updateClip(clip.id, patch);

  return (
    <>
      <div className={s.section}>{t("inspector.clipType", { type: clip.type })}</div>
      <div className={s.row}>
        <label htmlFor="clip-name">{t("inspector.name")}</label>
        <input id="clip-name" value={clip.name} onChange={(e) => update({ name: e.target.value })} />
      </div>
      <div className={s.row}>
        <label htmlFor="clip-start-beat">{t("inspector.startBeat")}</label>
        <input
          id="clip-start-beat"
          type="number"
          min={0}
          step={0.25}
          value={clip.startBeat}
          onChange={(e) => moveClip(clip.id, Number(e.target.value))}
        />
      </div>
      <div className={s.row}>
        <label htmlFor="clip-length-beats">{t("inspector.lengthBeats")}</label>
        <input
          id="clip-length-beats"
          type="number"
          min={0.25}
          step={0.25}
          value={clip.lengthBeats}
          onChange={(e) => resizeClip(clip.id, Number(e.target.value))}
        />
      </div>
      <div className={s.row}>
        <label htmlFor="clip-loop">{t("inspector.loop")}</label>
        <input
          id="clip-loop"
          type="checkbox"
          checked={clip.loop}
          onChange={(e) => update({ loop: e.target.checked })}
        />
      </div>
      {clip.type === "audio" ? (
        <AudioClipControls clip={clip} update={update} />
      ) : null}
    </>
  );
}

function AudioClipControls({
  clip,
  update,
}: {
  clip: AudioClip;
  update: (patch: Partial<Clip>) => void;
}) {
  const maxFadeBeats = Math.max(0, clip.lengthBeats);

  return (
    <>
      <div className={s.section}>{t("inspector.audio")}</div>
      <div className={s.row}>
        <label htmlFor="audio-clip-gain">{t("inspector.gainDb")}</label>
        <input
          id="audio-clip-gain"
          type="number"
          min={AUDIO_GAIN_DB_MIN}
          max={AUDIO_GAIN_DB_MAX}
          step={0.5}
          value={clip.gainDb}
          onChange={(event) =>
            updateBoundedNumber(
              event.currentTarget.valueAsNumber,
              AUDIO_GAIN_DB_MIN,
              AUDIO_GAIN_DB_MAX,
              (gainDb) => update({ gainDb }),
            )
          }
        />
      </div>
      <div className={s.row}>
        <label htmlFor="audio-clip-offset">{t("inspector.sourceOffset")}</label>
        <input
          id="audio-clip-offset"
          type="number"
          min={0}
          max={AUDIO_OFFSET_BEATS_MAX}
          step={0.25}
          value={clip.offsetBeats}
          onChange={(event) =>
            updateBoundedNumber(
              event.currentTarget.valueAsNumber,
              0,
              AUDIO_OFFSET_BEATS_MAX,
              (offsetBeats) => update({ offsetBeats }),
            )
          }
        />
      </div>
      <div className={s.row}>
        <label htmlFor="audio-clip-fade-in">{t("inspector.fadeIn")}</label>
        <input
          id="audio-clip-fade-in"
          type="number"
          min={0}
          max={maxFadeBeats}
          step={0.125}
          value={clip.fadeInBeats}
          onChange={(event) =>
            updateBoundedNumber(
              event.currentTarget.valueAsNumber,
              0,
              maxFadeBeats,
              (fadeInBeats) => update({ fadeInBeats }),
            )
          }
        />
      </div>
      <div className={s.row}>
        <label htmlFor="audio-clip-fade-out">{t("inspector.fadeOut")}</label>
        <input
          id="audio-clip-fade-out"
          type="number"
          min={0}
          max={maxFadeBeats}
          step={0.125}
          value={clip.fadeOutBeats}
          onChange={(event) =>
            updateBoundedNumber(
              event.currentTarget.valueAsNumber,
              0,
              maxFadeBeats,
              (fadeOutBeats) => update({ fadeOutBeats }),
            )
          }
        />
      </div>
      <div className={s.row}>
        <label htmlFor="audio-clip-pitch">{t("inspector.pitch")}</label>
        <input
          id="audio-clip-pitch"
          type="number"
          min={AUDIO_PITCH_SEMITONES_MIN}
          max={AUDIO_PITCH_SEMITONES_MAX}
          step={1}
          value={clip.pitchSemitones}
          aria-describedby="audio-clip-pitch-note"
          onChange={(event) =>
            updateBoundedNumber(
              event.currentTarget.valueAsNumber,
              AUDIO_PITCH_SEMITONES_MIN,
              AUDIO_PITCH_SEMITONES_MAX,
              (pitchSemitones) => update({ pitchSemitones }),
            )
          }
        />
      </div>
      <p id="audio-clip-pitch-note" className={s.notice} role="note">
        {t("inspector.varispeedNotice")}
      </p>
    </>
  );
}
