import assert from "node:assert/strict";
import { test } from "node:test";
import { createRuntimeSocket } from "../../entry/src/main/ets/workers/RuntimeSocket.js";
import { installRuntimeWeb, makeFetch } from "../../entry/src/main/ets/workers/RuntimeWeb.js";

const bytes = (...values) => Uint8Array.of(...values);

test("HTTP fetch buffers sliced bytes, exposes case-insensitive headers, and passes aborts to native", async () => {
  const controller = new AbortController();
  let calls = 0;
  const fetch = makeFetch(async (url, method, headers, body, signal) => {
    calls++;
    assert.equal(url, "http://localhost/");
    assert.equal(method, "POST");
    assert.equal(headers["x-test"], "test");
    assert.deepEqual(new Uint8Array(body), bytes(2, 3));
    assert.equal(signal, controller.signal);
    return { status: 200, headers: { "Content-Type": "application/octet-stream" }, body };
  }, () => assert.fail("must not need a boundary"));
  const input = { method: "POST", body: bytes(1, 2, 3, 4).subarray(1, 3), signal: controller.signal, headers: { "X-Test": "test" } };
  const response = await fetch("http://localhost/#fragment", input);
  assert.equal(response.headers.get("CONTENT-TYPE"), "application/octet-stream");
  const reader = response.clone().body.getReader();
  assert.deepEqual(await reader.read(), { done: false, value: bytes(2, 3) });
  assert.equal((await reader.read()).done, true);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes(2, 3));
  await assert.rejects(response.arrayBuffer(), TypeError);
  controller.abort();
  await assert.rejects(fetch("http://localhost/", input), { name: "AbortError" });
  assert.equal(calls, 1);
});

test("HTTP fetch frames FormData fields and binary file parts with a generated boundary", async () => {
  const original = { fetch: globalThis.fetch, FormData: globalThis.FormData };
  Reflect.deleteProperty(globalThis, "FormData");
  try {
    const fetch = installRuntimeWeb({
      randomBytes: (size) => new Uint8Array(size).fill(0x1a),
      requestHttp: async (_url, _method, headers, body) => {
        const boundary = `T3${"1a".repeat(24)}`;
        assert.equal(headers["content-type"], `multipart/form-data; boundary=${boundary}`);
        assert.deepEqual(Buffer.from(body), Buffer.concat([
          Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="label"\r\n\r\nfixture\r\n`),
          Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="sample.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`),
          Buffer.from([0, 255]), Buffer.from(`\r\n--${boundary}--\r\n`),
        ]));
        return { status: 204, headers: {}, body: new ArrayBuffer(0) };
      },
    });
    const form = new FormData();
    form.append("label", "fixture");
    form.append("file", new Blob([bytes(0, 255)]), "sample.bin");
    assert.equal((await fetch("http://localhost/", { method: "POST", body: form })).body, null);
  } finally {
    Object.assign(globalThis, original);
  }
});

test("WebSocket forwards handshake headers, orders writes, and emits one close", async () => {
  const original = globalThis.WebSocket;
  let sink;
  const writes = [];
  const { promise: wroteSecond, resolve: finish } = Promise.withResolvers();
  const { promise: firstAllowed, resolve: allowFirst } = Promise.withResolvers();
  try {
    const createSocket = createRuntimeSocket((url, headers, events) => {
      assert.equal(url, "wss://localhost/ws");
      assert.deepEqual(headers, { "X-Fixture": "socket" });
      sink = events;
      return {
        send: async (value) => {
          writes.push(value);
          if (writes.length === 1) await firstAllowed;
          else finish();
          return true;
        },
        close: (code, reason) => sink.close(code, reason),
      };
    });
    assert.equal(globalThis.WebSocket, original, "preserve the native constructor used by NetworkKit");
    const socket = createSocket("wss://localhost/ws", { headers: { "X-Fixture": "socket" } });
    const events = [];
    socket.addEventListener("open", () => events.push("open"), { once: true });
    socket.addEventListener("message", ({ data }) => events.push(data));
    socket.addEventListener("close", ({ code }) => events.push(code));
    assert.throws(() => socket.send("not yet"), /still connecting/);
    sink.open();
    sink.message("hello");
    socket.send("first");
    socket.send(bytes(0, 8, 9).subarray(1));
    assert.deepEqual(writes, ["first"]);
    allowFirst();
    await wroteSecond;
    assert.deepEqual(writes, ["first", bytes(8, 9).buffer]);
    socket.close(1000);
    sink.close(1000, "");
    assert.deepEqual(events, ["open", "hello", 1000]);
    let failedEvents;
    const createFailedSocket = createRuntimeSocket((_url, _headers, events) => {
      failedEvents = events;
      return { send: async () => false, close: (code, reason) => events.close(code, reason) };
    });
    const failedSocket = createFailedSocket('wss://localhost/ws');
    const closed = new Promise(resolve => failedSocket.addEventListener('close', resolve));
    failedEvents.open();
    failedSocket.send('failure');
    const failure = await closed;
    assert.equal(failure.code, 1006);
    assert.equal(failure.wasClean, false);
  } finally {
    globalThis.WebSocket = original;
  }
});
