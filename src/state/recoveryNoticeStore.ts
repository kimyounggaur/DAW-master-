import { create } from "zustand";
import type { RecoveryIssue } from "@/model/migrations";
import type { RecoveryCandidate } from "@/storage/recovery";

export interface RecoveryNoticeState {
  migrationIssues: RecoveryIssue[];
  recoveryCandidate: RecoveryCandidate | null;
  setMigrationIssues: (issues: readonly RecoveryIssue[]) => void;
  dismissMigrationIssues: () => void;
  setRecoveryCandidate: (candidate: RecoveryCandidate | null) => void;
  dismissRecoveryCandidate: () => void;
}

export const useRecoveryNoticeStore = create<RecoveryNoticeState>()((set) => ({
  migrationIssues: [],
  recoveryCandidate: null,
  setMigrationIssues: (issues) =>
    set({ migrationIssues: issues.map((issue) => ({ ...issue })) }),
  dismissMigrationIssues: () => set({ migrationIssues: [] }),
  setRecoveryCandidate: (recoveryCandidate) => set({ recoveryCandidate }),
  dismissRecoveryCandidate: () => set({ recoveryCandidate: null }),
}));
