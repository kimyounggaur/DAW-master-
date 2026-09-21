import {
  AudioLines,
  Blocks,
  FolderOpen,
  PanelRight,
  ListMusic,
  SlidersHorizontal,
} from "lucide-react";
import { useUiStore } from "@/state/uiStore";
import { t } from "@/i18n";
import type { CompactView } from "./layoutMode";
import s from "./MobileNavigation.module.css";

const VIEW_ITEMS: Array<{
  id: CompactView;
  label: string;
  icon: typeof AudioLines;
}> = [
  { id: "timeline", label: t("workspace.timeline"), icon: AudioLines },
  { id: "launcher", label: t("responsive.launcher"), icon: Blocks },
  { id: "mixer", label: t("workspace.mixer"), icon: SlidersHorizontal },
  { id: "editor", label: t("responsive.editor"), icon: ListMusic },
];

export function MobileNavigation() {
  const activeView = useUiStore((state) => state.compactView);
  const overlayPanel = useUiStore((state) => state.overlayPanel);
  const setCompactView = useUiStore((state) => state.setCompactView);
  const setOverlayPanel = useUiStore((state) => state.setOverlayPanel);

  return (
    <nav className={s.nav} aria-label={t("responsive.mobileWorkspace")}>
      <button
        type="button"
        className={overlayPanel === "browser" ? s.active : ""}
        aria-label={t("responsive.openBrowser")}
        aria-expanded={overlayPanel === "browser"}
        onClick={() => setOverlayPanel("browser")}
      >
        <FolderOpen size={19} aria-hidden="true" />
        <span>{t("workspace.browser")}</span>
      </button>
      {VIEW_ITEMS.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          className={activeView === id ? s.active : ""}
          aria-pressed={activeView === id}
          onClick={() => {
            setOverlayPanel(null);
            setCompactView(id);
          }}
        >
          <Icon size={19} aria-hidden="true" />
          <span>{label}</span>
        </button>
      ))}
      <button
        type="button"
        className={overlayPanel === "inspector" ? s.active : ""}
        aria-label={t("responsive.openInspector")}
        aria-expanded={overlayPanel === "inspector"}
        onClick={() => setOverlayPanel("inspector")}
      >
        <PanelRight size={19} aria-hidden="true" />
        <span>{t("responsive.properties")}</span>
      </button>
    </nav>
  );
}
