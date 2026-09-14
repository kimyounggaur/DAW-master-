/// <reference lib="webworker" />

import {
  decodeProjectBundle,
  encodeProjectBundle,
  type ProjectBundleSample,
} from "../storage/projectBundleCodec";
import type { Project } from "../model/project";

type Request =
  | {
      type: "encode";
      project: Project;
      samples: ProjectBundleSample[];
      sampleIds: string[];
      createdAt: number;
    }
  | { type: "decode"; data: ArrayBuffer };

const scope: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (event: MessageEvent<Request>) => {
  try {
    if (event.data.type === "encode") {
      const bytes = Uint8Array.from(
        encodeProjectBundle(event.data.project, event.data.samples, event.data.createdAt, {
          sampleIds: event.data.sampleIds,
          onProgress: (fraction) => scope.postMessage({ type: "progress", fraction }),
        }),
      );
      scope.postMessage({ type: "encoded", data: bytes.buffer }, [bytes.buffer]);
      return;
    }
    const bundle = decodeProjectBundle(new Uint8Array(event.data.data), {
      onProgress: (fraction) => scope.postMessage({ type: "progress", fraction }),
    });
    scope.postMessage(
      { type: "decoded", bundle },
      bundle.samples.map((sample) => sample.data),
    );
  } catch (error) {
    scope.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : "Project bundle operation failed.",
    });
  }
};

export {};
