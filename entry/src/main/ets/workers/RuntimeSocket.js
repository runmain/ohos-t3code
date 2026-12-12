export function createRuntimeSocket(connect) {
  class RuntimeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    binaryType = 'arraybuffer';
    #listeners = new Map();
    #socket;
    #outbox = [];
    #flushing = false;

    constructor(input, options) {
      const url = new globalThis.URL(input);
      if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.hash) {
        throw new TypeError('Invalid WebSocket URL');
      }
      const protocols = typeof options === 'string' || Array.isArray(options) ? options : options?.protocols;
      if (protocols?.length) throw new TypeError('WebSocket subprotocols are not supported');
      this.#socket = connect(url.href, options?.headers ?? {}, {
        open: () => {
          if (this.readyState !== 0) return;
          this.readyState = 1;
          this.#dispatch('open');
        },
        message: (data) => { if (this.readyState === 1) this.#dispatch('message', { data }); },
        error: () => this.#dispatch('error', { message: 'WebSocket transport failed' }),
        close: (code, reason) => this.#closed(code, reason),
      });
    }

    addEventListener(type, listener, { once = false } = {}) {
      const entries = this.#listeners.get(type) ?? new Map();
      if (!entries.has(listener)) entries.set(listener, once);
      this.#listeners.set(type, entries);
    }
    removeEventListener(type, listener) { this.#listeners.get(type)?.delete(listener); }
    #dispatch(type, fields) {
      const event = { type, ...fields };
      this[`on${type}`]?.(event);
      const entries = this.#listeners.get(type);
      if (!entries) return;
      for (const [listener, once] of [...entries]) {
        if (!entries.has(listener)) continue;
        if (once) entries.delete(listener);
        listener(event);
      }
    }
    #closed(code, reason) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.#outbox.length = 0;
      try { this.#dispatch('close', { code, reason, wasClean: code !== 1006 }); }
      finally { this.#listeners.clear(); }
    }
    send(data) {
      if (this.readyState === 0) throw new Error('WebSocket is still connecting');
      if (this.readyState !== 1) return;
      if (this.#outbox.length >= 128) {
        this.#dispatch('error', { message: 'WebSocket send queue is full' });
        this.close(1006, 'Abnormal closure');
        return;
      }
      this.#outbox.push(ArrayBuffer.isView(data)
        ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
        : data);
      if (!this.#flushing) void this.#flush();
    }
    async #flush() {
      this.#flushing = true;
      try {
        while (this.readyState === 1 && this.#outbox.length > 0) {
          if (!(await this.#socket.send(this.#outbox.shift()))) throw new Error('Send failed');
        }
      } catch {
        if (this.readyState !== 1) return;
        try { this.#dispatch('error', { message: 'WebSocket send failed' }); }
        finally { this.close(1006, 'Abnormal closure'); }
      } finally { this.#flushing = false; }
    }
    close(code = 1000, reason = '') {
      if (this.readyState >= 2) return;
      this.readyState = 2;
      try { this.#socket.close(code, reason); }
      finally { this.#closed(code, reason); }
    }
  }
  return (url, options) => new RuntimeWebSocket(url, options);
}
