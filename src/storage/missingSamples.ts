import type { Project } from "@/model/project";
import { hasSample, putSample, sha256 } from "./opfs";

export interface MissingSampleDependencies {
  sampleExists: (sampleId: string) => Promise<boolean>;
  hashFile: (file: Blob) => Promise<string>;
  storeFile: (file: Blob, originalName: string) => Promise<string>;
}

export interface RelinkCandidate {
  expectedSampleId: string;
  actualSampleId: string;
  file: File;
  matches: boolean;
}

export type RelinkResult =
  | { status: "mismatch"; candidate: RelinkCandidate }
  | {
      status: "linked";
      expectedSampleId: string;
      storedSampleId: string;
      manual: boolean;
    };

export interface SampleReferenceUpdate {
  clipId: string;
  replacementSampleId: string;
}

export const defaultMissingSampleDependencies: MissingSampleDependencies = {
  sampleExists: hasSample,
  hashFile: sha256,
  storeFile: putSample,
};

export function referencedSampleIds(project: Readonly<Project>): string[] {
  const ids = new Set<string>();
  for (const clip of Object.values(project.clips)) {
    if (clip.type === "audio" && clip.sampleId) ids.add(clip.sampleId);
  }
  return [...ids].sort();
}

/** Primitive selector value that remains stable across unrelated project edits. */
export function sampleReferenceSignature(project: Readonly<Project>): string {
  return JSON.stringify(referencedSampleIds(project));
}

/** Check all unique references in parallel without decoding sample audio. */
export async function findMissingSampleIds(
  project: Readonly<Project>,
  dependencies: MissingSampleDependencies = defaultMissingSampleDependencies,
): Promise<Set<string>> {
  const ids = referencedSampleIds(project);
  const presence = await Promise.all(
    ids.map(async (sampleId) => ({
      sampleId,
      exists: await dependencies.sampleExists(sampleId),
    })),
  );
  return new Set(
    presence.filter((entry) => !entry.exists).map((entry) => entry.sampleId),
  );
}

export async function inspectRelinkFile(
  expectedSampleId: string,
  file: File,
  dependencies: MissingSampleDependencies = defaultMissingSampleDependencies,
): Promise<RelinkCandidate> {
  const actualSampleId = await dependencies.hashFile(file);
  return {
    expectedSampleId,
    actualSampleId,
    file,
    matches: actualSampleId === expectedSampleId,
  };
}

export async function inspectRelinkFiles(
  expectedSampleIds: ReadonlySet<string>,
  files: readonly File[],
  dependencies: MissingSampleDependencies = defaultMissingSampleDependencies,
): Promise<RelinkCandidate[]> {
  return Promise.all(
    files.map(async (file) => {
      const actualSampleId = await dependencies.hashFile(file);
      return {
        expectedSampleId: expectedSampleIds.has(actualSampleId)
          ? actualSampleId
          : "",
        actualSampleId,
        file,
        matches: expectedSampleIds.has(actualSampleId),
      };
    }),
  );
}

/**
 * Store an exact hash match immediately. A mismatch is side-effect free until
 * the caller repeats the operation with allowMismatch after explicit consent.
 */
export async function persistRelinkCandidate(
  candidate: RelinkCandidate,
  allowMismatch = false,
  dependencies: MissingSampleDependencies = defaultMissingSampleDependencies,
): Promise<RelinkResult> {
  if (!candidate.matches && !allowMismatch) {
    return { status: "mismatch", candidate };
  }
  if (!candidate.expectedSampleId) {
    throw new Error("Choose the missing sample reference to replace.");
  }

  const storedSampleId = await dependencies.storeFile(candidate.file, candidate.file.name);
  if (storedSampleId !== candidate.actualSampleId) {
    throw new Error("The selected file changed while it was being linked.");
  }
  return {
    status: "linked",
    expectedSampleId: candidate.expectedSampleId,
    storedSampleId,
    manual: storedSampleId !== candidate.expectedSampleId,
  };
}

export function buildSampleReferenceUpdates(
  project: Readonly<Project>,
  expectedSampleId: string,
  replacementSampleId: string,
): SampleReferenceUpdate[] {
  const updates: SampleReferenceUpdate[] = [];
  for (const clip of Object.values(project.clips)) {
    if (clip.type === "audio" && clip.sampleId === expectedSampleId) {
      updates.push({ clipId: clip.id, replacementSampleId });
    }
  }
  return updates;
}
