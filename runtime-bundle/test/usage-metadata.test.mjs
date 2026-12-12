import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatUsageTokens, sortUsageBuckets, usageBucketTokens } from '../../entry/src/main/ets/features/usage/usageMetadata.ts';

const bucket = (day, provider, model, tokens) => ({
  day, provider, model,
  totals: { uncachedInputTokens: tokens, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0 },
});

test('formats token counts with compact decimal units and carries rounded boundaries', () => {
  const cases = [
    [0, '0'], [999, '999'], [1_234, '1.2K'], [999_950, '1M'],
    [1_000_000, '1M'], [3_456_789, '3.5M'], [2_100_000_000, '2.1G'],
    [1_234_567_890_123, '1.2T'],
  ];
  for (const [input, expected] of cases) assert.equal(formatUsageTokens(input), expected);
});

test('sorts usage buckets by newest day, total tokens, provider, and model', () => {
  const input = [
    bucket('2026-12-18', 'zeta', 'model-a', 10),
    bucket('2026-12-20', 'beta', 'model-z', 100),
    bucket('2026-12-20', 'alpha', 'model-z', 100),
    bucket('2026-12-20', 'alpha', 'model-a', 100),
    bucket('2026-12-20', 'alpha', 'model-b', 200),
    bucket('2026-12-19', 'alpha', 'model-a', 999),
  ];
  const sorted = sortUsageBuckets(input);
  assert.deepEqual(sorted.map(({ day, provider, model }) => `${day}/${provider}/${model}`), [
    '2026-12-20/alpha/model-b', '2026-12-20/alpha/model-a', '2026-12-20/alpha/model-z',
    '2026-12-20/beta/model-z', '2026-12-19/alpha/model-a', '2026-12-18/zeta/model-a',
  ]);
  assert.equal(usageBucketTokens(sorted[0]), 200);
  assert.notStrictEqual(sorted, input);
});
