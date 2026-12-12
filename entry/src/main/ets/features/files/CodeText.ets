import { MarkdownToken } from '../../bridge/ChatMessages';
import { ThemeTokens } from '../../wiring/ThemeManager';

@ComponentV2
export struct CodeText {
  @Consumer('themeTokens') theme: ThemeTokens = new ThemeTokens();
  @Param tokens: MarkdownToken[] = [];
  @Param text: string = '';
  @Param prefix: string = '';
  @Param singleLine: boolean = false;
  @Param codeSize: number = 13;
  build() {
    Text() {
      Span(this.prefix).fontColor(this.theme.TextSecondary)
      if (this.tokens.length === 0) Span(this.text).fontColor(this.theme.TextPrimary)
      else {
        ForEach(this.tokens, (token: MarkdownToken) => {
          Span(token.text).fontColor(token.kind === 'keyword' ? this.theme.Primary : token.kind === 'string' ? this.theme.Success :
            token.kind === 'number' ? this.theme.Warning : token.kind === 'comment' ? this.theme.TextSecondary : this.theme.TextPrimary)
        }, (token: MarkdownToken): string => token.key)
      }
    }.fontFamily('monospace').fontSize(this.codeSize).lineHeight(this.codeSize + 7).copyOption(CopyOptions.LocalDevice)
      .width('100%').textAlign(TextAlign.Start).wordBreak(WordBreak.BREAK_WORD).maxLines(this.singleLine ? 1 : 2147483647)
  }
}
