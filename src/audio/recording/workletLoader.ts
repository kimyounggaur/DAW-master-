const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

export function loadFloat32RecorderWorklet(context: AudioContext): Promise<void> {
  const existing = loadedContexts.get(context);
  if (existing) return existing;

  const attempt = context.audioWorklet
    .addModule(new URL("../worklets/float32Recorder.worklet.ts", import.meta.url))
    .catch((error: unknown) => {
      if (loadedContexts.get(context) === attempt) loadedContexts.delete(context);
      throw error;
    });
  loadedContexts.set(context, attempt);
  return attempt;
}
