import { RuntimeBridge } from '../bridge/RuntimeBridge';
import { NetworkStatus } from '../bridge/BridgeMessages';
import { ConnectivitySource } from '../platform/ConnectivitySource';

export class LifecycleManager {
  private readonly connectivity = new ConnectivitySource();
  private readonly bridge: RuntimeBridge;
  constructor(bridge: RuntimeBridge) { this.bridge = bridge; }

  start(): void {
    this.connectivity.start((status: NetworkStatus, path: string): void => this.bridge.network(status, path));
  }

  foreground(): void {
    this.bridge.state.foreground = true;
    this.connectivity.refresh();
    this.bridge.activity(true);
  }

  background(): void { this.bridge.state.foreground = false; this.bridge.activity(false); }

  stop(): void { this.connectivity.stop(); }
}
