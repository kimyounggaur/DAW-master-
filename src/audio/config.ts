/** How often the scheduler wakes to fill its lookahead window. */
export const LOOKAHEAD_INTERVAL_MS = 25;

/** Audio scheduled ahead of the current context time. */
export const SCHEDULE_AHEAD_S = 0.12;

/** Visual playhead updates are intentionally independent from React state. */
export const POSITION_UPDATE_HZ = 60;
export const POSITION_UPDATE_INTERVAL_MS = 1_000 / POSITION_UPDATE_HZ;
