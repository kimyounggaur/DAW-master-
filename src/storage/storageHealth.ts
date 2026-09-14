export const STORAGE_WARNING_THRESHOLD = 0.8;

export interface StoragePressure {
  supported: boolean;
  usageBytes: number | null;
  quotaBytes: number | null;
  ratio: number | null;
  overThreshold: boolean;
}

export interface StorageEstimateProvider {
  estimate: () => Promise<StorageEstimate>;
}

const UNAVAILABLE: StoragePressure = {
  supported: false,
  usageBytes: null,
  quotaBytes: null,
  ratio: null,
  overThreshold: false,
};

function browserStorageManager(): StorageEstimateProvider | null {
  if (typeof navigator === "undefined") return null;
  const storage = navigator.storage;
  return storage && typeof storage.estimate === "function"
    ? { estimate: () => storage.estimate() }
    : null;
}

export async function estimateStoragePressure(
  provider: StorageEstimateProvider | null = browserStorageManager(),
  threshold = STORAGE_WARNING_THRESHOLD,
): Promise<StoragePressure> {
  if (!provider) return UNAVAILABLE;
  try {
    const estimate = await provider.estimate();
    const usage = estimate.usage;
    const quota = estimate.quota;
    if (
      typeof usage !== "number" ||
      !Number.isFinite(usage) ||
      usage < 0 ||
      typeof quota !== "number" ||
      !Number.isFinite(quota) ||
      quota <= 0
    ) {
      return { ...UNAVAILABLE, supported: true };
    }
    const ratio = usage / quota;
    const safeThreshold = Number.isFinite(threshold)
      ? Math.max(0, Math.min(1, threshold))
      : STORAGE_WARNING_THRESHOLD;
    return {
      supported: true,
      usageBytes: usage,
      quotaBytes: quota,
      ratio,
      overThreshold: ratio > safeThreshold,
    };
  } catch {
    return { ...UNAVAILABLE, supported: true };
  }
}
