import { useEffect, useSyncExternalStore } from "react";
import { useUiStore } from "@/state/uiStore";
import { getBrowserLayoutMode, type LayoutMode } from "./layoutMode";

function subscribeToViewport(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener("resize", onStoreChange);
  return () => window.removeEventListener("resize", onStoreChange);
}

function getServerLayoutMode(): LayoutMode {
  return "expanded";
}

export function useResponsiveLayout(): LayoutMode {
  const layoutMode = useSyncExternalStore(
    subscribeToViewport,
    getBrowserLayoutMode,
    getServerLayoutMode,
  );
  const setLayoutMode = useUiStore((state) => state.setLayoutMode);

  useEffect(() => setLayoutMode(layoutMode), [layoutMode, setLayoutMode]);
  return layoutMode;
}
