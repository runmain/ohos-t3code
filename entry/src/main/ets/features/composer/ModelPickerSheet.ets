import { LocalizationManager } from '../../wiring/LocalizationManager';
import { ModelChoice, ModelOptionChoice, ModelOptionSelection, ReasoningOption } from '../../bridge/ChatMessages';
import { ThemeTokens } from '../../wiring/ThemeManager';
import { LengthMetrics } from '@kit.ArkUI';

export function effortLabel(choice: ModelOptionChoice, i18n: LocalizationManager): string {
  switch (choice.id.toLowerCase()) {
    case 'off': return i18n.text('Off');
    case 'auto': return i18n.text('Auto');
    case 'ultrathink': return i18n.text('Ultrathink');
    case 'none': return i18n.text('None');
    case 'minimal': return i18n.text('Minimal');
    case 'low': return i18n.text('Low');
    case 'medium': return i18n.text('Medium');
    case 'high': return i18n.text('High');
    case 'xhigh': return i18n.text('Extra high');
    case 'persistent': return i18n.text('Persistent');
    case 'max': return i18n.text('Maximum');
    default: return i18n.text(choice.label || choice.id);
  }
}

export function modelChipLabel(model: ModelChoice, selected: ModelOptionSelection[], i18n: LocalizationManager): string {
  const efforts: string[] = [];
  for (const option of model.reasoning ?? []) {
    const value = selected.find((entry: ModelOptionSelection): boolean => entry.id === option.id)?.value ??
      option.currentValue ?? option.options.find((choice: ModelOptionChoice): boolean => choice.isDefault === true)?.id;
    if (option.type === 'boolean') {
      if (typeof value === 'boolean') efforts.push(value ? i18n.text('Thinking') : i18n.text('Off'));
      continue;
    }
    const choice = option.options.find((candidate: ModelOptionChoice): boolean => candidate.id === value);
    if (choice) efforts.push(effortLabel(choice, i18n));
  }
  return model.label + (efforts.length ? ' · ' + efforts.join(', ') : '');
}

interface ProviderModels { id: string; title: string; choices: ModelChoice[] }

@ComponentV2
export struct ModelPickerSheet {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Param models: ModelChoice[] = [];
  @Param selectedInstance: string = '';
  @Param selectedModel: string = '';
  @Param selectedOptions: ModelOptionSelection[] = [];
  @Param choose: (model: ModelChoice) => void = () => {};
  @Param close: () => void = () => {};
  @Local query: string = '';
  @Local draft: ModelChoice | undefined = undefined;
  @Local options: ModelOptionSelection[] = [];

  aboutToAppear(): void {
    this.draft = this.models.find((model: ModelChoice): boolean => model.instanceId === this.selectedInstance && model.slug === this.selectedModel);
    this.options = [...this.selectedOptions];
  }

  private select(model: ModelChoice): void {
    this.draft = model;
    this.options = model.instanceId === this.selectedInstance && model.slug === this.selectedModel ? [...this.selectedOptions] : [];
  }

  private selectedIndex(): number {
    let index = 0;
    for (const group of this.groups()) {
      index++;
      const found = group.choices.findIndex((model: ModelChoice): boolean => model.instanceId === this.selectedInstance && model.slug === this.selectedModel);
      if (found >= 0) return index + found;
      index += group.choices.length;
    }
    return 0;
  }

  private unchanged(): boolean {
    if (!this.draft || this.draft.instanceId !== this.selectedInstance || this.draft.slug !== this.selectedModel) return false;
    const current = [...this.selectedOptions].sort((a, b) => a.id.localeCompare(b.id));
    const next = [...this.options].sort((a, b) => a.id.localeCompare(b.id));
    return current.length === next.length && current.every((value, index) => value.id === next[index].id && value.value === next[index].value);
  }

  private value(option: ReasoningOption): string | boolean {
    return this.options.find((selection: ModelOptionSelection): boolean => selection.id === option.id)?.value ?? '';
  }

  private setOption(option: ReasoningOption, value?: string | boolean): void {
    const next = this.options.filter((selected: ModelOptionSelection): boolean => selected.id !== option.id);
    if (value !== undefined) next.push({ id: option.id, value });
    this.options = next;
  }

  private groups(): ProviderModels[] {
    const term = this.query.trim().toLowerCase();
    const groups = new Map<string, ProviderModels>();
    this.models.filter((model: ModelChoice): boolean => (model.label + ' ' + model.slug + ' ' + model.provider).toLowerCase().includes(term))
      .forEach((model: ModelChoice): void => {
        let group = groups.get(model.instanceId);
        if (group === undefined) { group = { id: model.instanceId, title: model.provider, choices: [] }; groups.set(model.instanceId, group); }
        group.choices.push(model);
      });
    return Array.from(groups.values());
  }

  build() {
    Column({ space: 12 }) {
      Row() {
        Text(this.i18n.text('Choose a model')).fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.tokens.TextPrimary).layoutWeight(1)
        Button(this.i18n.text('Cancel')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL).onClick((): void => this.close())
      }.width('100%')
      TextInput({ placeholder: this.i18n.text('Search models'), text: this.query }).accessibilityText(this.i18n.text('Search models'))
        .constraintSize({ minHeight: 44 }).onChange((text: string): void => { this.query = text; })
      List({ space: 4, initialIndex: this.selectedIndex() }) {
        if (this.groups().length === 0) {
          ListItem() { Text(this.query ? this.i18n.text('No matching models') : this.i18n.text('No models available for this environment')).padding(8) }
        }
        ForEach(this.groups(), (group: ProviderModels) => {
          ListItem() { Text(group.title).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.tokens.TextSecondary).padding({ top: 12, bottom: 4 }) }
          ForEach(group.choices, (model: ModelChoice) => {
            ListItem() {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 12 }) {
                  Column({ space: 4 }) {
                    Text(model.label).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.tokens.TextPrimary).maxLines(2)
                    if (model.traits.length > 0) Text(model.traits.map((trait: string): string => this.i18n.text(trait)).join(' · ')).fontSize(12).fontColor(this.tokens.TextSecondary)
                  }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                  if (this.draft?.instanceId === model.instanceId && this.draft?.slug === model.slug) Text('✓').fontSize(18).fontColor(this.tokens.Primary)
                }.width('100%').padding(12)
              }.width('100%').constraintSize({ minHeight: 52 }).buttonStyle(ButtonStyleMode.TEXTUAL)
                .backgroundColor(this.draft?.instanceId === model.instanceId && this.draft?.slug === model.slug ? this.tokens.Card : Color.Transparent)
                .onClick((): void => this.select(model))
            }
          }, (model: ModelChoice) => model.instanceId + ':' + model.slug)
        }, (group: ProviderModels) => group.id)
      }.layoutWeight(1).width('100%')
      if ((this.draft?.reasoning?.length ?? 0) > 0) {
        Divider().color(this.tokens.Border)
        ForEach(this.draft?.reasoning ?? [], (option: ReasoningOption) => {
          Text(option.label.trim() ? this.i18n.text(option.label.trim()) : this.i18n.text('Reasoning effort')).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.tokens.TextPrimary)
          Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
              Button(this.i18n.text('Default')).constraintSize({ minHeight: 44, minWidth: 64 })
                .buttonStyle(this.value(option) === '' ? ButtonStyleMode.EMPHASIZED : ButtonStyleMode.NORMAL)
                .accessibilitySelected(this.value(option) === '')
                .onClick((): void => this.setOption(option))
              if (option.type === 'boolean') {
                Button(this.i18n.text('Thinking')).constraintSize({ minHeight: 44, minWidth: 64 })
                  .accessibilitySelected(this.value(option) === true)
                  .buttonStyle(this.value(option) === true ? ButtonStyleMode.EMPHASIZED : ButtonStyleMode.NORMAL)
                  .onClick((): void => this.setOption(option, true))
                Button(this.i18n.text('Off')).constraintSize({ minHeight: 44, minWidth: 64 })
                  .accessibilitySelected(this.value(option) === false)
                  .buttonStyle(this.value(option) === false ? ButtonStyleMode.EMPHASIZED : ButtonStyleMode.NORMAL)
                  .onClick((): void => this.setOption(option, false))
              }
              ForEach(option.options, (choice: ModelOptionChoice) => {
                Button(effortLabel(choice, this.i18n)).constraintSize({ minHeight: 44, minWidth: 64 })
                  .accessibilitySelected(this.value(option) === choice.id)
                  .buttonStyle(this.value(option) === choice.id ? ButtonStyleMode.EMPHASIZED : ButtonStyleMode.NORMAL)
                  .onClick((): void => this.setOption(option, choice.id))
              }, (choice: ModelOptionChoice) => choice.id)
          }.width('100%')
        }, (option: ReasoningOption) => JSON.stringify([this.draft?.instanceId, this.draft?.slug, option.type, option.id, option.label, option.options]))
      }
      Button(this.i18n.text('Apply model')).width('100%').constraintSize({ minHeight: 48 }).enabled(this.draft !== undefined && !this.unchanged())
        .onClick((): void => { if (this.draft !== undefined) this.choose({ provider: this.draft.provider, instanceId: this.draft.instanceId, slug: this.draft.slug,
          label: this.draft.label, traits: this.draft.traits, reasoning: this.draft.reasoning, selection: [...this.options] }); })
    }.width('100%').height('100%').padding(20).alignItems(HorizontalAlign.Start)
  }
}
