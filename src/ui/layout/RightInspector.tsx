import { Inspector } from "@/ui/inspector/Inspector";
import { MidiInputSettings } from "@/ui/recording/MidiInputSettings";
import { RecordingSettings } from "@/ui/recording/RecordingSettings";
import { t } from "@/i18n";
import s from "./RightInspector.module.css";

export function RightInspector() {
  return (
    <div className={s.root}>
      <div className={s.header}>{t("workspace.inspector")}</div>
      <div className={s.content}>
        <Inspector />
        <div className={s.inputSettings}>
          <RecordingSettings />
          <MidiInputSettings />
        </div>
      </div>
    </div>
  );
}
