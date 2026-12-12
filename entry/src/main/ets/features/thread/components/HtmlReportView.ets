import { webview } from '@kit.ArkWeb';
import { HtmlReport } from '../../../bridge/ChatMessages';
import { RuntimeBridge } from '../../../bridge/RuntimeBridge';
import { ThemeTokens } from '../../../wiring/ThemeManager';
import { LocalizationManager } from '../../../wiring/LocalizationManager';

interface ReportPreview { url: string; expiresAt: number }

// Match the published HTML_RENDER_COLUMN_WIDTH before scaling the report into a narrow pane.
const REPORT_WIDTH = 728;

@ComponentV2
export struct HtmlReportView {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param environmentId: string = '';
  @Param render: HtmlReport = { attachmentId: '', title: '', height: 360 };
  @Local source: string = '';
  @Local loading: boolean = false;
  @Local failed: boolean = false;
  @Local preview: boolean = false;
  @Local inlineWidth: number = 0;
  @Local sheetWidth: number = 0;
  private request: number = 0;
  private lastTargetKey: string = '';
  private expiresAt: number = 0;
  private inlineController: webview.WebviewController = new webview.WebviewController();
  private previewController: webview.WebviewController = new webview.WebviewController();

  aboutToAppear(): void { this.changed(); }
  aboutToDisappear(): void { this.lastTargetKey = ''; this.reset(); }

  @Monitor('bridge', 'environmentId', 'render')
  changed(): void {
    const nextKey = JSON.stringify([String(this.bridge !== undefined), this.environmentId, this.render.attachmentId]);
    if (nextKey === this.lastTargetKey) return;
    this.lastTargetKey = nextKey;
    this.reset();
    if (this.render.attachmentId !== '') void this.load(false);
  }

  private reset(): void {
    this.request++;
    this.source = '';
    this.expiresAt = 0;
    this.loading = false;
    this.failed = false;
    this.preview = false;
  }

  private async load(open: boolean): Promise<void> {
    if (!this.bridge) return;
    if (this.source !== '' && this.expiresAt > Date.now() + 5000) { if (open) this.preview = true; return; }
    if (this.loading) return;
    const request = ++this.request;
    this.loading = true; this.failed = false;
    try {
      const result = await this.bridge.developer<ReportPreview>({ kind: 'html-render-preview', environmentId: this.environmentId,
        input: { attachmentId: this.render.attachmentId, title: this.render.title } });
      if (request !== this.request) return;
      if (!result.url?.trim()) { this.failed = true; this.loading = false; return; }
      this.source = result.url; this.expiresAt = result.expiresAt; this.preview = open;
    } catch (error) { if (request === this.request) { this.failed = true; this.loading = false; } }
  }
  private retry(): void {
    this.request++; this.source = ''; this.loading = false; this.expiresAt = 0;
    void this.load(this.preview);
  }
  private pageError(url: string, mainFrame: boolean): void {
    if (mainFrame && url === this.source) { this.failed = true; this.loading = false; }
  }

  private scaleFor(width: number): number {
    return width > 0 ? Math.min(1, width / REPORT_WIDTH) : 1;
  }

  @Builder document(controller: webview.WebviewController, scale: number) {
    Web({ src: this.source, controller: controller, incognitoMode: true })
      .metaViewport(true).overviewModeAccess(true).javaScriptAccess(false).fileAccess(false).domStorageAccess(false).geolocationAccess(false)
      .mixedMode(MixedMode.None).zoomAccess(true)
      .width(String(100 / scale) + '%').height(String(100 / scale) + '%')
      .scale({ x: scale, y: scale, centerX: 0, centerY: 0 }).position({ x: 0, y: 0 })
      .nestedScroll({ scrollForward: NestedScrollMode.SELF_FIRST, scrollBackward: NestedScrollMode.SELF_FIRST })
      .onPageEnd((): void => { this.loading = false; })
      .onErrorReceive((event): void => { this.pageError(event.request.getRequestUrl(), event.request.isMainFrame()); })
      .onHttpErrorReceive((event): void => { this.pageError(event.request.getRequestUrl(), event.request.isMainFrame()); })
      .onLoadIntercept((event): boolean => event.data.isMainFrame() && event.data.getRequestUrl().split('#')[0] !== this.source.split('#')[0])
  }

  @Builder body(controller: webview.WebviewController) {
    Stack() {
      if (this.source !== '' && !this.failed && (controller === this.inlineController ? this.inlineWidth : this.sheetWidth) > 0) {
        this.document(controller, this.scaleFor(controller === this.inlineController ? this.inlineWidth : this.sheetWidth))
      }
      if (this.failed) {
        Column({ space: 12 }) {
          Text(this.i18n.text('Could not open the link')).fontSize(14).fontColor(this.tokens.TextSecondary)
          Button(this.i18n.text('Retry')).buttonStyle(ButtonStyleMode.TEXTUAL)
            .constraintSize({ minHeight: 44 }).onClick((): void => this.retry())
        }
      } else if (this.loading) {
        LoadingProgress().width(24).height(24).color(this.tokens.TextSecondary).hitTestBehavior(HitTestMode.None)
      }
    }.width('100%').height('100%').clip(true)
      .onAreaChange((_old: Area, area: Area): void => {
        if (controller === this.inlineController) this.inlineWidth = Number(area.width);
        else this.sheetWidth = Number(area.width);
      })
  }

  @Builder fullPreview() {
    Column() {
      Row({ space: 12 }) {
        Text(this.render.title).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.tokens.TextPrimary)
          .layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        Button(this.i18n.text('Done')).fontSize(14).buttonStyle(ButtonStyleMode.TEXTUAL).constraintSize({ minHeight: 44 })
          .onClick((): void => { this.preview = false; })
      }.width('100%').padding({ left: 16, right: 8 })
      Column() { this.body(this.previewController) }.width('100%')
        .height(Math.min(480, Math.max(120, this.render.height * this.scaleFor(this.sheetWidth))))
    }.width('100%').backgroundColor(this.tokens.Background)
  }

  build() {
    Column() {
      Row({ space: 8 }) {
        SymbolGlyph($r('sys.symbol.doc_text')).fontSize(16).fontColor([this.tokens.TextSecondary])
        Text(this.render.title).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.tokens.TextPrimary)
          .layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        Button(this.i18n.text('Preview')).fontSize(14).buttonStyle(ButtonStyleMode.TEXTUAL).constraintSize({ minHeight: 44 })
          .onClick((): void => { void this.load(true); })
      }.width('100%').padding({ left: 12, right: 4 })
      Column() { this.body(this.inlineController) }.width('100%').height(Math.min(360, Math.max(120, this.render.height * this.scaleFor(this.inlineWidth))))
    }.width('100%').alignItems(HorizontalAlign.Start).backgroundColor(this.tokens.Surface)
      .border({ width: 1, color: this.tokens.Border }).borderRadius(10).clip(true)
      .bindSheet($$this.preview, this.fullPreview(), { height: SheetSize.FIT_CONTENT, showClose: false })
  }
}
