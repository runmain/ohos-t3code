import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { PullRequestListInput } from '../../../../packages/contracts/src/pullRequest.ts';
import { detectComposerTrigger, serializeComposerFileLink } from '../../../../packages/shared/src/composerTrigger.ts';

const { build } = createRequire(new URL('../../../../scripts/package.json', import.meta.url))('esbuild');
const { decodeUnknownSync } = createRequire(new URL('../../../../packages/contracts/package.json', import.meta.url))('effect/Schema');

async function loadNativeModule(entry) {
  const result = await build({
    absWorkingDir: fileURLToPath(new URL('../../entry/src/main/ets/', import.meta.url)),
    entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs',
    external: ['@kit.*', '@ohos.*'], loader: { '.ets': 'ts' },
    tsconfigRaw: { compilerOptions: { experimentalDecorators: true } },
    resolveExtensions: ['.ets', '.ts', '.js'],
  });
  class ThreadWorker {
    postMessage(command) {
      if (command.type === 'STOP') this.onmessage({ data: { type: 'STOPPED' } });
    }
    terminate() {}
  }
  const module = { exports: {} };
  runInNewContext(result.outputFiles[0].text, {
    module, exports: module.exports, require: () => ({ worker: { ThreadWorker } }),
    ObservedV2: value => value, Trace: () => {}, setTimeout, clearTimeout,
  }, { filename: entry });
  return module.exports;
}

const trigger = await loadNativeModule('features/composer/ComposerTrigger.ets');
const { RuntimeBridge, shouldRefreshArchived } = await loadNativeModule('bridge/RuntimeBridge.ets');

function checkTrigger(text, cursor = text.length) {
  const actual = trigger.detectComposerTrigger(text, cursor);
  assert.deepEqual(actual === null ? null : { ...actual }, detectComposerTrigger(text, cursor), text + ' at ' + cursor);
}

test('OHOS # matches shared PR boundaries and Unicode queries', () => {
  for (const text of ['#', '#1', 'foo #42', '(#42', '（#1', '#é_a-2', '#１２', '#e\u0301', '#分支-3',
    'foo.#1', '"#1', '(#1)', '#12/x', '#a.b', '#-', '#_A', '，#1', '##1', '#1(#2', '[#', '@x(#1']) {
    checkTrigger(text);
  }
});

test('OHOS @ matches shared scoped paths, script punctuation and line references', () => {
  for (const text of ['@', '@src', '请看，@src', '请看，@', '"@src', '(@src', 'foo:@a', 'a.@b', '@file:12',
    '@file:12-14', '@a@b', '@node_modules/@effect', '@node_modules/@e', '@a，@b', '@a@b，@c',
    '@路径，文件', '：@src', '、@src', '？@src', '،@src', 'Ａ@src', 'foo\t@a', 'foo\n@src']) {
    checkTrigger(text);
  }
  assert.equal(trigger.detectComposerTrigger(' $review', 8), null);
});

test('OHOS / matches shared commands and scans the path past the caret', () => {
  for (const text of ['/', '/mo', '/model', '/models/x', '请看，/mo', 'use /mo', '//', '/src\\file']) {
    checkTrigger(text);
  }
  for (const cursor of [1, 3]) {
    checkTrigger('/models/x', cursor);
    checkTrigger('/models\\x', cursor);
    checkTrigger('/mo /x', cursor);
  }
});

test('OHOS pull-request inputs omit blank optional queries and trim non-empty queries', () => {
  const decode = decodeUnknownSync(PullRequestListInput);
  const base = { state: 'all', projectId: 'project', limit: 30 };
  assert.throws(() => decode({ ...base, query: '' }));
  for (const query of ['', ' \t ', '　', '  42  ', '1']) {
    const input = trigger.pullRequestListInput('project', query);
    assert.equal(Object.hasOwn(input, 'query'), query.trim() !== '');
    assert.deepEqual(decode(input), query.trim() ? { ...base, query: query.trim() } : base);
  }
});

test('OHOS file-link serialization matches shared for 75 paths including encoded basenames', () => {
  assert.equal(trigger.serializeComposerFileLink('hello world.md'), '[hello world.md](hello%20world.md)');
  const paths = [
    'src/main.ets', 'src/index.ts', 'apps/ohos/README.md', 'notes/my file.md', 'hello world.md', 'foo%bar.md',
    'a(b).md', 'a&b.md', 'a#b.md', 'a?b.md', 'foo bar', 'README', 'Makefile', 'Dockerfile', '@scope/pkg',
    '@scope/pkg/index.ts', 'node_modules/@effect/data', 'src/[id].ts', '(group)/+page.svelte', 'docs/R&D/notes.md',
    '線性代數/考試.pdf', 'foo.txt', 'foo.tar.gz', 'foo.d.ts', 'a_b-c.md', 'a+b.md', 'a,b.md', 'a!b.md',
    "a'd.md", 'a$d.md', 'a%20b.md', 'a space.txt', 'one/two three.md', 'folder/', 'patches/', './relative.md',
    '../parent.md', '/.hidden', '/tmp/file.md', '/tmp/my file.md', '/Users/me/Mobile Documents/a - b.md',
    '/workspace/a(b).ts', '/home/user/.config', '/var/log/app.log', '/opt/tools/bin', 'C:\\repo\\file.ts',
    'C:\\Program Files\\app.exe', 'D:/src/main.ets', '\\\\server\\share\\file.txt', 'file:///tmp/file.md',
    'https://example.com/x.md', 'ssh://host/path', 'mailto:user@example.com', 'sandbox:/tmp/file.md', 'src\\main.ets',
    'a\\b.ts', 'foo.md:12', 'src/main.ts:12', 'src/main.ts:12-14', 'foo#bar.md', 'foo%bar', 'foo&bar',
    'foo?bar', 'foo(bar)', 'foo [bar]', 'a+b c.md', '名字 空格.md', 'LICENSE', 'CODEOWNERS', 'build.gradle',
    'package.json', 'tsconfig', 'index.test.ts', 'README.md', 'CHANGELOG',
  ];
  assert.equal(paths.length, 75);
  for (const path of paths) assert.equal(trigger.serializeComposerFileLink(path), serializeComposerFileLink(path), path);
});

test('OHOS archived refresh decisions are pure and set-aware', () => {
  const a = new Set(['a']);
  const ab = new Set(['a', 'b']);
  assert.equal(shouldRefreshArchived(true, ab, a), true);
  assert.equal(shouldRefreshArchived(true, a, new Set(['b'])), true);
  assert.equal(shouldRefreshArchived(true, ab, new Set(['b', 'a'])), false);
  assert.equal(shouldRefreshArchived(false, ab, undefined), false);
  assert.equal(shouldRefreshArchived(true, a, new Set()), true);
  assert.equal(shouldRefreshArchived(true, new Set(), new Set()), false);
  assert.equal(shouldRefreshArchived(true, a, a, true), true);
  assert.equal(shouldRefreshArchived(false, a, a, true), false);
});

const archived = { key: 'a:old', id: 'old', environmentId: 'a', archived: true };
const active = { ...archived, archived: false };
const result = (...threads) => ({ value: JSON.stringify({ threads }) });

function fixture(load = () => result(archived)) {
  const bridge = new RuntimeBridge();
  const calls = [];
  bridge.startDeveloper = command => {
    calls.push(command.environmentId);
    return { result: Promise.resolve(load(command.environmentId)) };
  };
  bridge.context = { filesDir: '/fixture', cacheDir: '/fixture' };
  bridge.start();
  const ready = () => bridge.instance.onmessage({ data: { type: 'READY' } });
  function snapshot(canRead = { a: true }, changes = {}) {
    const value = JSON.stringify({
      network: 'online', environments: Object.keys(canRead).map(id => ({ id, phase: 'connected' })),
      home: { threads: [], projects: [], models: [], syncing: false, canRead, ...changes },
    });
    bridge.instance.onmessage({ data: { type: 'SNAPSHOT', value } });
    return bridge.archivedLoad;
  }
  ready();
  return { bridge, calls, ready, snapshot };
}

test('OHOS archived intent survives worker stop and reloads once after readiness snapshots', async () => {
  const { bridge, calls, ready, snapshot } = fixture();
  await snapshot();
  await bridge.setShowArchived(true);
  assert.deepEqual(calls, ['a']);
  assert.equal(bridge.state.home.archivedStatus, 'ready');
  assert.equal(bridge.state.home.threads[0].archived, true);

  for (const homeFirst of [true, false]) {
    await bridge.stop();
    assert.equal(bridge.archivedIntent, true);
    bridge.start();
    const before = calls.length;
    if (homeFirst) snapshot(); else ready();
    const premature = calls.length;
    if (homeFirst) ready(); else snapshot();
    await bridge.archivedLoad;
    assert.equal(premature, before, 'both home and READY are required');
    assert.equal(bridge.state.home.archivedStatus, 'ready');
    assert.equal(bridge.state.home.threads[0].key, archived.key);
    await snapshot();
    assert.equal(calls.length, before + 1, 'unchanged snapshots must not refetch archived rows');
  }
});

test('OHOS archived refresh merges a newly readable environment without concurrent loads', async () => {
  const first = Promise.withResolvers();
  const { bridge, calls, snapshot } = fixture(id => calls.length === 1 ? first.promise :
    result({ ...archived, key: id + ':new', environmentId: id }));
  await snapshot();
  const initial = bridge.setShowArchived(true);
  const duplicate = bridge.setShowArchived(true);
  snapshot({ a: true, b: false });
  snapshot({ a: true, b: true });
  snapshot({ b: true, a: true });
  assert.deepEqual(calls, ['a']);
  first.resolve(result(archived));
  await Promise.all([initial, duplicate]);
  assert.deepEqual(calls, ['a', 'a', 'b']);
  assert.deepEqual(Array.from(bridge.state.home.threads, row => row.key).sort(), ['a:new', 'b:new']);
  await snapshot({ b: true, a: true });
  assert.equal(calls.length, 3);
  await snapshot({ b: true, a: false });
  assert.deepEqual(calls, ['a', 'a', 'b', 'b']);
  assert.deepEqual(Array.from(bridge.state.home.threads, row => row.key), ['b:new']);
  assert.equal(bridge.state.home.archivedStatus, 'error', 'partial access must not look like a complete result');
  await snapshot({ b: true, a: false });
  assert.equal(calls.length, 4);
});

test('OHOS unavailable archived state retries when a readable environment appears', async () => {
  const { bridge, calls, snapshot } = fixture();
  await snapshot({ a: false });
  await bridge.setShowArchived(true);
  assert.equal(bridge.state.home.archivedStatus, 'unavailable');
  assert.equal(calls.length, 0);
  await snapshot();
  assert.equal(calls.length, 1);
  assert.equal(bridge.state.home.archivedStatus, 'ready');
  bridge.applySnapshot(JSON.stringify({ network: 'offline' }));
  assert.equal(bridge.state.home.archivedStatus, 'unavailable');
  assert.equal(bridge.state.home.threads.length, 0);
  bridge.applySnapshot(JSON.stringify({ network: 'online' }));
  await bridge.archivedLoad;
  assert.equal(calls.length, 2);
  assert.equal(bridge.state.home.archivedStatus, 'ready');
});

test('OHOS archived error survives unrelated snapshots without retrying until explicit refresh', async () => {
  const { bridge, calls, snapshot } = fixture(() => calls.length === 1 ? Promise.reject(new Error('failed')) : result());
  await snapshot();
  await bridge.setShowArchived(true);
  await snapshot();
  await snapshot(undefined, { incremental: true, syncing: true });
  assert.equal(bridge.state.home.archivedStatus, 'error');
  assert.equal(calls.length, 1);
  await bridge.refreshArchived();
  assert.equal(bridge.state.home.archivedStatus, 'ready');
  assert.equal(calls.length, 2);
});

test('OHOS archived refresh follows remote removal, restore and re-archive once per transition', async () => {
  const { bridge, calls, snapshot } = fixture(() => calls.length === 1 ? result() : result(archived));
  await snapshot(undefined, { threads: [active] });
  await bridge.setShowArchived(true);
  const removed = { incremental: true, removedThreads: [active.key], threadOrder: [] };
  for (let i = 0; i < 2; i++) {
    await snapshot(undefined, removed);
    await snapshot(undefined, removed);
    assert.equal(calls.length, 2 + i);
    assert.equal(bridge.state.home.threads[0].archived, true);
    await snapshot(undefined, { incremental: true, threads: [active], threadOrder: [active.key] });
    assert.equal(bridge.state.home.threads.length, 1);
    assert.equal(bridge.state.home.threads[0].archived, false);
  }
});

test('OHOS archived toggle discards stale responses and waits for the previous request', async () => {
  const first = Promise.withResolvers();
  const { bridge, calls, snapshot } = fixture(() => calls.length === 1 ? first.promise : result());
  await snapshot();
  const initial = bridge.setShowArchived(true);
  await bridge.setShowArchived(false);
  const switched = bridge.setShowArchived(true);
  assert.equal(calls.length, 1);
  first.resolve(result(archived));
  await Promise.all([initial, switched]);
  assert.equal(calls.length, 2);
  assert.equal(bridge.state.home.archivedStatus, 'ready');
  assert.equal(bridge.state.home.threads.length, 0);
});
