import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_LOCALES, nativeResourceName } from '../scripts/sync-i18n.ts';
import { formatTurnCompletedAt, formatTurnDuration, formatTurnStart } from '../../entry/src/main/ets/features/thread/turnMetadata.ts';

const require = createRequire(new URL('../../../../scripts/package.json', import.meta.url));
const { build } = require('esbuild');
const { outputFiles } = await build({
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)), entryPoints: ['./src/chatProjection.ts'],
  bundle: true, format: 'esm', platform: 'browser', conditions: ['worker'], write: false,
  nodePaths: [fileURLToPath(new URL('../../../../packages/client-runtime/node_modules', import.meta.url))],
});
const { makeTimelineProjector, projectRunState } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
);

const at = epochMilliseconds => ({ epochMilliseconds });
const message = (id, runId, type = 'assistant_message') =>
  ({ item: { id, runId, type, text: id, attachments: [], streaming: false, status: 'completed' } });
const timing = row => Object.fromEntries(Object.entries(row).filter(([key]) => key.startsWith('turn')));

test('first and last visible rows own the timing, including folded work and interleaved runs', () => {
  const rows = makeTimelineProjector()([
    message('prompt', 'a', 'user_message'),
    { item: { id: 'cmd', runId: 'a', type: 'command_execution', input: 'fixture', status: 'completed' } },
    { item: { id: 'reason', runId: 'a', type: 'reasoning', status: 'completed' } },
    message('single', 'b'), message('answer', 'a'),
    { item: { ...message('blank', 'a').item, text: ' ' } },
    message('history', null), message('no-run'), message('unknown', 'missing'),
  ], new Map(), [], undefined, [
    { id: 'a', requestedAt: at(10), startedAt: at(20), workStartedAt: at(30), completedAt: at(95) },
    { id: 'b', requestedAt: at(50), startedAt: null, completedAt: at(49) },
  ]);
  assert.equal(rows[1].work.length, 2);
  assert.deepEqual(rows.map(timing), [
    { turnStartedAt: 30 }, {}, { turnStartedAt: 50, turnCompletedAt: 49, turnDurationMs: 0 },
    { turnCompletedAt: 95, turnDurationMs: 65 }, {}, {}, {},
  ]);
});

test('closing a run changes only its tail revision and reuses Markdown and unaffected rows', () => {
  const project = makeTimelineProjector();
  const visible = [message('user', 'r', 'user_message'), message('body', 'r'), message('answer', 'r'), message('history')];
  const run = { id: 'r', requestedAt: at(100), startedAt: at(110), completedAt: null };
  const initial = project(visible, new Map(), [], undefined, [run]);
  assert.deepEqual(initial.map(timing), [{ turnStartedAt: 110 }, {}, {}, {}]);
  const done = { ...run, completedAt: at(235) };
  const complete = project(visible, new Map(), [], undefined, [done]);
  assert.deepEqual(complete.filter((row, i) => row.revision !== initial[i].revision).map(row => row.key), ['answer']);
  assert.deepEqual(timing(complete[2]), { turnCompletedAt: 235, turnDurationMs: 125 });
  assert.strictEqual(complete[2].blocks, initial[2].blocks);
  assert.deepEqual(timing(initial[2]), {});
  for (const i of [0, 1, 3]) assert.strictEqual(complete[i], initial[i]);
  const replayed = project(visible, new Map(), [], undefined, [{ ...done }]);
  replayed.forEach((row, i) => assert.strictEqual(row, complete[i]));
  const moved = project([message('earlier', 'r'), ...visible, message('later', 'r')], new Map(), [], undefined, [done]);
  assert.deepEqual(moved.map(timing), [{ turnStartedAt: 110 }, {}, {}, {}, {}, { turnCompletedAt: 235, turnDurationMs: 125 }]);
  assert.notEqual(moved[1].revision, complete[0].revision);
  assert.notEqual(moved[3].revision, complete[2].revision);
  assert.strictEqual(moved[2], complete[1]);
});

test('unchanged work output and message content are not serialized again for timing updates', t => {
  const project = makeTimelineProjector();
  const marker = 'historical-content-marker';
  const visible = [
    message(marker, 'r'),
    { item: { id: 'work', type: 'command_execution', runId: 'r', input: 'fixture', output: marker, status: 'completed' } },
  ];
  const run = { id: 'r', startedAt: at(50) };
  const initial = project(visible, new Map(), [], undefined, [run]);
  const stringify = JSON.stringify;
  const serialized = [];
  t.mock.method(JSON, 'stringify', (...args) => {
    const result = stringify(...args);
    if (result?.includes(marker)) serialized.push(result);
    return result;
  });
  const next = project(structuredClone(visible), new Map(), [], undefined, [{ ...run, completedAt: at(100) }]);
  assert.equal(serialized.length, 0);
  assert.strictEqual(next[0], initial[0]);
  assert.strictEqual(next[1].work, initial[1].work);
  assert.equal(next[1].turnDurationMs, 50);
});

test('live duration follows the current run only, never another incomplete or queued run', () => {
  const project = makeTimelineProjector();
  const old = { id: 'old', ordinal: 1, status: 'interrupted', startedAt: at(100) };
  const current = { id: 'live', ordinal: 2, status: 'running', startedAt: at(500), completedAt: null };
  const queued = { id: 'next', ordinal: 3, status: 'queued', requestedAt: at(700) };
  const visible = [message('old', old.id), message('question', current.id, 'user_message')];
  const render = run => {
    const runs = [old, run, queued];
    return project(visible, new Map(), [], projectRunState(runs).activity, runs);
  };
  const live = render(current);
  assert.deepEqual(live.map(timing), [{ turnStartedAt: 100 }, { turnStartedAt: 500 }, { turnRunningSince: 500 }]);
  assert.equal(live[2].key, 'activity:live');
  const work = render({ ...current, workStartedAt: at(600) });
  assert.equal(work[2].turnRunningSince, 600);
  assert.notEqual(work[2].revision, live[2].revision);
  assert.strictEqual(work[0], live[0]);
  assert.deepEqual(render({ ...current, startedAt: null }).map(timing), [{ turnStartedAt: 100 }, {}, {}]);
  const waiting = { ...current, status: 'waiting' };
  assert.equal(projectRunState([waiting]).active, false, 'a waiting run cannot be interrupted');
  assert.deepEqual(render(waiting).map(timing), [{ turnStartedAt: 100 }, { turnStartedAt: 500 }, { turnRunningSince: 500 }]);
  const done = render({ ...current, status: 'completed', completedAt: at(900) });
  assert.deepEqual(done.map(timing), [{ turnStartedAt: 100 }, { turnStartedAt: 500, turnCompletedAt: 900, turnDurationMs: 400 }]);
});

test('work and action rows keep their own run; missing times and standalone requests are not inferred', () => {
  const pending = { id: 'extra', kind: 'approval', pending: true };
  const action = { id: 'request', kind: 'approval', pending: false };
  const rows = makeTimelineProjector()([
    { item: { id: 'tool', type: 'command_execution', runId: 'a', status: 'completed', input: 'fixture' } },
    message('prompt', 'b'), { item: { id: 'card', type: 'approval_request', runId: 'b', requestId: action.id } },
    message('missing', 'c'),
  ], new Map([[action.id, action], [pending.id, pending]]), [], undefined, [
    { id: 'a', startedAt: at(0), completedAt: at(50) }, { id: 'b', startedAt: at(100), completedAt: at(200) },
    { id: 'c', completedAt: at(300) },
  ]);
  assert.deepEqual(rows.map(timing), [{ turnStartedAt: 0, turnCompletedAt: 50, turnDurationMs: 50 },
    { turnStartedAt: 100 }, { turnCompletedAt: 200, turnDurationMs: 100 }, {}, {}]);
});

test('localized start time and compact elapsed durations respect unit boundaries', t => {
  const start = new Date(2026, 11, 15, 14, 32, 59);
  t.mock.timers.enable({ apis: ['Date'], now: start.getTime() + 1000 });
  const prior = new Date(2026, 11, 14, 23, 59);
  for (const locale of ['en-US', 'zh-CN']) {
    assert.equal(formatTurnStart(start.getTime(), locale),
      start.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }));
    assert.equal(formatTurnStart(prior.getTime(), locale),
      prior.toLocaleString(locale, { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }));
  }
  assert.match(formatTurnDuration(125_000, 'zh-CN'), /^2分(?:钟)?5秒$/);
  assert.match(formatTurnDuration(3_720_000, 'zh-CN'), /^1(?:小)?时2分(?:钟)?$/);
  for (const [ms, expected] of [[-1000, '0s'], [59_999, '59s'], [60_000, '1m 0s'], [83_000, '1m 23s'],
    [59 * 60_000, '59m 0s'], [3_599_999, '59m 59s'], [3_600_000, '1h 0m'], [3_779_999, '1h 2m']]) {
    assert.equal(formatTurnDuration(ms, 'en-US'), expected);
  }
});

test('completed turn time uses the device-local fixed timestamp format', () => {
  const completedAt = new Date(2026, 11, 16, 14, 3, 27).getTime();
  assert.equal(formatTurnCompletedAt(completedAt), '12-16 14:03:27');
});

test('turn labels survive native resource generation in every supported locale', () => {
  const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
  const messages = read('../scripts/native-messages.json');
  const labels = { 'Duration: %1$s': '用时 %1$s', 'Running for %1$s': '已运行 %1$s' };
  for (const [locale, directory] of Object.entries(DEFAULT_LOCALES)) {
    const strings = read('../../entry/src/main/resources/' + directory + '/element/string.json').string;
    for (const [key, zh] of Object.entries(labels)) {
      const value = strings.find(row => row.name === nativeResourceName(key))?.value;
      assert.equal(value, locale === 'en' ? key : messages[locale][key], locale);
      assert.deepEqual(value?.match(/%\d+\$s/g), ['%1$s'], locale);
      if (locale !== 'en') assert.notEqual(value, key, locale);
      if (locale === 'zh') assert.equal(value, zh);
    }
  }
});
