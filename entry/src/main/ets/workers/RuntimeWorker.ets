import { MessageEvents, url, util, worker } from '@kit.ArkTS';
import { CloudConfigMessage, RuntimeCommand, RuntimeEvent } from '../bridge/BridgeMessages';
import { dispatchRuntimeCommand } from '../bridge/WorkerProtocol';
import { SocketEvents } from '../bridge/HostTypes';
import { CryptoFrameworkAdapter } from '../platform/CryptoFrameworkAdapter';
import { EncryptedCatalogStorage } from '../platform/EncryptedCatalogStorage';
import { FileCacheStorage } from '../platform/FileCacheStorage';
import { requestHttp } from '../platform/HttpPolyfill';
import { StorageAccessError } from '../platform/StorageRecovery';
import { HuksDpopSigner } from '../platform/HuksDpopSigner';
import { WebSocketAdapter } from '../platform/WebSocketAdapter';
import { createRuntimeSocket } from './RuntimeSocket';
import { installRuntimeWeb } from './RuntimeWeb';
import { Connections, DeveloperSignal, createRuntime } from './t3-runtime';

class DeveloperCancellation implements DeveloperSignal {
  aborted: boolean = false;
  private listeners: Array<() => void> = [];

  addEventListener(type: string, listener: () => void, options?: Object): void {
    if (type !== 'abort') return;
    if (this.aborted) listener();
    else this.listeners.push(listener);
  }

  removeEventListener(type: string, listener: () => void): void {
    if (type !== 'abort') return;
    this.listeners = this.listeners.filter((entry: () => void): boolean => entry !== listener);
  }

  abort(): void {
    if (this.aborted) return;
    this.aborted = true;
    const listeners = this.listeners;
    this.listeners = [];
    listeners.forEach((listener: () => void): void => listener());
  }
}

const port = worker.workerPort;
let connections: Connections | undefined;
let closing = false;
let ready = false;
const developerFibers = new Map<number, DeveloperCancellation>();

function post(value: RuntimeEvent): void {
  try { port.postMessage(value); } catch (error) { /* The ability has already closed the port. */ }
}

async function start(filesDir: string, cacheDir: string, cloudConfig?: CloudConfigMessage): Promise<void> {
  const crypto = new CryptoFrameworkAdapter();
  const signer = new HuksDpopSigner();
  const encoder = util.TextEncoder.create();
  const fetch = installRuntimeWeb({
    encodeUtf8: (value: string): Uint8Array => encoder.encodeInto(value),
    decodeUtf8: (value: Uint8Array, fatal: boolean, ignoreBOM: boolean): string =>
      util.TextDecoder.create('utf-8', { fatal: fatal, ignoreBOM: ignoreBOM }).decodeToString(value),
    parseUrl: (value: string, base?: string): url.URL => url.URL.parseURL(value, base),
    urlParams: (value?: string): url.URLParams => new url.URLParams(value),
    randomBytes: (length: number): Uint8Array => crypto.randomBytes(length),
    requestHttp: requestHttp,
  });
  const webSocketFactory = createRuntimeSocket((endpoint: string, headers: Object, events: SocketEvents): WebSocketAdapter => {
    const socket = new WebSocketAdapter(events);
    socket.connect(endpoint, headers);
    return socket;
  });
  const catalog = new EncryptedCatalogStorage(filesDir, crypto);
  const cloudStorage = new EncryptedCatalogStorage(filesDir, crypto, 'cloud.enc');
  await catalog.load();
  await cloudStorage.load();
  const runtime = createRuntime({
    randomBytes: (length: number): Uint8Array => crypto.randomBytes(length),
    sha256: (bytes: Uint8Array): Promise<Uint8Array> => crypto.sha256(bytes),
    loadPublicJwk: () => signer.loadPublicJwk(),
    sign: (bytes: Uint8Array): Promise<Uint8Array> => signer.sign(bytes),
    fetch: fetch,
    webSocketFactory: webSocketFactory,
    connections: { cloudConfig: cloudConfig, catalog: catalog, cloud: cloudStorage, cache: new FileCacheStorage(cacheDir) },
  });
  connections = runtime.connections;
  const boot = await runtime.boot();
  if (closing) return;
  const cloud = await connections.start((snapshot: string): void => {
    if (!closing) post({ type: 'SNAPSHOT', value: snapshot });
  });
  if (closing) return;
  ready = true;
  post({ type: 'READY', value: boot.thumbprint, extra: cloud });
}

port.onmessage = (event: MessageEvents): void => {
  const command = event.data as RuntimeCommand;
  if (closing) return;
  if (command.type === 'INIT' && connections === undefined) {
    start(command.value ?? '', command.extra ?? '', command.cloudConfig).catch((error: Error): void => {
      if (!closing) post({ type: 'BOOT_FAILED', value: error instanceof StorageAccessError ? error.file : '',
        extra: error instanceof StorageAccessError ? error.kind : '' });
    });
  } else if (command.type === 'STOP') {
    closing = true;
    const stopped = (): void => { post({ type: 'STOPPED' }); port.close(); };
    if (connections !== undefined) connections.close().finally(stopped).catch((): void => {});
    else stopped();
  } else if (ready && connections !== undefined) {
    void dispatchRuntimeCommand(connections, command, post, developerFibers, (): DeveloperCancellation => new DeveloperCancellation());
  } else if (command.id !== undefined) {
    post({ type: 'ERROR', id: command.id, message: 'Connection runtime is unavailable' });
  }
};
