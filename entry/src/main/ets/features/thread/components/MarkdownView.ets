import { RuntimeBridge } from '../../../bridge/RuntimeBridge';
import { MessageAttachmentView } from './MessageAttachmentView';
import { ThemeTokens } from '../../../wiring/ThemeManager';
import { LocalizationManager } from '../../../wiring/LocalizationManager';
import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import { MarkdownBlock, MarkdownCell, MarkdownListItem, MarkdownRow, MarkdownSpan, MarkdownToken } from '../../../bridge/ChatMessages';
import { ProjectReadFileResultMessage } from '../../../bridge/BridgeMessages';
import { FilePreviewPage } from '../../files/FilePreviewPage';
import { webview } from '@kit.ArkWeb';
import { SelectionContainer, SelectionContainerAttribute, SelectionContainerTextJoinStyle } from '@kit.ArkUI';

interface MarkdownLinkResult {
  kind: string;
  url?: string;
  preview?: string;
  name?: string;
  file?: ProjectReadFileResultMessage;
  line?: number;
}

@ComponentV2
export struct MarkdownView {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param environmentId: string = '';
  @Param threadId: string = '';
  @Param workspaceRoot: string = '';
  @Param blocks: MarkdownBlock[] = [];
  @Param openGallery: (key: string) => void = () => {};
  @Local feedback: string = '';
  @Local opening: boolean = false;
  @Local preview: boolean = false;
  @Local previewFile: ProjectReadFileResultMessage | undefined = undefined;
  @Local previewLine: number = 1;
  @Local previewUrl: string = '';
  @Local previewKind: string = '';
  @Local previewName: string = '';
  private request: number = 0;
  private webController: webview.WebviewController = new webview.WebviewController();

  aboutToDisappear(): void { this.request++; this.opening = false; this.clearPreview(); }
  private clearPreview(): void {
    this.preview = false; this.previewFile = undefined; this.previewUrl = ''; this.previewKind = ''; this.previewName = '';
  }

  private copy(text: string): void {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    pasteboard.getSystemPasteboard().setData(data).then((): void => { this.feedback = this.i18n.text('Code copied'); })
      .catch((): void => { this.feedback = this.i18n.text('Could not copy code'); });
  }

  private async open(url: string | undefined): Promise<void> {
    if (url === undefined || this.opening || !this.bridge) return;
    const request = ++this.request;
    this.opening = true; this.feedback = '';
    try {
      const result = await this.bridge.developer<MarkdownLinkResult>({ kind: 'markdown-link', environmentId: this.environmentId,
        input: { threadId: this.threadId, href: url, workspaceRoot: this.workspaceRoot } });
      if (request !== this.request) return;
      if (result.kind === 'file' && result.file !== undefined) {
        this.previewFile = result.file; this.previewLine = result.line ?? 1; this.preview = true;
      } else if (result.url !== undefined && /^https?:\/\//i.test(result.url)) {
        if (result.preview === 'html' || result.preview === 'image') {
          this.previewUrl = result.url; this.previewKind = result.preview; this.previewName = result.name ?? ''; this.preview = true;
        } else {
          const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
          if (context === undefined) throw new Error('Link context unavailable');
          await context.openLink(result.url);
        }
      } else throw new Error('Unsupported link');
    } catch (error) { if (request === this.request) this.feedback = this.i18n.text('Could not open the link'); }
    finally { if (request === this.request) this.opening = false; }
  }

  @Builder linkPreview() {
    Column() {
      Row({ space: 12 }) {
        Text(this.previewName || this.i18n.text('File preview')).fontSize(14).fontWeight(FontWeight.Medium).layoutWeight(1)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(18).fontColor([this.tokens.TextSecondary])
        }.width(44).height(44).buttonStyle(ButtonStyleMode.TEXTUAL).accessibilityText(this.i18n.text('Done'))
          .onClick((): void => { this.preview = false; })
      }.padding({ left: 16, right: 8 }).width('100%')
      if (this.previewFile !== undefined) {
        Column() { FilePreviewPage({ file: this.previewFile, line: this.previewLine }) }.layoutWeight(1).width('100%')
      } else if (this.previewKind === 'html' && this.previewUrl !== '') {
        Web({ src: this.previewUrl, controller: this.webController, incognitoMode: true })
          .metaViewport(true).overviewModeAccess(true).javaScriptAccess(false).fileAccess(false)
          .mixedMode(MixedMode.None).geolocationAccess(false).zoomAccess(true)
          .domStorageAccess(false).layoutWeight(1).width('100%')
      } else if (this.previewKind === 'image' && this.previewUrl !== '') {
        Image(this.previewUrl).width('100%').layoutWeight(1).objectFit(ImageFit.Contain).autoResize(true)
          .accessibilityText(this.previewName)
      }
    }.width('100%').height('100%').backgroundColor(this.tokens.Background)
  }

  @Builder inline(spans: MarkdownSpan[], size: number, strong: boolean) {
    Text() {
      ForEach(spans, (span: MarkdownSpan) => {
        if (span.url !== undefined) {
          Span(span.text).fontWeight(span.bold || strong ? FontWeight.Bold : FontWeight.Normal)
            .fontStyle(span.italic ? FontStyle.Italic : FontStyle.Normal).fontColor($r('sys.color.font_emphasize'))
            .fontFamily(span.code ? 'monospace' : 'sans-serif')
            .fontSize(span.code ? size - 1 : size)
            .onClick((): void => { void this.open(span.url); })
        } else {
          Span(span.text).fontWeight(span.bold || strong ? FontWeight.Bold : FontWeight.Normal)
            .fontStyle(span.italic ? FontStyle.Italic : FontStyle.Normal).fontFamily(span.code ? 'monospace' : 'sans-serif')
            .fontSize(span.code ? size - 1 : size)
            .textBackgroundStyle({ color: span.code ? $r('sys.color.comp_background_secondary') : Color.Transparent })
            .decoration({ type: span.strike ? TextDecorationType.LineThrough : TextDecorationType.None })
        }
      }, (span: MarkdownSpan): string => span.key)
    }.fontSize(size).lineHeight(size + 8).constraintSize({ maxWidth: '100%' }).wordBreak(WordBreak.BREAK_WORD)
      .copyOption(CopyOptions.LocalDevice)
  }

  private columnCount(node: MarkdownBlock): number {
    return (node.rows ?? []).reduce((max: number, row: MarkdownRow): number => Math.max(max, row.cells.length), 0);
  }

  @Builder tableRows(node: MarkdownBlock) {
    Column() {
      ForEach(node.rows ?? [], (row: MarkdownRow, rowIndex: number) => {
        Row() {
          ForEach(row.cells, (cell: MarkdownCell) => {
            Column() {
              this.inline(cell.spans, 14, rowIndex === 0)
            }.layoutWeight(1)
              .padding({ left: 10, right: 10, top: 8, bottom: 8 }).alignItems(HorizontalAlign.Start)
          }, (cell: MarkdownCell): string => cell.key)
        }.width('100%').alignItems(VerticalAlign.Top)
          .backgroundColor(rowIndex === 0 ? $r('sys.color.comp_background_secondary') : Color.Transparent)
        if (rowIndex < (node.rows?.length ?? 0) - 1) Divider().color(this.tokens.Border).width('100%')
      }, (row: MarkdownRow): string => row.key)
    }.width(this.columnCount(node) >= 4 ? this.columnCount(node) * 156 : '100%')
  }

  @Builder renderBlock(node: MarkdownBlock) {
    if (node.kind === 'image') {
      MessageAttachmentView({ bridge: this.bridge, environmentId: this.environmentId, threadId: this.threadId, workspaceRoot: this.workspaceRoot,
        markdownSource: node.source ?? '', galleryKey: `markdown:${this.environmentId}:${this.threadId}:${node.key}`, openGallery: this.openGallery,
        attachment: { id: node.key, name: node.text ?? '', type: 'image', mimeType: 'image/*', sizeBytes: 0 } })
    } else if (node.kind === 'heading') {
      Column() { this.inline(node.spans ?? [], Math.max(17, 26 - (node.level ?? 1) * 2), true) }
        .alignItems(HorizontalAlign.Start).margin({ top: 12, bottom: 4 })
    } else if (node.kind === 'paragraph') {
      this.inline(node.spans ?? [], 15, false)
    } else if (node.kind === 'rule') {
      Divider().width('100%')
    } else if (node.kind === 'code') {
      Column({ space: 4 }) {
        Row() {
          Text(node.language || this.i18n.text('Code')).fontSize(13).fontWeight(FontWeight.Medium).layoutWeight(1)
            .copyOption(CopyOptions.LocalDevice)
          Button(this.i18n.text('Copy')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
            .onClick((): void => this.copy(node.text ?? ''))
        }.width('100%')
        Scroll() {
          Text() {
            ForEach(node.tokens ?? [{ key: node.key, text: node.text ?? '', kind: 'plain' }], (token: MarkdownToken) => {
              Span(token.text).fontColor(token.kind === 'keyword' ? this.tokens.Primary : token.kind === 'string' ? this.tokens.Success :
                token.kind === 'number' ? this.tokens.Warning : token.kind === 'comment' ? this.tokens.TextSecondary : this.tokens.TextPrimary)
            }, (token: MarkdownToken): string => token.key)
          }.fontFamily('monospace').fontSize(14).lineHeight(21).copyOption(CopyOptions.LocalDevice)
        }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto).width('100%').align(Alignment.Start)
      }.padding({ left: 12, right: 12, bottom: 12 }).borderRadius(12)
        .backgroundColor($r('sys.color.comp_background_secondary')).width('100%')
    } else if (node.kind === 'quote') {
      Column({ space: 8 }) {
        ForEach(node.blocks ?? [], (child: MarkdownBlock) => { this.renderBlock(child) },
          (child: MarkdownBlock): string => child.key)
      }.border({ width: { left: 3 }, color: $r('sys.color.font_emphasize') })
        .padding({ left: 12 }).width('100%').alignItems(HorizontalAlign.Start)
    } else if (node.kind === 'list') {
      Column({ space: 6 }) {
        ForEach(node.items ?? [], (item: MarkdownListItem, index: number) => {
          Row({ space: 8 }) {
            Text(item.checked !== undefined ? (item.checked ? '☑' : '☐') :
              node.ordered ? `${(node.start ?? 1) + index}.` : '•').fontSize(16).lineHeight(23)
              .copyOption(CopyOptions.LocalDevice)
            Column({ space: 6 }) {
              ForEach(item.blocks, (child: MarkdownBlock) => { this.renderBlock(child) },
                (child: MarkdownBlock): string => child.key)
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          }.alignItems(VerticalAlign.Top).width('100%')
        }, (item: MarkdownListItem): string => item.key)
      }.width('100%')
    } else if (node.kind === 'table') {
      if ((node.rows ?? []).some((row: MarkdownRow): boolean => row.cells.length >= 4)) {
        Scroll() { this.tableRows(node) }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto).width('100%').align(Alignment.Start)
          .border({ width: 1, color: this.tokens.Border }).borderRadius(8).clip(true)
      } else {
        Column() { this.tableRows(node) }.width('100%').border({ width: 1, color: this.tokens.Border }).borderRadius(8).clip(true)
      }
    }
  }

  build() {
    Column({ space: 8 }) {
      // SelectionContainer enables text selection across ordinary Markdown Text/Span nodes.
      // Horizontal code/table Scroll nodes remain gesture boundaries; their Text is locally selectable.
      SelectionContainer() {
        Column({ space: 8 }) {
          ForEach(this.blocks, (node: MarkdownBlock) => { this.renderBlock(node) },
            (node: MarkdownBlock): string => node.key)
          if (this.opening) LoadingProgress().width(18).height(18).color(this.tokens.TextSecondary)
          if (this.feedback !== '') Text(this.feedback).fontSize(13).fontColor($r('sys.color.font_secondary'))
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.width('100%').copyOption(CopyOptions.LocalDevice)
        .textJoinStyle(SelectionContainerTextJoinStyle.NEWLINE)
    }.width('100%').alignItems(HorizontalAlign.Start)
      .bindSheet($$this.preview, this.linkPreview(), { height: SheetSize.LARGE, showClose: false,
        onDisappear: (): void => this.clearPreview() })
  }
}
