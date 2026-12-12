import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CommandRequests } from '../../entry/src/main/ets/bridge/CommandRequests.ts';
import { BufferedCacheStorage } from '../src/bufferedCache.ts';
import { buildFileTree } from '../../entry/src/main/ets/features/files/FileTreeModel.ts';
import { parseUnifiedDiff } from '../../entry/src/main/ets/features/review/DiffModel.ts';
import { makeDiffCache } from '../src/diffCache.ts';
import { highlightSource, languageForPath, tokenizeCode } from '../src/codeTokens.ts';
import { appendTerminalOutput, TerminalTextBuffer } from '../../entry/src/main/ets/features/terminal/TerminalModel.ts';
import { applyHomeUpdate, applyThreadUpdate } from '../../entry/src/main/ets/bridge/ThreadSnapshots.ts';
import { dispatchRuntimeCommand } from '../../entry/src/main/ets/bridge/WorkerProtocol.ts';

test('source highlighting resolves common files and preserves language-specific text and multiline state', () => {
  const samples = [
    ['src/main.rs', 'rust', 'pub fn main() { let value = r#"raw # string"#; // comment\n}'],
    ['main.go', 'go', 'package main\nfunc main() { value := `raw`; println(42) }'],
    ['Main.java', 'java', 'public class Main { String value = "text"; /* block\ncomment */ }'],
    ['Cargo.toml', 'toml', '[package]\nname = "demo" # comment\nversion = 42'],
    ['settings.ini', 'ini', '[section]\nkey=value ; comment'],
    ['app.js', 'javascript', 'const value = 42; value--; // comment'],
    ['app.ts', 'typescript', 'export interface Example { name: string }'],
    ['app.ets', 'typescript', 'export class Example { value: number = 42; }'],
    ['config.yaml', 'yaml', 'name: "demo" # comment'],
    ['README.md', 'markdown', '# Heading\nUse `code` here.'],
    ['run.sh', 'shell', 'export VALUE=42 # comment'],
    ['file.json', 'json', '{"value": true}'],
  ];
  for (const [path, language, source] of samples) {
    assert.equal(languageForPath(path), language);
    const tokens = tokenizeCode(source, language);
    assert.equal(tokens.map(t => t.text).join(''), source, path);
    assert.ok(tokens.some(t => t.kind !== 'plain'), path);
    const lines = highlightSource(source, language);
    assert.equal(lines.map(line => line.tokens.map(t => t.text).join('')).join('\n'), source);
  }
  assert.ok(tokenizeCode('value--; const later = 2', 'js').some(t => t.kind === 'keyword' && t.text === 'const'));
  assert.equal(tokenizeCode('/* first\nstill comment */ const next = 2', 'ts').find(t => t.text.includes('still comment')).kind, 'comment');
  assert.equal(languageForPath('unknown.blob'), 'text');
  assert.deepEqual(tokenizeCode('const fake = 42', 'text'), [{ text: 'const fake = 42', kind: 'plain' }]);
  const large = '/* text */\n'.repeat(10000);
  assert.equal(tokenizeCode(large, 'ts').map(t => t.text).join(''), large, 'budget fallback preserves the entire source');
  const patch = '--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n-/* old\n-comment */\n+const added = 42;\n+// next\n';
  const page = makeDiffCache().create(patch);
  assert.ok(page.lines.find(row => row.kind === 'delete' && row.text.startsWith('comment')).tokens.every(t => t.kind === 'comment'));
  assert.ok(page.lines.find(row => row.kind === 'add' && row.text.startsWith('const')).tokens.some(t => t.kind === 'keyword'));
});

test('cache coalesces bursts, reads pending data and flushes without resurrecting a removed environment', () => {
  const writes = [];
  let timer;
  const storage = new BufferedCacheStorage({ load: () => undefined, save: (...args) => writes.push(args), clear: () => {} },
    (run) => { timer = run; return () => { timer = undefined; }; });
  for (let index = 0; index < 20; index++) storage.save('host', 'threads', String(index));
  assert.equal(writes.length, 0);
  assert.equal(storage.load('host', 'threads'), '19');
  timer();
  assert.deepEqual(writes, [['host', 'threads', '19']]);
  storage.save('host', 'threads', 'new');
  storage.flush();
  assert.equal(timer, undefined);
  assert.deepEqual(writes.at(-1), ['host', 'threads', 'new']);
  storage.save('host', 'shell', 'must not return');
  storage.clear('host');
  timer?.();
  assert.equal(writes.length, 2);
});

test('failed cache flush preserves the pending snapshot for a lifecycle retry', () => {
  let failed = true;
  const writes = [];
  const storage = new BufferedCacheStorage({ load: () => undefined, save: (...args) => {
    if (failed) throw new Error('disk unavailable'); writes.push(args);
  }, clear: () => {} }, () => () => {});
  storage.save('host', 'query', 'latest');
  assert.throws(() => storage.flush(), /disk unavailable/);
  assert.equal(storage.load('host', 'query'), 'latest');
  failed = false;
  storage.flush();
  assert.deepEqual(writes, [['host', 'query', 'latest']]);
});

test('diff hunks retain header lookalikes, correct line numbers and stable bounded pages', () => {
  const patch = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -5,2 +5,2 @@\n--- old\n+++ new\n context\n';
  const parsed = parseUnifiedDiff(patch);
  assert.deepEqual(parsed.lines.map((line) => [line.kind, line.oldLine, line.newLine]), [['hunk', '', ''], ['delete', '5', ''], ['add', '', '5'], ['context', '6', '6']]);
  assert.equal(parsed.lines[1].text, '-- old');
  assert.equal(parsed.lines[2].text, '++ new');
  assert.deepEqual(parsed.files, [{ path: 'a.ts', additions: 1, deletions: 1 }]);
  const cache = makeDiffCache();
  const first = cache.create(patch, 0, 2);
  const second = cache.page(first.diffId, first.nextOffset, 2);
  assert.deepEqual([...first.lines, ...second.lines].map(({ tokens, ...line }) => line), parsed.lines);
  assert.strictEqual(first.files, second.files, 'pagination reuses one parsed diff');
  assert.equal(cache.create('+++ b/large.txt\n@@ -0,0 +1,21000 @@\n' + '+line\n'.repeat(21000)).truncated, true);
  const weighted = makeDiffCache(4, 1024);
  const initial = weighted.create(patch);
  weighted.create(patch);
  assert.throws(() => weighted.page(initial.diffId), /unavailable/, 'aggregate budget evicts even below the entry limit');
});

test('file navigation tree preserves directories, collapses descendants and selects only one diff file', () => {
  const entries = [{ path: 'src/deep/b.ts', kind: 'file' }, { path: 'src/a.ts', kind: 'file' }, { path: 'README.md', kind: 'file' }];
  assert.deepEqual(buildFileTree(entries, []).map(row => row.path), ['src', 'README.md']);
  assert.deepEqual(buildFileTree(entries, ['src']).map(row => [row.path, row.depth]),
    [['src', 0], ['src/deep', 1], ['src/a.ts', 1], ['README.md', 0]]);
  assert.deepEqual(buildFileTree(entries, ['src', 'src/deep']).map(row => row.path), ['src', 'src/deep', 'src/deep/b.ts', 'src/a.ts', 'README.md']);
  const patch = '--- a/a.ts\n+++ b/a.ts\n@@ -0,0 +1,600 @@\n' + '+first\n'.repeat(600) +
    '--- a/src/b.ts\n+++ b/src/b.ts\n@@ -0,0 +1 @@\n+second\n';
  const cache = makeDiffCache();
  const initial = cache.create(patch, 0, 500, '');
  assert.equal(initial.path, 'a.ts');
  assert.ok(initial.lines.every(row => row.path === 'a.ts'));
  assert.equal(initial.files.length, 2);
  assert.equal(cache.page(initial.diffId, 500, 500, 'a.ts').lines.length, 101);
  const other = cache.page(initial.diffId, 0, 500, 'src/b.ts');
  assert.equal(other.path, 'src/b.ts');
  assert.ok(other.lines.every(row => row.path === 'src/b.ts'));
  assert.equal(other.nextOffset, null);
  assert.throws(() => cache.page(initial.diffId, 0, 500, 'missing.ts'), /unavailable/);
});

test('worker diff pages use bounded LRU handles and released or evicted IDs fail safely', async () => {
  const { createRuntime } = await import('../dist/t3-runtime.js');
  const inaccessible = () => { throw new Error('diff paging must not access the host'); };
  const runtime = createRuntime({ randomBytes: inaccessible, sha256: inaccessible, loadPublicJwk: inaccessible,
    sign: inaccessible, fetch: inaccessible, connections: { catalog: {}, cloud: {}, cache: {} } }).connections;
  const patch = '--- a/file.ts\n+++ b/file.ts\n@@ -0,0 +1,600 @@\n' + '+line\n'.repeat(600);
  const command = async fields => JSON.parse(await runtime.developer({ environmentId: 'local', ...fields }));
  try {
    const first = await command({ kind: 'parse-diff', patch });
    assert.equal(typeof first.diffId, 'string');
    assert.equal(first.lines.length, 500);
    const second = await command({ kind: 'diff-page', diffId: first.diffId, offset: first.nextOffset });
    assert.equal(second.lines.length, 101);
    assert.equal(second.nextOffset, null);
    assert.equal(second.diffId, first.diffId);
    const others = [];
    for (let index = 0; index < 3; index++) others.push(await command({ kind: 'parse-diff', patch: patch + `\n${index}` }));
    await command({ kind: 'diff-page', diffId: first.diffId, offset: 500 });
    await command({ kind: 'parse-diff', patch: patch + '\nnewest' });
    await assert.rejects(command({ kind: 'diff-page', diffId: others[0].diffId, offset: 0 }), /unavailable/);
    assert.equal((await command({ kind: 'diff-page', diffId: first.diffId, offset: 500 })).total, 601);
    await command({ kind: 'release-diff', diffId: first.diffId });
    await assert.rejects(command({ kind: 'diff-page', diffId: first.diffId, offset: 0 }), /unavailable/);
    await assert.rejects(command({ kind: 'diff-page', diffId: others[1].diffId, offset: -1 }));
    await assert.rejects(command({ kind: 'parse-diff', patch: 'x'.repeat(8 * 1024 * 1024 + 1) }));
  } finally { await runtime.close(); }
});

test('terminal output stays bounded without changing the session state', () => {
  const state = appendTerminalOutput({ output: 'first', status: 'running', exitCode: null, truncated: false }, 'second', 8);
  assert.equal(state.output, 'stsecond');
  assert.equal(state.status, 'running');
  assert.equal(state.truncated, true);
});

test('terminal text decodes split ANSI sequences and cursor edits without exposing controls', () => {
  const buffer = new TerminalTextBuffer();
  buffer.append('\u001b[3');
  assert.equal(buffer.append('2mGreen\u001b[0m\r\n\u001b]0;private title').output, 'Green\n');
  assert.equal(buffer.append('\u0007load 10%\r\u001b[2Kload 20%').output, 'Green\nload 20%');
  assert.equal(buffer.append('x\b!\r\nready> ').output, 'Green\nload 20%!\nready> ');
  assert.equal(buffer.reset('\u001b[?2004hretained\u001b[0m').output, 'retained');
  const bounded = new TerminalTextBuffer(8);
  assert.equal(bounded.append('first\nsecond').output, 't\nsecond');
  assert.equal(bounded.append('').truncated, true);
});

test('OHOS thread tools require the exact bound Git project, read grant and independent host capabilities', async () => {
  const { threadToolProjectId } = await import('../../entry/src/main/ets/bridge/ThreadSnapshots.ts');
  const thread = { environmentId: 'one', id: 'thread' };
  const project = { environmentId: 'one', id: 'p', title: 'Repo', supportsPullRequests: true, supportsIssues: true };
  const other = { ...project, environmentId: 'two' };
  const initial = { threads: [{ ...thread, projectId: 'p', key: 'one:t' }], projects: [], models: [], syncing: true };
  const home = applyHomeUpdate(initial, { incremental: true, threads: [], models: [], projects: [other, project],
    syncing: false, canRead: { one: true }, threadSettlementSupported: { one: true } });
  assert.equal(home.threadSettlementSupported?.one, true);
  const routes = (snapshot, id) => ['pull-requests', 'issues'].map(name => threadToolProjectId(snapshot, thread, id, name));
  assert.deepEqual(routes(home), ['p', 'p']);
  assert.deepEqual(routes(home, 'missing'), [undefined, undefined]);
  for (const projects of [[other], [other, { ...project, isScratch: true }], [other, { id: 'p', environmentId: 'one' }]]) {
    assert.deepEqual(routes({ ...home, projects }), [undefined, undefined]);
  }
  assert.deepEqual(routes({ ...home, canRead: { two: true } }), [undefined, undefined]);
  assert.deepEqual(routes({ ...home, projects: [{ ...project, supportsIssues: false }] }), ['p', undefined]);
  assert.deepEqual(routes({ ...home, projects: [{ ...project, supportsPullRequests: false }] }), [undefined, 'p']);
  assert.deepEqual(routes({ ...home, threads: [{ ...thread, environmentId: 'two', projectId: 'p' }] }), [undefined, undefined]);
});

test('thread and home deltas preserve unaffected rows and delete only the named entities', () => {
  const a = { key: 'a', revision: 1 };
  const b = { key: 'b', revision: 1 };
  const previous = { rows: [a, b] };
  const updated = applyThreadUpdate(previous, { incremental: true, rows: [{ key: 'b', revision: 2 }], order: ['b', 'a'] });
  assert.strictEqual(updated.rows[1], a);
  assert.equal(updated.rows[0].revision, 2);
  assert.deepEqual(applyThreadUpdate(updated, { incremental: true, rows: [], removed: ['b'] }).rows, [a]);
  const first = { key: 'host:a', title: 'old' };
  const home = { threads: [first], projects: [], models: [], syncing: false };
  const merged = applyHomeUpdate(home, { threads: [{ key: 'host:b', title: 'new' }], projects: [], models: [], syncing: false,
    incremental: true, threadOrder: ['host:b', 'host:a'] });
  assert.strictEqual(merged.threads[1], first);
  assert.deepEqual(applyHomeUpdate(merged, { ...home, threads: [], incremental: true, removedThreads: ['host:b'] }).threads, [first]);
});

const cancellation = () => {
  const controller = new AbortController();
  return { get aborted() { return controller.signal.aborted; },
    addEventListener: (...args) => controller.signal.addEventListener(...args),
    removeEventListener: (...args) => controller.signal.removeEventListener(...args),
    abort: () => controller.abort() };
};

test('worker settles refresh, malformed and unsupported requests once and redacts native errors', async () => {
  const events = [];
  let refreshes = 0;
  const connection = { refresh: async () => { refreshes++; }, retry: async () => { throw new Error('secret-token=https://private.invalid'); } };
  for (const command of [{ type: 'REFRESH', id: 1 }, { type: 'CHAT', id: 2 }, { type: 'DEVELOPER', id: 3 },
    { type: 'unsupported', id: 4 }, { type: 'RETRY', id: 5 }]) {
    await dispatchRuntimeCommand(connection, command, (event) => events.push(event), new Map(), cancellation);
  }
  assert.equal(refreshes, 1);
  assert.deepEqual(events.map((event) => [event.id, event.type]), [[1, 'DONE'], [2, 'ERROR'], [3, 'ERROR'], [4, 'ERROR'], [5, 'ERROR']]);
  assert.equal(JSON.stringify(events).includes('secret-token'), false);
  assert.ok(events.slice(1).every((event) => typeof event.message === 'string'));
});

test('worker cancellation targets the allocated command and does not stop another stream', async () => {
  const events = [];
  const controllers = new Map();
  const started = new Map();
  const connection = { developer: async (command, emit, signal) => {
    const gate = Promise.withResolvers();
    started.set(command.environmentId, gate);
    signal.addEventListener('abort', () => gate.reject(new Error('cancelled')));
    emit({ kind: 'terminal', event: { type: 'data', data: command.environmentId } });
    return gate.promise;
  } };
  const first = dispatchRuntimeCommand(connection, { type: 'DEVELOPER', id: 7, developer: { kind: 'terminal-attach', environmentId: 'first' } },
    (event) => events.push(event), controllers, cancellation);
  const second = dispatchRuntimeCommand(connection, { type: 'DEVELOPER', id: 9, developer: { kind: 'terminal-attach', environmentId: 'second' } },
    (event) => events.push(event), controllers, cancellation);
  await dispatchRuntimeCommand(connection, { type: 'DEVELOPER_CANCEL', id: 10, developerId: 7 }, (event) => events.push(event), controllers, cancellation);
  await first;
  assert.equal(controllers.has(7), false);
  assert.equal(controllers.get(9).aborted, false);
  started.get('second').resolve('{"ok":true}');
  await second;
  assert.equal(controllers.size, 0);
  assert.deepEqual(events.filter((event) => ['DONE', 'ERROR'].includes(event.type)).map((event) => [event.id, event.type]).sort((a, b) => a[0] - b[0]),
    [[7, 'ERROR'], [9, 'DONE'], [10, 'DONE']]);
});

test('pending commands return actual IDs and clear entries on settlement, timeout and shutdown', async () => {
  const timers = new Set();
  const requests = new CommandRequests((run, timeoutMs) => {
    assert.equal(timeoutMs, 100);
    timers.add(run);
    return () => timers.delete(run);
  });
  const first = requests.create(100);
  const second = requests.create(100);
  assert.notEqual(first.commandId, second.commandId);
  requests.receive({ type: 'DONE', id: second.commandId });
  await second.result;
  const timedOut = assert.rejects(first.result, /timed out/);
  for (const run of timers) run();
  await timedOut;
  assert.equal(requests.size, 0);
  const pending = requests.create(0);
  const stopped = assert.rejects(pending.result, /stopped/);
  requests.clear();
  await stopped;
  assert.equal(requests.size, 0);
});

test('review compresses directory chains, workspace places hidden entries last', () => {
  const rows = ['.github/workflow', 'apps/ohos/src/view.ts', 'README.md'].map(path => ({ kind: 'file', path }));
  assert.deepEqual(buildFileTree(rows, []).map(r => r.name), ['apps', 'README.md', '.github']);
  assert.deepEqual(buildFileTree(rows, ['apps/ohos/src'], true).slice(0,2).map(r => r.name), ['apps/ohos/src','view.ts']);
});
