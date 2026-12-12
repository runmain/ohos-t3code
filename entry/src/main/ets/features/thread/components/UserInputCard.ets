import { LocalizationManager } from '../../../wiring/LocalizationManager';
import { ActionRequest, AnswerValue, InputQuestion, QuestionOption, ResolvedAnswer } from '../../../bridge/ChatMessages';

@ComponentV2
export struct UserInputCard {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param request: ActionRequest | undefined = undefined;
  @Param canRespond: boolean = false;
  @Param respond: (answers: AnswerValue[], dismiss: boolean) => Promise<boolean> = async () => false;
  @Local answers: AnswerValue[] = [];
  @Local busy: boolean = false;
  @Local sent: boolean = false;

  aboutToAppear(): void {
    this.answers = (this.request?.questions ?? []).map((q: InputQuestion): AnswerValue => ({
      id: q.id, multiple: q.multiple, values: q.initial !== '' ? [q.initial] : [],
    }));
  }

  private choices(id: string): string[] {
    return this.answers.find((answer: AnswerValue): boolean => answer.id === id)?.values ?? [];
  }

  private apply(q: InputQuestion, values: string[]): void {
    this.answers = [...this.answers.filter((answer: AnswerValue): boolean => answer.id !== q.id),
      { id: q.id, multiple: q.multiple, values: values }];
  }

  private select(q: InputQuestion, value: string): void {
    const values = this.choices(q.id);
    this.apply(q, values.includes(value) ? values.filter((entry: string): boolean => entry !== value) :
      q.multiple ? [...values.filter((entry: string): boolean => q.options.some((option: QuestionOption): boolean => option.value === entry)), value] : [value]);
  }

  private custom(q: InputQuestion): string {
    return this.choices(q.id).find((value: string): boolean => !q.options.some((option: QuestionOption): boolean => option.value === value)) ?? '';
  }

  private answerRows(): ResolvedAnswer[] {
    return this.request?.status === 'resolved' && !this.request.pending ? this.request.resolvedAnswers ?? [] : [];
  }

  private valid(): boolean {
    return (this.request?.questions ?? []).every((q: InputQuestion): boolean => {
      const length = this.choices(q.id).filter((value: string): boolean => value.trim() !== '').length;
      return (!q.required && length === 0) || length >= q.minimum;
    });
  }

  private async submit(dismiss: boolean): Promise<void> {
    if (this.busy || this.sent || !this.canRespond || (!dismiss && !this.valid())) return;
    this.busy = true;
    try { this.sent = await this.respond(this.answers, dismiss); } finally { this.busy = false; }
  }

  @Builder question(q: InputQuestion) {
    Column({ space: 6 }) {
      Text(q.header).fontSize(14).fontWeight(FontWeight.Medium).copyOption(CopyOptions.LocalDevice)
      Text(q.question).fontSize(16).copyOption(CopyOptions.LocalDevice)
      ForEach(q.options, (option: QuestionOption) => {
        Button(`${option.label}${this.choices(q.id).includes(option.value) ? this.i18n.text(' · Selected') : ''}`)
          .constraintSize({ minHeight: 44 }).width('100%').enabled(this.canRespond && !this.busy).buttonStyle(ButtonStyleMode.NORMAL)
          .onClick((): void => this.select(q, option.value))
        if (option.description) Text(option.description).fontSize(13).fontColor($r('sys.color.font_secondary'))
          .copyOption(CopyOptions.LocalDevice)
      }, (option: QuestionOption): string => option.value)
      if (q.custom) {
        TextInput({ placeholder: q.options.length === 0 ? this.i18n.text('Your answer') : this.i18n.text('Other answer'), text: this.custom(q) })
          .accessibilityText(q.question).constraintSize({ minHeight: 44 }).enabled(this.canRespond && !this.busy)
          .onChange((value: string): void => {
            const selected = q.multiple ? this.choices(q.id).filter((entry: string): boolean =>
              q.options.some((option: QuestionOption): boolean => option.value === entry)) : [];
            this.apply(q, value !== '' ? [...selected, value] : selected);
          })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  build() {
    Column({ space: 12 }) {
      Text(this.i18n.text('Input requested')).fontSize(17).fontWeight(FontWeight.Bold)
      if (this.request?.pending && this.request?.actionable && !this.sent) {
        ForEach(this.request?.questions ?? [], (q: InputQuestion) => { this.question(q) }, (q: InputQuestion): string => q.id)
        Button(this.busy ? this.i18n.text('Submitting…') : this.i18n.text('Submit answers')).constraintSize({ minHeight: 44 }).width('100%')
          .enabled(this.canRespond && !this.busy && this.valid()).onClick((): void => { void this.submit(false); })
        if ((this.request?.options.length ?? 0) > 0) {
          Button(this.i18n.text('Dismiss')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
            .enabled(this.canRespond && !this.busy).onClick((): void => { void this.submit(true); })
        }
      } else if (this.answerRows().length > 0) {
        ForEach(this.answerRows(), (pair: ResolvedAnswer) => {
          Column({ space: 4 }) {
            Text(pair.question).fontSize(14).fontColor($r('sys.color.font_secondary')).copyOption(CopyOptions.LocalDevice)
            Text(pair.answer || this.i18n.text('No answer')).fontSize(16).padding({ left: 8 })
              .fontColor(pair.answer ? $r('sys.color.font_primary') : $r('sys.color.font_secondary'))
              .copyOption(CopyOptions.LocalDevice)
          }.width('100%').alignItems(HorizontalAlign.Start)
        }, (pair: ResolvedAnswer) => JSON.stringify([pair.id, pair.question, pair.answer]))
      } else {
        Text(this.sent && this.request?.pending ? this.i18n.text('Response sent') : this.request?.pending ? this.i18n.text('No longer actionable') : this.request?.status ?? '')
          .fontSize(14).fontColor($r('sys.color.font_secondary'))
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12).borderRadius(12)
      .backgroundColor($r('sys.color.comp_background_secondary'))
  }
}
