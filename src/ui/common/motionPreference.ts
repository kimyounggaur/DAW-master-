let reducedMotionQuery: MediaQueryList | null | undefined;

export function prefersReducedMotion(): boolean {
  if (reducedMotionQuery === undefined) {
    reducedMotionQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
  }
  return reducedMotionQuery?.matches ?? false;
}

export function isMotionFrameDue(
  reduced: boolean,
  previousFrameMs: number | null,
  currentFrameMs: number,
  reducedIntervalMs = 100,
): boolean {
  return (
    !reduced || previousFrameMs === null || currentFrameMs - previousFrameMs >= reducedIntervalMs
  );
}
