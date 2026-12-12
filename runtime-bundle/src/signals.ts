import type { NetworkStatus, Wakeups } from '@t3tools/client-runtime/connection';

export function makeSignals() {
  let status: NetworkStatus = 'unknown';
  let path = '';
  let backgroundedAt: number | undefined;
  const wakes = new Set<(reason: Wakeups.ConnectionWakeup) => void>();
  const networks = new Set<(status: NetworkStatus) => void>();
  const wake = (reason: Wakeups.ConnectionWakeup) => { for (const listener of wakes) listener(reason); };
  return {
    status: () => status,
    network(next: NetworkStatus, nextPath: string) {
      const moved = status === 'online' && next === 'online' && path !== nextPath;
      path = nextPath;
      if (status !== next) {
        status = next;
        for (const listener of networks) listener(status);
      }
      if (moved) wake('network-changed');
    },
    activity(foreground: boolean, at: number) {
      if (!foreground) { backgroundedAt ??= at; return; }
      if (backgroundedAt === undefined) return;
      const elapsed = at - backgroundedAt;
      backgroundedAt = undefined;
      wake(elapsed >= 10_000 ? 'application-active-long' : 'application-active-probe');
    },
    credentialsChanged: () => wake('credentials-changed'),
    onWake(listener: (reason: Wakeups.ConnectionWakeup) => void) {
      wakes.add(listener);
      return () => { wakes.delete(listener); };
    },
    onNetwork(listener: (status: NetworkStatus) => void) {
      networks.add(listener);
      listener(status);
      return () => { networks.delete(listener); };
    },
  };
}
