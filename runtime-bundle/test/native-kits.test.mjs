import assert from "node:assert/strict";
import { test } from "node:test";
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from "node:vm";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { BufferedCacheStorage } from '../src/bufferedCache.ts';
const require = createRequire(import.meta.url);
import * as esbuild from "../../../../node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild/lib/main.js";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const etsRoot = resolve(projectRoot, "apps/ohos/entry/src/main/ets");

async function loadNativeModule(entry, mocks, model = false) {
  mocks = { url: { URL: { parseURL: value => new URL(value) } }, systemShare: {}, fileUri: {}, picker: {}, photoAccessHelper: {}, abilityAccessCtrl: {}, audio: {}, speechRecognizer: {},
    pasteboard: {}, i18n: {}, worker: {}, fileIo: {}, AppStorageV2: { connect: () => undefined }, ...mocks };
  const result = await esbuild.build({
    absWorkingDir: projectRoot,
    entryPoints: [resolve(etsRoot, entry)],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    loader: { ".ets": "ts" },
    tsconfigRaw: { compilerOptions: { experimentalDecorators: true } },
    resolveExtensions: [".ets", ".ts", ".js", ".mjs"],
    plugins: [{
      name: "native-kit-mocks",
      setup(build) {
        if (model) build.onLoad({ filter: /\.ets$/ }, args => {
          let source = readFileSync(args.path, 'utf8');
          if (!/\bstruct\s/.test(source)) return;
          const keepImageBuilder = mocks.Image && args.path.endsWith('/ImageGallery.ets');
          source = source.split(keepImageBuilder ? /\n  build\(\)/ : /\n  (?:@Builder|build\(\))/)[0] + '\n}';
          source = source.replace(/(^|\n)([ \t]*)@\w+(?:\([^()\n]*\))?[ \t]*/g, '$1$2')
            .replace(/(?:export\s+)?struct\s+(\w+)/, 'export class $1');
          return { contents: source, loader: 'ts' };
        });
        build.onResolve({ filter: /^@(kit\.|ohos\.)/ }, args => ({ path: args.path, namespace: "native-kit" }));
        build.onLoad({ filter: /.*/, namespace: "native-kit" }, args => {
          const exports = Object.keys(mocks).map(name => `export const ${name} = globalThis.__nativeMocks.${name};`).join("\n");
          return { contents: `${exports}\nexport default globalThis.__nativeMocks.preferences;`, loader: "js" };
        });
      },
    }],
  });
  const module = { exports: {} };
  runInNewContext(result.outputFiles[0].text, {
    module,
    exports: module.exports,
    require,
    __nativeMocks: mocks,
    NavPathStack: mocks.NavPathStack,
    ListScroller: mocks.ListScroller ?? class { closeAllSwipeActions() {} },
    Scroller: mocks.Scroller,
    Image: mocks.Image,
    ImageFit: { Contain: 'contain' },
    Button: mocks.Button,
    ForEach: (items, render) => items.forEach(render),
    ScrollAlign: mocks.ScrollAlign ?? { END: 'end', START: 'start' },
    Edge: globalThis.Edge ?? { Bottom: 'bottom' },
    TextAreaController: mocks.TextAreaController ?? class { setTextSelection() {} },
    ObservedV2: mocks.ObservedV2 ?? (value => value),
    LocalStorage: mocks.LocalStorage,
    PinchGesture: globalThis.PinchGesture,
    PanGesture: globalThis.PanGesture,
    GestureGroup: globalThis.GestureGroup,
    GestureMode: globalThis.GestureMode,
    Trace: () => {},
    canIUse: globalThis.canIUse,
    queueMicrotask,
    setTimeout: mocks.setTimeout ?? setTimeout,
    clearTimeout: mocks.clearTimeout ?? clearTimeout,
    Promise,
    Uint8Array,
    ArrayBuffer,
    Error,
    Math,
    Date,
  }, { filename: entry });
  return module.exports;
}

test('entry startup shares V2 services with the page and releases them on window teardown', async () => {
  const observed = new Set();
  const stored = new Map();
  let legacyStorageCalls = 0;
  const mocks = {
    UIAbility: class {},
    window: {},
    ConfigurationConstant: {},
    resourceManager: {},
    hilog: { error() {} },
    NavPathStack: class {},
    KeyboardAvoidMode: { OFFSET: 0, NONE: 1 },
    ObservedV2(type) { observed.add(type); return type; },
    LocalStorage: class {
      constructor(values) {
        legacyStorageCalls++;
        for (const value of Object.values(values)) {
          if (observed.has(value?.constructor)) throw new Error('V1 storage rejects V2 observed objects');
        }
      }
    },
    AppStorageV2: {
      connect(type, create) {
        if (!stored.has(type.name) && create) stored.set(type.name, create());
        return stored.get(type.name);
      },
      remove(type) { stored.delete(type.name); },
    },
  };
  const { default: EntryAbility } = await loadNativeModule('entryability/EntryAbility.ets', mocks);
  const ability = new EntryAbility();
  ability.bridge.start = () => {};
  ability.lifecycle.start = () => {};
  ability.lifecycle.stop = () => {};
  ability.theme.attachWindow = () => {};
  const loaded = deferred();
  let nativeWindowReads = 0;
  const stage = {
    loadContent() { return loaded.promise; },
    async getMainWindow() { nativeWindowReads++; throw new Error('obsolete window must not be accessed'); },
  };
  assert.doesNotThrow(() => ability.onWindowStageCreate(stage));
  assert.equal(legacyStorageCalls, 0);
  const { Index } = await loadNativeModule('pages/Index.ets', mocks, true);
  const page = new Index();
  let keyboardMode = 0;
  page.getUIContext = () => ({
    getKeyboardAvoidMode: () => keyboardMode,
    setKeyboardAvoidMode: mode => { keyboardMode = mode; },
  });
  page.aboutToAppear();
  assert.equal(page.bridge, ability.bridge);
  assert.equal(page.theme, ability.theme);
  assert.equal(page.tokens, ability.theme.tokens);
  assert.equal(page.i18n, ability.bridge.localization);
  assert.equal(page.state, ability.bridge.state);
  const firstAvoidArea = page.avoidArea;
  page.aboutToDisappear();
  ability.onWindowStageCreate(stage);
  page.aboutToAppear();
  assert.notEqual(page.avoidArea, firstAvoidArea, 'replacement window must receive its own inset manager');
  const replacementAvoidArea = page.avoidArea;
  page.aboutToDisappear();
  ability.onWindowStageDestroy();
  assert.equal(stored.size, 0, 'destroyed window must not retain ability services');
  loaded.resolve();
  await loaded.promise;
  await Promise.resolve();
  assert.equal(nativeWindowReads, 0, 'stale load completion must not touch a destroyed window');
  assert.equal(keyboardMode, 0);
  ability.onWindowStageCreate(stage);
  page.aboutToAppear();
  assert.equal(page.bridge, ability.bridge);
  assert.notEqual(page.avoidArea, replacementAvoidArea);
  page.aboutToDisappear();
  ability.onWindowStageDestroy();
  assert.equal(stored.size, 0);
});

test('C1, M2 and M5 native adapter contracts execute without a device', async () => {
  const { runSecurityContracts } = await loadNativeModule('../../ohosTest/ets/SecurityContracts.ets', {
    url: { URLParams: URLSearchParams, URL: { parseURL: (value, base) => new URL(value, base) } },
  });
  await runSecurityContracts();
});

test('HUKS signer uses hasKeyItem, shares first-start creation and rejects unexpected native errors', async () => {
  globalThis.canIUse = () => true;
  const publicDer = new Uint8Array(generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'der' }));
  let exists = false;
  let unavailable = false;
  let generated = 0;
  const huks = {
    HuksTag: { HUKS_TAG_ALGORITHM: 1, HUKS_TAG_KEY_SIZE: 2, HUKS_TAG_PURPOSE: 3, HUKS_TAG_DIGEST: 4, HUKS_TAG_KEY_OVERRIDE: 5 },
    HuksKeyAlg: { HUKS_ALG_ECC: 1 }, HuksKeySize: { HUKS_ECC_KEY_SIZE_256: 256 },
    HuksKeyPurpose: { HUKS_KEY_PURPOSE_SIGN: 1 }, HuksKeyDigest: { HUKS_DIGEST_SHA256: 1 },
    async hasKeyItem() { if (unavailable) throw { code: 12000015 }; if (!exists) throw { code: 12000011 }; return true; },
    async generateKeyItem(_alias, options) { generated++; assert.equal(options.properties.at(-1).value, false); exists = true; },
    async exportKeyItem() { return { outData: publicDer }; },
  };
  const util = { Base64Helper: class { encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64url'); } }, Type: { BASIC_URL_SAFE: 0 } };
  const { HuksDpopSigner } = await loadNativeModule('platform/HuksDpopSigner.ets', { huks, util });
  const [first, second] = await Promise.all([new HuksDpopSigner().loadPublicJwk(), new HuksDpopSigner().loadPublicJwk()]);
  assert.equal(generated, 1);
  assert.equal(first.x, second.x);
  unavailable = true;
  await assert.rejects(new HuksDpopSigner().loadPublicJwk(), /Could not load HUKS public key/);
  assert.equal(generated, 1);
});

test('catalog failures retain ciphertext, separate locked storage from reset and refuse later overwrites', async () => {
  let locked = false;
  const original = Uint8Array.of(99, 1, 2, 3);
  const huks = { HuksTag: {}, HuksKeyAlg: {}, HuksKeySize: {}, HuksCipherMode: {}, HuksKeyPadding: {},
    async hasKeyItem() { if (locked) throw { code: 12000015 }; return true; } };
  const util = {
    TextEncoder: { create: () => ({ encodeInto: value => new TextEncoder().encode(value) }) },
    TextDecoder: { create: () => ({ decodeToString: value => new TextDecoder().decode(value) }) },
  };
  const fs = { accessSync: () => true, OpenMode: { READ_ONLY: 0 }, openSync: () => ({ fd: 1 }),
    statSync: () => ({ size: original.length }), closeSync() {}, readSync(_fd, buffer) { new Uint8Array(buffer).set(original); return original.length; } };
  const { EncryptedCatalogStorage } = await loadNativeModule('platform/EncryptedCatalogStorage.ets', { huks, util, preferences: fs });
  const storage = new EncryptedCatalogStorage('/isolated', {});
  await assert.rejects(storage.load(), error => error.kind === 'reset-required' && error.file === 'catalog.enc');
  await assert.rejects(storage.save('{}'));
  locked = true;
  await assert.rejects(storage.load(), error => error.kind === 'unavailable');
  assert.deepEqual(original, Uint8Array.of(99, 1, 2, 3));
  const plaintext = new TextEncoder().encode('{}');
  const frame = new Uint8Array(1 + 12 + 16 + plaintext.length);
  frame[0] = 1;
  frame.fill(7, 13, 29);
  const native = { ...huks, HuksTag: { HUKS_TAG_AE_TAG: 10009 }, HuksKeyPurpose: { HUKS_KEY_PURPOSE_DECRYPT: 2 },
    async hasKeyItem() { return true; },
    async initSession(_alias, { properties }) {
      const tag = properties.find(entry => entry.tag === 10009)?.value;
      assert.deepEqual(Array.from(tag ?? []), Array(16).fill(7), 'GCM authenticates with the tag at session initialization');
      return { handle: 1 };
    },
    async finishSession() { return { outData: plaintext }; },
    async abortSession() {},
  };
  const readable = { ...fs, statSync: () => ({ size: frame.length }),
    readSync(_fd, buffer) { new Uint8Array(buffer).set(frame); return frame.length; } };
  const module = await loadNativeModule('platform/EncryptedCatalogStorage.ets', { huks: native, util, preferences: readable });
  assert.equal(await new module.EncryptedCatalogStorage('/isolated', {}).load(), '{}');
});

test('native HTTP applies attachment budgets and preserves credential headers without redirecting', async () => {
  const options = [];
  let destroyed = 0;
  const http = { HttpDataType: { ARRAY_BUFFER: 0 }, createHttp: () => ({
    destroy() { destroyed++; }, request(_url, input, callback) { options.push(input); callback(undefined, { responseCode: 200, header: {}, result: new ArrayBuffer(0) }); },
  }) };
  const { requestHttp } = await loadNativeModule('platform/HttpPolyfill.ets', { http, url: { URL } });
  const headers = { authorization: 'DPoP isolated-fixture', dpop: 'isolated-proof' };
  await requestHttp('https://fixture.invalid/api/attachments/upload/test', 'POST', headers, new ArrayBuffer(0));
  await requestHttp('https://fixture.invalid/api/auth/session', 'GET', {}, undefined);
  await requestHttp('https://fixture.invalid/api/auth/session?next=/api/attachments/upload/test', 'GET', {}, undefined);
  await requestHttp('invalid url/api/attachments/upload/test', 'GET', {}, undefined);
  await requestHttp('https://fixture.invalid/prefix/api/attachments/upload/test', 'GET', {}, undefined);
  assert.equal(options[0].readTimeout, 60000);
  assert.equal(options[0].maxLimit, 24 * 1024 * 1024);
  assert.equal(options[0].header, headers);
  assert.equal(options[0].maxRedirects, 0);
  for (const option of options.slice(1)) {
    assert.equal(option.readTimeout, 10000);
    assert.equal(option.maxLimit, 5 * 1024 * 1024);
  }
  assert.equal(destroyed, 5);
});

test('attachment picker joins short reads for HEIC and HEIF and closes files on premature EOF', async () => {
  let input;
  let cursor = 0;
  let premature = false;
  let closed = 0;
  const fileIo = { OpenMode: { READ_ONLY: 0 }, open: async () => ({ fd: 1 }),
    stat: async () => ({ size: input.length, isFile: () => true }), close: async () => { closed++; },
    read: async (_fd, output, options) => {
      assert.equal(options.offset, undefined);
      const count = premature ? 0 : Math.min(3, input.length - cursor);
      new Uint8Array(output).set(input.subarray(cursor, cursor + count)); cursor += count; return count;
    } };
  const photoAccessHelper = { PhotoSelectOptions: class {}, PhotoViewMIMETypes: { IMAGE_TYPE: 'image/*' },
    PhotoViewPicker: class { async select() { return { photoUris: ['isolated://photo'] }; } } };
  const fileUri = { FileUri: class { name = 'photo.heic'; } };
  const { pickAttachment } = await loadNativeModule('features/composer/AttachmentPicker.ets', { fileIo, photoAccessHelper, fileUri, picker: {} });
  for (const [brand, mime] of [['heic', 'image/heic'], ['mif1', 'image/heif']]) {
    input = new TextEncoder().encode(`0000ftyp${brand}0123456789`); cursor = 0;
    const attachment = await pickAttachment({}, true, 1024);
    assert.equal(attachment.mimeType, mime);
    assert.deepEqual(new Uint8Array(attachment.bytes), input);
  }
  premature = true; cursor = 0;
  await assert.rejects(pickAttachment({}, true, 1024));
  assert.equal(closed, 3);
});

test('terminal re-entry resumes the stable session and restart closes it before attaching again', async () => {
  const { TerminalPage } = await loadNativeModule('features/terminal/TerminalPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const calls = [];
  let emit;
  let sequence = 0;
  const bridge = {
    startDeveloper(command, callback) { calls.push(command); emit = callback; return { commandId: ++sequence, result: new Promise(() => {}) }; },
    async developer(command) { calls.push(command); return { ok: true }; },
    async cancelDeveloper(id) { calls.push({ kind: 'cancel', id }); },
  };
  const page = () => Object.assign(new TerminalPage(), { bridge, environmentId: 'fixture', threadId: 'thread', cwd: '/workspace',
    i18n: { text: value => value } });
  const first = page();
  first.aboutToAppear();
  emit({ kind: 'terminal', event: { type: 'snapshot', snapshot: { history: 'retained history', status: 'running' } } });
  first.aboutToDisappear();
  const second = page();
  second.aboutToAppear();
  emit({ kind: 'terminal', event: { type: 'snapshot', snapshot: { history: 'retained history', status: 'running' } } });
  assert.deepEqual(calls.filter(call => call.kind === 'terminal-attach').map(call => call.input.terminalId), ['term-1', 'term-1']);
  assert.equal(second.output, 'retained history');
  assert.equal(second.busy, false, 'the real snapshot event unlocks terminal controls');
  assert.equal(calls.some(call => call.kind === 'terminal-close'), false, 'leaving only detaches');
  second.askToEnd('restart');
  assert.equal(second.confirmEnd, true);
  await second.resolveEnd(false);
  assert.equal(calls.some(call => call.kind === 'terminal-close'), false, 'cancelling a restart preserves history');
  second.askToEnd('restart');
  await second.resolveEnd(true);
  assert.equal(second.confirmEnd, false);
  assert.deepEqual(calls.slice(-3).map(call => call.kind), ['cancel', 'terminal-close', 'terminal-attach']);
  assert.equal(calls.at(-2).input.terminalId, 'term-1');
  assert.equal(calls.at(-1).input.terminalId, 'term-1');
  const custom = page(); custom.terminalId = 'term-2'; await custom.open();
  assert.equal(calls.at(-1).input.terminalId, 'term-2');
  const beforeFailure = calls.length;
  second.busy = false;
  bridge.developer = async command => { calls.push(command); throw new Error('close failed'); };
  await second.restart();
  assert.equal(calls.slice(beforeFailure).some(call => call.kind === 'terminal-attach'), false, 'failed close cannot create a replacement');
});

test('file search debounces server queries, rejects stale results and restores directory browsing', async () => {
  let timer;
  const { FileTreePage } = await loadNativeModule('features/files/FileTreePage.ets', { ConfigurationConstant: {}, resourceManager: {},
    setTimeout: run => { timer = () => { timer = undefined; run(); }; return 1; }, clearTimeout: () => { timer = undefined; },
  }, true);
  const calls = [];
  const responses = [];
  let opened;
  const page = Object.assign(new FileTreePage(), { environmentId: 'fixture', cwd: '/workspace', directory: 'src',
    i18n: { text: value => value }, open: file => { opened = file; },
    bridge: { developer(command) { calls.push(command); const gate = deferred(); responses.push(gate); return gate.promise; } } });
  let pending;
  const load = page.load.bind(page);
  page.load = directory => { pending = load(directory); return pending; };
  page.searchChanged('old');
  page.searchChanged('nested');
  assert.equal(calls.length, 0);
  timer();
  const stale = pending;
  assert.equal(calls[0].kind, 'file-search');
  assert.deepEqual({ ...calls[0].input }, { cwd: '/workspace', query: 'nested', limit: 200 });
  page.searchChanged('latest');
  responses[0].resolve({ entries: [{ path: 'wrong.ts', kind: 'file' }], truncated: true });
  await stale;
  assert.equal(page.entries.length, 0);
  timer();
  responses[1].resolve({ entries: [{ path: 'src/deep/latest.ts', kind: 'file' }], truncated: true });
  await pending;
  assert.equal(page.entries[0].path, 'src/deep/latest.ts');
  assert.match(page.feedback, /truncated/);
  const selection = page.select(page.entries[0]);
  assert.equal(calls.at(-1).input.relativePath, 'src/deep/latest.ts');
  const file = { contents: 'fixture', relativePath: 'src/deep/latest.ts' };
  responses.at(-1).resolve(file);
  await selection;
  assert.equal(opened, file);
  page.searchChanged('');
  assert.equal(timer, undefined);
  assert.equal(calls.at(-1).kind, 'file-tree');
  assert.equal(calls.at(-1).input.directoryPath, '');
  responses.at(-1).resolve({ entries: [{ path: 'src', kind: 'directory' }], truncated: false });
  await pending;
  assert.equal(page.feedback, '');
  const expand = page.select(page.entries[0]);
  assert.equal(calls.at(-1).input.directoryPath, 'src');
  responses.at(-1).resolve({ entries: [{ path: 'src/child.ts', kind: 'file' }], truncated: false });
  await expand;
  assert.deepEqual(Array.from(page.treeRows()).map(row => row.path), ['src', 'src/child.ts']);
  const beforeCollapse = calls.length;
  await page.select(page.entries[0]);
  assert.deepEqual(Array.from(page.treeRows()).map(row => row.path), ['src']);
  await page.select(page.entries[0]);
  assert.equal(calls.length, beforeCollapse, 'cached expansion and collapse do not refetch');
  assert.deepEqual(Array.from(page.treeRows()).map(row => row.path), ['src', 'src/child.ts']);
  page.searchChanged('after exit');
  page.aboutToDisappear();
  assert.equal(timer, undefined);
});

test('review selection pages only the chosen file while retaining the file index', async () => {
  const { makeDiffCache } = await import('../src/diffCache.ts');
  const cache = makeDiffCache();
  const calls = [];
  const { ReviewDiffPage } = await loadNativeModule('features/review/ReviewDiffPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = Object.assign(new ReviewDiffPage(), { i18n: { text: value => value }, patch:
    '--- a/a.ts\n+++ b/a.ts\n@@ -0,0 +1 @@\n+first\n--- a/src/b.ts\n+++ b/src/b.ts\n@@ -0,0 +1 @@\n+second\n',
    bridge: { async developer(command) {
      calls.push(command);
      if (command.kind === 'parse-diff') return cache.create(command.patch, command.offset, 500, command.path);
      if (command.kind === 'diff-page') return cache.page(command.diffId, command.offset, 500, command.path);
      cache.release(command.diffId); return { ok: true };
    } } });
  await page.update();
  const handle = page.diffId;
  assert.equal(page.selectedPath, 'a.ts');
  assert.ok(page.lines.every(line => line.path === 'a.ts'));
  await page.selectFile('src/b.ts');
  assert.equal(page.diffId, handle, 'switching files reuses the parsed diff');
  assert.ok(page.lines.every(line => line.path === 'src/b.ts'));
  assert.equal(page.files.length, 2);
  assert.equal(calls.at(-1).path, 'src/b.ts');
  await page.selectFile('a.ts');
  assert.ok(page.lines.every(line => line.path === 'a.ts'));
  page.aboutToDisappear();
});

test('review pagination sends a handle after parsing and releases it on page exit', async () => {
  const { makeDiffCache } = await import('../src/diffCache.ts');
  const cache = makeDiffCache();
  const calls = [];
  const { ReviewDiffPage } = await loadNativeModule('features/review/ReviewDiffPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = Object.assign(new ReviewDiffPage(), { i18n: { text: value => value },
    patch: '--- a/file\n+++ b/file\n@@ -0,0 +1,600 @@\n' + '+line\n'.repeat(600), bridge: { async developer(command) {
      calls.push(command);
      if (command.kind === 'parse-diff') return cache.create(command.patch, command.offset, 500, command.path);
      if (command.kind === 'diff-page') return cache.page(command.diffId, command.offset, 500, command.path);
      cache.release(command.diffId); return { ok: true };
    } } });
  await page.update();
  await page.more();
  assert.equal(page.lines.length, 601);
  assert.deepEqual(Object.keys(calls[1]).sort(), ['diffId', 'environmentId', 'kind', 'offset', 'path']);
  assert.equal(calls[1].kind, 'diff-page');
  page.aboutToDisappear();
  assert.equal(calls.at(-1).kind, 'release-diff');
  assert.throws(() => cache.page(calls[1].diffId), /unavailable/);
});

test('review pagination rebuilds an evicted handle from the current offset', async () => {
  const { makeDiffCache } = await import('../src/diffCache.ts');
  const cache = makeDiffCache(1);
  const calls = [];
  const { ReviewDiffPage } = await loadNativeModule('features/review/ReviewDiffPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const patch = '--- a/file\n+++ b/file\n@@ -0,0 +1,600 @@\n' + Array.from({ length: 600 }, (_, index) => `+line-${index}\n`).join('');
  const page = Object.assign(new ReviewDiffPage(), { i18n: { text: value => value }, environmentId: 'fixture',
    patch: 'unused patch', result: { patch, truncated: true },
    bridge: { async developer(command) {
      calls.push(command);
      if (command.kind === 'parse-diff') return cache.create(command.patch, command.offset, 500, command.path);
      if (command.kind === 'diff-page') return cache.page(command.diffId, command.offset, 500, command.path);
      cache.release(command.diffId); return { ok: true };
    } } });
  await page.update();
  const previousDiffId = page.diffId;
  const retainedLines = Array.from(page.lines);
  cache.create('--- a/other\n+++ b/other\n@@ -0,0 +1 @@\n+other');
  assert.throws(() => cache.page(previousDiffId), /unavailable/);
  page.feedback = 'Old error';
  await page.more();
  const pageCalls = calls.filter(command => command.kind === 'parse-diff' || command.kind === 'diff-page');
  assert.deepEqual(pageCalls.map(command => command.kind), ['parse-diff', 'diff-page', 'parse-diff']);
  assert.equal(pageCalls[1].diffId, previousDiffId);
  assert.equal(pageCalls[2].offset, 500);
  assert.equal(pageCalls[2].patch, patch);
  assert.equal(pageCalls[2].environmentId, 'fixture');
  assert.notEqual(page.diffId, previousDiffId);
  assert.equal(page.feedback, '');
  assert.equal(page.busy, false);
  assert.equal(page.nextOffset, null);
  assert.equal(page.truncated, true);
  assert.equal(page.lines.length, 601);
  assert.equal(new Set(page.lines.map(line => line.key)).size, page.lines.length);
  assert.deepEqual(Array.from(page.lines).slice(0, 500), retainedLines);
  assert.deepEqual(Array.from(page.lines).slice(500), cache.page(page.diffId, 500).lines);
  assert.deepEqual(Array.from(page.files), cache.page(page.diffId).files);
  assert.equal(page.source.totalCount(), page.lines.length);
  for (let index = 0; index < page.lines.length; index++) assert.equal(page.source.getData(index), page.lines[index]);
});

test('review pagination clears an evicted handle when recovery parse fails', async () => {
  const { makeDiffCache } = await import('../src/diffCache.ts');
  const cache = makeDiffCache(1);
  const calls = [];
  let recoveryFailed = true;
  const { ReviewDiffPage } = await loadNativeModule('features/review/ReviewDiffPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const patch = '--- a/file\n+++ b/file\n@@ -0,0 +1,600 @@\n' + '+line\n'.repeat(600);
  const page = Object.assign(new ReviewDiffPage(), { i18n: { text: value => value }, patch,
    bridge: { async developer(command) {
      calls.push(command);
      if (command.kind === 'parse-diff') {
        if (command.offset === 0) return cache.create(command.patch, command.offset, 500, command.path);
        if (recoveryFailed) { recoveryFailed = false; throw new Error('reparse failed'); }
        return cache.create(command.patch, command.offset, 500, command.path);
      }
      if (command.kind === 'diff-page') return cache.page(command.diffId, command.offset, 500, command.path);
      cache.release(command.diffId); return { ok: true };
    } } });
  await page.update();
  cache.create('--- a/other\n+++ b/other\n@@ -0,0 +1 @@\n+other');
  page.feedback = 'Old error';
  await page.more();
  assert.equal(page.diffId, '');
  assert.equal(page.feedback, 'Could not load the diff.');
  assert.equal(page.busy, false);
  assert.equal(page.lines.length, 500);
  assert.equal(page.nextOffset, 500);
  await page.more();
  const pageCalls = calls.filter(command => command.kind === 'parse-diff' || command.kind === 'diff-page');
  assert.deepEqual(pageCalls.map(command => command.kind), ['parse-diff', 'diff-page', 'parse-diff', 'parse-diff']);
  assert.equal(pageCalls[3].offset, 500);
  assert.notEqual(page.diffId, '');
  assert.equal(page.feedback, '');
  assert.equal(page.lines.length, 601);
  assert.equal(new Set(page.lines.map(line => line.key)).size, page.lines.length);
  assert.equal(page.nextOffset, null);
});

test('review pagination releases a recovered page when its generation expires', async () => {
  const { makeDiffCache } = await import('../src/diffCache.ts');
  const cache = makeDiffCache(1);
  const calls = [];
  const evictedPage = deferred();
  const recoveredPage = deferred();
  const recoveryStarted = deferred();
  const { ReviewDiffPage } = await loadNativeModule('features/review/ReviewDiffPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const patch = '--- a/file\n+++ b/file\n@@ -0,0 +1,600 @@\n' + '+line\n'.repeat(600);
  const page = Object.assign(new ReviewDiffPage(), { i18n: { text: value => value }, patch,
    bridge: { async developer(command) {
      calls.push(command);
      if (command.kind === 'parse-diff' && command.offset === 0) return cache.create(command.patch, command.offset, 500, command.path);
      if (command.kind === 'diff-page') return evictedPage.promise;
      if (command.kind === 'parse-diff') { recoveryStarted.resolve(); return recoveredPage.promise; }
      cache.release(command.diffId); return { ok: true };
    } } });
  await page.update();
  cache.create('--- a/other\n+++ b/other\n@@ -0,0 +1 @@\n+other');
  const pending = page.more();
  evictedPage.reject(new Error('evicted'));
  await recoveryStarted.promise;
  page.aboutToDisappear();
  const recovered = cache.create(patch, 500);
  recoveredPage.resolve(recovered);
  await pending;
  assert.equal(page.diffId, '');
  assert.equal(page.lines.length, 500);
  assert.equal(page.source.totalCount(), 500);
  assert.equal(page.nextOffset, 500);
  assert.equal(page.feedback, '');
  assert.equal(calls.some(command => command.kind === 'release-diff' && command.diffId === recovered.diffId), true);
  assert.throws(() => cache.page(recovered.diffId), /unavailable/);
});

test('review pagination ignores eviction errors from an obsolete generation', async () => {
  const { makeDiffCache } = await import('../src/diffCache.ts');
  const cache = makeDiffCache(1);
  const calls = [];
  const evictedPage = deferred();
  const { ReviewDiffPage } = await loadNativeModule('features/review/ReviewDiffPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const patch = '--- a/file\n+++ b/file\n@@ -0,0 +1,600 @@\n' + '+line\n'.repeat(600);
  const page = Object.assign(new ReviewDiffPage(), { i18n: { text: value => value }, patch,
    bridge: { async developer(command) {
      calls.push(command);
      if (command.kind === 'parse-diff') return cache.create(command.patch, command.offset, 500, command.path);
      if (command.kind === 'diff-page') return evictedPage.promise;
      cache.release(command.diffId); return { ok: true };
    } } });
  await page.update();
  const pending = page.more();
  await page.update();
  const currentDiffId = page.diffId;
  evictedPage.reject(new Error('evicted'));
  await pending;
  assert.equal(calls.filter(command => command.kind === 'parse-diff').length, 2);
  assert.equal(page.diffId, currentDiffId);
  assert.equal(cache.page(currentDiffId).lines.length, 500);
  assert.equal(page.lines.length, 500);
  assert.equal(page.nextOffset, 500);
  assert.equal(page.feedback, '');
  assert.equal(page.busy, false);
  page.aboutToDisappear();
});

function homeFixture(overrides = {}) {
  const state = {
    status: 'ready', network: 'online', pairingRequested: false,
    environments: [{ id: 'connected', phase: 'connected' }],
    home: { threads: [], projects: [{ id: 'project', environmentId: 'connected', title: 'Project', environmentLabel: 'Environment' }], models: [], syncing: false,
      canRead: { connected: true } },
  };
  return { ...state, ...overrides, home: { ...state.home, ...overrides.home } };
}

test('home empty states preserve priority, offline recovery and pending pairing actions', async () => {
  const { deriveHomeEmptyState } = await loadNativeModule('features/thread/HomeEmptyState.ets', {});
  const i18n = { text: source => source };
  const cases = [
    ['failed', { status: 'failed', environments: [], home: { syncing: true } }, 'failed', false, 'none'],
    ['starting', { status: 'starting', environments: [] }, 'loading', true, 'none'],
    ['no environments before syncing', { environments: [], home: { syncing: true } }, 'noEnvironments', false, 'pair'],
    ['unavailable before syncing', { environments: [{ id: 'connected', phase: 'disconnected' }], home: { projects: [], syncing: true } }, 'unavailable', false, 'environments'],
    ['offline before reconnecting', { network: 'offline', environments: [{ id: 'connected', phase: 'reconnecting' }], home: { projects: [], syncing: true } }, 'unavailable', false, 'environments'],
    ['offline cached projects cannot create a thread', { network: 'offline' }, 'unavailable', false, 'environments'],
    ['unavailable cached projects cannot create a thread', { environments: [{ id: 'connected', phase: 'disconnected' }] }, 'unavailable', false, 'environments'],
    ['connecting before missing projects', { environments: [{ id: 'connected', phase: 'connecting' }], home: { projects: [] } }, 'connecting', true, 'none'],
    ['reconnecting', { environments: [{ id: 'connected', phase: 'reconnecting' }] }, 'connecting', true, 'none'],
    ['native retry backoff', { environments: [{ id: 'connected', phase: 'backoff' }] }, 'unavailable', false, 'environments'],
    ['syncing before missing projects', { home: { projects: [], syncing: true } }, 'connecting', true, 'none'],
    ['no projects', { home: { projects: [] } }, 'noProjects', false, 'none'],
    ['no threads', { home: { canOperate: { connected: true } } }, 'noThreads', false, 'newThread'],
    ['writable without projects', { home: { projects: [], canOperate: { connected: true } } }, 'noProjects', false, 'newThread'],
    ['read-only project', { home: { canOperate: { connected: false } } }, 'noThreads', false, 'none'],
    ['read-only scratch workspace', { home: { projects: [], canOperate: { connected: false },
      models: [{ environmentId: 'connected', scratchWorkspaceRoot: '/scratch' }] } }, 'noProjects', false, 'none'],
    ['project awaiting permissions', {}, 'noThreads', false, 'none'],
    ['projects from another environment cannot create a thread', { home: { projects: [{ id: 'other', environmentId: 'disconnected' }] } }, 'noThreads', false, 'none'],
  ];
  for (const [label, overrides, kind, loading, action] of cases) {
    const state = homeFixture(overrides);
    const result = deriveHomeEmptyState(state, i18n);
    assert.equal(result.kind, kind, label);
    assert.equal(result.loading, loading, label);
    assert.equal(result.action.kind, action, label);
    assert.ok(result.title.length > 0, label);
    const pending = deriveHomeEmptyState({ ...state, pairingRequested: true }, i18n);
    assert.equal(pending.kind, kind, label);
    assert.equal(pending.action.kind, 'pair', label);
    assert.equal(pending.action.label, 'Review pairing link', label);
  }
  assert.equal(deriveHomeEmptyState(homeFixture({ environments: [{ id: 'connected', phase: 'connecting' }] }), i18n).title, 'Connecting to environment');
  assert.equal(deriveHomeEmptyState(homeFixture({ home: { syncing: true } }), i18n).title, 'Loading threads');
  assert.equal(deriveHomeEmptyState(homeFixture({ network: 'offline' }), i18n).detail, 'Offline. Cached threads are still available.');
});

test('home FAB requires a ready online list and an available project', async () => {
  const { shouldShowHomeFab } = await loadNativeModule('features/thread/HomeEmptyState.ets', {});
  for (const status of ['starting', 'failed', 'ready']) {
    for (const network of ['unknown', 'online', 'offline']) {
      for (const threads of [[], [{ archived: true }]]) {
        for (const availableProjects of [0, 1]) {
          const state = homeFixture({ status, network, home: { threads, syncing: true } });
          assert.equal(shouldShowHomeFab(state, availableProjects),
            status === 'ready' && network !== 'offline' && threads.length > 0 && availableProjects > 0,
            JSON.stringify({ status, network, threadCount: threads.length, availableProjects }));
        }
      }
    }
  }
  const page = readFileSync(resolve(etsRoot, 'features/thread/ThreadListPage.ets'), 'utf8');
  assert.match(page, /if \(shouldShowHomeFab\(this\.state, this\.availableProjects\(\)\.length\)\)/);
});

test('OHOS connected writable empty homes keep New thread reachable for empty and scratch-only projects', async () => {
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets',
    { ConfigurationConstant: {}, resourceManager: {} }, true);
  const { shouldShowHomeFab } = await loadNativeModule('features/thread/HomeEmptyState.ets', {});
  const page = new ThreadListPage();
  for (const projects of [[], [{ id: '', environmentId: 'connected', title: 'No project', isScratch: true }]]) {
    page.state = homeFixture({ home: { projects, threads: [], canRead: { connected: true }, canOperate: { connected: true }, syncing: false } });
    page.refreshRows();
    assert.equal(page.hasHomeRows, true, JSON.stringify(projects));
    assert.equal(page.emptyState.action.kind, 'newThread', JSON.stringify(projects));
    assert.equal(shouldShowHomeFab(page.state, page.availableProjects().length), true, JSON.stringify(projects));
    page.emptyAction();
    assert.equal(page.newThread, true, JSON.stringify(projects));
    page.newThread = false;
  }
  page.state = homeFixture({ home: { projects: [], threads: [], canRead: { connected: true }, canOperate: { connected: true }, syncing: true } });
  assert.equal(page.emptyState.loading, true);
  const source = readFileSync(resolve(etsRoot, 'features/thread/ThreadListPage.ets'), 'utf8');
  assert.match(source, /if \(this\.query\.trim\(\) === '' && !this\.includeArchived\)[\s\S]*?this\.emptyContent\(\)/);
});

test('OHOS home independently expands project rows and restores them after search, even if an environment has no threads', async () => {
  const mocks = { ConfigurationConstant: {}, resourceManager: {} };
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', mocks, true);
  const { shouldShowHomeFab } = await loadNativeModule('features/thread/HomeEmptyState.ets', {});
  const page = new ThreadListPage();
  const project = homeFixture().home.projects[0];
  const other = { ...project, environmentId: 'other', environmentLabel: 'Other' };
  page.state = homeFixture({ home: { projects: [project, other], canOperate: { connected: true } } });
  page.aboutToAppear();
  assert.ok(page.hasHomeRows);
  assert.equal(shouldShowHomeFab(page.state, 1), true, 'a writable empty project must still allow starting a thread');
  assert.equal(page.visibleCount, 2);
  const [a, b] = [page.source.getData(0), page.source.getData(1)];
  assert.ok(a.collapsed && b.collapsed && a.key !== b.key);
  page.state.home.threads = [project, other].map(({ id, environmentId, environmentLabel, title }) =>
    ({ key: environmentId, environmentId, environmentLabel, projectId: id, projectTitle: title, id: 't', title: 'Deploy', at: 1 }));
  page.refreshRows();
  const displayed = () => Array.from(page.homeRows.values()).flatMap(row => row.thread ? [row.thread.key] : []);
  assert.deepEqual(displayed(), []);
  page.toggleProject(a.key); assert.deepEqual(displayed(), ['connected']);
  page.toggleProject(b.key); assert.deepEqual(displayed(), ['connected', 'other']);
  page.toggleProject(a.key); assert.deepEqual(displayed(), ['other']);
  page.query = 'Environment deploy'; page.refreshRows();
  assert.deepEqual(displayed(), ['connected']);
  page.toggleProject(a.key);
  page.query = ''; page.refreshRows();
  assert.deepEqual(displayed(), ['other']);
  page.toggleProject(b.key); assert.deepEqual(displayed(), []);
});

test('OHOS home keeps New thread reachable when only an offline host has a cached project', async () => {
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const { shouldShowHomeFab } = await loadNativeModule('features/thread/HomeEmptyState.ets', {});
  const page = new ThreadListPage();
  page.state = homeFixture({ activeId: 'lost', environments: [{ id: 'lost', phase: 'disconnected' }, { id: 'connected', phase: 'connected' }],
    home: { projects: [{ id: 'p', title: 'Cached', environmentId: 'lost' }], canOperate: { connected: true } } });
  page.aboutToAppear();
  const fab = () => shouldShowHomeFab(page.state, page.availableProjects().length);
  assert.equal(page.hasHomeRows, true);
  assert.equal(page.availableProjects().length, 0);
  assert.equal(fab(), true);
  page.startNew();
  assert.equal(page.newThread, true);
  assert.equal(page.project, undefined, 'the Add project picker must not preselect an offline project');
  page.state.home.canOperate.connected = false;
  assert.equal(fab(), false);
  page.state = homeFixture({ home: { projects: [], canOperate: { connected: true } } });
  assert.equal(page.hasHomeRows, true);
  assert.equal(fab(), true);
  assert.equal(page.emptyState.action.kind, 'newThread');
});

test('OHOS project menu opens the exact empty Git project and rechecks access before navigation', async () => {
  const mocks = { ConfigurationConstant: {}, resourceManager: {}, KeyboardAvoidMode: { OFFSET: 0 }, window: {},
    NavPathStack: class { paths = []; pushPath(path) { this.paths.push(path); } } };
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', mocks, true);
  const { Index } = await loadNativeModule('pages/Index.ets', mocks, true);
  const index = new Index();
  const page = new ThreadListPage();
  const repo = { ...homeFixture().home.projects[0], supportsPullRequests: true, supportsIssues: true };
  const other = { ...repo, environmentId: 'other' };
  index.state = page.state = homeFixture({ activeId: 'other', environments: [other, repo].map(project => ({ id: project.environmentId, phase: 'connected' })),
    home: { projects: [other, repo, { ...repo, id: 'folder', supportsPullRequests: false, supportsIssues: false }],
      canRead: { other: true, connected: true } } });
  page.openProjectTool = (...args) => index.openProjectTool(...args);
  page.aboutToAppear();
  const header = page.source.getData(1);
  assert.equal(header.count, 0);
  const menu = page.projectMenu(header.project);
  assert.deepEqual(Array.from(menu, item => item.value), ['Pull requests', 'Issues']);
  assert.equal(page.projectMenu(page.source.getData(2).project).length, 0);
  for (const item of menu) item.action();
  assert.deepEqual(index.stack.paths.map(({ name, param }) => [name, param.environmentId, param.projectId]),
    [['pull-requests', 'connected', 'project'], ['issues', 'connected', 'project']]);
  assert.deepEqual(index.stack.paths.map(({ param }) => param.projectTitle), ['Project', 'Project']);
  assert.equal(index.developerTitle('pull-requests', index.stack.paths[0].param), 'Project · Pull requests');
  assert.equal(index.developerTitle('issues', index.stack.paths[1].param), 'Project · Issues');
  index.state.home.projects = [{ ...repo, title: 'Renamed project' }, other];
  assert.equal(index.developerTitle('pull-requests', index.stack.paths[0].param), 'Renamed project · Pull requests');
  index.state.home.projects = [];
  assert.equal(index.developerTitle('pull-requests', index.stack.paths[0].param), 'Project · Pull requests');
  page.state.home.projects = [other, { ...repo, supportsIssues: false }];
  page.refreshRows();
  assert.deepEqual(Array.from(page.projectMenu(header.project), item => item.value), ['Pull requests']);
  menu[1].action();
  page.state.home.canRead.connected = false;
  assert.equal(page.projectMenu(header.project).length, 0);
  menu[0].action();
  page.state.home.canRead.connected = true;
  page.state.network = 'offline';
  menu[0].action();
  page.state.network = 'online';
  page.state.home.projects = [other];
  menu[0].action();
  assert.equal(index.stack.paths.length, 2);
});

test('OHOS thread context is visible once above the composer input, without a placeholder when absent', () => {
  const detail = readFileSync(resolve(etsRoot, 'features/thread/ThreadDetailPage.ets'), 'utf8');
  const composer = readFileSync(resolve(etsRoot, 'features/composer/ComposerView.ets'), 'utf8');
  assert.doesNotMatch(detail, /this\.contextMeter\(\)/);
  assert.match(detail, /ComposerView\(\{[^}]*contextUsage: this\.detail\?\.context/);
  assert.equal((composer.match(/this\.contextMeter\(\)/g) ?? []).length, 1);
  assert.match(composer, /if \(this\.contextUsage !== undefined\)[\s\S]*?this\.i18n\.text\('Context'\)/);
  assert.match(composer, /this\.contextMeter\(\)[\s\S]*?TextArea\(\{ placeholder: this\.canCompose/);
});

test('composer trigger helpers detect supported mentions, preserve suffixes and serialize file links', async () => {
  const trigger = await loadNativeModule('features/composer/ComposerTrigger.ets', {});
  assert.deepEqual(JSON.parse(JSON.stringify(trigger.detectComposerTrigger('/mo', 3))), {
    kind: 'slash-command', query: 'mo', rangeStart: 0, rangeEnd: 3,
  });
  assert.equal(trigger.detectComposerTrigger('/apps/ohos', 10), null, 'slash paths are not commands');
  const mention = '请看，@apps/ohos';
  assert.deepEqual(JSON.parse(JSON.stringify(trigger.detectComposerTrigger(mention, mention.length))), {
    kind: 'path', query: 'apps/ohos', rangeStart: 3, rangeEnd: mention.length,
  });
  assert.equal(trigger.detectComposerTrigger('@file:12', 8), null, 'line references do not query files');
  assert.deepEqual(JSON.parse(JSON.stringify(trigger.detectComposerTrigger('Fix #42', 7))), {
    kind: 'pull-request', query: '42', rangeStart: 4, rangeEnd: 7,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(trigger.replaceComposerText('before @src suffix', 7, 11, '[src/main.ets](src/main.ets) '))), {
    text: 'before [src/main.ets](src/main.ets)  suffix', cursor: 36,
  });
  assert.equal(trigger.serializeComposerFileLink('src/main.ets'), '[main.ets](src/main.ets)');
  assert.equal(trigger.serializeComposerFileLink('notes/my file.md'), '[my file.md](notes/my%20file.md)');
});

async function slashComposer() {
  const { ComposerView } = await loadNativeModule('features/composer/ComposerView.ets', {
    ConfigurationConstant: {}, resourceManager: {},
  }, true);
  const view = new ComposerView();
  view.visible = true;
  view.canCompose = true;
  view.thread = { id: 't', environmentId: 'host' };
  view.state.environments = [{ id: 'host', phase: 'connected' }];
  view.cwd = '/tree';
  view.detail = { status: 'live', canOperate: true, rows: [{ kind: 'user', text: 'question', attachments: [] }] };
  view.commands = [{ name: 'compact' }, { name: 'goal' }, { name: 'clear' }];
  return view;
}

test('compact requires a live writable workspace, conversation history and no pending approval or input', async () => {
  const view = await slashComposer();
  view.caretStart = view.caretEnd = 1;
  view.scheduleSuggestions('/');
  const offered = () => view.slashSuggestions().some(item => item.name === 'compact');
  const detail = view.detail;
  assert.equal(offered(), true);
  for (const [key, value] of [['thread', undefined], ['canCompose', false], ['cwd', '  '],
    ['detail', undefined], ['detail', { ...detail, status: 'synchronizing' }], ['detail', { ...detail, error: true }]]) {
    const previous = view[key];
    view[key] = value;
    assert.equal(offered(), false, key);
    view[key] = previous;
  }
  view.state.network = 'offline';
  assert.equal(offered(), false);
  view.state.network = 'online';
  view.state.environments[0].phase = 'connecting';
  assert.equal(offered(), false);
  view.state.environments[0].phase = 'connected';
  const bare = { kind: 'user', text: '  /CoMpAct\n', attachments: [] };
  for (const rows of [[], [{ kind: 'assistant', text: 'text' }], [bare]]) {
    view.detail = { ...detail, rows };
    assert.equal(offered(), false);
  }
  view.detail = { ...detail, rows: [{ ...bare, attachments: [{ id: 'image' }] }] };
  assert.equal(offered(), true);
  const earlier = { ...detail, rows: [], hasEarlier: true, hasMoreHistory: false, latestUserMessageAt: null };
  view.detail = earlier;
  assert.equal(offered(), false, 'a pagination error alone only enables retry');
  view.detail = { ...earlier, latestUserMessageAt: '2026-06-20T00:00:00Z' };
  assert.equal(offered(), false, 'a user timestamp alone does not imply hidden history');
  view.detail = { ...view.detail, hasMoreHistory: true };
  assert.equal(offered(), true, 'an earlier page contains a user message');
  view.detail = { ...earlier, hasMoreHistory: true, rows: [{ kind: 'assistant', text: 'agent only' }] };
  assert.equal(offered(), false, 'agent-only history is not compactable');
  view.active = true;
  for (const kind of ['approval', 'input', 'link', 'handoff']) {
    const action = { kind, pending: true };
    view.detail = { ...detail, hasEarlier: true, rows: [...detail.rows, { kind: 'action', action }] };
    assert.equal(offered(), kind === 'link' || kind === 'handoff', kind);
    action.pending = false;
    assert.equal(offered(), true, 'resolved requests and active turns do not block typed compaction');
  }
});

test('slash suggestions filter live commands, preserve preedit and suffix, and never send a provider command', async () => {
  const view = await slashComposer();
  const dispatched = [];
  view.bridge = { chat: command => dispatched.push(command) };
  const edit = (text, cursor = text.length, preview) => {
    view.draft = text;
    view.caretStart = view.caretEnd = cursor;
    view.scheduleSuggestions(text, preview);
  };
  edit('/');
  assert.deepEqual(Array.from(view.slashSuggestions(), x => x.name), ['model', 'compact', 'goal', 'clear']);
  edit('/CL');
  assert.deepEqual(Array.from(view.slashSuggestions(), x => x.name), ['clear']);
  view.chooseSlash('clear');
  assert.equal(view.draft, '/clear ');
  edit('/mo');
  assert.deepEqual(Array.from(view.slashSuggestions(), x => x.name), ['model']);
  view.chooseSlash('model');
  assert.equal(view.showModels, true);
  assert.equal(view.draft, '');
  view.showModels = false;
  edit('a /Co尾', 5, { value: '拼' });
  assert.equal(view.suggestionVisible, false);
  view.chooseSlash('compact');
  assert.equal(view.draft, 'a /Co尾');
  edit('a /Co尾', 5);
  assert.deepEqual(Array.from(view.slashSuggestions()), []);
  view.chooseSlash('compact');
  assert.equal(view.draft, 'a /Co尾');
  edit('a /');
  assert.deepEqual(Array.from(view.slashSuggestions(), x => x.name), ['model']);
  edit('/Co尾', 3);
  assert.deepEqual(Array.from(view.slashSuggestions()), []);
  edit('  /Co  ', 5);
  view.files = [{ name: 'sample.png' }];
  assert.deepEqual(Array.from(view.slashSuggestions()), []);
  view.files = [];
  assert.deepEqual(Array.from(view.slashSuggestions(), x => x.name), ['compact']);
  view.chooseSlash('goal');
  assert.equal(view.draft, '  /Co  ', 'stale selection rejected');
  view.chooseSlash('compact');
  assert.equal(view.draft, '  /compact   ');
  assert.equal(view.caretStart, 11);
  assert.equal(view.caretEnd, 11);
  edit('/go尾', 3);
  view.chooseSlash('goal');
  assert.equal(view.draft, '/goal 尾');
  assert.equal(view.caretStart, 6);
  assert.equal(view.caretEnd, 6);
  assert.equal(view.showModels, false);
  assert.deepEqual(dispatched, []);
  view.commands = [];
  edit('/');
  assert.deepEqual(Array.from(view.slashSuggestions(), x => x.name), ['model']);
  assert.ok(view.slashHint());
  view.commands = [{ name: 'goal' }];
  view.commandsPending = true;
  assert.ok(view.slashHint());
  view.commandsPending = false;
  assert.equal(view.slashHint(), '');
});

test('composer file suggestions ignore stale responses from an older generation', async () => {
  const { ComposerView } = await loadNativeModule('features/composer/ComposerView.ets', {
    ConfigurationConstant: {}, resourceManager: {},
  }, true);
  const pending = [];
  const view = new ComposerView();
  view.visible = true;
  view.thread = { environmentId: 'fixture', id: 'thread' };
  view.bridge = { developer: command => {
    const call = { command, ...deferred() };
    pending.push(call);
    return call.promise;
  } };
  view.suggestionGeneration = 2;
  const trigger = { kind: 'path', query: 'src', rangeStart: 0, rangeEnd: 4 };
  const older = view.loadFiles(trigger, '/workspace', 1);
  const newer = view.loadFiles({ ...trigger, query: 'apps' }, '/workspace', 2);
  pending[0].resolve({ entries: [{ path: 'src/stale.ts', kind: 'file' }] });
  pending[1].resolve({ entries: [{ path: 'apps/ohos', kind: 'directory' }] });
  await Promise.all([older, newer]);
  assert.deepEqual(JSON.parse(JSON.stringify(view.fileSuggestions)), [{ path: 'apps/ohos', kind: 'directory' }]);
});

test('composer suggestions do not request project tools for a no-project thread', async () => {
  const { ComposerView } = await loadNativeModule('features/composer/ComposerView.ets', {
    ConfigurationConstant: {}, resourceManager: {},
  }, true);
  const calls = [];
  const view = new ComposerView();
  view.visible = true;
  view.thread = { environmentId: 'fixture', id: 'thread' };
  view.state.environments = [{ id: 'fixture', phase: 'connected' }];
  view.state.network = 'online';
  view.state.home = {
    threads: [{ key: 'fixture/thread', environmentId: 'fixture', id: 'thread', cwd: '/workspace', projectId: undefined }],
    projects: [], models: [], syncing: false, canRead: { fixture: true },
  };
  view.bridge = { developer: command => { calls.push(command); return Promise.resolve({ entries: [] }); } };
  view.draft = '@'; view.caretStart = 1; view.caretEnd = 1;
  view.scheduleSuggestions(view.draft);
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(calls.length, 0);
  assert.match(view.suggestionHint, /unavailable/i);
  view.closeSuggestions();
  view.draft = '#'; view.caretStart = 1; view.caretEnd = 1;
  view.scheduleSuggestions(view.draft);
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(calls.length, 0);
  assert.match(view.suggestionHint, /unavailable/i);
});

test('ComposerView stops a real dictation and its timers on page cover, background, lost access and disposal', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const { calls, mocks } = speechMocks();
  const { ComposerView } = await loadNativeModule('features/composer/ComposerView.ets', {
    ...mocks, ConfigurationConstant: {}, resourceManager: {},
  }, true);
  const view = new ComposerView();
  view.bridge = { getContext: () => ({}) };
  view.aboutToAppear();
  t.after(() => view.aboutToDisappear());
  const flush = () => new Promise(resolve => setImmediate(resolve));
  for (const reason of ['shown', 'foreground', 'canCompose', 'dispose']) {
    view.shown = view.foreground = view.canCompose = true;
    const starts = calls.permissions;
    view.toggleDictation();
    view.toggleDictation();
    await flush();
    assert.equal(calls.permissions, starts + 1);
    calls.listener.onStart(calls.startParams.sessionId);
    await flush();
    assert.equal(view.voiceState, 'listening');
    t.mock.timers.tick(1999);
    assert.equal(view.noAudio, false);
    t.mock.timers.tick(1);
    assert.equal(view.noAudio, true);
    assert.equal(view.voiceTime(), '00:02');
    calls.readData(new Int16Array(320).fill(8192).buffer);
    assert.equal(view.noAudio, false);
    assert.equal(view.levels.at(-1), 0.25);
    if (reason === 'dispose') view.aboutToDisappear();
    else { view[reason] = false; view.stopInactiveDictation(); }
    assert.equal(view.voiceTimer, undefined);
    assert.equal(view.noAudioTimer, undefined);
    await flush();
    assert.equal(calls.captureReleased, starts + 1);
    t.mock.timers.tick(2000);
    assert.equal(view.noAudio, false);
    assert.equal(view.levels.length, 0);
  }
});

test('hiding a composer while the microphone permission dialog is up prevents a late start', async t => {
  const permission = deferred();
  const { calls, mocks } = speechMocks({ permission: permission.promise });
  const { ComposerView } = await loadNativeModule('features/composer/ComposerView.ets', {
    ...mocks, ConfigurationConstant: {}, resourceManager: {},
  }, true);
  const view = new ComposerView();
  view.bridge = { getContext: () => ({}) };
  view.canCompose = true;
  view.aboutToAppear();
  t.after(() => view.aboutToDisappear());
  view.toggleDictation();
  assert.equal(view.dictation.isPermissionPromptPending(), true);
  view.shown = false;
  view.stopInactiveDictation();
  permission.resolve({ authResults: [0] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.engines, 0);
  assert.equal(view.voiceState, 'idle');
});

test('ComposerView cancels dictation after permission prompt completion when the app backgrounds', async () => {
  const { ComposerView } = await loadNativeModule('features/composer/ComposerView.ets', {
    ConfigurationConstant: {}, resourceManager: {},
  }, true);
  let cancelled = 0;
  let permissionPending = true;
  const view = new ComposerView();
  view.voiceState = 'starting';
  view.foreground = true;
  view.canCompose = true;
  view.dictation = {
    isPermissionPromptPending: () => permissionPending,
    cancel: async () => { cancelled++; },
  };
  view.foreground = false;
  view.stopInactiveDictation();
  await Promise.resolve();
  assert.equal(cancelled, 0, 'the permission sheet may temporarily make the host inactive');
  permissionPending = false;
  view.stopInactiveDictation();
  await Promise.resolve();
  assert.equal(cancelled, 1, 'backgrounding after the prompt cancels before listening');
});

// The model loader strips ArkUI builders. Execute the actual bound callback against that same model.
function arkEvent(page, source, pattern, locals = {}) {
  const match = source.match(pattern);
  assert.ok(match, String(pattern));
  const { code } = esbuild.transformSync('(function () { return ' + match[1] + '; }).call(page)', { loader: 'ts' });
  return runInNewContext(code, { page, ...locals });
}

test('OHOS thread tools do not open an unbound or disconnected project, including after an inspector sheet closes', async () => {
  const { ThreadDetailPage } = await loadNativeModule('features/thread/ThreadDetailPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new ThreadDetailPage();
  const project = { ...homeFixture().home.projects[0], supportsPullRequests: true, supportsIssues: false };
  page.state = homeFixture({ home: { projects: [project], canRead: { connected: true } } });
  page.thread = { environmentId: 'connected', id: 'thread' };
  page.detail = { projectId: project.id };
  page.aboutToAppear();
  const source = readFileSync(resolve(etsRoot, 'features/thread/ThreadDetailPage.ets'), 'utf8');
  const dismiss = arkEvent(page, source, /\.bindSheet\(\$\$this\.inspectorSheet,[^]*?onDisappear: (\(\): void => \{[^]*?\n\s*\}) \}\)/);
  const calls = [];
  page.openTools = (...args) => calls.push(args);
  page.tools('issues'); page.tools('pull-requests');
  assert.deepEqual(calls, [['pull-requests', 'connected', 'thread', '', 0, 'project']]);
  page.inspectorSheet = true;
  page.tools('pull-requests');
  assert.equal(page.inspectorSheet, false);
  assert.equal(page.pendingTool, 'pull-requests');
  page.state.home.projects = [{ ...project, environmentId: 'other' }];
  dismiss();
  assert.equal(page.pendingTool, '');
  assert.equal(calls.length, 1, 'losing the project while closing the inspector must cancel navigation');
  page.state.home.projects = [project];
  page.inspectorSheet = true;
  page.tools('pull-requests');
  assert.equal(calls.length, 1);
  dismiss();
  dismiss();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], calls[0]);
  page.state.network = 'offline';
  page.tools('pull-requests');
  assert.equal(calls.length, 2);
  for (const name of ['pull-requests', 'issues']) assert.ok(source.includes("if (this.toolProjectId('" + name + "'))"));
});

test('OHOS home row menu and swipe reveal actions without submitting and guard stale, denied or duplicate taps', async () => {
  const timers = new Map();
  let next = 0;
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', { ConfigurationConstant: {}, resourceManager: {},
    setTimeout(callback, ms) { assert.ok(ms > 0 && ms <= 10000); timers.set(++next, callback); return next; },
    clearTimeout(id) { timers.delete(id); } }, true);
  const page = new ThreadListPage();
  const thread = { key: 'one', id: 't', environmentId: 'connected', projectId: 'project', title: 'Deploy', archived: false };
  page.state = homeFixture({ home: { threads: [thread], canOperate: { connected: true }, threadSettlementSupported: { connected: true } } });
  const calls = [];
  const pending = Promise.withResolvers();
  page.bridge = { collapsedGroups: () => [], chat: command => { calls.push(command); return pending.promise; } };
  page.aboutToAppear();
  const actions = row => Array.from(page.rowActions(row));
  assert.deepEqual(actions(thread), ['settle', 'archive']);
  assert.deepEqual(actions({ ...thread, settled: true }), ['unsettle', 'archive']);
  assert.deepEqual(actions({ ...thread, archived: true }), ['restore']);
  assert.equal(calls.length, 0);
  page.state.home.threadSettlementSupported.connected = false;
  assert.deepEqual(actions(thread), ['archive']);
  await page.runRowAction(thread, 'settle');
  page.state.home.threadSettlementSupported.connected = true;
  page.state.home.canOperate.connected = false;
  await page.runRowAction(thread, 'archive');
  assert.ok(page.feedback);
  page.state.home.canOperate.connected = true;
  page.state.network = 'offline';
  await page.runRowAction(thread, 'archive');
  page.state.network = 'online';
  await page.runRowAction(thread, 'restore');
  assert.equal(calls.length, 0);
  const first = page.runRowAction(thread, 'settle');
  await page.runRowAction(thread, 'archive');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, 'settle');
  assert.equal(calls[0].environmentId, 'connected');
  assert.equal(calls[0].threadId, 't');
  pending.reject(new Error('sensitive detail')); await first;
  assert.ok(page.feedback && !page.feedback.includes('sensitive'));
  assert.deepEqual(actions(thread), ['settle', 'archive']);
  const source = readFileSync(resolve(etsRoot, 'features/thread/ThreadListPage.ets'), 'utf8');
  assert.doesNotMatch(source, /onAction:|onEnterActionArea:/);
  assert.match(source, /\.bindMenu\(this\.threadMenu\(row\.thread\)\)/);
  page.toggleProject(page.source.getData(0).key);
  const row = page.source.getData(1);
  const reveal = arkEvent(page, source, /\.swipeAction\(\{ end: (\(\): void => \{[^}]*\}) \}\)/, { row });
  let revealed;
  page.swipeActions = value => { revealed = value; };
  const run = page.runRowAction.bind(page);
  let submitted;
  page.runRowAction = (...args) => (submitted = run(...args));
  const tap = (builder, value, kind) => {
    const body = source.split('@Builder ' + builder + '(')[1].split('@Builder')[0];
    const click = arkEvent(page, body, /\.onClick\((\(\): void => \{[^}]*\})\)/, { thread: value, kind });
    click();
    return submitted;
  };
  page.bridge.chat = async command => calls.push(command);
  const update = changes => {
    page.state.home = { ...page.state.home, threads: [{ ...row.thread, ...changes }] };
    page.refreshRows();
  };
  page.includeArchived = true;
  for (const [kind, changes] of [['settle', { settled: true }], ['unsettle', { settled: false }],
    ['archive', { archived: true }], ['restore', { archived: false }]]) {
    const before = calls.length;
    reveal();
    assert.strictEqual(revealed, row.thread, 'swipe must target the current row, including after a snapshot');
    assert.equal(calls.length, before);
    await tap('swipeActions', revealed, kind);
    assert.equal(calls.length, before + 1);
    assert.deepEqual({ ...calls.at(-1) }, { kind, environmentId: 'connected', threadId: 't' });
    assert.equal(page.feedback, '');
    update({ title: kind });
    await tap('threadMenu', row.thread, kind);
    assert.equal(calls.length, before + 1, 'RPC success and an unrelated update must not unlock the row');
    assert.equal(page.canRunRowAction(row.thread), false);
    update(changes);
    assert.equal(page.canRunRowAction(row.thread), true);
    assert.equal(timers.size, 0);
  }
  await tap('threadMenu', row.thread, 'archive');
  assert.equal(calls.at(-1).kind, 'archive');
  assert.equal(timers.size, 1);
  timers.values().next().value();
  assert.equal(page.canRunRowAction(row.thread), true, 'missing shell update must not leave the row locked forever');
  await tap('threadMenu', row.thread, 'archive');
  page.aboutToDisappear();
  assert.equal(timers.size, 0);
});

test('OHOS archive refresh restores an archived row after the live shell removed it', async () => {
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', {
    ConfigurationConstant: {}, resourceManager: {},
  }, true);
  const active = { key: 'connected:thread', id: 'thread', environmentId: 'connected', projectId: 'project',
    projectTitle: 'Project', environmentLabel: 'Environment', title: 'Archive fixture', at: 1, archived: false };
  const archived = { ...active, archived: true };
  const page = new ThreadListPage();
  page.state = homeFixture({ home: { threads: [active], canRead: { connected: true }, canOperate: { connected: true } } });
  let archivedPresent = false;
  const calls = [];
  const bridge = {
    collapsedGroups: () => [],
    async chat(command) {
      calls.push(command);
      if (command.kind === 'archive') { archivedPresent = true; page.state.home.threads = []; }
      if (command.kind === 'restore') { archivedPresent = false; page.state.home.threads = [active]; }
    },
    async setShowArchived(enabled) {
      page.state.home.threads = enabled ? (archivedPresent ? [archived] : [active]) : (archivedPresent ? [] : [active]);
    },
    async refreshArchived() { await bridge.setShowArchived(true); },
  };
  page.bridge = bridge;
  page.aboutToAppear();
  await page.runRowAction(active, 'archive');
  assert.deepEqual(page.state.home.threads, []);
  await page.archivedChanged(true);
  page.refreshRows();
  page.toggleProject(page.source.getData(0).key);
  assert.deepEqual(Array.from(page.homeRows.values()).filter(row => row.thread).map(row => row.thread.id), ['thread']);
  assert.deepEqual(Array.from(page.rowActions(archived)), ['restore']);
  await page.runRowAction(archived, 'restore');
  page.refreshRows();
  assert.equal(page.state.home.threads[0].archived, false);
  assert.deepEqual(Array.from(page.rowActions(active)), ['archive']);
  assert.deepEqual(calls.map(command => command.kind), ['archive', 'restore']);
});

test('home keeps archived and search controls recoverable and uses explicit environment navigation', async () => {
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new ThreadListPage();
  const archived = { key: 'archived', id: 'thread', title: 'Archived fixture', projectId: 'project', projectTitle: 'Project',
    environmentId: 'connected', environmentLabel: 'Environment', at: 1, archived: true, unread: false, status: 'idle' };
  page.state = homeFixture({ home: { threads: [archived] } });
  page.refreshRows();
  assert.equal(page.hasHomeRows, true);
  assert.equal(page.visibleCount, 1);
  assert.equal(page.source.getData(0).count, 0);
  page.toggleProject(page.source.getData(0).key);
  page.includeArchived = true;
  page.refreshRows();
  assert.equal(page.source.totalCount(), 2);
  assert.equal(page.source.getData(1).thread.id, archived.id);
  page.query = 'no match';
  page.refreshRows();
  assert.equal(page.hasHomeRows, true);
  assert.equal(page.visibleCount, 0);
  page.state = homeFixture({ home: { threads: [], projects: [], canRead: { connected: true }, archivedStatus: 'ready' } });
  page.includeArchived = false;
  page.query = '';
  page.refreshRows();
  assert.equal(page.hasHomeRows, true, 'a connected readable environment keeps the archive control when the home list is empty');
  assert.equal(page.visibleCount, 0);
  page.includeArchived = true;
  page.state.home.threads = [archived];
  page.refreshRows();
  assert.equal(page.source.getData(0).thread, undefined);
  assert.equal(page.source.getData(1).thread.id, archived.id, 'archived rows remain reachable after enabling the switch');
  page.state = homeFixture({ environments: [{ id: 'connected', phase: 'disconnected' }], home: { threads: [], projects: [] } });
  let openedEnvironments = 0;
  page.openEnvironments = () => openedEnvironments++;
  page.emptyAction();
  assert.equal(openedEnvironments, 1);
  page.state = homeFixture({ pairingRequested: true });
  let paired = 0;
  page.pair = () => paired++;
  page.emptyAction();
  assert.equal(paired, 1);
  page.state = homeFixture({ home: { canOperate: { connected: true } } });
  page.emptyAction();
  assert.equal(page.newThread, true);
  assert.equal(page.project.id, 'project');
  page.state = homeFixture({ network: 'offline' });
  assert.equal(page.statusLine(), 'Offline. Cached threads are still available.');
  page.state = homeFixture({ home: { syncing: true } });
  assert.equal(page.statusLine(), '1 of 1 environments connected · Syncing…');
  const source = readFileSync(resolve(etsRoot, 'features/thread/ThreadListPage.ets'), 'utf8');
  assert.match(source, /if \(this\.hasHomeRows\)/);
  assert.match(source, /if \(this\.query\.trim\(\) === '' && !this\.includeArchived\)[\s\S]*?this\.emptyContent\(\)/);
  assert.doesNotMatch(source, /queryNavigationInfo/);
  assert.match(source, /Scroll\(\)[\s\S]*constraintSize\(\{ minHeight: '100%' \}\)/);
});

test('home header fixes the compact settings, environments and labeled overflow in every orientation', () => {
  const index = readFileSync(resolve(etsRoot, 'pages/Index.ets'), 'utf8');
  assert.match(index, /title\('T3 Code'\)\.titleMode\(NavigationTitleMode\.Mini\)\.hideBackButton\(true\)/);
  assert.match(index, /\.menus\(this\.homeMenus\(\)\)/);
  assert.match(index, /openEnvironments: \(\): void => \{ this\.stack\.pushPath\(\{ name: ENVIRONMENTS \}\); \}/);
  const menus = index.slice(index.indexOf('@Builder homeMenus()'), index.indexOf('@Builder pairSheet()'));
  assert.equal((menus.match(/Button\(\{ type: ButtonType\.Circle \}\)/g) ?? []).length, 3);
  for (const label of ['Settings', 'Environments', 'More']) assert.ok(menus.includes(`accessibilityText(this.i18n.text('${label}'))`));
  assert.equal((menus.match(/\.width\(44\)\.height\(44\)/g) ?? []).length, 3);
  assert.match(menus, /sys\.symbol\.ellipsis_circle/);
  assert.match(menus, /\.bindMenu\(this\.homeOverflowMenu\(\)/);
  const overflow = index.slice(index.indexOf('@Builder homeOverflowMenu()'), index.indexOf('@Builder homeMenus()'));
  assert.doesNotMatch(overflow, /Pull requests|Issues|PULL_REQUESTS|ISSUES/);
  assert.ok(overflow.includes("MenuItem({ content: this.i18n.text('Usage') })"));
  assert.ok(overflow.includes("accessibilityText(this.i18n.text('Usage'))"));
  assert.ok(overflow.includes('this.openDeveloper(USAGE)'));
  assert.equal((index.match(/hideBackButton\(true\)/g) ?? []).length, 1, 'destination back buttons remain native');
});

test('settings summaries reflect persisted theme and language without an empty selector', async () => {
  const { SettingsPage } = await loadNativeModule('features/settings/SettingsPage.ets', {
    ConfigurationConstant: {}, resourceManager: {}, bundleManager: {}, util: {},
  }, true);
  const page = new SettingsPage();
  page.i18n = { language: '', text: value => value };
  assert.equal(page.themeLabel, 'System');
  assert.equal(page.languageLabel, 'System');
  for (const [mode, label] of [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]) {
    page.theme = { mode };
    assert.equal(page.themeLabel, label);
  }
  for (const [locale, label] of [['en', 'English'], ['zh-CN', '简体中文'], ['pt-BR', 'Português (Brasil)'], ['', 'System']]) {
    page.i18n.language = locale;
    assert.equal(page.languageLabel, label);
  }
});

test('settings choice sheets await persistence, block duplicates and retain errors for retry', async () => {
  const { SettingsPage } = await loadNativeModule('features/settings/SettingsPage.ets', {
    ConfigurationConstant: {}, resourceManager: {}, bundleManager: {}, util: {},
  }, true);
  const page = new SettingsPage();
  page.visible = true;
  const saved = deferred();
  const calls = [];
  page.i18n = { language: '', text: value => value, async setLanguage(locale) { this.language = locale; } };
  page.theme = { mode: 'system', async setMode(mode) { calls.push(mode); await saved.promise; this.mode = mode; } };
  page.openPanel('appearance');
  const pending = page.selectTheme('dark');
  assert.equal(page.busy, true);
  assert.equal(page.showPanel, true);
  assert.equal(page.themeLabel, 'System');
  await page.selectTheme('light');
  assert.deepEqual(calls, ['dark']);
  saved.resolve();
  await pending;
  assert.equal(page.busy, false);
  assert.equal(page.showPanel, false);
  assert.equal(page.themeLabel, 'Dark');
  page.openPanel('appearance');
  page.theme.setMode = async () => { throw new Error('fixture persistence failure'); };
  await page.selectTheme('light');
  assert.equal(page.showPanel, true);
  assert.equal(page.feedback, 'Could not save the theme preference.');
  assert.equal(page.busy, false);
  page.openPanel('language');
  assert.equal(page.feedback, '');
  await page.selectLanguage('zh-CN');
  assert.equal(page.languageLabel, '简体中文');
  assert.equal(page.showPanel, false);
  page.openPanel('language');
  page.i18n.setLanguage = async () => { throw new Error('fixture language failure'); };
  await page.selectLanguage('en');
  assert.equal(page.showPanel, true);
  assert.equal(page.feedback, 'Could not save the language preference.');
});

test('settings cloud panel retains validation and configuration errors without changing tenants on entry', async () => {
  const { SettingsPage } = await loadNativeModule('features/settings/SettingsPage.ets', {
    ConfigurationConstant: {}, resourceManager: {}, bundleManager: {}, util: {},
  }, true);
  const page = new SettingsPage();
  page.visible = true;
  page.i18n = { language: '', text: value => value };
  const calls = [];
  page.bridge = { async configureCloud(config) { calls.push(config); } };
  page.openPanel('cloud');
  assert.equal(calls.length, 0);
  page.clerkKey = 'invalid fixture';
  await page.saveCloud();
  assert.equal(calls.length, 0);
  assert.equal(page.feedback, 'Check the public tenant settings.');
  assert.equal(page.showPanel, true);
  page.clerkKey = 'pk_test_fixture';
  page.relayUrl = 'https://tenant.invalid';
  page.clerkTemplate = 't3-relay';
  await page.saveCloud();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].relayUrl, 'https://tenant.invalid');
  assert.equal(calls[0].clerkPublishableKey, 'pk_test_fixture');
  assert.equal(page.feedback, 'Cloud settings saved. Sign in again.');
  page.bridge.configureCloud = async () => { throw new Error('fixture configuration failure'); };
  await page.saveCloud();
  assert.equal(page.feedback, 'Check the public tenant settings.');
  assert.equal(page.busy, false);
  assert.equal(page.showPanel, true);
});

test('developer home entries open pairing when there is no environment', async () => {
  const { Index } = await loadNativeModule('pages/Index.ets', { KeyboardAvoidMode: { OFFSET: 0 },
    window: {}, ConfigurationConstant: {}, resourceManager: {},
    NavPathStack: class { paths = []; pushPath(path) { this.paths.push(path); } } }, true);
  const page = new Index();
  for (const name of ['pull-requests', 'issues', 'usage']) {
    page.pairing = false;
    page.openDeveloper(name);
    assert.equal(page.pairing, true);
    assert.equal(page.stack.paths.length, 0);
  }
  page.state.activeId = 'fixture';
  page.pairing = false;
  page.openDeveloper('usage');
  assert.equal(page.pairing, true, 'an orphaned active id cannot select a host');
  page.state.environments = [{ id: 'fixture', phase: 'disconnected' }];
  page.pairing = false;
  page.openDeveloper('usage');
  assert.equal(page.stack.paths.pop().name, 'environments');
  page.state.environments = [{ id: 'fixture', phase: 'connected' }];
  page.openDeveloper('usage');
  assert.equal(page.stack.paths[0].param.environmentId, 'fixture');
  assert.equal(page.pairing, false);
});

test('opening an existing parent reuses history without confusing threads on other environments', async () => {
  const { Index } = await loadNativeModule('pages/Index.ets', { KeyboardAvoidMode: { OFFSET: 0 },
    window: {}, ConfigurationConstant: {}, resourceManager: {}, NavPathStack: class {
      paths = [];
      pushPath(path) { this.paths.push(path); }
      getAllPathName() { return this.paths.map(path => path.name); }
      getParamByIndex(i) { return this.paths[i].param; }
      popToIndex(i) { this.paths.length = i + 1; }
    } }, true);
  const page = new Index();
  const parent = { environmentId: 'first', id: 'shared' };
  page.open(parent);
  page.open({ ...parent, environmentId: 'second' });
  assert.equal(page.stack.paths.length, 2);
  page.open({ environmentId: 'second', id: 'grandchild' });
  page.open(parent);
  page.open(parent);
  assert.equal(page.stack.paths.length, 1);
  assert.equal(page.stack.paths[0].param, parent);
});

test('PR list distinguishes host tool failures, permissions and recoverable connections', async () => {
  const { PullRequestListPage } = await loadNativeModule('features/pullrequests/PullRequestListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new PullRequestListPage();
  page.environmentId = 'fixture';
  page.visible = true;
  page.i18n = { text: value => value };
  for (const [failure, expected] of [['cli-missing', /CLI/], ['permission', /Access denied/], ['connection', /Reconnect/], [undefined, /^$/]]) {
    page.bridge = { async developer() { return { entries: [], errors: [], providers: [], failure }; } };
    await page.load();
    assert.match(page.feedback, expected);
    assert.equal(page.busy, false);
  }
});

test('PR comments share capability gating and successful retries clear old feedback', async () => {
  const { PullRequestDetailPage } = await loadNativeModule('features/pullrequests/PullRequestDetailPage.ets', {}, true);
  const page = new PullRequestDetailPage();
  page.reload = async () => {};
  page.detail = { ...page.detail, capabilities: { comment: false, review: { verdicts: ['approve'] } },
    viewerPermissions: { comment: true, verdicts: ['approve'] } };
  const calls = [];
  page.bridge = { async developer(command) { calls.push(command); return { ok: true }; } };
  page.commentText = 'New comment';
  assert.equal(page.canComment(), false);
  await page.comment();
  assert.equal(calls.length, 0);
  page.detail.capabilities.comment = true;
  assert.equal(page.canComment(), true);
  page.feedback = 'Old error';
  await page.comment();
  assert.equal(page.feedback, '');
  assert.equal(page.commentText, '');
  page.feedback = 'Old error';
  await page.approve();
  assert.equal(page.feedback, '');
  assert.deepEqual(calls.map(call => call.kind), ['pull-request-comment', 'pull-request-approve']);
  page.busy = true;
  assert.equal(page.canComment(), false);
});

test('cancellation failures settle an unbounded pending developer request', async () => {
  const { RuntimeBridge } = await loadNativeModule('bridge/RuntimeBridge.ets', {});
  const bridge = new RuntimeBridge();
  const pending = bridge.requests.create(0);
  const settled = assert.rejects(pending.result, /Operation cancelled/);
  bridge.request = () => ({ result: Promise.reject(new Error('runtime unavailable')) });
  await assert.rejects(bridge.cancelDeveloper(pending.commandId), /runtime unavailable/);
  assert.equal(bridge.requests.size, 0);
  await settled;
});

test('list reorders publish coherent rows without duplicate keys at any notification', async () => {
  const { ListSource } = await loadNativeModule('features/thread/ListSource.ets', {});
  const source = new ListSource();
  const notices = [];
  const snapshot = kind => {
    const keys = Array.from({ length: source.totalCount() }, (_, index) => source.getData(index).key);
    assert.equal(new Set(keys).size, keys.length, `duplicate keys during ${kind}`);
    notices.push([kind, keys]);
  };
  source.registerDataChangeListener({ onDataReloaded: () => snapshot('reload'), onDataAdd: () => snapshot('add'),
    onDataDelete: () => snapshot('delete'), onDataChange: () => snapshot('change') });
  const a = { key: 'a' }, b = { key: 'b' }, c = { key: 'c' };
  source.replace([a, b, c], row => row.key);
  notices.length = 0;
  source.replace([c, a, b], row => row.key);
  assert.deepEqual(notices, [['reload', ['c', 'a', 'b']]]);
  notices.length = 0;
  source.replace([c, { key: 'a', revision: 2 }, { key: 'd' }], row => row.key);
  assert.equal(notices.some(([kind]) => kind === 'reload'), false, 'ordinary add/delete/change stays incremental');
  assert.deepEqual(notices.at(-1)[1], ['c', 'a', 'd']);
});

test('cloud account UI hides an unconfigured service and requires explicit expansion while signed out', async () => {
  const { EnvironmentsPage } = await loadNativeModule('features/connection/EnvironmentsPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new EnvironmentsPage();
  page.state.cloud = 'failed';
  assert.equal(page.accountMode(), 'hidden');
  page.state.cloudConfigured = true;
  assert.equal(page.accountMode(), 'entry');
  page.accountExpanded = true;
  assert.equal(page.accountMode(), 'account');
  page.accountExpanded = false;
  for (const state of ['signed-in', 'waiting', 'signing-in']) { page.state.cloud = state; assert.equal(page.accountMode(), 'account'); }
  page.state.cloud = 'signed-out';
  assert.equal(page.accountMode(), 'entry');
  page.state.cloudConfigured = false;
  assert.equal(page.accountMode(), 'hidden');
});

test('cloud availability reflects the configuration actually passed to the worker', async () => {
  const messages = [];
  const { RuntimeBridge } = await loadNativeModule('bridge/RuntimeBridge.ets', { worker: { ThreadWorker: class { postMessage(command) { messages.push(command); } } },
    setTimeout: () => 1, clearTimeout() {}, ConfigurationConstant: {}, resourceManager: {} });
  const bridge = new RuntimeBridge(); bridge.context = { filesDir: '/sandbox', cacheDir: '/cache' };
  bridge.getCloudConfig = () => ({ clerkPublishableKey: '', clerkTemplate: 't3-relay', relayUrl: '' });
  bridge.start();
  assert.equal(bridge.state.cloudConfigured, false);
  bridge.instance = undefined;
  bridge.getCloudConfig = () => ({ clerkPublishableKey: 'fixture-public-key', clerkTemplate: 'fixture', relayUrl: 'https://fixture.invalid' });
  bridge.start();
  assert.equal(bridge.state.cloudConfigured, true);
  assert.equal(messages.at(-1).cloudConfig.clerkTemplate, 'fixture');
});

test('live work titles hide private reasoning and keep public command titles concise', async () => {
  const { CollapsibleWorkLog } = await loadNativeModule('features/thread/components/CollapsibleWorkLog.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new CollapsibleWorkLog(); page.i18n = { text: (value, args) => value.replace('%1$s', args?.[0] ?? '') };
  const entry = { key: 'thought', kind: 'reasoning', label: 'Reasoning', detail: '**Checking source positions**\nFurther provider summary', status: 'running' };
  assert.equal(page.activityTitle(entry), 'Thinking');
  assert.equal(page.activityTitle({ ...entry, detail: '' }), 'Thinking');
  assert.equal(page.activityTitle({ ...entry, status: 'starting', label: 'Starting…' }), 'Starting…');
  assert.equal(page.activityTitle({ ...entry, status: 'waiting', label: 'Waiting' }), 'Waiting');
  assert.equal(page.activityTitle({ ...entry, status: 'completed' }), 'Reasoning');
  assert.equal(page.activityTitle({ ...entry, kind: 'command_execution', label: 'Checking links', detail: 'fixture command' }), 'Checking links');
  assert.equal(page.activityTitle({ ...entry, kind: 'command_execution', label: 'Command', program: 'node' }), 'Running node');
  page.work = [entry, ...Array.from({ length: 8 }, (_, index) => ({ key: `command-${index}`, kind: 'command_execution',
    label: 'Command', detail: 'fixture', status: 'completed' }))];
  page.live = false;
  const summaries = page.summaryEntries();
  assert.equal(summaries.length, 2, 'one collapsed group shows only the latest summary and aggregate operations');
  assert.equal(summaries[0].key, entry.key);
  assert.equal(summaries[1].detail, '8');
  assert.equal(page.activityTitle(summaries[1]), '8 commands');
  page.live = true; page.activity = [entry, { ...entry, key: 'active', kind: 'command_execution', label: 'Running command', detail: '' }];
  assert.deepEqual(page.summaryEntries().map(value => value.key), ['thought', 'active']);
  assert.equal(page.expanded, false);
});

test('collapsed work shows all image previews in stable pairs independently of disclosure', async () => {
  const { CollapsibleWorkLog } = await loadNativeModule('features/thread/components/CollapsibleWorkLog.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const log = new CollapsibleWorkLog();
  log.work = [{ kind: 'dynamic_tool', images: [{key: 'one'}] },
    { kind: 'reasoning', images: [{key: 'private'}] },
    { kind: 'dynamic_tool', images: [{key: 'two'}, {key: 'three'}] }];
  for (const expanded of [false, true]) {
    log.expanded = expanded;
    assert.deepEqual(Array.from(log.imageRows(), row => Array.from(row, image => image.key)), [['one', 'two'], ['three']]);
  }
  log.work = [{ kind: 'dynamic_tool', images: [{key: 'one'}] }];
  assert.equal(log.imageRows()[0].length, 1);
  log.work = [];
  assert.equal(log.imageRows().length, 0);
});

test('turn clock ticks once per five seconds only while mounted, visible and active', async () => {
  const timers = new Map();
  let counter = 0;
  const { MessageList } = await loadNativeModule('features/thread/components/MessageList.ets', {
    ConfigurationConstant: {}, resourceManager: {}, Scroller: class { scrollToIndex() {} },
    setTimeout(callback, delay) {
      assert.equal(delay, 5000);
      timers.set(++counter, callback);
      return counter;
    },
    clearTimeout(id) { timers.delete(id); },
  }, true);
  const list = new MessageList();
  list.i18n = { language: 'en-US', text: (source, args = []) => source.replace('%1$s', args[0] ?? '') };
  const completedAt = new Date(2026, 11, 16, 14, 3, 27).getTime();
  assert.equal(list.turnDurationLabel({ turnDurationMs: 128_000, turnCompletedAt: completedAt }),
    '12-16 14:03:27  Duration: 2m 8s');
  assert.equal(list.turnDurationLabel({ turnDurationMs: 128_000 }), 'Duration: 2m 8s');
  const row = { key: 'active', kind: 'work', work: [], revision: 1, turnRunningSince: 100 };
  list.rows = [{ key: 'history', kind: 'notice', turnStartedAt: 10, revision: 1 }];
  list.active = true;
  list.aboutToAppear();
  assert.equal(timers.size, 0);
  list.rows = [...list.rows, row];
  list.update();
  list.update();
  assert.deepEqual([...timers.keys()], [1], 'snapshot updates do not restart the clock');
  const tick = timers.get(1);
  timers.delete(1);
  list.now = 0;
  tick();
  assert.ok(list.now > 0);
  assert.deepEqual([...timers.keys()], [2]);
  list.galleryOpen = true;
  list.syncTimer();
  assert.equal(timers.size, 0);
  list.galleryOpen = false;
  list.syncTimer();
  assert.equal(timers.size, 1);
  list.active = false;
  list.syncTimer();
  assert.equal(timers.size, 0);
  list.active = true;
  list.syncTimer();
  assert.equal(timers.size, 1);
  list.rows = [{ ...row, revision: 2, turnRunningSince: undefined, turnDurationMs: 5000 }];
  list.update();
  assert.equal(timers.size, 0);
  list.rows = [row];
  list.update();
  assert.equal(timers.size, 1);
  list.aboutToDisappear();
  list.syncTimer();
  assert.equal(timers.size, 0);
});

test('work entry disclosure is independent, survives streamed rows and defaults new commands to collapsed', async () => {
  const { MessageList } = await loadNativeModule('features/thread/components/MessageList.ets', {
    ConfigurationConstant: {}, resourceManager: {}, Scroller: class { scrollToIndex() {} }, ScrollAlign: { END: 1 },
  }, true);
  const page = new MessageList();
  const entry = key => ({ key, kind: 'command_execution', label: 'Command', summary: 'node check.mjs', detail: 'node check.mjs', status: 'running' });
  const row = { key: 'work:a', revision: 1, kind: 'work', work: [entry('a'), entry('b')], text: '' };
  page.rows = [row]; page.update();
  const cell = page.cells[0];
  assert.deepEqual(Array.from(cell.expandedEntries), []);
  cell.expanded = true;
  page.toggleEntry(cell, 'a');
  assert.deepEqual(Array.from(cell.expandedEntries), ['a']);
  page.rows = [{ ...row, revision: 2, work: [{ ...entry('a'), status: 'completed' }, entry('b'), entry('c')] }];
  page.update();
  assert.strictEqual(page.cells[0], cell);
  assert.deepEqual(Array.from(cell.expandedEntries), ['a'], 'output updates and new entries do not expand siblings');
  cell.expanded = false;
  cell.expanded = true;
  assert.deepEqual(Array.from(cell.expandedEntries), ['a'], 'reopening a group preserves deliberate per-entry choices');
  page.toggleEntry(cell, 'b');
  page.toggleEntry(cell, 'a');
  assert.deepEqual(Array.from(cell.expandedEntries), ['b']);
  page.toggleEntry(cell, 'missing');
  assert.deepEqual(Array.from(cell.expandedEntries), ['b'], 'stale clicks cannot add missing entries');
});

test('command output ignores recycled responses, refreshes on completion and retries only the selected item', async () => {
  const { CommandOutput } = await loadNativeModule('features/thread/components/CommandOutput.ets',
    { ConfigurationConstant: {}, resourceManager: {} }, true);
  const pending = [];
  const view = new CommandOutput();
  view.environmentId = 'environment';
  view.threadId = 'source'; view.itemId = 'cmd'; view.status = 'running';
  view.bridge = { developer(command) { const call = { ...deferred(), command }; pending.push(call); return call.promise; } };
  view.aboutToAppear();
  assert.equal(pending[0].command.kind, 'command-output');
  assert.equal(pending[0].command.input.threadId, 'source');
  assert.equal(pending[0].command.input.itemId, 'cmd');
  view.status = 'completed';
  const refresh = view.load();
  pending[1].resolve({ output: 'done' }); await refresh;
  pending[0].resolve({ output: 'stale' }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.output, 'done');
  const failed = view.load(); pending[2].reject(new Error('fixture')); await failed;
  assert.equal(view.failed, true);
  const retry = view.load(); view.aboutToDisappear(); pending[3].resolve({ output: 'late' }); await retry;
  assert.equal(view.output, '');
});

test('Markdown clicks open host text and isolated documents and discard obsolete navigation results', async () => {
  const { MarkdownView } = await loadNativeModule('features/thread/components/MarkdownView.ets', {
    ConfigurationConstant: {}, resourceManager: {}, pasteboard: {}, webview: { WebviewController: class {} },
  }, true);
  const page = new MarkdownView();
  page.i18n = { text: value => value };
  page.environmentId = 'fixture-environment'; page.threadId = 'fixture-thread'; page.workspaceRoot = '/workspace';
  const requests = [], opened = [];
  page.getUIContext = () => ({ getHostContext: () => ({ async openLink(url) { opened.push(url); } }) });
  const file = { relativePath: 'src/main.rs', contents: 'pub fn main() {}', lines: [] };
  page.bridge = { async developer(command) { requests.push(command); return { kind: 'file', file, line: 42 }; } };
  await page.open('src/main.rs#L42');
  assert.equal(page.preview, true);
  assert.equal(page.previewFile, file);
  assert.equal(page.previewLine, 42);
  assert.equal(requests[0].kind, 'markdown-link');
  assert.equal(requests[0].input.workspaceRoot, '/workspace');
  page.clearPreview();
  page.bridge = { async developer() { return { kind: 'url', preview: 'html', name: 'report.html', url: 'https://fixture.invalid/report' }; } };
  await page.open('/tmp/report.html');
  assert.equal(page.previewUrl, 'https://fixture.invalid/report');
  assert.equal(page.previewKind, 'html');
  assert.equal(opened.length, 0, 'HTML stays in an isolated document view');
  page.clearPreview();
  page.bridge = { async developer() { return { kind: 'url', url: 'https://example.test/' }; } };
  await page.open('https://example.test');
  assert.deepEqual(opened, ['https://example.test/']);
  const pending = deferred();
  page.bridge = { developer() { return pending.promise; } };
  const opening = page.open('/tmp/old.json');
  page.aboutToDisappear();
  pending.resolve({ kind: 'file', file, line: 1 });
  await opening;
  assert.equal(page.preview, false);
  assert.equal(page.previewFile, undefined);
  assert.equal(page.previewUrl, '');
});

test('Markdown assistant text enables local selection and cross-node copying without removing link handlers', () => {
  const source = readFileSync(resolve(etsRoot, 'features/thread/components/MarkdownView.ets'), 'utf8');
  assert.match(source, /import \{[^}]*SelectionContainer[^}]*SelectionContainerAttribute[^}]*SelectionContainerTextJoinStyle[^}]*\} from '@kit\.ArkUI';/s);
  assert.match(source, /SelectionContainer\(\)[\s\S]*?\.copyOption\(CopyOptions\.LocalDevice\)/);
  assert.match(source, /\.textJoinStyle\(SelectionContainerTextJoinStyle\.NEWLINE\)/);
  const inline = source.split('@Builder inline(')[1].split('private columnCount')[0];
  assert.match(inline, /\.copyOption\(CopyOptions\.LocalDevice\)/);
  assert.match(inline, /\.onClick\(\(\): void => \{ void this\.open\(span\.url\); \}\)/);
  const code = source.split("} else if (node.kind === 'code')")[1].split("} else if (node.kind === 'quote')")[0];
  assert.match(code, /\.copyOption\(CopyOptions\.LocalDevice\)/);
  assert.match(code, /Scroll\(\) \{/);
});

test('image rerenders preserve pending requests and open previews until the target changes', async t => {
  const { MessageAttachmentView } = await loadNativeModule('features/thread/components/MessageAttachmentView.ets',
    { ConfigurationConstant: {}, resourceManager: {} }, true);
  const { RuntimeBridge } = await loadNativeModule('bridge/RuntimeBridge.ets', {});
  const view = new MessageAttachmentView();
  t.after(() => view.aboutToDisappear());
  view.bridge = new RuntimeBridge();
  const calls = [];
  view.bridge.developer = () => {
    const call = deferred();
    calls.push(call);
    return call.promise;
  };
  view.attachment = { id: 'first', name: 'image.png', type: 'image', mimeType: 'image/png', sizeBytes: 0 };
  view.aboutToAppear();
  for (const [index, change] of [
    { attachment: { ...view.attachment, id: 'second' } },
    { markdownSource: 'images/first.png' },
    { markdownSource: 'images/second.png' },
    { toolItemId: 'first-tool' },
    { toolItemId: 'second-tool' },
    { toolImageIndex: 1 },
  ].entries()) {
    view.attachment = { ...view.attachment };
    view.changed();
    assert.equal(calls.length, index + 1, 'same target keeps its pending request');
    const url = 'https://fixture.invalid/' + index;
    calls[index].resolve({ url, expiresAt: Date.now() + 60000 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(view.source, url);
    view.finish(view.request, false);
    await view.load(true);
    view.attachment = { ...view.attachment, name: 'updated.png' };
    view.changed();
    assert.equal(view.source, url);
    assert.equal(view.preview, true);
    assert.equal(calls.length, index + 1);
    Object.assign(view, change);
    view.changed();
    assert.equal(view.source, '');
    assert.equal(view.preview, false);
    assert.equal(calls.length, index + 2);
  }
  const count = calls.length;
  view.retry();
  assert.equal(calls.length, count + 1, 'explicit retry forces a new request');
});

test('message images keep source ownership across disappearance, retry and all image transports', async () => {
  const { MessageAttachmentView } = await loadNativeModule('features/thread/components/MessageAttachmentView.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const { RuntimeBridge } = await loadNativeModule('bridge/RuntimeBridge.ets', {});
  const page = new MessageAttachmentView();
  page.bridge = new RuntimeBridge();
  const requests = [];
  const first = deferred();
  const second = deferred();
  page.environmentId = 'fixture-environment';
  page.threadId = 'fixture-thread';
  page.workspaceRoot = '/workspace';
  page.attachment = { id: 'fixture-image', name: 'result.png', type: 'image', mimeType: 'image/png', sizeBytes: 12 };
  page.bridge.developer = command => { requests.push(command); return requests.length === 1 ? first.promise : second.promise; };
  page.aboutToAppear();
  assert.equal(requests[0].kind, 'attachment-preview');
  assert.equal(requests[0].environmentId, 'fixture-environment');
  page.aboutToDisappear();
  assert.equal(page.bridge.imageLoads, 0, 'unmount frees the slot before the obsolete RPC returns');
  page.aboutToAppear();
  assert.equal(requests.length, 2, 'a recycled image view starts a fresh request');
  first.resolve({ url: 'https://fixture.invalid/old.png', expiresAt: Date.now() + 60000 });
  await first.promise;
  await Promise.resolve();
  assert.equal(page.source, '', 'obsolete image response cannot populate the recycled view');
  second.resolve({ url: 'https://fixture.invalid/current.png', expiresAt: Date.now() + 60000 });
  await second.promise;
  await Promise.resolve();
  assert.equal(page.source, 'https://fixture.invalid/current.png');
  page.finish(page.request, false);
  await page.load(true);
  assert.equal(page.preview, true);
  assert.equal(requests.length, 2, 'opening a valid image reuses its in-memory URL');
  page.aboutToDisappear();
  assert.equal(page.source, '');
  assert.equal(page.preview, false);
  page.markdownSource = 'images/output.png';
  page.bridge.developer = async command => { requests.push(command); throw new Error('fixture unavailable'); };
  await page.load(false);
  assert.equal(page.failed, true);
  assert.equal(requests.at(-1).kind, 'markdown-image-preview');
  assert.equal(requests.at(-1).input.workspaceRoot, '/workspace');
  page.toolItemId = 'fixture-tool';
  page.toolImageIndex = 1;
  page.bridge.developer = async command => { requests.push(command); return { url: 'https://fixture.invalid/tool.png', expiresAt: Date.now() + 60000 }; };
  page.retry();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.at(-1).kind, 'tool-image-preview');
  assert.equal(requests.at(-1).input.index, 1);
  assert.equal(page.failed, false);
  assert.equal(page.source, 'https://fixture.invalid/tool.png');
  page.aboutToDisappear();
});

function deferred() {
  let resolvePromise;
  let rejectPromise;
  const promise = new Promise((resolve, reject) => { resolvePromise = resolve; rejectPromise = reject; });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

function speechMocks({ capability = true, permission = { authResults: [0] }, createEngine, createCapturer } = {}) {
  const calls = { permissions: 0, engines: 0, capturers: 0, writes: [], states: [], texts: [] };
  globalThis.__nativeMocks = undefined;
  globalThis.canIUse = name => capability && [
    "SystemCapability.AI.SpeechRecognizer",
    "SystemCapability.Multimedia.Audio.Capturer",
  ].includes(name);
  const speechRecognizer = {
    createEngine: async options => {
      calls.engines++;
      calls.engineOptions = [...(calls.engineOptions ?? []), options];
      return createEngine ? createEngine(calls, options) : defaultEngine(calls);
    },
  };
  const audio = {
    createAudioCapturer: async options => {
      calls.capturers++;
      calls.captureOptions = options;
      if (createCapturer) return createCapturer(calls);
      return defaultCapturer(calls);
    },
    AudioSamplingRate: { SAMPLE_RATE_16000: 16000 },
    AudioChannel: { CHANNEL_1: 1 },
    AudioSampleFormat: { SAMPLE_FORMAT_S16LE: 1 },
    AudioEncodingType: { ENCODING_TYPE_RAW: 0 },
    SourceType: { SOURCE_TYPE_VOICE_RECOGNITION: 1 },
  };
  const abilityAccessCtrl = {
    GrantStatus: { PERMISSION_GRANTED: 0 },
    createAtManager: () => ({ requestPermissionsFromUser: async () => { calls.permissions++; return permission; } }),
  };
  return { calls, mocks: { speechRecognizer, audio, abilityAccessCtrl }, capability };
}

function defaultEngine(calls) {
  return {
    setListener(listener) { this.listener = listener; calls.listener = listener; },
    startListening(params) { calls.startParams = params; },
    writeAudio(sessionId, frame) { calls.writes.push({ sessionId, frame: new Uint8Array(frame) }); },
    finish(sessionId) { calls.finishSession = sessionId; this.listener?.onComplete(sessionId, "recognize complete"); },
    cancel(sessionId) { calls.cancelSession = sessionId; },
    shutdown() { calls.shutdowns = (calls.shutdowns ?? 0) + 1; },
  };
}

function defaultCapturer(calls) {
  return {
    on(type, callback) { calls.readData = callback; calls.onType = type; },
    off(type, callback) { calls.offReadData = { type, callback }; },
    async start() { calls.captureStarted = true; },
    async stop() { calls.captureStopped = (calls.captureStopped ?? 0) + 1; },
    async release() { calls.captureReleased = (calls.captureReleased ?? 0) + 1; },
  };
}

function setNativeMocks(mocks) {
  globalThis.__nativeMocks = mocks;
}

async function startListening(service, calls) {
  await service.start({}, "zh-CN", text => calls.texts.push(text), state => calls.states.push(state));
  assert.equal(calls.capturers, 0, "capture must wait for the recognizer onStart callback");
  calls.listener.onStart(calls.startParams.sessionId, "startListening success");
  await new Promise(resolve => setImmediate(resolve));
}

function pushAudio(calls, length, fill = 0x2a) {
  const bytes = new Uint8Array(length).fill(fill);
  calls.readData(bytes.buffer);
}

test("voice service reports unavailable when an exact required capability is missing", async (t) => {
  const setup = speechMocks({ capability: false });
  setNativeMocks(setup.mocks);
  const { default: VoiceDictationService } = await loadNativeModule("features/composer/VoiceDictationService.ets", setup.mocks);
  assert.equal(VoiceDictationService.available(), false);
  const service = new VoiceDictationService();
  t.after(() => service.dispose());
  await service.start({}, "zh-CN", () => {}, state => setup.calls.states.push(state));
  assert.equal(setup.calls.states.at(-1), "unavailable");
  assert.equal(setup.calls.permissions, 0);
  assert.equal(setup.calls.engines, 0);
});

test("voice service uses syscap availability and system locale before permission denial", async (t) => {
  const setup = speechMocks({ permission: { authResults: [-1] } });
  setup.mocks.i18n = { System: { getSystemLanguage: () => "zh-CN" } };
  setNativeMocks(setup.mocks);
  const { default: VoiceDictationService } = await loadNativeModule("features/composer/VoiceDictationService.ets", setup.mocks);
  assert.equal(VoiceDictationService.available(), true);
  assert.equal(VoiceDictationService.systemLanguage(), "zh-CN");
  assert.equal(VoiceDictationService.recognitionLanguage(), "zh-CN");
  const service = new VoiceDictationService();
  t.after(() => service.dispose());
  await service.start({}, VoiceDictationService.systemLanguage(), () => {}, state => setup.calls.states.push(state));
  assert.equal(setup.calls.states.at(-1), "denied");
  assert.equal(setup.calls.permissions, 1);
  assert.equal(setup.calls.engines, 0);
});

test("disposing while permission is pending prevents late engine creation", async (t) => {
  const permission = deferred();
  const setup = speechMocks({ permission: permission.promise });
  setNativeMocks(setup.mocks);
  const { default: VoiceDictationService } = await loadNativeModule("features/composer/VoiceDictationService.ets", setup.mocks);
  const service = new VoiceDictationService();
  t.after(() => service.dispose());
  const started = service.start({}, "zh-CN", () => {}, state => setup.calls.states.push(state));
  await Promise.resolve();
  await service.dispose();
  permission.resolve({ authResults: [0] });
  await started;
  assert.equal(setup.calls.engines, 0);
  assert.equal(setup.calls.capturers, 0);
});

test("stale offline voice engines cannot replace a newer session or a disposed service", async (t) => {
  const offline = deferred();
  const disposedOffline = deferred();
  let engineNumber = 0;
  const stale = { shutdowns: 0, shutdown() { this.shutdowns++; } };
  const disposedStale = { shutdowns: 0, shutdown() { this.shutdowns++; } };
  const setup = speechMocks({ createEngine: calls => {
    engineNumber++;
    if (engineNumber === 1) return offline.promise;
    if (engineNumber === 3) return disposedOffline.promise;
    return defaultEngine(calls);
  } });
  setNativeMocks(setup.mocks);
  const { default: VoiceDictationService } = await loadNativeModule('features/composer/VoiceDictationService.ets', setup.mocks);
  const service = new VoiceDictationService();
  t.after(() => service.dispose());
  const states = [];
  const first = service.start({}, 'zh-CN', () => {}, state => states.push(state));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(setup.calls.engines, 1);
  await service.cancel();
  const second = service.start({}, 'zh-CN', () => {}, state => states.push(state));
  offline.resolve(stale);
  await Promise.all([first, second]);
  assert.equal(stale.shutdowns, 1);
  assert.equal(states.includes('failed'), false);
  setup.calls.listener.onStart(setup.calls.startParams.sessionId);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(states.at(-1), 'listening');

  const disposed = new VoiceDictationService();
  const disposedStates = [];
  const pending = disposed.start({}, 'zh-CN', () => {}, state => disposedStates.push(state));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(setup.calls.engines, 3, 'one offline engine per attempt');
  await disposed.dispose();
  disposedOffline.resolve(disposedStale);
  await pending;
  assert.equal(disposedStale.shutdowns, 1);
  assert.deepEqual(disposedStates, ['starting']);
});

test('voice checks visibility before engine startup and uses one offline Mandarin engine on every locale', async t => {
  const { calls, mocks } = speechMocks({ createEngine: () => { throw new Error('offline unavailable'); } });
  const { default: Voice } = await loadNativeModule('features/composer/VoiceDictationService.ets', mocks);
  const service = new Voice();
  t.after(() => service.dispose());
  const errors = [];
  const start = visible => service.start({}, 'de-DE', () => {}, state => calls.states.push(state),
    reason => errors.push(reason), () => visible);
  await start(false);
  assert.equal(calls.engines, 0);
  assert.equal(calls.states.at(-1), 'idle');
  await start(true);
  assert.deepEqual(structuredClone(calls.engineOptions), [{ language: 'zh-CN', online: 1 }]);
  assert.deepEqual(errors, ['recognition-service-unavailable']);
});

test('voice ignores repeated recognizer starts and releases the previous page before another page records', async t => {
  const { calls, mocks } = speechMocks();
  const { default: Voice } = await loadNativeModule('features/composer/VoiceDictationService.ets', mocks);
  const first = new Voice();
  const second = new Voice();
  t.after(() => Promise.all([first.dispose(), second.dispose()]));
  const start = async service => {
    await service.start({}, 'zh-CN', () => {}, state => calls.states.push(state), () => {}, () => true, () => {});
    const fire = () => calls.listener.onStart(calls.startParams.sessionId);
    fire();
    fire();
    await new Promise(resolve => setImmediate(resolve));
    fire();
  };
  await start(first);
  assert.equal(calls.capturers, 1);
  await start(second);
  assert.equal(calls.captureReleased, 1);
  assert.equal(calls.capturers, 2);
  assert.equal(first.errorListener, undefined);
  assert.equal(first.levelListener, undefined);
  assert.equal(calls.states.at(-1), 'listening');
  await second.dispose();
  assert.equal(second.errorListener, undefined);
  assert.equal(second.levelListener, undefined);
});

test('voice reports capture failure once and only re-enables retry when cleanup completes', async t => {
  const release = deferred();
  const { calls, mocks } = speechMocks({ createCapturer: calls => ({
    ...defaultCapturer(calls), async start() { throw new Error('failed'); }, release: () => release.promise,
  }) });
  const { default: Voice } = await loadNativeModule('features/composer/VoiceDictationService.ets', mocks);
  const service = new Voice();
  t.after(() => service.dispose());
  const errors = [];
  const start = () => service.start({}, 'zh-CN', () => {}, state => calls.states.push(state), reason => errors.push(reason));
  await start();
  calls.listener.onStart(calls.startParams.sessionId);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.states.at(-1), 'finishing');
  calls.listener.onError(calls.startParams.sessionId, 1);
  release.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors, ['microphone-unavailable']);
  assert.equal(calls.states.at(-1), 'failed');
  await start();
  assert.equal(calls.engines, 2);
  calls.listener.onError(calls.startParams.sessionId, 1002200011);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors, ['microphone-unavailable', 'recognition-service-unavailable']);
});

test("failed capture start releases the capturer and shuts down the speech engine", async (t) => {
  const setup = speechMocks({ createCapturer: calls => ({
    ...defaultCapturer(calls),
    async start() { throw new Error("capture start failed"); },
  }) });
  setNativeMocks(setup.mocks);
  const { default: VoiceDictationService } = await loadNativeModule("features/composer/VoiceDictationService.ets", setup.mocks);
  const service = new VoiceDictationService();
  t.after(() => service.dispose());
  await startListening(service, setup.calls);
  await service.dispose();
  assert.ok(setup.calls.captureReleased >= 1);
  assert.ok(setup.calls.shutdowns >= 1);
  assert.ok(setup.calls.states.includes("failed"));
});

test('voice meter throttles real PCM, distinguishes silence from missing frames, and resets between attempts', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000 });
  const { calls, mocks } = speechMocks();
  const { default: VoiceDictationService } = await loadNativeModule('features/composer/VoiceDictationService.ets', mocks);
  const service = new VoiceDictationService();
  t.after(() => service.dispose());
  const levels = [];
  const listen = async () => {
    await service.start({}, 'zh-CN', () => {}, () => {}, undefined, undefined, level => levels.push(level));
    calls.listener.onStart(calls.startParams.sessionId);
    await new Promise(resolve => setImmediate(resolve));
  };
  await listen();
  assert.equal(service.listeningStartedAt(), 10_000);
  t.mock.timers.tick(1999);
  assert.equal(service.noAudioDelay(), 1);
  pushAudio(calls, 0);
  t.mock.timers.tick(1);
  assert.equal(service.noAudioDelay(), 0);
  pushAudio(calls, 640, 0);
  assert.deepEqual(levels, [0]);
  assert.equal(service.noAudioDelay(), 2000, 'silence still delivers frames');
  const samples = new Int16Array(320).fill(-16384);
  t.mock.timers.tick(99);
  calls.readData(samples.buffer);
  assert.deepEqual(levels, [0]);
  assert.equal(service.noAudioDelay(), 2000, 'throttling does not hide received frames');
  t.mock.timers.tick(1);
  calls.readData(samples.buffer);
  assert.deepEqual(levels, [0, 0.5]);
  t.mock.timers.tick(100);
  calls.readData(samples.fill(-32768).buffer);
  assert.deepEqual(levels, [0, 0.5, 1]);
  const lateFrame = calls.readData;
  await service.cancel();
  assert.equal(service.listeningStartedAt(), undefined);
  assert.equal(service.noAudioDelay(), undefined);
  await listen();
  lateFrame(samples.buffer);
  pushAudio(calls, 640, 0);
  assert.deepEqual(levels, [0, 0.5, 1, 0]);
  const finish = service.finish();
  pushAudio(calls, 640);
  assert.equal(service.noAudioDelay(), undefined);
  await finish;
  assert.equal(levels.length, 4);
});

test("voice frames are exact PCM packet sizes, partials replace, and duration is capped at 60 seconds", async (t) => {
  const setup = speechMocks();
  setNativeMocks(setup.mocks);
  const { default: VoiceDictationService } = await loadNativeModule("features/composer/VoiceDictationService.ets", setup.mocks);
  const service = new VoiceDictationService();
  t.after(() => service.dispose());
  await startListening(service, setup.calls);
  assert.deepEqual(JSON.parse(JSON.stringify(setup.calls.captureOptions.streamInfo)), {
    samplingRate: 16000, channels: 1, sampleFormat: 1, encodingType: 0,
  });
  setup.calls.listener.onResult(setup.calls.startParams.sessionId, { isFinal: false, isLast: false, result: "first" });
  setup.calls.listener.onResult(setup.calls.startParams.sessionId, { isFinal: true, isLast: false, result: "replaced" });
  assert.deepEqual(setup.calls.texts, ["first", "replaced"]);
  pushAudio(setup.calls, 300);
  pushAudio(setup.calls, 340);
  pushAudio(setup.calls, 1500);
  assert.deepEqual(setup.calls.writes.map(write => write.frame.byteLength), [640, 640, 640]);
  pushAudio(setup.calls, 1_920_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(setup.calls.writes.length, 3000);
  assert.ok(setup.calls.writes.every(write => write.frame.byteLength === 640 || write.frame.byteLength === 1280));
  assert.equal(setup.calls.writes.reduce((sum, write) => sum + write.frame.byteLength, 0), 1_920_000);
  assert.ok(setup.calls.captureStopped >= 1);
  assert.ok(setup.calls.shutdowns >= 1);
  await service.dispose();
});

test("disposing during asynchronous capture creation releases the late capturer", async (t) => {
  const captureCreation = deferred();
  const setup = speechMocks({ createCapturer: () => captureCreation.promise });
  setNativeMocks(setup.mocks);
  const { default: VoiceDictationService } = await loadNativeModule("features/composer/VoiceDictationService.ets", setup.mocks);
  const service = new VoiceDictationService();
  t.after(() => service.dispose());
  await service.start({}, "zh-CN", () => {}, state => setup.calls.states.push(state));
  const startingCapture = setup.calls.listener.onStart(setup.calls.startParams.sessionId, "startListening success");
  await service.dispose();
  const lateCapturer = defaultCapturer(setup.calls);
  captureCreation.resolve(lateCapturer);
  await startingCapture;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(setup.calls.captureStarted, undefined);
  assert.ok(setup.calls.captureReleased >= 1);
});

test("share adapter unregisters the exact dismiss listener on dismiss and disposal", async () => {
  let dismiss;
  const events = [];
  class SharedData { constructor(record) { this.record = record; } }
  class ShareController {
    constructor(data) { this.data = data; events.push({ type: "construct", data }); }
    on(type, listener) { events.push({ type: "on", listener }); dismiss = listener; }
    off(type, listener) { events.push({ type: "off", listener }); }
    async show(context, options) { events.push({ type: "show", context, options }); }
  }
  const systemShare = { SharedData, ShareController, SharePreviewMode: { DEFAULT: 0 } };
  globalThis.canIUse = name => name === "SystemCapability.Collaboration.SystemShare";
  const { default: ShareAdapter } = await loadNativeModule("platform/ShareAdapter.ets", { systemShare });
  assert.equal(ShareAdapter.available(), true);
  const adapter = new ShareAdapter();
  assert.equal(await adapter.share({}, "A title", "A short snippet"), true);
  assert.equal(events.find(event => event.type === "construct").data.record.utd, "general.plain-text");
  assert.equal(events.find(event => event.type === "construct").data.record.content, "A short snippet");
  const registered = events.find(event => event.type === "on").listener;
  dismiss();
  assert.equal(events.find(event => event.type === "off").listener, registered);
  assert.equal(events.filter(event => event.type === "off").length, 1);
  await adapter.dispose();
  assert.equal(events.filter(event => event.type === "off").length, 1);
});

test("share adapter catches native failures and removes its dismiss listener on dispose", async () => {
  const events = [];
  class SharedData { constructor(record) { this.record = record; } }
  class ShareController {
    constructor() {}
    on(type, listener) { events.push({ type: "on", listener }); }
    off(type, listener) { events.push({ type: "off", listener }); }
    async show() { throw new Error("native share failed"); }
  }
  globalThis.canIUse = () => true;
  const { default: ShareAdapter } = await loadNativeModule("platform/ShareAdapter.ets", {
    systemShare: { SharedData, ShareController, SharePreviewMode: { DEFAULT: 0 } },
  });
  globalThis.canIUse = () => true;
  const adapter = new ShareAdapter();
  assert.equal(await adapter.share({}, "Title", "Text"), false);
  assert.equal(events.filter(event => event.type === "off").length, 1);
  await adapter.dispose();
  assert.equal(events.filter(event => event.type === "off").length, 1);
});

function preferenceMocks(initial = {}, failPut = false) {
  const values = new Map(Object.entries(initial));
  return { values, preferences: { getPreferencesSync: () => ({
    getSync: (key, fallback) => values.get(key) ?? fallback,
    put: async (key, value) => { if (failPut) throw new Error('storage unavailable'); values.set(key, value); }, flush: async () => {},
  }) } };
}

test('insets use vp maxima, refresh on fold/rotation, and unregister both exact listeners', async () => {
  const types = { TYPE_SYSTEM: 0, TYPE_CUTOUT: 1, TYPE_KEYBOARD: 3, TYPE_NAVIGATION_INDICATOR: 4 };
  const area = (top = 0, bottom = 0, right = 0, left = 0, visible = true) => ({ visible,
    topRect: { height: top }, bottomRect: { height: bottom }, rightRect: { width: right }, leftRect: { width: left } });
  const areas = new Map([[0, area(48, 24)], [1, area(72, 0, 24)], [3, area()], [4, area(0, 60)]]);
  const listeners = new Map();
  const removed = [];
  let density = 2;
  const nativeWindow = { setWindowLayoutFullScreen: async value => { assert.equal(value, true); },
    getWindowAvoidArea: type => areas.get(type), on: (type, callback) => listeners.set(type, callback),
    off: (type, callback) => { assert.equal(callback, listeners.get(type)); removed.push(type); listeners.delete(type); } };
  const { AvoidAreaManager } = await loadNativeModule('wiring/AvoidAreaManager.ets', { window: { AvoidAreaType: types } });
  const manager = new AvoidAreaManager();
  const snapshots = [];
  manager.registerContentOwner(value => snapshots.push(value));
  assert.throws(() => manager.registerContentOwner(() => {}), /one content owner/);
  await manager.initialize(nativeWindow, { px2vp: px => px / density });
  assert.equal(manager.getSnapshot().top, 36);
  assert.equal(manager.getSnapshot().bottom, 30);
  assert.equal(manager.getSnapshot().right, 12);
  const avoid = listeners.get('avoidAreaChange');
  avoid({ type: 3, area: area(0, 640) });
  assert.equal(manager.getSnapshot().keyboard, 320);
  assert.equal(manager.getSnapshot().bottom, 30);
  avoid({ type: 3, area: area(0, 640, 0, 0, false) });
  assert.equal(manager.getSnapshot().keyboard, 0);
  density = 4;
  listeners.get('windowSizeChange')({ width: 900, height: 600 });
  assert.equal(manager.getSnapshot().top, 18);
  assert.equal(manager.getSnapshot().bottom, 15);
  manager.unregisterContentOwner();
  manager.registerContentOwner(value => snapshots.push(value));
  const count = snapshots.length;
  manager.dispose();
  manager.dispose();
  avoid({ type: 3, area: area(0, 800) });
  assert.equal(snapshots.length, count);
  assert.deepEqual(removed.sort(), ['avoidAreaChange', 'windowSizeChange']);
});

test('theme follows system changes after explicit modes without replacing token identity and cleans up', async () => {
  const storage = preferenceMocks();
  const modes = [];
  let listener;
  let removed;
  const application = { setColorMode: mode => modes.push(mode),
    onSystemConfigurationUpdated: callback => { listener = callback; },
    offSystemConfigurationUpdated: callback => { removed = callback; } };
  const { ThemeManager } = await loadNativeModule('wiring/ThemeManager.ets', { preferences: storage.preferences,
    resourceManager: { ColorMode: { DARK: 0, LIGHT: 1 } },
    ConfigurationConstant: { ColorMode: { COLOR_MODE_DARK: 0, COLOR_MODE_LIGHT: 1, COLOR_MODE_NOT_SET: -1 } } });
  const theme = new ThemeManager();
  theme.initialize({ getApplicationContext: () => application, resourceManager: { getConfigurationSync: () => ({ colorMode: 1 }) } });
  const tokens = theme.tokens;
  assert.equal(tokens.Background, '#fcfcfc');
  await theme.setMode('dark');
  listener.onColorModeUpdated(1);
  assert.equal(tokens.Background, '#0a0a0a');
  await theme.setMode('system');
  assert.equal(tokens.Background, '#fcfcfc');
  listener.onColorModeUpdated(0);
  assert.equal(tokens.Background, '#0a0a0a');
  assert.equal(theme.tokens, tokens);
  assert.equal(storage.values.get('themeMode'), 'system');
  assert.equal(modes.at(-1), -1);
  theme.dispose();
  assert.equal(removed, listener);
  listener.onColorModeUpdated(1);
  assert.equal(tokens.Background, '#0a0a0a');
  await assert.rejects(theme.setMode('light'), /disposed/);
});

test('localization applies only after the window loads, restores system locale, and invalidates its cache', async () => {
  const { nativeResourceName } = await import('../scripts/sync-i18n.ts');
  const storage = preferenceMocks({ language: 'en' });
  const settings = nativeResourceName('Settings');
  const calls = [];
  let locale = 'zh-CN';
  let systemCallback;
  let removed;
  const application = { setLanguage: value => { assert.notEqual(value, ''); calls.push(value); locale = value; },
    onSystemConfigurationUpdated: value => { systemCallback = value; },
    offSystemConfigurationUpdated: value => { removed = value; } };
  const { LocalizationManager } = await loadNativeModule('wiring/LocalizationManager.ets', { preferences: storage.preferences,
    i18n: { System: { getSystemLanguage: () => 'zh-CN' } } });
  const localization = new LocalizationManager();
  localization.initialize({ getApplicationContext: () => application, resourceManager: { getStringByNameSync: key => {
    assert.equal(key, settings); return locale === 'zh-CN' ? '设置' : 'Settings';
  } } });
  assert.deepEqual(calls, []);
  localization.applyLanguage();
  assert.equal(localization.text('Settings'), 'Settings');
  await localization.setLanguage('');
  assert.equal(localization.text('Settings'), '设置');
  assert.equal(storage.values.get('language'), '');
  assert.equal(calls.at(-1), 'zh-CN');
  await localization.setLanguage('en');
  systemCallback.onLanguageUpdated('fr');
  assert.equal(calls.at(-1), 'en');
  await localization.setLanguage('');
  systemCallback.onLanguageUpdated('de');
  assert.equal(calls.at(-1), 'de');
  await assert.rejects(localization.setLanguage('unsupported'), /Unsupported/);
  localization.dispose();
  assert.equal(removed, systemCallback);
  const count = calls.length;
  systemCallback.onLanguageUpdated('fr');
  assert.equal(calls.length, count);
  await assert.rejects(localization.setLanguage('en'), /Unsupported/);
});
test('localization reports persistence failure after native language application', async () => {
  const storage = preferenceMocks({ language: 'en' }, true);
  const calls = [];
  const application = { setLanguage: value => calls.push(value) };
  const { LocalizationManager } = await loadNativeModule('wiring/LocalizationManager.ets', { preferences: storage.preferences,
    i18n: { System: { getSystemLanguage: () => 'zh-CN' } } });
  const localization = new LocalizationManager();
  localization.initialize({ getApplicationContext: () => application, resourceManager: { getStringByNameSync: () => 'Settings' } });
  await assert.rejects(localization.setLanguage('fr'), /saved/);
  assert.equal(localization.language, 'fr');
  assert.deepEqual(calls, ['fr']);
  assert.equal(localization.revision, 1);
});

test('non-immersive fallback leaves system padding to the window and keeps one keyboard owner', async () => {
  const types = { TYPE_SYSTEM: 0, TYPE_CUTOUT: 1, TYPE_KEYBOARD: 3, TYPE_NAVIGATION_INDICATOR: 4 };
  const area = (top = 0, bottom = 0) => ({ visible: true,
    topRect: { height: top }, bottomRect: { height: bottom }, rightRect: { width: 0 }, leftRect: { width: 0 } });
  const areas = new Map([[0, area(48, 24)], [1, area(72)], [3, area(0, 640)], [4, area(0, 60)]]);
  const nativeWindow = { setWindowLayoutFullScreen: async () => { throw new Error('not supported'); },
    getWindowAvoidArea: type => areas.get(type), on() {}, off() {} };
  const { AvoidAreaManager } = await loadNativeModule('wiring/AvoidAreaManager.ets', { window: { AvoidAreaType: types } });
  const manager = new AvoidAreaManager();
  await manager.initialize(nativeWindow, { px2vp: px => px / 2 });
  const snapshot = manager.getSnapshot();
  assert.equal(snapshot.top, 0);
  assert.equal(snapshot.bottom, 0);
  assert.equal(snapshot.system.top, 24);
  assert.equal(snapshot.keyboard, 290);
  manager.dispose();
});

test('connectivity can restart after registration failure and ignores replaced observer callbacks', async () => {
  const observers = [];
  const connection = { createNetConnection: () => {
    const observer = { listeners: new Map(), cleanups: 0,
      on(type, listener) { this.listeners.set(type, listener); },
      register(callback) { this.callback = callback; },
      unregister(callback) { this.cleanups++; this.listeners.clear(); callback(); } };
    observers.push(observer);
    return observer;
  }, hasDefaultNetSync: () => true, getDefaultNetSync: () => ({ netId: 1 }),
    getNetCapabilitiesSync: () => ({ bearerTypes: [1] }) };
  const { ConnectivitySource } = await loadNativeModule('platform/ConnectivitySource.ets', { preferences: connection });
  const source = new ConnectivitySource();
  const events = [];
  source.start((status, path) => events.push([status, path]));
  const oldChanged = observers[0].listeners.get('netAvailable');
  observers[0].callback(new Error('register failed'));
  assert.equal(observers[0].cleanups, 1);
  source.start((status, path) => events.push([status, path]));
  assert.equal(observers.length, 2);
  observers[1].callback(undefined);
  const count = events.length;
  oldChanged();
  assert.equal(events.length, count);
  observers[1].listeners.get('netLost')();
  assert.equal(events.length, count + 1);
  source.stop();
  source.stop();
  assert.equal(observers[1].cleanups, 1);
});

test('contextual catalog keys separate action translations from identical status labels', async () => {
  const storage = preferenceMocks();
  const { nativeResourceName } = await import('../scripts/sync-i18n.ts');
  const resources = new Map([[nativeResourceName('Open'), 'Offen'], ['mobile_ff2021d221bfa4f0', 'Öffnen']]);
  const { LocalizationManager } = await loadNativeModule('wiring/LocalizationManager.ets', { preferences: storage.preferences,
    i18n: { System: { getSystemLanguage: () => 'de' } } });
  const localization = new LocalizationManager();
  localization.initialize({ getApplicationContext: () => ({}),
    resourceManager: { getStringByNameSync: key => resources.get(key) } });
  assert.equal(localization.text('Open'), 'Offen');
  assert.equal(localization.text('Open', [], 'ff2021d221bfa4f0'), 'Öffnen');
  assert.equal(localization.text('Open'), 'Offen');
  localization.dispose();
});

test('HTML report readers retry safely and reject responses after recycling', async () => {
  const { HtmlReportView } = await loadNativeModule('features/thread/components/HtmlReportView.ets',
    { webview: { WebviewController: class {} }, ConfigurationConstant: {}, resourceManager: {} }, true);
  const view = new HtmlReportView();
  const pending = [];
  view.environmentId = 'fixture-env';
  view.render = { attachmentId: 'fixture-report-html', title: 'Report', height: 480 };
  view.bridge = { developer(command) {
    const request = { command, ...deferred() };
    pending.push(request);
    return request.promise;
  } };
  view.aboutToAppear();
  assert.equal(pending[0].command.kind, 'html-render-preview');
  assert.equal(pending[0].command.input.attachmentId, 'fixture-report-html');
  assert.equal(view.loading, true);
  view.aboutToDisappear();
  pending[0].resolve({ url: 'https://fixture.invalid/report', expiresAt: Date.now() + 60000 });
  await pending[0].promise;
  await Promise.resolve();
  assert.equal(view.source, '', 'late responses cannot populate a recycled report');
  view.aboutToAppear();
  pending[1].reject(new Error('fixture failure'));
  await assert.rejects(pending[1].promise);
  assert.equal(view.failed, true, 'failed report remains a visible retryable row');
  view.retry();
  pending[2].resolve({ url: 'https://fixture.invalid/report', expiresAt: Date.now() + 60000 });
  await pending[2].promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.source, 'https://fixture.invalid/report');
  view.pageError('https://fixture.invalid/image', false);
  assert.equal(view.failed, false, 'an image error must not discard the entire report');
  await view.load(true);
  assert.equal(view.preview, true);
  assert.equal(pending.length, 3, 'opening the full reader reuses its current signed URL');
  view.render = { ...view.render, title: 'Updated title' };
  view.changed();
  assert.equal(view.preview, true);
  assert.equal(view.source, 'https://fixture.invalid/report');
  assert.equal(pending.length, 3);
  view.render = { ...view.render, attachmentId: 'second-report' };
  view.changed();
  assert.equal(view.preview, false);
  assert.equal(view.source, '');
  assert.equal(pending[3].command.input.attachmentId, 'second-report');
  view.environmentId = 'other-env';
  view.changed();
  assert.equal(pending[4].command.environmentId, 'other-env');
  pending[4].resolve({ url: 'https://fixture.invalid/current', expiresAt: Date.now() + 60000 });
  pending[3].resolve({ url: 'https://fixture.invalid/stale', expiresAt: Date.now() + 60000 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.source, 'https://fixture.invalid/current');
  view.pageError(view.source, true);
  assert.equal(view.failed, true);
  view.aboutToDisappear();
  assert.equal(view.preview, false);
  assert.equal(view.source, '');
});

for (const name of ['PullRequestListPage', 'IssueListPage']) {
  test(name + ' latest filter wins, errors are safe and late detail never navigates', async () => {
    const mod = await loadNativeModule('features/pullrequests/' + name + '.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
    const calls = [];
    const page = Object.assign(new mod[name](), { i18n: { text: value => value }, environmentId: 'fixture',
      bridge: { developer: () => new Promise((resolve, reject) => calls.push({ resolve, reject })) },
      open: () => assert.fail('late navigation') });
    page.aboutToAppear();
    page.filter = 'closed';
    const next = page.load();
    assert.equal(calls.length, 2);
    const rows = { entries: [{}], errors: [], providers: [{ configured: true }], trackers: [{ configured: true }] };
    calls[1].resolve(rows);
    await next;
    calls[0].reject(new Error('PRIVATE'));
    await Promise.resolve();
    assert.equal(page.rows.entries.length, 1);
    assert.equal(page.feedback, '');
    const retry = page.load();
    calls[2].resolve({ entries: [], providers: [{ configured: false, detail: 'PRIVATE' }], errors: [{ reason: 'forbidden', message: 'PRIVATE' }] });
    await retry;
    assert.ok(page.feedback);
    assert.doesNotMatch(page.feedback, /PRIVATE/);
    const open = () => (page.openEntry ?? page.detail).call(page, {});
    const first = open();
    await open();
    assert.equal(calls.length, 4);
    page.aboutToDisappear();
    calls[3].resolve({});
    await first;
  });
}

test('gallery bounds concurrent work through decode, releases failures and resets reused tiles', async () => {
  const { RuntimeBridge } = await loadNativeModule('bridge/RuntimeBridge.ets', {});
  const { MessageAttachmentView } = await loadNativeModule('features/thread/components/MessageAttachmentView.ets',
    { ConfigurationConstant: {}, resourceManager: {} }, true);
  const bridge = new RuntimeBridge();
  const requests = [];
  bridge.developer = command => {
    const call = { ...deferred(), command };
    requests.push(call);
    return call.promise;
  };
  const tiles = Array.from({ length: 20 }, (_, index) => Object.assign(new MessageAttachmentView(), {
    tile: true, bridge, threadId: 'thread', toolItemId: 'tool-' + index,
  }));
  for (const tile of tiles) tile.aboutToAppear();
  assert.equal(requests.length, 4, 'mounted tiles load without a visibility transition');
  const resolve = async (call, url) => {
    call.resolve({ url, expiresAt: Date.now() + 60000 });
    await call.promise;
    await Promise.resolve();
  };
  await resolve(requests[0], 'first');
  assert.equal(requests.length, 4, 'HTTP decode holds its slot');
  const old = tiles[0].request;
  tiles[0].finish(old, false);
  assert.equal(requests.length, 5);
  await resolve(requests[1], '');
  assert.equal(tiles[1].failed, true);
  assert.equal(tiles[1].loading, false);
  assert.equal(requests.length, 6);
  tiles.slice(6).forEach(tile => tile.aboutToDisappear());
  tiles[1].retry();
  tiles[2].toolItemId = 'new-item';
  tiles[2].changed();
  await resolve(requests[2], 'stale');
  assert.equal(tiles[2].source, '');
  await resolve(requests[3], 'fourth');
  tiles[3].aboutToDisappear();
  assert.equal(requests.length, 8);
  assert.equal(requests[6].command.input.itemId, 'tool-1');
  assert.equal(requests[7].command.input.itemId, 'new-item');
  await resolve(requests[6], 'retried');
  assert.equal(tiles[1].source, 'retried');
  assert.equal(tiles[1].failed, false);
  await resolve(requests[7], 'fresh');
  assert.equal(tiles[2].source, 'fresh');
  tiles[0].aboutToDisappear();
  tiles[0].aboutToAppear();
  tiles[0].finish(old, true);
  assert.equal(tiles[0].failed, false);
  tiles.forEach(tile => tile.aboutToDisappear());
  await Promise.all(requests.map(call => resolve(call, 'done')));
});

async function galleryFixture() {
  const timers = new Map();
  let sequence = 0;
  const images = [];
  let retry;
  const { GalleryImagePage } = await loadNativeModule('features/thread/components/ImageGallery.ets', {
    ConfigurationConstant: {}, resourceManager: {},
    setTimeout(callback, delay) {
      assert.equal(delay, 30000);
      timers.set(++sequence, callback);
      return sequence;
    },
    clearTimeout(id) { timers.delete(id); },
    Image(url) {
      const handlers = { url };
      images.push(handlers);
      const node = new Proxy({}, {
        get: (_, name) => value => { handlers[name] = value; return node; },
      });
      return node;
    },
    Button: () => ({ constraintSize: () => ({ onClick: action => { retry = action; } }) }),
  }, true);
  const page = new GalleryImagePage();
  const releases = [];
  const responses = [];
  page.active = true;
  page.item = { key: 'image', name: 'image.png', environmentId: 'e', threadId: 't', workspaceRoot: '/workspace', attachmentId: 'a' };
  page.bridge = {
    scheduleImage(start) {
      const slot = releases.length;
      releases.push(0);
      start(() => releases[slot]++);
      return () => {};
    },
    developer() { const call = deferred(); responses.push(call); return call.promise; },
  };
  return {
    page, releases, timers,
    async render(url) {
      const call = responses.shift();
      call.resolve({ url, expiresAt: 0 });
      await call.promise;
      assert.equal(page.source, url);
      const count = images.length;
      page.image();
      assert.equal(images.length, count + 1);
      assert.equal(images.at(-1).url, url);
      return images.at(-1);
    },
    retry() { page.image(); retry(); },
  };
}

test('gallery decode failure clears its slot and retry starts a fresh load', async () => {
  const { page, releases, timers, render, retry } = await galleryFixture();
  page.aboutToAppear();
  const first = await render('cached');
  const oldTimeout = timers.get(page.decodeTimer);
  first.onError();
  assert.equal(page.loading, false);
  assert.equal(page.failed, true);
  assert.equal(page.source, '');
  assert.deepEqual(releases, [1]);
  assert.equal(timers.size, 0);
  retry();
  assert.equal(page.source, '', 'retry cannot render the previous image during the RPC');
  first.onComplete({ loadingStatus: 1 });
  assert.deepEqual(releases, [1, 0]);
  const second = await render('cached');
  oldTimeout();
  first.onError();
  first.onComplete({ loadingStatus: 1 });
  second.onComplete({ loadingStatus: 0 });
  assert.equal(page.loading, true, 'a retry owns a new decode slot until the image completes');
  assert.deepEqual(releases, [1, 0]);
  second.onComplete({ loadingStatus: 1 });
  assert.equal(page.loading, false);
  assert.equal(page.failed, false);
  assert.deepEqual(releases, [1, 1]);
  assert.equal(timers.size, 0);
});

test('gallery decode timeout discards the old image and late callbacks cannot settle a different URL', async () => {
  const { page, releases, timers, render, retry } = await galleryFixture();
  page.aboutToAppear();
  const first = await render('cached');
  timers.get(page.decodeTimer)();
  assert.equal(page.failed, true);
  assert.equal(page.source, '');
  assert.deepEqual(releases, [1]);
  page.item = { ...page.item };
  page.changed();
  assert.equal(page.failed, true, 'a streamed row is not a retry');
  retry();
  const current = await render('retried');
  first.onComplete({ loadingStatus: 1 });
  assert.equal(page.loading, true);
  assert.equal(page.source, 'retried');
  current.onComplete({ loadingStatus: 1 });
  assert.equal(page.loading, false);
  assert.equal(page.failed, false);
  assert.deepEqual(releases, [1, 1]);
  assert.equal(timers.size, 0);
});

test('gallery keeps zoom on equivalent streamed items but resets for a changed source under the same key', async () => {
  const { page, render, releases } = await galleryFixture();
  const locks = [];
  page.notifyZoom = value => locks.push(value);
  page.aboutToAppear();
  (await render('old')).onComplete({ loadingStatus: 1 });
  page.handleTap();
  page.handleTap();
  page.offsetX = 12;
  assert.equal(locks.at(-1), true);
  page.item = { ...page.item };
  page.changed();
  assert.deepEqual([page.zoomScale, page.offsetX, locks.at(-1)], [2.5, 12, true]);
  page.item = { ...page.item, attachmentId: 'new' };
  page.changed();
  assert.deepEqual([page.zoomScale, page.offsetX, locks.at(-1), page.source], [1, 0, false, '']);
  (await render('new')).onComplete({ loadingStatus: 1 });
  assert.deepEqual(releases, [1, 1]);
});

test('gallery cached pages cannot unlock the active page on mount, reuse or disappearance', async () => {
  const { page } = await galleryFixture();
  const notifications = [];
  page.active = false;
  page.notifyZoom = value => notifications.push(value);
  page.aboutToAppear();
  page.item = { ...page.item, key: 'other' };
  page.changed();
  page.aboutToDisappear();
  assert.deepEqual(notifications, []);
});

test('gallery contains a portrait in a landscape viewport and clamps panning to the rendered image', async () => {
  const { page, render } = await galleryFixture();
  page.viewportWidth = 400;
  page.viewportHeight = 200;
  page.aboutToAppear();
  const image = await render('portrait');
  image.onComplete({ loadingStatus: 1, contentWidth: 100, contentHeight: 200 });
  page.zoomScale = 2;
  assert.equal(page.maxOffsetX(), 0);
  assert.equal(page.maxOffsetY(), 100);
  page.viewportWidth = 100;
  page.viewportHeight = 400;
  assert.equal(page.maxOffsetX(), 50);
  assert.equal(page.maxOffsetY(), 0);
});

test('gallery sizes a single portrait to 360vp and only tiles multiple assistant images', async () => {
  const mocks = { ConfigurationConstant: {}, resourceManager: {} };
  const { AssistantMessageBubble } = await loadNativeModule('features/thread/components/AssistantMessageBubble.ets', mocks, true);
  const { MessageAttachmentView } = await loadNativeModule('features/thread/components/MessageAttachmentView.ets', mocks, true);
  const bubble = new AssistantMessageBubble();
  bubble.row = { key: 'a', attachments: [{ type: 'image' }, { type: 'file' }] };
  assert.equal(bubble.multipleImages, false);
  const preview = new MessageAttachmentView();
  assert.equal(preview.thumbnailWidth(), 240);
  preview.source = 'portrait';
  preview.imageRatio = 0.5;
  assert.equal(preview.thumbnailWidth(), 180);
  preview.imageRatio = 1.5;
  assert.equal(preview.thumbnailWidth(), 540);
  bubble.row = { ...bubble.row, attachments: [...bubble.row.attachments, { type: 'image' }] };
  assert.equal(bubble.multipleImages, true);
  preview.tile = true;
  assert.equal(preview.thumbnailWidth(), '100%');
});

async function galleryList() {
  const { MessageList } = await loadNativeModule('features/thread/components/MessageList.ets',
    { ConfigurationConstant: {}, resourceManager: {}, Scroller: class { scrollToIndex() {} } }, true);
  return Object.assign(new MessageList(), { environmentId: 'e', threadId: 't' });
}

test('streaming reuses scoped Markdown for unchanged row keys and revisions only', async () => {
  const list = await galleryList();
  const blocks = [{ key: 'b', kind: 'quote', blocks: [{ key: 'nested', kind: 'paragraph', spans: [{ key: 's', text: 'one' }] }] }];
  const history = { key: 'history', kind: 'assistant', revision: 1, blocks };
  const live = { ...history, key: 'live' };
  list.rows = [history, live];
  list.update();
  const render = index => list.scopedRow(list.cells[index].row);
  const original = render(0);
  const first = render(1);
  assert.equal(original.blocks[0].blocks[0].spans[0].key, 'history:s');
  assert.equal(first.blocks[0].blocks[0].spans[0].key, 'live:s');
  list.rows = [{ ...live, revision: 2, blocks: [] }, structuredClone(history)];
  list.update();
  assert.strictEqual(render(1), original);
  assert.notStrictEqual(render(0), first);
  assert.equal(render(0).blocks.length, 0);
  assert.strictEqual(render(0), render(0));
});

test('gallery skips closed updates and reuses unchanged images during streaming without walking earlier Markdown', async () => {
  const list = await galleryList();
  const block = { key: 'b', kind: 'image', source: '/first.png' };
  let reads = 0;
  const history = { key: 'history', kind: 'assistant', revision: 1, get blocks() { reads++; return [block]; } };
  const live = { key: 'live', kind: 'assistant', revision: 1, blocks: [{ ...block, source: '/live.png' }] };
  list.rows = [history, live];
  list.update();
  assert.equal(reads, 0);
  assert.equal(list.galleryItems.length, 0);
  list.openGallery('markdown:e:t:live:b');
  assert.equal(list.galleryIndex, 1);
  const original = list.galleryItems;
  const opened = reads;
  list.rows = [history, { ...live, revision: 2, text: 'streaming', blocks: [{ ...live.blocks[0] }] }];
  list.update();
  assert.equal(reads, opened);
  assert.strictEqual(list.galleryItems, original);
  list.rows = [history, { ...live, revision: 3, blocks: [{ ...block, source: '/changed.png' }] }];
  list.update();
  assert.strictEqual(list.galleryItems[0], original[0]);
  assert.notStrictEqual(list.galleryItems[1], original[1]);
  assert.equal(list.galleryItems[1].markdownSource, '/changed.png');
  list.rows = [history];
  list.update();
  assert.equal(list.galleryOpen, false);
});

test('gallery merges repeated Markdown URLs with clickable aliases and keeps assistant attachments scoped to each row', async () => {
  const list = await galleryList();
  const { AssistantMessageBubble } = await loadNativeModule('features/thread/components/AssistantMessageBubble.ets',
    { ConfigurationConstant: {}, resourceManager: {} }, true);
  const bubble = Object.assign(new AssistantMessageBubble(), { environmentId: 'e' });
  const attachment = { type: 'image', id: 'again', name: 'again.png', mimeType: 'image/png' };
  const image = { kind: 'image', key: 'b', source: '/same.png' };
  const row = { key: 'one', revision: 1, kind: 'assistant', blocks: [image], attachments: [attachment] };
  const second = { ...row, key: 'two', blocks: [{ kind: 'list', key: 'list', items: [{ key: 'item', blocks: [
    { ...image, key: 'second', source: '/other.png' }, { ...image, key: 'duplicate' },
  ] }] }] };
  list.rows = [row, second];
  list.update();
  for (const [key, index] of [['markdown:e:t:one:b', 0], ['markdown:e:t:two:second', 2], ['markdown:e:t:two:duplicate', 0]]) {
    list.openGallery(key);
    assert.equal(list.galleryOpen, true);
    assert.equal(list.galleryItems.length, 4);
    assert.equal(list.galleryIndex, index);
    list.closeGallery();
  }
  for (const [message, index] of [[row, 1], [second, 3]]) {
    bubble.row = message;
    list.openGallery(bubble.galleryKey(attachment));
    assert.equal(list.galleryIndex, index);
    list.closeGallery();
  }
  list.openGallery('markdown:e:t:two:duplicate');
  const selected = list.galleryItems[list.galleryIndex];
  assert.equal(selected.key, 'markdown:e:t:two:duplicate');
  list.rows = [{ ...row, key: 'earlier' }, row, second];
  list.update();
  assert.strictEqual(list.galleryItems[list.galleryIndex], selected, 'an earlier alias must not remount the zoomed page');
  list.rows = [row];
  list.update();
  assert.equal(list.galleryOpen, true);
  assert.equal(list.galleryItems[list.galleryIndex].markdownSource, '/same.png');
});

test('gallery and work thumbnails exclude reasoning and invalidate discovered images together', async () => {
  const list = await galleryList();
  const { CollapsibleWorkLog } = await loadNativeModule('features/thread/components/CollapsibleWorkLog.ets',
    { ConfigurationConstant: {}, resourceManager: {} }, true);
  const tool = { key: 'tool', kind: 'dynamic_tool', status: 'completed', outputRequest: { threadId: 't', itemId: 'tool' } };
  const visible = { key: 'inline', itemId: 'tool', index: 0, name: 'first' };
  const work = [{ key: 'private', kind: 'reasoning', images: [{ key: 'hidden' }] }, { ...tool, images: [visible] }];
  list.rows = [{ key: 'log', kind: 'work', revision: 1, work }];
  list.update();
  const log = Object.assign(new CollapsibleWorkLog(), {
    work, visible: true, galleryPrefix: 'log', environmentId: 'e', threadId: 't',
    imagesDiscovered: images => list.recovered(list.cells[0], images),
    bridge: { scheduleImage(start) { start(() => {}); return () => {}; },
      developer: async () => ({ images: [{ ...visible, key: 'alias' }, { ...visible, key: 'extra', index: 1 }] }) },
  });
  list.openGallery('work:e:t:log:inline');
  assert.deepEqual(Array.from(list.galleryItems, image => image.key), ['work:e:t:log:inline']);
  log.discoverImages();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(Array.from(log.imageRows().flat(), image => image.key), ['inline', 'extra']);
  assert.deepEqual(Array.from(list.galleryItems, image => image.key), ['work:e:t:log:inline', 'work:e:t:log:extra']);
  list.galleryIndexChanged(1);
  log.aboutToDisappear();
  assert.deepEqual(Array.from(log.imageRows().flat(), image => image.key), ['inline']);
  assert.equal(list.galleryOpen, false);
  list.openGallery('work:e:t:log:extra');
  assert.equal(list.galleryOpen, false);
});

test('gallery keeps the selected image when an earlier message image is inserted', async () => {
  const { MessageList } = await loadNativeModule('features/thread/components/MessageList.ets',
    { ConfigurationConstant: {}, resourceManager: {}, Scroller: class {
      scrollEdge() {}
      scrollToIndex() {}
    } }, true);
  const list = new MessageList();
  list.environmentId = 'e';
  list.threadId = 't';
  const row = (key, attachmentId) => ({ key, revision: 1, kind: 'user', text: '', blocks: [], attachments: [
    { id: attachmentId, type: 'image', name: attachmentId + '.png', mimeType: 'image/png' },
  ] });
  list.rows = [row('second-row', 'second')];
  list.update();
  list.openGallery('attachment:e:second-row:second');
  assert.equal(list.galleryIndex, 0);
  list.rows = [row('first-row', 'first'), row('second-row', 'second')];
  list.update();
  assert.equal(list.galleryKey, 'attachment:e:second-row:second');
  assert.equal(list.galleryIndex, 1);
});

test('gallery pinch derives offsets from the gesture start and does not drift on repeated updates', async () => {
  globalThis.PinchGesture = () => {
    const gesture = {};
    gesture.onActionStart = callback => { gesture.start = callback; return gesture; };
    gesture.onActionUpdate = callback => { gesture.update = callback; return gesture; };
    gesture.onActionEnd = callback => { gesture.end = callback; return gesture; };
    return gesture;
  };
  const { page, render } = await galleryFixture();
  const locks = [];
  page.notifyZoom = value => locks.push(value);
  page.viewportWidth = 200;
  page.viewportHeight = 200;
  page.aboutToAppear();
  (await render('square')).onComplete({ loadingStatus: 1, contentWidth: 200, contentHeight: 200 });
  const gesture = page.pinchGesture();
  gesture.start({ pinchCenterX: 150, pinchCenterY: 100 });
  gesture.update({ scale: 2 });
  const first = [page.zoomScale, page.offsetX, page.offsetY];
  assert.deepEqual(first, [2, -50, 0]);
  assert.equal(locks.at(-1), true);
  gesture.update({ scale: 2 });
  assert.deepEqual([page.zoomScale, page.offsetX, page.offsetY], first);
  gesture.update({ scale: 1 });
  gesture.end();
  assert.equal(locks.at(-1), false);
});

test('default effort clears the explicit selection even when the provider advertises a current value', async () => {
  const { ModelPickerSheet } = await loadNativeModule('features/composer/ModelPickerSheet.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const sheet = new ModelPickerSheet();
  const option = { id: 'effort', currentValue: 'medium', options: [{ id: 'low', isDefault: true }, { id: 'medium' }] };
  sheet.options = [{ id: 'effort', value: 'medium' }];
  assert.equal(sheet.value(option), 'medium');
  sheet.options = [];
  assert.equal(sheet.value(option), '');
});

test('boolean thinking supports explicit off, on and reset without losing unrelated options', async () => {
  const { ModelPickerSheet, modelChipLabel } = await loadNativeModule('features/composer/ModelPickerSheet.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const sheet = new ModelPickerSheet();
  const option = { id: 'thinking', type: 'boolean', currentValue: true, label: 'Thinking', options: [] };
  const model = { label: 'M', reasoning: [option] };
  sheet.options = [{ id: 'speed', value: 'fast' }, { id: 'thinking', value: false }];
  assert.equal(sheet.value(option), false);
  assert.equal(modelChipLabel(model, sheet.options, sheet.i18n), 'M · Off');
  sheet.setOption(option, true);
  assert.equal(sheet.value(option), true);
  assert.equal(modelChipLabel(model, sheet.options, sheet.i18n), 'M · Thinking');
  sheet.setOption(option);
  assert.equal(sheet.options.length, 1);
  assert.equal(sheet.options[0].id, 'speed');
  assert.equal(modelChipLabel(model, sheet.options, sheet.i18n), 'M · Thinking');
});

test('omitted image markers are discovered once per visible tool without exposing command or reasoning output', async () => {
  const { RuntimeBridge } = await loadNativeModule('bridge/RuntimeBridge.ets', {});
  const { CollapsibleWorkLog } = await loadNativeModule('features/thread/components/CollapsibleWorkLog.ets',
    { ConfigurationConstant: {}, resourceManager: {} }, true);
  const bridge = new RuntimeBridge();
  const calls = [];
  bridge.developer = async command => {
    calls.push(command.input);
    return { images: [{ key: 'original:0', threadId: 'source', itemId: 'original', index: 0, name: '' }] };
  };
  const log = new CollapsibleWorkLog();
  log.bridge = bridge;
  log.work = ['reasoning', 'command_execution', 'dynamic_tool'].map(kind => ({ kind, key: kind, status: 'completed',
    outputRequest: { threadId: 'source', itemId: 'original' } }));
  assert.equal(calls.length, 0);
  log.visible = true;
  log.discoverImages();
  await new Promise(resolve => setImmediate(resolve));
  log.discoverImages();
  assert.equal(calls.length, 1);
  assert.equal(log.imageRows()[0][0].itemId, 'original');
  log.aboutToDisappear();
  assert.equal(log.imageRows().length, 0);
});

test('AC-101 refreshing expired images retains the decoded thumbnail on failure', async () => {
  const { MessageAttachmentView } = await loadNativeModule('features/thread/components/MessageAttachmentView.ets',
    { ConfigurationConstant: {}, resourceManager: {} }, true);
  const view = new MessageAttachmentView();
  let releases = 0;
  view.bridge = { scheduleImage(start) { start(() => releases++); return () => {}; },
    developer: async () => { throw new Error('offline'); } };
  view.source = 'loaded';
  const opening = view.load(true);
  assert.equal(view.source, 'loaded');
  await opening;
  assert.equal(view.source, 'loaded');
  assert.equal(view.failed, false);
  assert.equal(view.loading, false);
  assert.equal(view.preview, true);
  assert.equal(view.previewFailed, true);
  view.bridge.developer = async () => ({ url: '' });
  await view.load(true);
  assert.equal(view.previewFailed, true);
  assert.equal(view.source, 'loaded');
  assert.equal(releases, 2);
  view.bridge.developer = async () => ({ url: 'refreshed', expiresAt: Date.now() + 60000 });
  await view.load(false);
  assert.equal(view.previewFailed, false);
  assert.equal(view.preview, true);
  assert.equal(view.source, 'loaded');
  assert.equal(view.pendingSource, 'refreshed');
  view.finish(view.request, true);
  assert.equal(view.previewFailed, true);
  assert.equal(view.source, 'loaded');
  assert.equal(view.failed, false);
  assert.equal(releases, 3);
  await view.load(true);
  view.preview = false;
  view.finish(view.request, false);
  assert.equal(view.previewFailed, false);
  assert.equal(view.source, 'refreshed');
  assert.equal(view.pendingSource, '');
  assert.equal(view.preview, false);
  assert.equal(releases, 4);
  view.bridge.developer = async () => ({ url: '' });
  view.source = '';
  await view.load(false);
  assert.equal(view.failed, true);
});

test('full-size decode failure retries even an unexpired URL without resetting the thumbnail', async t => {
  const { MessageAttachmentView } = await loadNativeModule('features/thread/components/MessageAttachmentView.ets',
    { ConfigurationConstant: {}, resourceManager: {} }, true);
  const view = new MessageAttachmentView();
  t.after(() => view.aboutToDisappear());
  view.bridge = { scheduleImage(start) { start(() => {}); return () => {}; },
    developer: async () => ({ url: 'new', expiresAt: Date.now() + 60000 }) };
  view.source = 'cached'; view.expiresAt = Date.now() + 60000;
  await view.load(true);
  const first = view.request;
  view.previewError(first);
  assert.equal(view.previewFailed, true); assert.equal(view.failed, false);
  await view.load(true);
  assert.equal(view.source, 'cached'); assert.equal(view.pendingSource, 'new');
  view.finish(view.request, false);
  view.previewError(first);
  assert.equal(view.preview, true); assert.equal(view.previewFailed, false);
  assert.equal(view.source, 'new');
});

test('AC-102 queue moves use beforeRunId and reject bounds, busy, permissions and edits', async () => {
  const { ComposerView } = await loadNativeModule('features/composer/ComposerView.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new ComposerView();
  const calls = [];
  page.bridge = { chat: async command => { calls.push(command); } };
  page.thread = { id: 't', environmentId: 'e' }; page.canCompose = true;
  page.queued = ['a', 'b', 'c'].map(id => ({ id, text: id }));
  await page.reorder('b', -1);
  assert.equal(calls.at(-1).runId, 'b'); assert.equal(calls.at(-1).beforeRunId, 'a');
  await page.reorder('a', 1);
  assert.equal(calls.at(-1).beforeRunId, 'c');
  await page.reorder('b', 1); assert.equal(calls.at(-1).beforeRunId, null);
  const count = calls.length;
  for (const [id, delta] of [['a', -1], ['c', 1], ['missing', 1], ['a', 2]]) await page.reorder(id, delta);
  for (const field of ['busy', 'editing', 'canCompose']) {
    const old = page[field]; page[field] = field === 'editing' ? 'b' : !old;
    await page.reorder('b', -1); page[field] = old;
  }
  assert.equal(calls.length, count);
  page.draft = 'keep'; page.bridge.chat = async () => { throw new Error('rejected'); };
  await page.reorder('b', -1);
  assert.equal(page.draft, 'keep'); assert.equal(page.busy, false);
});

test('queue updates preserve a live edit and unlock moves when another client removes its prompt', async () => {
  const { ComposerView } = await loadNativeModule('features/composer/ComposerView.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new ComposerView();
  page.canCompose = true; page.editing = 'b'; page.editDraft = 'unsaved'; page.draft = 'separate';
  page.queued = ['b', 'a', 'c'].map(id => ({ id, text: id }));
  page.queueChanged();
  assert.equal(page.editDraft, 'unsaved'); assert.equal(page.canMove('a', 1), false);
  page.queued = page.queued.slice(1); page.queueChanged();
  assert.equal(page.editing, ''); assert.equal(page.editDraft, '');
  assert.equal(page.draft, 'separate'); assert.equal(page.canMove('a', 1), true);
});

test('only resolved input requests display projected answers, including optional blanks', async () => {
  const { UserInputCard } = await loadNativeModule('features/thread/components/UserInputCard.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const card = new UserInputCard();
  const resolvedAnswers = [{ id: 'q', question: 'Choose', answer: '' }];
  for (const status of ['cancelled', 'expired', 'dismissed', 'pending', 'resolved']) {
    card.request = { pending: status === 'pending', status, resolvedAnswers };
    assert.equal(card.answerRows().length, status === 'resolved' ? 1 : 0, status);
  }
});

test('AC-107 every model chip formats every effective reasoning option', async () => {
  const mocks = { ConfigurationConstant: {}, resourceManager: {} };
  const { effortLabel } = await loadNativeModule('features/composer/ModelPickerSheet.ets', mocks, true);
  const i18n = { text: value => ({ Persistent: 'localized-persistent', High: 'localized-high' }[value] ?? value) };
  assert.equal(effortLabel({ id: 'persistent', label: 'raw' }, i18n), 'localized-persistent');
  for (const [entry, name] of [['features/thread/ThreadListPage.ets', 'ThreadListPage'], ['features/composer/ComposerView.ets', 'ComposerView']]) {
    const mod = await loadNativeModule(entry, mocks, true); const page = new mod[name](); page.i18n = i18n;
    const model = { instanceId: 'any-provider', slug: 'model', label: 'M', traits: [], reasoning: [
      { id: 'effort', currentValue: 'persistent', options: [{ id: 'persistent', label: 'Persistent' }] },
      { id: 'other', options: [{ id: 'high', label: 'High', isDefault: true }] }] };
    if (name === 'ComposerView') { page.models = [model]; page.model = model.slug; page.instanceId = model.instanceId; }
    else page.model = model;
    assert.equal(page.modelLabel(), 'M · localized-persistent, localized-high');
  }
  const messages = JSON.parse(readFileSync(resolve(projectRoot, 'apps/ohos/runtime-bundle/scripts/native-messages.json')));
  for (const locale of ['zh', 'de', 'es', 'fr', 'ja', 'ko', 'pl', 'pt-BR', 'ru', 'sv']) assert.ok(messages[locale].Persistent);
});

test('AC-104 home retains unchanged row objects, updates changed rows in place and dims passive titles', async () => {
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new ThreadListPage(); page.state = homeFixture({ home: { threads: [{ key: 'e:t', id: 't', environmentId: 'e', projectId: 'p',
    projectTitle: 'P', title: 'First', at: 1, status: 'idle', unread: false }] } }); page.refreshRows();
  page.toggleProject(page.source.getData(0).key);
  const first = page.source.getData(1); let replaced = 0; let changed = 0;
  const replace = page.source.replace.bind(page.source); page.source.replace = (...args) => { replaced++; replace(...args); };
  page.source.registerDataChangeListener({ onDataChange: () => changed++ });
  page.state.home.threads = page.state.home.threads.map(row => ({ ...row })); page.refreshRows();
  assert.equal(replaced, 0); assert.equal(changed, 0); assert.equal(page.source.getData(1), first);
  page.state.home.threads[0] = { ...page.state.home.threads[0], title: 'New', at: 2, status: 'running', unread: true };
  page.refreshRows();
  assert.equal(page.source.getData(1), first, 'LazyForEach must keep the same observed cell');
  assert.deepEqual([first.thread.at, first.thread.status, first.thread.unread], [2, 'running', true]);
  assert.equal(replaced, 0); assert.equal(changed, 1); assert.equal(page.source.getData(1).thread.title, 'New');
  const { ThreadRow } = await loadNativeModule('features/thread/components/ThreadRow.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const row = new ThreadRow(); row.tokens = { TextPrimary: 'primary', TextSecondary: 'secondary' };
  for (const status of ['idle', 'completed', 'interrupted']) { row.thread = { unread: false, status }; assert.equal(row.titleColor(), 'secondary'); }
  for (const status of ['running', 'preparing', 'starting', 'waiting', 'failed', 'thread.attention']) { row.thread = { unread: false, status }; assert.equal(row.titleColor(), 'primary'); }
  row.thread = { unread: true, status: 'completed' }; assert.equal(row.titleColor(), 'primary');
});

test('AC-105 provider toggles filter metrics without double counting thinking or filtering limits', async () => {
  const { UsagePage } = await loadNativeModule('features/usage/UsagePage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new UsagePage();
  const bucket = (provider, output, thinking, cost) => ({ provider, costUsd: cost,
    totals: { uncachedInputTokens: 2, cachedInputTokens: 3, cacheCreationTokens: 5, outputTokens: output, reasoningTokens: thinking } });
  page.summary = { buckets: [bucket('a', 20, 4, 1), bucket('b', 30, 9, 2), bucket('a', 10, 100, 3)], sources: [] };
  page.limits = { accounts: ['a', 'b'] };
  page.recalculate(); assert.equal(page.tokenTotal, 90); assert.equal(page.thinkingTotal, 23); assert.equal(page.outputTotal, 37);
  page.toggleProvider('a'); assert.deepEqual(page.buckets().map(row => row.provider), ['b']);
  assert.equal(page.tokenTotal, 40); assert.equal(page.costTotal, 2); assert.equal(page.thinkingTotal, 9);
  page.toggleProvider('b'); assert.equal(page.tokenTotal, 0); assert.equal(page.buckets().length, 0);
  page.toggleProvider(''); assert.equal(page.tokenTotal, 90); assert.deepEqual(page.limits.accounts, ['a', 'b']);
  assert.equal(page.number(1234), (1234).toLocaleString(page.i18n.language || undefined));
});

test('AC-106 issue project changes use the latest request and only projects on that environment', async () => {
  const { IssueListPage } = await loadNativeModule('features/pullrequests/IssueListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new IssueListPage(); const calls = []; page.visible = true; page.environmentId = 'e';
  page.state = homeFixture({ home: { projects: [{ id: 'p', environmentId: 'e', supportsIssues: true }, { id: 'q', environmentId: 'other', supportsIssues: true }], canRead: { e: true } } });
  assert.deepEqual(Array.from(page.projects(), p => p.id), ['p']);
  page.bridge = { developer: command => new Promise(resolve => calls.push({ command, resolve })) };
  page.projectId = 'p'; const old = page.load(); page.projectId = ''; const latest = page.load();
  assert.equal(calls[0].command.input.projectId, 'p'); assert.equal(calls[1].command.input.projectId, undefined);
  calls[1].resolve({ entries: ['new'], errors: [] }); await latest;
  calls[0].resolve({ entries: ['old'], errors: [] }); await old; assert.equal(page.rows.entries[0], 'new');
  const gone = page.load(); page.aboutToDisappear(); calls[2].resolve({ entries: ['gone'] }); await gone;
  assert.equal(page.rows, undefined);
});

test('AC-106 removal from the active project list resets Issues once and supersedes the filtered request', async () => {
  const { IssueListPage } = await loadNativeModule('features/pullrequests/IssueListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new IssueListPage();
  page.visible = true;
  page.environmentId = 'connected';
  page.state = homeFixture({ home: { liveProjects: { connected: true } } });
  page.projectId = 'project';
  const calls = [];
  page.bridge = { developer: command => new Promise(resolve => calls.push({ command, resolve })) };
  const old = page.load();
  page.projectsChanged();
  assert.equal(calls.length, 1);
  page.state.home.projects = [{ id: 'project', environmentId: 'other' }];
  page.projectsChanged();
  page.projectsChanged();
  assert.equal(page.projectId, '');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].command.input.projectId, undefined);
  calls[1].resolve({ entries: ['all'], errors: [] });
  calls[0].resolve({ entries: ['stale'], errors: [] });
  await old;
  assert.equal(page.rows.entries[0], 'all');
  page.aboutToDisappear();
  page.projectId = 'project';
  page.projectsChanged();
  assert.equal(calls.length, 2);
});

test('AC-106 PR search resolves pasted links and guards stale results', async () => {
  const { PullRequestListPage } = await loadNativeModule('features/pullrequests/PullRequestListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new PullRequestListPage(); page.visible = true; page.environmentId = 'e';
  page.rows = { entries: [{ title: 'Réparer', number: 42, repository: 'org/repo', headBranch: 'fix', baseBranch: 'main' }] };
  page.query = 'reparer'; assert.equal(page.entries().length, 1); page.query = 'missing'; assert.equal(page.entries().length, 0);
  page.query = '#42'; assert.equal(page.entries().length, 1);
  const calls = []; const opened = [];
  page.open = (...args) => opened.push(args);
  page.bridge = { developer: command => new Promise(resolve => calls.push({ command, resolve })) };
  page.changeQuery('https://github.com/org/repo/pull/42');
  assert.equal(calls[0].command.kind, 'resolve-pull-request-url');
  assert.equal(calls[0].command.input.projectId, undefined);
  page.changeQuery('text');
  calls[0].resolve({ projectId: 'p', repository: 'org/repo', number: 42 }); await new Promise(resolve => queueMicrotask(() => queueMicrotask(resolve)));
  assert.equal(opened.length, 0);
  page.projectId = 'p';
  page.changeQuery('https://github.com/org/repo/pull/42');
  assert.equal(calls[1].command.input.projectId, 'p');
  calls[1].resolve({ projectId: 'p', repository: 'org/repo', number: 42 }); await new Promise(resolve => queueMicrotask(() => queueMicrotask(resolve)));
  assert.equal(calls[2].command.kind, 'pull-request-detail');
  calls[2].resolve({ title: 'Resolved', projectId: 'p' }); await new Promise(resolve => queueMicrotask(() => queueMicrotask(resolve)));
  assert.equal(opened.length, 1);
});

test('PR navigation and reload preserve the original forge host without a local checkout', async () => {
  const mocks = { ConfigurationConstant: {}, resourceManager: {} };
  const { PullRequestListPage } = await loadNativeModule('features/pullrequests/PullRequestListPage.ets', mocks, true);
  const { PullRequestDetailPage } = await loadNativeModule('features/pullrequests/PullRequestDetailPage.ets', mocks, true);
  const page = new PullRequestListPage();
  const detail = new PullRequestDetailPage();
  const row = { projectId: 'borrowed', repository: 'org/remote', number: 7 };
  const ref = { ...row, host: 'forge.example' };
  const calls = [];
  page.visible = detail.visible = true;
  page.environmentId = 'connected';
  page.open = (_, value) => { detail.pullRequest = detail.detail = value; };
  page.bridge = detail.bridge = { developer: async command => {
    if (command.kind === 'resolve-pull-request-url') return ref;
    calls.push(command.input.host);
    return { ...row, comments: [], checks: [] };
  } };
  for (const entry of [undefined, ref]) {
    await page.openEntry(entry);
    await detail.reload();
    assert.equal(detail.commentInput('thanks').host, ref.host);
    assert.deepEqual(calls.splice(0), Array(4).fill(ref.host));
  }
});

test('AC-106 PR fallback URL actions survive refresh failure and late reloads do not overwrite newer details', async () => {
  const opened = []; const copied = [];
  const { PullRequestDetailPage } = await loadNativeModule('features/pullrequests/PullRequestDetailPage.ets',
    { ConfigurationConstant: {}, resourceManager: {}, systemShare: {},
      pasteboard: { MIMETYPE_TEXT_PLAIN: 'text', createData: (_type, value) => value, getSystemPasteboard: () => ({ setData: async data => copied.push(data) }) } }, true);
  const page = new PullRequestDetailPage(); page.visible = true;
  assert.equal(page.share, undefined);
  page.getUIContext = () => ({ isAvailable: () => true, getHostContext: () => ({ openLink: async value => opened.push(value) }) });
  page.detail = { ...page.detail, url: 'https://github.com/org/repo/pull/1' };
  page.bridge = { developer: async () => { throw new Error('offline'); } };
  await page.refresh(); assert.equal(page.linkUrl(), page.detail.url);
  await page.linkAction('open'); await page.linkAction('copy');
  assert.equal(opened[0], page.detail.url); assert.equal(copied[0], page.detail.url);
  let shared = ''; page.share = { share: async (_context, _title, text) => { shared = text; return true; }, dispose() {} };
  await page.linkAction('share'); assert.equal(shared, page.detail.url);
  for (const value of ['javascript:alert(1)', 'https://name:secret@github.com/p/1', 'file:///tmp/shot.png', 'file://other-host/tmp/a.png', 'https://bad\nhost/a']) {
    page.detail.url = value; assert.equal(page.linkUrl(), '');
  }
  const calls = []; page.bridge.developer = command => new Promise(resolve => calls.push({ command, resolve }));
  const first = page.reload(); const next = page.reload();
  calls[1].resolve({ ...page.detail, title: 'latest', url: 'https://example.test/pr/2' }); await new Promise(resolve => queueMicrotask(() => queueMicrotask(resolve)));
  calls[2].resolve({ state: 'open', checks: [] }); await new Promise(resolve => queueMicrotask(() => queueMicrotask(resolve)));
  calls[3].resolve({ comments: [] }); await next;
  calls[0].resolve({ ...page.detail, title: 'old' }); await first; assert.equal(page.detail.title, 'latest');
  const gone = page.reload(); page.aboutToDisappear(); calls[4].resolve({ ...page.detail, title: 'gone' }); await gone;
  assert.equal(page.detail.title, 'latest');
  assert.equal(page.share, undefined);
  page.aboutToDisappear();
});

test('AC-109 late bridge restores collapsed headers once and keeps the same cell across membership changes', async () => {
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new ThreadListPage();
  const row = { id: 'a', key: 'a', title: 'First', group: { id: 'g', name: 'Review' } };
  page.state = homeFixture({ home: { projects: [], threads: [row] } });
  page.aboutToAppear();
  const header = page.source.getData(0);
  assert.equal(page.visibleCount, 2);
  let reads = 0;
  page.bridge = { collapsedGroups: () => { reads++; return ['g']; }, saveCollapsedGroups: async () => {} };
  page.bridgeChanged();
  assert.equal(page.visibleCount, 1);
  assert.equal(header.collapsed, true);
  const group = { id: 'g', name: 'Renamed' };
  page.state.home.threads = [{ ...row, group }, { ...row, group, id: 'b', key: 'b' }];
  page.refreshRows();
  assert.equal(page.source.getData(0), header);
  assert.deepEqual([header.heading, header.group.name, header.count], ['Renamed', 'Renamed', 2]);
  await page.toggleGroup('g');
  page.bridgeChanged();
  assert.equal(reads, 1);
  assert.equal(header.collapsed, false);
  assert.equal(page.visibleCount, 3);
});

test('Home search reveals only matches and leaves the saved group collapse untouched', async () => {
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new ThreadListPage(); const writes = [];
  const group = { id: 'g', name: 'Work' };
  page.bridge = { collapsedGroups: () => ['g'], saveCollapsedGroups: async ids => writes.push(ids) };
  page.state = homeFixture({ home: { projects: [], threads: ['Match', 'Other'].map(title => ({ key: title, title, group })) } });
  page.aboutToAppear(); assert.equal(page.visibleCount, 1);
  page.query = ' match '; page.refreshRows();
  assert.equal(page.visibleCount, 2); assert.equal(page.source.getData(1).thread.title, 'Match');
  assert.equal(page.source.getData(0).collapsed, false);
  await page.toggleGroup('g');
  page.query = '  '; page.refreshRows();
  assert.equal(page.visibleCount, 1); assert.equal(page.source.getData(0).collapsed, true);
  assert.deepEqual(writes, []);
});

test('AC-109 group prompts retain expected membership, persist collapse and preflight all rename targets', async () => {
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new ThreadListPage(); const calls = []; let saved = [];
  const group = { id: 'g', name: 'Review' };
  const row = { id: 'a', key: 'a', environmentId: 'connected', environmentLabel: 'A', projectId: 'p', projectTitle: 'P', title: 'Test', group };
  const second = { ...row, id: 'b', key: 'b', projectTitle: 'Q', projectId: 'q', title: 'Hidden' };
  page.state = homeFixture({ home: { projects: [], threads: [row, second], threadGroupsEnabled: { connected: true },
    threadGroupsSupported: { connected: true }, canOperate: { connected: true } } });
  page.bridge = { chat: async command => calls.push(command), collapsedGroups: () => saved, saveCollapsedGroups: async ids => { saved = ids; } };
  page.aboutToAppear(); assert.equal(page.visibleCount, 3); assert.equal(page.source.getData(1).label, 'P');
  await page.toggleGroup('g'); assert.equal(page.visibleCount, 1); assert.ok(saved.includes('g'));
  page.aboutToDisappear(); page.aboutToAppear(); assert.equal(page.visibleCount, 1); await page.toggleGroup('g');
  page.query = 'Test'; page.refreshRows(); page.editGroup(group); page.groupName = 'Renamed';
  page.state.home.threads = [{ ...row, group: { id: 'new', name: 'New' } }, second];
  await page.saveGroupName();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].expectedGroup.id, 'g'); assert.equal(calls[0].group.name, 'Renamed');
  page.organize({ ...row, group: undefined }); page.groupName = '  reVIEW  '; await page.saveGroupName();
  assert.equal(calls.at(-1).expectedGroup, null); assert.equal(calls.at(-1).group.id, 'g');
  page.state.home.canOperate.connected = false;
  page.organize(second); await page.applyGroup(null); assert.equal(calls.length, 3);
  assert.ok(page.feedback);
  assert.equal(page.showGroups, false);
  page.state.home.canOperate.connected = true;
  page.organize({ ...second, relationship: 'subagent' }); await page.applyGroup(null); assert.equal(calls.length, 3);
});

test('AC-109 partial group updates require reopening the menu with fresh members', async () => {
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new ThreadListPage();
  const group = { id: 'g', name: 'Review' };
  const first = { id: 'a', key: 'a', environmentId: 'connected', group };
  const second = { ...first, id: 'b', key: 'b' };
  page.state = homeFixture({ home: { threads: [first, second], threadGroupsEnabled: { connected: true },
    threadGroupsSupported: { connected: true }, canOperate: { connected: true } } });
  page.visible = true;
  const calls = [];
  page.bridge = { chat: async command => {
    calls.push(command.threadId);
    if (calls.length === 2) throw new Error('conflict');
  } };
  page.editGroup(group, true);
  await page.applyGroup(null);
  assert.equal(page.showGroups, false);
  assert.equal(page.groupTargets.length, 0);
  assert.ok(page.feedback);
  await page.applyGroup(null);
  assert.deepEqual(calls, ['a', 'b']);
  page.state.home.threads = [{ ...first, group: undefined }, second];
  page.editGroup(group, true);
  await page.applyGroup(null);
  assert.deepEqual(calls, ['a', 'b', 'b']);
});

test('AC-109 Labs checks capability, settings write permission and connection before updating', async () => {
  const { SettingsPage } = await loadNativeModule('features/settings/SettingsPage.ets',
    { bundleManager: {}, util: {}, resourceManager: {}, ConfigurationConstant: {} }, true);
  const page = new SettingsPage(); const calls = [];
  page.state = homeFixture({ home: { threadGroupsSupported: { connected: true }, canWriteSettings: { connected: true } } });
  page.visible = true; page.bridge = { developer: async command => calls.push(command) };
  await page.setGroupsEnabled('connected', true); assert.equal(calls[0].kind, 'set-thread-groups-enabled');
  page.state.home.threadGroupsEnabled = { connected: true };
  for (const map of ['canWriteSettings', 'threadGroupsSupported']) {
    page.state.home[map].connected = false; await page.setGroupsEnabled('connected', false); page.state.home[map].connected = true;
  }
  page.state.environments[0].phase = 'disconnected'; await page.setGroupsEnabled('connected', false);
  assert.equal(calls.length, 1);
});

test('AC-109 failed Labs change rebuilds the switch from server state without another write', async () => {
  const { SettingsPage } = await loadNativeModule('features/settings/SettingsPage.ets',
    { bundleManager: {}, util: {}, resourceManager: {}, ConfigurationConstant: {} }, true);
  const page = new SettingsPage();
  page.state = homeFixture({ home: { threadGroupsEnabled: { connected: false },
    threadGroupsSupported: { connected: true }, canWriteSettings: { connected: true } } });
  page.visible = true;
  const environment = page.state.environments[0];
  let writes = 0;
  page.bridge = { developer: async () => { writes++; throw new Error('offline'); } };
  const key = page.labsKey(environment);
  await page.setGroupsEnabled(environment.id, true);
  assert.notEqual(page.labsKey(environment), key);
  assert.equal(page.state.home.threadGroupsEnabled.connected, false);
  assert.ok(page.feedback);
  assert.equal(page.busy, false);
  await page.setGroupsEnabled(environment.id, false);
  assert.equal(writes, 1);
});

test('AC-107 native parity labels are translated for all supported languages', async () => {
  const { DEFAULT_LOCALES, nativeResourceName } = await import('../scripts/sync-i18n.ts');
  for (const [locale, directory] of Object.entries(DEFAULT_LOCALES)) {
    const file = resolve(etsRoot, '../resources', directory, 'element/string.json');
    const resources = JSON.parse(readFileSync(file)).string;
    for (const label of ['Settle', 'Un-settle', 'Archive', 'Unarchive', 'No answer', 'Persistent', 'Search pull requests or paste URL', 'Output: %1$s · Thinking: %2$s',
      'Long-press a thread to group it. Subagents stay separate.', 'Remove all threads from this group?',
      'Could not complete the action. Check your connection and access.', 'Could not open the pull request.',
      'Could not refresh the pull request.', 'No pull requests found.', 'Resets: %1$s', 'Attachment-only message']) {
      const value = resources.find(item => item.name === nativeResourceName(label))?.value;
      assert.ok(value, locale + ' ' + label);
      if (locale !== 'en' && label !== 'Persistent') assert.notEqual(value, label, locale + ' ' + label);
      if (label.startsWith('Resets:')) assert.ok(value.includes('%1$s'), locale);
    }
    if (locale === 'zh') {
      for (const label of ['Pull requests', 'Search pull requests or paste URL', 'Loading pull requests…',
        'Could not load pull requests. Check the connection and access.', 'Could not load the pull-request diff.',
        'Could not complete the pull-request action.', 'Could not open the pull request.',
        'Could not refresh the pull request.', 'No pull requests found.']) {
        assert.match(resources.find(item => item.name === nativeResourceName(label)).value, /拉取请求/);
      }
    }
  }
});

test('OHOS-only composer, archive, gallery and voice strings survive locale regeneration', async () => {
  const { DEFAULT_LOCALES, nativeResourceName } = await import('../scripts/sync-i18n.ts');
  const labels = [
    'File suggestions are unavailable without a connected project.',
    'Pull request suggestions are unavailable for this thread.',
    'Could not load file suggestions. Check access and retry.',
    'Could not load pull request suggestions. Check access and retry.',
    'Show archived',
    'Show archived threads',
    'Loading archived threads…',
    'Archived threads are unavailable for the connected environments.',
    'Could not load archived threads. Check access and retry.',
    'No archived threads found.',
    'Image %1$s of %2$s',
    'Recognition service is unavailable.',
    'Microphone access was denied.',
    'Could not start the microphone. Try again.',
    'Close image',
    'Image unavailable',
    'Tap to speak (Mandarin)',
    'Starting voice input…',
    'Listening %1$s',
    'Tap to stop',
    'Stop voice',
    'Transcribing…',
    'No audio detected',
    'Loading provider commands…',
    'No provider commands available.',
    'Choose a model',
    'No speech was detected.',
  ];
  const messages = JSON.parse(readFileSync(resolve(projectRoot, 'apps/ohos/runtime-bundle/scripts/native-messages.json')));
  for (const [locale, directory] of Object.entries(DEFAULT_LOCALES)) {
    const resources = JSON.parse(readFileSync(resolve(etsRoot, '../resources', directory, 'element/string.json'))).string;
    for (const literal of ['&#91;', '&#93;', 'en-US', 'zh-CN']) {
      assert.ok(!resources.some(item => item.name === nativeResourceName(literal)), locale + ' ' + literal);
    }
    for (const label of labels) {
      const value = resources.find(item => item.name === nativeResourceName(label))?.value;
      assert.ok(value, locale + ' ' + label);
      if (locale !== 'en') assert.notEqual(value, label, locale + ' ' + label);
      assert.deepEqual((value.match(/%\d+\$s/g) ?? []).sort(), (label.match(/%\d+\$s/g) ?? []).sort(), locale + ' ' + label);
      if (locale !== 'en') assert.equal(value, messages[locale][label], locale + ' ' + label);
    }
  }
});

test('AC-106 typing a PR number waits for submit even after the first valid digit', async () => {
  const { PullRequestListPage } = await loadNativeModule('features/pullrequests/PullRequestListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new PullRequestListPage();
  page.visible = true;
  page.environmentId = 'e';
  const opened = [];
  const calls = [];
  page.open = (_, detail) => opened.push(detail.number);
  page.bridge = { developer: async command => { calls.push(command); return { number: 42 }; } };
  const url = 'https://github.com/org/repo/pull/42';
  for (const char of url) page.changeQuery(page.query + char);
  assert.equal(calls.length, 0);
  await page.submitQuery();
  assert.equal(calls[0].input.url, url);
  assert.deepEqual(opened, [42]);
});

test('AC-106 URL search accepts PR subpages and ignores partial URLs during typing', async () => {
  const { PullRequestListPage } = await loadNativeModule('features/pullrequests/PullRequestListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new PullRequestListPage(); page.visible = true; page.environmentId = 'e'; let calls = 0;
  page.bridge = { developer: async () => { calls++; throw new Error('bad url'); } };
  page.changeQuery('https://github.com/org/repo/pull/');
  assert.equal(calls, 0);
  page.changeQuery('https://github.com/org/repo/pull/42/files');
  assert.equal(calls, 1);
});

test('OHOS global developer lists drop old environment results and project filters on switch', async () => {
  const mocks = { ConfigurationConstant: {}, resourceManager: {}, NavPathStack: class {}, window: {}, KeyboardAvoidMode: { OFFSET: 0 } };
  const { Index } = await loadNativeModule('pages/Index.ets', mocks, true);
  const index = new Index();
  index.state = homeFixture({ activeId: 'lost', environments: [{ id: 'lost', phase: 'disconnected' },
    { id: 'connected', phase: 'connected' }, { id: 'second', phase: 'connected' }] });
  assert.equal(index.activeEnvironment(), 'connected');
  index.state.activeId = 'second';
  assert.equal(index.activeEnvironment(), 'second');
  for (const name of ['PullRequestListPage', 'IssueListPage']) {
    const mod = await loadNativeModule('features/pullrequests/' + name + '.ets', mocks, true);
    const page = new mod[name]();
    const calls = [];
    Object.assign(page, { state: index.state, environmentId: 'connected', initialProjectId: '', visible: true,
      bridge: { developer: command => new Promise(resolve => calls.push({ command, resolve })) } });
    page.projectId = 'project';
    const old = page.load();
    assert.equal(calls[0].command.input.projectId, 'project');
    const changed = page.switchEnvironment('second');
    assert.equal(calls[1].command.environmentId, 'second');
    assert.equal(calls[1].command.input.projectId, undefined);
    calls[1].resolve({ entries: ['second'], errors: [] }); await changed;
    calls[0].resolve({ entries: ['old'], errors: [] }); await old;
    assert.equal(page.rows.entries[0], 'second');
  }
  index.state.environments = index.state.environments.slice(0, 1);
  assert.equal(index.activeEnvironment(), '');
});

test('thread routes retain their project across partial Home updates until live removal', async () => {
  for (const name of ['PullRequestListPage', 'IssueListPage']) {
    const mod = await loadNativeModule('features/pullrequests/' + name + '.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
    const page = new mod[name]();
    const calls = [];
    Object.assign(page, { state: homeFixture({ home: { projects: [], syncing: true } }),
      environmentId: 'connected', initialProjectId: 'p', bridge: { developer: async command => {
        calls.push(command.input.projectId); return { entries: [], errors: [] };
      } } });
    page.aboutToAppear();
    page.projectsChanged();
    page.state.home.syncing = false;
    page.projectsChanged();
    assert.deepEqual(calls, ['p']);
    page.state.home.projects = [{ id: 'p', environmentId: 'connected' }];
    page.projectsChanged();
    page.state.home.projects = [];
    page.state.home.liveProjects = { connected: false, other: true };
    page.projectsChanged();
    assert.equal(page.projectId, 'p');
    page.state.home.liveProjects.connected = true;
    page.projectsChanged();
    assert.deepEqual(calls, ['p']);
  }
});

test('OHOS scratch launch needs no projects, and changing projects invalidates old branch results', async () => {
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new ThreadListPage(); const calls = [];
  page.visible = true;
  page.state = homeFixture({ home: { projects: [], models: [{ environmentId: 'connected', scratchWorkspaceRoot: '/scratch',
    defaultRuntimeMode: 'approval-required', choices: [{ instanceId: 'pi', slug: 'm', traits: [] }] }], canOperate: { connected: true } } });
  page.bridge = { developer: command => { calls.push(command); return Promise.resolve({ projectId: 'scratch' }); },
    chat: command => { calls.push(command); return Promise.resolve('thread'); } };
  assert.equal(page.emptyState.action.kind, 'newThread');
  page.startNew(); assert.equal(page.project.isScratch, true); assert.equal(page.project.runtimeMode, 'approval-required'); assert.equal(calls.length, 0);
  page.prompt = 'hello'; await page.submit();
  assert.equal(calls[0].kind, 'project-ensure-scratch'); assert.equal(calls[1].projectId, 'scratch');
  assert.equal(calls[1].worktreeBase, undefined);
  const pending = [];
  page.newThread = true;
  page.bridge.developer = command => new Promise(resolve => pending.push({ command, resolve }));
  page.chooseProject({ environmentId: 'connected', id: 'git', cwd: '/repo' });
  page.chooseProject({ environmentId: 'connected', id: 'plain', cwd: '/plain' });
  assert.equal(pending[0].command.input.cwd, '/repo');
  pending[1].resolve({ isRepo: false, refs: [], nextCursor: null });
  pending[0].resolve({ isRepo: true, refs: [{ name: 'main', current: true }], nextCursor: null });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.branchStatus, 'plain');
  assert.equal(page.worktree, false); assert.equal(page.baseRef, ''); assert.equal(page.branches.length, 0);
});

test('OHOS new worktrees use the chosen branch and current checkout omits worktree options', async () => {
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new ThreadListPage(); const calls = [];
  page.visible = true;
  page.state = homeFixture({ home: { models: [{ environmentId: 'connected', choices: [{ instanceId: 'pi', slug: 'm', traits: [] }] }],
    canOperate: { connected: true } } });
  page.bridge = { developer: async command => command.input.cursor === 1 ?
    { isRepo: true, refs: [{ name: 'origin/next', isRemote: true }], nextCursor: null } :
    { isRepo: true, hasPrimaryRemote: false, refs: [{ name: 'main', isDefault: true }, { name: 'topic', current: true }], nextCursor: 1 },
    chat: async command => { calls.push(command); return 'thread'; } };
  page.startNew();
  page.project.cwd = '/repo';
  await page.loadBranches(page.project);
  assert.equal(page.currentBranch(), 'topic'); assert.equal(page.baseRef, 'topic');
  await page.loadBranches(page.project, page.nextCursor);
  assert.equal(page.branches.length, 3);
  for (const branch of ['', 'topic', 'origin/next']) {
    page.newThread = true; page.prompt = 'hello'; page.worktree = !!branch;
    if (branch) page.baseRef = branch;
    await page.submit();
  }
  assert.deepEqual(calls.map(command => command.worktreeBase), [undefined, 'topic', 'origin/next']);
  assert.deepEqual(calls.map(command => command.startFromOrigin), [false, true, true],
    'a local-only root must not suppress fetching upstreams in tracked repositories');
  for (const startFromOrigin of [false, true]) {
    page.state.home.projects = [{ ...page.project, startFromOrigin }];
    page.newThread = true; page.prompt = 'launch after settings change';
    await page.submit();
    assert.equal(calls.at(-1).startFromOrigin, startFromOrigin);
  }
});

test('OHOS new threads use the latest project runtime mode after a home refresh', async () => {
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new ThreadListPage(); const calls = [];
  page.visible = true;
  page.state = homeFixture({ home: { projects: [{ id: 'project', environmentId: 'connected', title: 'Project',
    environmentLabel: 'Environment', runtimeMode: 'approval-required' }],
    models: [{ environmentId: 'connected', choices: [{ instanceId: 'pi', slug: 'm', traits: [] }] }],
    canOperate: { connected: true } } });
  page.bridge = { chat: async command => { calls.push(command); return 'thread'; } };
  page.startNew();
  page.state.home.projects = [{ id: 'project', environmentId: 'connected', title: 'Project refreshed',
    environmentLabel: 'Environment', runtimeMode: 'auto-accept-edits' }];
  page.prompt = 'hello';
  await page.submit();
  assert.equal(calls[0].runtimeMode, 'auto-accept-edits');
});

test('worktree picker accepts custom refs alongside branches and clears them on project change', async () => {
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new ThreadListPage(); const calls = [];
  page.visible = true;
  page.state = homeFixture({ home: { models: [{ environmentId: 'connected', choices: [{ instanceId: 'pi', slug: 'm', traits: [] }] }],
    canOperate: { connected: true } } });
  page.bridge = { chat: async command => { calls.push(command); return 'thread'; } };
  page.startNew(); page.worktree = true;
  page.branches = [{ name: 'main', isDefault: true }, { name: 'Custom' }];
  page.baseRef = 'main';
  assert.equal(page.branchOptions().length, 3);
  page.selectBranch(2);
  assert.equal(page.customRef, true);
  for (const ref of ['   ', ' v1.2.3 ', 'fa18abc', 'HEAD']) {
    page.newThread = true; page.prompt = 'start'; page.baseRef = ref;
    await page.submit();
  }
  page.selectBranch(1);
  assert.equal(page.customRef, false);
  page.newThread = true; page.prompt = 'start'; await page.submit();
  assert.deepEqual(calls.map(item => item.worktreeBase), ['v1.2.3', 'fa18abc', 'HEAD', 'Custom']);
  page.selectBranch(2); page.baseRef = 'HEAD';
  page.chooseProject({ id: 'other', environmentId: 'connected' });
  assert.equal(page.customRef, false); assert.equal(page.baseRef, '');
});

test('default local main fetches its upstream even when remote refs are not on the first page', async () => {
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new ThreadListPage(); const calls = [];
  page.visible = true;
  page.state = homeFixture({ home: { models: [{ environmentId: 'connected', choices: [{ instanceId: 'pi', slug: 'm', traits: [] }] }],
    canOperate: { connected: true } } });
  page.bridge = { developer: async () => ({ isRepo: true, hasPrimaryRemote: true, refs: [{ name: 'main', isDefault: true, current: true }] }),
    chat: async command => { calls.push(command); return 'thread'; } };
  page.startNew(); page.project.cwd = '/repo'; await page.loadBranches(page.project);
  page.prompt = 'hello'; page.worktree = true; await page.submit();
  assert.equal(calls[0].worktreeBase, 'main');
  assert.equal(calls[0].startFromOrigin, true);
});

test('a plain project can launch from tracked Git repositories without inventing a root branch', async () => {
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new ThreadListPage(); const calls = [];
  page.visible = true;
  page.state = homeFixture({ home: { models: [{ environmentId: 'connected', choices: [{ instanceId: 'pi', slug: 'm', traits: [] }] }],
    canOperate: { connected: true } } });
  page.bridge = { developer: async command => ({ isRepo: false, refs: [], hasWorktreeRepositories: command.input.projectId === 'project' }),
    chat: async command => { calls.push(command); return 'thread'; } };
  page.startNew(); page.project.cwd = '/folder'; await page.loadBranches(page.project);
  page.prompt = 'hello'; page.worktree = true; await page.submit();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].worktreeBase, 'HEAD');
  assert.equal(calls[0].startFromOrigin, true);
  assert.equal(page.branches.length, 0);
  for (const baseRef of ['  release/v2  ', '   ']) {
    page.newThread = true; page.prompt = 'hello'; page.baseRef = baseRef;
    await page.submit();
  }
  assert.deepEqual(calls.map(call => call.worktreeBase), ['HEAD', 'release/v2', 'HEAD']);
  page.baseRef = 'stale';
  page.chooseProject({ id: 'empty', environmentId: 'connected' });
  assert.equal(page.baseRef, '');
  page.newThread = true; page.project.cwd = '/folder'; await page.loadBranches(page.project);
  page.prompt = 'hello'; page.worktree = true; await page.submit();
  assert.equal(calls.length, 3);
});

test('OHOS user grid keeps files separate and pairs images in order', async () => {
  const { UserMessageBubble } = await loadNativeModule('features/thread/components/UserMessageBubble.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const view = new UserMessageBubble();
  view.row = { attachments: ['image', 'file', 'image', 'image'].map((type, id) => ({ id, type })) };
  assert.deepEqual(Array.from(view.imageRows(), row => Array.from(row, image => image.id)), [[0, 2], [3]]);
  assert.deepEqual(Array.from(view.files(), file => file.id), [1]);
  assert.equal(view.author(), 'You');
  view.row = { ...view.row, attribution: 'guest', guestName: 'Ada' };
  assert.equal(view.author(), 'Ada');
});

test('OHOS preview matches shared folder naming for Latin folds, reserved names and long paths', async () => {
  const { projectPathPreview } = await import('../../entry/src/main/ets/features/thread/ProjectPaths.ts');
  const { newProjectFolderName } = await import('../../../../packages/shared/src/path.ts');
  for (const name of ['ĿŀŉĐđÐðßẞŁłØøÆæŒœÞþĦħıĸŊŋŦŧ', '你好', 'CoM9', 'a-'.repeat(40), 'Æsir Straße']) {
    assert.equal(projectPathPreview('/root', name), '/root/' + newProjectFolderName(name));
  }
});

test('cancelled New Thread prompts cannot follow the latest project to another host', async () => {
  const { ThreadListPage } = await loadNativeModule('features/thread/ThreadListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new ThreadListPage();
  const projects = ['a', 'b'].map(id => ({ id, environmentId: id }));
  page.state = homeFixture({ environments: projects.map(({ id }) => ({ id, phase: 'connected' })), home: {
    projects, threads: [{ environmentId: 'a', projectId: 'a', at: 1 }] } });
  page.startNew();
  assert.equal(page.project.id, 'a');
  page.prompt = 'private prompt';
  page.pickProject = true; page.chooseProject(projects[0]); page.pickProject = false;
  page.pickModel = true; page.pickModel = false;
  assert.equal(page.prompt, 'private prompt');
  page.feedback = 'error'; page.baseRef = 'private'; page.customRef = true;
  page.newThread = false;
  page.state.home.threads.push({ environmentId: 'b', projectId: 'b', at: 2 });
  page.startNew();
  assert.equal(page.project.id, 'b');
  assert.equal(page.prompt, '');
  page.prompt = 'cancel this'; page.feedback = 'error'; page.baseRef = 'private'; page.customRef = true;
  page.dismissNewThread();
  assert.deepEqual([page.newThread, page.prompt, page.feedback, page.baseRef, page.customRef], [false, '', '', '', false]);
});

function observeBrowse(view) {
  const browse = view.browse.bind(view);
  let pending;
  view.browse = (...args) => (pending = browse(...args));
  return () => { view.projectSettingsChanged(); return pending; };
}

test('Add Project browses once when grants, network and connection become ready', async () => {
  const { AddProjectView } = await loadNativeModule('features/thread/AddProjectView.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const view = new AddProjectView(); const paths = [];
  view.state = homeFixture({ home: { models: [{ environmentId: 'connected', addProjectBaseDirectory: '/repos/' }] } });
  view.bridge = { developer: async ({ input }) => { paths.push(input.partialPath); return { parentPath: input.partialPath }; } };
  await view.switchEnvironment('connected');
  assert.deepEqual(paths, []);
  const changed = observeBrowse(view);
  view.state.home.canOperate = { connected: true };
  await Promise.all([changed(), changed()]);
  assert.deepEqual(paths, ['/repos/']);
  assert.equal(view.directory.parentPath, '/repos/');
  view.state.network = 'offline';
  await view.switchEnvironment('connected');
  view.state.network = 'online'; await changed();
  assert.deepEqual(paths, ['/repos/', '/repos/']);
});

test('Add Project follows a late configured base until manual navigation and ignores stale results', async () => {
  const { AddProjectView } = await loadNativeModule('features/thread/AddProjectView.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const view = new AddProjectView(); const paths = [];
  const model = { environmentId: 'connected' };
  view.state = homeFixture({ home: { canOperate: { connected: true }, models: [model] } });
  const first = Promise.withResolvers();
  view.bridge = { developer: ({ input }) => {
    paths.push(input.partialPath);
    return paths.length === 1 ? first.promise : Promise.resolve({ parentPath: input.partialPath });
  } };
  const changed = observeBrowse(view);
  const initial = view.switchEnvironment('connected');
  model.addProjectBaseDirectory = ' /repos/ '; await changed();
  first.resolve({ parentPath: '/home' }); await initial;
  assert.equal(view.directory.parentPath, '/repos/');
  view.saving = true; model.addProjectBaseDirectory = '/other/'; view.projectSettingsChanged();
  assert.deepEqual(paths, ['~/', '/repos/']);
  view.saving = false; await changed();
  assert.equal(view.directory.parentPath, '/other/');
  await view.browse('/other/manual/');
  model.addProjectBaseDirectory = '/later/'; view.projectSettingsChanged();
  assert.deepEqual(paths, ['~/', '/repos/', '/other/', '/other/manual/']);
  await view.switchEnvironment('connected');
  assert.equal(view.directory.parentPath, '/later/');
  model.addProjectBaseDirectory = '  '; await changed();
  assert.equal(view.directory.parentPath, '~/');
  model.addProjectBaseDirectory = '/repos/'; await changed();
  view.state.home.models = []; await changed();
  assert.equal(view.directory.parentPath, '~/');
});

test('Add Project reconciles deferred settings after failed saves and preserves manual navigation', async () => {
  const { AddProjectView } = await loadNativeModule('features/thread/AddProjectView.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const view = new AddProjectView(); const paths = [];
  const model = { environmentId: 'connected', addProjectBaseDirectory: '/repos/', newProjectsRoot: '/new/' };
  view.state = homeFixture({ home: { canOperate: { connected: true }, models: [model] } });
  let submission;
  view.bridge = { developer: ({ kind, input }) => {
    if (kind !== 'filesystem-browse') return submission.promise;
    paths.push(input.partialPath);
    if (input.partialPath === '/blocked/') return Promise.reject(new Error('browse failed'));
    return Promise.resolve({ parentPath: input.partialPath });
  } };
  await view.switchEnvironment('connected');
  const failSave = async settings => {
    submission = Promise.withResolvers();
    const saving = view.save();
    assert.equal(view.saving, true);
    const before = paths.slice();
    Object.assign(model, settings);
    view.projectSettingsChanged();
    assert.deepEqual(paths, before);
    submission.reject(new Error('save failed'));
    await saving;
  };
  await failSave({});
  assert.equal(view.feedback, 'Could not add project');
  await failSave({ addProjectBaseDirectory: '/changed/' });
  assert.equal(view.directory.parentPath, '/changed/');
  assert.equal(view.feedback, 'Could not add project');
  view.createNew = true; view.name = 'project';
  await failSave({ newProjectsRoot: '', addProjectBaseDirectory: '' });
  assert.equal(view.createNew, false);
  assert.equal(view.directory.parentPath, '~/');
  assert.equal(view.feedback, 'Could not add project');
  await failSave({ addProjectBaseDirectory: '/blocked/' });
  assert.equal(view.retryPath, '/blocked/');
  assert.equal(view.feedback, 'Could not add project');
  await view.browse(view.retryPath);
  assert.equal(view.feedback, 'Could not open folder');
  await view.browse('/manual/');
  assert.equal(view.feedback, '');
  await failSave({ addProjectBaseDirectory: '/other/' });
  assert.equal(view.directory.parentPath, '/manual/');
  assert.equal(view.feedback, 'Could not add project');
  assert.deepEqual(paths, ['/repos/', '/changed/', '~/', '/blocked/', '/blocked/', '/manual/']);
});

for (const mode of ['automatic', 'manual']) {
  for (const action of ['switching back', 'losing the project root']) {
    test(`Add Project resumes a cancelled ${mode} browse after ${action}`, async () => {
      const { AddProjectView } = await loadNativeModule('features/thread/AddProjectView.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
      const view = new AddProjectView();
      const model = { environmentId: 'connected', addProjectBaseDirectory: '/repos/', newProjectsRoot: '/new/' };
      view.state = homeFixture({ home: { canOperate: { connected: true }, models: [model] } });
      const paths = [], roots = [];
      const first = Promise.withResolvers(), resumed = Promise.withResolvers();
      view.bridge = { developer: ({ kind, input }) => {
        if (kind === 'project-create') {
          roots.push(input.workspaceRoot);
          return Promise.reject(new Error('save failed'));
        }
        paths.push(input.partialPath);
        if (paths.length === 1) return Promise.resolve({ parentPath: input.partialPath });
        return paths.length === 2 ? first.promise : resumed.promise;
      } };
      await view.switchEnvironment('connected');
      const changed = observeBrowse(view);
      const target = mode === 'manual' ? '/repos/child/' : '/changed/';
      if (mode === 'manual') {
        void view.browse(target);
        model.addProjectBaseDirectory = '/other/';
      } else {
        const saving = view.save();
        model.addProjectBaseDirectory = target;
        view.projectSettingsChanged();
        await saving;
        assert.equal(view.feedback, 'Could not add project');
      }
      const cancelled = changed();
      assert.equal(view.loading, true);
      view.selectMode(true);
      assert.equal(view.loading, false);
      assert.equal(view.feedback, '');
      if (action === 'switching back') {
        view.selectMode(false);
      } else {
        view.editName('draft');
        model.newProjectsRoot = '';
        view.projectSettingsChanged();
        assert.equal(view.name, '');
      }
      assert.equal(view.createNew, false);
      assert.deepEqual(paths, ['/repos/', target, target]);
      const retry = changed();
      first.resolve({ parentPath: '/stale/' });
      await cancelled;
      assert.equal(view.loading, true);
      assert.equal(view.retryPath, target);
      assert.equal(view.directory.parentPath, '/repos/');
      await view.save();
      assert.deepEqual(roots, mode === 'manual' ? [] : ['/repos/']);
      resumed.resolve({ parentPath: target });
      await retry;
      assert.equal(view.loading, false);
      assert.equal(view.retryPath, '');
      assert.equal(view.feedback, '');
      model.newProjectsRoot = '/new/';
      view.selectMode(true);
      view.selectMode(false);
      assert.deepEqual(paths, ['/repos/', target, target]);
      await view.save();
      assert.equal(roots.at(-1), target);
    });
  }
}

for (const outcome of ['succeeds', 'fails']) {
  test(`Add Project preserves the creation error when the resumed child browse ${outcome} after root loss`, async () => {
    const { AddProjectView } = await loadNativeModule('features/thread/AddProjectView.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
    const view = new AddProjectView();
    const model = { environmentId: 'connected', addProjectBaseDirectory: '/a/', newProjectsRoot: '/new/' };
    view.state = homeFixture({ home: { canOperate: { connected: true }, models: [model] } });
    const paths = [];
    const first = Promise.withResolvers(), creation = Promise.withResolvers(), resumed = Promise.withResolvers();
    view.bridge = { developer: ({ kind, input }) => {
      if (kind === 'project-create-new') return creation.promise;
      paths.push(input.partialPath);
      if (paths.length === 1) return Promise.resolve({ parentPath: input.partialPath });
      return paths.length === 2 ? first.promise : resumed.promise;
    } };
    await view.switchEnvironment('connected');
    const changed = observeBrowse(view);
    const cancelled = view.browse('/a/child');
    view.selectMode(true);
    view.editName('draft');
    const saving = view.save();
    assert.equal(view.saving, true);
    model.newProjectsRoot = '';
    view.projectSettingsChanged();
    assert.equal(view.createNew, true);
    first.reject(new Error('stale browse'));
    await cancelled;
    creation.reject(new Error('save failed'));
    await saving;

    assert.equal(view.createNew, false);
    assert.deepEqual(paths, ['/a/', '/a/child', '/a/child']);
    assert.equal(view.feedback, 'Could not add project');
    const retry = changed();
    if (outcome === 'fails') resumed.reject(new Error('browse failed'));
    else resumed.resolve({ parentPath: '/a/child' });
    await retry;
    assert.equal(view.loading, false);
    assert.equal(view.directory.parentPath, outcome === 'fails' ? '/a/' : '/a/child');
    assert.equal(view.retryPath, outcome === 'fails' ? '/a/child' : '');
    for (let i = 0; i < 3; i++) {
      view.state.home = { ...view.state.home };
      await changed();
    }
    assert.deepEqual(paths, ['/a/', '/a/child', '/a/child']);
    assert.equal(view.feedback, 'Could not add project');
  });

  test(`Add Project keeps the save error when a second automatic browse ${outcome}`, async () => {
    const { AddProjectView } = await loadNativeModule('features/thread/AddProjectView.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
    const view = new AddProjectView();
    view.state = homeFixture({ home: { canOperate: { connected: true } } });
    const first = Promise.withResolvers();
    view.bridge = { developer: ({ kind, input }) => {
      if (kind !== 'filesystem-browse') return Promise.reject(new Error('save failed'));
      if (input.partialPath === '/first/') return first.promise;
      if (input.partialPath === '/second/' && outcome === 'fails') return Promise.reject(new Error('browse failed'));
      return Promise.resolve({ parentPath: input.partialPath });
    } };
    await view.switchEnvironment('connected');
    const changed = observeBrowse(view);
    const changeBase = addProjectBaseDirectory => {
      view.state.home = { ...view.state.home, models: [{ environmentId: 'connected', newProjectsRoot: '/new/', addProjectBaseDirectory }] };
      return changed();
    };
    const saving = view.save();
    changeBase('/first/');
    await saving;
    assert.equal(view.loading, true);
    assert.equal(view.retryPath, '/first/');
    assert.equal(view.feedback, 'Could not add project');
    const latest = changeBase('/second/');
    assert.equal(view.feedback, 'Could not add project');
    await latest;
    first.resolve({ parentPath: '/first/' });
    await first.promise;
    assert.equal(view.feedback, 'Could not add project');
    if (outcome === 'fails') {
      assert.equal(view.retryPath, '/second/');
      await view.browse(view.retryPath);
      assert.equal(view.feedback, 'Could not open folder');
    } else {
      assert.equal(view.directory.parentPath, '/second/');
      const retry = view.save();
      assert.equal(view.feedback, '');
      await retry;
      assert.equal(view.feedback, 'Could not add project');
      view.selectMode(true);
      assert.equal(view.feedback, '');
      view.editName('project');
      await view.save();
      assert.equal(view.feedback, 'Could not add project');
      view.editName('renamed');
      assert.equal(view.feedback, '');
      await view.save();
      view.selectMode(false);
      assert.equal(view.feedback, '');
      await view.save();
      await view.browse('/manual/');
      assert.equal(view.feedback, '');
      await view.save();
      await view.switchEnvironment('connected');
      assert.equal(view.feedback, '');
    }
  });
}

test('the native bridge drops previous detail rows on an empty replacement even without row deltas', async () => {
  const { RuntimeBridge } = await loadNativeModule('bridge/RuntimeBridge.ets', {
    worker: { ThreadWorker: class { postMessage() {} } }, setTimeout: () => 1, clearTimeout() {}, ConfigurationConstant: {}, resourceManager: {} });
  const bridge = new RuntimeBridge(); bridge.context = { filesDir: '/sandbox', cacheDir: '/cache' };
  bridge.getCloudConfig = () => ({ clerkPublishableKey: '', clerkTemplate: '', relayUrl: '' });
  bridge.start();
  let detail;
  const watch = bridge.watchThread({ environmentId: 'a', id: 'thread' }, snapshot => { detail = snapshot; });
  const send = frame => bridge.instance.onmessage({ data: { type: 'THREAD', value: JSON.stringify({ watch, ...frame }) } });
  send({ status: 'live', commands: [{ name: 'goal' }], rows: [{ key: 'message' }], title: 'Private', canOperate: true });
  send({ status: 'cached', incremental: true, rows: [], canOperate: false });
  assert.equal(detail.rows[0].key, 'message');
  assert.equal(detail.commands[0].name, 'goal');
  send({ status: 'live', incremental: true, rows: [], commands: [], canOperate: true });
  assert.equal(detail.commands.length, 0);
  assert.equal(detail.rows[0].key, 'message');
  send({ status: 'empty', incremental: true, rows: [], title: '', canOperate: false });
  assert.equal(detail.rows.length, 0);
  assert.equal(detail.title, '');
  const { ThreadDetailPage } = await loadNativeModule('features/thread/ThreadDetailPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new ThreadDetailPage();
  page.thread = { environmentId: 'a', id: 'thread', title: 'Private' };
  page.detail = detail;
  assert.equal(page.threadTitle(), 'Thread');
  page.state.environments = [{ id: 'a', phase: 'disconnected' }];
  assert.equal(page.threadTitle(), 'Private');
});

test('Add Project follows the selected host, previews server folder names and blocks unsupported creation', async () => {
  const { AddProjectView } = await loadNativeModule('features/thread/AddProjectView.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const view = new AddProjectView(); const calls = [];
  view.state = homeFixture({ environments: ['a', 'b'].map(id => ({ id, phase: 'connected' })), home: {
    canOperate: { a: true, b: true }, models: [{ environmentId: 'a', newProjectsRoot: '/projects/', addProjectBaseDirectory: '  /repos/  ' },
      { environmentId: 'b', addProjectBaseDirectory: '  ' }] } });
  view.bridge = { developer: async command => { calls.push(command); return { parentPath: '/repos', entries: [], projectId: 'new' }; } };
  await view.switchEnvironment('a');
  assert.equal(calls[0].input.partialPath, '/repos/');
  view.createNew = true;
  assert.equal(view.projectSummary(), 'Goes in /projects/');
  view.name = '  Café Łódź!  ';
  assert.equal(view.projectSummary(), 'Creates /projects/cafe-lodz');
  view.state.home.models[0].newProjectsRoot = 'C:\\Dev';
  view.name = 'CON';
  assert.equal(view.projectSummary(), 'Creates C:\\Dev\\con-project');
  await view.save();
  assert.equal(calls[1].kind, 'project-create-new');
  assert.deepEqual({ ...calls[1].input }, { name: 'CON' });
  view.state.home.models[0].newProjectsRoot = '';
  view.projectSettingsChanged();
  assert.equal(view.createNew, false);
  view.createNew = true;
  await view.switchEnvironment('b');
  assert.equal(view.createNew, false);
  assert.equal(calls[2].input.partialPath, '~/');
  view.createNew = true; view.name = 'blocked'; await view.save();
  assert.equal(calls.length, 3);
});

test('clearing a host removes its cache slots, temporary files and the legacy archive', async () => {
  const deleted = [];
  const files = ['0.json', '63.json.tmp', '125.json', '1024.json.tmp', 'thread-index.json', 'thread-index.json.tmp',
    'query.json', 'threads.json', 'threads.json.tmp', 'server-config.json', 'shell.json'];
  const mocks = { util: { TextEncoder: { create: () => ({}) }, TextDecoder: { create: () => ({}) } },
    preferences: { accessSync: () => true, listFileSync: () => files, unlinkSync: path => deleted.push(path),
      rmdirSync: folder => assert.equal(folder, '/cache/env_host') } };
  const { FileCacheStorage } = await loadNativeModule('platform/FileCacheStorage.ets', mocks);
  new FileCacheStorage('/cache').clear('host');
  assert.deepEqual(deleted, files.map(name => '/cache/env_host/' + name));
});

function storageMocks(events) {
  const preferences = {
    accessSync: () => true, OpenMode: { READ_ONLY: 0, CREATE: 1, WRITE_ONLY: 2, TRUNC: 4, DIR: 8 },
    openSync(path, mode) {
      if (!path.endsWith('.tmp')) assert.ok(mode === 0 || mode === this.OpenMode.DIR);
      return { fd: path };
    },
    writeSync: (_, buffer) => buffer.byteLength,
    fsyncSync: path => events.push('sync ' + path), closeSync: file => events.push('close ' + file.fd),
    renameSync: (from, to) => { assert.equal(from, to + '.tmp'); events.push('rename ' + to); },
    unlinkSync: path => events.push('unlink ' + path),
  };
  return { preferences, util: { TextEncoder: { create: () => ({ encodeInto: data => new TextEncoder().encode(data) }) },
    TextDecoder: { create: () => ({}) } } };
}

function durableEvents(dir, name) {
  const path = dir + '/' + name;
  return ['sync ' + path + '.tmp', 'close ' + path + '.tmp', 'rename ' + path, 'sync ' + dir, 'close ' + dir];
}

test('only independent cache files skip fsync and thread reclamation follows durable publication', async () => {
  const events = [];
  const { FileCacheStorage } = await loadNativeModule('platform/FileCacheStorage.ets', storageMocks(events));
  const files = new FileCacheStorage('/cache');
  const dir = '/cache/env_host';
  for (const key of ['shell', 'query', 'server-config']) {
    files.save('host', key, '{}');
    const path = dir + '/' + key + '.json';
    assert.deepEqual(events.splice(0), ['close ' + path + '.tmp', 'rename ' + path]);
  }
  const buffer = new BufferedCacheStorage(files, () => () => {});
  buffer.save('host', 'thread-index', '{}');
  buffer.save('host', 0, 'a');
  buffer.save('host', 1, 'b');
  buffer.remove('host', 2);
  buffer.remove('host', 'threads');
  buffer.flush();
  assert.deepEqual(events, [...durableEvents(dir, '0.json'), ...durableEvents(dir, '1.json'),
    ...durableEvents(dir, 'thread-index.json'), 'unlink ' + dir + '/2.json', 'unlink ' + dir + '/threads.json']);
});

test('a platform requiring a directory descriptor can still sync the renamed index', async () => {
  const events = [];
  const mocks = storageMocks(events);
  const fs = mocks.preferences;
  const open = fs.openSync.bind(fs);
  const dir = '/cache/env_host';
  fs.openSync = (path, mode) => {
    if (path === dir && mode === fs.OpenMode.READ_ONLY) throw { code: 13900019 };
    return open(path, mode);
  };
  const { FileCacheStorage } = await loadNativeModule('platform/FileCacheStorage.ets', mocks);
  new FileCacheStorage('/cache').save('host', 'thread-index', '{}');
  assert.deepEqual(events, durableEvents(dir, 'thread-index.json'));
});

test('directory open or fsync failures retain old threads until a durable retry', async () => {
  const events = [];
  const mocks = storageMocks(events);
  const fs = mocks.preferences;
  const { openSync, fsyncSync } = fs;
  const dir = '/cache/env_host';
  const { FileCacheStorage } = await loadNativeModule('platform/FileCacheStorage.ets', mocks);
  const buffer = new BufferedCacheStorage(new FileCacheStorage('/cache'), () => () => {});
  buffer.save('host', 1, 'payload');
  buffer.save('host', 'thread-index', '{}');
  buffer.remove('host', 0);
  fs.openSync = (path, mode) => {
    if (path === dir) throw { code: 13900012 };
    return openSync(path, mode);
  };
  assert.throws(() => buffer.flush());
  assert.ok(!events.includes('rename ' + dir + '/thread-index.json'));
  fs.openSync = openSync;
  fs.fsyncSync = path => {
    if (path === dir && events.at(-1) === 'rename ' + dir + '/thread-index.json') throw { code: 13900005 };
    fsyncSync(path);
  };
  assert.throws(() => buffer.flush());
  assert.equal(events.at(-1), 'close ' + dir);
  assert.ok(!events.includes('unlink ' + dir + '/0.json'));
  fs.fsyncSync = fsyncSync;
  buffer.flush();
  assert.equal(events.at(-1), 'unlink ' + dir + '/0.json');
});

test('encrypted catalog save retains file and directory fsync', async () => {
  const events = [];
  const huks = { HuksTag: {}, HuksKeyAlg: {}, HuksKeySize: {}, HuksCipherMode: {}, HuksKeyPadding: {}, HuksKeyPurpose: {},
    async hasKeyItem() { return true; }, async initSession() { return { handle: 1 }; },
    async finishSession(_, { inData }) { return { outData: new Uint8Array(inData.length + 16) }; } };
  const { EncryptedCatalogStorage } = await loadNativeModule('platform/EncryptedCatalogStorage.ets', { ...storageMocks(events), huks });
  await new EncryptedCatalogStorage('/isolated', { randomBytes: size => new Uint8Array(size) }).save('{}');
  assert.deepEqual(events, durableEvents('/isolated', 'catalog.enc'));
});

test('project summary translations are present in each native catalog', async () => {
  const { DEFAULT_LOCALES, nativeResourceName } = await import('../scripts/sync-i18n.ts');
  const messages = JSON.parse(readFileSync(resolve(projectRoot, 'apps/ohos/runtime-bundle/scripts/native-messages.json')));
  assert.equal(Object.keys(DEFAULT_LOCALES).length, 11);
  for (const [locale, directory] of Object.entries(DEFAULT_LOCALES)) {
    const { string } = JSON.parse(readFileSync(resolve(etsRoot, '../resources', directory, 'element/string.json')));
    for (const key of ['Goes in %1$s', 'Creates %1$s']) {
      const translation = locale === 'en' ? key : messages[locale][key];
      assert.ok(translation?.includes('%1$s'), locale);
      assert.equal(string.find(row => row.name === nativeResourceName(key))?.value, translation, locale);
    }
  }
});

test('failed child navigation blocks adding the previous folder until a successful browse', async () => {
  const { AddProjectView } = await loadNativeModule('features/thread/AddProjectView.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const view = new AddProjectView(); const roots = [];
  view.state = homeFixture({ home: { canOperate: { connected: true } } });
  let blocked = true;
  view.bridge = { developer: async ({ kind, input }) => {
    if (kind === 'project-create') { roots.push(input.workspaceRoot); return { projectId: 'p' }; }
    if (input.partialPath === '/parent/child' && blocked) throw new Error('unavailable');
    return { parentPath: input.partialPath === '~/' ? '/parent' : input.partialPath, entries: [] };
  } };
  await view.switchEnvironment('connected');
  await view.browse('/parent/child'); await view.save();
  assert.deepEqual(roots, []);
  view.state.home.models = [{ environmentId: 'connected', newProjectsRoot: '/new/' }];
  const changed = observeBrowse(view);
  view.selectMode(false);
  assert.equal(view.feedback, 'Could not open folder');
  view.selectMode(true);
  view.selectMode(false);
  assert.equal(view.loading, true);
  await changed();
  assert.equal(view.feedback, 'Could not open folder');
  assert.equal(view.retryPath, '/parent/child');
  blocked = false;
  await view.browse('/parent/child');
  const saving = view.save();
  view.selectMode(true);
  assert.equal(view.createNew, false);
  await saving;
  assert.deepEqual(roots, ['/parent/child']);
});

test('OHOS adding a project uses the last host directory and blocks a duplicate submit', async () => {
  const { AddProjectView } = await loadNativeModule('features/thread/AddProjectView.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const view = new AddProjectView(); const calls = []; const added = [];
  view.state = homeFixture({ environments: [{ id: 'connected', phase: 'connected' }, { id: 'b', phase: 'connected' }],
    home: { canOperate: { connected: true, b: true }, models: [{ environmentId: 'connected', defaultRuntimeMode: 'full-access' },
      { environmentId: 'b', defaultRuntimeMode: 'approval-required' }] } });
  view.bridge = { developer: command => new Promise(resolve => calls.push({ command, resolve })) };
  view.added = project => added.push(project);
  view.aboutToAppear();
  const next = view.switchEnvironment('b');
  calls[1].resolve({ parentPath: '/b', entries: [] }); await next;
  calls[0].resolve({ parentPath: '/old', entries: [] }); await Promise.resolve();
  const save = view.save(); void view.save();
  assert.equal(calls.length, 3); assert.equal(calls[2].command.environmentId, 'b');
  assert.equal(calls[2].command.kind, 'project-create'); assert.equal(calls[2].command.input.workspaceRoot, '/b');
  calls[2].resolve({ projectId: 'added', title: 'B', workspaceRoot: '/b' }); await save;
  assert.equal(added[0].id, 'added'); assert.equal(added[0].environmentId, 'b');
  assert.equal(added[0].runtimeMode, 'approval-required');
});

test('OHOS usage switches hosts without carrying stale totals, filters or limits', async () => {
  const { UsagePage } = await loadNativeModule('features/usage/UsagePage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const view = new UsagePage(); const calls = [];
  view.environmentId = 'a'; view.hiddenProviders = ['one']; view.limits = { accounts: ['a'] };
  const limitsRequested = Promise.withResolvers();
  view.bridge = { developer: command => new Promise(resolve => {
    calls.push({ command, resolve });
    if (command.kind === 'usage-limits') limitsRequested.resolve();
  }) };
  const old = view.load(); const latest = view.switchEnvironment('b');
  assert.equal(view.limits, undefined); assert.equal(view.hiddenProviders.length, 0);
  calls[0].resolve({ buckets: [], sinceDay: 'old' }); await old;
  calls[1].resolve({ buckets: [], sinceDay: 'new' }); await limitsRequested.promise;
  assert.equal(calls.length, 3); assert.equal(calls[2].command.environmentId, 'b');
  calls[2].resolve({ accounts: ['b'] }); await latest;
  assert.equal(view.summary.sinceDay, 'new'); assert.equal(view.limits.accounts[0], 'b');
});

test('scoped PR and issue pages keep the entry environment and project without global selectors', async () => {
  const mocks = { ConfigurationConstant: {}, resourceManager: {} };
  const projects = [
    { id: 'pull', title: 'Pull project', environmentId: 'fixture', supportsPullRequests: true, supportsIssues: false },
    { id: 'issue', title: 'Issue project', environmentId: 'fixture', supportsPullRequests: false, supportsIssues: true },
    { id: 'plain', title: 'Plain project', environmentId: 'fixture', supportsPullRequests: false, supportsIssues: false },
    { id: 'other', title: 'Other environment', environmentId: 'other', supportsPullRequests: true, supportsIssues: true },
    { id: 'scratch', title: 'Scratch', environmentId: 'fixture', isScratch: true, supportsPullRequests: true, supportsIssues: true },
  ];
  for (const [name, expectedCapability] of [['PullRequestListPage', 'supportsPullRequests'], ['IssueListPage', 'supportsIssues']]) {
    const mod = await loadNativeModule('features/pullrequests/' + name + '.ets', mocks, true);
    const page = new mod[name]();
    const calls = [];
    Object.assign(page, {
      state: homeFixture({ home: { projects, canRead: { fixture: true, other: true }, liveProjects: { fixture: true } } }),
      environmentId: 'fixture', initialProjectId: name === 'PullRequestListPage' ? 'pull' : 'issue', visible: true,
      bridge: { developer: command => { calls.push(command); return Promise.resolve({ entries: [], errors: [] }); } },
    });
    page.aboutToAppear();
    await new Promise(resolve => queueMicrotask(resolve));
    assert.equal(calls[0].environmentId, 'fixture');
    assert.equal(calls[0].command?.environmentId, undefined);
    assert.equal(calls[0].input.projectId, page.initialProjectId);
    assert.deepEqual(Array.from(page.projects()), [], name + ' must hide the global project filter when scoped');
    await page.switchEnvironment('other');
    assert.equal(calls.length, 1, name + ' must ignore environment changes when scoped');
    page.state.home.projects = [];
    page.projectsChanged();
    assert.equal(page.projectId, page.initialProjectId, name + ' must retain a deleted project binding');
    await page.load();
    assert.equal(calls.at(-1).input.projectId, page.initialProjectId);
    assert.equal(calls.at(-1).environmentId, 'fixture');
    assert.ok(expectedCapability);
  }
});

test('global PR and issue pages filter projects by capability, readable environment and non-scratch state', async () => {
  const mocks = { ConfigurationConstant: {}, resourceManager: {} };
  const mod = await loadNativeModule('features/pullrequests/PullRequestListPage.ets', mocks, true);
  const issueMod = await loadNativeModule('features/pullrequests/IssueListPage.ets', mocks, true);
  const projects = [
    { id: 'pull', title: 'Pull project', environmentId: 'fixture', supportsPullRequests: true, supportsIssues: false },
    { id: 'issue', title: 'Issue project', environmentId: 'fixture', supportsPullRequests: false, supportsIssues: true },
    { id: 'both', title: 'Both project', environmentId: 'fixture', supportsPullRequests: true, supportsIssues: true },
    { id: 'unreadable', title: 'Unreadable', environmentId: 'fixture', supportsPullRequests: true, supportsIssues: true },
    { id: 'other', title: 'Other environment', environmentId: 'other', supportsPullRequests: true, supportsIssues: true },
    { id: 'scratch', title: 'Scratch', environmentId: 'fixture', isScratch: true, supportsPullRequests: true, supportsIssues: true },
  ];
  for (const [modValue, name, expected] of [[mod, 'PullRequestListPage', ['pull', 'both', 'unreadable']], [issueMod, 'IssueListPage', ['issue', 'both', 'unreadable']]]) {
    const page = new modValue[name]();
    page.environmentId = 'fixture';
    page.state = homeFixture({ home: { projects, canRead: { fixture: true, other: true } } });
    page.state.home.canRead.fixture = false;
    assert.deepEqual(page.projects().map(project => project.id), [], `${name} must hide projects without read access`);
    page.state.home.canRead.fixture = true;
    assert.deepEqual(page.projects().map(project => project.id), expected);
  }
});

test('scoped PR URL resolution and detail opening reject a ref from another project', async () => {
  const { PullRequestListPage } = await loadNativeModule('features/pullrequests/PullRequestListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new PullRequestListPage();
  page.visible = true; page.environmentId = 'fixture'; page.initialProjectId = 'bound'; page.projectId = 'bound';
  page.query = 'https://github.com/org/repo/pull/7';
  const calls = [];
  page.state = homeFixture({ home: { projects: [{ id: 'bound', environmentId: 'fixture' }] } });
  page.bridge = { developer: async command => {
    calls.push(command);
    if (command.kind === 'resolve-pull-request-url') throw new Error('worker rejected foreign repository');
    return { title: 'must not open' };
  } };
  await page.openEntry();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, 'resolve-pull-request-url');
  assert.equal(calls[0].environmentId, 'fixture');
  assert.equal(calls[0].input.projectId, 'bound');
  assert.equal(page.linkFeedback, 'Could not open the pull request.');
});

test('scoped PR list clicks keep the short Azure selector used by the real list response', async () => {
  const { PullRequestListPage } = await loadNativeModule('features/pullrequests/PullRequestListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const { PullRequestDetailPage } = await loadNativeModule('features/pullrequests/PullRequestDetailPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new PullRequestListPage();
  const detail = new PullRequestDetailPage();
  page.visible = true; page.environmentId = 'fixture'; page.initialProjectId = 'azure'; page.projectId = 'azure';
  page.state = homeFixture({ home: { projects: [{ id: 'azure', environmentId: 'fixture' }] } });
  const entry = { projectId: 'azure', host: 'dev.azure.com', repository: 'web', number: 42,
    title: 'Azure', headBranch: 'feature', baseBranch: 'main', checksState: 'passing' };
  page.rows = { entries: [entry] };
  const calls = []; const opened = [];
  page.open = (_, value, reference) => {
    opened.push({ value, reference });
    detail.visible = true;
    detail.environmentId = 'fixture';
    detail.pullRequest = detail.detail = value;
    detail.resolvedReference = reference;
  };
  page.bridge = { developer: async command => {
    calls.push(command);
    if (command.kind === 'pull-request-detail') return { ...entry, body: '', workspaceRoot: '/azure', changedFiles: 0,
      mergedAt: null, closedAt: null, reviewers: [], checks: [], provider: 'azure-devops', projectTitle: 'Azure' };
    throw new Error('unexpected command');
  } };
  await page.openEntry(entry);
  assert.deepEqual(calls.map(call => [call.kind, call.input.projectId, call.input.repository]), [
    ['pull-request-detail', 'azure', 'web'],
  ]);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].value.repository, 'web');
  assert.deepEqual(JSON.parse(JSON.stringify(opened[0].reference)),
    { projectId: 'azure', host: 'dev.azure.com', repository: 'web', number: 42 });
  const detailCalls = [];
  detail.bridge = { developer: async command => {
    detailCalls.push(command);
    if (command.kind === 'pull-request-detail') return { ...detail.detail, repository: 'web' };
    if (command.kind === 'pull-request-checks') return { state: 'open', checks: [] };
    if (command.kind === 'pull-request-activity') return { comments: [], commentCount: 0, commits: [] };
    throw new Error('unexpected command');
  } };
  await detail.reload();
  assert.deepEqual(detailCalls.map(call => call.input.repository), ['web', 'web', 'web']);
});

test('pasted Azure URL carries the complete reference into detail while the response keeps its short selector', async () => {
  const { PullRequestListPage } = await loadNativeModule('features/pullrequests/PullRequestListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const { PullRequestDetailPage } = await loadNativeModule('features/pullrequests/PullRequestDetailPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new PullRequestListPage();
  const detail = new PullRequestDetailPage();
  page.visible = true; page.environmentId = 'fixture'; page.initialProjectId = 'azure'; page.projectId = 'azure';
  page.query = 'https://dev.azure.com/org/project/_git/web/pullrequest/42';
  page.state = homeFixture({ home: { projects: [{ id: 'azure', environmentId: 'fixture' }] } });
  const calls = [];
  page.open = (_, value, reference) => {
    detail.visible = true;
    detail.environmentId = 'fixture';
    detail.pullRequest = detail.detail = value;
    detail.resolvedReference = reference;
  };
  page.bridge = { developer: async command => {
    calls.push(command);
    if (command.kind === 'resolve-pull-request-url') return {
      projectId: 'azure', host: 'dev.azure.com', repository: 'org/project/_git/web', number: 42,
    };
    if (command.kind === 'pull-request-detail') return {
      projectId: 'azure', host: 'dev.azure.com', repository: 'web', number: 42, title: 'Azure', body: '',
      workspaceRoot: '/azure', changedFiles: 0, mergedAt: null, closedAt: null, reviewers: [], checks: [],
      provider: 'azure-devops', projectTitle: 'Azure',
    };
    throw new Error('unexpected command');
  } };
  await page.openEntry();
  assert.deepEqual(calls.map(call => [call.kind, call.input.repository]), [
    ['resolve-pull-request-url', undefined], ['pull-request-detail', 'org/project/_git/web'],
  ]);
  assert.deepEqual(detail.resolvedReference, { projectId: 'azure', host: 'dev.azure.com', repository: 'org/project/_git/web', number: 42 });
  const detailCalls = [];
  detail.bridge = { developer: async command => {
    detailCalls.push(command);
    if (command.kind === 'pull-request-detail') return { ...detail.detail, repository: 'web' };
    if (command.kind === 'pull-request-checks') return { state: 'open', checks: [] };
    if (command.kind === 'pull-request-activity') return { comments: [], commentCount: 0, commits: [] };
    throw new Error('unexpected command');
  } };
  await detail.reload();
  assert.deepEqual(detailCalls.map(call => call.input.repository), ['org/project/_git/web', 'org/project/_git/web', 'org/project/_git/web']);
});

test('scoped PR URL results are discarded when the bound project or environment changes before detail', async () => {
  const { PullRequestListPage } = await loadNativeModule('features/pullrequests/PullRequestListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new PullRequestListPage();
  page.visible = true; page.environmentId = 'fixture'; page.initialProjectId = 'bound'; page.projectId = 'bound';
  page.query = 'https://github.com/org/repo/pull/7';
  page.state = homeFixture({ home: { projects: [{ id: 'bound', environmentId: 'fixture' }] } });
  const calls = []; let resolveUrl;
  page.bridge = { developer: command => {
    calls.push(command);
    if (command.kind === 'resolve-pull-request-url') return new Promise(resolve => { resolveUrl = resolve; });
    throw new Error('detail must not be requested');
  } };
  const opening = page.openEntry();
  page.state.home.projects = [];
  resolveUrl({ projectId: 'bound', host: 'github.com', repository: 'org/repo', number: 7 });
  await opening;
  assert.deepEqual(calls.map(call => call.kind), ['resolve-pull-request-url']);
  assert.equal(page.linkFeedback, 'Could not open the pull request.');

  page.state.home.projects = [{ id: 'bound', environmentId: 'fixture' }];
  page.linkFeedback = '';
  let resolveEnvironment;
  page.bridge = { developer: command => {
    calls.push(command);
    if (command.kind === 'resolve-pull-request-url') return new Promise(resolve => { resolveEnvironment = resolve; });
    throw new Error('detail must not be requested after environment change');
  } };
  const environmentOpening = page.openEntry();
  page.environmentId = 'other';
  resolveEnvironment({ projectId: 'bound', host: 'github.com', repository: 'org/repo', number: 7 });
  await environmentOpening;
  assert.equal(calls.at(-1).kind, 'resolve-pull-request-url');
  assert.equal(page.linkFeedback, 'Could not open the pull request.');
});

test('scoped PR detail responses from another project do not navigate', async () => {
  const { PullRequestListPage } = await loadNativeModule('features/pullrequests/PullRequestListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new PullRequestListPage();
  page.visible = true; page.environmentId = 'fixture'; page.initialProjectId = 'bound'; page.projectId = 'bound';
  page.query = 'https://github.com/org/repo/pull/7';
  const calls = []; const opened = [];
  page.state = homeFixture({ home: { projects: [{ id: 'bound', environmentId: 'fixture' }] } });
  page.open = (...args) => opened.push(args);
  page.bridge = { developer: async command => {
    calls.push(command);
    if (command.kind === 'resolve-pull-request-url') return { projectId: 'other', host: 'github.com', repository: 'org/repo', number: 7 };
    throw new Error('detail must not be requested for a worker ref outside the lock');
  } };
  await page.openEntry();
  assert.deepEqual(calls.map(call => call.kind), ['resolve-pull-request-url']);
  assert.equal(opened.length, 0);

  page.navigation = 0; page.request = 0; page.opening = false; page.linkFeedback = '';
  page.bridge = { developer: async command => {
    calls.push(command);
    if (command.kind === 'resolve-pull-request-url') return { projectId: 'bound', host: 'github.com', repository: 'org/repo', number: 7 };
    return { projectId: 'other', title: 'foreign detail' };
  } };
  await page.openEntry();
  assert.deepEqual(calls.map(call => call.kind), ['resolve-pull-request-url', 'resolve-pull-request-url', 'pull-request-detail']);
  assert.equal(opened.length, 0);
});

test('PR detail refresh and checks reuse the complete Azure reference', async () => {
  const { PullRequestDetailPage } = await loadNativeModule('features/pullrequests/PullRequestDetailPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new PullRequestDetailPage();
  page.visible = true; page.environmentId = 'fixture';
  page.resolvedReference = { projectId: 'azure', host: 'dev.azure.com', repository: 'org/project/_git/web', number: 42 };
  page.pullRequest = page.detail = { projectId: 'azure', host: 'dev.azure.com', repository: 'web', number: 42,
    title: 'Azure', body: '', provider: 'azure-devops', projectTitle: 'Azure', url: 'https://dev.azure.com/org/project/_git/web/pullrequest/42',
    author: null, headBranch: 'feature', baseBranch: 'main', state: 'open', isDraft: false, mergeability: 'unknown', additions: 0,
    deletions: 0, createdAt: '', updatedAt: '', labels: [], workspaceRoot: '/azure', changedFiles: 0, mergedAt: null, closedAt: null,
    reviewers: [], checks: [], capabilities: { diff: false, comment: false, actions: [], mergeMethods: [], review: { verdicts: [] } },
    viewerPermissions: { actions: [], comment: false, verdicts: [] }, mergeCapabilities: { merge: false, squash: false, rebase: false } };
  const calls = [];
  page.bridge = { developer: async command => {
    calls.push(command);
    if (command.kind === 'pull-request-detail') return { ...page.detail, repository: 'web' };
    if (command.kind === 'pull-request-checks') return { state: 'open', checks: [] };
    if (command.kind === 'pull-request-activity') return { comments: [], commentCount: 0, commits: [] };
    throw new Error('unexpected command');
  } };
  await page.reload();
  assert.deepEqual(calls.map(call => [call.kind, call.input.host, call.input.repository]), [
    ['pull-request-detail', 'dev.azure.com', 'org/project/_git/web'],
    ['pull-request-checks', 'dev.azure.com', 'org/project/_git/web'],
    ['pull-request-activity', 'dev.azure.com', 'org/project/_git/web'],
  ]);
});

test('scoped issue detail rejects an entry from another project before requesting detail', async () => {
  const { IssueListPage } = await loadNativeModule('features/pullrequests/IssueListPage.ets', { ConfigurationConstant: {}, resourceManager: {} }, true);
  const page = new IssueListPage();
  page.visible = true; page.environmentId = 'fixture'; page.initialProjectId = 'bound'; page.projectId = 'bound';
  const calls = [];
  page.bridge = { developer: async command => { calls.push(command); return { title: 'must not open' }; } };
  await page.detail({ projectId: 'borrowed', tracker: 'github', host: 'github.com', scope: 'org', key: '7' });
  assert.equal(calls.length, 0);
});
