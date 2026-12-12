import {
  resolveActiveThreadRun,
  threadCanSteer,
} from '../../../../packages/client-runtime/src/state/threadWorkflows.ts';
import type { OrchestrationV2ThreadProjection } from '../../../../packages/contracts/src/orchestrationV2.ts';

// Use source-relative imports so this pure module remains directly loadable by node --test;
// the shared implementation is the same one exposed by client-runtime's state/thread-workflows export.

export type OhosSendDispatchMode = 'auto' | 'queue' | 'steer';

const SETTLED_COMPACTION_STATUSES = new Set(['completed', 'failed', 'interrupted', 'cancelled']);

function isCompactCommand(message: OrchestrationV2ThreadProjection['messages'][number] | undefined): boolean {
  return message?.role === 'user' && message.text.trim().toLowerCase() === '/compact' &&
    (message.attachments?.length ?? 0) === 0;
}

function compactionState(projection: OrchestrationV2ThreadProjection, runId: string) {
  const visibleCompactMessage = projection.visibleTurnItems.map(({ item }) => item).findLast((item) =>
    item.runId === runId && item.type === 'user_message');
  const compactMessage = visibleCompactMessage === undefined
    ? projection.messages.find((message) => message.id === projection.runs.find((run) => run.id === runId)?.userMessageId)
    : undefined;
  const compactionItems = projection.visibleTurnItems
    .map(({ item }) => item)
    .filter((item) => item.runId === runId && item.type === 'compaction');
  const compactionSettled = compactionItems.some((item) => SETTLED_COMPACTION_STATUSES.has(item.status));
  return {
    compactCommandIsActive: (visibleCompactMessage?.type === 'user_message'
      ? visibleCompactMessage.text.trim().toLowerCase() === '/compact' &&
        (visibleCompactMessage.attachments?.length ?? 0) === 0
      : isCompactCommand(compactMessage)) && !compactionSettled,
    compactionRunning: compactionItems.some((item) => item.status === 'running'),
  };
}

/**
 * Matches the web/mobile composer dispatch policy. `threadCanSteer` and the compaction helpers
 * are the shared source of truth; the projection-only compaction derivation mirrors their
 * `visibleTurnItems`/active `/compact` checks because OHOS has no React composer state.
 */
export function resolveOhosSendDispatchMode(
  projection: OrchestrationV2ThreadProjection | undefined,
): OhosSendDispatchMode {
  if (projection === undefined) return 'auto';
  const activeRun = resolveActiveThreadRun(projection);
  if (activeRun === null) return 'auto';
  if (activeRun.status === 'preparing' || activeRun.status === 'starting') return 'queue';

  const { compactCommandIsActive, compactionRunning } = compactionState(projection, activeRun.id);
  return threadCanSteer(projection, {
    compactCommandIsActive,
    compactionRunning,
    activeRunId: activeRun.id,
  }) ? 'steer' : 'queue';
}
