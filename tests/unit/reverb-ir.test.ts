import { beforeEach, describe, expect, it } from "vitest";
import { createReverb } from "@/audio/devices/reverb";
import {
  clearReverbIrCache,
  generateReverbIrData,
  getReverbIrCacheKeys,
  makeReverbIrSpec,
  materializeReverbIr,
  REVERB_IR_CACHE_LIMIT,
} from "@/audio/devices/reverbIr";
import {
  createFakeAudioContext,
  type FakeConvolverNode,
} from "../helpers/fakeAudioContext";

describe("reverb impulse responses", () => {
  beforeEach(() => {
    clearReverbIrCache();
  });

  it("generates identical samples for an identical normalized key", () => {
    const first = generateReverbIrData(makeReverbIrSpec(1, 1.004, 100));
    const second = generateReverbIrData(makeReverbIrSpec(1, 1.001, 100));

    expect(first.key).toBe("1:1.00:100");
    expect([...first.channels[0]]).toEqual([...second.channels[0]]);
    expect([...first.channels[1]]).toEqual([...second.channels[1]]);
  });

  it("keeps only the twelve most recently used impulse buffers", () => {
    const context = createFakeAudioContext(100);
    for (let index = 0; index <= REVERB_IR_CACHE_LIMIT; index += 1) {
      const spec = makeReverbIrSpec(0, 0.2 + index * 0.01, context.sampleRate);
      materializeReverbIr(context.asAudioContext(), generateReverbIrData(spec));
    }

    const keys = getReverbIrCacheKeys();
    expect(keys).toHaveLength(REVERB_IR_CACHE_LIMIT);
    expect(keys).not.toContain("0:0.20:100");
    expect(keys.at(-1)).toBe("0:0.32:100");
  });

  it("does not replace the impulse when only mix changes", () => {
    const context = createFakeAudioContext(100);
    const convolvers: FakeConvolverNode[] = [];
    const originalCreateConvolver = context.createConvolver.bind(context);
    context.createConvolver = () => {
      const node = originalCreateConvolver();
      convolvers.push(node as unknown as FakeConvolverNode);
      return node;
    };

    const reverb = createReverb(context.asAudioContext());
    const convolver = convolvers[0];
    expect(convolver).toBeDefined();
    if (!convolver) throw new Error("Expected reverb convolver");
    const initial = convolver.buffer;
    reverb.set("mix", 0.8);
    expect(convolver.buffer).toBe(initial);

    reverb.set("size", 1.5);
    expect(convolver.buffer).not.toBe(initial);
    const resized = convolver.buffer;
    reverb.set("size", 1.501);
    expect(convolver.buffer).toBe(resized);
    reverb.dispose();
  });
});
