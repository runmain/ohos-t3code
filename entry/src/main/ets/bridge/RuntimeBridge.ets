import { applyHomeUpdate, applyThreadUpdate } from './ThreadSnapshots';
import { CommandRequest, CommandRequests } from './CommandRequests';
import { ChatCommand, ThreadDetailSnapshot, ThreadHomeSnapshot, ThreadRef, ThreadRowData } from './ChatMessages';
import { common } from '@kit.AbilityKit';
import { MessageEvents, worker } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import { CloudConfigMessage, ConnectionSnapshot, DeveloperCommand, DeveloperEvent, EnvironmentRow, NetworkStatus, RuntimeCommand, RuntimeEvent } from './BridgeMessages';
import { PreferencesStorage } from '../platform/PreferencesStorage';
import { LocalizationManager } from '../wiring/LocalizationManager';

@ObservedV2
export class RuntimeState {
  @Trace status: 'starting' | 'ready' | 'failed' = 'starting';
  @Trace recoveryFile: string = '';
  @Trace recoveryRequired: boolean = false;
  @Trace thumbprint: string = '';
  @Trace environments: EnvironmentRow[] = [];
  @Trace activeId: string = '';
  @Trace network: NetworkStatus = 'unknown';
  @Trace cloud: string = 'signed-out';
  @Trace cloudConfigured: boolean = false;
  @Trace cloudRefreshing: boolean = false;
  @Trace cloudListed: boolean = false;
  @Trace cloudError: boolean = false;
  @Trace home: ThreadHomeSnapshot = { threads: [], projects: [], models: [], syncing: true };
  @Trace pairingRequested: boolean = false;
  @Trace foreground: boolean = true;
}

interface ThreadWatch {
  ref: ThreadRef;
  id: number;
  snapshot?: ThreadDetailSnapshot;
  emit: (snapshot: ThreadDetailSnapshot) => void;
}

interface ArchivedRowsResult { threads: ThreadRowData[] }

type ArchivedStatus = 'idle' | 'loading' | 'ready' | 'error' | 'unavailable';

export function shouldRefreshArchived(intent: boolean, readable: Set<string>, attempted: Set<string> | undefined,
  invalidated: boolean = false): boolean {
  if (!intent) return false;
  if (invalidated || attempted === undefined || readable.size !== attempted.size) return true;
  for (const id of readable) {
    if (!attempted.has(id)) return true;
  }
  return false;
}

function homeWithThreads(home: ThreadHomeSnapshot, threads: ThreadRowData[], archivedStatus: ArchivedStatus = 'idle'): ThreadHomeSnapshot {
  return { liveProjects: home.liveProjects, threadGroupsEnabled: home.threadGroupsEnabled,
    threadGroupsSupported: home.threadGroupsSupported, threadSettlementSupported: home.threadSettlementSupported,
    canRead: home.canRead, canOperate: home.canOperate, canWriteSettings: home.canWriteSettings,
    threads, projects: home.projects, models: home.models, syncing: home.syncing,
    archivedStatus };
}

export const RUNTIME_BRIDGE_KEY = 'RuntimeBridge';

// ArkUI V2 state values (@Local arrays, @Param records) reach here as Proxies, which the worker
// serializer rejects; copying to plain objects keeps attachments' ArrayBuffers intact.
function plainCopy(value: Object): Object {
  if (value === null || value === undefined || value instanceof ArrayBuffer) return value;
  if (Array.isArray(value)) {
    const source = value as Object[];
    const copy: Object[] = [];
    for (let index = 0; index < source.length; index++) copy.push(plainCopy(source[index]));
    return copy;
  }
  if (typeof value !== 'object') return value;
  const source = value as Record<string, Object>;
  const copy: Record<string, Object> = {};
  for (const key of Object.keys(source)) copy[key] = plainCopy(source[key]);
  return copy;
}

export class RuntimeBridge {
  readonly state = new RuntimeState();
  readonly localization = new LocalizationManager();
  private preferences: PreferencesStorage | undefined;
  private context: common.UIAbilityContext | undefined;
  private instance: worker.ThreadWorker | undefined;
  private stopping: Promise<void> | undefined;
  private bootTimer: number | undefined;
  private latestNetwork: RuntimeCommand = { type: 'NETWORK', network: 'unknown' };
  private activityQueue: RuntimeCommand[] = [];
  private callback: RuntimeCommand | undefined;
  private pairingLink: string = '';
  private nextWatch: number = 0;
  private threadWatches: Map<number, ThreadWatch> = new Map();
  private readonly requests: CommandRequests = new CommandRequests();
  private readonly imageQueue: Array<() => void> = [];
  private imageLoads: number = 0;
  private archivedRows: Map<string, ThreadRowData> = new Map<string, ThreadRowData>();
  private archivedGeneration: number = 0;
  private archivedIntent: boolean = false;
  private hasHomeSnapshot: boolean = false;
  private archivedEnvironmentIds: Set<string> | undefined;
  private archivedLoad: Promise<void> | undefined;

  private mergeArchived(active: ThreadRowData[]): ThreadRowData[] {
    for (const thread of active) this.archivedRows.delete(thread.key);
    return active.concat(Array.from(this.archivedRows.values()));
  }

  // Hold the slot through ArkUI image decoding, not just URL creation.
  scheduleImage(start: (release: () => void) => void): () => void {
    const run = (): void => {
      this.imageLoads++;
      let released = false;
      start((): void => {
        if (released) return;
        released = true;
        this.imageLoads--;
        this.imageQueue.shift()?.();
      });
    };
    if (this.imageLoads < 4) run();
    else this.imageQueue.push(run);
    return (): void => {
      const index = this.imageQueue.indexOf(run);
      if (index >= 0) this.imageQueue.splice(index, 1);
    };
  }

  initialize(context: common.UIAbilityContext): void {
    this.context = context;
    this.preferences = new PreferencesStorage(context);
    this.localization.initialize(context);
    this.state.activeId = this.preferences.get('activeEnvironment');
  }

  getCloudConfig(): CloudConfigMessage {
    return { clerkPublishableKey: this.preferences?.get('clerkPublishableKey') ?? '',
      clerkTemplate: this.preferences?.get('clerkTemplate') || 't3-relay', relayUrl: this.preferences?.get('relayUrl') ?? '' };
  }

  async configureCloud(config: CloudConfigMessage): Promise<void> {
    await this.preferences?.put('clerkPublishableKey', config.clerkPublishableKey.trim());
    await this.preferences?.put('clerkTemplate', config.clerkTemplate.trim());
    await this.preferences?.put('relayUrl', config.relayUrl.trim());
    await this.stop();
    this.start();
  }

  async resetCredentials(): Promise<void> {
    const context = this.context;
    const file = this.state.recoveryFile;
    if (context === undefined || !this.state.recoveryRequired || (file !== 'catalog.enc' && file !== 'cloud.enc')) return;
    await this.stop();
    const path = `${context.filesDir}/${file}`;
    try { if (fileIo.accessSync(path)) fileIo.unlinkSync(path); }
    catch (error) { throw new Error('Could not reset saved credentials'); }
    if (file === 'catalog.enc') {
      await this.select('');
      this.state.pairingRequested = true;
    }
    this.start();
  }

  getContext(): common.UIAbilityContext | undefined { return this.context; }
  getLanguage(): string {
    try { return this.context?.resourceManager.getConfigurationSync().locale ?? 'en'; }
    catch (error) { return 'en'; }
  }

  start(): void {
    const context = this.context;
    if (this.instance !== undefined || context === undefined) return;
    if (this.stopping !== undefined) { void this.stopping.then((): void => this.start()); return; }
    this.state.status = 'starting';
    this.state.recoveryFile = '';
    this.state.recoveryRequired = false;
    this.state.thumbprint = '';
    try {
      const instance = new worker.ThreadWorker('entry/ets/workers/RuntimeWorker.ets');
      this.instance = instance;
      const failed = (): void => {
        if (this.instance !== instance) return;
        this.stop();
        this.state.status = 'failed';
      };
      this.bootTimer = setTimeout(failed, 20000);
      instance.onerror = failed;
      instance.onmessageerror = failed;
      instance.onexit = failed;
      instance.onmessage = (event: MessageEvents): void => {
        if (this.instance !== instance) return;
        const value = event.data as RuntimeEvent;
        if (value.type === 'BOOT_FAILED') {
          this.state.recoveryFile = value.value ?? '';
          this.state.recoveryRequired = value.extra === 'reset-required';
          failed();
        }
        else if (value.type === 'READY') {
          this.clearBootTimer();
          this.state.thumbprint = value.value ?? '';
          this.state.cloud = value.extra ?? 'signed-out';
          this.state.status = 'ready';
          this.sendSignals();
          void this.refreshArchivedIfNeeded();
          for (const watch of this.threadWatches.values()) this.startThreadWatch(watch);
          const pendingAuth: RuntimeCommand | undefined = this.callback;
          this.callback = undefined;
          if (pendingAuth !== undefined) this.completeAuth(pendingAuth);
        } else if (value.type === 'SNAPSHOT' && value.value !== undefined) this.applySnapshot(value.value);
        else if (value.type === 'THREAD' && value.value !== undefined) {
          const snapshot = JSON.parse(value.value) as ThreadDetailSnapshot;
          const watch = this.threadWatches.get(snapshot.watch);
          if (watch !== undefined) {
            if (snapshot.status === 'unavailable') watch.emit(snapshot);
            else {
              watch.snapshot = snapshot.status === 'empty' ? snapshot : applyThreadUpdate(watch.snapshot, snapshot);
              watch.emit(watch.snapshot);
            }
          }
        } else this.requests.receive(value);
      };
      const cloudConfig = this.getCloudConfig();
      this.state.cloudConfigured = cloudConfig.clerkPublishableKey.trim() !== '' && cloudConfig.relayUrl.trim() !== '';
      const init: RuntimeCommand = { type: 'INIT', value: context.filesDir, extra: context.cacheDir, cloudConfig };
      instance.postMessage(init);
    } catch (error) {
      this.stop();
      this.state.status = 'failed';
    }
  }

  network(status: NetworkStatus, path: string): void {
    this.latestNetwork = { type: 'NETWORK', network: status, value: path };
    this.sendSignals();
  }

  activity(active: boolean): void {
    this.activityQueue.push({ type: 'ACTIVITY', enabled: active, time: Date.now() });
    if (this.activityQueue.length > 4) this.activityQueue.shift();
    this.sendSignals();
  }

  receivePairing(link: string): void {
    this.pairingLink = link;
    this.state.pairingRequested = true;
  }

  takePairing(): string {
    const pending = this.pairingLink;
    this.pairingLink = '';
    this.state.pairingRequested = false;
    return pending;
  }

  receiveAuth(state: string, nonce: string, ticket: string): void {
    const command: RuntimeCommand = { type: 'AUTH_CALLBACK', value: state, extra: nonce, ticket: ticket };
    if (this.state.status === 'ready') this.completeAuth(command);
    else this.callback = command;
  }

  private completeAuth(command: RuntimeCommand): void {
    if (this.state.cloud !== 'waiting') return;
    this.state.cloud = 'signing-in';
    this.request(command).result.then((): void => { this.state.cloud = 'signed-in'; })
      .catch((): void => { if (this.state.status === 'ready') this.state.cloud = 'failed'; });
  }

  collapsedGroups(): string[] {
    try {
      const keys = JSON.parse(this.preferences?.get('collapsedThreadGroups') || '[]') as string[];
      return Array.isArray(keys) ? keys.filter((key: string): boolean => typeof key === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(key)).slice(-200) : [];
    } catch (error) { return []; }
  }

  async saveCollapsedGroups(keys: string[]): Promise<void> {
    await this.preferences?.put('collapsedThreadGroups', JSON.stringify(keys.slice(-200)));
  }

  async select(id: string): Promise<void> {
    await this.preferences?.put('activeEnvironment', id);
    this.state.activeId = id;
  }

  private resetArchived(): void {
    this.archivedGeneration++;
    this.archivedEnvironmentIds = undefined;
    this.archivedRows.clear();
  }

  private refreshArchivedIfNeeded(invalidated: boolean = false): Promise<void> | undefined {
    if (!this.archivedIntent || this.state.status !== 'ready' || !this.hasHomeSnapshot) return undefined;
    const readable = new Set<string>();
    for (const environment of this.state.environments) {
      if (this.state.network !== 'offline' && environment.phase === 'connected' &&
        this.state.home.canRead?.[environment.id] === true) readable.add(environment.id);
    }
    if (!shouldRefreshArchived(this.archivedIntent, readable, this.archivedEnvironmentIds, invalidated)) return this.archivedLoad;
    this.archivedGeneration++;
    this.archivedEnvironmentIds = readable;
    this.archivedRows.forEach((row: ThreadRowData, key: string): void => {
      if (!readable.has(row.environmentId)) this.archivedRows.delete(key);
    });
    const active = this.state.home.threads.filter((thread: ThreadRowData): boolean => !thread.archived);
    this.state.home = homeWithThreads(this.state.home, this.mergeArchived(active), readable.size === 0 ? 'unavailable' : 'loading');
    if (readable.size === 0) return undefined;
    if (this.archivedLoad === undefined) this.archivedLoad = this.loadArchived();
    return this.archivedLoad;
  }

  private async loadArchived(): Promise<void> {
    try {
      // A newer generation replaces the pending target; never overlap full archive scans.
      while (this.archivedEnvironmentIds !== undefined && this.archivedEnvironmentIds.size > 0) {
        const generation = this.archivedGeneration;
        const readable = this.archivedEnvironmentIds;
        let failed = this.state.environments.some((environment: EnvironmentRow): boolean =>
          environment.phase === 'connected' && !readable.has(environment.id));
        const rows: ThreadRowData[] = [];
        await Promise.all(Array.from(readable).map(async (environmentId: string): Promise<void> => {
          try {
            const result = await this.developer<ArchivedRowsResult>({ kind: 'archived-shell-snapshot', environmentId });
            rows.push(...(result.threads ?? []));
          } catch (error) { failed = true; }
        }));
        if (generation !== this.archivedGeneration) continue;
        this.archivedRows = new Map<string, ThreadRowData>(rows.map((thread: ThreadRowData): [string, ThreadRowData] => [thread.key, thread]));
        const active = this.state.home.threads.filter((thread: ThreadRowData): boolean => !thread.archived);
        this.state.home = homeWithThreads(this.state.home, this.mergeArchived(active), failed ? 'error' : 'ready');
        return;
      }
    } finally {
      this.archivedLoad = undefined;
    }
  }

  async setShowArchived(enabled: boolean): Promise<void> {
    this.archivedIntent = enabled;
    if (!enabled) {
      this.resetArchived();
      this.state.home = homeWithThreads(this.state.home, this.state.home.threads.filter((thread: ThreadRowData): boolean => !thread.archived), 'idle');
      return;
    }
    await this.refreshArchivedIfNeeded();
  }

  async refreshArchived(): Promise<void> {
    await this.refreshArchivedIfNeeded(true);
  }

  request(command: RuntimeCommand, onEvent?: (event: DeveloperEvent) => void, timeoutMs: number = 30000): CommandRequest {
    const request = this.requests.create(timeoutMs, onEvent, (id: number): void => {
      if (command.type === 'DEVELOPER') void this.cancelDeveloper(id).catch((): void => {});
    });
    const instance = this.instance;
    if (instance === undefined || this.state.status !== 'ready') {
      this.requests.fail(request.commandId, 'Connection runtime is unavailable');
      return request;
    }
    try {
      const message: RuntimeCommand = plainCopy(command) as RuntimeCommand;
      message.id = request.commandId;
      instance.postMessage(message);
    } catch (error) { this.requests.fail(request.commandId, 'Could not reach connection runtime'); }
    return request;
  }

  startDeveloper(command: DeveloperCommand, onEvent?: (event: DeveloperEvent) => void): CommandRequest {
    return this.request({ type: 'DEVELOPER', developer: command }, onEvent, command.kind === 'terminal-attach' ? 0 : 70000);
  }

  async developer<T>(command: DeveloperCommand, onEvent?: (event: DeveloperEvent) => void): Promise<T> {
    const result = await this.startDeveloper(command, onEvent).result;
    return JSON.parse(result.value ?? 'null') as T;
  }

  async cancelDeveloper(id: number): Promise<void> {
    if (id <= 0) return;
    try { await this.request({ type: 'DEVELOPER_CANCEL', developerId: id }).result; }
    finally { this.requests.fail(id, 'Operation cancelled'); }
  }

  async chat(command: ChatCommand): Promise<string> {
    const result = await this.request({ type: 'CHAT', chat: command }, undefined, 130000).result;
    return result.value ?? '';
  }

  watchThread(ref: ThreadRef, emit: (snapshot: ThreadDetailSnapshot) => void): number {
    const watch: ThreadWatch = { ref: ref, id: ++this.nextWatch, emit: emit };
    this.threadWatches.set(watch.id, watch);
    if (this.state.status === 'ready') this.startThreadWatch(watch);
    return watch.id;
  }

  private startThreadWatch(watch: ThreadWatch): void {
    watch.snapshot = undefined;
    void this.chat({ kind: 'watch', environmentId: watch.ref.environmentId, threadId: watch.ref.id, watch: watch.id })
      .catch((): void => {});
  }

  unwatchThread(id: number): void {
    const watch = this.threadWatches.get(id);
    if (watch === undefined) return;
    this.threadWatches.delete(id);
    if (this.state.status === 'ready') {
      void this.chat({ kind: 'unwatch', environmentId: watch.ref.environmentId, watch: id }).catch((): void => {});
    }
  }

  stop(): Promise<void> {
    this.clearBootTimer();
    const instance = this.instance;
    this.instance = undefined;
    this.state.status = 'starting';
    this.state.environments = [];
    this.state.home = { threads: [], projects: [], models: [], syncing: true };
    this.hasHomeSnapshot = false;
    this.resetArchived();
    this.state.cloudRefreshing = false;
    this.requests.clear();
    if (instance === undefined) return this.stopping ?? Promise.resolve();
    instance.onerror = undefined;
    instance.onmessageerror = undefined;
    this.stopping = new Promise<void>((resolve): void => {
      let finished = false;
      const finish = (): void => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        instance.onmessage = undefined;
        instance.onexit = undefined;
        try { instance.terminate(); } catch (error) { /* Worker may already have exited. */ }
        resolve();
      };
      const timer = setTimeout(finish, 3000);
      instance.onexit = finish;
      instance.onmessage = (event: MessageEvents): void => { if ((event.data as RuntimeEvent).type === 'STOPPED') finish(); };
      const stop: RuntimeCommand = { type: 'STOP' };
      try { instance.postMessage(stop); } catch (error) { finish(); }
    }).finally((): void => { this.stopping = undefined; });
    return this.stopping;
  }

  destroy(): void {
    this.localization.dispose();
    this.stop();
    this.threadWatches.clear();
    this.context = undefined;
    this.preferences = undefined;
    this.activityQueue = [];
    this.callback = undefined;
    this.pairingLink = '';
    this.state.pairingRequested = false;
  }

  private sendSignals(): void {
    const instance = this.instance;
    if (instance === undefined || this.state.status !== 'ready') return;
    try {
      instance.postMessage(this.latestNetwork);
      for (const item of this.activityQueue) instance.postMessage(item);
      this.activityQueue = [];
    } catch (error) {
      this.stop();
      this.state.status = 'failed';
    }
  }

  private applySnapshot(raw: string): void {
    const snapshot = JSON.parse(raw) as ConnectionSnapshot;
    let archivedHomeChanged = false;
    if (snapshot.home !== undefined) {
      this.hasHomeSnapshot = true;
      const previous = this.state.home;
      const next = applyHomeUpdate(previous, snapshot.home);
      if (this.archivedIntent) {
        const active = next.threads.filter((thread: ThreadRowData): boolean => !thread.archived);
        // Remote archiving can appear as a removal from the active shell, without an archived row.
        const activeKeys = new Set<string>(active.map((thread: ThreadRowData): string => thread.key));
        archivedHomeChanged = previous.threads.some((thread: ThreadRowData): boolean => !thread.archived && !activeKeys.has(thread.key));
        this.state.home = homeWithThreads(next, this.mergeArchived(active), previous.archivedStatus);
      } else this.state.home = next;
    }
    if (snapshot.environments !== undefined) this.state.environments = snapshot.environments;
    if (snapshot.network !== undefined) this.state.network = snapshot.network;
    if (snapshot.cloudRefreshing !== undefined) this.state.cloudRefreshing = snapshot.cloudRefreshing;
    if (snapshot.cloudListed !== undefined) this.state.cloudListed = snapshot.cloudListed;
    if (snapshot.cloudError !== undefined) this.state.cloudError = snapshot.cloudError;
    if (snapshot.home !== undefined || snapshot.environments !== undefined || snapshot.network !== undefined) {
      void this.refreshArchivedIfNeeded(archivedHomeChanged);
    }
  }

  private clearBootTimer(): void {
    if (this.bootTimer !== undefined) clearTimeout(this.bootTimer);
    this.bootTimer = undefined;
  }
}
