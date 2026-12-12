import { LocalizationManager } from '../../../wiring/LocalizationManager';
import { ActionRequest, ApprovalOption } from '../../../bridge/ChatMessages';

@ComponentV2
export struct ApprovalCard {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param request: ActionRequest | undefined = undefined;
  @Param canRespond: boolean = false;
  @Param respond: (decision: string) => Promise<boolean> = async () => false;
  @Local busy: boolean = false;
  @Local sent: boolean = false;

  private async answer(decision: string): Promise<void> {
    if (this.busy || this.sent || !this.canRespond) return;
    this.busy = true;
    try { this.sent = await this.respond(decision); } finally { this.busy = false; }
  }

  build() {
    Column({ space: 8 }) {
      Text(this.request?.title ?? this.i18n.text('Approval requested')).fontSize(17).fontWeight(FontWeight.Bold)
        .copyOption(CopyOptions.LocalDevice)
      if (this.request?.detail) Text(this.request.detail).fontSize(15).copyOption(CopyOptions.LocalDevice)
      if (this.request?.pending && this.request?.actionable && !this.sent) {
        ForEach(this.request?.options ?? [], (option: ApprovalOption) => {
          if (option.warning) Text(option.warning).fontSize(14).copyOption(CopyOptions.LocalDevice)
          Button(option.label).constraintSize({ minHeight: 44 }).width('100%').enabled(this.canRespond && !this.busy)
            .buttonStyle(option.decision === 'accept' ? ButtonStyleMode.EMPHASIZED : ButtonStyleMode.NORMAL)
            .onClick((): void => { void this.answer(option.decision); })
        }, (option: ApprovalOption): string => option.decision)
      } else {
        Text(this.sent && this.request?.pending ? this.i18n.text('Response sent') : this.request?.pending ? this.i18n.text('No longer actionable') :
          this.request?.status === 'decline' ? this.i18n.text('Rejected') : this.request?.status?.startsWith('accept') ? this.i18n.text('Allowed') : this.request?.status ?? '')
          .fontSize(14).fontColor($r('sys.color.font_secondary'))
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12).borderRadius(12)
      .backgroundColor($r('sys.color.comp_background_secondary'))
  }
}
