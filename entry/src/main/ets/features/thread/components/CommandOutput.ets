import { RuntimeBridge } from '../../../bridge/RuntimeBridge';
import { LocalizationManager } from '../../../wiring/LocalizationManager';
import { ThemeTokens } from '../../../wiring/ThemeManager';

interface CommandOutputResult { output: string }

@ComponentV2
export struct CommandOutput {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param environmentId: string = '';
  @Param threadId: string = '';
  @Param itemId: string = '';
  @Param status: string = '';
  @Local output: string = '';
  @Local loading: boolean = false;
  @Local failed: boolean = false;
  private request: number = 0;

  aboutToAppear(): void { void this.load(); }
  aboutToDisappear(): void { this.request++; this.output = ''; this.loading = false; }

  @Monitor('status')
  changed(): void { void this.load(); }

  private async load(): Promise<void> {
    if (!this.bridge) return;
    const request = ++this.request;
    this.loading = true; this.failed = false;
    try {
      const result = await this.bridge.developer<CommandOutputResult>({ kind: 'command-output',
        environmentId: this.environmentId, input: { threadId: this.threadId, itemId: this.itemId } });
      if (request !== this.request) return;
      this.output = result.output; this.loading = false;
    } catch (error) {
      if (request !== this.request) return;
      this.failed = true; this.loading = false;
    }
  }

  build() {
    Column({ space: 8 }) {
      if (this.output !== '') Text(this.output).fontFamily('monospace').fontSize(12).lineHeight(19)
        .fontColor(this.tokens.TextPrimary).wordBreak(WordBreak.BREAK_WORD).copyOption(CopyOptions.LocalDevice)
      if (this.loading) Text(this.i18n.text('Loading…')).fontSize(12).fontColor(this.tokens.TextSecondary)
      if (this.failed) {
        Row() {
          Text(this.i18n.text('Output is no longer available.')).fontSize(12).fontColor(this.tokens.TextSecondary).layoutWeight(1)
          Button(this.i18n.text('Retry')).fontSize(12).buttonStyle(ButtonStyleMode.TEXTUAL)
            .constraintSize({ minHeight: 44 }).onClick((): void => { void this.load(); })
        }.width('100%')
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
