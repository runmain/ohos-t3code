import { Persistence, ORCHESTRATION_CACHE_SCHEMA_VERSION, decodeStoredThreadSnapshot,
  makeStoredShellSnapshotEncoder, makeStoredThreadSnapshotEncoder, makeThreadCacheWriteOrder } from '@t3tools/client-runtime/platform';
import { EnvironmentQueryStore } from '@t3tools/client-runtime/state/query-persistence';
import { decodeStoredShellSnapshot } from '@t3tools/client-runtime/state/shell';
import { ServerConfig, type OrchestrationV2ThreadDetailSnapshot } from '@t3tools/contracts';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import type { CacheFile, ThreadCacheFile } from '../../entry/src/main/ets/bridge/HostTypes.ts';

export type { CacheFile, ThreadCacheFile };
export interface CacheStorage {
  load(id: string, file: CacheFile): string | undefined;
  save(id: string, file: CacheFile, raw: string): void;
  remove(id: string, slot: ThreadCacheFile): void;
  clear(id: string): void;
}

const configCodec = Schema.fromJsonString(Schema.Struct({ version: Schema.Literal(1), config: ServerConfig }));
const recordCodec = Schema.fromJsonString(Schema.Struct({ version: Schema.Literal(1), records: Schema.Record(Schema.String, Schema.String) }));
const encodeConfig = Schema.encodeEffect(configCodec);
const decodeConfig = Schema.decodeUnknownEffect(configCodec);
const decodeRecords = Schema.decodeUnknownSync(recordCodec);
const encodeRecords = Schema.encodeSync(recordCodec);
const encodeShell = makeStoredShellSnapshotEncoder();
const encodeThread = makeStoredThreadSnapshotEncoder({ format: 'compact' });
const fail = (operation: Persistence.ConnectionPersistenceError['operation']) => () =>
  new Persistence.ConnectionPersistenceError({ operation, message: 'Could not update the offline environment cache.' });

const MAX_THREADS = 64;
const MAX_LENGTH = 5 * 1024 * 1024;
const indexCodec = Schema.fromJsonString(Schema.Struct({ version: Schema.Literal(1), entries: Schema.Array(
  Schema.Struct({ key: Schema.String, slot: Schema.Int, size: Schema.Int }),
) }));
const decodeIndex = Schema.decodeUnknownSync(indexCodec);
const encodeIndex = Schema.encodeSync(indexCodec);
type ThreadEntry = { slot: number; size: number; snapshot?: OrchestrationV2ThreadDetailSnapshot };

type ThreadIndex = Map<string, ThreadEntry>;
type CacheWriter = CacheStorage & { isRetired?(id: string, slot: number): boolean };

export const cacheLayer = (files: CacheWriter, onClear?: (id: string) => void) => {
  const writeOrder = makeThreadCacheWriteOrder();
  const read = (id: string, file: CacheFile) => Effect.sync(() => {
    try { return files.load(id, file); } catch { return undefined; }
  });
  const write = (id: string, file: CacheFile, contents: string, operation: Persistence.ConnectionPersistenceError['operation']) =>
    Effect.try({ try: () => files.save(id, file, contents), catch: fail(operation) });
  const queries = new Map<string, Map<string, string>>();
  const indexes = new Map<string, Map<string, ThreadEntry>>();
  const queryRecords = (id: string) => {
    const cached = queries.get(id);
    if (cached) return cached;
    const values = new Map<string, string>();
    try {
      const raw = files.load(id, 'query');
      if (raw !== undefined) for (const [key, value] of Object.entries(decodeRecords(raw).records)) values.set(key, value);
    } catch { /* A corrupt cache is a miss. */ }
    queries.set(id, values);
    return values;
  };
  const saveQuery = (id: string, key: string, payload: string) => {
    const values = queryRecords(id);
    values.delete(key);
    values.set(key, payload);
    let size = 0;
    for (const [entry, value] of Array.from(values).reverse()) {
      size += value.length;
      if (size > MAX_LENGTH) values.delete(entry);
    }
    files.save(id, 'query', encodeRecords({ version: 1, records: Object.fromEntries(values) }));
  };
  const commitIndex = (id: string, index: ThreadIndex) => {
    const entries = Array.from(index, ([key, { slot, size }]) => ({ key, slot, size }));
    files.save(id, 'thread-index', encodeIndex({ version: 1, entries }));
    indexes.set(id, index);
  };
  const migrateThreads = (id: string, archive: string) => {
    const index: ThreadIndex = new Map();
    const payloads = new Map<number, string>();
    let remaining = MAX_LENGTH;
    for (const [key, raw] of Object.entries(decodeRecords(archive).records).reverse()) {
      if (index.size === MAX_THREADS) break;
      if (!raw || raw.length > remaining) continue;
      const stored = Effect.runSync(decodeStoredThreadSnapshot(raw).pipe(Effect.option));
      if (Option.isNone(stored) || stored.value.environmentId !== id || stored.value.threadId !== key ||
        stored.value.snapshot.projection.thread.id !== key) continue;
      const slot = index.size;
      index.set(key, { slot, size: raw.length, snapshot: stored.value.snapshot });
      payloads.set(slot, raw);
      remaining -= raw.length;
    }
    const ordered = new Map(Array.from(index).reverse());
    try {
      for (const [slot, raw] of payloads) files.save(id, slot, raw);
      commitIndex(id, ordered);
      files.remove(id, 'threads');
    } catch { /* Serve validated snapshots from the archive and retry on the next cold lookup. */ }
    return ordered;
  };
  const readThreadIndex = (id: string): ThreadIndex | undefined => {
    const raw = files.load(id, 'thread-index');
    if (raw === undefined) return undefined;
    const index: ThreadIndex = new Map();
    const used = new Set<number>();
    let remaining = MAX_LENGTH;
    for (const { key, slot, size } of decodeIndex(raw).entries) {
      if (index.size === MAX_THREADS || slot < 0 || used.has(slot) || size <= 0 || size > remaining || index.has(key)) return undefined;
      used.add(slot);
      remaining -= size;
      index.set(key, { slot, size });
    }
    return index;
  };
  const threadIndex = (id: string) => {
    const cached = indexes.get(id);
    if (cached) return cached;
    let index: ThreadIndex | undefined;
    try { index = readThreadIndex(id); }
    catch { /* Fall back to the archive on native read or decode errors. */ }
    if (!index) {
      try {
        const archive = files.load(id, 'threads');
        if (archive !== undefined) return migrateThreads(id, archive);
      } catch { /* Rebuild unreadable metadata from live snapshots. */ }
      index = new Map();
    }
    indexes.set(id, index);
    return index;
  };
  const updateThread = (id: string, key: string, raw?: string, snapshot?: OrchestrationV2ThreadDetailSnapshot) => {
    const current = threadIndex(id);
    if (!indexes.has(id)) throw new Error('Thread cache migration is incomplete');
    const index = new Map(current);
    const retired: number[] = [];
    const old = index.get(key);
    if (old) { index.delete(key); retired.push(old.slot); }
    if (raw !== undefined && raw.length <= MAX_LENGTH) {
      let size = raw.length;
      for (const entry of index.values()) size += entry.size;
      for (const [other, entry] of index) {
        if (size <= MAX_LENGTH && index.size < MAX_THREADS) break;
        retired.push(entry.slot);
        index.delete(other);
        size -= entry.size;
      }
      // The disk index can lag multiple buffered updates, including a failed flush.
      const used = new Set(Array.from(current.values(), entry => entry.slot));
      let slot = 0;
      while (used.has(slot) || files.isRetired?.(id, slot)) slot++;
      files.save(id, slot, raw);
      index.set(key, { slot, size: raw.length, snapshot });
    } else if (!old) return;
    commitIndex(id, index);
    for (const slot of retired) files.remove(id, slot);
  };
  return Layer.mergeAll(Layer.succeed(Persistence.EnvironmentCacheStore, {
    loadShell: (id) => Effect.gen(function* () {
      const raw = yield* read(id, 'shell');
      if (raw === undefined) return Option.none();
      return yield* decodeStoredShellSnapshot(raw).pipe(
        Effect.map((stored) => stored.environmentId === id ? Option.some({ ...stored.snapshot, origin: stored.origin }) : Option.none()),
        Effect.orElseSucceed(Option.none),
      );
    }),
    saveShell: (id, snapshot, origin) => encodeShell({ schemaVersion: ORCHESTRATION_CACHE_SCHEMA_VERSION,
      environmentId: id, snapshot, ...(origin === undefined ? {} : { origin }) }).pipe(
        Effect.mapError(fail('save-shell')), Effect.flatMap((raw) => write(id, 'shell', raw, 'save-shell')),
      ),
    loadThread: (id, threadId) => Effect.gen(function* () {
      const entry = yield* Effect.try(() => threadIndex(id).get(threadId)).pipe(Effect.orElseSucceed(() => undefined));
      if (!entry) return Option.none();
      if (entry.snapshot) return Option.some(entry.snapshot);
      const raw = yield* read(id, entry.slot);
      if (raw === undefined || raw.length !== entry.size) return Option.none();
      const stored = yield* decodeStoredThreadSnapshot(raw).pipe(Effect.option);
      if (Option.isNone(stored) || stored.value.environmentId !== id || stored.value.threadId !== threadId ||
        stored.value.snapshot.projection.thread.id !== threadId || indexes.get(id)?.get(threadId) !== entry) return Option.none();
      entry.snapshot = stored.value.snapshot;
      return Option.some(entry.snapshot);
    }),
    saveThread: (id, snapshot) => Effect.gen(function* () {
      const threadId = snapshot.projection.thread.id;
      const isLatest = writeOrder.beginSave(id, threadId);
      const payload = yield* encodeThread({ environmentId: id, threadId, snapshot }).pipe(Effect.mapError(fail('save-thread')));
      if (isLatest()) yield* Effect.try({ try: () => updateThread(id, threadId, Option.getOrUndefined(payload), snapshot), catch: fail('save-thread') });
    }),
    removeThread: (id, threadId) => Effect.try({ try: () => {
      writeOrder.removeThread(id, threadId);
      updateThread(id, threadId);
    }, catch: fail('remove-thread') }),
    loadServerConfig: (id) => read(id, 'server-config').pipe(Effect.flatMap((raw) => raw === undefined ? Effect.succeedNone :
      decodeConfig(raw).pipe(Effect.map((result) => Option.some(result.config)), Effect.orElseSucceed(Option.none)))),
    saveServerConfig: (id, config) => encodeConfig({ version: 1, config }).pipe(
      Effect.mapError(fail('save-server-config')), Effect.flatMap((raw) => write(id, 'server-config', raw, 'save-server-config'))),
    loadVcsRefs: () => Effect.succeedNone,
    saveVcsRefs: () => Effect.void,
    removeVcsRefs: () => Effect.void,
    clearVcsRefs: () => Effect.void,
    clear: (id) => Effect.try({ try: () => {
      writeOrder.clearEnvironment(id);
      indexes.delete(id);
      queries.delete(id);
      onClear?.(id);
      files.clear(id);
    }, catch: fail('clear-environment') }),
  }), Layer.succeed(EnvironmentQueryStore, {
    load: (id, key) => Effect.sync(() => Option.fromUndefinedOr(queryRecords(id).get(key))),
    save: (id, key, payload) => Effect.try({ try: () => saveQuery(id, key, payload),
      catch: () => new Error('Could not save the offline query cache.') }).pipe(Effect.ignore),
  }));
};
