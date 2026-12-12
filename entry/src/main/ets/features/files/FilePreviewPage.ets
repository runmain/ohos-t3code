import { LocalizationManager } from '../../wiring/LocalizationManager';
import { ThemeTokens } from '../../wiring/ThemeManager';
import { ProjectReadFileResultMessage } from '../../bridge/BridgeMessages';
import { CodeLine } from '../../bridge/ChatMessages';
import { ListSource } from '../thread/ListSource';
import { CodeText } from './CodeText';

@ComponentV2
export struct FilePreviewPage {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param file: ProjectReadFileResultMessage | undefined = undefined;
  @Param line: number = 1;
  @Local contentWidth: number = 0;
  @Local viewportWidth: number = 0;
  @Local wrapLines: boolean = true;
  private source: ListSource<CodeLine> = new ListSource<CodeLine>();
  aboutToAppear(): void { this.update(); }
  @Monitor('file') update(): void {
    const lines = this.file?.lines ?? (this.file?.contents ?? '').split('\n').map((text: string, index: number): CodeLine =>
      ({ key: String(index), number: index + 1, tokens: [{ key: String(index), text: text, kind: 'plain' }] }));
    const context = this.getUIContext();
    const measure = context.getMeasureUtils();
    this.contentWidth = 60 + context.px2vp(lines.reduce((width: number, line: CodeLine): number =>
      Math.max(width, measure.measureText({ textContent: line.tokens.map((token): string => token.text).join(''),
        fontSize: 13, fontFamily: 'monospace' })), 0));
    this.source.replace(lines, (line: CodeLine): string => line.key);
  }
  build() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Text(this.file?.relativePath ?? '').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.tokens.TextPrimary)
          .maxLines(2).layoutWeight(1)
        Button(this.i18n.text('Wrap lines')).fontSize(12).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
          .fontColor(this.wrapLines ? this.tokens.Primary : this.tokens.TextSecondary)
          .backgroundColor(this.wrapLines ? this.tokens.Card : Color.Transparent)
          .onClick((): void => { this.wrapLines = !this.wrapLines; })
      }.width('100%')
      if (this.file?.truncated) Text(this.i18n.text('The server truncated this file.')).fontSize(13).fontColor(this.tokens.Warning)
      Scroll() {
        List({ initialIndex: Math.max(0, Math.min(this.line - 1, this.source.totalCount() - 1)) }) {
        LazyForEach(this.source, (line: CodeLine) => ListItem() {
          Row({ space: 12 }) {
            Text(String(line.number)).fontSize(11).fontFamily('monospace').fontColor(this.tokens.TextSecondary)
              .width(40).textAlign(TextAlign.End).padding({ top: 3 })
            Column() { CodeText({ tokens: line.tokens, singleLine: !this.wrapLines }) }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          }.width('100%').alignItems(VerticalAlign.Top)
        }, (line: CodeLine): string => line.key)
        }.width(this.wrapLines ? '100%' : Math.max(this.contentWidth, this.viewportWidth))
          .height('100%').cachedCount(20).scrollBar(BarState.Auto)
      }.layoutWeight(1).width('100%').scrollable(this.wrapLines ? ScrollDirection.None : ScrollDirection.Horizontal)
        .scrollBar(BarState.Auto).align(Alignment.TopStart)
        .onAreaChange((_old: Area, next: Area): void => { this.viewportWidth = Number(next.width); })
    }.width('100%').height('100%').padding(12).alignItems(HorizontalAlign.Start).backgroundColor(this.tokens.Background)
  }
}
