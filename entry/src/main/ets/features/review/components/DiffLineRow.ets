import { CodeText } from '../../files/CodeText';
import { ThemeTokens } from '../../../wiring/ThemeManager';
import { DiffLine } from '../DiffModel';

@ComponentV2
export struct DiffLineRow {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Param line: DiffLine = { key: '', path: '', index: 0, kind: 'context', text: '', oldLine: '', newLine: '' };

  private diffBackground(): ResourceColor {
    if (this.line.kind === 'context') return Color.Transparent;
    const color = this.line.kind === 'add' ? this.tokens.Success : this.line.kind === 'delete' ? this.tokens.Error : this.tokens.Primary;
    return `#1A${color.slice(1)}`;
  }

  build() {
    Column({ space: 0 }) {
      Row() {
      Text(this.line.oldLine).width(32).textAlign(TextAlign.End).fontSize(11).fontColor(this.tokens.TextSecondary)
      Text(this.line.newLine).width(32).textAlign(TextAlign.End).fontSize(11).fontColor(this.tokens.TextSecondary)
      Column() {
        CodeText({ tokens: this.line.tokens ?? [], text: this.line.text, codeSize: 12,
          prefix: this.line.kind === 'hunk' ? '' : (this.line.kind === 'add' ? '+ ' : this.line.kind === 'delete' ? '− ' : '  ') })
      }.layoutWeight(1).alignItems(HorizontalAlign.Start).padding({ left: 8, right: 8, top: 3, bottom: 3 })
      }.width('100%').alignItems(VerticalAlign.Top).backgroundColor(this.diffBackground())
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
