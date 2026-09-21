import { describe, expect, it } from "vitest";
import { Float32CaptureAssembler } from "@/audio/recording/captureAssembler";

describe("Float32 recording capture assembly", () => {
  it("assembles transferred chunks without interleaving channels", () => {
    const assembler = new Float32CaptureAssembler("take-a", 48_000);
    expect(
      assembler.accept({
        type: "chunk",
        sessionId: "take-a",
        channels: [new Float32Array([0.1, 0.2]), new Float32Array([-0.1, -0.2])],
        frameCount: 2,
      }),
    ).toBe(true);
    assembler.accept({
      type: "chunk",
      sessionId: "take-a",
      channels: [new Float32Array([0.3]), new Float32Array([-0.3])],
      frameCount: 1,
    });

    const capture = assembler.assemble();
    expect(capture.frameCount).toBe(3);
    expect([...capture.channels[0]!]).toEqual(
      expect.arrayContaining([expect.closeTo(0.1), expect.closeTo(0.2), expect.closeTo(0.3)]),
    );
    expect([...capture.channels[1]!]).toEqual(
      expect.arrayContaining([expect.closeTo(-0.1), expect.closeTo(-0.2), expect.closeTo(-0.3)]),
    );
  });

  it("rejects stale sessions and malformed partial chunks", () => {
    const assembler = new Float32CaptureAssembler("current", 44_100);
    expect(
      assembler.accept({
        type: "chunk",
        sessionId: "stale",
        channels: [new Float32Array([1])],
        frameCount: 1,
      }),
    ).toBe(false);
    expect(
      assembler.accept({
        type: "chunk",
        sessionId: "current",
        channels: [new Float32Array([1])],
        frameCount: 2,
      }),
    ).toBe(false);
    expect(assembler.frameCount).toBe(0);
  });

  it("pads a channel that appears after mono chunks and a missing later channel", () => {
    const assembler = new Float32CaptureAssembler("take", 48_000);
    assembler.accept({
      type: "chunk",
      sessionId: "take",
      channels: [new Float32Array([1, 2])],
      frameCount: 2,
    });
    assembler.accept({
      type: "chunk",
      sessionId: "take",
      channels: [new Float32Array([3]), new Float32Array([4])],
      frameCount: 1,
    });
    assembler.accept({
      type: "chunk",
      sessionId: "take",
      channels: [new Float32Array([5])],
      frameCount: 1,
    });

    const capture = assembler.assemble();
    expect([...capture.channels[0]!]).toEqual([1, 2, 3, 5]);
    expect([...capture.channels[1]!]).toEqual([0, 0, 4, 0]);
  });
});
