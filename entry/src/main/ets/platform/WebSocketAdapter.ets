import { webSocket } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { NativeSocket, SocketEvents } from '../bridge/HostTypes';

export class WebSocketAdapter implements NativeSocket {
  private readonly socket = webSocket.createWebSocket();
  private readonly events: SocketEvents;
  private closed = false;
  private readonly opened = (error: BusinessError): void => {
    if (this.closed) return;
    if (error) this.fail();
    else this.events.open();
  };
  private readonly received = (error: BusinessError, data: string | ArrayBuffer): void => {
    if (this.closed) return;
    if (error) this.fail();
    else this.events.message(data);
  };
  private readonly failed = (): void => this.fail();
  private readonly disconnected = (error: BusinessError, result: webSocket.CloseResult): void => {
    if (error) this.fail();
    else this.finish(result.code === 0 ? 1006 : result.code, result.reason);
  };

  constructor(events: SocketEvents) {
    this.events = events;
  }

  connect(url: string, headers: Object): void {
    this.socket.on('open', this.opened);
    this.socket.on('message', this.received);
    this.socket.on('error', this.failed);
    this.socket.on('close', this.disconnected);
    this.socket.connect(url, { header: headers }).then((ok: boolean): void => {
      if (!ok) this.fail();
    }).catch(this.failed);
  }

  async send(data: string | ArrayBuffer): Promise<boolean> {
    try {
      return await this.socket.send(data);
    } catch (error) {
      return false;
    }
  }

  close(code: number = 1000, reason: string = ''): void {
    if (this.closed) return;
    try {
      this.socket.close({ code: code === 1006 ? 1000 : code, reason: reason }).catch(() => {});
    } finally {
      this.finish(code, reason);
    }
  }

  private fail(): void {
    if (this.closed) return;
    try { this.events.error(); } finally { this.close(1006, 'Abnormal closure'); }
  }

  private finish(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.socket.off('open', this.opened);
    this.socket.off('message', this.received);
    this.socket.off('error', this.failed);
    this.socket.off('close', this.disconnected);
    this.events.close(code, reason);
  }
}
