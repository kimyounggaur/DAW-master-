import { describe, expect, it } from "vitest";
import {
  createScheduleDedupe,
  makeScheduleKey,
  type ScheduleIdentity,
} from "@/audio/scheduleDedupe";

function identity(
  generation: number,
  event: string | number,
  track = "track-a",
): ScheduleIdentity {
  return {
    generation,
    source: "timeline",
    owner: "clip:1",
    event,
    track,
  };
}

describe("ScheduleDedupe", () => {
  it("builds one stable key from generation/source/owner/event/track", () => {
    expect(makeScheduleKey(identity(3, 64.25))).toBe(
      "3:timeline:clip%3A1:64.25:track-a",
    );
  });

  it("keeps a reserved token valid across a natural generation bump", () => {
    let generation = 7;
    const dedupe = createScheduleDedupe({ getGeneration: () => generation });
    const first = dedupe.reserve(identity(generation, "note:60"), 2.5);

    expect(first).not.toBeNull();
    expect(dedupe.reserve(identity(generation, "note:60"), 2.5)).toBeNull();
    expect(first && dedupe.isTokenCurrent(first)).toBe(true);

    generation += 1;
    expect(first && dedupe.isTokenCurrent(first)).toBe(true);
    expect(dedupe.reserve(identity(generation - 1, "late"), 2.6)).toBeNull();

    const next = dedupe.reserve(identity(generation, "note:60"), 2.6);
    expect(next).not.toBeNull();
    expect(next && dedupe.isTokenCurrent(next)).toBe(true);
  });

  it("can reserve an earlier natural-loop namespace in the same command epoch", () => {
    let current = 8;
    let floor = 7;
    const dedupe = createScheduleDedupe({
      getGeneration: () => current,
      isGenerationValid: (generation) =>
        generation >= floor && generation <= current,
    });

    expect(dedupe.reserve(identity(7, "pre-wrap"), 2.5)).not.toBeNull();
    floor = 9;
    current = 9;
    expect(dedupe.reserve(identity(8, "old-command"), 3)).toBeNull();
  });

  it("makes an outstanding async token stale when a command clears reservations", () => {
    const generation = 7;
    const dedupe = createScheduleDedupe({ getGeneration: () => generation });
    const token = dedupe.reserve(identity(generation, "async"), 2.5, {
      pending: true,
    });

    expect(token && dedupe.isTokenCurrent(token)).toBe(true);
    dedupe.clear();
    expect(token && dedupe.isTokenCurrent(token)).toBe(false);
    expect(token && dedupe.resolve(token, 12)).toBe(false);
  });

  it("does not let an old async token release a newer reservation", () => {
    const generation = 2;
    const dedupe = createScheduleDedupe({ getGeneration: () => generation });
    const first = dedupe.reserve(identity(generation, 1), 1);
    expect(first).not.toBeNull();
    if (!first) return;

    dedupe.clearTrack("track-a");
    const next = dedupe.reserve(identity(generation, 1), 1.1);
    expect(next).not.toBeNull();

    expect(dedupe.release(first)).toBe(false);
    expect(next && dedupe.isTokenCurrent(next)).toBe(true);
  });

  it("collects entries older than two seconds only on every 128th tick", () => {
    const generation = 1;
    const dedupe = createScheduleDedupe({ getGeneration: () => generation });
    dedupe.reserve(identity(generation, "old"), 7.99);
    dedupe.reserve(identity(generation, "boundary"), 8);
    dedupe.reserve(identity(generation, "recent"), 9.5);

    for (let tick = 1; tick < 128; tick += 1) {
      expect(dedupe.tick(10)).toBe(0);
    }
    expect(dedupe.size).toBe(3);

    expect(dedupe.tick(10)).toBe(1);
    expect(dedupe.size).toBe(2);
    expect(dedupe.has(identity(generation, "boundary"))).toBe(true);
    expect(dedupe.has(identity(generation, "recent"))).toBe(true);
  });

  it("keeps pending async work before its TTL and collects it after resolving", () => {
    const generation = 1;
    const dedupe = createScheduleDedupe({
      getGeneration: () => generation,
      gcEveryTicks: 1,
    });
    const token = dedupe.reserve(identity(generation, "decode"), 1, {
      pending: true,
    });
    if (!token) throw new Error("fixture reservation failed");

    expect(dedupe.tick(31)).toBe(0);
    expect(dedupe.isTokenCurrent(token)).toBe(true);

    expect(dedupe.resolve(token)).toBe(true);
    expect(dedupe.tick(31)).toBe(1);
    expect(dedupe.isTokenCurrent(token)).toBe(false);
  });

  it("expires an unresolved async reservation after the configurable pending TTL", () => {
    const generation = 1;
    const dedupe = createScheduleDedupe({
      getGeneration: () => generation,
      gcEveryTicks: 1,
      maxPendingSeconds: 0.5,
    });
    const token = dedupe.reserve(identity(generation, "stuck-decode"), 10, {
      pending: true,
    });
    if (!token) throw new Error("fixture reservation failed");

    expect(dedupe.tick(10.5)).toBe(0);
    expect(dedupe.isTokenCurrent(token)).toBe(true);

    expect(dedupe.tick(10.501)).toBe(1);
    expect(dedupe.isTokenCurrent(token)).toBe(false);
    expect(dedupe.resolve(token, 20)).toBe(false);
  });

  it("retains long events until their end plus the sliding retention window", () => {
    const generation = 1;
    const dedupe = createScheduleDedupe({
      getGeneration: () => generation,
      gcEveryTicks: 1,
    });
    dedupe.reserve(identity(generation, "long"), 1, { retainUntil: 30 });

    expect(dedupe.tick(20)).toBe(0);
    expect(dedupe.tick(32)).toBe(0);
    expect(dedupe.tick(32.001)).toBe(1);
  });

  it("clears and counts reservations by track", () => {
    const generation = 4;
    const dedupe = createScheduleDedupe({ getGeneration: () => generation });
    dedupe.reserve(identity(generation, 1, "track-a"), 0);
    dedupe.reserve(identity(generation, 2, "track-a"), 0);
    dedupe.reserve(identity(generation, 1, "track-b"), 0);

    expect(dedupe.size).toBe(3);
    expect(dedupe.sizeForTrack("track-a")).toBe(2);
    expect(dedupe.clearTrack("track-a")).toBe(2);
    expect(dedupe.size).toBe(1);
    expect(dedupe.clear()).toBe(1);
    expect(dedupe.size).toBe(0);
  });

  it("clears only one track's future lookahead reservations", () => {
    const generation = 4;
    const dedupe = createScheduleDedupe({ getGeneration: () => generation });
    dedupe.reserve(identity(generation, 1, "track-a"), 2);
    dedupe.reserve(identity(generation, 2, "track-a"), 3);
    dedupe.reserve(identity(generation, 3, "track-a"), 4);
    dedupe.reserve(identity(generation, 2, "track-b"), 3);

    expect(dedupe.clearTrackFrom("track-a", 3)).toBe(2);
    expect(dedupe.has(identity(generation, 1, "track-a"))).toBe(true);
    expect(dedupe.has(identity(generation, 2, "track-b"))).toBe(true);
    expect(dedupe.size).toBe(2);
  });

  it("keeps a five-minute scheduling run bounded", () => {
    const generation = 9;
    const dedupe = createScheduleDedupe({ getGeneration: () => generation });
    const ticksPerSecond = 40;
    const totalTicks = 5 * 60 * ticksPerSecond;

    for (let tick = 0; tick < totalTicks; tick += 1) {
      const now = tick / ticksPerSecond;
      dedupe.reserve(identity(generation, tick), now + 0.1);
      dedupe.tick(now);
    }

    expect(dedupe.size).toBeLessThan(2_000);
  });
});
