import type { ChatCommand } from '../bridge/ChatMessages';
import type { CacheFile, PublicJwk, RequestSignal, ThreadCacheFile } from '../bridge/HostTypes';
import type { CloudConfigMessage, DeveloperCommand, DeveloperEvent } from '../bridge/BridgeMessages';
import type { NetworkStatus } from '../bridge/BridgeMessages';

export interface EncryptedStorage {
  load(): Promise<string | undefined>;
  save(raw: string): Promise<void>;
}
export interface CacheStorage {
  load(id: string, key: CacheFile): string | undefined;
  save(id: string, key: CacheFile, raw: string): void;
  remove(id: string, slot: ThreadCacheFile): void;
  clear(id: string): void;
}
export interface ConnectionHost {
  cloudConfig?: CloudConfigMessage;
  catalog: EncryptedStorage;
  cloud: EncryptedStorage;
  cache: CacheStorage;
}
export interface RuntimeHost {
  randomBytes(length: number): Uint8Array;
  sha256(bytes: Uint8Array): Promise<Uint8Array>;
  loadPublicJwk(): Promise<PublicJwk>;
  sign(bytes: Uint8Array): Promise<Uint8Array>;
  fetch: Object;
  webSocketFactory?(url: string, options?: Object): Object;
  connections: ConnectionHost;
}
export interface RuntimeReady {
  type: string;
  thumbprint: string;
}
export interface ServerPing {
  environmentId: string;
  serverVersion: string;
}
export interface DeveloperSignal {
  readonly aborted: boolean;
  addEventListener(type: string, listener: () => void, options?: Object): void;
  removeEventListener(type: string, listener: () => void): void;
}
export interface Connections {
  start(emit: (snapshot: string) => void): Promise<string>;
  network(status: NetworkStatus, path: string): void;
  activity(active: boolean, time: number): void;
  pair(value: string, code: string): Promise<string>;
  remove(id: string): Promise<void>;
  retry(id: string): Promise<void>;
  refresh(): Promise<void>;
  setEnabled(id: string, enabled: boolean): Promise<void>;
  measure(id: string): Promise<number>;
  beginAuth(strategy: string): Promise<string>;
  finishAuth(state: string, nonce: string, ticket: string): Promise<void>;
  cancelAuth(): Promise<void>;
  signOut(): Promise<void>;
  chat(command: ChatCommand, emit: (snapshot: string) => void): Promise<string>;
  developer(command: DeveloperCommand, emit?: (event: DeveloperEvent) => void, signal?: DeveloperSignal): Promise<string>;
  close(): Promise<void>;
}
export interface Runtime {
  boot(): Promise<RuntimeReady>;
  ping(origin: string, signal?: RequestSignal): Promise<ServerPing>;
  connections: Connections;
}
export function createRuntime(host: RuntimeHost): Runtime;
