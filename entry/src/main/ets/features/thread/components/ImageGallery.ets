import { RuntimeBridge } from '../../../bridge/RuntimeBridge';
import { ThemeTokens } from '../../../wiring/ThemeManager';
import { LocalizationManager } from '../../../wiring/LocalizationManager';
import { DeveloperCommand } from '../../../bridge/BridgeMessages';

export interface GalleryImage {
  key: string;
  name: string;
  environmentId: string;
  threadId: string;
  workspaceRoot: string;
  attachmentId?: string;
  fileName?: string;
  mimeType?: string;
  markdownSource?: string;
  toolItemId?: string;
  toolImageIndex?: number;
}

export function sameGallerySource(left: GalleryImage, right: GalleryImage): boolean {
  return left.key === right.key && left.environmentId === right.environmentId && left.threadId === right.threadId &&
    left.workspaceRoot === right.workspaceRoot && left.attachmentId === right.attachmentId &&
    left.fileName === right.fileName && left.mimeType === right.mimeType && left.markdownSource === right.markdownSource &&
    left.toolItemId === right.toolItemId && left.toolImageIndex === right.toolImageIndex;
}

interface PreviewResult { url: string; expiresAt: number; }

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

@ComponentV2
export struct GalleryImagePage {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param item: GalleryImage = { key: '', name: '', environmentId: '', threadId: '', workspaceRoot: '' };
  @Param active: boolean = false;
  @Param notifyZoom: (zoomed: boolean) => void = () => {};
  @Local source: string = '';
  @Local loading: boolean = false;
  @Local failed: boolean = false;
  @Local zoomScale: number = 1;
  @Local offsetX: number = 0;
  @Local offsetY: number = 0;
  @Local viewportWidth: number = 1;
  @Local viewportHeight: number = 1;
  @Local request: number = 0;
  private target: GalleryImage | undefined = undefined;
  private imageRatio: number = 0;
  private wasActive: boolean = false;
  private cancelQueued: (() => void) | undefined = undefined;
  private release: (() => void) | undefined = undefined;
  private decodeTimer: number = -1;
  private pinchScale: number = 1;
  private pinchOffsetX: number = 0;
  private pinchOffsetY: number = 0;
  private pinchX: number = 0;
  private pinchY: number = 0;
  private panX: number = 0;
  private panY: number = 0;
  private lastTapAt: number = 0;

  aboutToAppear(): void { this.changed(); }
  aboutToDisappear(): void {
    this.target = undefined;
    this.wasActive = false;
    this.reset();
  }

  @Monitor('item', 'active', 'bridge')
  changed(): void {
    if (!this.target || !sameGallerySource(this.target, this.item)) {
      this.target = this.item;
      this.reset();
    } else if (this.active && !this.wasActive) {
      this.notifyZoom(this.zoomScale > 1.01);
    }
    this.wasActive = this.active;
    if (this.active && this.source === '' && !this.loading && !this.failed) void this.load();
  }

  private reset(): void {
    this.request++;
    this.cancelQueued?.();
    this.cancelQueued = undefined;
    this.release?.();
    this.release = undefined;
    this.clearDecodeTimer();
    this.imageRatio = 0;
    this.lastTapAt = 0;
    this.source = '';
    this.loading = false;
    this.failed = false;
    this.resetZoom();
  }

  private resetZoom(): void {
    this.zoomScale = 1;
    this.offsetX = 0;
    this.offsetY = 0;
    if (this.active) this.notifyZoom(false);
  }

  private clearDecodeTimer(): void {
    if (this.decodeTimer < 0) return;
    clearTimeout(this.decodeTimer);
    this.decodeTimer = -1;
  }

  private releaseLoad(request: number, failed: boolean): void {
    if (request !== this.request || !this.loading) return;
    this.clearDecodeTimer();
    this.loading = false;
    this.failed = failed;
    if (failed) {
      this.source = '';
      this.imageRatio = 0;
      this.resetZoom();
    }
    this.release?.();
    this.release = undefined;
  }

  private requestPreview(): DeveloperCommand {
    if (this.item.toolItemId !== undefined && this.item.toolItemId !== '') {
      return { kind: 'tool-image-preview', environmentId: this.item.environmentId,
        input: { threadId: this.item.threadId, itemId: this.item.toolItemId, index: this.item.toolImageIndex ?? 0 } };
    }
    if (this.item.markdownSource !== undefined && this.item.markdownSource !== '') {
      return { kind: 'markdown-image-preview', environmentId: this.item.environmentId,
        input: { threadId: this.item.threadId, source: this.item.markdownSource, workspaceRoot: this.item.workspaceRoot } };
    }
    return { kind: 'attachment-preview', environmentId: this.item.environmentId,
      input: { attachmentId: this.item.attachmentId ?? this.item.key, fileName: this.item.fileName ?? this.item.name,
        mimeType: this.item.mimeType ?? 'image/*' } };
  }

  private async load(): Promise<void> {
    const bridge = this.bridge;
    if (this.loading || !this.active) return;
    if (!bridge) return;
    const request = ++this.request;
    this.source = '';
    this.loading = true;
    this.failed = false;
    await new Promise<void>((resolve: () => void): void => {
      const cancel = bridge.scheduleImage((release: () => void): void => {
        if (request !== this.request) { release(); resolve(); return; }
        this.release = release;
        void bridge.developer<PreviewResult>(this.requestPreview()).then((result: PreviewResult): void => {
          if (request !== this.request) return;
          if (!result.url?.trim()) { this.releaseLoad(request, true); return; }
          this.source = result.url;
          this.decodeTimer = setTimeout((): void => {
            this.releaseLoad(request, true);
          }, 30000);
        }).catch((): void => {
          this.releaseLoad(request, true);
        }).finally((): void => {
          resolve();
        });
      });
      this.cancelQueued = (): void => { cancel(); resolve(); };
    });
  }

  private maxOffsetX(): number {
    const width = Math.min(this.viewportWidth, this.viewportHeight * this.imageRatio);
    return Math.max(0, (width * this.zoomScale - this.viewportWidth) / 2);
  }

  private maxOffsetY(): number {
    if (this.imageRatio <= 0) return 0;
    const height = Math.min(this.viewportHeight, this.viewportWidth / this.imageRatio);
    return Math.max(0, (height * this.zoomScale - this.viewportHeight) / 2);
  }

  private clampOffsets(): void {
    this.offsetX = clamp(this.offsetX, -this.maxOffsetX(), this.maxOffsetX());
    this.offsetY = clamp(this.offsetY, -this.maxOffsetY(), this.maxOffsetY());
  }

  private pinchGesture(): PinchGestureInterface {
    return PinchGesture({ fingers: 2, distance: 5 })
      .onActionStart((event: GestureEvent): void => {
        this.pinchScale = this.zoomScale;
        this.pinchOffsetX = this.offsetX;
        this.pinchOffsetY = this.offsetY;
        this.pinchX = event.pinchCenterX - this.viewportWidth / 2;
        this.pinchY = event.pinchCenterY - this.viewportHeight / 2;
      })
      .onActionUpdate((event: GestureEvent): void => {
        const next = clamp(this.pinchScale * event.scale, 1, 4);
        const centerX = this.pinchX;
        const centerY = this.pinchY;
        const ratio = next / this.pinchScale;
        this.zoomScale = next;
        this.offsetX = clamp((this.pinchOffsetX - centerX) * ratio + centerX, -this.maxOffsetX(), this.maxOffsetX());
        this.offsetY = clamp((this.pinchOffsetY - centerY) * ratio + centerY, -this.maxOffsetY(), this.maxOffsetY());
        if (this.active) this.notifyZoom(this.zoomScale > 1.01);
      }).onActionEnd((): void => {
        if (this.zoomScale <= 1.01) this.resetZoom();
      });
  }

  private panGesture(): PanGestureInterface {
    return PanGesture({ fingers: 1, distance: this.zoomScale > 1.01 ? 5 : 100000 })
      .onActionStart((): void => { this.panX = this.offsetX; this.panY = this.offsetY; })
      .onActionUpdate((event: GestureEvent): void => {
        if (this.zoomScale <= 1.01) return;
        this.offsetX = clamp(this.panX + event.offsetX, -this.maxOffsetX(), this.maxOffsetX());
        this.offsetY = clamp(this.panY + event.offsetY, -this.maxOffsetY(), this.maxOffsetY());
      });
  }

  private handleTap(): void {
    if (!this.active || this.source === '') return;
    const now = Date.now();
    if (now - this.lastTapAt <= 350) {
      if (this.zoomScale > 1.01) this.resetZoom();
      else { this.zoomScale = 2.5; this.notifyZoom(true); }
      this.lastTapAt = 0;
      return;
    }
    this.lastTapAt = now;
  }

  @Builder image() {
    if (this.loading && this.source === '') {
      LoadingProgress().width(32).height(32);
    } else if (this.failed) {
      Button(this.i18n.text('Image unavailable · Retry')).constraintSize({ minHeight: 44 })
        .onClick((): void => { void this.load(); });
    } else if (this.source !== '') {
      ForEach([this.request], (id: number) => {
        Image(this.source).width('100%').height('100%').objectFit(ImageFit.Contain).autoResize(true)
          .scale({ x: this.zoomScale, y: this.zoomScale, z: 1 }).translate({ x: this.offsetX, y: this.offsetY })
          .accessibilityText(this.item.name || this.i18n.text('Image'))
          .onComplete((event): void => {
            if (id !== this.request || !this.loading) return;
            if (event?.contentWidth !== undefined && event.contentHeight !== undefined &&
              event.contentWidth > 0 && event.contentHeight > 0) {
              this.imageRatio = event.contentWidth / event.contentHeight;
              this.clampOffsets();
            }
            if (event?.loadingStatus !== 0) this.releaseLoad(id, false);
          }).onError((): void => this.releaseLoad(id, true))
      }, (id: number): string => String(id))
    }
  }

  build() {
    Stack() { this.image() }
      .width('100%').height('100%').clip(true)
      .onAreaChange((_old: Area, area: Area): void => {
        this.viewportWidth = Number(area.width) || this.viewportWidth;
        this.viewportHeight = Number(area.height) || this.viewportHeight;
        this.clampOffsets();
      })
      .onClick((): void => this.handleTap())
      .gesture(GestureGroup(GestureMode.Parallel, this.pinchGesture(), this.panGesture()));
  }
}

@ComponentV2
export struct ImageGallery {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param items: GalleryImage[] = [];
  @Param index: number = 0;
  @Param onIndex: (index: number) => void = () => {};
  @Param onClose: () => void = () => {};
  @Param insetsTop: number = 0;
  @Param insetsBottom: number = 0;
  @Local zoomed: boolean = false;

  build() {
    Stack() {
      if (this.items.length > 0) {
        Swiper() {
          Repeat<GalleryImage>(this.items).each((page: RepeatItem<GalleryImage>) => {
            GalleryImagePage({ bridge: this.bridge, item: page.item, active: page.item.key === this.items[this.index]?.key,
              notifyZoom: (zoomed: boolean): void => {
                if (page.item.key === this.items[this.index]?.key) this.zoomed = zoomed;
              } })
          }).key((item: GalleryImage): string => item.key)
        }.index(this.index).loop(false).indicator(false).cachedCount(1).disableSwipe(this.zoomed)
          .onChange((page: number): void => this.onIndex(page)).width('100%').height('100%')
      } else {
        Text(this.i18n.text('Image unavailable')).fontColor(Color.White)
      }
      Row() {
        Text(this.i18n.text('Image %1$s of %2$s', [String(Math.min(this.index + 1, this.items.length)), String(this.items.length)]))
          .fontSize(14).fontColor(Color.White).backgroundColor('#88000000').borderRadius(14).padding({ left: 12, right: 12, top: 6, bottom: 6 })
      }.position({ x: 0, y: this.insetsTop + 12 }).width('100%').justifyContent(FlexAlign.Center)
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.xmark')).fontSize(20).fontColor([Color.White])
      }.width(48).height(48).buttonStyle(ButtonStyleMode.TEXTUAL).accessibilityText(this.i18n.text('Close image'))
        .position({ x: 12, y: this.insetsTop + 8 }).onClick((): void => this.onClose())
    }.width('100%').height('100%').padding({ top: this.insetsTop, bottom: this.insetsBottom })
      .backgroundColor(Color.Black).expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }
}
