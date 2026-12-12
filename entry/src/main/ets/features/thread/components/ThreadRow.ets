import { LocalizationManager } from '../../../wiring/LocalizationManager';
import { ThreadRowData } from '../../../bridge/ChatMessages';
import { ThemeTokens } from '../../../wiring/ThemeManager';

@ComponentV2
export struct ThreadRow {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Param thread: ThreadRowData | undefined = undefined;
  @Param contextLabel: string = '';
  @Param canOrganize: boolean = false;
  @Param organize: () => void = () => {};
  @Param open: () => void = () => {};

  private dateText(at: number): string {
    const date = new Date(at);
    return date.toDateString() === new Date().toDateString() ? date.toLocaleTimeString(this.i18n.language || undefined, { hour: 'numeric', minute: '2-digit' }) :
      date.toLocaleDateString(this.i18n.language || undefined, { month: 'short', day: 'numeric' });
  }

  private titleColor(): string {
    return this.thread?.unread || ['preparing', 'starting', 'running', 'waiting', 'failed', 'thread.attention'].includes(this.thread?.status ?? '') ?
      this.tokens.TextPrimary : this.tokens.TextSecondary;
  }

  private statusColor(): string {
    const status = this.thread?.status ?? '';
    return status === 'running' ? this.tokens.Success : status === 'failed' || status === 'thread.attention' ? this.tokens.Warning : this.tokens.TextSecondary;
  }

  build() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 10 }) {
        Circle().width(7).height(7).fill(this.statusColor())
        Column({ space: 6 }) {
          Row({ space: 12 }) {
            Text(this.thread?.title || this.i18n.text('Untitled thread')).fontSize(16).fontColor(this.titleColor())
              .fontWeight(this.thread?.unread ? FontWeight.Bold : FontWeight.Medium).maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
            Text(this.thread ? this.dateText(this.thread.at) : '').fontSize(12).fontColor(this.tokens.TextSecondary)
          }.width('100%').alignItems(VerticalAlign.Top)
          if (this.contextLabel) Text(this.contextLabel).fontSize(12).fontColor(this.tokens.TextSecondary).maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Row({ space: 8 }) {
            if (this.thread?.relationship === 'fork') Text(this.i18n.text('Forked thread'))
              .fontSize(12).fontColor(this.tokens.TextSecondary)
            Text(this.thread?.archived ? this.i18n.text('Archived') : this.i18n.text(this.thread?.status ?? ''))
              .fontSize(12).fontColor(this.statusColor())
            if (this.thread?.unread) Circle().width(5).height(5).fill(this.tokens.Primary)
          }.width('100%')
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').padding({ left: 12, right: 12, top: 14, bottom: 14 })
    }.buttonStyle(ButtonStyleMode.TEXTUAL).constraintSize({ minHeight: 64 }).width('100%').onClick((): void => this.open())
      .gesture(LongPressGesture().onAction((): void => { if (this.canOrganize) this.organize(); }))
  }
}
