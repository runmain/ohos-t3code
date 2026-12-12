import { EnvironmentRegistry, EnvironmentSupervisor } from '@t3tools/client-runtime/connection';
import { applyServerConfigProjection, withoutEnvironmentThemes, type ServerConfigProjection } from '@t3tools/client-runtime/state/serverConfigProjection';
import { Persistence } from '@t3tools/client-runtime/platform';
import { THREAD_SNAPSHOT_IDLE_TTL_MS } from '../../../../packages/client-runtime/src/state/threadRetention.ts';
import { restoreCachedProjectionVisibility } from '../../../../packages/client-runtime/src/state/orchestrationV2Projection.ts';
import { getAddProjectInitialQuery } from '../../../../packages/client-runtime/src/operations/projects.ts';
import { makeEnvironmentShellState, ShellSnapshotLoader } from '@t3tools/client-runtime/state/shell';
import { BoundedThreadSnapshotLoader, makeEnvironmentThreadState, ThreadHistoryController } from '@t3tools/client-runtime/state/threads';
import { AuthOrchestrationOperateScope, DEFAULT_RUNTIME_MODE, EnvironmentId, PROVIDER_WORKSPACE_SNAPSHOT_TTL_MS, ThreadId, type ServerConfig, type OrchestrationV2ThreadProjection, type OrchestrationV2ShellSnapshot } from '@t3tools/contracts';
import * as Effect from 'effect/Effect';
import * as DateTime from 'effect/DateTime';
import * as Duration from 'effect/Duration';
import * as Equal from 'effect/Equal';
import * as Schedule from 'effect/Schedule';
import * as AsyncResult from 'effect/reactivity/AsyncResult';
import { sessionDeniesScope } from '@t3tools/client-runtime/state/session';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import type { EnvironmentModels, ThreadDetailSnapshot, ThreadHomeSnapshot } from '../../entry/src/main/ets/bridge/ChatMessages.ts';
import { makeTimelineProjector, projectCommands, projectModels, projectQueue, projectRequests, projectShell, projectRunState, projectContext, projectChildTasks, projectReviewTurnCount } from './chatProjection.ts';
import { projectGrants, readSession } from './chatCommands.ts';

export const chatLayer = Layer.mergeAll(ShellSnapshotLoader.layer, BoundedThreadSnapshotLoader.layer, ThreadHistoryController.layer);
const registryService = EnvironmentRegistry.EnvironmentRegistry;
const supervisorService = EnvironmentSupervisor.EnvironmentSupervisor;
const cacheService = Persistence.EnvironmentCacheStore;
const noGrants = { canRead: false, canOperate: false, canAdminister: false, canWriteSettings: false };
const grantLookup = readSession.pipe(
  Effect.retry({
    while: (error) => !sessionDeniesScope(AsyncResult.fail(error), AuthOrchestrationOperateScope),
    schedule: Schedule.exponential('1 second').pipe(Schedule.modifyDelay(({ duration }) =>
      Effect.succeed(Duration.min(duration, Duration.seconds(60))))),
  }),
  Effect.map(projectGrants), Effect.orElseSucceed(() => noGrants),
);
const watchGrants = Stream.unwrap(Effect.gen(function* () {
  const supervisor = yield* supervisorService;
  return SubscriptionRef.changes(supervisor.session).pipe(Stream.switchMap((session) => Stream.concat(
    Stream.succeed(noGrants), Option.isSome(session) ? Stream.fromEffect(grantLookup) : Stream.empty,
  )));
}));

const models = (id: EnvironmentId) => Stream.unwrap(Effect.gen(function* () {
  const supervisor = yield* supervisorService;
  const cache = yield* cacheService;
  const cached = yield* cache.loadServerConfig(id).pipe(Effect.orElseSucceed(Option.none));
  let projection = Option.map(cached, (config): ServerConfigProjection => ({
    config, latestEvent: { type: 'snapshot', version: 1, config }, source: 'cache',
  }));
  const value = (live: boolean) => {
    const config = Option.getOrUndefined(projection)?.config;
    return { providers: config?.providers, capabilities: live ? config?.environment.capabilities : undefined,
      scratchWorkspaceRoot: config?.scratchWorkspaceRoot, newProjectsRoot: config?.newProjectsRoot,
      addProjectBaseDirectory: getAddProjectInitialQuery(config?.settings.addProjectBaseDirectory),
      defaultRuntimeMode: config?.settings.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE,
      settings: config?.settings, choices: projectModels(config?.providers ?? []), enabled: config?.settings.threadGroupsEnabled === true,
      supported: config?.environment.capabilities.threadGroups === true };
  };
  const changed = SubscriptionRef.changes(supervisor.session).pipe(
    Stream.switchMap(Option.match({ onNone: () => Stream.succeed(value(false)), onSome: (session) =>
      session.subscribeServerConfig().pipe(Stream.mapEffect((event) => Effect.gen(function* () {
        projection = applyServerConfigProjection(projection, event);
        if (Option.isSome(projection) && (event.type === 'snapshot' || event.type === 'compactSnapshot' ||
          event.type === 'settingsUpdated' || event.type === 'settingsPatched')) {
          yield* cache.saveServerConfig(id, withoutEnvironmentThemes(projection.value.config)).pipe(Effect.ignore);
        }
        return value(true);
      })), Stream.catchCause(() => Stream.empty)),
    })),
  );
  return Stream.concat(Stream.succeed(value(false)), changed);
}));

export type HomeEnvironment = { providers?: ServerConfig['providers']; workspaceOnDemand?: boolean; label?: string; snapshot?: OrchestrationV2ShellSnapshot; liveProjects?: boolean; enabled?: boolean; supported?: boolean;
  settlement?: boolean; canRead?: boolean; canOperate?: boolean; canWriteSettings?: boolean };
export const watchHome = (emit: (value: ThreadHomeSnapshot) => void, environments: Map<EnvironmentId, HomeEnvironment>,
  refreshThreads: (id: EnvironmentId) => void) => Effect.gen(function* () {
  const registry = yield* registryService;
  const rows = new Map<string, ReturnType<typeof projectShell>>();
  const loading = new Map<string, boolean>();
  const catalog = new Map<string, EnvironmentModels>();
  let previous: ThreadHomeSnapshot | undefined;
  let signatures = new Map<string, string>();
  const flags = (key: 'liveProjects' | 'enabled' | 'supported' | 'settlement' | 'canRead' | 'canOperate' | 'canWriteSettings') =>
    Object.fromEntries([...environments].map(([id, env]) => [id, env[key] === true]));
  const publish = () => {
    const next: ThreadHomeSnapshot = { threads: [...rows.values()].flatMap((r) => r.threads),
      liveProjects: flags('liveProjects'), threadGroupsEnabled: flags('enabled'), threadGroupsSupported: flags('supported'),
      threadSettlementSupported: flags('settlement'), canRead: flags('canRead'),
      canOperate: flags('canOperate'), canWriteSettings: flags('canWriteSettings'),
      projects: [...rows.values()].flatMap((r) => r.projects), models: [...catalog.values()], syncing: [...loading.values()].some(Boolean) };
    const revisions = new Map<string, string>();
    const changed = next.threads.filter((thread) => {
      const signature = JSON.stringify(thread);
      revisions.set(thread.key, signature);
      return signatures.get(thread.key) !== signature;
    });
    const removed = [...signatures.keys()].filter((key) => !revisions.has(key));
    const order = next.threads.map((thread) => thread.key);
    const orderChanged = JSON.stringify(order) !== JSON.stringify(previous?.threads.map((thread) => thread.key));
    if (previous !== undefined && changed.length === 0 && removed.length === 0 && !orderChanged &&
      JSON.stringify(next.liveProjects) === JSON.stringify(previous.liveProjects) &&
      next.syncing === previous.syncing && JSON.stringify(next.projects) === JSON.stringify(previous.projects) &&
      JSON.stringify(next.models) === JSON.stringify(previous.models) &&
      JSON.stringify(next.threadGroupsEnabled) === JSON.stringify(previous.threadGroupsEnabled) &&
      JSON.stringify(next.threadGroupsSupported) === JSON.stringify(previous.threadGroupsSupported) &&
      JSON.stringify(next.threadSettlementSupported) === JSON.stringify(previous.threadSettlementSupported) &&
      JSON.stringify(next.canRead) === JSON.stringify(previous.canRead) &&
      JSON.stringify(next.canOperate) === JSON.stringify(previous.canOperate) &&
      JSON.stringify(next.canWriteSettings) === JSON.stringify(previous.canWriteSettings)) return;
    emit(previous === undefined ? next : { ...next, incremental: true, threads: changed, removedThreads: removed,
      ...(orderChanged ? { threadOrder: order } : {}) });
    previous = next;
    signatures = revisions;
  };
  yield* SubscriptionRef.changes(registry.entries).pipe(Stream.switchMap((entries) => Stream.unwrap(Effect.gen(function* () {
    for (const id of rows.keys()) if (!entries.has(EnvironmentId.make(id))) rows.delete(id);
    for (const id of catalog.keys()) if (!entries.has(EnvironmentId.make(id))) catalog.delete(id);
    for (const id of environments.keys()) if (!entries.has(id)) environments.delete(id);
    loading.clear();
    for (const entry of entries.values()) {
      const id = entry.target.environmentId;
      const label = entry.target.label;
      loading.set(id, entry.enabled && !rows.has(id));
      const environment: HomeEnvironment = { ...environments.get(id), label, liveProjects: false, settlement: false,
        canRead: false, canOperate: false, canWriteSettings: false };
      environments.set(id, environment);
      let settings: ServerConfig['settings'] | undefined;
      let capabilities: ServerConfig['environment']['capabilities'] | undefined;
      const refreshShell = () => {
        if (environment.snapshot) rows.set(id, projectShell(environment.snapshot, id, label, environment.enabled,
          catalog.get(id)?.scratchWorkspaceRoot, settings, capabilities));
      };
      let last: unknown;
      const shell = Stream.unwrap(makeEnvironmentShellState().pipe(Effect.map(SubscriptionRef.changes)));
      const observeRows = registry.followStream(id, shell).pipe(Stream.runForEach((state) => Effect.sync(() => {
        const snapshot = Option.getOrUndefined(state.snapshot);
        const sync = state.status === 'synchronizing' || (state.status === 'empty' && entry.enabled && Option.isNone(state.error));
        const live = state.status === 'live' && snapshot !== undefined && Option.isNone(state.error);
        if (snapshot === last && loading.get(id) === sync && environment.liveProjects === live) return;
        environment.liveProjects = live;
        last = snapshot;
        loading.set(id, sync);
        if (snapshot) {
          const previous = environment.snapshot;
          environment.snapshot = snapshot;
          refreshShell();
          if (previous?.projects !== snapshot.projects || previous.threads !== snapshot.threads ||
            previous.archivedThreads !== snapshot.archivedThreads) refreshThreads(id);
        }
        publish();
      })));
      const observeModels = registry.followStream(id, models(id)).pipe(Stream.runForEach((value) => Effect.sync(() => {
        const { providers, enabled, supported, settings: nextSettings, capabilities: nextCapabilities, ...model } = value;
        const workspaceOnDemand = nextCapabilities?.providerWorkspaceSnapshotsOnDemand === true;
        if (environment.providers !== providers || environment.workspaceOnDemand !== workspaceOnDemand) {
          environment.providers = providers;
          environment.workspaceOnDemand = workspaceOnDemand;
          refreshThreads(id);
        }
        const changed = settings !== nextSettings || environment.enabled !== enabled || capabilities !== nextCapabilities ||
          catalog.get(id)?.scratchWorkspaceRoot !== model.scratchWorkspaceRoot;
        settings = nextSettings;
        capabilities = nextCapabilities;
        environment.settlement = capabilities?.threadSettlement === true;
        catalog.set(id, { environmentId: id, ...model });
        environment.enabled = enabled;
        environment.supported = supported;
        if (changed) refreshShell();
        publish();
      })));
      yield* registry.followStream(id, watchGrants).pipe(Stream.runForEach((grants) => Effect.sync(() => {
        if (environment.canRead === grants.canRead && environment.canOperate === grants.canOperate &&
          environment.canWriteSettings === grants.canWriteSettings) return;
        environment.canRead = grants.canRead;
        environment.canOperate = grants.canOperate;
        environment.canWriteSettings = grants.canWriteSettings;
        publish();
      })), Effect.forkScoped);
      yield* observeRows.pipe(Effect.forkScoped);
      yield* observeModels.pipe(Effect.forkScoped);
    }
    yield* Effect.sync(publish);
    return Stream.never;
  }))), Stream.runDrain);
});

type ThreadResumeCache = NonNullable<Parameters<typeof makeEnvironmentThreadState>[1]>;
type ThreadState = NonNullable<ThreadResumeCache['snapshot']>['state'];
type Provider = ServerConfig['providers'][number];
export type LoadCommands = (id: EnvironmentId, provider: Provider, cwd: string, signal: AbortSignal) => Promise<Provider | undefined>;
type CommandCatalog = ReturnType<typeof projectCommands>;
const COMMAND_RETRY_MS = 10_000;
const COMMAND_MAX_ATTEMPTS = 3;

function sameCatalog(a: Provider | undefined, b: Provider | undefined, cwd: string) {
  if (a === b) return true;
  if (!a || !b || a.instanceId !== b.instanceId || a.catalogDigest !== b.catalogDigest ||
    a.loadedCatalogDigest !== b.loadedCatalogDigest || a.workspaceRescannedAt !== b.workspaceRescannedAt ||
    !Equal.equals(a.slashCommands, b.slashCommands)) return false;
  const prior = a.workspaceSnapshots?.find(item => item.cwd === cwd);
  const next = b.workspaceSnapshots?.find(item => item.cwd === cwd);
  if (prior?.slashCommandsPending !== next?.slashCommandsPending || !Equal.equals(prior?.slashCommands, next?.slashCommands)) return false;
  if (prior || next) return prior?.slashCommandsPending === true || prior?.checkedAt === next?.checkedAt;
  return a.catalogDigest === undefined || a.loadedCatalogDigest !== a.catalogDigest || a.checkedAt === b.checkedAt;
}

type CommandEntry = {
  provider?: Provider;
  cwd: string;
  value: CommandCatalog;
  request?: AbortController;
  retry?: ReturnType<typeof setTimeout>;
  attempts: number;
  firstAttemptAt?: number;
  loaded: boolean;
  expiresAt: number;
};

function makeCommandCatalog(now: () => number) {
  let current: CommandEntry | undefined;
  const listeners = new Set<() => void>();
  const refresh = () => { for (const listener of listeners) listener(); };
  const pause = () => {
    if (!current) return;
    current.request?.abort();
    current.request = undefined;
    clearTimeout(current.retry);
    current.retry = undefined;
  };
  const clear = () => {
    pause();
    current = undefined;
  };
  const resetAttempts = (entry: CommandEntry) => {
    entry.attempts = 0;
    entry.firstAttemptAt = undefined;
  };
  const update = (entry: CommandEntry, provider: Provider) => {
    const next = projectCommands([provider], provider.instanceId, entry.cwd);
    const workspace = provider.workspaceSnapshots?.find(snapshot => snapshot.cwd === entry.cwd);
    const machine = provider.catalogDigest !== undefined && provider.loadedCatalogDigest === provider.catalogDigest;
    // On-demand snapshots live only in the reply, not in the config used to invalidate the request.
    const checkedAt = workspace ? workspace.checkedAt : provider.checkedAt;
    entry.expiresAt = !workspace && checkedAt === undefined ? Infinity : Date.parse(checkedAt) + PROVIDER_WORKSPACE_SNAPSHOT_TTL_MS;
    entry.loaded = !next.commandsPending && (workspace !== undefined || machine) && now() < entry.expiresAt;
    if (entry.loaded) {
      pause();
      resetAttempts(entry);
      entry.value = next;
    } else if (next.commands.length > 0) {
      const commands = new Map(entry.value.commands.map(command => [command.name.toLowerCase(), command]));
      for (const command of next.commands) {
        const key = command.name.toLowerCase();
        commands.set(key, { ...commands.get(key), ...command });
      }
      entry.value = { ...next, commands: [...commands.values()] };
    } else {
      entry.value = { ...next, commands: entry.value.commands };
    }
  };
  const read = (id: EnvironmentId, home: HomeEnvironment | undefined, detail: ReturnType<typeof projectDetail>,
    canRead: boolean, load: LoadCommands) => {
    const cwd = detail.cwd || home?.snapshot?.projects.find(project => project.id === detail.projectId)?.workspaceRoot || '';
    const provider = home?.providers?.find(item => item.instanceId === detail.instanceId &&
      item.status !== 'disabled' && item.status !== 'error');
    if (!current || current.cwd !== cwd || current.provider?.instanceId !== provider?.instanceId) {
      clear();
      current = { cwd, value: { commands: [], commandsPending: false }, attempts: 0, loaded: false, expiresAt: 0 };
    }
    const entry = current;
    if (provider && !sameCatalog(entry.provider, provider, cwd)) update(entry, provider);
    entry.provider = provider;
    if (entry.loaded && now() >= entry.expiresAt) entry.loaded = false;
    if (entry.attempts >= COMMAND_MAX_ATTEMPTS && entry.firstAttemptAt !== undefined &&
      now() - entry.firstAttemptAt >= PROVIDER_WORKSPACE_SNAPSHOT_TTL_MS) resetAttempts(entry);
    if (provider && cwd && canRead && home?.workspaceOnDemand && !entry.loaded && !entry.request &&
      entry.retry === undefined && entry.attempts < COMMAND_MAX_ATTEMPTS) {
      const request = new AbortController();
      entry.request = request;
      if (entry.attempts === 0) entry.firstAttemptAt = now();
      entry.attempts++;
      void load(id, provider, cwd, request.signal).catch(() => undefined).then(result => {
        if (current !== entry || request.signal.aborted) return;
        entry.request = undefined;
        const workspace = result?.workspaceSnapshots?.some(snapshot => snapshot.cwd === cwd);
        const machine = result?.catalogDigest !== undefined && result.catalogDigest === provider.catalogDigest;
        if (result && (workspace || machine) && sameCatalog(provider, entry.provider, cwd)) {
          // Workspace-only responses omit the machine lists carried by the config stream.
          update(entry, { ...provider, workspaceSnapshots: result.workspaceSnapshots,
            ...(machine ? { slashCommands: result.slashCommands, loadedCatalogDigest: result.catalogDigest,
              checkedAt: result.checkedAt ?? provider.checkedAt } : {}) });
        }
        if (!entry.loaded && entry.attempts < COMMAND_MAX_ATTEMPTS) {
          // Re-enter through live watchers so idle or no-longer-authorized threads do not fetch.
          entry.retry = setTimeout(() => {
            entry.retry = undefined;
            if (current === entry) refresh();
          }, COMMAND_RETRY_MS);
        }
        refresh();
      });
    }
    const commandsPending = entry.request !== undefined || entry.retry !== undefined;
    if (entry.value.commandsPending !== commandsPending) entry.value = { ...entry.value, commandsPending };
    return entry.value;
  };
  return { listeners, read, refresh, pause, clear };
}

type ResumeEntry = {
  environmentId: string;
  cache: ThreadResumeCache;
  timeline: ReturnType<typeof makeTimelineProjector>;
  catalog: ReturnType<typeof makeCommandCatalog>;
  watchers: number;
  timer?: ReturnType<typeof setTimeout>;
};

export function makeThreadResumes(now: () => number = Date.now) {
  const entries = new Map<string, ResumeEntry>();
  const idle = new Set<string>();
  const discard = (key: string) => {
    const entry = entries.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.catalog.clear();
    entry.cache.owner = undefined;
    entry.cache.snapshot = undefined;
    entries.delete(key);
    idle.delete(key);
  };
  const acquire = (environmentId: string, threadId: string) => {
    const key = JSON.stringify([environmentId, threadId]);
    const entry: ResumeEntry = entries.get(key) ?? { environmentId, watchers: 0, catalog: makeCommandCatalog(now),
      cache: { snapshot: undefined, owner: undefined }, timeline: makeTimelineProjector() };
    clearTimeout(entry.timer);
    idle.delete(key);
    entries.set(key, entry);
    entry.watchers++;
    const release = () => {
      entry.watchers--;
      if (entry.watchers !== 0 || entries.get(key) !== entry) return;
      entry.catalog.pause();
      idle.add(key);
      entry.timer = setTimeout(() => discard(key), THREAD_SNAPSHOT_IDLE_TTL_MS);
      if (idle.size > 8) discard(idle.values().next().value!);
    };
    return { cache: entry.cache, timeline: entry.timeline, catalog: entry.catalog, release };
  };
  const clear = (id?: string) => {
    for (const [key, entry] of entries) if (id === undefined || entry.environmentId === id) discard(key);
  };
  const refreshThreads = (id: EnvironmentId) => {
    for (const entry of entries.values()) if (entry.environmentId === id) entry.catalog.refresh();
  };
  return { acquire, clear, refreshThreads };
}

function projectDetail(projection: OrchestrationV2ThreadProjection | undefined, environmentId: EnvironmentId,
  timeline: ReturnType<typeof makeTimelineProjector>) {
  const thread = projection?.thread;
  const handoff = thread?.handoff;
  const children = projection ? projectChildTasks(projection, environmentId) : [];
  const { activity, active } = projectRunState(projection?.runs ?? []);
  return { title: thread?.title ?? '',
    projectId: thread?.projectId, cwd: thread?.worktreePath ?? '', turnCount: projection ? projectReviewTurnCount(projection) : 0,
    context: projection ? projectContext(projection) : undefined,
    children,
    parent: thread?.delegatedFrom ? { environmentId: thread.delegatedFrom.environmentId,
      id: thread.delegatedFrom.threadId, title: thread.delegatedFrom.title } :
      thread?.lineage.relationshipToParent === 'subagent' && thread.lineage.parentThreadId ?
        { environmentId, id: thread.lineage.parentThreadId, title: '' } : undefined,
    modelOptions: thread?.modelSelection.options?.map((option) => ({ ...option })) ?? [],
    rows: projection ? timeline(projection.visibleTurnItems, projectRequests(projection), children, activity, projection.runs) : [],
    active, interruptibleRunId: active ? activity?.id : undefined,
    queued: projection ? projectQueue(projection) : [],
    archived: thread?.archivedAt != null,
    model: thread?.modelSelection.model ?? '', instanceId: thread?.modelSelection.instanceId ?? '',
    handoff: handoff?.state === 'departed' ? { environmentId: handoff.environmentId, id: handoff.threadId, title: handoff.label } : undefined,
  };
}

export const watchThread = (environmentId: EnvironmentId, threadId: ThreadId, watch: number,
  resumes: ReturnType<typeof makeThreadResumes>, environments: Map<EnvironmentId, HomeEnvironment>, load: LoadCommands,
  emit: (snapshot: ThreadDetailSnapshot, projection: OrchestrationV2ThreadProjection | undefined) => void) => Effect.gen(function* () {
  const registry = yield* registryService;
  const thread = Stream.unwrap(Effect.gen(function* () {
    const { cache, timeline, catalog } = yield* Effect.acquireRelease(
      Effect.sync(() => resumes.acquire(environmentId, threadId)), (entry) => Effect.sync(entry.release),
    );
    let grants = noGrants;
    let last: ThreadState | undefined;
    let detail: ReturnType<typeof projectDetail> | undefined;
    let commands: CommandCatalog | undefined;
    // The shell owns this timestamp, not the bounded detail projection. Avoid scanning it on text deltas.
    const readUserTime = () => {
      const snapshot = environments.get(environmentId)?.snapshot;
      const shell = snapshot?.threads.find(row => row.id === threadId) ?? snapshot?.archivedThreads.find(row => row.id === threadId);
      return shell?.latestUserMessageAt ? DateTime.formatIso(shell.latestUserMessageAt) : null;
    };
    let latestUserMessageAt = readUserTime();
    const publish = (value: ThreadState, metadataChanged = false) => {
      const projection = Option.getOrUndefined(value.data);
      const error = Option.isSome(value.error);
      const { hasMoreHistory } = value.history;
      const hasEarlier = hasMoreHistory || value.history.error !== null;
      if (!last || !detail || projection !== Option.getOrUndefined(last.data)) {
        detail = projectDetail(projection, environmentId, timeline);
      }
      const next = catalog.read(environmentId, environments.get(environmentId), detail,
        grants.canRead && value.status === 'live', load);
      if (last && !metadataChanged && next === commands && projection === Option.getOrUndefined(last.data) &&
        value.status === last.status && error === Option.isSome(last.error) &&
        hasMoreHistory === last.history.hasMoreHistory && hasEarlier === (last.history.hasMoreHistory || last.history.error !== null)) return;
      last = value;
      commands = next;
      emit({ ...detail, ...commands, watch, status: value.status, error, hasEarlier, hasMoreHistory, latestUserMessageAt, ...grants }, projection);
    };
    const update = () => {
      const previous = latestUserMessageAt;
      latestUserMessageAt = readUserTime();
      if (last) publish(last, previous !== latestUserMessageAt);
    };
    catalog.listeners.add(update);
    yield* Effect.addFinalizer(() => Effect.sync(() => { catalog.listeners.delete(update); }));
    const warm = cache.snapshot?.state;
    if (warm) publish({ ...warm, data: Option.map(warm.data, restoreCachedProjectionVisibility),
      status: warm.status === 'deleted' ? 'deleted' : Option.isNone(warm.data) ? 'empty' : warm.status === 'live' ? 'live' : 'cached',
      error: Option.none(), history: { ...warm.history, loading: false, error: null } });
    const state = yield* makeEnvironmentThreadState(threadId, cache);
    yield* watchGrants.pipe(Stream.runForEach((value) => Effect.sync(() => {
      if (value.canRead === grants.canRead && value.canOperate === grants.canOperate && value.canAdminister === grants.canAdminister &&
        value.canWriteSettings === grants.canWriteSettings) return;
      grants = value;
      if (last) publish(last, true);
    })), Effect.forkScoped);
    return SubscriptionRef.changes(state).pipe(Stream.map((value) => publish(value)));
  }));
  // A lost session retains membership. Only removing the registration invalidates the mounted view.
  yield* SubscriptionRef.changes(registry.entries).pipe(
    Stream.map(entries => entries.has(environmentId)),
    Stream.changes,
    Stream.switchMap(present => present ? registry.followStream(environmentId, thread) : Stream.fromEffect(Effect.sync(() => {
      resumes.clear(environmentId);
      emit({ ...projectDetail(undefined, environmentId, makeTimelineProjector()), watch, status: 'empty',
        commands: [], commandsPending: false, error: false, hasEarlier: false, hasMoreHistory: false, latestUserMessageAt: null, ...noGrants }, undefined);
    }))),
    Stream.runDrain,
  );
});
