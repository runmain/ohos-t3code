import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createRuntime } from '../dist/t3-runtime.js';
import { makeFetch } from '../../entry/src/main/ets/workers/RuntimeWeb.js';

const issueType = 'urn:ietf:params:oauth:token-type:access_token';
const clerkOrigin = 'https://clerk.fixture.invalid';
const relayOrigin = 'https://relay.fixture.invalid';
const encode = (data) => Buffer.from(JSON.stringify(data)).toString('base64url');
const fixtureJwt = `${encode({ alg: 'RS256' })}.${encode({ sub: 'fixture-account', exp: 4_000_000_000 })}.AA`;

function store() {
  let value;
  return { load: async () => value, save: async (raw) => { value = raw; } };
}

function observe() {
  let state = {};
  const waiting = new Set();
  return {
    publish(raw) {
      state = { ...state, ...JSON.parse(raw) };
      for (const run of waiting) run();
    },
    wait(predicate) {
      return new Promise((resolve, reject) => {
        const deadline = AbortSignal.timeout(8000);
        const fail = () => { waiting.delete(check); reject(new Error(`Expected connection state: ${JSON.stringify(state)}`)); };
        const check = () => {
          if (!predicate(state)) return;
          deadline.removeEventListener('abort', fail);
          waiting.delete(check);
          resolve(state);
        };
        deadline.addEventListener('abort', fail, { once: true });
        waiting.add(check);
        check();
      });
    },
  };
}

test('packaged runtime pairs directly, discovers through signed relay exchange, and restores only direct targets after sign-out', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicJwk = publicKey.export({ format: 'jwk' });
  const counts = { descriptor: 0, directToken: 0, relayToken: 0, relayStatus: 0 };
  let state;
  let fixtureError;
  const direct = { environmentId: 'direct-fixture', label: 'Direct fixture', platform: { os: 'linux', arch: 'x64' },
    serverVersion: '0.0.0', orchestrationProtocolVersion: 2, capabilities: { accessTokenRenewal: true } };
  const endpoint = { httpBaseUrl: 'https://remote.fixture.invalid', wsBaseUrl: 'wss://remote.fixture.invalid', providerKind: 'manual' };
  const access = (scope, token) => ({ access_token: token, token_type: 'DPoP', issued_token_type: issueType, expires_in: 3600, scope });
  function validateProof(token, method, url, accessToken) {
    const [header, payload, signature] = token.split('.');
    assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')).jwk, publicJwk);
    const claims = JSON.parse(Buffer.from(payload, 'base64url'));
    assert.equal(claims.htm, method);
    assert.equal(claims.htu, url);
    if (accessToken) assert.equal(claims.ath, createHash('sha256').update(accessToken).digest('base64url'));
    assert.equal(verify('sha256', Buffer.from(`${header}.${payload}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')), true);
  }
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const body = new URLSearchParams(Buffer.concat(await Array.fromAsync(request)).toString());
    const answer = (payload, status = 200) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(payload));
    };
    try {
      switch (url.pathname) {
        case '/.well-known/t3/environment': counts.descriptor++; return answer(direct);
        case '/oauth/token':
          counts.directToken++;
          assert.equal(body.get('subject_token'), 'local-fixture-bootstrap');
          validateProof(request.headers.dpop, 'POST', `${origin}/oauth/token`);
          return answer(access('orchestration:read', 'fixture-direct-access'));
        case '/v1/client/sign_ins':
          state = new URL(body.get('redirect_url')).searchParams.get('state');
          response.setHeader('authorization', 'fixture-native-client');
          return answer({ response: { id: 'sia_fixture', first_factor_verification: {
            external_verification_redirect_url: `${clerkOrigin}/verification`,
          } } });
        case '/v1/client/sign_ins/sia_fixture':
          assert.equal(url.searchParams.get('rotating_token_nonce'), 'fixture-nonce');
          assert.equal(request.headers.authorization, 'fixture-native-client');
          return answer({ response: { status: 'complete', created_session_id: 'sess_fixture' } });
        case '/v1/client/sessions/sess_fixture/tokens/t3-relay':
          return answer({ jwt: fixtureJwt });
        case '/v1/environments':
          assert.equal(request.headers.authorization, `Bearer ${fixtureJwt}`);
          return answer({ environments: [{ environmentId: 'relay-fixture', label: 'Relay fixture', endpoint, linkedAt: '2026-01-01T00:00:00Z' }] });
        case '/v1/client/dpop-token':
          counts.relayToken++;
          assert.equal(body.get('subject_token'), fixtureJwt);
          assert.equal(body.get('resource'), relayOrigin);
          assert.equal(body.get('client_id'), 't3-mobile');
          validateProof(request.headers.dpop, 'POST', `${relayOrigin}${url.pathname}`);
          return answer(access(body.get('scope'), 'fixture-relay-access'));
        case '/v1/environments/relay-fixture/status':
          counts.relayStatus++;
          assert.equal(request.headers.authorization, 'DPoP fixture-relay-access');
          validateProof(request.headers.dpop, 'POST', `${relayOrigin}${url.pathname}`, 'fixture-relay-access');
          return answer({ environmentId: 'relay-fixture', endpoint, status: 'offline', checkedAt: '2026-01-01T00:00:00Z' });
        default: return answer({}, 503);
      }
    } catch (error) { fixtureError ??= error; return answer({}, 500); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const catalog = store();
  const cloud = store();
  const cache = { load: () => undefined, save: () => {}, clear: () => {} };
  const make = () => createRuntime({
    randomBytes: (length) => new Uint8Array(randomBytes(length)),
    sha256: async (data) => new Uint8Array(createHash('sha256').update(data).digest()),
    loadPublicJwk: async () => publicJwk,
    sign: async (data) => new Uint8Array(sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' })),
    fetch: makeFetch(async (url, method, headers, body, signal) => {
      const request = new URL(url);
      if (![origin, clerkOrigin, relayOrigin].includes(request.origin)) throw new Error('Fixture forbids external requests');
      const result = await fetch(`${origin}${request.pathname}${request.search}`, { method, headers, body, signal, redirect: 'error' });
      return { status: result.status, headers: Object.fromEntries(result.headers), body: await result.arrayBuffer() };
    }, randomBytes),
    connections: { catalog, cloud, cache, cloudConfig: { relayUrl: relayOrigin, clerkTemplate: 't3-relay',
      clerkPublishableKey: `pk_test_${Buffer.from('clerk.fixture.invalid$').toString('base64')}` } },
  }).connections;
  let runtime = make();
  try {
    const first = observe();
    assert.equal(await runtime.start(first.publish), 'signed-out');
    runtime.network('online', 'fixture');
    assert.equal(await runtime.pair(`${origin}/#token=local-fixture-bootstrap`, ''), direct.environmentId);
    await first.wait((s) => s.environments?.some((row) => row.id === direct.environmentId && row.phase === 'backoff'));
    assert.equal(counts.directToken, 1);
    const initialCount = counts.descriptor;
    runtime.activity(false, 20_000);
    runtime.activity(true, 36_000);
    await first.wait(() => counts.descriptor > initialCount);
    await runtime.setEnabled(direct.environmentId, false);
    assert.equal(await runtime.beginAuth('oauth_google'), `${clerkOrigin}/verification`);
    await runtime.close();
    runtime = make();
    const restored = observe();
    assert.equal(await runtime.start(restored.publish), 'waiting');
    await runtime.finishAuth(state, 'fixture-nonce', '');
    await restored.wait((s) => s.environments?.some((row) => row.id === 'relay-fixture' && row.route === 'relay'));
    assert.equal(fixtureError, undefined);
    assert.ok(counts.relayToken >= 1);
    assert.ok(counts.relayStatus >= 1);
    await runtime.signOut();
    await runtime.close();
    runtime = make();
    const signedOut = observe();
    assert.equal(await runtime.start(signedOut.publish), 'signed-out');
    const final = await signedOut.wait((s) => s.environments !== undefined);
    assert.deepEqual(final.environments.map(({ id, phase }) => [id, phase]), [[direct.environmentId, 'disabled']]);
    assert.match(await catalog.load(), /fixture-direct-access/);
    assert.equal(await cloud.load(), '{}');
  } finally {
    await runtime.close();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
