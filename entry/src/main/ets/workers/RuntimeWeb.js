class Headers {
  #values = new Map();
  constructor(input = {}) {
    for (const [name, value] of (input[Symbol.iterator] ? input : Object.entries(input))) {
      for (const item of Array.isArray(value) ? value : [value]) this.append(name, item);
    }
  }
  #name(name) {
    const value = String(name).toLowerCase();
    if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(value)) throw new TypeError('Invalid HTTP header name');
    return value;
  }
  #value(value) {
    const text = String(value).trim();
    if (/[\n\r\0]/.test(text)) throw new TypeError('Invalid HTTP header value');
    return text;
  }
  append(name, value) {
    const key = this.#name(name);
    const values = this.#values.get(key) ?? [];
    values.push(this.#value(value));
    this.#values.set(key, values);
  }
  set(name, value) { this.#values.set(this.#name(name), [this.#value(value)]); }
  delete(name) { this.#values.delete(this.#name(name)); }
  has(name) { return this.#values.has(this.#name(name)); }
  get(name) { return this.#values.get(this.#name(name))?.join(', ') ?? null; }
  getSetCookie() { return (this.#values.get('set-cookie') ?? []).slice(); }
  *entries() { for (const [key, values] of this.#values) yield [key, values.join(', ')]; }
  keys() { return this.#values.keys(); }
  *values() { for (const [, value] of this.entries()) yield value; }
  [Symbol.iterator]() { return this.entries(); }
  forEach(fn) { for (const [key, value] of this) fn(value, key, this); }
}

function toBytes(value) {
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return new globalThis.TextEncoder().encode(String(value));
}

function mergeBytes(chunks) {
  const size = chunks.reduce((total, bytes) => total + bytes.length, 0);
  if (size > 25 * 1024 * 1024) throw new RangeError('HTTP body exceeds 25 MiB');
  const result = new Uint8Array(size);
  let offset = 0;
  for (const bytes of chunks) {
    result.set(bytes, offset);
    offset += bytes.length;
  }
  return result;
}

class Blob {
  #data;
  constructor(parts = [], { type = '' } = {}) {
    this.#data = mergeBytes(parts.map(toBytes));
    this.type = /^[\x20-\x7e]*$/.test(type) ? type.toLowerCase() : '';
  }
  get size() { return this.#data.length; }
  async arrayBuffer() { return this.#data.slice().buffer; }
  async text() { return new globalThis.TextDecoder().decode(this.#data); }
}

class FormData {
  #parts = [];
  #part(name, value, filename) {
    return typeof value?.arrayBuffer === 'function'
      ? [String(name), value, String(filename ?? value.name ?? 'blob')]
      : [String(name), String(value)];
  }
  append(name, value, filename) { this.#parts.push(this.#part(name, value, filename)); }
  set(name, value, filename) {
    const part = this.#part(name, value, filename);
    const index = this.#parts.findIndex(([key]) => key === part[0]);
    if (index < 0) this.#parts.push(part);
    else this.#parts = this.#parts.filter(([key], i) => key !== part[0] || i === index).map((entry, i) => i === index ? part : entry);
  }
  delete(name) { this.#parts = this.#parts.filter(([key]) => key !== String(name)); }
  getAll(name) { return this.#parts.filter(([key]) => key === String(name)).map(([, value]) => value); }
  get(name) { return this.getAll(name)[0] ?? null; }
  has(name) { return this.get(name) !== null; }
  *entries() { for (const [key, value] of this.#parts) yield [key, value]; }
  [Symbol.iterator]() { return this.entries(); }
  forEach(fn) { for (const [key, value] of this) fn(value, key, this); }
  async encode(boundary) {
    const escape = (value) => value.replace(/[\r\n"]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    const chunks = [];
    for (const [name, value, filename] of this.#parts) {
      const disposition = `--${boundary}\r\nContent-Disposition: form-data; name="${escape(name)}"`;
      if (filename === undefined) {
        chunks.push(toBytes(`${disposition}\r\n\r\n${value}\r\n`));
      } else {
        const contentType = /^[\x20-\x7e]+$/.test(value.type ?? '') ? value.type : 'application/octet-stream';
        chunks.push(toBytes(`${disposition}; filename="${escape(filename)}"\r\nContent-Type: ${contentType}\r\n\r\n`),
          new Uint8Array(await value.arrayBuffer()), toBytes('\r\n'));
      }
    }
    chunks.push(toBytes(`--${boundary}--\r\n`));
    return mergeBytes(chunks).buffer;
  }
}

class AbortSignal {
  #listeners = new Set();
  #aborted = false;
  #reason;
  get aborted() { return this.#aborted; }
  get reason() { return this.#reason; }
  addEventListener(type, listener) { if (type === 'abort') this.#listeners.add(listener); }
  removeEventListener(type, listener) { if (type === 'abort') this.#listeners.delete(listener); }
  throwIfAborted() { if (this.#aborted) throw this.#reason; }
  abort(reason) {
    if (this.#aborted) return;
    this.#aborted = true;
    this.#reason = reason;
    const event = { type: 'abort', target: this };
    const listeners = Array.from(this.#listeners);
    this.#listeners.clear();
    for (const listener of listeners) listener.call(this, event);
  }
}

class AbortController {
  signal = new AbortSignal();
  abort(reason = Object.assign(new Error('Operation aborted'), { name: 'AbortError' })) { this.signal.abort(reason); }
}

class Response {
  #bytes;
  #used = false;
  #locked = false;
  constructor(body, { status = 200, headers, url = '' } = {}) {
    this.#bytes = body === null ? null : toBytes(body);
    this.status = status;
    this.statusText = '';
    this.headers = new Headers(headers);
    this.url = url;
    this.ok = status >= 200 && status < 300;
    this.body = this.#bytes === null ? null : { getReader: () => this.#reader() };
  }
  #reader() {
    if (this.#locked) throw new TypeError('Response body is locked');
    this.#locked = true;
    let released = false;
    return {
      read: async () => {
        if (released) throw new TypeError('Response reader was released');
        if (this.#used) return { done: true, value: undefined };
        this.#used = true;
        return { done: false, value: this.#bytes.slice() };
      },
      cancel: async () => { this.#used = true; },
      releaseLock: () => { if (!released) { released = true; this.#locked = false; } },
    };
  }
  get bodyUsed() { return this.#used; }
  clone() {
    if (this.#used || this.#locked) throw new TypeError('Response body is unavailable');
    return new Response(this.#bytes, this);
  }
  async arrayBuffer() {
    if (this.#used || this.#locked) throw new TypeError('Response body is unavailable');
    this.#used = true;
    return this.#bytes?.slice().buffer ?? new ArrayBuffer(0);
  }
  async text() { return new globalThis.TextDecoder().decode(await this.arrayBuffer()); }
  async json() { return JSON.parse(await this.text()); }
}

export function makeFetch(requestHttp, randomBytes) {
  return async (input, init = {}) => {
    const url = new globalThis.URL(typeof input === 'object' && 'url' in input ? input.url : String(input));
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new TypeError('Invalid HTTP URL');
    url.hash = '';
    const method = String(init.method ?? input.method ?? 'GET').toUpperCase();
    const headers = new Headers(init.headers ?? input.headers);
    const signal = init.signal ?? input.signal;
    signal?.throwIfAborted();
    let body = init.body;
    if (body == null && input.body != null) body = await input.arrayBuffer();
    if (body instanceof FormData) {
      const boundary = `T3${Array.from(randomBytes(24), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
      headers.set('content-type', `multipart/form-data; boundary=${boundary}`);
      body = await body.encode(boundary);
    } else if (typeof body?.arrayBuffer === 'function') {
      if (body.type && !headers.has('content-type')) headers.set('content-type', body.type);
      body = await body.arrayBuffer();
    } else if (body != null) {
      if (typeof body === 'string' && !headers.has('content-type')) headers.set('content-type', 'text/plain;charset=UTF-8');
      if (typeof body === 'object' && !(body instanceof ArrayBuffer) && !ArrayBuffer.isView(body)) {
        throw new TypeError('Unsupported request body');
      }
      const bytes = toBytes(body);
      body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }
    if (body != null && (method === 'GET' || method === 'HEAD' || body.byteLength > 25 * 1024 * 1024)) {
      throw new TypeError('Invalid request body');
    }
    signal?.throwIfAborted();
    const result = await requestHttp(url.href, method, Object.fromEntries(headers), body ?? undefined, signal);
    const empty = method === 'HEAD' || [204, 205, 304].includes(result.status);
    return new Response(empty ? null : result.body, { status: result.status, headers: result.headers, url: url.href });
  };
}

export function installRuntimeWeb(host) {
  globalThis.TextEncoder ??= class { encode(value = '') { return host.encodeUtf8(value); } };
  globalThis.TextDecoder ??= class {
    constructor(_encoding, settings = {}) { this.settings = settings; }
    decode(value = new Uint8Array()) { return host.decodeUtf8(toBytes(value), !!this.settings.fatal, !!this.settings.ignoreBOM); }
  };
  globalThis.URL ??= class {
    constructor(value, base) { return host.parseUrl(String(value), base === undefined ? undefined : String(base)); }
    static parse(value, base) { try { return new this(value, base); } catch { return null; } }
    static canParse(value, base) { return this.parse(value, base) !== null; }
  };
  globalThis.URLSearchParams ??= class { constructor(value) { return host.urlParams(value); } };
  globalThis.AbortController ??= AbortController;
  globalThis.AbortSignal ??= AbortSignal;
  globalThis.Headers ??= Headers;
  globalThis.Response ??= Response;
  globalThis.Blob ??= Blob;
  globalThis.FormData ??= FormData;
  globalThis.queueMicrotask ??= (fn) => { Promise.resolve().then(fn); };
  globalThis.crypto ??= {
    getRandomValues(array) {
      new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(host.randomBytes(array.byteLength));
      return array;
    },
  };
  globalThis.fetch = makeFetch(host.requestHttp, host.randomBytes);
  return globalThis.fetch;
}

export function createAbortController() {
  return new globalThis.AbortController();
}
