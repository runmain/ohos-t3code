import { MessageAttachment } from '../../../bridge/ChatMessages';
import { RuntimeBridge } from '../../../bridge/RuntimeBridge';
import { LocalizationManager } from '../../../wiring/LocalizationManager';
import { ThemeTokens } from '../../../wiring/ThemeManager';

interface AttachmentPreview { url: string; expiresAt: number; width?: number; height?: number }

@ComponentV2
export struct MessageAttachmentView {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param tile: boolean = false;
  @Param attachment: MessageAttachment = { id: '', name: '', type: 'file', mimeType: '', sizeBytes: 0 };
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param environmentId: string = '';
  @Param markdownSource: string = '';
  @Param threadId: string = '';
  @Param toolItemId: string = '';
  @Param toolImageIndex: number = 0;
  @Param workspaceRoot: string = '';
  @Param galleryKey: string = '';
  @Param openGallery: (key: string) => void = () => {};
  @Local source: string = '';
  @Local pendingSource: string = '';
  @Local loading: boolean = false;
  @Local failed: boolean = false;
  @Local preview: boolean = false;
  @Local previewFailed: boolean = false;
  @Local imageRatio: number = 1.6;
  private refreshing: boolean = false;
  private request: number = 0;
  private lastTargetKey: string = '';
  private expiresAt: number = 0;

  private cancelQueued: (() => void) | undefined;
  private release: (() => void) | undefined;
  private decodeTimer: number = -1;

  aboutToAppear(): void { this.changed(); }
  aboutToDisappear(): void { this.lastTargetKey = ''; this.reset(); }

  private targetKey(): string {
    return JSON.stringify([String(this.bridge !== undefined), this.environmentId, this.threadId, this.workspaceRoot,
      this.toolItemId, String(this.toolImageIndex), this.markdownSource, this.attachment.id, this.attachment.type, this.attachment.mimeType]);
  }

  @Monitor('bridge', 'environmentId', 'threadId', 'workspaceRoot', 'toolItemId', 'toolImageIndex', 'markdownSource', 'attachment')
  changed(): void {
    const nextKey = this.targetKey();
    if (nextKey === this.lastTargetKey) return;
    this.lastTargetKey = nextKey;
    this.reset();
    if (this.isImage()) void this.load(false);
  }

  private reset(): void {
    this.request++;
    this.cancelQueued?.();
    this.cancelQueued = undefined;
    this.pendingSource = '';
    this.finish(this.request, false);
    this.expiresAt = 0;
    this.source = '';
    this.imageRatio = 1.6;
    this.preview = false;
  }

  private finish(request: number, failed: boolean): void {
    if (request !== this.request) return;
    if (this.decodeTimer >= 0) clearTimeout(this.decodeTimer);
    this.decodeTimer = -1;
    if (!failed && this.pendingSource !== '') this.source = this.pendingSource;
    this.pendingSource = '';
    this.previewFailed = failed && this.refreshing;
    this.failed = failed && !this.refreshing;
    this.refreshing = false;
    this.loading = false;
    if (failed) this.expiresAt = 0;
    if (this.failed) this.source = '';
    this.release?.();
    this.release = undefined;
  }

  private isImage(): boolean {
    return this.toolItemId !== '' || this.markdownSource !== '' || this.attachment.type === 'image' && /^image\/(?:png|jpeg|gif|webp|bmp|avif|heic|heif)$/i.test(this.attachment.mimeType);
  }
  private async load(open: boolean): Promise<void> {
    const bridge = this.bridge;
    if (!bridge || this.loading) return;
    if (this.source !== '' && open) this.preview = true;
    if (this.source !== '' && this.expiresAt > Date.now() + 5000) return;
    const request = ++this.request;
    this.refreshing = this.source !== '';
    this.previewFailed = false;
    this.loading = true; this.failed = false;
    return new Promise<void>((resolve: () => void): void => {
      const cancel = bridge.scheduleImage((release: () => void): void => {
        void this.fetchImage(bridge, request, open, release).then(resolve);
      });
      this.cancelQueued = (): void => { cancel(); resolve(); };
    });
  }

  private async fetchImage(bridge: RuntimeBridge, request: number, open: boolean, release: () => void): Promise<void> {
    if (request !== this.request) { release(); return; }
    this.release = release;
    try {
      const result = await bridge.developer<AttachmentPreview>(this.toolItemId !== '' ? { kind: 'tool-image-preview', environmentId: this.environmentId,
        input: { threadId: this.threadId, itemId: this.toolItemId, index: this.toolImageIndex } } : this.markdownSource !== '' ? { kind: 'markdown-image-preview',
        environmentId: this.environmentId, input: { threadId: this.threadId, source: this.markdownSource, workspaceRoot: this.workspaceRoot } } :
        { kind: 'attachment-preview', environmentId: this.environmentId, input: { attachmentId: this.attachment.id,
          fileName: this.attachment.name, mimeType: this.attachment.mimeType } });
      if (request !== this.request) return;
      if (!result.url?.trim()) { this.finish(request, true); return; }
      if (result.width !== undefined && result.height !== undefined && result.width > 0 && result.height > 0) {
        this.imageRatio = result.width / result.height;
      }
      if (result.url === this.source) {
        this.expiresAt = result.expiresAt;
        this.finish(request, false);
        return;
      }
      this.decodeTimer = setTimeout((): void => this.finish(request, true), 30000);
      this.expiresAt = result.expiresAt;
      if (this.source !== '') this.pendingSource = result.url;
      else {
        this.source = result.url;
        this.preview = open;
      }
    } catch (error) {
      this.finish(request, true);
    }
  }
  private retry(): void { this.lastTargetKey = ''; this.changed(); }

  private previewError(request: number): void {
    if (request !== this.request || !this.preview || this.loading) return;
    this.expiresAt = 0;
    this.previewFailed = true;
  }

  private thumbnailWidth(): Length {
    return this.tile ? '100%' : this.source === '' ? 240 : 360 * this.imageRatio;
  }

  @Builder thumbnail(source: string, request: number) {
    Image(source).width('100%').height('100%').objectFit(ImageFit.Contain).autoResize(true)
      .accessibilityText(this.attachment.name || this.i18n.text('Image'))
      .onComplete((event): void => {
        if (request !== this.request || source !== this.source) return;
        if (event?.contentWidth !== undefined && event.contentHeight !== undefined &&
          event.contentWidth > 0 && event.contentHeight > 0) {
          this.imageRatio = event.contentWidth / event.contentHeight;
        }
        if (event?.loadingStatus !== 0 && !this.refreshing && this.loading) this.finish(request, false);
      })
      .onError((): void => { if (!this.refreshing && this.loading) this.finish(request, true); })
      .onClick((): void => {
        if (this.galleryKey !== '') this.openGallery(this.galleryKey);
        else void this.load(true);
      })
  }

  @Builder replacement(source: string, request: number) {
    Image(source).width('100%').height('100%').objectFit(ImageFit.Contain).autoResize(true)
      .opacity(0).hitTestBehavior(HitTestMode.None).accessibilityLevel('no')
      .onComplete((event): void => { if (event?.loadingStatus !== 0 && source === this.pendingSource) this.finish(request, false); })
      .onError((): void => { if (source === this.pendingSource) this.finish(request, true); })
  }

  @Builder fullImage(source: string, request: number) {
    Image(source).width('100%').height('100%').objectFit(ImageFit.Contain).autoResize(true)
      .accessibilityText(this.attachment.name).onError((): void => this.previewError(request))
  }

  @Builder imagePreview() {
    Column({ space: 8 }) {
      Row({ space: 12 }) {
        Text(this.attachment.name || this.i18n.text('Image')).fontSize(14).fontColor(this.tokens.TextPrimary).layoutWeight(1)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(18).fontColor([this.tokens.TextSecondary])
        }.width(44).height(44).buttonStyle(ButtonStyleMode.TEXTUAL).accessibilityText(this.i18n.text('Done'))
          .onClick((): void => { this.preview = false; })
      }.width('100%')
      Stack() {
        if (this.loading) {
          LoadingProgress().width(32).height(32).accessibilityText(this.i18n.text('Loading image…'))
        } else if (this.previewFailed) {
          Button(this.i18n.text('Image unavailable · Retry')).constraintSize({ minHeight: 44 })
            .onClick((): void => { void this.load(true); })
        } else {
          this.fullImage(this.source, this.request)
        }
      }.width('100%').layoutWeight(1)
    }.padding({ left: 16, right: 16, top: 36, bottom: 24 }).width('100%').height('100%').backgroundColor(this.tokens.Background)
  }

  build() {
    Column({ space: 6 }) {
      if (this.isImage()) {
        Stack() {
          if (this.source !== '' && !this.failed) {
            this.thumbnail(this.source, this.request)
          }
          if (this.pendingSource !== '') {
            this.replacement(this.pendingSource, this.request)
          }
          if (this.loading && this.source === '') {
            Column({ space: 6 }) {
              LoadingProgress().width(20).height(20).color(this.tokens.TextSecondary)
              Text(this.i18n.text('Loading image…')).fontSize(12).fontColor(this.tokens.TextSecondary)
            }
          }
          if (this.failed) {
            Button(this.i18n.text('Image unavailable · Retry')).fontSize(12).buttonStyle(ButtonStyleMode.TEXTUAL)
              .constraintSize({ minHeight: 44 }).onClick((): void => this.retry())
          }
        }.width(this.thumbnailWidth()).aspectRatio(this.tile || this.source === '' ? undefined : this.imageRatio)
          .constraintSize({ maxWidth: '100%', minHeight: this.tile ? 180 : 120, maxHeight: this.tile ? 180 : 360 })
          .borderRadius(10)
          .backgroundColor(this.tokens.Card).border({ width: 1, color: this.tokens.Border }).clip(true)
          .onVisibleAreaChange([0.0, 0.01], (isExpanding: boolean, currentRatio: number): void => {
            if ((isExpanding || currentRatio > 0) && !this.failed && this.source === '') void this.load(false);
          })
          .bindContentCover($$this.preview, this.imagePreview())
      }
      if (this.attachment.name !== '' || this.tile) Row({ space: 6 }) {
        SymbolGlyph($r('sys.symbol.doc_text')).fontSize(13).fontColor([this.tokens.TextSecondary])
        Text(this.attachment.name || this.i18n.text('Image')).fontSize(12).fontColor(this.tokens.TextSecondary).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '100%' }).height(20)
      }
    }.alignItems(HorizontalAlign.Start).constraintSize({ maxWidth: '100%' })
  }
}
