import { UIContext, window } from '@kit.ArkUI';

export interface InsetsValues {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface InsetsSnapshot extends InsetsValues {
  keyboard: number;
  system: InsetsValues;
  navigationIndicator: InsetsValues;
  cutout: InsetsValues;
  keyboardArea: InsetsValues;
}

function emptyInsets(): InsetsValues {
  return { top: 0, right: 0, bottom: 0, left: 0 };
}

@ObservedV2
export class InsetsState {
  @Trace top: number = 0;
  @Trace right: number = 0;
  @Trace bottom: number = 0;
  @Trace left: number = 0;
  @Trace keyboard: number = 0;
  @Trace system: InsetsValues = emptyInsets();
  @Trace navigationIndicator: InsetsValues = emptyInsets();
  @Trace cutout: InsetsValues = emptyInsets();
  @Trace keyboardArea: InsetsValues = emptyInsets();
}

export class AvoidAreaManager {
  readonly state: InsetsState = new InsetsState();
  private windowClass: window.Window | undefined;
  private uiContext: UIContext | undefined;
  private contentOwnerRegistered: boolean = false;
  private applyContentInsets: ((snapshot: InsetsSnapshot) => void) | undefined;
  private disposed: boolean = false;
  private immersive: boolean = false;

  private readonly avoidAreaChangeCallback = (change: window.AvoidAreaOptions): void => {
    if (this.disposed) return;
    this.applyArea(change.type, this.toInsets(change.area));
    this.updateCombinedInsets();
    this.notifyContentOwner();
  };

  private readonly resizeCallback = (): void => { if (!this.disposed) this.refreshAreas(); };

  async initialize(windowClass: window.Window, uiContext: UIContext): Promise<void> {
    if (this.disposed) throw new Error('AvoidAreaManager is disposed');
    if (this.windowClass !== undefined) {
      if (this.windowClass === windowClass && this.uiContext === uiContext) return;
      throw new Error('AvoidAreaManager already has a window');
    }
    try { await windowClass.setWindowLayoutFullScreen(true); this.immersive = true; }
    catch (error) { this.immersive = false; }
    if (this.disposed) return;
    this.windowClass = windowClass;
    this.uiContext = uiContext;
    windowClass.on('avoidAreaChange', this.avoidAreaChangeCallback);
    windowClass.on('windowSizeChange', this.resizeCallback);
    this.refreshAreas();
  }

  getSnapshot(): InsetsSnapshot {
    return {
      top: this.state.top,
      right: this.state.right,
      bottom: this.state.bottom,
      left: this.state.left,
      keyboard: this.state.keyboard,
      system: this.copyInsets(this.state.system),
      navigationIndicator: this.copyInsets(this.state.navigationIndicator),
      cutout: this.copyInsets(this.state.cutout),
      keyboardArea: this.copyInsets(this.state.keyboardArea)
    };
  }

  registerContentOwner(applyContentInsets: (snapshot: InsetsSnapshot) => void): InsetsSnapshot {
    if (this.disposed) throw new Error('AvoidAreaManager is disposed');
    if (this.contentOwnerRegistered) throw new Error('AvoidAreaManager supports one content owner');
    this.contentOwnerRegistered = true;
    this.applyContentInsets = applyContentInsets;
    const snapshot = this.getSnapshot();
    applyContentInsets(snapshot);
    return snapshot;
  }

  unregisterContentOwner(): void {
    this.applyContentInsets = undefined;
    this.contentOwnerRegistered = false;
  }

  dispose(): void {
    if (this.disposed) return;
    if (this.windowClass !== undefined) {
      try { this.windowClass.off('avoidAreaChange', this.avoidAreaChangeCallback); }
      catch (error) { /* A window can be destroyed before its Ability receives the teardown callback. */ }
      try { this.windowClass.off('windowSizeChange', this.resizeCallback); }
      catch (error) { /* Continue clearing JS ownership when native teardown has already happened. */ }
    }
    this.windowClass = undefined;
    this.uiContext = undefined;
    this.applyContentInsets = undefined;
    this.disposed = true;
  }

  private refreshAreas(): void {
    const windowClass = this.windowClass;
    if (windowClass === undefined) return;
    this.applyArea(window.AvoidAreaType.TYPE_SYSTEM, this.readArea(windowClass, window.AvoidAreaType.TYPE_SYSTEM));
    this.applyArea(window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR,
      this.readArea(windowClass, window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR));
    this.applyArea(window.AvoidAreaType.TYPE_CUTOUT, this.readArea(windowClass, window.AvoidAreaType.TYPE_CUTOUT));
    this.applyArea(window.AvoidAreaType.TYPE_KEYBOARD, this.readArea(windowClass, window.AvoidAreaType.TYPE_KEYBOARD));
    this.updateCombinedInsets();
    this.notifyContentOwner();
  }

  private readArea(windowClass: window.Window, type: window.AvoidAreaType): InsetsValues {
    try {
      return this.toInsets(windowClass.getWindowAvoidArea(type));
    } catch (error) {
      return emptyInsets();
    }
  }

  private toInsets(area: window.AvoidArea): InsetsValues {
    const uiContext = this.uiContext;
    if (uiContext === undefined || !area.visible) return emptyInsets();
    return {
      top: uiContext.px2vp(area.topRect.height),
      right: uiContext.px2vp(area.rightRect.width),
      bottom: uiContext.px2vp(area.bottomRect.height),
      left: uiContext.px2vp(area.leftRect.width)
    };
  }

  private applyArea(type: window.AvoidAreaType, insets: InsetsValues): void {
    if (type === window.AvoidAreaType.TYPE_SYSTEM) this.state.system = insets;
    else if (type === window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR) this.state.navigationIndicator = insets;
    else if (type === window.AvoidAreaType.TYPE_CUTOUT) this.state.cutout = insets;
    else if (type === window.AvoidAreaType.TYPE_KEYBOARD) this.state.keyboardArea = insets;
  }

  private updateCombinedInsets(): void {
    const system = this.state.system;
    const navigation = this.state.navigationIndicator;
    const cutout = this.state.cutout;
    const keyboard = this.state.keyboardArea;
    this.state.top = this.immersive ? Math.max(system.top, navigation.top, cutout.top) : 0;
    this.state.right = this.immersive ? Math.max(system.right, navigation.right, cutout.right) : 0;
    this.state.bottom = this.immersive ? Math.max(system.bottom, navigation.bottom, cutout.bottom) : 0;
    this.state.left = this.immersive ? Math.max(system.left, navigation.left, cutout.left) : 0;
    this.state.keyboard = this.immersive ? keyboard.bottom :
      Math.max(0, keyboard.bottom - Math.max(system.bottom, navigation.bottom, cutout.bottom));
  }

  private notifyContentOwner(): void {
    const callback = this.applyContentInsets;
    if (callback !== undefined) callback(this.getSnapshot());
  }

  private copyInsets(insets: InsetsValues): InsetsValues {
    return { top: insets.top, right: insets.right, bottom: insets.bottom, left: insets.left };
  }
}
