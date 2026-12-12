export interface UsageBucketTokens {
  uncachedInputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
}

export interface UsageBucketLike {
  day: string;
  provider: string;
  model: string;
  totals: UsageBucketTokens;
}

export function usageBucketTokens(bucket: UsageBucketLike): number {
  return bucket.totals.uncachedInputTokens + bucket.totals.cachedInputTokens +
    bucket.totals.cacheCreationTokens + bucket.totals.outputTokens;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function compareUsageBuckets(left: UsageBucketLike, right: UsageBucketLike): number {
  return compareStrings(right.day, left.day) ||
    usageBucketTokens(right) - usageBucketTokens(left) ||
    compareStrings(left.provider, right.provider) ||
    compareStrings(left.model, right.model);
}

export function sortUsageBuckets<T extends UsageBucketLike>(buckets: T[]): T[] {
  return buckets.slice().sort(compareUsageBuckets);
}

export function formatUsageTokens(value: number): string {
  const sign = value < 0 ? '-' : '';
  let scaled = Math.abs(value);
  const units = ['', 'K', 'M', 'G', 'T'];
  let unitIndex = 0;
  while (scaled >= 1000 && unitIndex < units.length - 1) {
    scaled /= 1000;
    unitIndex++;
  }
  let rounded = Number(scaled.toFixed(1));
  if (rounded >= 1000 && unitIndex < units.length - 1) {
    rounded = Number((rounded / 1000).toFixed(1));
    unitIndex++;
  }
  return `${sign}${rounded}${units[unitIndex]}`;
}
