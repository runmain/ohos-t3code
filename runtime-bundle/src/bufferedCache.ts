import type { CacheFile, CacheStorage, ThreadCacheFile } from './cache.ts';

type Batch = {
  writes: Map<CacheFile, string>;
  stagedRetire: Set<ThreadCacheFile>;
  reclaimable: Set<ThreadCacheFile>;
};

export class BufferedCacheStorage implements CacheStorage {
  private readonly pending = new Map<string, Batch>();
  private cancel: (() => void) | undefined;
  private readonly files: CacheStorage;
  private readonly schedule: (run: () => void) => () => void;

  constructor(files: CacheStorage, schedule: (run: () => void) => () => void = (run) => {
    const timer = setTimeout(run, 400);
    return () => clearTimeout(timer);
  }) { this.files = files; this.schedule = schedule; }

  private batch(id: string): Batch {
    let batch = this.pending.get(id);
    if (!batch) {
      batch = { writes: new Map(), stagedRetire: new Set(), reclaimable: new Set() };
      this.pending.set(id, batch);
    }
    return batch;
  }

  load(id: string, file: CacheFile): string | undefined {
    return this.pending.get(id)?.writes.get(file) ?? this.files.load(id, file);
  }

  save(id: string, file: CacheFile, raw: string): void {
    this.batch(id).writes.set(file, raw);
    if (this.cancel !== undefined) return;
    this.cancel = this.schedule(() => {
      try { this.flush(); } catch { /* Retain pending snapshots for the next write or lifecycle flush. */ }
    });
  }

  isRetired(id: string, slot: number): boolean {
    const batch = this.pending.get(id);
    return batch !== undefined && (batch.stagedRetire.has(slot) || batch.reclaimable.has(slot));
  }

  remove(id: string, slot: ThreadCacheFile): void {
    const batch = this.batch(id);
    // A pending shard may already have been renamed before directory sync failed.
    if (batch.writes.delete(slot) || !batch.writes.has('thread-index')) batch.reclaimable.add(slot);
    else batch.stagedRetire.add(slot);
  }

  clear(id: string): void {
    this.pending.delete(id);
    if (this.pending.size === 0) { this.cancel?.(); this.cancel = undefined; }
    this.files.clear(id);
  }

  flush(): void {
    this.cancel?.();
    this.cancel = undefined;
    let failure: unknown;
    for (const [id, { writes, stagedRetire, reclaimable }] of this.pending) {
      let shardFailed = false;
      for (const [file, raw] of writes) {
        if (file === 'thread-index') continue;
        try { this.files.save(id, file, raw); writes.delete(file); }
        catch (error) {
          if (typeof file === 'number') shardFailed = true;
          failure = error;
        }
      }
      const index = writes.get('thread-index');
      if (!shardFailed && index !== undefined) {
        try {
          this.files.save(id, 'thread-index', index);
          writes.delete('thread-index');
          for (const slot of stagedRetire) reclaimable.add(slot);
          stagedRetire.clear();
        } catch (error) { failure = error; }
      }
      for (const slot of reclaimable) {
        try { this.files.remove(id, slot); reclaimable.delete(slot); }
        catch (error) { failure = error; }
      }
      if (writes.size === 0 && stagedRetire.size === 0 && reclaimable.size === 0) this.pending.delete(id);
    }
    if (failure !== undefined) throw failure;
  }
}
