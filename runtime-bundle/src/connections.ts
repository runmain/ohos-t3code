import type { IssueListResult, PullRequestListResult, RepositoryIdentity } from '@t3tools/contracts';
import { projectArchivedThreads, publicToolFields, workImages } from './chatProjection.ts';
import { makeDiffCache } from './diffCache.ts';
import { highlightSource, languageForPath } from './codeTokens.ts';
import { AssetCreateUrlInput, AuthOrchestrationOperateScope, ProjectId, ProjectCreateNewInput, VcsListRefsInput } from '@t3tools/contracts';
import * as Commands from '@t3tools/client-runtime/operations/commands';
import { ensureBrowseDirectoryPath, findProjectByPath, getBrowseParentPath, inferProjectTitleFromPath } from '@t3tools/client-runtime/state/projects';
import { htmlRenderFileName } from '@t3tools/shared/htmlRender';
import { isImageEmbed } from './markdown.ts';
import { resolveMediaSource } from '../../../../packages/client-runtime/src/mediaSource.ts';
import { ORCHESTRATION_V2_WS_METHODS, OrchestrationGetFullThreadDiffInput, OrchestrationV2GetTurnItemInput } from '@t3tools/contracts';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import type { ChatCommand, ProviderCommand } from '../../entry/src/main/ets/bridge/ChatMessages.ts';
import type { DeveloperCommand, DeveloperEvent } from '../../entry/src/main/ets/bridge/BridgeMessages.ts';
import { findProjectForChangeRequest, findProjectOnChangeRequestHost } from '../../../../packages/client-runtime/src/changeRequestLinks.ts';
import { sourceControlClients } from '../../../../packages/client-runtime/src/sourceControlClients.ts';
import { chatLayer, makeThreadResumes, watchHome, watchThread, type HomeEnvironment, type LoadCommands } from './chatState.ts';
import { executeChat, readSession } from './chatCommands.ts';
import { AuthSettingsWriteScope, ThreadId, clientRpcRequiredScopes, sessionGrantsScope, type OrchestrationV2ThreadProjection, WS_METHODS } from '@t3tools/contracts';
import { ThreadHistoryController } from '@t3tools/client-runtime/state/threads';
import { Connection, ConnectionBlockedError, ConnectionOnboarding, ConnectionTransientError,
  Connectivity, EnvironmentRegistry, EnvironmentSupervisor, Wakeups, type SupervisorConnectionState } from '@t3tools/client-runtime/connection';
import { ClientCapabilities, PlatformConnectionSource } from '@t3tools/client-runtime/platform';
import { createManagedRelaySession, Discovery, ManagedRelay } from '@t3tools/client-runtime/relay';
import { EnvironmentId, IssueCommentInput, IssueDetailInput, IssueListInput,
  IssueSetStateInput, PullRequestActionInput, PullRequestCommentInput,
  PullRequestDiffFileContentsInput, PullRequestDiffInput, PullRequestListInput,
  PullRequestRef, PullRequestSubmitReviewInput, UsageSummaryInput,
  ProjectListEntriesInput, ProjectSearchEntriesInput, ProjectReadFileInput, FilesystemBrowseInput,
  TerminalAttachInput, TerminalCloseInput, TerminalResizeInput,
  TerminalWriteInput } from '@t3tools/contracts';
import { RelayMobileClientId } from '@t3tools/contracts/relay';
import * as PullRequestDiffLoader from '@t3tools/client-runtime/state/pullRequestDiffHttp';
import { currentSession, requestGuarded, RpcPermissionGuard, scopeRequiredError } from '@t3tools/client-runtime/rpc/client';
import { decodeRelayJwt } from '@t3tools/shared/relayJwt';
import * as Base64 from 'effect/encoding/Base64';
import * as Result from 'effect/Result';
import * as Effect from 'effect/Effect';
import type * as HttpClient from 'effect/http/HttpClient';
import * as Layer from 'effect/Layer';
import * as Logger from 'effect/Logger';
import * as Queue from 'effect/Queue';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as Socket from 'effect/socket/Socket';
import { parsePairingInput } from '../../entry/src/main/ets/platform/ConnectionLinks.ts';
import { cacheLayer, type CacheStorage } from './cache.ts';
import { BufferedCacheStorage } from './bufferedCache.ts';
import { isClerkAttempt, isClerkSession, makeClerkOAuth, type ClerkAttempt, type ClerkSession } from './clerk.ts';
import { makeSignals } from './signals.ts';
import { catalogLayer, type EncryptedStorage } from './storage.ts';
import { resolveMarkdownFileLink } from '@t3tools/shared/markdownLinks';
import { filePreviewKind } from '@t3tools/shared/filePreview';

interface DeveloperSignal {
  readonly aborted: boolean;
  addEventListener(type: string, listener: () => void, options?: Object): void;
  removeEventListener(type: string, listener: () => void): void;
}

function projectList(rows?: PullRequestListResult | IssueListResult, failure?: string) {
  return {
    entries: rows?.entries ?? [],
    providers: rows && 'providers' in rows ? rows.providers.map(({ configured }) => ({ configured })) : [],
    trackers: rows && 'trackers' in rows ? rows.trackers.map(({ configured }) => ({ configured })) : [],
    errors: rows?.errors.map((error) => ({ reason: 'reason' in error ? error.reason : undefined })) ?? [],
    failure,
    truncated: rows && 'truncated' in rows ? rows.truncated : false,
    nextCursors: rows?.nextCursors ?? {},
  };
}

function explicitHttpPort(url: string): number | undefined {
  const authority = url.slice(url.indexOf('//') + 2).split(/[/?#]/, 1)[0] ?? '';
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    const suffix = close < 0 ? '' : authority.slice(close + 1);
    return /^:\d+$/.test(suffix) ? Number(suffix.slice(1)) : undefined;
  }
  const colon = authority.lastIndexOf(':');
  const port = colon < 0 ? '' : authority.slice(colon + 1);
  return colon >= 0 && /^\d+$/.test(port) ? Number(port) : undefined;
}

function httpAuthority(url: string): { protocol: 'http:' | 'https:'; port: number } | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return { protocol: parsed.protocol, port: Number(parsed.port || (parsed.protocol === 'https:' ? '443' : '80')) };
  } catch {
    return undefined;
  }
}

function identityWebAuthority(identity: RepositoryIdentity): { protocol: 'http:' | 'https:'; port: number } | undefined {
  for (const candidate of [identity.webUrl, identity.locator.remoteUrl]) {
    if (candidate === undefined) continue;
    const authority = httpAuthority(candidate);
    if (authority !== undefined) return authority;
  }
  return undefined;
}

function explicitPortMatchesWebUrl(url: string, identity: RepositoryIdentity): boolean {
  const request = httpAuthority(url);
  if (request === undefined) return false;
  const web = identityWebAuthority(identity);
  if (explicitHttpPort(url) === undefined) {
    if (web === undefined) return request.port === (request.protocol === 'https:' ? 443 : 80);
    return web.port === 80 || web.port === 443;
  }
  if (web === undefined) return request.port === (request.protocol === 'https:' ? 443 : 80);
  return request.protocol === web.protocol && request.port === web.port;
}

function changeRequestLinkForUrl(url: string) {
  const parsedUrl = new URL(url);
  const parsed = sourceControlClients.parseChangeRequestUrl(url)?.link;
  if (parsed === undefined) return undefined;
  const port = explicitHttpPort(url);
  const defaultPort = parsedUrl.protocol === 'https:' ? 443 : parsedUrl.protocol === 'http:' ? 80 : undefined;
  return port === undefined || port === defaultPort ? parsed : { ...parsed, authority: parsedUrl.host.toLowerCase() };
}

export interface CloudConfig {
  readonly clerkPublishableKey: string;
  readonly clerkTemplate: string;
  readonly relayUrl: string;
}
const noCloud: CloudConfig = { clerkPublishableKey: '', clerkTemplate: 't3-relay', relayUrl: 'https://cloud-unconfigured.invalid' };

function cloudConfiguration(value: CloudConfig | undefined): CloudConfig {
  if (value === undefined || value.clerkPublishableKey === '') return noCloud;
  clerkOrigin(value.clerkPublishableKey);
  const url = new URL(value.relayUrl);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) ||
    url.username || url.password || url.pathname !== '/' || url.search || url.hash || !/^[\w-]{1,128}$/.test(value.clerkTemplate)) {
    throw new Error('Invalid cloud configuration');
  }
  return { ...value, relayUrl: url.origin };
}

function clerkOrigin(key: string): string {
  const encoded = /^pk_(?:test|live)_(.+)$/.exec(key)?.[1];
  const decoded = encoded === undefined ? undefined : Result.getOrUndefined(Base64.decodeString(encoded));
  const hostname = decoded?.replace(/\$$/, '');
  if (hostname === undefined || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(hostname)) throw new Error('Invalid Clerk configuration');
  return `https://${hostname}`;
}

export interface ConnectionHost {
  readonly catalog: EncryptedStorage;
  readonly cloud: EncryptedStorage;
  readonly cache: CacheStorage;
  readonly cloudConfig?: CloudConfig;
}

interface CloudDocument {
  readonly tenant?: string;
  readonly session?: ClerkSession;
  readonly accountId?: string;
  readonly attempt?: ClerkAttempt;
}

const listenerStream = <A>(subscribe: (listener: (value: A) => void) => () => void) =>
  Stream.callback<A>((queue) => Effect.acquireRelease(Effect.sync(() => subscribe((value) => {
    Queue.offerUnsafe(queue, value);
  })), (stop) => Effect.sync(stop)).pipe(Effect.asVoid));

const unsupported = Effect.fail(new ConnectionBlockedError({ reason: 'unsupported', detail: 'SSH is not supported on this device.' }));
const signedOut = new ConnectionBlockedError({ reason: 'authentication', detail: 'Sign in to T3 Connect.' });

type RelayDependencies = HttpClient.HttpClient | ManagedRelay.ManagedRelayDpopSigner;

export function makeConnections(host: ConnectionHost, fetch: typeof globalThis.fetch,
  random: (length: number) => Uint8Array, platform: Layer.Layer<RelayDependencies>,
  relayLayer: (relayUrl: string, clientId: typeof RelayMobileClientId) => Layer.Layer<ManagedRelay.ManagedRelayClient, never, RelayDependencies>,
  webSocketFactory: Socket.WebSocketConstructor["Service"] = (url, options) => new globalThis.WebSocket(url, options as string)) {
  const config = cloudConfiguration(host.cloudConfig);
  const tenant = config === noCloud ? '' : JSON.stringify(config);
  const signals = makeSignals();
  const cache = new BufferedCacheStorage(host.cache);
  const resumes = makeThreadResumes();
  let document: CloudDocument = {};
  let saveTail = Promise.resolve();
  const updateCloud = (apply: (current: CloudDocument) => CloudDocument) => {
    const operation = saveTail.then(async () => {
      const next = apply(document);
      if (next === document) return;
      await host.cloud.save(JSON.stringify(Object.keys(next).length === 0 ? next : { ...next, tenant }));
      document = next;
    });
    saveTail = operation.catch(() => {});
    return operation;
  };
  const clerk = makeClerkOAuth({ origin: config === noCloud ? 'https://cloud-unconfigured.invalid' : clerkOrigin(config.clerkPublishableKey), template: config.clerkTemplate },
    fetch, random,
    (attempt) => updateCloud((current) => ({ ...current, attempt: attempt ?? undefined })),
    (session) => updateCloud((current) => current.session?.id === session.id ? { ...current, session } : current),
  );
  const cloudSession = (accountId: string, session: ClerkSession) => createManagedRelaySession({ accountId, readClerkToken: () => clerk.token(session) });
  let identity: ReturnType<typeof cloudSession> | undefined;
  const auth = Layer.mergeAll(
    Layer.succeed(ClientCapabilities.CloudSession, {
      identity: Effect.sync(() => Option.fromUndefinedOr(identity)),
      clerkToken: Effect.suspend(() => identity === undefined ? Effect.fail(signedOut) : identity.readClerkToken().pipe(
        Effect.mapError(() => new ConnectionTransientError({ reason: 'network', detail: 'T3 Connect could not refresh sign-in.' })),
        Effect.flatMap((token) => token === null ? Effect.fail(signedOut) : Effect.succeed(token)),
      )),
    }),
    Layer.succeed(ClientCapabilities.ClientPresentation, { metadata: { label: 'Agent Harbor', deviceType: 'mobile', os: 'HarmonyOS', surface: 'mobile' } }),
    Layer.succeed(ClientCapabilities.PrimaryEnvironmentAuth, { bearerToken: Effect.succeedNone }),
    Layer.succeed(ClientCapabilities.RelayDeviceIdentity, { deviceId: Effect.succeedNone }),
    Layer.succeed(ClientCapabilities.SshEnvironmentGateway, { provision: () => unsupported, prepare: () => unsupported, disconnect: () => Effect.void }),
    Layer.succeed(PlatformConnectionSource.PlatformConnectionSource, { registrations: Stream.empty }),
  );
  const diffLayer = PullRequestDiffLoader.layer.pipe(Layer.provideMerge(platform));
  const layers = Layer.mergeAll(
    auth, cacheLayer(cache, resumes.clear), catalogLayer(host.catalog), diffLayer,
    Layer.succeed(SecureRandom.SecureRandom, SecureRandom.make(random)),
    Connectivity.layer({ status: Effect.sync(signals.status), changes: listenerStream(signals.onNetwork) }),
    Wakeups.layer({ changes: listenerStream(signals.onWake) }),
    Layer.succeed(Socket.WebSocketConstructor, webSocketFactory),
    relayLayer(config.relayUrl, RelayMobileClientId).pipe(Layer.provideMerge(platform)),
  );
  const runtime = ManagedRuntime.make(Connection.layerWithOptions({ directWebSocketHeaders: true, routeOrder: 'saved',
    omitKeybindings: true, sparseSettings: true, pingInterval: '10 seconds' }).pipe(
    Layer.provideMerge(layers), Layer.provideMerge(Logger.layer([])),
    (connection) => chatLayer.pipe(Layer.provideMerge(connection)),
  ));
  const registry = EnvironmentRegistry.EnvironmentRegistry;
  const relay = ManagedRelay.ManagedRelayClient;
  const discovery = Discovery.RelayEnvironmentDiscovery;

  const observe = (emit: (snapshot: string) => void) => runtime.runFork(Effect.gen(function* () {
    const service = yield* registry;
    const cloud = yield* discovery;
    yield* SubscriptionRef.changes(service.entries).pipe(
      Stream.switchMap((entries) => Stream.callback<string>((queue) => Effect.gen(function* () {
        const phases = new Map<EnvironmentId, SupervisorConnectionState>();
        const publish = () => Queue.offerUnsafe(queue, JSON.stringify({
          environments: Array.from(entries.values(), (entry) => {
            const state = phases.get(entry.target.environmentId);
            return {
              id: entry.target.environmentId, label: entry.target.label, enabled: entry.enabled,
              route: entry.target._tag === 'RelayConnectionTarget' ? 'relay' : 'direct',
              phase: !entry.enabled ? 'disabled' : entry.unsupportedReason ? 'blocked' : state?.phase ?? 'available',
              stage: state?.stage ?? '', reason: state?.lastFailure?.reason ?? '',
            };
          }),
        }));
        publish();
        for (const id of entries.keys()) {
          yield* service.stateChanges(id).pipe(Stream.runForEach((state) => Effect.sync(() => {
            phases.set(id, state);
            publish();
          })), Effect.forkScoped);
        }
        yield* Effect.never;
      }))),
      Stream.merge(SubscriptionRef.changes(service.networkStatus).pipe(Stream.map((network) => JSON.stringify({ network })))),
      Stream.merge(SubscriptionRef.changes(cloud.state).pipe(Stream.map((state) => JSON.stringify({
        cloudRefreshing: state.refreshing, cloudListed: state.listed, cloudError: Option.isSome(state.error),
      })))),
      Stream.runForEach((snapshot) => Effect.sync(() => emit(snapshot))),
    );
  }));

  const refresh = config === noCloud ? Effect.void : discovery.use((service) => service.refresh);
  const selections = new Map<number, { watch: number; abort: AbortController; environmentId: string;
    threadId: string; projection?: OrchestrationV2ThreadProjection; commands?: ProviderCommand[]; rows?: Map<string, number>; order?: string }>();
  const homeEnvironments = new Map<EnvironmentId, HomeEnvironment>();
  const diffCache = makeDiffCache();
  const runGuarded = <A, E, R extends EnvironmentSupervisor.EnvironmentSupervisor | SecureRandom.SecureRandom | PullRequestDiffLoader.PullRequestDiffLoader | HttpClient.HttpClient>(
      environmentId: EnvironmentId, signal: AbortSignal, effect: Effect.Effect<A, E, R>,
    ): Promise<A> => runtime.runPromise(registry.use((service) => service.run(environmentId, Effect.gen(function* () {
      const context = yield* Effect.context<Effect.Services<typeof readSession>>();
      const session = yield* Effect.cached(readSession.pipe(Effect.provide(context)));
      const guard = {
        authorize: (_id: string, method: string, input: unknown) => {
          const required = clientRpcRequiredScopes(method, input);
          if (required.length === 0) return Effect.void;
          return session.pipe(Effect.mapError(() => scopeRequiredError(required[0]!)), Effect.flatMap((state) => {
            const missing = required.find((scope) => !sessionGrantsScope(state, scope));
            return missing === undefined ? Effect.void : Effect.fail(scopeRequiredError(missing));
          }));
        },
      };
      return yield* effect.pipe(Effect.provideService(RpcPermissionGuard, guard));
    }))), { signal });
  const loadCommands: LoadCommands = async (id, provider, cwd, signal) => {
    const result = await runGuarded(id, signal, requestGuarded(WS_METHODS.serverRefreshProviders, {
      instanceId: provider.instanceId, cwd, workspaceSnapshotsOnDemand: true,
      ...(provider.catalogDigest ? { providerCatalogsOnDemand: true, machineCatalog: true } : {}),
    }).pipe(Effect.timeout('15 seconds')));
    return result.providers.find(item => item.instanceId === provider.instanceId);
  };
  const developer = async (command: DeveloperCommand, emit?: (event: DeveloperEvent) => void, signal?: DeveloperSignal): Promise<string> => {
    if (command === null || typeof command !== 'object' || typeof command.environmentId !== 'string' ||
      command.environmentId.trim() === '' || typeof command.kind !== 'string') throw new Error('Invalid developer command');
    const environmentId = EnvironmentId.make(command.environmentId);
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    const run = <A, E, R extends EnvironmentSupervisor.EnvironmentSupervisor | SecureRandom.SecureRandom | PullRequestDiffLoader.PullRequestDiffLoader | HttpClient.HttpClient>(
      effect: Effect.Effect<A, E, R>,
    ): Promise<A> => runGuarded(environmentId, abortController.signal, effect);
    try {
    switch (command.kind) {
      case 'command-output': {
        const input = Schema.decodeUnknownSync(OrchestrationV2GetTurnItemInput)(command.input);
        const { item } = await run(requestGuarded(ORCHESTRATION_V2_WS_METHODS.getTurnItem, input));
        if (item?.type === 'dynamic_tool' && item.id === input.itemId && item.threadId === input.threadId) {
          // The server strips bytes for viewed files; their compacted output may still carry an unservable marker.
          return JSON.stringify({ output: publicToolFields(item.output), images: workImages(item).filter(image =>
            !item.viewedImagePath || image.source !== undefined) });
        }
        if (item?.type !== 'command_execution' || item.id !== input.itemId || item.threadId !== input.threadId) {
          throw new Error('Command output is unavailable');
        }
        return JSON.stringify({ output: item.output ?? '' });
      }
      case 'archived-shell-snapshot': {
        const result = await run(requestGuarded(ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot, {
          compactShell: true, compactIds: true,
        }));
        const label = homeEnvironments.get(environmentId)?.label ?? environmentId;
        return JSON.stringify({ threads: projectArchivedThreads(result, environmentId, label) });
      }
      case 'html-render-preview': {
        const { attachmentId, title } = command.input;
        if (!/^[a-zA-Z0-9_-]+-html$/.test(attachmentId)) throw new Error('Unsupported report reference');
        const input = Schema.decodeUnknownSync(AssetCreateUrlInput)({ resource: { _tag: 'attachment', attachmentId,
          fileName: htmlRenderFileName(title), mimeType: 'text/html', disposition: 'inline' } });
        return JSON.stringify(await run(Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const prepared = yield* SubscriptionRef.get(supervisor.prepared);
          if (Option.isNone(prepared)) throw new Error('Connect to the environment to continue.');
          const result = yield* requestGuarded(WS_METHODS.assetsCreateUrl, input);
          return { url: new URL(result.relativeUrl, prepared.value.httpBaseUrl).href, expiresAt: result.expiresAt };
        })));
      }
      case 'markdown-link': {
        const { href, workspaceRoot, threadId } = command.input;
        if (/[\u0000-\u001f\u007f]/.test(href)) throw new Error('Unsupported link');
        if (/^https?:\/\//i.test(href)) {
          const url = new URL(href);
          if (url.username || url.password) throw new Error('Unsupported link');
          return JSON.stringify({ kind: 'url', url: url.href });
        }
        const target = resolveMarkdownFileLink(href, workspaceRoot || undefined);
        if (target === null || /[\u0000-\u001f\u007f]/.test(target.position.path)) throw new Error('Unsupported link');
        const path = target.position.path;
        const kind = filePreviewKind({ name: path });
        if (['text', 'markdown', 'mermaid', 'ipynb'].includes(kind) || kind === 'unsupported' && languageForPath(path) !== 'text') {
          const input = Schema.decodeUnknownSync(ProjectReadFileInput)({ cwd: workspaceRoot, relativePath: path });
          const result = await run(requestGuarded(WS_METHODS.projectsReadFile, input));
          return JSON.stringify({ kind: 'file', line: target.position.line ?? 1,
            file: { ...result, lines: highlightSource(result.contents, languageForPath(result.relativePath)) } });
        }
        const input = Schema.decodeUnknownSync(AssetCreateUrlInput)({ resource: { _tag: 'media-file', threadId, path,
          ...(['html', 'image', 'pdf', 'audio', 'video'].includes(kind) ? {} : { disposition: 'attachment' }) } });
        return JSON.stringify(await run(Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const prepared = yield* SubscriptionRef.get(supervisor.prepared);
          if (Option.isNone(prepared)) throw new Error('Connect to the environment to continue.');
          const result = yield* requestGuarded(WS_METHODS.assetsCreateUrl, input);
          return { kind: 'url', url: new URL(result.relativeUrl, prepared.value.httpBaseUrl).href,
            name: path.split(/[\\/]/).at(-1), ...(['html', 'image'].includes(kind) ? { preview: kind } : {}) };
        })));
      }
      case 'tool-image-preview': {
        const input = Schema.decodeUnknownSync(AssetCreateUrlInput)({ resource: { _tag: 'tool-output-image', ...command.input } });
        return JSON.stringify(await run(Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const prepared = yield* SubscriptionRef.get(supervisor.prepared);
          if (Option.isNone(prepared)) throw new Error('Connect to the environment to continue.');
          const result = yield* requestGuarded(WS_METHODS.assetsCreateUrl, input);
          if (!result.relativeUrl.trim()) throw new Error('Empty image URL');
          return { url: new URL(result.relativeUrl, prepared.value.httpBaseUrl).href, expiresAt: result.expiresAt };
        })));
      }
      case 'markdown-image-preview': {
        if (!isImageEmbed(command.input.source)) throw new Error('Unsupported image source');
        const media = resolveMediaSource(command.input.source, { threadId: ThreadId.make(command.input.threadId),
          workspaceRoot: command.input.workspaceRoot, imageEmbed: true });
        if (media?.kind !== 'image' || media.access === 'unavailable') throw new Error('Unsupported image source');
        if (media.access === 'direct') {
          if (!/^https?:\/\//i.test(media.uri) && !/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(media.uri)) throw new Error('Unsupported image source');
          if (/^https?:/i.test(media.uri)) { const url = new URL(media.uri); if (url.username || url.password) throw new Error('Unsupported image source'); }
          return JSON.stringify({ url: media.uri, expiresAt: Date.now() + 30 * 60_000 });
        }
        const input = Schema.decodeUnknownSync(AssetCreateUrlInput)({ resource: media.resource });
        return JSON.stringify(await run(Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const prepared = yield* SubscriptionRef.get(supervisor.prepared);
          if (Option.isNone(prepared)) throw new Error('Connect to the environment to continue.');
          const result = yield* requestGuarded(WS_METHODS.assetsCreateUrl, input);
          if (!result.relativeUrl.trim()) throw new Error('Empty image URL');
          return { url: new URL(result.relativeUrl, prepared.value.httpBaseUrl).href, expiresAt: result.expiresAt };
        })));
      }
      case 'attachment-preview': {
        if (!/^image\/(?:png|jpeg|gif|webp|bmp|avif|heic|heif)$/i.test(command.input.mimeType)) throw new Error('Unsupported image type');
        const input = Schema.decodeUnknownSync(AssetCreateUrlInput)({ resource: { _tag: 'attachment',
          attachmentId: command.input.attachmentId, fileName: command.input.fileName, mimeType: command.input.mimeType, disposition: 'inline' } });
        return JSON.stringify(await run(Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const prepared = yield* SubscriptionRef.get(supervisor.prepared);
          if (Option.isNone(prepared)) throw new Error('Connect to the environment to continue.');
          const result = yield* requestGuarded(WS_METHODS.assetsCreateUrl, input);
          if (!result.relativeUrl.trim()) throw new Error('Empty image URL');
          return { url: new URL(result.relativeUrl, prepared.value.httpBaseUrl).href, expiresAt: result.expiresAt,
            width: result.imageDimensions?.width, height: result.imageDimensions?.height };
        })));
      }
      case 'parse-diff': return JSON.stringify(diffCache.create(command.patch, command.offset ?? 0, 500, command.path));
      case 'diff-page': return JSON.stringify(diffCache.page(command.diffId, command.offset, 500, command.path));
      case 'release-diff': diffCache.release(command.diffId); return JSON.stringify({ ok: true });
      case 'thread-diff': {
        const result = await run(requestGuarded(ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff,
          Schema.decodeUnknownSync(OrchestrationGetFullThreadDiffInput)(command.input)));
        const patch = [result.diff, ...(result.repositories ?? []).map((repository) => repository.diff)].filter(Boolean).join('\n');
        return JSON.stringify({ patch, truncated: patch.includes('\n\n[truncated]'), nextCursor: null });
      }
      case 'pull-request-list':
        return JSON.stringify(await run(requestGuarded(WS_METHODS.pullRequestsList,
          Schema.decodeUnknownSync(PullRequestListInput)(command.input)).pipe(Effect.match({
          onSuccess: (rows) => projectList(rows),
          onFailure: (error) => projectList('listResult' in error ? error.listResult : undefined,
            error._tag === 'PullRequestUnavailableError' ? error.reason :
              error._tag === 'PullRequestOperationError' ? 'project' :
              error._tag === 'EnvironmentAuthorizationError' ? 'permission' : 'connection'),
        }))));
      case 'resolve-pull-request-url': {
        const { url } = command.input;
        if (!/^https?:\/\//i.test(url) || /[\u0000-\u0020\u007f]/.test(url)) throw new Error('Invalid pull request URL');
        const parsed = new URL(url);
        if (parsed.username || parsed.password) throw new Error('Invalid pull request URL');
        const projectId = command.input.projectId ? ProjectId.make(command.input.projectId) : undefined;
        const projects = (homeEnvironments.get(environmentId)?.snapshot?.projects ?? [])
          .filter((project) => project.archivedAt == null)
          .filter((project) => project.repositoryIdentity != null || (project.trackedFolders?.length ?? 0) > 0)
          .map(({ id, repositoryIdentity }) => ({ id, environmentId, repositoryIdentity }));
        const candidates = projectId === undefined ? projects.filter((project) => {
          const provider = project.repositoryIdentity?.provider;
          return provider !== undefined && provider !== 'unknown' && sourceControlClients.find(provider) !== undefined;
        }) :
          projects.filter((project) => project.id === projectId);
        const link = changeRequestLinkForUrl(url);
        if (link === undefined) throw new Error('No matching pull request project');
        const targetProject = projectId === undefined ?
          (() => {
            const portCompatible = candidates.filter((project) => project.repositoryIdentity !== undefined &&
              project.repositoryIdentity !== null && explicitPortMatchesWebUrl(url, project.repositoryIdentity));
            return findProjectForChangeRequest(portCompatible, link) ?? findProjectOnChangeRequestHost(portCompatible, link);
          })() :
          (() => {
            const project = candidates[0];
            const identity = project?.repositoryIdentity;
            if (!project) return undefined;
            if (!identity || !identity.provider || identity.provider === 'unknown' ||
              !explicitPortMatchesWebUrl(url, identity)) return undefined;
            const definition = sourceControlClients.find(identity.provider);
            return definition?.isChangeRequestInRepository(identity, link) ? project : undefined;
          })();
        const target = targetProject === undefined ? undefined : { project: targetProject, host: link.authority ?? link.host,
          repository: link.repository, number: link.number };
        if (!target) throw new Error('No matching pull request project');
        return JSON.stringify({ projectId: target.project.id, host: target.host, repository: target.repository, number: target.number });
      }
      case 'pull-request-detail':
        return JSON.stringify(await run(requestGuarded(WS_METHODS.pullRequestsDetail, Schema.decodeUnknownSync(PullRequestRef)(command.input))));
      case 'pull-request-checks':
        return JSON.stringify(await run(requestGuarded(WS_METHODS.pullRequestsChecks, Schema.decodeUnknownSync(PullRequestRef)(command.input))));
      case 'pull-request-activity':
        return JSON.stringify(await run(requestGuarded(WS_METHODS.pullRequestsActivity, Schema.decodeUnknownSync(PullRequestRef)(command.input))));
      case 'pull-request-diff': {
        const input = Schema.decodeUnknownSync(PullRequestDiffInput)(command.input);
        const loader = PullRequestDiffLoader.PullRequestDiffLoader;
        return JSON.stringify(await run(Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const prepared = yield* SubscriptionRef.get(supervisor.prepared);
          if (Option.isNone(prepared)) throw new Error('Connect to the environment to continue.');
          const service = yield* loader;
          return yield* service.load(prepared.value, input);
        })));
      }
      case 'pull-request-diff-file-contents':
        return JSON.stringify(await run(requestGuarded(WS_METHODS.pullRequestsDiffFileContents,
          Schema.decodeUnknownSync(PullRequestDiffFileContentsInput)(command.input))));
      case 'pull-request-action': {
        await run(requestGuarded(WS_METHODS.pullRequestsRunAction, Schema.decodeUnknownSync(PullRequestActionInput)(command.input)));
        return JSON.stringify({ ok: true });
      }
      case 'pull-request-approve': {
        const input = command.input;
        await run(requestGuarded(WS_METHODS.pullRequestsSubmitReview, Schema.decodeUnknownSync(PullRequestSubmitReviewInput)({
          projectId: input.projectId, host: input.host, expectedAccountId: input.expectedAccountId,
          repository: input.repository, number: input.number, allowStale: input.allowStale,
          expectedHeadSha: input.expectedHeadSha, verdict: 'approve', body: input.body ?? '', comments: [],
        })));
        return JSON.stringify({ ok: true });
      }
      case 'pull-request-comment':
        await run(requestGuarded(WS_METHODS.pullRequestsComment, Schema.decodeUnknownSync(PullRequestCommentInput)(command.input)));
        return JSON.stringify({ ok: true });
      case 'issue-list':
        return JSON.stringify(await run(requestGuarded(WS_METHODS.issuesList,
          Schema.decodeUnknownSync(IssueListInput)(command.input)).pipe(Effect.match({
          onSuccess: (rows) => projectList(rows),
          onFailure: (error) => projectList(undefined, error._tag === 'EnvironmentAuthorizationError' ? 'permission' : 'connection'),
        }))));
      case 'issue-detail':
        return JSON.stringify(await run(requestGuarded(WS_METHODS.issuesDetail, Schema.decodeUnknownSync(IssueDetailInput)(command.input))));
      case 'issue-comment':
        await run(requestGuarded(WS_METHODS.issuesComment, Schema.decodeUnknownSync(IssueCommentInput)(command.input)));
        return JSON.stringify({ ok: true });
      case 'issue-state':
        await run(requestGuarded(WS_METHODS.issuesSetState, Schema.decodeUnknownSync(IssueSetStateInput)(command.input)));
        return JSON.stringify({ ok: true });
      case 'file-tree':
        return JSON.stringify(await run(requestGuarded(WS_METHODS.projectsListEntries, Schema.decodeUnknownSync(ProjectListEntriesInput)(command.input))));
      case 'file-search':
        return JSON.stringify(await run(requestGuarded(WS_METHODS.projectsSearchEntries, Schema.decodeUnknownSync(ProjectSearchEntriesInput)(command.input))));
      case 'vcs-list-refs': {
        const { projectId, ...input } = command.input;
        return JSON.stringify(await run(Effect.gen(function* () {
          const result = yield* requestGuarded(WS_METHODS.vcsListRefs, Schema.decodeUnknownSync(VcsListRefsInput)(input));
          if (!projectId || input.cursor !== undefined || (result.isRepo && result.refs.length)) return result;
          const { folders } = yield* requestGuarded(WS_METHODS.workspaceListFolders, { projectId: ProjectId.make(projectId) });
          return { ...result, hasWorktreeRepositories: folders.some(folder => folder.state === 'git' && folder.hasCommits !== false) };
        })));
      }
      case 'project-ensure-scratch': case 'project-create-new': case 'project-create':
        return JSON.stringify(await run(Effect.gen(function* () {
          if (!sessionGrantsScope(yield* readSession, AuthOrchestrationOperateScope)) return yield* scopeRequiredError(AuthOrchestrationOperateScope);
          if (command.kind === 'project-ensure-scratch') return yield* requestGuarded(WS_METHODS.projectsEnsureScratch, {});
          if (command.kind === 'project-create-new') {
            return yield* requestGuarded(WS_METHODS.projectsCreateNew, Schema.decodeUnknownSync(ProjectCreateNewInput)(command.input));
          }
          const workspaceRoot = command.input.workspaceRoot.trim();
          if (!workspaceRoot) return yield* Effect.fail(new Error('Select a directory.'));
          const projects = homeEnvironments.get(environmentId)?.snapshot?.projects ?? [];
          const existing = findProjectByPath(projects.filter((p) => p.archivedAt == null), workspaceRoot);
          const random = yield* SecureRandom.SecureRandom;
          const project = existing ?? (yield* Commands.createProject({ projectId: ProjectId.make(yield* random.uuidV4()),
            title: inferProjectTitleFromPath(workspaceRoot), workspaceRoot, createWorkspaceRootIfMissing: false }));
          return { projectId: project.id, title: project.title, workspaceRoot: project.workspaceRoot };
        })));
      case 'filesystem-browse': {
        const input = Schema.decodeUnknownSync(FilesystemBrowseInput)(command.input);
        const result = await run(requestGuarded(WS_METHODS.filesystemBrowse, { ...input, partialPath: ensureBrowseDirectoryPath(input.partialPath) }));
        return JSON.stringify({ ...result, up: getBrowseParentPath(result.parentPath) ?? undefined });
      }
      case 'file-content': {
        const result = await run(requestGuarded(WS_METHODS.projectsReadFile, Schema.decodeUnknownSync(ProjectReadFileInput)(command.input)));
        return JSON.stringify({ ...result, lines: highlightSource(result.contents, languageForPath(result.relativePath)) });
      }
      case 'set-thread-groups-enabled': {
        const { threadGroupsEnabled } = command.input;
        if (typeof threadGroupsEnabled !== 'boolean' || !homeEnvironments.get(environmentId)?.supported) {
          throw new Error('Thread groups unavailable');
        }
        await run(Effect.gen(function* () {
          if (!sessionGrantsScope(yield* readSession, AuthSettingsWriteScope)) return yield* scopeRequiredError(AuthSettingsWriteScope);
          yield* requestGuarded(WS_METHODS.serverUpdateSettings, { patch: { threadGroupsEnabled } });
        }));
        return JSON.stringify({ ok: true });
      }
      case 'usage-summary':
        return JSON.stringify(await run(requestGuarded(WS_METHODS.serverGetUsageSummary, Schema.decodeUnknownSync(UsageSummaryInput)(command.input))));
      case 'usage-limits': {
        const config = await run(requestGuarded(WS_METHODS.serverGetConfig, {}));
        const accounts = [];
        for (const provider of config.providers) {
          const limits = provider.usageLimits;
          if (limits === undefined) continue;
          accounts.push({ id: provider.instanceId, label: provider.displayName ?? provider.driver, checkedAt: limits.checkedAt,
            windows: limits.windows.map((window) => ({ id: window.id, label: window.label, usedPercent: window.usedPercent, resetsAt: window.resetsAt })),
            unavailable: limits.unavailable !== undefined, needsUsageAccess: limits.needsUsageAccess === true, zeroSpendCap: limits.zeroSpendCap === true });
        }
        for (const source of config.usageLimitSources ?? []) {
          for (const account of source.accounts) {
            const limits = account.usageLimits;
            accounts.push({ id: `${source.id}:${account.id}`, label: `${source.label} · ${account.email ?? account.id}`, checkedAt: limits.checkedAt,
              windows: limits.windows.map((window) => ({ id: window.id, label: window.label, usedPercent: window.usedPercent, resetsAt: window.resetsAt })),
              unavailable: limits.unavailable !== undefined, needsUsageAccess: limits.needsUsageAccess === true, zeroSpendCap: limits.zeroSpendCap === true });
          }
          for (const account of source.quotaAccounts ?? []) accounts.push({ id: `${source.id}:quota:${account.id}`, label: `${source.label} · ${account.label}`,
            checkedAt: source.checkedAt, windows: account.windows.map((window) => ({ id: window.id, label: window.label, usedPercent: window.usedPercent, resetsAt: window.resetsAt })),
            unavailable: source.error !== undefined, needsUsageAccess: false, zeroSpendCap: false });
        }
        return JSON.stringify({ accounts, sourceErrors: (config.usageLimitSources ?? []).flatMap((source) => source.error === undefined ? [] : [source.error]) });
      }
      case 'terminal-write':
        await run(requestGuarded(WS_METHODS.terminalWrite, Schema.decodeUnknownSync(TerminalWriteInput)(command.input)));
        return JSON.stringify({ ok: true });
      case 'terminal-resize':
        await run(requestGuarded(WS_METHODS.terminalResize, Schema.decodeUnknownSync(TerminalResizeInput)(command.input)));
        return JSON.stringify({ ok: true });
      case 'terminal-close':
        await run(requestGuarded(WS_METHODS.terminalClose, Schema.decodeUnknownSync(TerminalCloseInput)(command.input)));
        return JSON.stringify({ ok: true });
      case 'terminal-attach': {
        const input = Schema.decodeUnknownSync(TerminalAttachInput)(command.input);
        await run(Effect.gen(function* () {
          const session = yield* currentSession();
          yield* session.client[WS_METHODS.terminalAttach](input).pipe(
            Stream.runForEach((event) => Effect.sync(() => emit?.({ kind: 'terminal', event }))),
          );
        }));
        return JSON.stringify({ ok: true });
      }
      default: throw new Error('Unsupported developer command');
    }
    } finally { signal?.removeEventListener('abort', abort); }
  };
  return {
    async start(emit: (snapshot: string) => void) {
      let cloudUnavailable = false;
      try {
        const saved = await host.cloud.load();
        if (saved !== undefined) {
          const decoded = JSON.parse(saved) as CloudDocument;
          if (decoded === null || typeof decoded !== 'object') throw new Error('Invalid encrypted cloud record');
          if (decoded.tenant !== tenant) {
            if (config !== noCloud) await host.cloud.save('{}');
          } else {
          if (typeof decoded.accountId === 'string' && isClerkSession(decoded.session)) {
            document = { accountId: decoded.accountId, session: decoded.session };
            identity = cloudSession(document.accountId!, decoded.session);
          }
          if (isClerkAttempt(decoded.attempt) && decoded.attempt.expires > Date.now()) {
            document = { ...document, attempt: decoded.attempt };
            clerk.restore(decoded.attempt);
          }
          }
        }
      } catch {
        cloudUnavailable = true;
      }
      await runtime.context();
      observe(emit);
      runtime.runFork(watchHome((home) => emit(JSON.stringify({ home })), homeEnvironments, resumes.refreshThreads));
      if (identity !== undefined) runtime.runFork(refresh);
      return cloudUnavailable ? 'failed' : identity !== undefined ? 'signed-in' :
        document.attempt !== undefined ? 'waiting' : 'signed-out';
    },
    network: signals.network,
    activity: (active: boolean, time: number) => { signals.activity(active, time); if (!active) cache.flush(); },
    pair: async (value: string, code: string) => {
      const input = parsePairingInput(value, code);
      return await runtime.runPromise(ConnectionOnboarding.ConnectionOnboarding.use((service) => service.registerPairing(input)));
    },
    retry: (id: string) => runtime.runPromise(registry.use((service) => service.retryNow(EnvironmentId.make(id)))),
    remove: (id: string) => runtime.runPromise(registry.use((service) => service.remove(EnvironmentId.make(id)))),
    setEnabled: (id: string, enabled: boolean) => runtime.runPromise(registry.use((service) => service.setEnabled(EnvironmentId.make(id), enabled))),
    measure: (id: string) => runtime.runPromise(registry.use((service) => service.run(EnvironmentId.make(id), Effect.gen(function* () {
      const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      const session = Option.getOrUndefined(yield* SubscriptionRef.get(supervisor.session));
      if (session === undefined) return -1;
      const started = Date.now();
      yield* session.probe.pipe(Effect.timeout('5 seconds'));
      return Math.max(0, Date.now() - started);
    })))),
    beginAuth: (strategy: string) => {
      if (config === noCloud) return Promise.reject(new Error('Configure a cloud test tenant in Settings first.'));
      return clerk.begin(strategy);
    },
    cancelAuth: () => clerk.cancel(),
    async finishAuth(state: string, nonce: string, ticket: string) {
      const session = await clerk.complete(state, nonce, ticket);
      const token = await clerk.token(session);
      const claims = await Effect.runPromise(decodeRelayJwt(token));
      const accountId = claims.sub;
      if (typeof accountId !== 'string' || accountId === '') throw new Error('Invalid Clerk account token');
      // Only activate an identity after the relay accepts the configured Clerk template.
      await runtime.runPromise(relay.use((service) => service.listEnvironments({ clerkToken: token })));
      await updateCloud(() => ({ session: clerk.currentSession(session), accountId }));
      identity = cloudSession(accountId, clerk.currentSession(session));
      signals.credentialsChanged();
    },
    async signOut() {
      await clerk.cancel();
      await updateCloud(() => ({}));
      identity = undefined;
      await runtime.runPromise(registry.use((service) => service.removeRelayEnvironments()).pipe(
        Effect.ensuring(relay.use((service) => service.resetTokenCache)),
        Effect.ensuring(Effect.sync(signals.credentialsChanged)),
      ));
    },
    refresh: () => runtime.runPromise(refresh),
    developer: developer,
    async chat(command: ChatCommand, emit: (value: string) => void): Promise<string> {
      if (command.kind === 'unwatch') {
        const selected = selections.get(command.watch ?? 0);
        selected?.abort.abort();
        selections.delete(command.watch ?? 0);
        return '';
      }
      const environmentId = EnvironmentId.make(command.environmentId);
      if (command.kind === 'watch') {
        if (!command.threadId || command.watch === undefined) throw new Error('Missing thread watch context');
        selections.get(command.watch)?.abort.abort();
        const next: NonNullable<ReturnType<typeof selections.get>> = { watch: command.watch, abort: new AbortController(),
          environmentId, threadId: command.threadId };
        selections.set(next.watch, next);
        void runtime.runPromise(watchThread(environmentId, ThreadId.make(next.threadId), next.watch, resumes, homeEnvironments, loadCommands, (snapshot, projection) => {
          if (selections.get(next.watch) !== next) return;
          if (snapshot.status === 'empty') {
            next.rows = undefined;
            next.order = undefined;
            next.projection = undefined;
            emit(JSON.stringify(snapshot));
            return;
          }
          const commands = next.commands === snapshot.commands ? undefined : snapshot.commands;
          next.commands = snapshot.commands;
          if (next.rows && next.projection === projection) {
            emit(JSON.stringify({ ...snapshot, commands, incremental: true, rows: [], removed: [] }));
            return;
          }
          next.projection = projection;
          const revisions = new Map(snapshot.rows.map((row) => [row.key, row.revision]));
          const order = JSON.stringify(snapshot.rows.map((row) => row.key));
          const removed = [...(next.rows?.keys() ?? [])].filter((key) => !revisions.has(key));
          emit(JSON.stringify(next.rows === undefined ? snapshot : { ...snapshot, commands, incremental: true,
            rows: snapshot.rows.filter((row) => next.rows?.get(row.key) !== row.revision), removed,
            ...(order === next.order ? {} : { order: snapshot.rows.map((row) => row.key) }) }));
          next.rows = revisions;
          next.order = order;
        }), { signal: next.abort.signal }).catch(() => {
          if (selections.get(next.watch) === next) emit(JSON.stringify({ watch: next.watch, status: 'unavailable' }));
        });
        return '';
      }
      const selected = command.watch === undefined ? [...selections.values()].find((entry) =>
        entry.environmentId === environmentId && entry.threadId === command.threadId) : selections.get(command.watch);
      if (command.kind === 'history') {
        if (selected === undefined || !command.threadId) throw new Error('Missing thread watch');
        const result = await runtime.runPromise(ThreadHistoryController.ThreadHistoryController.use((history) =>
          history.loadEarlier(environmentId, ThreadId.make(command.threadId!))));
        if (result._tag === 'error') throw new Error('Could not load earlier messages.');
        return '';
      }
      if ((command.kind === 'settle' || command.kind === 'unsettle') &&
        (!command.threadId?.trim() || !homeEnvironments.get(environmentId)?.settlement)) {
        throw new Error('Thread settlement unavailable');
      }
      if (command.kind === 'set-group') {
        const home = homeEnvironments.get(environmentId);
        const thread = home?.snapshot?.threads.find((row) => row.id === command.threadId);
        if (!home?.enabled || !home.supported || !thread || thread.archivedAt || thread.deletedAt || thread.delegatedFrom ||
          thread.lineage.relationshipToParent === 'subagent') throw new Error('Thread groups unavailable');
      }
      const projection = selected?.environmentId === environmentId && selected.threadId === command.threadId ? selected.projection : undefined;
      return runtime.runPromise(registry.use((service) => service.run(environmentId,
        executeChat(command, projection, fetch).pipe(Effect.timeout('120 seconds')))));
    },
    close: async () => {
      for (const selected of selections.values()) selected.abort.abort();
      selections.clear();
      try { await runtime.dispose(); } finally { resumes.clear(); cache.flush(); }
    },
  };
}
