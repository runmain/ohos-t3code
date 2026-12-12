import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const platform = '../../entry/src/main/ets/platform/';

test('pairing links and QR payloads route without accepting a foreign scheme or embedded credentials', async () => {
  const { routeWant, parsePairingInput } = await import(`${platform}ConnectionLinks.ts`);
  const link = 'http://192.0.2.2:3773/#token=synthetic%26code';
  const qr = `t3code://pair?pairingUrl=${encodeURIComponent(link)}`;
  assert.deepEqual(routeWant(qr), { kind: 'pair', value: link, state: '' });
  assert.deepEqual(parsePairingInput(` ${qr} `, ''), { pairingUrl: link });
  assert.deepEqual(parsePairingInput('192.0.2.2:3773', ' synthetic '), { host: '192.0.2.2:3773', pairingCode: 'synthetic' });
  assert.throws(() => parsePairingInput('https://user:pass@fixture.invalid/#token=fake', ''));
  assert.throws(() => parsePairingInput('', ''));
  assert.equal(routeWant('t3code://pair?pairingUrl=https://one.invalid&pairingUrl=https://two.invalid'), undefined);
  assert.equal(routeWant('t3code://auth/other?state=s&ticket=t'), undefined);
  assert.equal(routeWant('https://auth/callback?state=s&ticket=t'), undefined);
  assert.deepEqual(routeWant('t3code://auth/callback?state=nonce&ticket=example'), { kind: 'auth', state: 'nonce', value: 'example' });
});

test('catalog versioned framing preserves AES-GCM ciphertext and rejects tampering', async () => {
  const { packCatalog, unpackCatalog } = await import(`${platform}CatalogFrame.ts`);
  const key = randomBytes(32);
  const nonce = randomBytes(12);
  const document = Buffer.from(JSON.stringify({ credentials: ['synthetic-credential'] }));
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const sealed = Buffer.concat([cipher.update(document), cipher.final(), cipher.getAuthTag()]);
  const frame = packCatalog(nonce, sealed);
  assert.equal(Buffer.from(frame).includes(document), false);
  const open = (bytes) => {
    const { iv, tag, ciphertext } = unpackCatalog(bytes);
    const decoder = createDecipheriv('aes-256-gcm', key, iv);
    decoder.setAuthTag(tag);
    return Buffer.concat([decoder.update(ciphertext), decoder.final()]);
  };
  assert.deepEqual(open(frame), document);
  assert.throws(() => unpackCatalog(frame.slice(0, 20)));
  frame[frame.length - 1] ^= 1;
  assert.throws(() => open(frame));
});

test('atomic cache replacement keeps the last good file on failure and isolates environment paths', async () => {
  const { atomicReplace, environmentFolder } = await import(`${platform}StorageLayout.ts`);
  const directory = mkdtempSync(join(tmpdir(), 't3-ohos-cache-'));
  try {
    const folder = join(directory, environmentFolder('../../unsafe'));
    assert.equal(join(folder, '..'), directory);
    const other = join(directory, environmentFolder('safe'));
    mkdirSync(folder);
    mkdirSync(other);
    const path = join(folder, 'query.json');
    const otherPath = join(other, 'query.json');
    const write = (name, data) => writeFileSync(name, data);
    const cleanup = (name) => rmSync(name, { force: true });
    atomicReplace(path, Buffer.from('{"version":1}'), write, renameSync, cleanup);
    atomicReplace(otherPath, Buffer.from('{"version":9}'), write, renameSync, cleanup);
    assert.throws(() => atomicReplace(path, Buffer.from('broken'), write, () => { throw new Error('fixture'); }, cleanup));
    assert.equal(readFileSync(path, 'utf8'), '{"version":1}');
    assert.throws(() => readFileSync(`${path}.tmp`), { code: 'ENOENT' });
    assert.equal(readFileSync(otherPath, 'utf8'), '{"version":9}');
  } finally { rmSync(directory, { recursive: true }); }
});

test('mobile wakeups probe once after resume and again on an online interface change', async () => {
  const { makeSignals } = await import('../src/signals.ts');
  const signals = makeSignals();
  const changes = [];
  const stop = signals.onWake((reason) => changes.push(reason));
  signals.activity(true, 0);
  signals.network('online', 'wifi');
  signals.network('online', 'wifi');
  signals.network('online', 'cellular');
  signals.activity(false, 10);
  signals.activity(true, 100);
  signals.activity(true, 200);
  signals.activity(false, 1_000);
  signals.activity(true, 90_000);
  stop();
  signals.network('online', 'wifi');
  assert.deepEqual(changes, ['network-changed', 'application-active-probe', 'application-active-long']);
});

test('Clerk OAuth consumes a bound callback and obtains a relay-template JWT over loopback', async () => {
  const { makeClerkOAuth } = await import('../src/clerk.ts');
  const requests = [];
  let redirect;
  const server = createServer(async (request, response) => {
    const body = new URLSearchParams(Buffer.concat(await Array.fromAsync(request)).toString());
    const path = request.url.split('?')[0];
    requests.push([request.method, path, request.headers.authorization]);
    response.setHeader('content-type', 'application/json');
    if (path === '/v1/client/sign_ins' && request.method === 'POST') {
      redirect = body.get('redirect_url');
      response.setHeader('authorization', 'fixture-native-client');
      response.end(JSON.stringify({ response: { id: 'sia_fixture', first_factor_verification: {
        external_verification_redirect_url: `https://fixture.invalid/oauth/continue`,
      } } }));
    } else if (path === '/v1/client/sign_ins/sia_fixture') {
      response.end(JSON.stringify({ response: { status: 'complete', created_session_id: 'sess_fixture' } }));
    } else if (path === '/v1/client/sessions/sess_fixture/tokens/t3-relay') {
      response.end(JSON.stringify({ jwt: 'fixture-relay-jwt' }));
    } else { response.statusCode = 404; response.end('{}'); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const clerk = makeClerkOAuth({ origin, template: 't3-relay' }, (input, init) => {
      assert.equal(new URL(input).origin, origin);
      return fetch(input, { ...init, redirect: 'error' });
    }, (length) => new Uint8Array(length).fill(7));
    assert.equal(await clerk.begin('oauth_google'), 'https://fixture.invalid/oauth/continue');
    const state = new URL(redirect).searchParams.get('state');
    assert.ok(state);
    await assert.rejects(clerk.complete('different-state'));
    const session = await clerk.complete(state);
    assert.equal(await clerk.token(session), 'fixture-relay-jwt');
    await assert.rejects(clerk.complete(state));
    assert.deepEqual(requests, [
      ['POST', '/v1/client/sign_ins', undefined],
      ['GET', '/v1/client/sign_ins/sia_fixture', 'fixture-native-client'],
      ['POST', '/v1/client/sessions/sess_fixture/tokens/t3-relay', 'fixture-native-client'],
    ]);
  } finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});
