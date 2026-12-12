import connection from '@ohos.net.connection';
import { BusinessError } from '@kit.BasicServicesKit';
import { NetworkStatus } from '../bridge/BridgeMessages';

export class ConnectivitySource {
  private registration: connection.NetConnection | undefined;
  private listener: ((status: NetworkStatus, path: string) => void) | undefined;

  start(listener: (status: NetworkStatus, path: string) => void): void {
    if (this.registration !== undefined) return;
    this.listener = listener;
    try {
      const observer = connection.createNetConnection();
      this.registration = observer;
      const changed = (): void => { if (this.registration === observer) this.refresh(); };
      observer.on('netAvailable', changed);
      observer.on('netLost', changed);
      observer.on('netCapabilitiesChange', changed);
      observer.register((error: BusinessError): void => {
        if (this.registration !== observer) {
          if (!error) this.unregister(observer);
          return;
        }
        if (error) {
          this.registration = undefined;
          this.listener = undefined;
          this.unregister(observer);
          return;
        }
        this.refresh();
      });
    } catch (error) {
      const observer = this.registration;
      this.registration = undefined;
      this.listener = undefined;
      if (observer !== undefined) this.unregister(observer);
    }
    this.refresh();
  }

  refresh(): void {
    let status: NetworkStatus = 'unknown';
    let path = '';
    try {
      if (connection.hasDefaultNetSync()) {
        const network = connection.getDefaultNetSync();
        const capabilities = connection.getNetCapabilitiesSync(network);
        status = 'online';
        path = `${network.netId}:${capabilities.bearerTypes.slice().sort().join(',')}`;
      } else status = 'offline';
    } catch (error) { status = 'unknown'; }
    this.listener?.(status, path);
  }

  stop(): void {
    const observer = this.registration;
    this.registration = undefined;
    this.listener = undefined;
    if (observer !== undefined) this.unregister(observer);
  }

  private unregister(observer: connection.NetConnection): void {
    try { observer.unregister((): void => {}); } catch (error) { /* Registration may not have completed yet. */ }
  }
}
