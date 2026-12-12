import assert from 'node:assert/strict';
import { readFile, mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const base = new URL('../../entry/src/main/', import.meta.url);
const file = (name) => readFile(new URL(name, base), 'utf8');

test('native i18n excludes return-only locale codes but keeps explicit text calls with the same literal', async () => {
  const { nativeResourceName, syncI18n } = await import('../scripts/sync-i18n.ts');
  const nativeDir = await mkdtemp(join(tmpdir(), 'ohos-i18n-source-'));
  const output = await mkdtemp(join(tmpdir(), 'ohos-i18n-output-'));
  const extract = async code => {
    await writeFile(join(nativeDir, 'Sample.ets'), code);
    await syncI18n({ nativeDir, output, locales: { en: 'base' } });
    const { string } = JSON.parse(await readFile(join(output, 'base/element/string.json'), 'utf8'));
    return string.filter(item => item.name === nativeResourceName('en-US')).map(item => item.value);
  };
  assert.deepEqual(await extract("return 'en-US';"), []);
  assert.deepEqual(await extract("return 'en-US'; i18n.text('en-US'); i18n.text('en-US');"), ['en-US']);
});

test('i18n preserves reordered placeholders, plural branches, and locale fallback without erasing native strings', async () => {
  const { compileCatalogMessage, syncI18n } = await import('../scripts/sync-i18n.ts');
  assert.equal(compileCatalogMessage(['Hello ', ['name']], ['name']), 'Hello %1$s');
  assert.equal(compileCatalogMessage([['last'], ', ', ['first']], ['first', 'last']), '%2$s, %1$s');
  assert.equal(compileCatalogMessage([['count', 'plural', { one: [['count'], ' file'], other: [['count'], ' files'] }]], ['count']),
    '{count, plural, one {%1$s file} other {%1$s files}}');
  const output = await mkdtemp(join(tmpdir(), 'ohos-phase5-i18n-'));
  await syncI18n({ output, locales: { en: 'base', zh: 'zh_CN' } });
  const en = JSON.parse(await readFile(join(output, 'base/element/string.json'), 'utf8'));
  const zh = JSON.parse(await readFile(join(output, 'zh_CN/element/string.json'), 'utf8'));
  const names = en.string.map((x) => x.name);
  assert.ok(en.string.length < 1000, 'only the native client catalog should be shipped');
  assert.equal(names.length, new Set(names).size);
  assert.deepEqual(names.filter((x) => /^(mobile|ohos)_/.test(x)), zh.string.map((x) => x.name).filter((x) => /^(mobile|ohos)_/.test(x)));
  assert.ok(en.string.some((x) => x.name === 'mobile_5c9546c1890c92e4' && x.value === 'Settings'));
  assert.ok(zh.string.some((x) => x.name === 'mobile_5c9546c1890c92e4' && x.value !== 'Settings'));
  const before = await readFile(join(output, 'base/element/string.json'), 'utf8');
  await syncI18n({ output, locales: { en: 'base', zh: 'zh_CN' } });
  assert.equal(await readFile(join(output, 'base/element/string.json'), 'utf8'), before);
});

test('one root owns safe area and keyboard padding while the background is noninteractive', async () => {
  const index = await file('ets/pages/Index.ets');
  assert.match(index, /HitTestMode\.None/);
  assert.match(index, /KeyboardAvoidMode\.NONE/);
  assert.match(index, /\.padding\(\{\s*top: this\.insets\.top/);
  assert.match(index, /bottom: this\.insets\.bottom/);
  assert.match(await file('ets/wiring/AvoidAreaManager.ets'), /off\('avoidAreaChange',/);
});

test('settings is routed, reactive preferences persist, native kits are disposed by their UI owner', async () => {
  const index = await file('ets/pages/Index.ets');
  assert.match(index, /name === SETTINGS/);
  assert.match(index, /SettingsPage\(/);
  const settings = await file('ets/features/settings/SettingsPage.ets');
  assert.match(settings, /setMode\(/);
  assert.match(settings, /setLanguage\(/);
  assert.match(settings, /diagnostics\(/);
  assert.match(settings, /environments\(/);
  const composer = await file('ets/features/composer/ComposerView.ets');
  assert.match(composer, /aboutToDisappear\(\)[\s\S]*?this\.dictation\.dispose\(/);
  const detail = await file('ets/features/thread/ThreadDetailPage.ets');
  assert.match(detail, /aboutToDisappear\(\)[\s\S]*?this\.sharing\.dispose\(/);
  const profile = JSON.parse((await readFile(new URL('../../build-profile.json5', import.meta.url), 'utf8')).replace(/\/\/[^\n]*/g, ''));
  assert.deepEqual(profile.app.products.map((x) => x.name), ['default', 'preview', 'release']);
  const targets = new Set(profile.app.products.map((x) => x.targetSdkVersion));
  assert.equal(targets.size, 1, 'all products share one target SDK');
  assert.ok(profile.app.products.every((x) => x.compatibleSdkVersion === x.targetSdkVersion));
  assert.ok(profile.app.products.every((x) => x.compileSdkVersion === undefined || x.compileSdkVersion === x.targetSdkVersion));
});

test('catalog fixtures retain manual strings, fallback, compiled selectors, and cross-locale plurals', async () => {
  const { compileCatalogMessage, nativeResourceName, syncI18n } = await import('../scripts/sync-i18n.ts');
  const source = await mkdtemp(join(tmpdir(), 'ohos-catalog-fixture-'));
  const output = await mkdtemp(join(tmpdir(), 'ohos-resource-fixture-'));
  const english = {
    missing: 'Fallback from English',
    union: [['count'], ' machines need attention'],
    surround: [['count', 'plural', { one: [['count'], ' file'], other: [['count'], ' files'] }], ' via ', ['product']],
    exact: [['count', 'plural', { '=0': 'None', one: 'One', other: [['count'], ' items'] }]],
    compiled: { t: 'Select', i: 1, d: { b: { singular: 'One tab', other: [{ i: 2, v: 'v' }, ' tabs'] } } },
    openFirst: 'Open', openLast: 'Open',
  };
  const polish = { union: [['count', 'plural', { one: [['count'], ' maszyna'], few: [['count'], ' maszyny'], other: [['count'], ' maszyn'] }]] };
  await Promise.all(Object.entries({ en: english, zh: { openFirst: '未关闭', openLast: '打开' }, pl: polish })
    .map(([locale, values]) => writeFile(join(source, `${locale}.json`), JSON.stringify(values))));
  await mkdir(join(output, 'base/element'), { recursive: true });
  await writeFile(join(output, 'base/element/string.json'), JSON.stringify({ string: [{ name: 'manual_fixture', value: 'keep me' }] }));
  await syncI18n({ source, output, keys: Object.keys(english), locales: { en: 'base', zh: 'zh_CN', pl: 'pl' } });
  const englishStrings = JSON.parse(await readFile(join(output, 'base/element/string.json'), 'utf8')).string;
  const chineseStrings = JSON.parse(await readFile(join(output, 'zh_CN/element/string.json'), 'utf8')).string;
  const englishPlurals = JSON.parse(await readFile(join(output, 'base/element/plural.json'), 'utf8')).plural;
  assert.equal(englishStrings.find(entry => entry.name === 'manual_fixture').value, 'keep me');
  assert.equal(chineseStrings.find(entry => entry.name === 'mobile_missing').value, 'Fallback from English');
  assert.equal(chineseStrings.find(entry => entry.name === nativeResourceName('Open')).value, '未关闭');
  assert.match(englishStrings.find(entry => entry.name === 'mobile_compiled').value, /other \{%2\$s tabs\}/);
  assert.match(englishStrings.find(entry => entry.name === 'mobile_exact').value, /=0 \{None\}/);
  assert.equal(englishPlurals.some(entry => entry.name === 'mobile_exact'), false);
  assert.equal(englishPlurals.find(entry => entry.name === 'mobile_surround').value.find(entry => entry.quantity === 'one').value,
    '%1$s file via %2$s');
  assert.equal(englishPlurals.find(entry => entry.name === 'mobile_union').value[0].quantity, 'other');
  assert.throws(() => compileCatalogMessage({ t: 'Plural', i: 1, d: { b: { one: 'One' } } }), /Missing other/);
  assert.throws(() => compileCatalogMessage({ unexpected: 'value' }), /Unsupported catalog message/);
});
