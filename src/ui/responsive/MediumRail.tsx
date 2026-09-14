import { Boxes, FolderOpen, PanelRight, SlidersHorizontal, WandSparkles } from "lucide-react";
import { useUiStore, type LeftTab } from "@/state/uiStore";
import s from "./MediumRail.module.css";

const BROWSER_ITEMS: Array<{ id: LeftTab; label: string; icon: typeof FolderOpen }> = [
  { id: "samples", label: "샘플 브라우저", icon: FolderOpen },
  { id: "instruments", label: "악기 브라우저", icon: Boxes },
  { id: "effects", label: "이펙트 브라우저", icon: SlidersHorizontal },
  { id: "templates", label: "템플릿 브라우저", icon: WandSparkles },
];

export function MediumRail() {
  const activeTab = useUiStore((state) => state.leftTab);
  const overlayPanel = useUiStore((state) => state.overlayPanel);
  const setLeftTab = useUiStore((state) => state.setLeftTab);
  const setOverlayPanel = useUiStore((state) => state.setOverlayPanel);

  return (
    <nav className={s.rail} aria-label="접힌 사이드 패널">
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
        aria-label="인스펙터 열기"
        aria-expanded={overlayPanel === "inspector"}
        title="인스펙터"
        onClick={() => setOverlayPanel("inspector")}
      >
        <PanelRight size={19} aria-hidden="true" />
      </button>
    </nav>
  );
}
