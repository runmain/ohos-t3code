export interface PublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
}

export interface NativeHttpResponse {
  status: number;
  headers: Object;
  body: ArrayBuffer;
}

export interface RequestSignal {
  aborted: boolean;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface SocketEvents {
  open(): void;
  message(data: string | ArrayBuffer): void;
  error(): void;
  close(code: number, reason: string): void;
}

export interface NativeSocket {
  send(data: string | ArrayBuffer): Promise<boolean>;
  close(code?: number, reason?: string): void;
}

export type ThreadCacheFile = number | 'threads';
export type CacheFile = 'shell' | 'thread-index' | ThreadCacheFile | 'query' | 'server-config';
