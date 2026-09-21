import { Boxes, FolderOpen, PanelRight, SlidersHorizontal, WandSparkles } from "lucide-react";
import { useUiStore, type LeftTab } from "@/state/uiStore";
import { t } from "@/i18n";
import s from "./MediumRail.module.css";

const BROWSER_ITEMS: Array<{ id: LeftTab; label: string; icon: typeof FolderOpen }> = [
  { id: "samples", label: t("responsive.samplesBrowser"), icon: FolderOpen },
  { id: "instruments", label: t("responsive.instrumentsBrowser"), icon: Boxes },
  { id: "effects", label: t("responsive.effectsBrowser"), icon: SlidersHorizontal },
  { id: "templates", label: t("responsive.templatesBrowser"), icon: WandSparkles },
];

export function MediumRail() {
  const activeTab = useUiStore((state) => state.leftTab);
  const overlayPanel = useUiStore((state) => state.overlayPanel);
  const setLeftTab = useUiStore((state) => state.setLeftTab);
  const setOverlayPanel = useUiStore((state) => state.setOverlayPanel);

  return (
    <nav className={s.rail} aria-label={t("responsive.collapsedPanels")}>
      {BROWSER_ITEMS.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          className={activeTab === id && overlayPanel === "browser" ? s.active : ""}
          aria-label={label}
          aria-pressed={activeTab === id && overlayPanel === "browser"}
          title={label}
          onClick={() => {
            setLeftTab(id);
            setOverlayPanel("browser");
          }}
        >
          <Icon size={19} aria-hidden="true" />
        </button>
      ))}
      <span className={s.spacer} />
      <button
        type="button"
        className={overlayPanel === "inspector" ? s.active : ""}
        aria-label={t("responsive.openInspector")}
        aria-expanded={overlayPanel === "inspector"}
        title={t("workspace.inspector")}
        onClick={() => setOverlayPanel("inspector")}
      >
        <PanelRight size={19} aria-hidden="true" />
      </button>
    </nav>
  );
}
