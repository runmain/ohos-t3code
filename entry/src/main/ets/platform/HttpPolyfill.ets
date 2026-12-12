import { http } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { url as nativeUrl } from '@kit.ArkTS';

import { NativeHttpResponse, RequestSignal } from '../bridge/HostTypes';

export function requestHttp(url: string, method: string, headers: Object, body: ArrayBuffer | undefined,
  signal: RequestSignal | undefined): Promise<NativeHttpResponse> {
  return new Promise<NativeHttpResponse>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('HTTP request aborted'));
      return;
    }
    let isAttachmentUpload = false;
    try { isAttachmentUpload = new nativeUrl.URL(url).pathname.startsWith('/api/attachments/upload/'); }
    catch (error) { isAttachmentUpload = false; }
    const request = http.createHttp();
    let settled = false;
    const release = (): boolean => {
      if (settled) return false;
      settled = true;
      signal?.removeEventListener('abort', abort);
      request.destroy();
      return true;
    };
    const abort = (): void => {
      if (release()) reject(new Error('HTTP request aborted'));
    };
    signal?.addEventListener('abort', abort);
    const options: http.HttpRequestOptions = {
      method: method as http.RequestMethod,
      header: headers,
      extraData: body,
      expectDataType: http.HttpDataType.ARRAY_BUFFER,
      usingCache: false,
      maxRedirects: 0,
      maxLimit: isAttachmentUpload ? 24 * 1024 * 1024 : 5 * 1024 * 1024,
      connectTimeout: isAttachmentUpload ? 60000 : 10000,
      readTimeout: isAttachmentUpload ? 60000 : 10000,
    };
    try {
      request.request(url, options, (error: BusinessError, result: http.HttpResponse): void => {
        if (!release()) return;
        if (error) reject(new Error(`HTTP request failed (${error.code})`));
        else if (result.result instanceof ArrayBuffer) {
          resolve({ status: result.responseCode, headers: result.header, body: result.result });
        } else {
          reject(new Error('HTTP response was not binary'));
        }
      });
    } catch (error) {
      if (release()) reject(new Error('Could not start HTTP request'));
    }
  });
}
