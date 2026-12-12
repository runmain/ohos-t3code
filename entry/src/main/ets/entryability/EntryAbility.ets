import { Configuration, UIAbility, Want } from '@kit.AbilityKit';
import { AppStorageV2, window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { RuntimeBridge } from '../bridge/RuntimeBridge';
import { readConnectionWant } from '../platform/WantHandler';
import { AvoidAreaManager } from '../wiring/AvoidAreaManager';
import { EntryServices } from '../wiring/EntryServices';
import { LifecycleManager } from '../wiring/LifecycleManager';
import { ThemeManager } from '../wiring/ThemeManager';

const INDEX_PAGE = 'pages/Index';

export default class EntryAbility extends UIAbility {
  private readonly bridge = new RuntimeBridge();
  private readonly lifecycle = new LifecycleManager(this.bridge);
  private readonly theme = new ThemeManager();
  private avoidArea: AvoidAreaManager | undefined;
  private stageGeneration: number = 0;

  onCreate(want: Want): void {
    this.bridge.initialize(this.context);
    this.theme.initialize(this.context);
    this.dispatchWant(want);
  }

  onNewWant(want: Want): void { this.dispatchWant(want); }
  onConfigurationUpdate(configuration: Configuration): void {
    this.theme.onConfigurationUpdate(configuration);
    this.bridge.localization.refresh();
  }

  onWindowStageCreate(stage: window.WindowStage): void {
    const generation = ++this.stageGeneration;
    const avoidArea = new AvoidAreaManager();
    if (this.avoidArea !== undefined) {
      this.avoidArea.dispose();
      AppStorageV2.remove(EntryServices);
    }
    this.avoidArea = avoidArea;
    AppStorageV2.connect(EntryServices, (): EntryServices => new EntryServices(this.bridge, this.theme, avoidArea));
    this.lifecycle.start();
    this.bridge.start();
    stage.loadContent(INDEX_PAGE).then(async (): Promise<void> => {
      if (generation !== this.stageGeneration) return;
      const mainWindow = await stage.getMainWindow();
      if (generation !== this.stageGeneration) return;
      this.theme.attachWindow(mainWindow);
      this.bridge.localization.applyLanguage();
      await avoidArea.initialize(mainWindow, mainWindow.getUIContext());
    }).catch((): void => {
      hilog.error(0x0000, 'AgentHarbor', 'Could not initialize the main window');
    });
  }

  onForeground(): void { this.lifecycle.foreground(); }
  onBackground(): void { this.lifecycle.background(); }
  onWindowStageDestroy(): void {
    this.stageGeneration += 1;
    this.theme.attachWindow(undefined);
    this.avoidArea?.dispose();
    this.avoidArea = undefined;
    AppStorageV2.remove(EntryServices);
    this.lifecycle.stop();
  }

  onDestroy(): void {
    this.onWindowStageDestroy();
    this.theme.dispose();
    this.bridge.destroy();
  }

  private dispatchWant(want: Want): void {
    const link = readConnectionWant(want);
    if (link?.kind === 'pair') this.bridge.receivePairing(link.value);
    else if (link?.kind === 'auth') this.bridge.receiveAuth(link.state, link.nonce ?? '', link.value);
  }
}
