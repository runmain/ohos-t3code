import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyHomeUpdate, applyThreadUpdate } from '../../entry/src/main/ets/bridge/ThreadSnapshots.ts';
import { BufferedCacheStorage } from '../src/bufferedCache.ts';
import { createRuntime } from '../dist/t3-runtime.js';
import { makeFetch } from '../../entry/src/main/ets/workers/RuntimeWeb.js';
import { createRuntimeSocket } from '../../entry/src/main/ets/workers/RuntimeSocket.js';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const { build } = createRequire(new URL('../../../../scripts/package.json', import.meta.url))('esbuild');
async function fixture() {
  const { outputFiles } = await build({ absWorkingDir: root, stdin: { resolveDir: `${root}packages/client-runtime`,
    contents: `import { DEFAULT_SERVER_SETTINGS, ServerConfigStreamEvent, OrchestrationV2ThreadProjection, OrchestrationV2ShellSnapshot } from '@t3tools/contracts';
      import * as Schema from 'effect/Schema';
      import { v2Projection, v2ThreadShell, v2Project, v2MessageRow, v2Now } from './src/state/orchestrationV2TestFixtures.ts';
      export const projection = Schema.encodeSync(OrchestrationV2ThreadProjection)({ ...v2Projection,
        runs: [{ id: 'fixture-run', threadId: v2Projection.thread.id, ordinal: 1, providerInstanceId: v2Projection.thread.providerInstanceId,
          modelSelection: v2Projection.thread.modelSelection, providerThreadId: null, userMessageId: 'fixture-message', rootNodeId: null,
          activeAttemptId: null, status: 'running', requestedAt: v2Now, startedAt: v2Now, completedAt: null, checkpointId: null,
          contextHandoffId: null }], visibleTurnItems: [v2MessageRow('Hello', 1)] });
      export const shell = Schema.encodeSync(OrchestrationV2ShellSnapshot)({ schemaVersion: 1, snapshotSequence: 3, projects: [{ ...v2Project, repositoryIdentity: {
        canonicalKey: 'github.com/org/repo', provider: 'github', locator: { source: 'git-remote', remoteName: 'origin', remoteUrl: 'https://github.com/org/repo.git' },
        owner: 'org', name: 'repo' } }, { ...v2Project, id: 'folder', workspaceRoot: '/folder', repositoryIdentity: null },
        { ...v2Project, id: 'azure', workspaceRoot: '/azure', repositoryIdentity: {
          canonicalKey: 'dev.azure.com/org/project/_git/web', provider: 'azure-devops',
          locator: { source: 'git-remote', remoteName: 'origin', remoteUrl: 'git@ssh.dev.azure.com:v3/org/project/web' },
          displayName: 'org/project/_git/web', owner: 'org', name: 'web', webUrl: 'https://dev.azure.com/org/project/_git/web' } },
        { ...v2Project, id: 'gitlab', workspaceRoot: '/gitlab', repositoryIdentity: {
          canonicalKey: 'gitlab.internal:8443/team/repo', provider: 'gitlab',
          locator: { source: 'git-remote', remoteName: 'origin', remoteUrl: 'https://gitlab.internal:8443/team/repo.git' },
          displayName: 'team/repo', owner: 'team', name: 'repo' } },
        { ...v2Project, id: 'gitlab-http', workspaceRoot: '/gitlab-http', repositoryIdentity: {
          canonicalKey: 'gitlab.corp/team/repo', provider: 'gitlab',
          locator: { source: 'git-remote', remoteName: 'origin', remoteUrl: 'http://gitlab.corp/team/repo.git' },
          displayName: 'team/repo', owner: 'team', name: 'repo' } },
        { ...v2Project, id: 'github-alt-port', workspaceRoot: '/github-alt-port', repositoryIdentity: {
          canonicalKey: 'github.com:8443/org/repo', provider: 'github',
          locator: { source: 'git-remote', remoteName: 'origin', remoteUrl: 'https://github.com:8443/org/repo.git' },
          displayName: 'org/repo', owner: 'org', name: 'repo' } },
        { ...v2Project, id: 'ipv6', workspaceRoot: '/ipv6', repositoryIdentity: {
          canonicalKey: '[::1]:8443/team/repo', provider: 'gitlab',
          locator: { source: 'git-remote', remoteName: 'origin', remoteUrl: 'https://[::1]:8443/team/repo.git' },
          displayName: 'team/repo', owner: 'team', name: 'repo' } },
        { ...v2Project, id: 'gitlab-ssh', workspaceRoot: '/gitlab-ssh', repositoryIdentity: {
          canonicalKey: 'gitlab.ssh.test/team/repo', provider: 'gitlab',
          locator: { source: 'git-remote', remoteName: 'origin', remoteUrl: 'git@gitlab.ssh.test:team/repo.git' },
          displayName: 'team/repo', owner: 'team', name: 'repo' } },
        { ...v2Project, id: 'unknown', workspaceRoot: '/unknown', repositoryIdentity: {
          canonicalKey: 'unknown.test/team/repo', provider: 'unregistered-provider',
          locator: { source: 'git-remote', remoteName: 'origin', remoteUrl: 'https://unknown.test/team/repo.git' },
          displayName: 'team/repo', owner: 'team', name: 'repo' } },
        { ...v2Project, id: 'multi', workspaceRoot: '/multi', repositoryIdentity: null,
          trackedFolders: [{ path: '/multi/web', name: 'web' }] }],
        threads: [{ ...v2ThreadShell, latestUserMessageAt: v2ThreadShell.createdAt, group: { id: 'review', name: 'Review' } }], archivedThreads: [] });
      export const configEvent = Schema.encodeUnknownSync(ServerConfigStreamEvent);
      export { DEFAULT_SERVER_SETTINGS as settings };` },
    bundle: true, format: 'esm', platform: 'browser', conditions: ['worker'], write: false });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
}

function observer(readTrace = () => []) {
  let latest = {};
  const bus = new EventTarget();
  return {
    publish(raw) {
      const value = JSON.parse(raw);
      if (value.home !== undefined) value.home = applyHomeUpdate(latest.home ?? { threads: [], projects: [], models: [], syncing: true }, value.home);
      if (value.incremental === true) {
        const rows = new Map((latest.rows ?? []).map((row) => [row.key, row]));
        for (const key of value.removed ?? []) rows.delete(key);
        for (const row of value.rows ?? []) rows.set(row.key, row);
        const order = value.order ?? latest.order ?? Array.from(rows.keys());
        latest = { ...latest, ...value, rows: order.flatMap((key) => rows.get(key) ? [rows.get(key)] : []) };
      } else latest = { ...latest, ...value };
      bus.dispatchEvent(new Event('change'));
    },
    wait(predicate) {
      if (predicate(latest)) return Promise.resolve(latest);
      return new Promise((resolve, reject) => {
        const deadline = AbortSignal.timeout(12000);
        const check = () => {
          if (!predicate(latest)) return;
          bus.removeEventListener('change', check);
          deadline.removeEventListener('abort', abort);
          resolve(latest);
        };
        const abort = () => { bus.removeEventListener('change', check); reject(new Error(`Chat fixture missed state: ${JSON.stringify(latest)}; trace: ${readTrace().join(', ')}`)); };
        deadline.addEventListener('abort', abort, { once: true });
        bus.addEventListener('change', check);
      });
    },
  };
}

const store = () => ({ load: async () => undefined, save: async () => {} });

async function cacheFixture() {
  const { outputFiles } = await build({ absWorkingDir: root, stdin: { resolveDir: root + 'apps/ohos/runtime-bundle',
    contents: `import { cacheLayer } from './src/cache.ts';
      import { Persistence } from '@t3tools/client-runtime/platform';
      import { EnvironmentQueryStore } from '@t3tools/client-runtime/state/query-persistence';
      import { v2Projection } from '../../../packages/client-runtime/src/state/orchestrationV2TestFixtures.ts';
      import * as Effect from 'effect/Effect';
      export const open = files => Effect.runPromise(Effect.gen(function* () {
        const cache = yield* Persistence.EnvironmentCacheStore;
        const query = yield* EnvironmentQueryStore;
        return {
          save: (id, title) => Effect.runPromise(cache.saveThread('host', { snapshotSequence: 12, hasMoreHistory: false,
            historyCursor: null, projection: { ...v2Projection, thread: { ...v2Projection.thread, id, title } } })),
          load: async id => (await Effect.runPromise(cache.loadThread('host', id))).value?.projection.thread.title,
          remove: id => Effect.runPromise(cache.removeThread('host', id)),
          clear: () => Effect.runPromise(cache.clear('host')),
          query: async () => (await Effect.runPromise(query.load('host', 'files'))).value,
          saveQuery: () => Effect.runPromise(query.save('host', 'files', 'cached')),
        };
      }).pipe(Effect.provide(cacheLayer(files))));` },
    tsconfig: 'apps/ohos/runtime-bundle/tsconfig.json', nodePaths: [root + 'packages/client-runtime/node_modules'],
    bundle: true, format: 'esm', platform: 'browser', conditions: ['worker'], write: false });
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
}

const cacheFixtureReady = cacheFixture();

test('offline cache reads only the requested thread, reuses parsed records and invalidates on clear', async () => {
  const { open } = await cacheFixtureReady;
  const disk = new Map(); const reads = []; const writes = [];
  const files = { load: (_, key) => { reads.push(key); return disk.get(key); },
    save: (_, key, value) => { writes.push(value); disk.set(key, value); }, remove: (_, key) => disk.delete(key), clear: () => disk.clear() };
  const first = await open(files);
  await first.save('a', 'unrelated body');
  writes.length = 0;
  await first.save('b', 'target body');
  assert.ok(writes.every(value => !value.includes('unrelated body')));
  const next = await open(files);
  reads.length = 0;
  assert.equal(await next.load('b'), 'target body');
  assert.ok(reads.every(key => !disk.get(key)?.includes('unrelated body')));
  const coldReads = reads.length;
  assert.equal(coldReads, 2, 'only the index and the requested payload');
  await next.load('b'); await next.save('b', 'updated');
  assert.equal(await next.load('b'), 'updated');
  assert.equal(reads.length, coldReads);
  await next.saveQuery(); assert.equal(await next.query(), 'cached'); await next.saveQuery();
  assert.equal(reads.filter(key => key === 'query').length, 1);
  await next.remove('a'); assert.equal(await (await open(files)).load('a'), undefined);
  for (let i = 0; i < 64; i++) await next.save('thread-' + i, 'item-' + i);
  assert.equal(await next.load('b'), undefined);
  assert.equal(await (await open(files)).load('thread-63'), 'item-63');
  assert.equal([...disk.keys()].filter(key => typeof key === 'number').length, 64);
  await next.clear(); assert.equal(await next.load('thread-63'), undefined); assert.equal(await next.query(), undefined);
});

function cacheDisk() {
  const disk = new Map();
  const files = {
    load: (_, key) => disk.get(key),
    save: (_, key, value) => {
      if (key === files.fail || (files.fail === 'slot' && typeof key === 'number')) throw new Error('write failed');
      disk.set(key, value);
    },
    remove: (_, key) => disk.delete(key),
    clear: () => disk.clear(),
  };
  return { disk, files, buffer: new BufferedCacheStorage(files, () => () => {}) };
}

test('a failed payload blocks only its own index and clear cancels pending reclamation', () => {
  const writes = [];
  const buffer = new BufferedCacheStorage({ save(id, key) {
    if (id === 'a' && key === 3) throw new Error('slot failed');
    writes.push([id, key]);
  }, remove: (id, key) => writes.push(['remove', id, key]), clear() {} }, () => () => {});
  for (const id of ['a', 'b']) {
    buffer.save(id, 'thread-index', 'index');
    buffer.save(id, 3, 'body');
    buffer.remove(id, 2);
  }
  assert.throws(() => buffer.flush(), /slot failed/);
  assert.equal(buffer.isRetired('a', 2), true);
  assert.deepEqual(writes, [['b', 3], ['b', 'thread-index'], ['remove', 'b', 2]]);
  buffer.clear('a');
  buffer.save('a', 'thread-index', 'fresh');
  buffer.flush();
  assert.deepEqual(writes.slice(3), [['a', 'thread-index']]);
});

test('a superseded shard is reclaimed after rename succeeds but directory sync fails', async () => {
  const { open } = await cacheFixtureReady;
  const { disk, files, buffer } = cacheDisk();
  const cache = await open(buffer);
  const save = files.save;
  files.save = (id, key, value) => {
    save(id, key, value);
    if (typeof key === 'number') throw new Error('directory fsync failed');
  };
  await cache.save('a', 'superseded');
  assert.throws(() => buffer.flush(), /directory fsync failed/);
  assert.equal(disk.has('thread-index'), false);
  const [orphan] = disk.keys();
  assert.equal(typeof orphan, 'number');

  files.save = save;
  await cache.save('a', 'latest');
  buffer.flush();
  assert.equal(disk.has(orphan), false);
  assert.equal(await (await open(files)).load('a'), 'latest');
});

test('failed reclamation retries without another index write and reserves the slot until removal', () => {
  const { disk, files, buffer } = cacheDisk();
  disk.set(0, 'previous');
  disk.set('threads', 'legacy');
  buffer.save('host', 1, 'updated');
  buffer.save('host', 'thread-index', 'new index');
  buffer.remove('host', 0);
  buffer.remove('host', 'threads');
  const remove = files.remove;
  files.remove = (id, slot) => {
    if (slot === 0) throw new Error('unlink failed');
    remove(id, slot);
  };
  assert.throws(() => buffer.flush(), /unlink failed/);
  assert.equal(disk.get('thread-index'), 'new index');
  assert.equal(disk.has('threads'), false);
  assert.equal(buffer.isRetired('host', 0), true);
  files.remove = remove;
  files.fail = 'thread-index';
  buffer.flush();
  assert.equal(disk.has(0), false);
  assert.equal(buffer.isRetired('host', 0), false);
  disk.set(2, 'already unreferenced');
  buffer.remove('host', 2);
  buffer.flush();
  assert.equal(disk.has(2), false);
});

test('a failed independent write retries without blocking a thread commit or reclamation', () => {
  const { disk, files, buffer } = cacheDisk();
  disk.set(0, 'previous');
  files.fail = 'query';
  buffer.save('host', 'query', 'pending');
  buffer.save('host', 1, 'latest');
  buffer.save('host', 'thread-index', 'new index');
  buffer.remove('host', 0);
  assert.throws(() => buffer.flush(), /write failed/);
  assert.equal(disk.get(1), 'latest');
  assert.equal(disk.get('thread-index'), 'new index');
  assert.equal(disk.has(0), false);
  assert.equal(disk.has('query'), false);
  assert.equal(buffer.load('host', 'query'), 'pending');
  files.fail = undefined;
  buffer.flush();
  assert.equal(disk.get('query'), 'pending');
});

test('failed slot and index writes preserve the last commit through updates, eviction and retry', async () => {
  const { open } = await cacheFixtureReady;
  const { disk, files, buffer } = cacheDisk();
  const cache = await open(buffer);
  for (let i = 0; i < 64; i++) await cache.save('t' + i, 'body' + i);
  files.fail = 'slot';
  assert.throws(() => buffer.flush(), /write failed/);
  assert.equal(disk.has('thread-index'), false);
  files.fail = undefined;
  buffer.flush();
  const committed = new Map(disk);
  await cache.save('t1', 'updated');
  await cache.save('new', 'evicts t0');
  files.fail = 'thread-index';
  assert.throws(() => buffer.flush(), /write failed/);
  await cache.save('t1', 'latest');
  assert.throws(() => buffer.flush(), /write failed/);
  for (const [key, raw] of committed) assert.equal(disk.get(key), raw, 'unchanged committed file ' + key);
  files.fail = undefined;
  buffer.flush();
  const cold = await open(files);
  assert.equal(await cold.load('t1'), 'latest');
  assert.equal(await cold.load('new'), 'evicts t0');
  assert.equal(await cold.load('t0'), undefined);
  assert.equal(disk.size, 65);
  for (const key of ['t0', 't1']) {
    const old = JSON.parse(committed.get('thread-index')).entries.find(entry => entry.key === key);
    assert.equal(disk.has(old.slot), false);
  }
});

test('an unreadable or corrupt thread index falls back to a valid legacy archive', async () => {
  const { open } = await cacheFixtureReady;
  for (const unreadable of [true, false]) {
    const { disk, files, buffer } = cacheDisk();
    await (await open(files)).save('a', 'offline');
    const archive = JSON.stringify({ version: 1, records: { a: disk.get(0) } });
    disk.clear();
    disk.set('threads', archive);
    disk.set('thread-index', '{');
    files.load = (_, key) => {
      if (unreadable && key === 'thread-index' && disk.get(key) === '{') throw new Error('invalid UTF-8');
      return disk.get(key);
    };
    assert.equal(await (await open(buffer)).load('a'), 'offline');
    assert.equal(disk.get('threads'), archive);
    buffer.flush();
    assert.equal(disk.has('threads'), false);
    assert.equal(await (await open(files)).load('a'), 'offline');
  }
});

test('unreadable metadata or corrupt legacy records allow a live save to rebuild the index', async () => {
  const { open } = await cacheFixtureReady;
  for (const unreadable of [true, false]) {
    const { disk, files, buffer } = cacheDisk();
    const reads = [];
    disk.set('threads', '{');
    files.load = (_, key) => {
      reads.push(key);
      if (unreadable && (key === 'threads' || key === 'thread-index') && !disk.has(0)) throw new Error('read failed');
      return disk.get(key);
    };
    const cache = await open(buffer);
    assert.equal(await cache.load('a'), undefined);
    await cache.save('a', 'recovered');
    assert.deepEqual(reads, ['thread-index', 'threads']);
    buffer.flush();
    assert.equal(await (await open(files)).load('a'), 'recovered');
    assert.equal(reads.filter(key => key === 'threads').length, 1);
  }
});

test('legacy threads remain readable offline until validated shards and index have committed', async () => {
  const { open } = await cacheFixtureReady;
  const { disk, files, buffer } = cacheDisk();
  const original = await open(files);
  await original.save('a', 'offline');
  await original.save('b', 'other');
  await original.save('c', 'foreign');
  const records = Object.fromEntries(JSON.parse(disk.get('thread-index')).entries.map(({ key, slot }) => [key, disk.get(slot)]));
  records.c = JSON.stringify({ ...JSON.parse(records.c), environmentId: 'elsewhere' });
  const legacy = JSON.stringify({ version: 1, records: { ...records, mismatch: records.a, broken: '{' } });
  disk.clear(); disk.set('threads', legacy);
  files.fail = 'slot';
  assert.equal(await (await open(files)).load('a'), 'offline', 'direct storage failure retains read-through');
  const cache = await open(buffer);
  assert.equal(await cache.load('a'), 'offline');
  assert.equal(await cache.load('c'), undefined);
  assert.throws(() => buffer.flush(), /write failed/);
  assert.equal(disk.has('thread-index'), false);
  files.fail = 'thread-index';
  assert.throws(() => buffer.flush(), /write failed/);
  assert.equal(disk.get('threads'), legacy);
  files.fail = undefined;
  buffer.flush();
  assert.equal(disk.has('threads'), false);
  assert.deepEqual(JSON.parse(disk.get('thread-index')).entries.map(entry => entry.key), ['a', 'b']);
  assert.equal(await (await open(files)).load('b'), 'other');
});

test('packaged worker synchronizes shell and timeline and resolves isolated chat RPCs and an HTTP attachment', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { projection, shell, settings, configEvent } = await fixture();
  const id = 'chat-fixture';
  const auth = { policy: 'remote-reachable', bootstrapMethods: ['one-time-token'], sessionMethods: ['dpop-access-token'], sessionCookieName: 't3_session' };
  const environment = { environmentId: id, label: 'Chat fixture', platform: { os: 'linux', arch: 'x64' },
    serverVersion: '0.0.0-test', orchestrationProtocolVersion: 2,
    capabilities: { accessTokenRenewal: true, connectionProbe: true, threadGroups: true, providerWorkspaceSnapshotsOnDemand: true } };
  const config = { environment, auth, cwd: '/workspace', newProjectsRoot: '/new-projects', keybindingsConfigPath: '/workspace/keys.json', keybindings: [], issues: [],
    providers: [{ instanceId: 'codex', driver: 'codex', enabled: true, installed: true, version: '1.0.0', status: 'ready', auth: { status: 'authenticated' },
      checkedAt: '2026-06-20T00:00:00Z', slashCommands: [{ name: 'compact' }], skills: [],
      models: [{ slug: 'gpt-5.4', name: 'GPT 5.4', isCustom: false, isDefault: true, capabilities: null }] }],
    availableEditors: [], observability: { logsDirectoryPath: '/workspace/logs', localTracingEnabled: false, otlpTracesEnabled: false,
      otlpMetricsEnabled: false, otlpLogsEnabled: false }, settings };
  const initialConfig = configEvent({ version: 1, type: 'snapshot', config });
  assert.equal(initialConfig.config.providers.length, 1, 'server config fixture must retain its provider');
  const trace = [];
  const calls = [];
  const bodies = [];
  const subscriptions = [];
  const diskReads = [];
  const reopened = Promise.withResolvers();
  let writeAllowed = true;
  let failNextLookup = true;
  let sessionUnavailable = false;
  let signatures = 0;
  let sendDelta;
  let sendConfig;
  let sendShell;
  let shellSequence = shell.snapshotSequence;
  const server = createServer(async (request, response) => {
    trace.push(`${request.method} ${new URL(request.url, 'http://fixture.invalid').pathname}`);
    const answer = (value, code = 200) => { response.writeHead(code, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (request.url === '/.well-known/t3/environment') return answer(environment);
    if (request.url === '/oauth/token') {
      await Array.fromAsync(request);
      return answer({ access_token: 'fixture-access', token_type: 'DPoP', issued_token_type: 'urn:ietf:params:oauth:token-type:access_token',
        expires_in: 3600, scope: 'orchestration:read orchestration:operate' });
    }
    if (request.url === '/api/auth/websocket-ticket/rpc') {
      assert.equal(request.headers.authorization, 'DPoP fixture-access');
      return answer({ ticket: 'fixture-rpc-ticket', expiresAt: '2026-12-08T10:00:00Z' });
    }
    if (request.url === '/api/auth/session') {
      if (failNextLookup) { failNextLookup = false; return answer({}, 503); }
      if (sessionUnavailable) return answer({}, 503);
      assert.equal(request.headers.authorization, 'DPoP fixture-access');
      return answer({ authenticated: true, auth, sessionMethod: 'dpop-access-token', scopes: ['orchestration:read',
        ...(writeAllowed ? ['orchestration:operate', 'access:write', 'source-control:write', 'settings:write'] : [])] });
    }
    if (request.url === '/api/attachments/upload/test-ticket') {
      bodies.push({ method: request.method, type: request.headers['content-type'], authorization: request.headers.authorization,
        bytes: Buffer.concat(await Array.fromAsync(request)) });
      return answer({});
    }
    return answer({}, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const previousSocket = globalThis.WebSocket;
  const connect = (url, _headers, events) => {
    assert.equal(new URL(url).host, new URL(origin).host);
    queueMicrotask(events.open);
    const emit = (frame) => queueMicrotask(() => events.message(JSON.stringify(frame)));
    return {
      async send(raw) {
        const frame = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString());
        if (frame._tag === 'Ping') { emit({ _tag: 'Pong' }); return true; }
        if (frame._tag !== 'Request') return true;
        const chunk = (...values) => emit({ _tag: 'Chunk', requestId: frame.id, values });
        const result = (value) => emit({ _tag: 'Exit', requestId: frame.id, exit: { _tag: 'Success', value: value === undefined ? null : value } });
        trace.push(frame.tag);
        switch (frame.tag) {
          case 'subscribeServerConfig': sendConfig = event => chunk(configEvent({ version: 1, ...event })); chunk(initialConfig); break;
          case 'server.refreshProviders': {
            assert.equal(frame.payload.cwd, '/workspace/project');
            assert.equal(frame.payload.instanceId, 'codex');
            assert.equal(frame.payload.workspaceSnapshotsOnDemand, true);
            result({ providers: [{ ...initialConfig.config.providers[0], models: [], slashCommands: [], workspaceSnapshots: [
              { cwd: frame.payload.cwd, checkedAt: new Date().toISOString(), skills: [], slashCommands: [{ name: 'goal' }] },
            ] }] });
            break;
          }
          case 'server.updateSettings': calls.push(frame); result({ ...initialConfig.config.settings, ...frame.payload.patch }); break;
          case 'orchestration.subscribeShell':
            sendShell = chunk;
            chunk({ kind: 'snapshot', snapshot: shell }, { kind: 'synchronized' });
            break;
          case 'orchestration.subscribeThread': {
            subscriptions.push(frame.payload);
            if (subscriptions.length === 2) {
              reopened.resolve();
              chunk({ kind: 'synchronized' });
              break;
            }
            const user = projection.visibleTurnItems[0];
            const assistant = { ...user.item, id: 'assistant-item', messageId: 'assistant-message', type: 'assistant_message',
              ordinal: 2, status: 'running', text: '**Writing', streaming: true };
            chunk({ kind: 'snapshot', snapshotSequence: 3, hasMoreHistory: true, historyCursor: 'older',
              projection: { ...projection, visibleTurnItems: [user, { ...user, position: 1, sourceItemId: assistant.id, item: assistant }],
                turnItems: [user.item, assistant] } }, { kind: 'synchronized' });
            sendDelta = () => chunk({ kind: 'text-delta', sequence: 4, target: 'turn-item', id: assistant.id,
              offset: assistant.text.length, chunk: ' done**', occurredAt: assistant.updatedAt, done: true });
            break;
          }
          case 'orchestration.getTurnItem': {
            calls.push(frame);
            if (frame.payload.itemId === 'omitted') {
              result({ item: { ...projection.visibleTurnItems[0].item, type: 'dynamic_tool', id: 'omitted', threadId: 'original',
                toolName: 'capture', input: {}, output: { content: [{ type: 'image', mimeType: 'image/png' }, { type: 'text', text: 'private' }] } } });
              break;
            }
            const item = { ...projection.visibleTurnItems[0].item, type: 'command_execution', id: 'cmd', threadId: 'original',
              input: 'node check.mjs', output: 'command output', exitCode: 0 };
            result({ item: frame.payload.itemId === 'absent' ? null : frame.payload.itemId === 'other' ? projection.visibleTurnItems[0].item : item });
            break;
          }
          case 'orchestration.getArchivedShellSnapshot':
            calls.push(frame);
            result({ schemaVersion: shell.schemaVersion, snapshotSequence: shell.snapshotSequence,
              projects: shell.projects, threads: [{ ...shell.threads[0], archivedAt: '2026-12-15T00:00:00.000Z' }] });
            break;
          case 'attachments.createUploadUrl': calls.push(frame); result({ attachmentId: 'asset-1', relativeUrl: '/api/attachments/upload/test-ticket', expiresAt: 40_000_000_000 }); break;
          case 'assets.createUrl': calls.push(frame); result({ relativeUrl: '/api/assets/fixture-image/image.png', expiresAt: 40_000_000_000,
            imageDimensions: { width: 320, height: 200 } }); break;
          case 'filesystem.browse': calls.push(frame); result({ parentPath: '/src/example', entries: [] }); break;
          case 'workspace.listFolders': calls.push(frame); result({ folders: [
            { state: 'plain', path: '/files', name: 'files' }, { state: 'git', path: '/repo', name: 'repo', hasCommits: frame.payload.projectId === 'project-v2' },
          ] }); break;
          case 'vcs.listRefs': calls.push(frame);
            if (frame.payload.cwd === '/folder') { result({ isRepo: false, hasPrimaryRemote: false, nextCursor: null, totalCount: 0, refs: [] }); break; }
            result({ isRepo: true, hasPrimaryRemote: false, nextCursor: null, totalCount: 1,
            refs: [{ name: 'main', current: true, isDefault: true, worktreePath: null }] }); break;
          case 'projects.ensureScratch': calls.push(frame); result({ projectId: 'scratch' }); break;
          case 'projects.createNew': calls.push(frame); result({ projectId: 'new', workspaceRoot: '/new' }); break;
          case 'projects.mutate': calls.push(frame); result({ ...shell.projects[0], deletedAt: null, id: frame.payload.projectId, title: frame.payload.title,
            workspaceRoot: frame.payload.workspaceRoot }); break;
          case 'projects.readFile': calls.push(frame); result({ relativePath: 'src/main.rs', contents: 'pub fn main() { let n = 42; }', byteLength: 31, truncated: false }); break;
          case 'orchestration.launchThread': calls.push(frame); result({ threadId: frame.payload.threadId, projection, resumed: false }); break;
          case 'orchestration.dispatchCommand': {
            calls.push(frame);
            const { type, threadId } = frame.payload;
            const sequence = ++shellSequence;
            result({ sequence });
            if (type === 'thread.settle' || type === 'thread.unsettle') {
              sendShell({ kind: 'thread.patched', sequence, location: 'active', threadId,
                patch: { settledOverride: type === 'thread.settle' ? 'settled' : 'active' } });
            } else if (type === 'thread.archive') {
              sendShell({ kind: 'thread.removed', sequence, location: 'active', threadId });
            } else if (type === 'thread.unarchive') {
              sendShell({ kind: 'thread.updated', sequence, location: 'active', thread: shell.threads[0] });
            }
            break;
          }
          case 'threadHandoff.start': calls.push(frame); result({ state: 'pending', handoffId: 'move-1', environmentId: 'target-fixture', label: 'Destination' }); break;
          case 'threadHandoff.cancel': calls.push(frame); result({}); break;
          case 'peerLinks.answerRequest': calls.push(frame); result(undefined); break;
          case 'terminal.write':
          case 'terminal.resize': calls.push(frame); result(undefined); break;
          case 'projects.listEntries':
          case 'projects.searchEntries': calls.push(frame); result({ entries: [], truncated: false }); break;
          case 'pullRequests.runAction':
          case 'pullRequests.submitReview':
          case 'pullRequests.comment':
          case 'issues.comment':
          case 'issues.setState': calls.push(frame); result(undefined); break;
          case 'server.probe': result({}); break;
          default: emit({ _tag: 'Exit', requestId: frame.id, exit: { _tag: 'Failure', cause: [{ _tag: 'Die', defect: 'Unknown fixture RPC' }] } });
        }
        return true;
      },
      close(code, reason) { events.close(code, reason); },
    };
  };
  const webSocketFactory = createRuntimeSocket(connect);
  const home = observer(() => trace);
  const timeline = observer(() => trace);
  const runtime = createRuntime({ webSocketFactory, randomBytes, loadPublicJwk: async () => publicKey.export({ format: 'jwk' }),
    sha256: async (data) => new Uint8Array(createHash('sha256').update(data).digest()),
    sign: async (data) => { signatures++; return new Uint8Array(sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' })); },
    fetch: makeFetch(async (url, method, headers, body, signal) => {
      if (new URL(url).origin !== origin) throw new Error('Chat fixture forbids external requests');
      const response = await fetch(url, { method, headers, body, signal, redirect: 'error' });
      return { status: response.status, headers: Object.fromEntries(response.headers), body: await response.arrayBuffer() };
    }, randomBytes),
    connections: { catalog: store(), cloud: store(), cache: { load: (_, file) => { diskReads.push(file); }, save: () => {}, remove: () => {}, clear: () => {} } },
  }).connections;
  const chat = (kind, fields = {}) => runtime.chat({ kind, environmentId: id, threadId: 'thread-v2', ...fields }, timeline.publish);
  try {
    await runtime.start(home.publish);
    runtime.network('online', 'loopback');
    await runtime.pair(`${origin}/#token=chat-fixture-code`, '');
    const state = await home.wait((value) => value.home?.threads.length && value.home?.models[0]?.choices.length &&
      value.environments?.some((row) => row.phase === 'connected'));
    assert.equal(state.home.threads[0].id, 'thread-v2');
    assert.equal(state.home.models[0].choices[0].traits[0], 'Default');
    assert.equal(state.home.models[0].defaultRuntimeMode, 'full-access');
    assert.equal(state.home.threadGroupsSupported?.[id], true);
    assert.equal(state.home.threads[0].group, undefined);
    sendConfig({ type: 'settingsPatched', payload: { set: { threadGroupsEnabled: true } } });
    await home.wait(value => value.home.threadGroupsEnabled?.[id] && value.home.threads[0]?.group?.id === 'review' &&
      value.home.liveProjects?.[id] && value.home.canOperate?.[id] && value.home.canWriteSettings?.[id]);
    const resolvePr = (url, projectId) => runtime.developer({ kind: 'resolve-pull-request-url', environmentId: id, input: { url, projectId } });
    const folderPr = 'https://other.test/x/y/pull/42';
    await assert.rejects(resolvePr(folderPr, 'missing'));
    await assert.rejects(resolvePr(folderPr, 'folder'), /No matching pull request project/);
    await assert.rejects(resolvePr(folderPr), /No matching pull request project/);
    await assert.rejects(resolvePr('https://github.com/org/repo/pull/42', 'multi'), /No matching pull request project/);
    assert.deepEqual(JSON.parse(await resolvePr('https://github.com/org/repo/pull/42')), {
      projectId: 'project-v2', repository: 'org/repo', number: 42, host: 'github.com' });
    assert.deepEqual(JSON.parse(await resolvePr('https://GITHUB.COM/org/repo/pull/42')), {
      projectId: 'project-v2', repository: 'org/repo', number: 42, host: 'github.com' });
    assert.deepEqual(JSON.parse(await resolvePr('https://github.com:443/org/repo/pull/42')), {
      projectId: 'project-v2', repository: 'org/repo', number: 42, host: 'github.com' });
    assert.deepEqual(JSON.parse(await resolvePr('https://github.com:0443/org/repo/pull/42')), {
      projectId: 'project-v2', repository: 'org/repo', number: 42, host: 'github.com' });
    await assert.rejects(resolvePr('http://github.com:443/org/repo/pull/42'), /No matching pull request project/);
    assert.deepEqual(JSON.parse(await resolvePr('https://github.com:8443/org/repo/pull/42')), {
      projectId: 'github-alt-port', repository: 'org/repo', number: 42, host: 'github.com:8443' });
    await assert.rejects(resolvePr('https://github.com/other/repo/pull/42', 'project-v2'),
      /No matching pull request project/);
    assert.deepEqual(JSON.parse(await resolvePr('https://dev.azure.com/org/project/_git/web/pullrequest/42', 'azure')), {
      projectId: 'azure', repository: 'org/project/_git/web', number: 42, host: 'dev.azure.com' });
    assert.deepEqual(JSON.parse(await resolvePr('https://org.visualstudio.com/project/_git/web/pullrequest/42', 'azure')), {
      projectId: 'azure', repository: 'project/_git/web', number: 42, host: 'org.visualstudio.com' });
    assert.deepEqual(JSON.parse(await resolvePr('https://org.visualstudio.com:443/project/_git/web/pullrequest/42', 'azure')), {
      projectId: 'azure', repository: 'project/_git/web', number: 42, host: 'org.visualstudio.com' });
    assert.deepEqual(JSON.parse(await resolvePr('https://org.visualstudio.com:0443/project/_git/web/pullrequest/42', 'azure')), {
      projectId: 'azure', repository: 'project/_git/web', number: 42, host: 'org.visualstudio.com' });
    await assert.rejects(resolvePr('https://dev.azure.com/org/other/_git/web/pullrequest/42', 'azure'),
      /No matching pull request project/);
    await assert.rejects(resolvePr('https://unknown.test/team/repo/pull/42', 'unknown'),
      /No matching pull request project/);
    assert.deepEqual(JSON.parse(await resolvePr('https://gitlab.internal:8443/team/repo/-/merge_requests/9', 'gitlab')), {
      projectId: 'gitlab', repository: 'team/repo', number: 9, host: 'gitlab.internal:8443' });
    await assert.rejects(resolvePr('https://gitlab.internal/team/repo/-/merge_requests/9', 'gitlab'),
      /No matching pull request project/);
    await assert.rejects(resolvePr('https://gitlab.internal:9443/team/repo/-/merge_requests/9', 'gitlab'),
      /No matching pull request project/);
    assert.deepEqual(JSON.parse(await resolvePr('https://[::1]:8443/team/repo/-/merge_requests/9', 'ipv6')), {
      projectId: 'ipv6', repository: 'team/repo', number: 9, host: '[::1]:8443' });
    await assert.rejects(resolvePr('https://[::1]/team/repo/-/merge_requests/9', 'ipv6'),
      /No matching pull request project/);
    await assert.rejects(resolvePr('https://gitlab.ssh.test:8443/team/repo/-/merge_requests/9', 'gitlab-ssh'),
      /No matching pull request project/);
    assert.deepEqual(JSON.parse(await resolvePr('https://gitlab.corp/team/repo/-/merge_requests/10', 'gitlab-http')), {
      projectId: 'gitlab-http', repository: 'team/repo', number: 10, host: 'gitlab.corp' });
    assert.deepEqual(JSON.parse(await resolvePr('http://gitlab.corp/team/repo/-/merge_requests/10', 'gitlab-http')), {
      projectId: 'gitlab-http', repository: 'team/repo', number: 10, host: 'gitlab.corp' });
    await assert.rejects(resolvePr('http://gitlab.corp:443/team/repo/-/merge_requests/10', 'gitlab-http'),
      /No matching pull request project/);
    assert.deepEqual(JSON.parse(await resolvePr('https://gitlab.ssh.test/other/repo/-/merge_requests/9')), {
      projectId: 'gitlab-ssh', repository: 'other/repo', number: 9, host: 'gitlab.ssh.test' });
    await assert.rejects(resolvePr('https://unknown.test/team/repo/-/merge_requests/42'),
      /No matching pull request project/);
    for (const url of ['https://github.com/org/repo/issues/42', 'https://u:p@github.com/org/repo/pull/42', 'https://other.test/x/y/pull/42']) {
      await assert.rejects(resolvePr(url));
    }
    assert.equal(failNextLookup, false, 'home recovers from the first failed session lookup');
    failNextLookup = true;
    await chat('watch', { watch: 1 });
    await timeline.wait((state) => state.status === 'live' && state.canOperate && state.rows?.length === 2);
    assert.equal(failNextLookup, false, 'the existing chat also recovers without reconnecting');
    await timeline.wait(value => value.commands?.[0]?.name === 'goal' && !value.commandsPending);
    assert.equal(trace.filter(tag => tag === 'server.refreshProviders').length, 1);
    sendDelta();
    const updated = await timeline.wait((state) => state.rows?.some((row) => row.text === '**Writing done**'));
    assert.equal(updated.rows[1].blocks[0].spans[0].bold, true);
    await chat('unwatch', { watch: 1 });
    const beforeReopen = diskReads.length;
    const frames = [];
    await runtime.chat({ kind: 'watch', watch: 2, environmentId: id, threadId: 'thread-v2' }, raw => {
      frames.push(JSON.parse(raw)); timeline.publish(raw);
    });
    await reopened.promise;
    assert.equal(frames[0]?.rows[1]?.text, '**Writing done**', 'warm snapshot precedes the resumed response');
    assert.equal(frames[0].canOperate, false, 'permissions are not cached across watches');
    assert.equal(subscriptions[1].afterSequence, 4);
    assert.equal(diskReads.length, beforeReopen);
    await timeline.wait(state => state.watch === 2 && state.canOperate && state.status === 'live');
    assert.equal(frames.filter(frame => frame.status === 'live' && !frame.canOperate).length, 1);
    assert.ok(frames.slice(1).every(frame => !('commands' in frame)), 'unchanged catalogs do not cross the bridge twice');
    assert.deepEqual(frames[0].commands, [{ name: 'goal' }], 'the warm watch keeps its exact workspace catalog');
    assert.equal(trace.filter(tag => tag === 'server.refreshProviders').length, 1, 'no extra scan on resume');
    const workspace = { cwd: '/workspace/project', checkedAt: new Date().toISOString(), skills: [], slashCommands: [
      { name: 'compact', description: 'Updated' },
    ] };
    sendConfig({ type: 'providerStatuses', payload: { providers: [{ ...config.providers[0], workspaceSnapshots: [workspace] }] } });
    const catalogOnly = await timeline.wait(value => value.commands?.[0]?.description === 'Updated');
    assert.equal(catalogOnly.rows.filter(row => row.kind === 'user' || row.kind === 'assistant').length, 2);
    assert.equal(frames.at(-1).incremental, true);
    assert.deepEqual(frames.at(-1).rows, [], 'catalog updates do not retransmit unchanged messages');
    for (const detail of [frames[0], applyThreadUpdate(frames[0], frames.at(-1))]) {
      assert.equal(detail.hasMoreHistory, true);
      assert.equal(detail.latestUserMessageAt, '2026-06-20T00:00:00.000Z');
    }
    sendShell({ kind: 'thread.patched', sequence: ++shellSequence, location: 'active', threadId: 'thread-v2',
      patch: { latestUserMessageAt: null } });
    await timeline.wait(value => value.latestUserMessageAt === null && value.hasMoreHistory);
    assert.deepEqual(frames.at(-1).rows, [], 'shell-only timestamp changes do not retransmit the timeline');
    assert.equal(state.home.models[0].newProjectsRoot, '/new-projects');
    sendConfig({ type: 'settingsPatched', payload: { set: { addProjectBaseDirectory: 'Desktop/dev', newWorktreesStartFromOrigin: false,
      defaultRuntimeMode: 'approval-required' } } });
    const changed = await home.wait(value => value.home.models[0].addProjectBaseDirectory === '~/Desktop/dev/' &&
      value.home.models[0].defaultRuntimeMode === 'approval-required');
    assert.equal(changed.home.projects[0].startFromOrigin, false);

    const bytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
    const newId = await chat('create', { projectId: 'project-v2', model: 'gpt-5.4', instanceId: 'codex', text: 'Initial prompt',
      attachments: [{ bytes: bytes.buffer, name: 'fixture.png', type: 'image', mimeType: 'image/png' }] });
    assert.ok(newId && newId !== 'thread-v2');
    assert.deepEqual(bodies, [{ method: 'POST', type: 'image/png', authorization: 'DPoP fixture-access', bytes: Buffer.from(bytes) }]);
    assert.deepEqual(calls[1].payload.initialMessage.attachments.map((asset) => asset.id), ['asset-1']);
    assert.equal(calls[1].payload.initialMessage.text, 'Initial prompt');
    assert.equal(calls[1].payload.runtimeMode, 'full-access');
    await chat('create', { projectId: 'project-v2', model: 'gpt-5.4', instanceId: 'codex', text: 'Project override',
      runtimeMode: 'auto-accept-edits' });
    assert.equal(calls.at(-1).payload.runtimeMode, 'auto-accept-edits');
    await chat('create', { projectId: 'folder', projectCwd: '/folder', model: 'gpt-5.4', instanceId: 'codex', text: 'Local',
      worktreeBase: 'release/v2', startFromOrigin: false });
    assert.deepEqual(calls.at(-1).payload.workspaceStrategy, { type: 'worktree', baseRef: 'release/v2', startFromOrigin: false });
    await chat('model', { model: 'gpt-5.4-mini', instanceId: 'codex', modelOptions: [{ id: 'reasoningEffort', value: 'xhigh' }, { id: 'thinking', value: false }] });
    await chat('send', { text: 'Follow-up' });
    await chat('approval', { requestId: 'approval-1', decision: 'accept' });
    await chat('input', { requestId: 'input-1', answers: [{ id: 'q1', values: ['Yes'], multiple: false }, { id: 'q2', values: ['A', 'B'], multiple: true }] });
    await chat('handoff', { requestId: 'move-card', destinationId: 'target-fixture', projectId: 'project-v2' });
    await chat('handoff', { requestId: 'move-card', decision: 'decline' });
    await chat('link-answer', { requestId: 'link-card', destinationId: 'target-fixture' });
    const mutations = calls.filter((frame) => frame.tag === 'orchestration.dispatchCommand').map((frame) => frame.payload);
    assert.equal(mutations[0].modelSelection.model, 'gpt-5.4-mini');
    assert.deepEqual(mutations[0].modelSelection.options, [{ id: 'reasoningEffort', value: 'xhigh' }, { id: 'thinking', value: false }]);
    assert.equal(mutations[1].type, 'message.dispatch');
    assert.equal(mutations[1].deliveryIntent, 'steer');
    assert.deepEqual(mutations[1].dispatchMode, { type: 'start_immediately' });
    assert.equal(mutations[2].decision, 'accept');
    assert.deepEqual(mutations[3].answers, { q1: 'Yes', q2: ['A', 'B'] });
    assert.deepEqual(calls.find((f) => f.tag === 'threadHandoff.start').payload,
      { threadId: 'thread-v2', environmentId: 'target-fixture', projectId: 'project-v2', turnItemId: 'move-card' });
    assert.equal(calls.find((f) => f.tag === 'threadHandoff.cancel').payload.turnItemId, 'move-card');
    assert.deepEqual(calls.find((f) => f.tag === 'peerLinks.answerRequest').payload.answer, { type: 'use-existing', environmentId: 'target-fixture' });
    // AC-102 validates the actual packaged command, not only native button callbacks.
    for (const beforeRunId of ['q2', null]) {
      await chat('reorder-queued', { runId: 'q1', beforeRunId });
      assert.equal(calls.at(-1).payload.type, 'queued-run.reorder');
      assert.equal(calls.at(-1).payload.beforeRunId, beforeRunId);
    }
    const invalidReorders = calls.length;
    for (const fields of [{}, { runId: 'q1' }, { runId: 'q1', beforeRunId: 'q1' }]) await assert.rejects(chat('reorder-queued', fields));
    assert.equal(calls.length, invalidReorders);
    const group = { id: 'review', name: 'Review' };
    await chat('set-group', { group: null, expectedGroup: group });
    assert.equal(calls.at(-1).payload.type, 'thread.group.set');
    assert.deepEqual(calls.at(-1).payload.expectedGroup, group);
    assert.equal(calls.at(-1).payload.group, null);
    await chat('set-group', { newGroupName: '  Create  ', expectedGroup: null });
    assert.equal(calls.at(-1).payload.group.name, 'Create'); assert.ok(calls.at(-1).payload.group.id);
    assert.equal(calls.at(-1).payload.expectedGroup, null);
    await assert.rejects(chat('set-group', { group: null }));
    await assert.rejects(chat('set-group', { newGroupName: '   ', expectedGroup: null }));
    const settingsCommand = { kind: 'set-thread-groups-enabled', environmentId: id, input: { threadGroupsEnabled: true } };
    await runtime.developer(settingsCommand);
    assert.deepEqual(calls.at(-1).payload.patch, { threadGroupsEnabled: true });
    const sessionReads = () => trace.filter(entry => entry === 'GET /api/auth/session').length;
    const readsBefore = sessionReads();
    const signaturesBefore = signatures;
    for (const command of [
      { kind: 'terminal-write', input: { threadId: 'thread-v2', terminalId: 'term-1', data: 'x' } },
      { kind: 'terminal-resize', input: { threadId: 'thread-v2', terminalId: 'term-1', cols: 80, rows: 24 } },
      { kind: 'file-tree', input: { cwd: '/workspace' } },
      { kind: 'file-search', input: { cwd: '/workspace', query: 'nested', limit: 200 } },
    ]) await runtime.developer({ ...command, environmentId: id });
    const image = JSON.parse(await runtime.developer({ kind: 'attachment-preview', environmentId: id,
      input: { attachmentId: 'asset-1', fileName: 'image.png', mimeType: 'image/png' } }));
    assert.equal(new URL(image.url).origin, origin, 'image URL belongs to its environment, not a baked-in host');
    assert.equal(image.width, 320);
    assert.deepEqual(calls.at(-1).payload.resource, { _tag: 'attachment', attachmentId: 'asset-1', fileName: 'image.png', mimeType: 'image/png', disposition: 'inline' });
    const report = JSON.parse(await runtime.developer({ kind: 'html-render-preview', environmentId: id,
      input: { attachmentId: 'fixture-report-html', title: 'Report / safe' } }));
    assert.equal(new URL(report.url).origin, origin, 'published reports resolve against their own environment');
    assert.deepEqual(calls.at(-1).payload.resource, { _tag: 'attachment', attachmentId: 'fixture-report-html',
      fileName: 'Report safe.html', mimeType: 'text/html', disposition: 'inline' });
    const reportCalls = calls.length;
    for (const attachmentId of ['', 'other-image-png', '../fixture-html', 'https://fixture.invalid/report-html']) {
      await assert.rejects(runtime.developer({ kind: 'html-render-preview', environmentId: id,
        input: { attachmentId, title: 'Report' } }));
    }
    assert.equal(calls.length, reportCalls, 'invalid or non-HTML references fail before any asset RPC');
    await runtime.developer({ kind: 'markdown-image-preview', environmentId: id, input: { threadId: 'thread-v2', source: 'images/result.png', workspaceRoot: '/workspace' } });
    assert.deepEqual(calls.at(-1).payload.resource, { _tag: 'media-file', threadId: 'thread-v2', path: '/workspace/images/result.png', hostOnly: true });
    const preview = source => runtime.developer({ kind: 'markdown-image-preview', environmentId: id,
      input: { threadId: 'thread-v2', source, workspaceRoot: '/workspace' } });
    await preview('file:///tmp/shot.png');
    assert.deepEqual(calls.at(-1).payload.resource, { _tag: 'media-file', threadId: 'thread-v2', path: '/tmp/shot.png' });
    const beforeRemote = calls.length;
    await assert.rejects(preview('file://other-host/tmp/a.png'));
    assert.equal(calls.length, beforeRemote);
    const direct = JSON.parse(await runtime.developer({ kind: 'markdown-image-preview', environmentId: id,
      input: { threadId: 'thread-v2', source: 'https://example.test/result.png', workspaceRoot: '/workspace' } }));
    assert.equal(direct.url, 'https://example.test/result.png');
    await assert.rejects(runtime.developer({ kind: 'markdown-image-preview', environmentId: id,
      input: { threadId: 'thread-v2', source: 'javascript:alert(1)', workspaceRoot: '/workspace' } }));
    const imageCalls = calls.length;
    await assert.rejects(runtime.developer({ kind: 'attachment-preview', environmentId: id,
      input: { attachmentId: 'asset-1', fileName: 'unsafe.svg', mimeType: 'image/svg+xml' } }));
    assert.equal(calls.length, imageCalls, 'active document types are rejected before RPC');
    const source = JSON.parse(await runtime.developer({ kind: 'file-content', environmentId: id,
      input: { cwd: '/workspace', relativePath: 'src/main.rs' } }));
    assert.ok(source.lines[0].tokens.some(token => token.text === 'pub' && token.kind === 'keyword'));
    const link = async href => JSON.parse(await runtime.developer({ kind: 'markdown-link', environmentId: id,
      input: { threadId: 'thread-v2', workspaceRoot: '/workspace', href } }));
    const webCalls = calls.length;
    assert.deepEqual(await link('https://example.test/report'), { kind: 'url', url: 'https://example.test/report' });
    assert.equal(calls.length, webCalls, 'web links do not need a host-file RPC');
    const linkedSource = await link('src/main.rs#L42');
    assert.equal(linkedSource.kind, 'file');
    assert.equal(linkedSource.line, 42);
    assert.deepEqual(calls.at(-1).payload, { cwd: '/workspace', relativePath: '/workspace/src/main.rs' });
    assert.ok(linkedSource.file.lines[0].tokens.some(token => token.text === 'pub' && token.kind === 'keyword'));
    assert.equal((await link('src/Main.ets#L2')).kind, 'file', 'ArkTS links open in the source viewer');
    for (const [href, preview] of [['/tmp/report.html', 'html'], ['/tmp/screenshot.jpeg', 'image'], ['/tmp/entry.hap', undefined]]) {
      const artifact = await link(href);
      assert.equal(artifact.kind, 'url');
      assert.equal(artifact.preview, preview);
      assert.equal(new URL(artifact.url).origin, origin);
      assert.deepEqual(calls.at(-1).payload.resource, { _tag: 'media-file', threadId: 'thread-v2', path: href,
        ...(preview === undefined ? { disposition: 'attachment' } : {}) });
    }
    const beforeUnsafeLink = calls.length;
    for (const href of ['javascript:alert', 'data:text/html,test', 'https://user:password@example.test/x', 'file://other-host/private.txt', '/tmp/a%00.txt']) {
      await assert.rejects(link(href));
    }
    assert.equal(calls.length, beforeUnsafeLink, 'unsafe links fail before host-file or asset RPC');
    assert.equal(sessionReads(), readsBefore, 'unguarded commands must never read the HTTP session');
    assert.equal(signatures, signaturesBefore, 'unguarded commands must not request DPoP signatures');
    assert.ok(!calls.some(frame => frame.tag === 'orchestration.getTurnItem'), 'no command detail fetch during timeline subscription');
    const output = async (itemId, threadId = 'original') => JSON.parse(await runtime.developer({ kind: 'command-output', environmentId: id,
      input: { threadId, itemId } }));
    assert.deepEqual(await output('cmd'), { output: 'command output' });
    assert.deepEqual(calls.at(-1).payload, { threadId: 'original', itemId: 'cmd' });
    for (const item of ['other', 'absent', 'wrong-id']) await assert.rejects(output(item));
    await assert.rejects(output('cmd', 'other-thread'));
    assert.deepEqual(await output('omitted'), { output: '', images: [
      { key: 'omitted:0', threadId: 'original', itemId: 'omitted', index: 0, name: '' },
    ] }, 'only ordered image references cross the bridge when recovering omitted tool output');
    await assert.rejects(output('omitted', 'wrong-thread'));
    const pr = { projectId: 'project-v2', repository: 'fixture/repo', number: 7 };
    const issue = { projectId: 'project-v2', tracker: 'github', scope: 'fixture/repo', key: '11' };
    const developerWrites = [
      { kind: 'pull-request-action', input: { ...pr, action: 'close' } },
      { kind: 'pull-request-approve', input: { ...pr, expectedHeadSha: 'fixture-sha', body: '' } },
      { kind: 'pull-request-comment', input: { ...pr, body: 'Review from isolated fixture' } },
      { kind: 'issue-comment', input: { ...issue, body: 'Comment from isolated fixture' } },
      { kind: 'issue-state', input: { ...issue, state: 'closed' } },
    ];
    const readsBeforeWrites = sessionReads();
    for (const command of developerWrites) assert.equal(JSON.parse(await runtime.developer({ ...command, environmentId: id })).ok, true);
    assert.equal(sessionReads() - readsBeforeWrites, developerWrites.length, 'each protected command reads its session once');
    assert.deepEqual(calls.slice(-5).map((frame) => frame.tag), ['pullRequests.runAction', 'pullRequests.submitReview', 'pullRequests.comment', 'issues.comment', 'issues.setState']);
    assert.equal(calls.at(-4).payload.verdict, 'approve');
    assert.deepEqual(calls.at(-4).payload.comments, []);
    const beforeInvalid = calls.length;
    await assert.rejects(runtime.developer({ kind: 'pull-request-action', environmentId: id, input: { ...pr, action: 'invalid-action' } }));
    assert.equal(calls.length, beforeInvalid, 'schema failure must precede transport');
    const projectCommand = async (kind, input) => JSON.parse(await runtime.developer({ kind, input, environmentId: id }));
    assert.equal((await projectCommand('vcs-list-refs', { cwd: '/repo' })).refs[0].current, true);
    for (const projectId of ['project-v2', 'unborn']) {
      const result = await projectCommand('vcs-list-refs', { cwd: '/folder', projectId });
      assert.equal(result.hasWorktreeRepositories, projectId === 'project-v2');
      assert.deepEqual(calls.at(-1).payload, { projectId });
    }
    assert.equal((await projectCommand('project-ensure-scratch')).projectId, 'scratch');
    assert.equal((await projectCommand('project-create-new', { name: 'new' })).workspaceRoot, '/new');
    const directory = await projectCommand('filesystem-browse', { partialPath: '/src/example' });
    assert.equal(calls.at(-1).payload.partialPath, '/src/example/');
    assert.equal(directory.up, '/src/');
    const added = await projectCommand('project-create', { workspaceRoot: directory.parentPath });
    assert.equal(calls.at(-1).payload.type, 'project.create');
    assert.equal(added.projectId, calls.at(-1).payload.projectId);
    assert.equal(added.title, 'example');
    const beforeSettlement = calls.length;
    await assert.rejects(chat('settle'));
    await assert.rejects(chat('unsettle'));
    assert.equal(calls.length, beforeSettlement, 'a host without settlement must not receive these commands');
    sendConfig({ type: 'snapshot', config: { ...config, newProjectsRoot: '/fresh', settings: { ...settings, threadGroupsEnabled: true },
      environment: { ...environment, capabilities: { ...environment.capabilities, threadSettlement: true, pullRequests: true } } } });
    const refreshed = await home.wait(value => value.home.models[0]?.newProjectsRoot === '/fresh');
    assert.equal(refreshed.home.projects[0].supportsPullRequests, true);
    assert.equal(refreshed.home.canRead?.[id], true);
    assert.equal(refreshed.home.threadSettlementSupported?.[id], true);
    assert.equal(!!refreshed.home.projects[0].supportsIssues, false);
    assert.equal(!!refreshed.home.projects[1].supportsPullRequests, false);
    const actions = ['settle', 'unsettle', 'archive', 'restore'];
    for (const kind of actions) {
      const before = calls.length;
      await chat(kind);
      assert.equal(calls.length, before + 1);
      const command = calls.at(-1).payload;
      assert.equal(command.type, 'thread.' + (kind === 'restore' ? 'unarchive' : kind));
      assert.equal(command.threadId, 'thread-v2');
      if (kind === 'unsettle') assert.equal(command.reason, 'user');
      await home.wait(({ home }) => {
        const row = home.threads.find(item => item.id === command.threadId && item.environmentId === id);
        return kind === 'archive' ? !row : row?.archived === false && row.settled === (kind === 'settle');
      });
    }
    await chat('archive');
    await home.wait(({ home }) => !home.threads.some(item => item.id === 'thread-v2'));
    const archived = JSON.parse(await runtime.developer({ kind: 'archived-shell-snapshot', environmentId: id }));
    assert.equal(calls.at(-1).tag, 'orchestration.getArchivedShellSnapshot');
    assert.deepEqual(archived.threads.map(item => ({ id: item.id, archived: item.archived })),
      [{ id: 'thread-v2', archived: true }]);
    await chat('restore');
    await home.wait(({ home }) => home.threads.some(item => item.id === 'thread-v2' && item.archived === false));
    writeAllowed = false;
    const count = calls.length;
    for (const kind of actions) await assert.rejects(chat(kind));
    assert.equal(calls.length, count, 'revoked operate grants must prevent all row mutations');
    await assert.rejects(projectCommand('project-create', { workspaceRoot: '/other' }));
    await assert.rejects(projectCommand('project-create-new', { name: 'other' }));
    await assert.rejects(projectCommand('project-ensure-scratch'));
    for (const command of developerWrites) await assert.rejects(runtime.developer({ ...command, environmentId: id }));
    await assert.rejects(chat('set-group', { expectedGroup: group, group: null }));
    await assert.rejects(runtime.developer(settingsCommand));
    sendConfig({ type: 'settingsUpdated', payload: { settings } });
    await home.wait(value => value.home.threadGroupsEnabled?.[id] === false && !value.home.threads[0].group);
    await assert.rejects(chat('reorder-queued', { runId: 'q1', beforeRunId: null }));
    await assert.rejects(chat('send', { text: 'Read-only should fail' }));
    await assert.rejects(chat('link-answer', { requestId: 'link-card', decision: 'decline' }));
    assert.equal(calls.length, count);
    writeAllowed = true;
    sessionUnavailable = true;
    for (const command of developerWrites) await assert.rejects(runtime.developer({ ...command, environmentId: id }));
    assert.equal(calls.length, count, 'session fetch failure must prevent protected dispatch');
    await runtime.setEnabled(id, false);
    const disconnected = await timeline.wait(value => value.status === 'cached' && !value.canOperate);
    assert.equal(disconnected.rows[1].text, '**Writing done**');
    await runtime.remove(id);
    const empty = await timeline.wait(value => value.watch === 2 && value.status === 'empty');
    assert.deepEqual([empty.rows, empty.queued, empty.children, empty.title], [[], [], [], '']);
    assert.equal(empty.canOperate || empty.canAdminister || empty.hasEarlier, false);
    assert.equal(empty.hasMoreHistory, false);
    assert.equal(empty.latestUserMessageAt, null);
    await chat('unwatch', { watch: 2 });
  } finally {
    await runtime.close();
    globalThis.WebSocket = previousSocket;
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
