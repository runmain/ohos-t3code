import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const require = createRequire(new URL('../../../../scripts/package.json', import.meta.url));
const { build } = require('esbuild');
const workspace = fileURLToPath(new URL('../', import.meta.url));
async function load(name) {
  const { outputFiles } = await build({ absWorkingDir: workspace, stdin: { resolveDir: workspace,
    contents: "export * from './src/" + name + ".ts'; export { DEFAULT_SERVER_SETTINGS } from '@t3tools/contracts';" }, bundle: true,
    format: 'esm', platform: 'browser', conditions: ['worker'], write: false,
    nodePaths: [fileURLToPath(new URL('../../../../packages/client-runtime/node_modules', import.meta.url))] });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
}

test('idle thread snapshots and projectors expire together and never cross environment boundaries', async t => {
  const { makeThreadResumes } = await load('chatState');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const resumes = makeThreadResumes();
  const original = resumes.acquire('a', 'thread');
  original.cache.snapshot = { sequence: 42 };
  original.release();
  t.mock.timers.tick(299999);
  const warm = resumes.acquire('a', 'thread');
  assert.equal(warm.cache.snapshot.sequence, 42);
  assert.equal(warm.timeline, original.timeline);
  t.mock.timers.tick(300000);
  assert.equal(warm.cache.snapshot.sequence, 42, 'active watches do not expire');
  warm.release();
  t.mock.timers.tick(300000);
  const expired = resumes.acquire('a', 'thread');
  assert.equal(expired.cache.snapshot, undefined);
  assert.notEqual(expired.timeline, original.timeline);
  expired.release();
  for (let i = 0; i < 8; i++) resumes.acquire('a', String(i)).release();
  const fresh = resumes.acquire('a', 'thread');
  assert.notEqual(fresh.cache, expired.cache, 'oldest idle entry is evicted');
  const other = resumes.acquire('b', 'thread');
  fresh.cache.snapshot = { sequence: 1 };
  assert.equal(other.cache.snapshot, undefined);
  resumes.clear('a');
  fresh.release();
  assert.equal(resumes.acquire('a', 'thread').cache.snapshot, undefined);
  assert.equal(resumes.acquire('b', 'thread').cache, other.cache);
  resumes.clear();
});

test('on-demand command snapshots ignore late cwd responses, reuse unchanged catalogs and invalidate on rescan', async t => {
  const { makeThreadResumes } = await load('chatState');
  const resumes = makeThreadResumes(() => 0);
  t.after(() => resumes.clear());
  const { catalog } = resumes.acquire('host', 'thread');
  const provider = { instanceId: 'codex', status: 'ready', slashCommands: [{ name: 'fallback' }] };
  const home = { providers: [provider], workspaceOnDemand: true,
    snapshot: { projects: [{ id: 'p', workspaceRoot: '/project' }] } };
  const calls = [];
  const read = (cwd, allowed = true) => catalog.read('host', home, { instanceId: 'codex', projectId: 'p', cwd }, allowed,
    async (id, source, path, signal) => {
      const { promise, resolve } = Promise.withResolvers();
      calls.push({ path, signal, resolve: name => resolve({ ...source, workspaceSnapshots: [{ cwd: path, checkedAt: new Date(0).toISOString(), slashCommands: [{ name }] }] }) });
      return promise;
    });
  assert.equal(read('', false).commands[0].name, 'fallback');
  assert.equal(calls.length, 0);
  assert.equal(read('').commandsPending, true);
  assert.equal(calls[0].path, '/project');
  read('/tree');
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(calls[1].path, '/tree');
  calls[1].resolve('goal');
  calls[0].resolve('late');
  await new Promise(resolve => setImmediate(resolve));
  const loaded = read('/tree');
  assert.deepEqual(loaded.commands, [{ name: 'goal' }]);
  home.providers = [{ ...provider, checkedAt: 'new', slashCommands: [{ name: 'fallback' }] }];
  assert.strictEqual(read('/tree'), loaded);
  assert.equal(calls.length, 2);
  home.providers = [{ ...provider, workspaceRescannedAt: 'new' }];
  assert.equal(read('/tree').commandsPending, true);
  assert.equal(calls.length, 3);
  resumes.clear();
  assert.equal(calls[2].signal.aborted, true);
});

async function commandRetries(t, loadSnapshot, workspaceSnapshots) {
  const { makeThreadResumes } = await load('chatState');
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const resumes = makeThreadResumes();
  t.after(() => resumes.clear());
  const acquire = () => resumes.acquire('host', 'thread');
  const watch = acquire();
  const { catalog } = watch;
  const provider = { instanceId: 'codex', status: 'ready', slashCommands: [], workspaceSnapshots };
  const home = { providers: [provider], workspaceOnDemand: true };
  const detail = { instanceId: 'codex', cwd: '/tree' };
  const calls = [];
  const read = () => catalog.read('host', home, detail, true, async (_id, source, cwd, signal) => {
    const { promise, resolve } = Promise.withResolvers();
    calls.push({ signal, resolve });
    if (!loadSnapshot) return promise;
    return { ...source, workspaceSnapshots: [{ cwd, checkedAt: new Date().toISOString(), ...loadSnapshot(calls.length) }] };
  });
  catalog.listeners.add(read);
  const tick = async ms => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  return { calls, read, tick, home, acquire, watch, detail, clear: resumes.clear };
}

test('last release pauses requests and retries; reopening retains commands and the attempt budget', async t => {
  const { calls, read, tick, acquire, watch } = await commandRetries(t, undefined,
    [{ cwd: '/tree', slashCommandsPending: true, slashCommands: [{ name: 'goal' }] }]);
  const second = acquire();
  read();
  watch.release();
  assert.equal(calls[0].signal.aborted, false);
  second.release();
  assert.equal(calls[0].signal.aborted, true);
  const resumed = acquire();
  assert.strictEqual(resumed.catalog, watch.catalog);
  assert.deepEqual(read().commands, [{ name: 'goal' }]);
  assert.equal(calls.length, 2);
  calls[0].resolve({ workspaceSnapshots: [{ cwd: '/tree', slashCommands: [{ name: 'late' }] }] });
  calls[1].resolve(undefined);
  await tick(0);
  assert.equal(read().commandsPending, true);
  resumed.release();
  await tick(10_000);
  assert.equal(calls.length, 2, 'no retry callback while idle');
  acquire();
  assert.deepEqual(read().commands, [{ name: 'goal' }]);
  assert.equal(calls.length, 3);
  calls[2].resolve(undefined);
  await tick(0);
  assert.equal(read().commandsPending, false);
  await tick(10_000);
  assert.equal(calls.length, 3);
});

test('same workspace merges pending config without restarting cooldown; complete config replaces and resets', async t => {
  const { calls, read, tick, home, detail } = await commandRetries(t, () => { throw new Error('offline'); });
  const publish = (slashCommands, slashCommandsPending) => {
    home.providers[0] = { ...home.providers[0], workspaceSnapshots: [{ cwd: '/tree', checkedAt: new Date().toISOString(), slashCommands, slashCommandsPending }] };
    return read();
  };
  const help = { name: 'help', description: 'Get help', input: { hint: 'Topic' } };
  publish([{ name: 'goal', description: 'Original' }, help], true);
  await tick(0);
  await tick(8000);
  const partial = publish([{ name: 'Goal', description: 'Updated' }, { name: 'HELP' }, { name: 'clear' }], true);
  assert.deepEqual(partial.commands, [{ name: 'Goal', description: 'Updated' }, { ...help, name: 'HELP' }, { name: 'clear' }]);
  assert.equal(calls.length, 1);
  await tick(2000);
  assert.equal(calls.length, 2);
  assert.deepEqual(publish([], true).commands, partial.commands);
  await tick(10_000);
  assert.equal(calls.length, 3);
  assert.equal(publish([{ name: 'extra' }], true).commandsPending, false);
  assert.deepEqual(publish([{ name: 'compact' }], false), { commands: [{ name: 'compact' }], commandsPending: false });
  assert.equal(publish([], true).commandsPending, true);
  await tick(0);
  assert.equal(calls.length, 4);
  assert.deepEqual(publish([], false), { commands: [], commandsPending: false });
  await tick(10_000);
  assert.equal(calls.length, 4, 'completion cancelled cooldown');
  publish([{ name: 'old' }], true);
  detail.instanceId = 'next';
  home.providers = [{ instanceId: 'next', slashCommands: [] }];
  assert.deepEqual(read(), { commands: [], commandsPending: true });
  assert.equal(calls.length, 6, 'instance switch starts a separate scan');
});

test('workspace RPC merges pending commands, keeps missing results and replaces on completion', async t => {
  const { calls, read, tick, home } = await commandRetries(t);
  const provider = home.providers[0];
  provider.slashCommands = [{ name: 'keep' }, { name: 'help', input: { hint: 'Topic' } }];
  read();
  const pending = [{ name: 'help', description: 'Updated' }, { name: 'goal' }];
  calls[0].resolve({ ...provider, slashCommands: [], workspaceSnapshots: [
    { cwd: '/tree', slashCommandsPending: true, slashCommands: pending },
  ] });
  await tick(0);
  const partial = { commands: [{ name: 'keep' }, { ...pending[0], input: { hint: 'Topic' } }, pending[1]], commandsPending: true };
  assert.deepEqual(read(), partial);
  await tick(10_000);
  calls[1].resolve({ ...provider, slashCommands: [], workspaceSnapshots: [] });
  await tick(0);
  assert.deepEqual(read(), partial);
  await tick(10_000);
  calls[2].resolve({ ...provider, workspaceSnapshots: [{ cwd: '/tree', checkedAt: new Date().toISOString(), slashCommands: [{ name: 'done' }] }] });
  await tick(0);
  assert.deepEqual(read(), { commands: [{ name: 'done' }], commandsPending: false });
  home.providers = [{ ...provider, slashCommands: [] }];
  assert.deepEqual(read(), { commands: [{ name: 'done' }], commandsPending: true });
  assert.equal(calls.length, 4, 'completion reset the budget');
});

test('a stale workspace RPC cannot replace a newer digest or reset its pending scan budget', async t => {
  const { calls, read, tick, home } = await commandRetries(t);
  const provider = { ...home.providers[0], catalogDigest: 'before' };
  home.providers = [provider];
  read();
  const commands = [{ name: 'updated' }];
  home.providers = [{ ...provider, catalogDigest: 'after', workspaceSnapshots: [
    { cwd: '/tree', checkedAt: new Date().toISOString(), slashCommandsPending: true, slashCommands: commands },
  ] }];
  assert.deepEqual(read(), { commands, commandsPending: true });
  calls[0].resolve({ ...provider, workspaceSnapshots: [
    { cwd: '/tree', checkedAt: new Date().toISOString(), slashCommands: [{ name: 'stale' }] },
  ] });
  await tick(0);
  assert.deepEqual(read(), { commands, commandsPending: true });
  for (const attempt of [2, 3]) {
    await tick(10_000);
    assert.equal(calls.length, attempt);
    calls[attempt - 1].resolve(undefined);
    await tick(0);
  }
  assert.deepEqual(read(), { commands, commandsPending: false });
  await tick(10_000);
  assert.equal(calls.length, 3, 'the discarded response still counts as one attempt');
});

test('complete workspace snapshots expire only on read at the five-minute checkedAt boundary', async t => {
  const { calls, read, tick } = await commandRetries(t);
  const respond = async (index, name) => {
    calls[index].resolve({ workspaceSnapshots: [
      { cwd: '/tree', checkedAt: new Date().toISOString(), slashCommands: [{ name }] },
    ] });
    await tick(0);
  };
  read();
  await tick(4000);
  await respond(0, 'old');
  await tick(299_999);
  assert.deepEqual(read(), { commands: [{ name: 'old' }], commandsPending: false });
  assert.equal(calls.length, 1);
  await tick(1);
  assert.equal(calls.length, 1, 'no polling timer');
  assert.deepEqual(read(), { commands: [{ name: 'old' }], commandsPending: true });
  assert.equal(calls.length, 2);
  await respond(1, 'new');
  assert.deepEqual(read(), { commands: [{ name: 'new' }], commandsPending: false });
  await tick(300_001);
  assert.equal(read().commandsPending, true);
  assert.equal(calls.length, 3);
});

test('invalid workspace checkedAt is stale and cannot cause an unbounded scan loop', async t => {
  const invalid = { cwd: '/tree', checkedAt: 'invalid', slashCommands: [{ name: 'cached' }] };
  const { calls, read, tick } = await commandRetries(t, () => invalid, [invalid]);
  assert.deepEqual(read(), { commands: invalid.slashCommands, commandsPending: true });
  await tick(0);
  await tick(10_000);
  await tick(10_000);
  assert.equal(calls.length, 3);
  assert.equal(read().commandsPending, false);
});

test('complete machine catalogs use checkedAt when present and otherwise follow their digest', async t => {
  const { calls, read, tick, home } = await commandRetries(t);
  const provider = { ...home.providers[0], catalogDigest: 'a', loadedCatalogDigest: 'a', slashCommands: [{ name: 'help' }] };
  home.providers = [{ ...provider, checkedAt: new Date().toISOString() }];
  assert.equal(read().commandsPending, false);
  await tick(300_000);
  assert.equal(read().commandsPending, true);
  assert.equal(calls.length, 1);
  calls[0].resolve({ ...provider, checkedAt: new Date().toISOString() });
  await tick(0);
  assert.equal(read().commandsPending, false);
  home.providers = [{ ...provider, catalogDigest: 'b', loadedCatalogDigest: 'b' }];
  await tick(300_001);
  assert.equal(read().commandsPending, false);
  await tick(300_001);
  assert.equal(read().commandsPending, false);
  assert.equal(calls.length, 1);
});

test('complete machine catalogs stop scanning and a complete config wins over a late RPC', async t => {
  const { calls, read, tick, home } = await commandRetries(t);
  const provider = { ...home.providers[0], catalogDigest: 'a' };
  home.providers = [provider];
  read();
  calls[0].resolve({ ...provider, slashCommands: [{ name: 'goal' }] });
  await tick(0);
  assert.deepEqual(read(), { commands: [{ name: 'goal' }], commandsPending: false });
  home.providers = [{ ...provider, catalogDigest: 'b' }];
  assert.deepEqual(read(), { commands: [{ name: 'goal' }], commandsPending: true });
  home.providers = [{ ...home.providers[0], loadedCatalogDigest: 'b', slashCommands: [{ name: 'help' }] }];
  const complete = { commands: [{ name: 'help' }], commandsPending: false };
  assert.deepEqual(read(), complete);
  calls[1].resolve({ ...home.providers[0], slashCommands: [{ name: 'stale' }] });
  await tick(10_000);
  assert.deepEqual(read(), complete);
  assert.equal(calls.length, 2);
});

test('exhausted command scans regain eligibility on read five minutes from the first attempt', async t => {
  const { calls, read, tick } = await commandRetries(t, () => { throw new Error('offline'); });
  read();
  await tick(0);
  await tick(10_000);
  await tick(10_000);
  await tick(279_999);
  assert.equal(read().commandsPending, false);
  assert.equal(calls.length, 3);
  await tick(1);
  assert.equal(calls.length, 3, 'expiry alone does not fetch');
  assert.equal(read().commandsPending, true);
  assert.equal(calls.length, 4);
  await tick(0);
  await tick(10_000);
  await tick(10_000);
  assert.equal(read().commandsPending, false);
  assert.equal(calls.length, 6);
});

test('failed command loads cool down for ten seconds and stop scanning after three attempts', async t => {
  const { calls, read, tick } = await commandRetries(t, () => { throw new Error('offline'); });
  assert.equal(read().commandsPending, true);
  await tick(0);
  for (const count of [1, 2]) {
    await tick(9999);
    assert.equal(read().commandsPending, true);
    assert.equal(calls.length, count);
    await tick(1);
    assert.equal(calls.length, count + 1, 'the watch retries even without new thread events');
  }
  assert.deepEqual(read(), { commands: [], commandsPending: false });
  await tick(60_000);
  assert.equal(read().commandsPending, false);
  assert.equal(calls.length, 3);
});

test('pending command snapshots retry until ready and preserve partial results during cooldown', async t => {
  const pending = { slashCommandsPending: true, slashCommands: [{ name: 'goal' }] };
  const { calls, read, tick } = await commandRetries(t, attempt =>
    attempt === 1 ? pending : { slashCommands: [...pending.slashCommands, { name: 'compact' }] });
  read();
  await tick(0);
  await tick(9999);
  assert.deepEqual(read(), { commands: pending.slashCommands, commandsPending: true });
  assert.equal(calls.length, 1);
  await tick(1);
  assert.deepEqual(read(), { commands: [{ name: 'goal' }, { name: 'compact' }], commandsPending: false });
  await tick(60_000);
  assert.equal(calls.length, 2);
});

test('pending config snapshots respect the retry limit, rescan and disposal', async t => {
  const pending = { cwd: '/tree', slashCommandsPending: true, slashCommands: [] };
  const { calls, read, tick, home, clear } = await commandRetries(t, () => pending, [pending]);
  read();
  await tick(0);
  assert.equal(calls.length, 1);
  for (const count of [2, 3]) {
    home.providers[0] = { ...home.providers[0], workspaceSnapshots: [{ ...pending, checkedAt: String(count) }] };
    read();
    assert.equal(calls.length, count - 1);
    await tick(10_000);
    assert.equal(calls.length, count);
  }
  assert.equal(read().commandsPending, false);
  home.providers[0] = { ...home.providers[0], workspaceRescannedAt: 'rescan' };
  assert.equal(read().commandsPending, false, 'rescan metadata cannot reset an exhausted budget');
  assert.equal(calls.length, 3);
  await tick(280_000);
  assert.equal(read().commandsPending, true);
  await tick(0);
  home.workspaceOnDemand = false;
  await tick(10_000);
  assert.equal(read().commandsPending, false, 'a lost capability cannot leave a permanent spinner');
  assert.equal(calls.length, 4);
  home.workspaceOnDemand = true;
  assert.equal(read().commandsPending, true);
  await tick(0);
  clear();
  await tick(10_000);
  assert.equal(calls.length, 5);
});

test('slash commands follow the selected instance and cwd without leaking other workspaces or app commands', async () => {
  const { projectCommands } = await load('chatProjection');
  const machine = [{ name: 'compact', description: 'Machine' }, { name: 'extra' }, { name: 'model' }];
  const workspace = { cwd: '/work', slashCommandsPending: true, slashCommands: [
    { name: 'goal' }, { name: 'goal', description: 'Set a goal', input: { hint: 'Objective' } },
    { name: 'compact', description: 'Workspace' }, { name: 'COMPACT' }, { name: 'model' },
  ] };
  const provider = { status: 'ready', instanceId: 'second', slashCommands: machine,
    workspaceSnapshots: [{ cwd: '/elsewhere', slashCommands: [{ name: 'other' }] }, workspace] };
  const providers = [{ ...provider, instanceId: 'first', slashCommands: [{ name: 'wrong' }] }, provider];
  assert.deepEqual(projectCommands(providers, 'second', '/work'), {
    commands: [{ name: 'goal', description: 'Set a goal', input: { hint: 'Objective' } }, { name: 'compact', description: 'Workspace' }],
    commandsPending: true,
  });
  assert.deepEqual(projectCommands(providers, 'second', '/new'), { commands: machine.slice(0, 2), commandsPending: false });
  const empty = { commands: [], commandsPending: false };
  assert.deepEqual(projectCommands(providers, 'missing', '/work'), empty);
  for (const status of ['disabled', 'error']) {
    assert.deepEqual(projectCommands([{ ...provider, status }], 'second', '/work'), empty);
  }
  assert.deepEqual(projectCommands([{ ...provider, workspaceSnapshots: [{ cwd: '/work', slashCommands: [] }] }],
    'second', '/work'), empty);
  assert.equal(projectCommands([{ ...provider, catalogDigest: 'next', loadedCatalogDigest: 'old' }],
    'second', '/other').commandsPending, true);
});

test('empty assistant placeholders never split work and the live tail shares one expandable group', async () => {
  const { makeTimelineProjector } = await load('chatProjection');
  const project = makeTimelineProjector();
  const item = (id, type, fields = {}) => ({ id, type, runId: 'run', status: 'completed', ...fields });
  const thought = item('thought', 'reasoning', { title: null, text: 'INTERNAL_REASONING_MUST_NOT_BE_SHOWN' });
  const blank = item('blank', 'assistant_message', { text: '  ', streaming: true, attachments: [] });
  const command = item('command', 'command_execution', { title: 'Command', input: 'node --test fixture.mjs', status: 'running' });
  const file = item('file', 'file_change', { title: 'Preview layout', fileName: 'src/view.ts' });
  const visible = [thought, blank, file, { ...blank, id: 'blank-2' }, command].map(item => ({ item }));
  const live = project(visible, new Map(), [], { id: 'run', status: 'running' });
  assert.equal(live.length, 1, 'one consecutive work sequence has one disclosure, not a disclosure per invisible message');
  assert.deepEqual(live[0].work.map(entry => entry.key), ['thought', 'file', 'command']);
  assert.equal(live[0].streaming, true);
  assert.doesNotMatch(JSON.stringify(live), /INTERNAL_REASONING_MUST_NOT_BE_SHOWN/);
  assert.equal(live[0].activity[0].label, 'Thinking');
  assert.deepEqual(live[0].activity.map(entry => entry.key), ['thought', 'command'], 'show the latest summary and current operation');
  assert.equal(live[0].activity[1].program, 'node', 'reuse the desktop command summary without exposing command arguments');
  assert.strictEqual(project(visible, new Map(), [], { id: 'run', status: 'running' })[0], live[0], 'unchanged progress retains row identity');
  const done = project(visible.map(({ item }) => ({ item: { ...item, status: 'completed' } })));
  assert.equal(done[0].key, live[0].key, 'completion preserves the disclosure and its expansion state');
  assert.equal(done[0].streaming, false);
  assert.equal(done[0].activity, undefined);
  const answer = item('answer', 'assistant_message', { text: 'Visible answer', streaming: false });
  const separated = project([thought, answer, command].map(item => ({ item })));
  assert.deepEqual(separated.map(row => row.kind), ['work', 'assistant', 'work'], 'visible prose remains in chronological order');
});

test('work list labels use the desktop command display while details preserve the full script separately from output', async () => {
  const { makeTimelineProjector } = await load('chatProjection');
  const project = makeTimelineProjector();
  const input = "/bin/zsh -lc 'node check.mjs\n" + 'echo next\n'.repeat(32) + "echo last'";
  const command = { id: 'cmd', type: 'command_execution', runId: 'run', status: 'running', input, output: 'fixture output' };
  const [live] = project([{ item: command }], new Map(), [], { id: 'run', status: 'running' });
  assert.match(live.work[0].summary, /^node check[.]mjs echo next/);
  assert.doesNotMatch(live.work[0].summary, /[\r\n]|fixture output/);
  assert.ok(live.work[0].summary.length <= 200);
  assert.equal(live.work[0].detail, input);
  assert.equal(live.work[0].output, command.output);
  assert.doesNotMatch(JSON.stringify(live.activity), /check[.]mjs|fixture output/);
  const [done] = project([{ item: { ...command, output: 'final output', status: 'completed', exitCode: 0 } }]);
  assert.equal(done.work[0].summary, live.work[0].summary);
  assert.equal(done.work[0].output, 'final output');
  const [empty] = project([{ item: { ...command, input: '' } }]);
  assert.ok(!empty.work[0].summary, 'never substitute command output for a missing command');
  const [inherited] = project([{ item: { ...command, output: undefined, outputOmitted: true },
    sourceThreadId: 'original', sourceItemId: 'source-command' }]);
  assert.deepEqual(inherited.work[0].outputRequest, { threadId: 'original', itemId: 'source-command' });
  assert.equal(live.work[0].outputRequest, undefined, 'inline output is immediately available without an RPC');
});

test('live activity shows public tool status and waiting runs without exposing private reasoning', async () => {
  const { makeTimelineProjector } = await load('chatProjection');
  const project = makeTimelineProjector();
  const run = { id: 'run', status: 'running' };
  const reasoning = { id: 'thought', type: 'reasoning', runId: 'run', status: 'running', title: null, text: '**Planning safe link handling**\nSummary' };
  const rows = project([{ item: reasoning }], new Map(), [], run);
  const activity = rows.at(-1);
  assert.equal(activity.key, 'work:thought');
  assert.equal(activity.streaming, true);
  assert.equal(activity.work[0].kind, 'reasoning');
  assert.equal(activity.work[0].detail, '');
  const updated = project([{ item: { ...reasoning, text: '**Checking source positions**' } }], new Map(), [], run).at(-1);
  assert.equal(updated.key, activity.key);
  assert.strictEqual(updated, activity, 'private reasoning deltas do not trigger native rerenders');
  assert.equal(updated.work[0].detail, '', 'private reasoning deltas never cross the native UI projection');
  assert.doesNotMatch(JSON.stringify(updated), /Checking source positions/);
  const tool = { id: 'cmd', type: 'command_execution', runId: 'run', status: 'running', title: 'Checking links', input: 'fixture' };
  assert.equal(project([{ item: reasoning }, { item: tool }], new Map(), [], run).at(-1).activity.at(-1).label, 'Checking links');
  const completed = project([{ item: { ...reasoning, status: 'completed' } }]);
  assert.equal(completed.some(row => row.key === 'activity:run'), false, 'completion removes live status but preserves history');
  assert.equal(completed[0].work[0].detail, '');
  assert.equal(project([], new Map(), [], run).at(-1).activity[0].label, 'Thinking');
  assert.equal(project([], new Map(), [], { ...run, status: 'starting' }).at(-1).activity[0].label, 'Starting…');
  const waiting = project([], new Map(), [{ key: 'task', title: 'Review child', status: 'running', detail: '' }], { ...run, status: 'waiting' }).at(-1);
  assert.equal(waiting.activity[0].label, 'Waiting for subtask');
  assert.equal(waiting.activity[0].detail, 'Review child');
  const writing = { id: 'answer', runId: 'run', type: 'assistant_message', text: 'Answer', streaming: true, status: 'running' };
  assert.equal(project([{ item: writing }], new Map(), [], run).some(row => row.key === 'activity:run'), false,
    'the writing indicator owns live status while an assistant response is streaming');
  assert.equal(project([{ item: { ...tool, runId: 'old-run' } }], new Map(), [], run).at(-1).activity[0].label, 'Thinking',
    'earlier runs must not supply current activity');
});

test('Markdown host-file links preserve labels, destinations and source positions without allowing executable URLs', async () => {
  const { parseMarkdown } = await load('markdown');
  const links = parseMarkdown('[验收报告](/tmp/report.html) [report.json](./report.json) [源码](src/main.rs#L42) [HAP](/Users/me/build/app.hap) [reference][r]\n\n[r]: /tmp/report.json');
  const spans = links.flatMap(block => block.spans ?? []);
  for (const [text, url] of [['验收报告', '/tmp/report.html'], ['report.json', './report.json'], ['源码', 'src/main.rs#L42'],
    ['HAP', '/Users/me/build/app.hap'], ['reference', '/tmp/report.json']]) assert.equal(spans.find(span => span.text === text)?.url, url);
  for (const source of ['javascript:alert', 'data:text/html,test', 'https://user:password@example.test/x', '//other-host/file.txt']) {
    assert.equal(parseMarkdown(`[blocked](${source})`)[0].spans[0].url, undefined);
  }
});

test('GFM projection preserves inline styles, safe links, list starts, fences, quotes, and table cells as JSON', async () => {
  const { parseMarkdown, makeMarkdownParser } = await load('markdown');
  const ast = JSON.parse(JSON.stringify(parseMarkdown('# Heading\n\n**Bold _nested_** ~~strike~~ `code` [link](https://example.test) [bad](javascript:alert)\n\n```ts\nconst x = 1;\n```\n\n3. first\n4. second\n\n- bullet\n\n> quote\n\n| A | B |\n|---|---|\n| `x` | *y* |\n\n---')));
  assert.deepEqual(ast.map((x) => x.kind), ['heading', 'paragraph', 'code', 'list', 'list', 'quote', 'table', 'rule']);
  assert.equal(ast[0].level, 1);
  assert.ok(ast[1].spans.some((s) => s.text === 'nested' && s.bold && s.italic));
  assert.ok(ast[1].spans.some((s) => s.text === 'strike' && s.strike));
  assert.ok(ast[1].spans.some((s) => s.text === 'code' && s.code));
  assert.equal(ast[1].spans.find((s) => s.text === 'link').url, 'https://example.test/');
  assert.equal(ast[1].spans.find((s) => s.text === 'bad').url, undefined);
  assert.equal(ast[2].language, 'ts');
  assert.equal(ast[2].text, 'const x = 1;');
  const images = parseMarkdown('Before ![plot](/tmp/result.png) after\n\n![remote](https://example.test/image.png)\n\n![reference][img]\n\n[img]: images/plot.png');
  assert.deepEqual(images.filter(node => node.kind === 'image').map(node => [node.text, node.source]),
    [['plot', '/tmp/result.png'], ['remote', 'https://example.test/image.png'], ['reference', 'images/plot.png']]);
  assert.equal(images.filter(node => node.kind === 'paragraph').flatMap(node => node.spans).map(span => span.text).join(''), 'Before  after');
  assert.equal(ast[3].start, 3);
  assert.equal(ast[4].ordered, false);
  assert.equal(ast[6].rows[1].cells[0].spans[0].code, true);
  assert.ok(ast[2].tokens.some((token) => token.kind === 'keyword' && token.text === 'const'));
  assert.ok(ast[2].tokens.some((token) => token.kind === 'number' && token.text === '1'));
  const keys = nodes => nodes.map(node => {
    assert.equal(typeof node.key, 'string');
    assert.ok(node.key.length > 0);
    for (const field of ['blocks', 'items', 'rows', 'cells', 'spans', 'tokens']) if (node[field]) keys(node[field]);
    return node.key;
  });
  const identical = 'Same\n\nSame\n\n> Same\n\n> Same\n\n- Same\n- Same\n\n|Same|Same|\n|---|---|\n|Same|Same|';
  const repeated = makeMarkdownParser()(identical);
  const validate = nodes => {
    const siblings = keys(nodes);
    assert.equal(new Set(siblings).size, siblings.length, 'identical siblings need distinct keys');
    for (const node of nodes) for (const field of ['blocks', 'items', 'rows', 'cells', 'spans', 'tokens']) if (node[field]) validate(node[field]);
  };
  validate(repeated);
  assert.deepEqual(repeated, makeMarkdownParser()(identical), 'fresh parsers assign deterministic keys');
  const streamingKeys = makeMarkdownParser();
  streamingKeys('Same\n\nSame', 'duplicate-tail');
  assert.deepEqual(streamingKeys('Same\n\nSame\n\nSame', 'duplicate-tail'), makeMarkdownParser()('Same\n\nSame\n\nSame'));
  assert.notEqual(makeMarkdownParser()('Old')[0].key, makeMarkdownParser()('New')[0].key, 'equal-length edits invalidate keys');
  const cached = makeMarkdownParser();
  const first = cached('# Retained\n\nStreaming', 'assistant');
  assert.strictEqual(cached('# Retained\n\nStreaming', 'assistant'), first);
  const appended = cached('# Retained\n\nStreaming **bold**', 'assistant');
  assert.strictEqual(appended[0], first[0], 'append retains completed block objects');
  assert.equal(appended[1].spans.at(-1).bold, true);
  const rewritten = cached('# Modified\n\nStreaming **bold**', 'assistant');
  assert.equal(rewritten[0].spans[0].text, 'Modified', 'equal-length replacements invalidate the completed prefix');
  cached('[link][r]\n\nTrailing', 'reference');
  const defined = cached('[link][r]\n\nTrailing\n\n[r]: https://example.test', 'reference');
  assert.equal(defined[0].spans[0].url, 'https://example.test/');
  for (const text of ['Title\n-----', '|A|B|\n|-|-|\n|x|y|', '```ts\nconst a = 1;\n```\n\nTail', '- one\n\n  continuation\n\nLast']) {
    const stream = makeMarkdownParser();
    for (let offset = 1; offset <= text.length; offset++) {
      assert.deepEqual(stream(text.slice(0, offset), 'stream'), makeMarkdownParser()(text.slice(0, offset)), `streaming Markdown must match a full parse at ${offset}`);
    }
  }
});

test('thread search keeps environments distinct even with identical thread and project IDs', async () => {
  const { groupThreads } = await load('chatProjection');
  const row = (environmentId, id, title, at) => ({ environmentId, id, title, at, projectId: 'project',
    projectTitle: 'Workspace', environmentLabel: environmentId, key: `${environmentId}:${id}` });
  const threads = [row('hostA', 't', 'Deploy', 5), row('hostA', 'u', 'Review', 10), row('hostB', 't', 'Deploy', 8)];
  assert.deepEqual(groupThreads(threads, '').map((g) => g.threads.map((t) => t.key)), [['hostA:u', 'hostA:t'], ['hostB:t']]);
  assert.deepEqual(groupThreads(threads, 'workspace deploy').map((g) => g.threads.map((t) => t.key)), [['hostB:t'], ['hostA:t']]);
  assert.deepEqual(groupThreads(threads, 'hostb review'), []);
});

test('OHOS home includes empty projects, groups scratch sessions by host and preserves named membership and search', async () => {
  const { projectShell, groupThreads } = await load('chatProjection');
  const repositoryIdentity = { locator: { source: 'git-remote' } };
  const projects = [{ id: 'repo', title: 'Repo', workspaceRoot: '/repo', repositoryIdentity },
    { id: 'empty', title: 'Empty', workspaceRoot: '/empty' },
    { id: 'old', title: 'Archived repo', workspaceRoot: '/old', archivedAt: { epochMilliseconds: 2 }, repositoryIdentity },
    { id: 'scratch', title: 'Scratch', workspaceRoot: '/scratch', repositoryIdentity }];
  const base = { title: 'Deploy', projectId: 'repo', deletedAt: null, archivedAt: null, latestVisibleMessage: null,
    updatedAt: { epochMilliseconds: 1 }, lineage: {} };
  const group = { name: 'Review', id: 'review' };
  const shell = { projects, threads: [{ ...base, id: 'a' }, { ...base, id: 'b', group },
    { ...base, id: 'c', projectId: 'scratch' }, { ...base, id: 'd', projectId: 'absent' },
    { ...base, id: 'e', projectId: 'old' }, { ...base, id: 'f', projectId: '' }], archivedThreads: [] };
  const project = (id, capabilities) => projectShell(shell, id, id, true, '/scratch', undefined, capabilities);
  const one = project('one', { pullRequests: true, issues: false });
  const two = project('two', { issues: true });
  for (const [snapshot, expected] of [[one, [true, false]], [two, [false, true]], [project('unknown'), [false, false]]]) {
    assert.deepEqual(snapshot.projects.map(p => [!!p.supportsPullRequests, !!p.supportsIssues]),
      [expected, [false, false], [false, false]]);
  }
  const groups = query => groupThreads([...one.threads, ...two.threads], query, [...one.projects, ...two.projects]);
  assert.deepEqual(groups('').map(g => [g.title, g.threads.length]).sort(), [
    ['Archived repo', 1], ['Archived repo', 1], ['Empty', 0], ['Empty', 0],
    ['No project', 1], ['No project', 1], ['No project', 1], ['No project', 1],
    ['Repo', 1], ['Repo', 1], ['Review', 2], ['project.unknown', 1], ['project.unknown', 1],
  ]);
  const byKey = new Map(groups('').map(g => [g.key, g.threads.map(t => t.id)]));
  assert.equal(byKey.size, 13);
  for (const env of ['one', 'two']) {
    for (const [id, thread] of [['old', 'e'], ['absent', 'd'], [null, 'f'], ['scratch', 'c']]) {
      assert.deepEqual(byKey.get(JSON.stringify([env, id])), [thread]);
    }
  }
  assert.deepEqual(groups('archived one').map(g => g.threads.map(t => t.id)), [['e']]);
  assert.deepEqual(groups('review two').map(g => g.threads.map(t => t.id)), [['b']]);
  assert.deepEqual(groupThreads([], '', one.projects).map(g => g.title), ['Repo', 'Empty']);
});

test('OHOS projects with tracked folders expose Git change-request capabilities without a root identity', async () => {
  const { projectShell } = await load('chatProjection');
  const trackedFolders = [{ path: '/workspace/web', name: 'web' }];
  const snapshot = {
    projects: [
      { id: 'root-git', title: 'Root Git', workspaceRoot: '/root-git', repositoryIdentity: { locator: { source: 'git-remote' } } },
      { id: 'multi', title: 'Multi repo', workspaceRoot: '/workspace', repositoryIdentity: null, trackedFolders },
      { id: 'empty-folders', title: 'Empty folders', workspaceRoot: '/empty', repositoryIdentity: null, trackedFolders: [] },
      { id: 'plain', title: 'Plain', workspaceRoot: '/plain', repositoryIdentity: null },
      { id: 'scratch', title: 'Scratch', workspaceRoot: '/scratch', repositoryIdentity: null, trackedFolders },
    ], threads: [], archivedThreads: [],
  };
  const project = (capabilities) => projectShell(snapshot, 'host', 'Host', false, '/scratch', undefined, capabilities).projects;
  const enabled = project({ pullRequests: true, issues: true });
  assert.deepEqual(enabled.map((row) => [row.id, !!row.supportsPullRequests, !!row.supportsIssues]), [
    ['root-git', true, true], ['multi', true, false], ['empty-folders', false, false],
    ['plain', false, false], ['scratch', false, false],
  ]);
  const disabled = project({ pullRequests: false, issues: false });
  assert.deepEqual(disabled.map((row) => [row.id, !!row.supportsPullRequests, !!row.supportsIssues]),
    enabled.map((row) => [row.id, false, false]));
});

test('timeline groups adjacent tool executions, preserves stable keys, and displays streaming Markdown', async () => {
  const { makeTimelineProjector } = await load('chatProjection');
  const date = { epochMilliseconds: 5 };
  const item = (id, type, fields) => ({ id, type, runId: 'run', updatedAt: date, status: 'completed', ...fields });
  const attachment = { id: 'fixture-image', name: 'image.png', type: 'image', mimeType: 'image/png', sizeBytes: 123 };
  const user = item('user', 'user_message', { text: 'Check this', attachments: [attachment] });
  const command = item('command', 'command_execution', { input: 'ls', exitCode: 1 });
  const file = item('file', 'file_change', { fileName: 'notes.md' });
  const assistant = item('assistant', 'assistant_message', { text: '**Result**', streaming: true });
  const fold = makeTimelineProjector();
  const empty = item('empty', 'assistant_message', { text: '', streaming: false });
  const rows = fold([user, command, file, empty, assistant].map((item) => ({ item })));
  assert.deepEqual(rows.map((r) => [r.key, r.kind]), [['user', 'user'], ['work:command', 'work'], ['assistant', 'assistant']]);
  assert.equal(rows[1].work[0].exitCode, 1);
  assert.deepEqual(rows[0].attachments, [attachment], 'image metadata must survive projection for authenticated previews');
  assert.equal(rows[1].work.length, 2);
  assert.equal(rows[2].blocks[0].spans[0].bold, true);
  const next = fold([user, command, file, { ...assistant, streaming: false, text: '**Result:** done' }].map((item) => ({ item })));
  assert.equal(next[2].key, rows[2].key);
  assert.equal(next[2].streaming, false);
  assert.strictEqual(next[0], rows[0]);
  const viewed = item('viewed', 'dynamic_tool', { viewedImagePath: '/tmp/preview.jpeg' });
  const output = item('output', 'dynamic_tool', { output: { content: [{ type: 'image', mimeType: 'image/png', data: 'fixture' }] } });
  const images = makeTimelineProjector()([viewed, output].map(item => ({ item })))[0].work.flatMap(entry => entry.images);
  assert.equal(images[0].source, '/tmp/preview.jpeg');
  assert.equal(images[1].itemId, 'output');
  assert.equal(images[1].index, 0);
  assert.equal(JSON.stringify(images).includes('fixture'), false, 'tool image bytes must stay off the UI bridge');
});


test('published HTML reports stay visible between work, images and assistant messages', async () => {
  const { makeTimelineProjector } = await load('chatProjection');
  const project = makeTimelineProjector();
  const item = (id, type, fields = {}) => ({ id, type, runId: 'run', status: 'completed', ...fields });
  const render = { attachmentId: 'fixture-report-html', title: 'Report', height: 1388, heights: [[375, 1900], [728, 1388]] };
  const report = item('report', 'dynamic_tool', { toolName: 'mcp__t3_code__html_render',
    output: { structuredContent: { htmlRender: render }, content: [] } });
  const before = item('before', 'command_execution', { input: 'node check.mjs' });
  const image = item('image', 'dynamic_tool', { output: { content: [{ type: 'image', mimeType: 'image/png', data: 'fixture' }] } });
  const after = item('after', 'assistant_message', { text: 'The complete report.', streaming: false, attachments: [] });
  const visible = [before, report, image, after].map(item => ({ item }));
  const rows = project(visible);
  assert.deepEqual(rows.map(row => row.kind), ['work', 'html', 'work', 'assistant']);
  assert.deepEqual(rows[1].render, render);
  assert.equal(rows[0].work.some(entry => entry.key === report.id), false, 'reports cannot disappear into a collapsed work log');
  assert.equal(rows[2].work[0].images.length, 1, 'neighboring tool images remain visible');
  assert.equal(rows[3].text, after.text);
  assert.strictEqual(project(visible)[1], rows[1], 'live updates retain report identity and its reader');
  for (const fields of [{ status: 'running' }, { status: 'failed' }, { toolName: 'unrelated_tool' },
    { output: { isError: true, htmlRender: render } }, { output: { htmlRender: { ...render, attachmentId: '' } } }]) {
    assert.equal(project([{ item: { ...report, ...fields } }]).some(row => row.kind === 'html'), false);
  }
  assert.equal(project([{ item: { ...report, toolName: 'execute' } }])[0].kind, 'html', 'code-mode wrapped published reports use the shared decoder');
});

test('HarmonyOS preserves hierarchy, model effort choices and current conversation context', async () => {
  const { projectShell, projectModels, projectContext, projectChildTasks, projectReviewTurnCount, groupThreads } = await load('chatProjection');
  const base = { projectId: 'p', title: 'Main', deletedAt: null, archivedAt: null, updatedAt: { epochMilliseconds: 1 },
    latestVisibleMessage: null, pendingRuntimeRequest: null, status: 'idle', lineage: { rootThreadId: 'main', parentThreadId: null, relationshipToParent: null } };
  const snapshot = { projects: [{ id: 'p', title: 'Project', workspaceRoot: '/mock' }], archivedThreads: [],
    threads: [{ ...base, id: 'main' }, { ...base, id: 'child', title: 'Research', updatedAt: { epochMilliseconds: 3 },
      lineage: { rootThreadId: 'main', parentThreadId: 'main', relationshipToParent: 'subagent' } }] };
  const { threads } = projectShell(snapshot, 'host', 'Host');
  assert.equal(threads[1].parentThreadId, 'main');
  const grouped = groupThreads(threads, '');
  assert.deepEqual(grouped[0].threads.map(t => t.id), ['main']);
  assert.deepEqual(groupThreads(threads, 'research'), [], 'subtasks stay inside the parent, not in home search');
  const [model] = projectModels([{ instanceId: 'codex', driver: 'codex', status: 'ready',
    models: [{ slug: 'mock', name: 'Mock', capabilities: { optionDescriptors: [
      { id: 'thought_level', role: 'reasoning', type: 'select', label: 'Effort', currentValue: 'high',
        options: [{ id: 'high', label: 'High' }, { id: 'xhigh', label: 'Extra high' }, { id: 'max', label: 'Max' }] },
      { id: 'mode', type: 'select', label: 'Mode', role: 'mode', options: [{ id: 'unsafe', label: 'Unsafe' }] }
    ] } }] }]);
  assert.deepEqual(model.reasoning[0].options.map(o => o.id), ['high', 'xhigh', 'max']);
  assert.equal(model.reasoning.length, 1);
  const usage = (usedTokens, updatedAt, providerThreadId = 'active') => ({ providerThreadId, tokenUsage: { usedTokens, maxTokens: 1000000, updatedAt } });
  const projection = { thread: { id: 'main', activeProviderThreadId: 'active', modelSelection: { instanceId: 'codex', model: 'mock' } },
    contextTransfers: [], providerThreads: [{ id: 'active', updatedAt: { epochMilliseconds: 1 }, contextUsage: null }],
    visibleTurnItems: [], providerTurns: [usage(90000, '2026-12-13T00:00:00Z'), usage(109000, '2026-12-13T00:01:00Z'),
      usage(999000, '2026-12-13T00:02:00Z', 'retired')],
    subagents: [{ id: 'task', title: 'Research', prompt: 'Read source', status: 'running', childThreadId: 'child', model: 'mock' }] };
  assert.deepEqual(projectContext(projection), { used: 109000, max: 1000000, percentage: 10.9 });
  const [task] = projectChildTasks(projection, 'host');
  assert.equal(task.thread.id, 'child');
  assert.equal(task.thread.environmentId, 'host');
  assert.equal(task.status, 'running');
  assert.equal(task.title, 'Research');
  assert.equal(projectContext({ ...projection, providerTurns: [] }), undefined);
  const created = epochMilliseconds => ({ epochMilliseconds });
  const ordered = projectChildTasks({ ...projection,
    visibleTurnItems: [{ item: { type: 'subagent', subagentId: 'old', title: 'Old', prompt: '', status: 'running',
      startedAt: created(10), updatedAt: created(900), ordinal: 1 } }],
    subagents: [
      { id: 'old', title: 'Old', prompt: '', status: 'running', startedAt: created(10), updatedAt: created(1000), result: '{raw error}', childThreadId: 'old' },
      { id: 'new', title: 'New', prompt: '', status: 'completed', startedAt: created(20), updatedAt: created(20), childThreadId: 'new' },
    ] }, 'host');
  assert.deepEqual(ordered.map(task => task.key), ['new', 'old'], 'newest creation comes first even if an old task updates later');
  assert.equal(ordered[1].detail, '', 'raw provider result bodies do not crowd the task inspector');
  const checkpointProjection = { runs: [{ id: 'done', ordinal: 4, status: 'completed' }, { id: 'active', ordinal: 5, status: 'running' }],
    checkpoints: [{ runId: 'done', appRunOrdinal: 4, status: 'ready' }, { runId: 'active', appRunOrdinal: 5, status: 'ready' },
      { runId: 'done', appRunOrdinal: 6, status: 'stale' }] };
  assert.equal(projectReviewTurnCount(checkpointProjection), 4, 'review targets the completed checkpoint instead of the active run');
  assert.equal(projectReviewTurnCount({ ...checkpointProjection, checkpoints: [] }), 0);
  assert.equal(projectReviewTurnCount({ runs: [{ id: 'stopped', ordinal: 7, status: 'interrupted' }],
    checkpoints: [{ runId: 'stopped', appRunOrdinal: 7, status: 'missing' }] }), 7, 'stopped non-Git task folders may have repository diffs');
});

test('public tool results and requests stay visible without private data', async () => {
  const { makeTimelineProjector } = await load('chatProjection');
  const project = makeTimelineProjector();
  const items = [
    { toolName: 'mcp__t3_code__send_to_user', output: { sentMessage: '**Ready**' } },
    { toolName: 'demo.chart', output: { t3McpApp: { server: 'demo', tool: 'chart', attachmentId: 'fixture', resourceUri: 'ui://chart' } } },
    { toolName: 'read', input: { path: 'src/view.ts', password: 'PRIVATE' }, output: { reasoning: 'PRIVATE', count: 3 } },
    { type: 'secret_request', secretStatus: 'pending', label: 'Login', fields: [{ value: 'PRIVATE' }] },
    { type: 'feedback_request', feedbackStatus: 'pending', preview: { subject: 'Bug', trace: 'PRIVATE' } },
    { type: 'compaction', summary: 'PRIVATE' }, { type: 'notification', summary: 'Finished', outcome: 'completed' },
  ].map((fields, id) => ({ item: { type: 'dynamic_tool', id: String(id), status: 'completed', ...fields } }));
  const rows = project(items);
  assert.deepEqual(rows.map(r => r.kind), ['assistant','mcpApp','work','notice','notice','notice','notice']);
  assert.equal(rows[0].blocks[0].spans[0].bold, true);
  assert.match(rows[1].text, /demo.*chart/);
  assert.match(rows[2].work[0].detail, /src\/view.ts/);
  assert.match(rows[2].work[0].output, /3/);
  assert.equal(rows[3].status, 'pending');
  assert.equal(rows[4].text, 'Bug');
  assert.equal(rows[6].text, 'Finished');
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});

test('subtask inspector retains the latest child per environment', async () => {
  const { projectChildTasks } = await load('chatProjection');
  const task = { childThreadId: 'a', title: 'Task', model: 'x', status: 'completed' };
  const rows = projectChildTasks({ visibleTurnItems: [], subagents: [
    { ...task, id: 'new', startedAt: { epochMilliseconds: 3 } },
    { ...task, id: 'old', startedAt: { epochMilliseconds: 2 } },
    { ...task, id: 'remote', remoteChild: { environmentId: 'other', threadId: 'a' } },
  ] }, 'local');
  assert.deepEqual(rows.map(r => r.key), ['new', 'remote']);
  assert.equal(rows[0].startedAt, 3);
});

test('unresolved citations are discarded in prose only', async () => {
  const { parseMarkdown } = await load('markdown');
  const [p] = parseMarkdown('One\ue200cite\ue202turn2search5\ue201. Two cite turn928465search0. `cite turn1search2`');
  assert.equal(p.spans.map(s => s.text).join(''), 'One. Two. cite turn1search2');
});

test('tool images preserve viewed files and distinct output indices, including inherited and compacted items', async () => {
  const { makeTimelineProjector } = await load('chatProjection');
  const image = data => ({ type: 'image', mimeType: 'image/png', data });
  const item = { id: 'display', type: 'dynamic_tool', runId: 'run', status: 'completed', viewedImagePath: '/tmp/view.png',
    output: { content: [image('private-bytes'), image('private-bytes'), image('distinct')] }, outputOmitted: true };
  const [row] = makeTimelineProjector()([{ item, sourceThreadId: 'origin', sourceItemId: 'original' }]);
  assert.deepEqual(row.work[0].images.map(i => [i.source, i.threadId, i.itemId, i.index]), [
    ['/tmp/view.png', 'origin', undefined, undefined], [undefined, 'origin', 'original', 0], [undefined, 'origin', 'original', 2],
  ]);
  assert.doesNotMatch(JSON.stringify(row), /private-bytes|distinct/);
  const [compact] = makeTimelineProjector()([{ item: { ...item, viewedImagePath: undefined, output: undefined },
    sourceThreadId: 'origin', sourceItemId: 'original' }]);
  assert.deepEqual(compact.work[0].outputRequest, { threadId: 'origin', itemId: 'original' });
});

test('only the latest non-queued live run is interruptible, with blocking requests taking precedence', async () => {
  const { projectRunState, projectShell } = await load('chatProjection');
  const older = { id: 'old', ordinal: 1, status: 'running' };
  for (const status of ['interrupted', 'failed', 'completed', 'cancelled', 'rolled_back', 'waiting', 'running', 'starting', 'preparing']) {
    const latest = { id: 'new', ordinal: 2, status };
    const state = projectRunState([older, latest, { id: 'next', ordinal: 3, status: 'queued' }]);
    assert.equal(state.active, ['running', 'starting', 'preparing'].includes(status), status);
    assert.equal(state.activity?.id, state.active || status === 'waiting' ? 'new' : undefined);
  }
  assert.equal(projectRunState([{ ...older, completedAt: {} }]).active, false);
  assert.equal(projectRunState([]).active, false);
  const shell = overrides => projectShell({ projects: [], archivedThreads: [], threads: [{ id: 'thread', deletedAt: null,
    latestVisibleMessage: null, updatedAt: { epochMilliseconds: 1 }, lineage: {}, activeRunId: 'old', status: 'running',
    pendingRuntimeRequest: null, ...overrides }] }, 'env', 'test').threads[0].interruptibleRunId;
  assert.equal(shell({}), 'old');
  assert.equal(shell({ pendingRuntimeRequest: { blocking: false } }), 'old');
  for (const fields of [{ pendingRuntimeRequest: {} }, { status: 'interrupted' }, { activeRunId: null }, { latestRunStopRequested: true }]) {
    assert.equal(shell(fields), undefined);
  }
});

test('AC-101 non-image embeds become safe links and preserve image endpoints', async () => {
  const { parseMarkdown } = await load('markdown');
  const blocks = parseMarkdown('![](Makefile) ![Spec](./docs/spec.pdf) ![Clip][ref]\n\n[ref]: https://example.test/audio.MP3?q=1');
  assert.deepEqual(blocks.flatMap(block => block.spans ?? []).filter(span => span.url).map(span => [span.text, span.url]),
    [['Makefile', 'Makefile'], ['Spec', './docs/spec.pdf'], ['Clip', 'https://example.test/audio.MP3?q=1']]);
  for (const source of ['a.heif', './a.svg', 'https://example.test/render', 'data:image/png;base64,YQ==']) {
    assert.equal(parseMarkdown('![](' + source + ')')[0]?.kind, 'image');
  }
  const local = parseMarkdown('[source](file:///Users/me/repo/src/a.ts) ![](file:///tmp/Makefile) ![Spec](file:///tmp/spec.pdf)');
  assert.deepEqual(local.flatMap(block => block.spans ?? []).filter(span => span.url).map(span => [span.text, span.url]),
    [['source', 'file:///Users/me/repo/src/a.ts'], ['Makefile', 'file:///tmp/Makefile'], ['Spec', 'file:///tmp/spec.pdf']]);
  const [shot] = parseMarkdown('![shot](file:///tmp/shot.png)');
  assert.equal(shot.kind, 'image');
  assert.equal(shot.source, 'file:///tmp/shot.png');
  for (const source of ['file://other-host/tmp/a.png', 'file:///tmp/a%00.png', 'file://user:pass@other-host/a.png',
    'javascript:alert', 'https://user:password@example.test/a.wav']) {
    assert.doesNotMatch(JSON.stringify(parseMarkdown('[unsafe](' + source + ')')), /"url"|"source"/);
    assert.doesNotMatch(JSON.stringify(parseMarkdown('![unsafe](' + source + ')')), /"url"|"source"/);
  }
});

test('AC-108 only visible live children of the waiting run own its activity', async () => {
  const { makeTimelineProjector } = await load('chatProjection');
  const project = makeTimelineProjector();
  const active = { id: 'r', status: 'waiting' };
  const child = { id: 'row', runId: 'r', type: 'subagent', subagentId: 'c' };
  const show = (item, status) => project([{ item }], new Map(), [{ key: 'c', title: 'Review', status }], active);
  for (const status of ['running', 'pending', 'queued']) assert.deepEqual(show(child, status).map(row => row.kind), ['task']);
  assert.equal(show(child, 'completed').at(-1).activity[0].label, 'Waiting');
  assert.ok(show({ ...child, runId: 'old' }, 'running').at(-1).activity);
  assert.equal(project([], new Map(), [], active)[0].activity[0].label, 'Waiting');
});

test('AC-103 answered questions retain order, selected labels, custom and blank answers', async () => {
  const { projectRequests, makeTimelineProjector } = await load('chatProjection');
  const questions = ['one', 'blank', 'many', 'custom'].map(id => ({ id, header: id, question: 'Q: ' + id,
    options: [{ value: 'yes', label: 'Yes' }], required: false }));
  const item = { id: 'q', type: 'user_input_request', requestId: 'req', questions, questionAnswer: {
    answers: { one: 'yes', many: ['yes', 'Other'], custom: 'user text' }, attachmentsByQuestionId: {} } };
  const projection = { runtimeRequests: [{ id: 'req', kind: 'user_input', status: 'resolved' }], turnItems: [item], visibleTurnItems: [{ item }] };
  const req = projectRequests(projection).get('req');
  assert.equal(req.pending, false);
  assert.deepEqual(req.resolvedAnswers.map(row => [row.id, row.question, row.answer]), [
    ['one', 'Q: one', 'Yes'], ['blank', 'Q: blank', ''], ['many', 'Q: many', 'Yes, Other'], ['custom', 'Q: custom', 'user text']]);
  assert.equal(makeTimelineProjector()(projection.visibleTurnItems, new Map([['req', req]]))[0].action, req);
  item.questionAnswer = undefined;
  projection.runtimeRequests[0].answers = { one: 'yes' };
  assert.equal(projectRequests(projection).get('req').resolvedAnswers[0].answer, 'Yes');
  projection.runtimeRequests[0].status = 'cancelled';
  projection.runtimeRequests[0].answers = undefined;
  assert.ok(projectRequests(projection).get('req').resolvedAnswers.every(row => row.answer === ''));
});

test('AC-102 server queue positions supersede creation order', async () => {
  const { projectQueue } = await load('chatProjection');
  const runs = ['a', 'b', 'c'].map((id, ordinal) => ({ id, userMessageId: id, ordinal, queuePosition: 3 - ordinal,
    status: id === 'c' ? 'running' : 'queued' }));
  assert.deepEqual(projectQueue({ runs, messages: runs.map(({ id }) => ({ id, text: id })) }).map(q => q.id), ['b', 'a']);
  assert.deepEqual(projectQueue({ runs, messages: [{ id: 'a', notification: {} }, { id: 'b', delegatedCompletion: {} }] }), []);
});

test('AC-109 group membership is gated per environment and settled-only groups are not offered', async () => {
  const { projectShell, groupThreads } = await load('chatProjection');
  const { listedActiveThreadGroups, threadGroupEditTargets, normalizeThreadGroupName, toggleCollapsedThreadGroup } =
    await import('../../entry/src/main/ets/bridge/ThreadGroups.ts');
  const group = { id: 'g', name: 'Review' };
  const shell = { projects: [], archivedThreads: [], threads: [{ id: 't', projectId: 'p', title: 'One', group, deletedAt: null,
    archivedAt: null, latestVisibleMessage: null, updatedAt: { epochMilliseconds: 1 }, lineage: {}, settledOverride: 'settled' }] };
  const hidden = projectShell(shell, 'off', 'Off').threads[0];
  const first = projectShell(shell, 'one', 'One', true).threads[0];
  assert.equal(hidden.group, undefined); assert.deepEqual(first.group, group); assert.equal(first.settled, true);
  const second = { ...first, key: 'second', environmentId: 'two', projectId: 'q', at: 2, settled: false };
  const rows = [{ ...hidden, at: 10 }, first, second, { ...second, key: 'child', relationship: 'subagent' },
    { ...second, key: 'archived', archived: true }];
  assert.deepEqual(groupThreads(rows.slice(0, 4), '').map(g => g.threads.map(t => t.key)), [['second', first.key], [hidden.key]]);
  assert.deepEqual(listedActiveThreadGroups(rows), [group]);
  assert.deepEqual(listedActiveThreadGroups(rows.filter(row => row.key !== 'second')), []);
  assert.deepEqual(threadGroupEditTargets(rows, 'g'), [first, second]);
  assert.equal(normalizeThreadGroupName('  A\nB '), 'A B');
  assert.equal(normalizeThreadGroupName('\x00\t '), undefined);
  assert.equal(normalizeThreadGroupName('x'.repeat(100)).length, 80);
  const collapsed = toggleCollapsedThreadGroup(Array.from({ length: 200 }, (_, i) => String(i)), 'g');
  assert.equal(collapsed.length, 200); assert.ok(collapsed.includes('g')); assert.ok(!collapsed.includes('0'));
  assert.ok(!toggleCollapsedThreadGroup(collapsed, 'g').includes('g'));
});

test('AC-103 compact answered turn items remain readable without a runtime request row', async () => {
  const { projectRequests, makeTimelineProjector } = await load('chatProjection');
  const item = { id: 'q', type: 'user_input_request', requestId: 'req', status: 'completed',
    questions: [{ id: 'one', question: 'Q', header: 'Prompt', options: [] }],
    questionAnswer: { answers: { one: 'A' }, attachmentsByQuestionId: {} } };
  const data = { turnItems: [], visibleTurnItems: [{ item }], runtimeRequests: [] };
  assert.equal(makeTimelineProjector()(data.visibleTurnItems, projectRequests(data))[0]?.action?.resolvedAnswers[0].answer, 'A');
});

test('OHOS thinking selects and scratch projects respect provider and host metadata', async () => {
  const { projectModels, projectShell } = await load('chatProjection');
  const optionDescriptors = ['thinking', 'thinkingLevel', 'reasoningEffort', 'speed'].map(id =>
    ({ id, type: 'select', label: id, options: [{ id: 'auto', label: 'Auto' }] }));
  const [model] = projectModels([{ models: [{ capabilities: { optionDescriptors } }] }]);
  assert.deepEqual(model.reasoning.map(o => o.id), ['thinking', 'thinkingLevel', 'reasoningEffort']);
  const snapshot = { projects: [{ id: 's', workspaceRoot: '/scratch/' }, { id: 'p', workspaceRoot: '/other' }], threads: [], archivedThreads: [] };
  assert.deepEqual(projectShell(snapshot, 'host', 'Host', false, '/scratch').projects.map(p => !!p.isScratch), [true, false]);
});

test('worktree origin follows project overrides, then the environment, then the server default', async () => {
  const { projectShell, DEFAULT_SERVER_SETTINGS } = await load('chatProjection');
  const snapshot = { projects: ['local', 'remote', 'inherited'].map(id => ({ id, workspaceRoot: '/' + id })), threads: [], archivedThreads: [] };
  const flags = settings => projectShell(snapshot, 'host', 'Host', false, undefined,
    settings && { ...DEFAULT_SERVER_SETTINGS, ...settings }).projects.map(p => p.startFromOrigin);
  const projectSettingsOverrides = { local: { newWorktreesStartFromOrigin: false }, remote: { newWorktreesStartFromOrigin: true } };
  assert.deepEqual(flags({ newWorktreesStartFromOrigin: false, projectSettingsOverrides }), [false, true, false]);
  assert.deepEqual(flags({ newWorktreesStartFromOrigin: true, projectSettingsOverrides }), [false, true, true]);
  assert.deepEqual(flags(undefined), [true, true, true]);
});

test('project runtime mode follows project overrides and defaults to full access', async () => {
  const { projectShell, DEFAULT_SERVER_SETTINGS } = await load('chatProjection');
  const snapshot = { projects: [{ id: 'local', workspaceRoot: '/local' }, { id: 'remote', workspaceRoot: '/remote' }],
    threads: [], archivedThreads: [] };
  const modes = settings => projectShell(snapshot, 'host', 'Host', false, undefined,
    settings && { ...DEFAULT_SERVER_SETTINGS, ...settings }).projects.map(project => project.runtimeMode);
  assert.deepEqual(modes(undefined), ['full-access', 'full-access']);
  assert.deepEqual(modes({ defaultRuntimeMode: 'approval-required', projectSettingsOverrides: {
    remote: { defaultRuntimeMode: 'auto-accept-edits' },
  } }), ['approval-required', 'auto-accept-edits']);
});

test('boolean thinking retains false and excludes unrelated switches and mode controls', async () => {
  const { projectModels } = await load('chatProjection');
  const optionDescriptors = [{ type: 'boolean', id: 'thinking', label: 'Thinking', currentValue: false },
    { type: 'boolean', id: 'speed' }, { type: 'boolean', id: 'thinking', role: 'mode' }];
  const [model] = projectModels([{ models: [{ capabilities: { optionDescriptors } }] }]);
  assert.equal(model.reasoning.length, 1);
  assert.equal(model.reasoning[0].type, 'boolean');
  assert.equal(model.reasoning[0].currentValue, false);
});

test('guest attribution survives image cleanup and invalidates cached authors with identical text', async () => {
  const project = (await load('chatProjection')).makeTimelineProjector();
  const item = { type: 'user_message', id: 'u', text: 'hello', attachments: [{ id: 'a', type: 'image' }] };
  const guest = name => project([{ item: { ...item, text: 'stored attribution', context: { guest: {
    name, text: '![image.png](t3-context://v1/image/img) hello' } } } }])[0];
  const owner = project([{ item }])[0];
  const first = guest('Alice');
  assert.equal(first.text, 'hello');
  assert.equal(first.attribution, 'guest');
  assert.equal(first.guestName, 'Alice');
  assert.notEqual(first.revision, owner.revision);
  assert.equal(guest('Bob').guestName, 'Bob');
  assert.equal(project([{ item }])[0].guestName, undefined);
});

test('OHOS image messages hide markup without losing file labels or assistant prose', async () => {
  const { makeTimelineProjector } = await load('chatProjection');
  const ref = '![image.png](t3-context://v1/image/img)';
  const item = { type: 'user_message', id: 'image', text: ref, attachments: [{ id: 'a', type: 'image' }] };
  const rows = makeTimelineProjector()([{ item }, { item: { ...item, id: 'mixed', text: ref + '\nSee [file.ts](t3-context://v1/file/f)' } },
    { item: { ...item, id: 'assistant', type: 'assistant_message' } }]);
  assert.deepEqual(rows.map(row => row.text), ['', 'See file.ts', ref]);
  assert.equal(rows[0].attachments[0].id, 'a');
});
