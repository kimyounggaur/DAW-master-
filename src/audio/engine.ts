import { t } from "@/i18n";

type Cleanup = () => void;

class Engine {
  ctx: AudioContext | null = null;
  /** Final mix input. The project's real master strip feeds this node. */
  master: GainNode | null = null;
  /** Global-source ingress (for example, the metronome). Routed into master. */
  bus: GainNode | null = null;
  softClipper: WaveShaperNode | null = null;
  private inited = false;
  private resumeListeners = new Set<() => void>();
  private clipperWet: GainNode | null = null;
  private clipperDry: GainNode | null = null;
  private busTarget: AudioNode | null = null;
  private softClipperBypassed = false;

  async init(): Promise<void> {
    if (this.inited && this.ctx && this.ctx.state !== "closed") {
      if (this.ctx.state === "suspended") await this.ctx.resume();
      return;
    }
    const Ctx = (window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext);
    if (!Ctx) throw new Error(t("audio.webAudioUnsupported"));
    const ctx = new Ctx({ latencyHint: "interactive" });
    const master = ctx.createGain();
    master.gain.value = 1;
    const bus = ctx.createGain();
    bus.gain.value = 1;
    const softClipper = ctx.createWaveShaper();
    softClipper.curve = createSoftClipCurve();
    softClipper.oversample = "4x";
    const clipperWet = ctx.createGain();
    const clipperDry = ctx.createGain();
    clipperWet.gain.value = this.softClipperBypassed ? 0 : 1;
    clipperDry.gain.value = this.softClipperBypassed ? 1 : 0;

    bus.connect(master);
    master.connect(softClipper);
    softClipper.connect(clipperWet);
    master.connect(clipperDry);
    clipperWet.connect(ctx.destination);
    clipperDry.connect(ctx.destination);
    this.ctx = ctx;
    this.master = master;
    this.bus = bus;
    this.softClipper = softClipper;
    this.clipperWet = clipperWet;
    this.clipperDry = clipperDry;
    this.busTarget = master;
    this.inited = true;
    if (ctx.state === "suspended") await ctx.resume();
    for (const fn of this.resumeListeners) fn();
  }

  async resume(): Promise<void> {
    if (this.ctx && this.ctx.state === "suspended") await this.ctx.resume();
  }

  async suspend(): Promise<void> {
    if (this.ctx && this.ctx.state === "running") await this.ctx.suspend();
  }

  get sampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  get currentTime(): number {
    return this.ctx?.currentTime ?? 0;
  }

  get isReady(): boolean {
    return this.inited && this.ctx !== null;
  }

  onReady(cb: () => void): Cleanup {
    this.resumeListeners.add(cb);
    if (this.isReady) cb();
    return () => this.resumeListeners.delete(cb);
  }

  setMasterDb(db: number): void {
    if (!this.master) return;
    this.master.gain.setTargetAtTime(dbToLinear(db), this.currentTime, 0.01);
  }

  /**
   * Route engine-level sources through the project's real master strip.
   * Passing null restores the safe direct-to-final fallback.
   */
  routeBusTo(destination: AudioNode | null): void {
    const bus = this.bus;
    const fallback = this.master;
    if (!bus || !fallback) return;
    const target = destination ?? fallback;
    if (this.busTarget === target) return;
    try {
      bus.disconnect();
    } catch {
      // A newly-created or test double bus may not have a connection yet.
    }
    bus.connect(target);
    this.busTarget = target;
  }

  setSoftClipperBypass(bypassed: boolean): void {
    this.softClipperBypassed = bypassed;
    const wet = this.clipperWet;
    const dry = this.clipperDry;
    const ctx = this.ctx;
    if (!wet || !dry || !ctx) return;
    wet.gain.setTargetAtTime(bypassed ? 0 : 1, ctx.currentTime, 0.008);
    dry.gain.setTargetAtTime(bypassed ? 1 : 0, ctx.currentTime, 0.008);
  }

  get isSoftClipperBypassed(): boolean {
    return this.softClipperBypassed;
  }
}

export const engine = new Engine();

export function dbToLinear(db: number): number {
  if (db <= -60) return 0;
  return Math.pow(10, db / 20);
}

export function linearToDb(linear: number): number {
  if (linear <= 0.0001) return -60;
  return 20 * Math.log10(linear);
}

export function createSoftClipCurve(size = 2048): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(size);
  const normalization = Math.tanh(1.5);
  for (let i = 0; i < size; i += 1) {
    const x = (i / (size - 1)) * 2 - 1;
    curve[i] = Math.tanh(1.5 * x) / normalization;
  }
  return curve;
}
