import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { makeFetch } from "../../entry/src/main/ets/workers/RuntimeWeb.js";
import { derToP1363 } from "../../entry/src/main/ets/platform/P256Encoding.ts";
import { parse } from '../../../../node_modules/.pnpm/acorn@8.16.0/node_modules/acorn/dist/acorn.mjs';
import { prepareArkBundle } from '../scripts/ark-compat.mjs';
import { runInNewContext } from 'node:vm';

const bundle = new URL('../dist/t3-runtime.js', import.meta.url);
const source = new URL("../../entry/src/main/ets/workers/t3-runtime.js", import.meta.url);

test('Ark bundle calls stay within the direct-argument limit and preserve receivers and evaluation order', async () => {
  const wideCalls = [];
  const visit = node => {
    if (node === null || typeof node !== 'object') return;
    if (['CallExpression', 'NewExpression'].includes(node.type) && node.arguments.length > 255) wideCalls.push(node.arguments.length);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value !== null && typeof value === 'object') visit(value);
    }
  };
  visit(parse(await readFile(bundle, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' }));
  assert.deepEqual(wideCalls, [], 'Ark direct calls must not overflow the argument-count operand');
  for (const count of [254, 255, 256, 274]) {
    const args = Array.from({ length: count }, (_, i) => `next(${i})`).join(',');
    const fixture = `const seen = []; const next = n => (seen.push(n), n);
      const receiver = { call(...values) { return { receiver: this === receiver, values }; } };
      class Box { constructor(...values) { this.values = values; } }
      const call = receiver.call(${args}); const box = new Box(${args});
      const nested = receiver.call(receiver.call(${args}), ${args});
      globalThis.result = JSON.stringify({ call, box, nested, seen });`;
    const expected = {};
    const actual = {};
    runInNewContext(fixture, expected);
    const normalized = prepareArkBundle(fixture);
    runInNewContext(normalized, actual);
    assert.equal(actual.result, expected.result);
    wideCalls.length = 0;
    visit(parse(normalized, { ecmaVersion: 'latest', sourceType: 'script' }));
    assert.deepEqual(wideCalls, []);
  }
});

test("packaged runtime boots, signs an ES256 proof, and checks a loopback T3 descriptor", async () => {
  const bytes = await readFile(bundle);
  assert.deepEqual(bytes, await readFile(source));
  const dir = await mkdtemp(join(tmpdir(), "t3-ohos-test-"));
  const descriptor = {
    environmentId: "phase-one-fixture", label: "Fixture", platform: { os: "linux", arch: "x64" },
    serverVersion: "0.0.0", orchestrationProtocolVersion: 2, capabilities: {},
  };
  const requests = [];
  const server = createServer((request, response) => {
    requests.push([request.method, request.url]);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(descriptor));
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    const module = join(dir, "runtime.mjs");
    await writeFile(module, bytes);
    const { createRuntime } = await import(module);
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const publicJwk = publicKey.export({ format: "jwk" });
    const platformFetch = makeFetch(async (url, method, headers, body, signal) => {
      assert.equal(new URL(url).origin, origin);
      const response = await globalThis.fetch(url, { method, headers, body, signal, redirect: "error" });
      return { status: response.status, headers: Object.fromEntries(response.headers), body: await response.arrayBuffer() };
    }, randomBytes);
    const runtime = createRuntime({
      randomBytes: (length) => new Uint8Array(randomBytes(length)),
      sha256: async (value) => new Uint8Array(createHash("sha256").update(value).digest()),
      loadPublicJwk: async () => publicJwk,
      sign: async (value) => derToP1363(sign("sha256", value, privateKey)),
      fetch: platformFetch,
    });
    const ready = await runtime.boot();
    assert.equal(ready.type, "RUNTIME_READY");
    assert.match(ready.thumbprint, /^[\w-]{43}$/);
    const [header, payload, signature] = ready.proof.split(".");
    assert.deepEqual(JSON.parse(Buffer.from(header, "base64url")), { typ: "dpop+jwt", alg: "ES256", jwk: publicJwk });
    const claims = JSON.parse(Buffer.from(payload, "base64url"));
    assert.equal(claims.htm, "GET");
    assert.equal(claims.htu, "https://localhost/");
    assert.match(claims.jti, /^[a-f0-9-]{36}$/);
    const raw = Buffer.from(signature, "base64url");
    assert.equal(raw.length, 64);
    assert.equal(verify("sha256", Buffer.from(`${header}.${payload}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, raw), true);
    assert.equal((await runtime.ping(origin)).environmentId, descriptor.environmentId);
    await assert.rejects(runtime.ping(origin.replace("//", "//user:pass@")), /HTTP origin/);
    descriptor.orchestrationProtocolVersion = 1;
    await assert.rejects(runtime.ping(origin), /Unsupported T3 server protocol/);
    assert.deepEqual(requests, [["GET", "/.well-known/t3/environment"], ["GET", "/.well-known/t3/environment"]]);
  } finally {
    if (server.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(dir, { recursive: true }); // owns this test fixture
  }
});
