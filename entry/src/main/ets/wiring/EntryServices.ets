import { RuntimeBridge } from '../bridge/RuntimeBridge';
import { AvoidAreaManager } from './AvoidAreaManager';
import { ThemeManager } from './ThemeManager';

@ObservedV2
export class EntryServices {
  readonly bridge: RuntimeBridge;
  readonly theme: ThemeManager;
  readonly avoidArea: AvoidAreaManager;

  constructor(bridge: RuntimeBridge, theme: ThemeManager, avoidArea: AvoidAreaManager) {
    this.bridge = bridge;
    this.theme = theme;
    this.avoidArea = avoidArea;
  }
}
