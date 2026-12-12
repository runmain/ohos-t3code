import { LocalizationManager } from '../../../wiring/LocalizationManager';
import { ActionRequest, HandoffProject, HandoffTarget } from '../../../bridge/ChatMessages';

@ComponentV2
export struct HandoffCard {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param request: ActionRequest | undefined = undefined;
  @Param canRespond: boolean = false;
  @Param load: () => Promise<HandoffTarget[]> = async () => [];
  @Param respond: (decline: boolean, destination: string, project: string, address: string, code: string) => Promise<boolean> = async () => false;
  @Local options: HandoffTarget[] = [];
  @Local selection: HandoffTarget | undefined = undefined;
  @Local project: string = '';
  @Local address: string = '';
  @Local code: string = '';
  @Local busy: boolean = false;
  @Local sent: boolean = false;
  @Local expanded: boolean = false;

  aboutToDisappear(): void { this.code = ''; }

  private choose(target: HandoffTarget): void {
    this.selection = target;
    this.project = target.id === this.request?.destinationId && this.request?.projectId ? this.request.projectId : target.projectId;
  }

  private async expand(): Promise<void> {
    if (this.busy || !this.canRespond) return;
    this.busy = true;
    try {
      this.options = await this.load();
      const target = this.options.find((option: HandoffTarget): boolean => option.id === this.request?.destinationId);
      if (target !== undefined && target.reason === '') this.choose(target);
      this.expanded = true;
    } finally { this.busy = false; }
  }

  private async apply(decline: boolean): Promise<void> {
    if (this.busy || this.sent || !this.canRespond) return;
    this.busy = true;
    try {
      this.sent = await this.respond(decline, this.selection?.id ?? '', this.project, this.address, this.code);
      if (this.sent) this.code = '';
    } finally { this.busy = false; }
  }

  private canConfirm(): boolean {
    return this.selection !== undefined ? this.selection.projects.length === 0 || this.project !== '' :
      this.request?.kind === 'link' && this.address.trim() !== '' && this.code.trim() !== '';
  }

  build() {
    Column({ space: 8 }) {
      Text(this.request?.title ?? this.i18n.text('Environment request')).fontSize(17).fontWeight(FontWeight.Bold)
        .copyOption(CopyOptions.LocalDevice)
      if (this.request?.detail) Text(this.request.detail).fontSize(15).wordBreak(WordBreak.BREAK_WORD)
        .copyOption(CopyOptions.LocalDevice)
      if (this.request?.pending && !this.sent) {
        if (this.expanded) {
          if (this.options.length === 0 && this.request?.kind !== 'link') Text(this.i18n.text('No linked destinations are available.'))
            .fontSize(14).copyOption(CopyOptions.LocalDevice)
          ForEach(this.options, (target: HandoffTarget) => {
            Button(`${target.label}${this.selection?.id === target.id ? this.i18n.text(' · Selected') : ''}`).constraintSize({ minHeight: 44 })
              .enabled(this.canRespond && !this.busy && target.reason === '').buttonStyle(ButtonStyleMode.NORMAL)
              .onClick((): void => this.choose(target))
            if (target.reason) Text(target.reason).fontSize(13).copyOption(CopyOptions.LocalDevice)
          }, (target: HandoffTarget): string => target.id)
          ForEach(this.selection?.projects ?? [], (project: HandoffProject) => {
            Button(`${project.title}${project.id === this.project ? this.i18n.text(' · Selected') : ''}`).constraintSize({ minHeight: 44 })
              .enabled(this.canRespond && !this.busy).buttonStyle(ButtonStyleMode.TEXTUAL).onClick((): void => { this.project = project.id; })
          }, (project: HandoffProject): string => project.id)
          if (this.request?.kind === 'link') {
            if (this.selection !== undefined) {
              Button(this.i18n.text('Use another address')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
                .enabled(!this.busy).onClick((): void => { this.selection = undefined; })
            } else {
              TextInput({ placeholder: this.i18n.text('Server origin (https://…)'), text: this.address }).accessibilityText(this.i18n.text('Server origin'))
                .constraintSize({ minHeight: 44 }).onChange((text: string): void => { this.address = text; })
              TextInput({ placeholder: this.i18n.text('Pairing code'), text: this.code }).type(InputType.Password).accessibilityText(this.i18n.text('Pairing code'))
                .constraintSize({ minHeight: 44 }).onChange((text: string): void => { this.code = text; })
              Text(this.i18n.text('New links require approval for sensitive actions.')).fontSize(13)
                .fontColor($r('sys.color.font_secondary')).copyOption(CopyOptions.LocalDevice)
            }
          }
          Button(this.request?.kind === 'link' ? this.i18n.text('Link environment') : this.i18n.text('Move thread')).constraintSize({ minHeight: 44 })
            .enabled(this.canRespond && !this.busy && this.canConfirm()).onClick((): void => { void this.apply(false); })
        } else {
          Button(this.busy ? this.i18n.text('Loading…') : this.i18n.text('Choose destination')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.NORMAL)
            .enabled(this.canRespond && !this.busy).onClick((): void => { void this.expand(); })
        }
        Button(this.i18n.text('Decline')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL).enabled(this.canRespond && !this.busy)
          .onClick((): void => { void this.apply(true); })
      } else {
        Text(this.sent && this.request?.pending ? this.i18n.text('Response sent') : this.request?.status ?? '').fontSize(14)
          .fontColor($r('sys.color.font_secondary'))
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12).borderRadius(12)
      .backgroundColor($r('sys.color.comp_background_secondary'))
  }
}
