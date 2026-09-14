import { ZoomIn, ZoomOut } from "lucide-react";
import { useUiStore, type MainView, type SnapValue } from "@/state/uiStore";
import { Timeline } from "@/ui/timeline/Timeline";
import { ClipLauncher } from "@/ui/launcher/ClipLauncher";
import { Mixer } from "@/ui/mixer/Mixer";
import { BottomPanel } from "./BottomPanel";
import type { LayoutMode } from "@/ui/responsive/layoutMode";
import s from "./MainArea.module.css";

const VIEWS: { id: MainView; label: string }[] = [
  { id: "timeline", label: "타임라인" },
  { id: "launcher", label: "클립 런처" },
  { id: "mixer", label: "믹서" },
];

const SNAP_OPTIONS: { id: SnapValue; label: string }[] = [
  { id: "bar", label: "마디" },
  { id: "beat", label: "박" },
  { id: "1/16", label: "1/16" },
];

interface MainAreaProps {
  layoutMode?: LayoutMode;
}

export function MainArea({ layoutMode: layoutModeOverride }: MainAreaProps) {
  const view = useUiStore((st) => st.mainView);
  const setView = useUiStore((st) => st.setMainView);
  const snap = useUiStore((st) => st.snap);
  const setSnap = useUiStore((st) => st.setSnap);
  const zoomX = useUiStore((st) => st.zoomX);
  const setZoom = useUiStore((st) => st.setZoom);
  const storedLayoutMode = useUiStore((state) => state.layoutMode);
  const compactView = useUiStore((state) => state.compactView);
  const layoutMode = layoutModeOverride ?? storedLayoutMode;
  const activeView = layoutMode === "compact" ? compactView : view;

  return (
    <div className={s.root}>
      <div className={s.tabs}>
        <div className={s.tabList} role="tablist" aria-label="주 작업 화면">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={view === v.id}
              aria-controls="main-workspace-panel"
              className={`${s.tab} ${view === v.id ? s.active : ""}`}
              onClick={() => setView(v.id)}
            >
              {v.label}
            </button>
          ))}
        </div>
        <div className={s.spacer} />
        {view === "timeline" ? (
          <>
            <label className={s.snapLabel} htmlFor="timeline-snap">
              스냅
            </label>
            <select
              id="timeline-snap"
              className={s.snap}
              value={snap}
              onChange={(e) => setSnap(e.target.value as SnapValue)}
            >
              {SNAP_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
            <div className={s.zoomBtns}>
              <button
                className={s.iconBtn}
                type="button"
                onClick={() => setZoom(zoomX / 1.25)}
                aria-label="줌 아웃"
              >
                <ZoomOut size={12} />
              </button>
              <button
                className={s.iconBtn}
                type="button"
                onClick={() => setZoom(zoomX * 1.25)}
                aria-label="줌 인"
              >
                <ZoomIn size={12} />
              </button>
            </div>
          </>
        ) : null}
      </div>
      <div
        className={s.content}
        id="main-workspace-panel"
        role="tabpanel"
        aria-label={
          activeView === "timeline"
            ? "타임라인"
            : activeView === "launcher"
              ? "클립 런처"
              : activeView === "mixer"
                ? "믹서"
                : "클립 에디터"
        }
      >
        {activeView === "timeline" ? <Timeline /> : null}
        {activeView === "launcher" ? <ClipLauncher /> : null}
        {activeView === "mixer" ? <Mixer /> : null}
        {activeView === "editor" ? <BottomPanel embedded /> : null}
      </div>
    </div>
  );
}
