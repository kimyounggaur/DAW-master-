import { primarySelectedClipId, useUiStore, type BottomTab } from "@/state/uiStore";
import { useProjectStore } from "@/state/projectStore";
import { StepSequencer } from "@/ui/stepSequencer/StepSequencer";
import { PianoRoll } from "@/ui/pianoRoll/PianoRoll";
import { DeviceChain } from "@/ui/inspector/DeviceChain";
import { AutomationEditor } from "@/ui/automation/AutomationEditor";
import { t } from "@/i18n";
import s from "./BottomPanel.module.css";

const TABS: { id: BottomTab; label: string }[] = [
  { id: "device", label: t("editor.deviceChain") },
  { id: "pattern", label: t("editor.pattern") },
  { id: "piano", label: t("editor.pianoRoll") },
  { id: "automation", label: t("editor.automation") },
];

interface BottomPanelProps {
  embedded?: boolean;
}

export function BottomPanel({ embedded = false }: BottomPanelProps) {
  const tab = useUiStore((st) => st.bottomTab);
  const setTab = useUiStore((st) => st.setBottomTab);
  const panelVisible = useUiStore((st) => st.bottomVisible);
  const setVisible = useUiStore((st) => st.setBottomVisible);
  const selectedClipId = useUiStore(primarySelectedClipId);
  const clip = useProjectStore((st) => (selectedClipId ? st.project.clips[selectedClipId] : null));
  const visible = embedded || panelVisible;

  if (!visible) {
    return (
      <div className={s.root}>
        <div className={s.tabs}>
          <span className={s.tab}>{t("editor.collapsed")}</span>
          <div className={s.spacer} />
          <button
            className={s.collapse}
            type="button"
            aria-expanded="false"
            onClick={() => setVisible(true)}
          >
            {t("editor.expand")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={`${s.root} ${embedded ? s.embedded : ""}`}>
      <div className={s.tabs}>
        <div className={s.tabList} role="tablist" aria-label={t("editor.region")}>
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              aria-controls="bottom-editor-panel"
              className={`${s.tab} ${tab === t.id ? s.active : ""}`}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className={s.spacer} />
        {!embedded ? (
          <button
            className={s.collapse}
            type="button"
            aria-expanded="true"
            onClick={() => setVisible(false)}
          >
            {t("editor.collapse")}
          </button>
        ) : null}
      </div>
      <div
        className={s.content}
        id="bottom-editor-panel"
        role="tabpanel"
        aria-label={TABS.find((item) => item.id === tab)?.label}
      >
        {tab === "device" ? <DeviceChain /> : null}
        {tab === "pattern" &&
          (clip && clip.type === "pattern" ? (
            <StepSequencer clipId={clip.id} />
          ) : (
            <div className={s.placeholder}>{t("editor.selectPattern")}</div>
          ))}
        {tab === "piano" &&
          (clip && clip.type === "midi" ? (
            <PianoRoll clipId={clip.id} />
          ) : (
            <div className={s.placeholder}>{t("editor.selectMidi")}</div>
          ))}
        {tab === "automation" ? <AutomationEditor /> : null}
      </div>
    </div>
  );
}
