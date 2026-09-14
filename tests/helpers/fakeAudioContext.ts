export type FakeNodeKind =
  | "destination"
  | "gain"
  | "oscillator"
  | "bufferSource"
  | "stereoPanner"
  | "biquadFilter"
  | "analyser"
  | "convolver"
  | "dynamicsCompressor"
  | "delay"
  | "waveShaper";

export interface FakeNodeCreation {
  id: number;
  kind: FakeNodeKind;
}

export interface FakeConnectionCall {
  fromId: number;
  toId: number | null;
}

export interface FakeDisconnectCall {
  nodeId: number;
}

export type FakeAudioParamMethod =
  | "setValueAtTime"
  | "linearRampToValueAtTime"
  | "exponentialRampToValueAtTime"
  | "setTargetAtTime"
  | "cancelScheduledValues"
  | "cancelAndHoldAtTime";

export interface FakeAudioParamCall {
  method: FakeAudioParamMethod;
  value?: number;
  time: number;
  timeConstant?: number;
}

export interface FakeStartCall {
  when: number;
  offset?: number;
  duration?: number;
}

export interface FakeStopCall {
  when?: number;
}

export class FakeAudioParam {
  value: number;
  readonly calls: FakeAudioParamCall[] = [];

  constructor(initialValue = 0) {
    this.value = initialValue;
  }

  setValueAtTime(value: number, startTime: number): AudioParam {
    this.value = value;
    this.calls.push({ method: "setValueAtTime", value, time: startTime });
    return this.asAudioParam();
  }

  linearRampToValueAtTime(value: number, endTime: number): AudioParam {
    this.value = value;
    this.calls.push({ method: "linearRampToValueAtTime", value, time: endTime });
    return this.asAudioParam();
  }

  exponentialRampToValueAtTime(value: number, endTime: number): AudioParam {
    this.value = value;
    this.calls.push({ method: "exponentialRampToValueAtTime", value, time: endTime });
    return this.asAudioParam();
  }

  setTargetAtTime(target: number, startTime: number, timeConstant: number): AudioParam {
    this.value = target;
    this.calls.push({
      method: "setTargetAtTime",
      value: target,
      time: startTime,
      timeConstant,
    });
    return this.asAudioParam();
  }

  cancelScheduledValues(cancelTime: number): AudioParam {
    this.calls.push({ method: "cancelScheduledValues", time: cancelTime });
    return this.asAudioParam();
  }

  cancelAndHoldAtTime(cancelTime: number): AudioParam {
    this.calls.push({ method: "cancelAndHoldAtTime", time: cancelTime });
    return this.asAudioParam();
  }

  setValueCurveAtTime(): AudioParam {
    return this.asAudioParam();
  }

  asAudioParam(): AudioParam {
    return this as unknown as AudioParam;
  }
}

interface FakeNodeIdentity {
  id: number;
}

export class FakeAudioNode {
  readonly id: number;
  readonly kind: FakeNodeKind;
  readonly context: FakeAudioContext;
  disconnectCount = 0;

  constructor(context: FakeAudioContext, kind: FakeNodeKind) {
    this.context = context;
    this.kind = kind;
    this.id = context.registerNode(kind);
  }

  connect<T extends object>(destination: T): T {
    const identity = destination as Partial<FakeNodeIdentity>;
    this.context.connectionCalls.push({
      fromId: this.id,
      toId: typeof identity.id === "number" ? identity.id : null,
    });
    return destination;
  }

  disconnect(): void {
    this.disconnectCount += 1;
    this.context.disconnectCalls.push({ nodeId: this.id });
  }

  asAudioNode(): AudioNode {
    return this as unknown as AudioNode;
  }
}

export class FakeGainNode extends FakeAudioNode {
  readonly gain = new FakeAudioParam(1);

  constructor(context: FakeAudioContext) {
    super(context, "gain");
  }

  asGainNode(): GainNode {
    return this as unknown as GainNode;
  }
}

export class FakeOscillatorNode extends FakeAudioNode {
  type: OscillatorType = "sine";
  readonly frequency = new FakeAudioParam(440);
  readonly detune = new FakeAudioParam(0);
  readonly startCalls: FakeStartCall[] = [];
  readonly stopCalls: FakeStopCall[] = [];

  constructor(context: FakeAudioContext) {
    super(context, "oscillator");
  }

  start(when = 0): void {
    this.startCalls.push({ when });
  }

  stop(when?: number): void {
    this.stopCalls.push(when === undefined ? {} : { when });
  }

  asOscillatorNode(): OscillatorNode {
    return this as unknown as OscillatorNode;
  }
}

export class FakeAudioBufferSourceNode extends FakeAudioNode {
  buffer: AudioBuffer | null = null;
  readonly playbackRate = new FakeAudioParam(1);
  readonly detune = new FakeAudioParam(0);
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  onended: (() => void) | null = null;
  readonly startCalls: FakeStartCall[] = [];
  readonly stopCalls: FakeStopCall[] = [];

  constructor(context: FakeAudioContext) {
    super(context, "bufferSource");
  }

  start(when = 0, offset?: number, duration?: number): void {
    const call: FakeStartCall = { when };
    if (offset !== undefined) call.offset = offset;
    if (duration !== undefined) call.duration = duration;
    this.startCalls.push(call);
  }

  stop(when?: number): void {
    this.stopCalls.push(when === undefined ? {} : { when });
  }

  finish(): void {
    this.onended?.();
  }

  asAudioBufferSourceNode(): AudioBufferSourceNode {
    return this as unknown as AudioBufferSourceNode;
  }
}

export class FakeStereoPannerNode extends FakeAudioNode {
  readonly pan = new FakeAudioParam(0);

  constructor(context: FakeAudioContext) {
    super(context, "stereoPanner");
  }

  asStereoPannerNode(): StereoPannerNode {
    return this as unknown as StereoPannerNode;
  }
}

export class FakeBiquadFilterNode extends FakeAudioNode {
  type: BiquadFilterType = "lowpass";
  readonly frequency = new FakeAudioParam(350);
  readonly detune = new FakeAudioParam(0);
  readonly Q = new FakeAudioParam(1);
  readonly gain = new FakeAudioParam(0);

  constructor(context: FakeAudioContext) {
    super(context, "biquadFilter");
  }

  asBiquadFilterNode(): BiquadFilterNode {
    return this as unknown as BiquadFilterNode;
  }
}

export class FakeAnalyserNode extends FakeAudioNode {
  fftSize = 2048;
  minDecibels = -100;
  maxDecibels = -30;
  smoothingTimeConstant = 0.8;

  constructor(context: FakeAudioContext) {
    super(context, "analyser");
  }

  getFloatTimeDomainData(target: Float32Array): void {
    target.fill(0);
  }

  asAnalyserNode(): AnalyserNode {
    return this as unknown as AnalyserNode;
  }
}

export class FakeConvolverNode extends FakeAudioNode {
  buffer: AudioBuffer | null = null;
  normalize = true;

  constructor(context: FakeAudioContext) {
    super(context, "convolver");
  }

  asConvolverNode(): ConvolverNode {
    return this as unknown as ConvolverNode;
  }
}

export class FakeDynamicsCompressorNode extends FakeAudioNode {
  readonly threshold = new FakeAudioParam(-24);
  readonly knee = new FakeAudioParam(30);
  readonly ratio = new FakeAudioParam(12);
  readonly attack = new FakeAudioParam(0.003);
  readonly release = new FakeAudioParam(0.25);
  reduction = 0;

  constructor(context: FakeAudioContext) {
    super(context, "dynamicsCompressor");
  }

  asDynamicsCompressorNode(): DynamicsCompressorNode {
    return this as unknown as DynamicsCompressorNode;
  }
}

export class FakeDelayNode extends FakeAudioNode {
  readonly delayTime = new FakeAudioParam(0);

  constructor(context: FakeAudioContext) {
    super(context, "delay");
  }

  asDelayNode(): DelayNode {
    return this as unknown as DelayNode;
  }
}

export class FakeWaveShaperNode extends FakeAudioNode {
  curve: Float32Array | null = null;
  oversample: OverSampleType = "none";

  constructor(context: FakeAudioContext) {
    super(context, "waveShaper");
  }

  asWaveShaperNode(): WaveShaperNode {
    return this as unknown as WaveShaperNode;
  }
}

export class FakeAudioBuffer {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  readonly duration: number;
  private readonly channelData: Float32Array[];

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channelData = Array.from(
      { length: numberOfChannels },
      () => new Float32Array(length),
    );
  }

  getChannelData(channel: number): Float32Array {
    const data = this.channelData[channel];
    if (!data) throw new RangeError(`channel ${channel} is out of range`);
    return data;
  }

  copyFromChannel(
    destination: Float32Array,
    channelNumber: number,
    bufferOffset = 0,
  ): void {
    const source = this.getChannelData(channelNumber);
    destination.set(source.subarray(bufferOffset, bufferOffset + destination.length));
  }

  copyToChannel(source: Float32Array, channelNumber: number, bufferOffset = 0): void {
    this.getChannelData(channelNumber).set(source, bufferOffset);
  }

  asAudioBuffer(): AudioBuffer {
    return this as unknown as AudioBuffer;
  }
}

export class FakeAudioContext {
  currentTime = 0;
  readonly sampleRate: number;
  state: AudioContextState = "running";
  readonly nodeCreations: FakeNodeCreation[] = [];
  readonly connectionCalls: FakeConnectionCall[] = [];
  readonly disconnectCalls: FakeDisconnectCall[] = [];
  readonly gains: FakeGainNode[] = [];
  readonly bufferSources: FakeAudioBufferSourceNode[] = [];
  readonly oscillators: FakeOscillatorNode[] = [];
  readonly destination: AudioDestinationNode;
  private nextNodeId = 1;

  constructor(sampleRate = 48_000) {
    this.sampleRate = sampleRate;
    const destination = new FakeAudioNode(this, "destination");
    this.destination = destination as unknown as AudioDestinationNode;
  }

  registerNode(kind: FakeNodeKind): number {
    const id = this.nextNodeId;
    this.nextNodeId += 1;
    this.nodeCreations.push({ id, kind });
    return id;
  }

  advance(seconds: number): void {
    if (!Number.isFinite(seconds) || seconds < 0) {
      throw new RangeError("seconds must be a finite, non-negative number");
    }
    this.currentTime += seconds;
  }

  createGain(): GainNode {
    const node = new FakeGainNode(this);
    this.gains.push(node);
    return node.asGainNode();
  }

  createOscillator(): OscillatorNode {
    const node = new FakeOscillatorNode(this);
    this.oscillators.push(node);
    return node.asOscillatorNode();
  }

  createBufferSource(): AudioBufferSourceNode {
    const node = new FakeAudioBufferSourceNode(this);
    this.bufferSources.push(node);
    return node.asAudioBufferSourceNode();
  }

  createStereoPanner(): StereoPannerNode {
    return new FakeStereoPannerNode(this).asStereoPannerNode();
  }

  createBiquadFilter(): BiquadFilterNode {
    return new FakeBiquadFilterNode(this).asBiquadFilterNode();
  }

  createAnalyser(): AnalyserNode {
    return new FakeAnalyserNode(this).asAnalyserNode();
  }

  createConvolver(): ConvolverNode {
    return new FakeConvolverNode(this).asConvolverNode();
  }

  createDynamicsCompressor(): DynamicsCompressorNode {
    return new FakeDynamicsCompressorNode(this).asDynamicsCompressorNode();
  }

  createDelay(): DelayNode {
    return new FakeDelayNode(this).asDelayNode();
  }

  createWaveShaper(): WaveShaperNode {
    return new FakeWaveShaperNode(this).asWaveShaperNode();
  }

  createBuffer(numberOfChannels: number, length: number, sampleRate: number): AudioBuffer {
    return new FakeAudioBuffer(numberOfChannels, length, sampleRate).asAudioBuffer();
  }

  async decodeAudioData(audioData: ArrayBuffer): Promise<AudioBuffer> {
    const length = Math.max(1, Math.floor(audioData.byteLength / 4));
    return this.createBuffer(1, length, this.sampleRate);
  }

  async resume(): Promise<void> {
    this.state = "running";
  }

  async suspend(): Promise<void> {
    this.state = "suspended";
  }

  async close(): Promise<void> {
    this.state = "closed";
  }

  asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }
}

export function createFakeAudioContext(sampleRate = 48_000): FakeAudioContext {
  return new FakeAudioContext(sampleRate);
}
