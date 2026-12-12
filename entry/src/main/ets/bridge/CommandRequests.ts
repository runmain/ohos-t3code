import type { DeveloperEvent, RuntimeEvent } from './BridgeMessages';

export interface CommandRequest {
  commandId: number;
  result: Promise<RuntimeEvent>;
}
interface PendingRequest {
  resolve: (event: RuntimeEvent) => void;
  reject: (error: Error) => void;
  onEvent?: (event: DeveloperEvent) => void;
  cancelTimer?: () => void;
}
export type RequestTimer = (run: () => void, timeoutMs: number) => () => void;

export class CommandRequests {
  private sequence: number = 0;
  private pending: Map<number, PendingRequest> = new Map();
  private readonly schedule: RequestTimer;
  constructor(schedule: RequestTimer = (run: () => void, timeoutMs: number): (() => void) => {
    const timer = setTimeout(run, timeoutMs);
    return (): void => { clearTimeout(timer); };
  }) { this.schedule = schedule; }
  get size(): number { return this.pending.size; }

  create(timeoutMs: number, onEvent?: (event: DeveloperEvent) => void,
    onTimeout?: (id: number) => void): CommandRequest {
    const id = ++this.sequence;
    const result = new Promise<RuntimeEvent>((resolve, reject): void => {
      const entry: PendingRequest = { resolve: resolve, reject: reject, onEvent: onEvent };
      if (timeoutMs > 0) entry.cancelTimer = this.schedule((): void => {
        if (!this.take(id)) return;
        reject(new Error('Connection operation timed out'));
        onTimeout?.(id);
      }, timeoutMs);
      this.pending.set(id, entry);
    });
    return { commandId: id, result: result };
  }

  private take(id: number): PendingRequest | undefined {
    const entry = this.pending.get(id);
    this.pending.delete(id);
    entry?.cancelTimer?.();
    return entry;
  }

  receive(event: RuntimeEvent): void {
    if (event.id === undefined) return;
    if (event.type === 'DEVELOPER_EVENT') {
      if (event.developerEvent !== undefined) this.pending.get(event.id)?.onEvent?.(event.developerEvent);
      return;
    }
    if (event.type !== 'DONE' && event.type !== 'ERROR') return;
    const entry = this.take(event.id);
    if (event.type === 'DONE') entry?.resolve(event);
    else entry?.reject(new Error(event.message ?? 'Connection operation failed'));
  }

  fail(id: number, message: string): void { this.take(id)?.reject(new Error(message)); }
  clear(): void {
    for (const id of this.pending.keys()) this.fail(id, 'Connection runtime stopped');
  }
}
