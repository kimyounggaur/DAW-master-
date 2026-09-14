import {
  AudioLines,
  Blocks,
  FolderOpen,
  PanelRight,
  ListMusic,
  SlidersHorizontal,
} from "lucide-react";
import { useUiStore } from "@/state/uiStore";
import type { CompactView } from "./layoutMode";
import s from "./MobileNavigation.module.css";

const VIEW_ITEMS: Array<{
  id: CompactView;
  label: string;
  icon: typeof AudioLines;
}> = [
  { id: "timeline", label: "타임라인", icon: AudioLines },
  { id: "launcher", label: "런처", icon: Blocks },
  { id: "mixer", label: "믹서", icon: SlidersHorizontal },
  { id: "editor", label: "에디터", icon: ListMusic },
];

export function MobileNavigation() {
  const activeView = useUiStore((state) => state.compactView);
  const overlayPanel = useUiStore((state) => state.overlayPanel);
  const setCompactView = useUiStore((state) => state.setCompactView);
  const setOverlayPanel = useUiStore((state) => state.setOverlayPanel);

  return (
    <nav className={s.nav} aria-label="모바일 작업 화면">
      <button
        type="button"
        className={overlayPanel === "browser" ? s.active : ""}
        aria-label="브라우저 열기"
        aria-expanded={overlayPanel === "browser"}
        onClick={() => setOverlayPanel("browser")}
      >
        <FolderOpen size={19} aria-hidden="true" />
        <span>브라우저</span>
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
        aria-label="인스펙터 열기"
        aria-expanded={overlayPanel === "inspector"}
        onClick={() => setOverlayPanel("inspector")}
      >
        <PanelRight size={19} aria-hidden="true" />
        <span>속성</span>
      </button>
    </nav>
  );
}
