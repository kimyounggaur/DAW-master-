import { useProjectStore } from "@/state/projectStore";
import { useRecoveryNoticeStore } from "@/state/recoveryNoticeStore";
import {
  findRecoveryCandidate,
  startRecoverySession,
  startRevisionSnapshots,
  type RecoverySessionHandle,
} from "./recovery";

/**
 * Own the current browser-session marker and rotate it when the active project
 * identity changes. The outgoing marker is made clean before the next one is
 * opened, so only a genuinely interrupted session is offered for recovery.
 */
export function installRecoverySessionController(): () => void {
  let disposed = false;
  let candidateRequest = 0;
  let projectId = useProjectStore.getState().project.id;
  let session: RecoverySessionHandle | null = null;
  let stopSnapshots: (() => void) | null = null;

  const inspectPreviousSession = (
    handle: RecoverySessionHandle,
    expectedProjectId: string,
    updatedAt: number,
  ): void => {
    const request = ++candidateRequest;
    void findRecoveryCandidate(expectedProjectId, updatedAt, handle.previousSession)
      .then((candidate) => {
        if (disposed || request !== candidateRequest || projectId !== expectedProjectId) return;
        useRecoveryNoticeStore.getState().setRecoveryCandidate(candidate);
      })
      .catch((error) => {
        if (disposed || request !== candidateRequest) return;
        console.warn("recovery candidate lookup failed", error);
        useRecoveryNoticeStore.getState().setRecoveryCandidate(null);
      });
  };

  const beginProjectSession = (): void => {
    const project = useProjectStore.getState().project;
    projectId = project.id;
    session = startRecoverySession(project.id);
    stopSnapshots = startRevisionSnapshots(() => useProjectStore.getState().project);
    inspectPreviousSession(session, project.id, project.meta.updatedAt);
  };

  const rotateProjectSession = (): void => {
    candidateRequest += 1;
    useRecoveryNoticeStore.getState().setRecoveryCandidate(null);
    stopSnapshots?.();
    stopSnapshots = null;
    session?.dispose();
    session = null;
    beginProjectSession();
  };

  beginProjectSession();
  const unsubscribe = useProjectStore.subscribe((state) => {
    if (state.project.id !== projectId) rotateProjectSession();
  });

  return () => {
    if (disposed) return;
    disposed = true;
    candidateRequest += 1;
    unsubscribe();
    stopSnapshots?.();
    stopSnapshots = null;
    session?.dispose();
    session = null;
  };
}
