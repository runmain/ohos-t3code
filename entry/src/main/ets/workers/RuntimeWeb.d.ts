import type { NativeHttpResponse, RequestSignal } from '../bridge/HostTypes';
export interface RuntimeWebHost {
  encodeUtf8(value: string): Uint8Array;
  decodeUtf8(value: Uint8Array, fatal: boolean, ignoreBOM: boolean): string;
  parseUrl(value: string, base?: string): Object;
  urlParams(value?: string): Object;
  randomBytes(length: number): Uint8Array;
  requestHttp(url: string, method: string, headers: Object, body: ArrayBuffer | undefined,
    signal: RequestSignal | undefined): Promise<NativeHttpResponse>;
}
export interface RuntimeAbortController {
  signal: RequestSignal;
  abort(): void;
}
export function installRuntimeWeb(host: RuntimeWebHost): Object;
export function createAbortController(): RuntimeAbortController;
