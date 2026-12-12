import { LocalizationManager } from '../../wiring/LocalizationManager';
import { UsageBucketMessage, UsageLimitAccountMessage, UsageLimitWindowMessage, UsageLimitsMessage, UsageSourceMessage, UsageSummaryMessage } from '../../bridge/BridgeMessages';
import { EnvironmentPicker } from '../connection/EnvironmentPicker';
import { RuntimeBridge, RuntimeState } from '../../bridge/RuntimeBridge';
import { formatUsageTokens, sortUsageBuckets, usageBucketTokens } from './usageMetadata';

function localDay(value: Date): string {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
}

@ComponentV2
export struct UsagePage {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param state: RuntimeState = new RuntimeState();
  @Param environmentId: string = '';
  @Local selectedEnvironment: string = '';
  private request: number = 0;
  @Local summary: UsageSummaryMessage | undefined = undefined;
  @Local limits: UsageLimitsMessage | undefined = undefined;
  @Local feedback: string = '';
  @Local limitsFeedback: string = '';
  @Local busy: boolean = false;
  @Local tokenTotal: number = 0;
  @Local costTotal: number = 0;
  @Local thinkingTotal: number = 0;
  @Local outputTotal: number = 0;
  @Local hiddenProviders: string[] = [];

  private providers(): string[] {
    return Array.from(new Set((this.summary?.buckets ?? []).map((bucket: UsageBucketMessage): string => bucket.provider))).sort();
  }

  private buckets(): UsageBucketMessage[] {
    return sortUsageBuckets((this.summary?.buckets ?? []).filter((bucket: UsageBucketMessage): boolean =>
      !this.hiddenProviders.includes(bucket.provider)));
  }

  private toggleProvider(provider: string): void {
    this.hiddenProviders = provider === '' ? [] : this.hiddenProviders.includes(provider) ?
      this.hiddenProviders.filter((id: string): boolean => id !== provider) : [...this.hiddenProviders, provider];
    this.recalculate();
  }

  private number(value: number): string { return value.toLocaleString(this.i18n.language || undefined); }
  private cost(value: number): string {
    return value.toLocaleString(this.i18n.language || undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  private thinking(bucket: UsageBucketMessage): number {
    return Math.min(bucket.totals.outputTokens, bucket.totals.reasoningTokens ?? 0);
  }
  private tokens(bucket: UsageBucketMessage): number {
    return usageBucketTokens(bucket);
  }
  private recalculate(): void {
    let tokens = 0;
    let cost = 0;
    let thinking = 0;
    let output = 0;
    for (const bucket of this.buckets()) {
      tokens += this.tokens(bucket);
      cost += bucket.costUsd;
      thinking += this.thinking(bucket);
      output += bucket.totals.outputTokens;
    }
    this.tokenTotal = tokens;
    this.costTotal = cost;
    this.thinkingTotal = thinking;
    this.outputTotal = output - thinking;
  }

  aboutToAppear(): void { void this.load(); }

  aboutToDisappear(): void { this.request++; this.busy = false; }

  private async switchEnvironment(id: string): Promise<void> {
    this.selectedEnvironment = id;
    this.summary = undefined;
    this.limits = undefined;
    this.hiddenProviders = [];
    this.recalculate();
    await this.load();
  }

  private async load(): Promise<void> {
    const bridge = this.bridge;
    const environmentId = this.selectedEnvironment || this.environmentId;
    if (!bridge || !environmentId) return;
    const request = ++this.request;
    this.busy = true;
    this.feedback = '';
    this.limitsFeedback = '';
    const now = new Date();
    const since = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30);
    try {
      const summary = await bridge.developer<UsageSummaryMessage>({ kind: 'usage-summary', environmentId,
        input: { sinceDay: localDay(since), untilDay: localDay(now), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          resolution: 'day', provisional: true } });
      if (request !== this.request) return;
      this.summary = summary;
      const providers = this.providers();
      this.hiddenProviders = this.hiddenProviders.filter((id: string): boolean => providers.includes(id));
      this.recalculate();
    } catch (error) {
      if (request !== this.request) return;
      this.feedback = this.i18n.text('Usage data is unavailable for this environment.');
    }
    try {
      const limits = await bridge.developer<UsageLimitsMessage>({ kind: 'usage-limits', environmentId });
      if (request === this.request) this.limits = limits;
    } catch (error) {
      if (request === this.request) this.limitsFeedback = this.i18n.text('Usage limits are unavailable.');
    } finally { if (request === this.request) this.busy = false; }
  }

  @Builder account(account: UsageLimitAccountMessage) {
    Column({ space: 8 }) {
      Text(account.label).fontSize(17).fontWeight(FontWeight.Medium)
      if (account.needsUsageAccess) Text(this.i18n.text('Allow usage access on the host to view limits.')).fontSize(13)
      if (account.unavailable) Text(this.i18n.text('Usage limits are unavailable.')).fontSize(13)
      if (account.zeroSpendCap) Text(this.i18n.text('Monthly spending is disabled.')).fontSize(13)
      ForEach(account.windows, (window: UsageLimitWindowMessage) => {
        Text(`${window.label} · ${this.number(Math.round(window.usedPercent))}%`).fontSize(14)
        Progress({ value: window.usedPercent, total: 100, type: ProgressType.Linear }).width('100%')
        if (window.resetsAt !== undefined) {
          Text(this.i18n.text('Resets: %1$s', [new Date(window.resetsAt).toLocaleString(this.i18n.language || undefined)])).fontSize(12).fontColor($r('sys.color.font_secondary'))
        }
      }, (window: UsageLimitWindowMessage): string => `${window.id}:${window.usedPercent}:${window.resetsAt ?? ''}`)
    }.padding(12).width('100%').alignItems(HorizontalAlign.Start).borderRadius(8).backgroundColor($r('sys.color.comp_background_tertiary'))
  }

  build() {
    Column() {
    Column({ space: 12 }) {
      EnvironmentPicker({ state: this.state, selected: this.selectedEnvironment || this.environmentId,
        choose: (id: string): void => { void this.switchEnvironment(id); } })
      Row({ space: 8 }) {
        Text(this.i18n.text('Window: %1$s to %2$s', [this.summary?.sinceDay ?? '—', this.summary?.untilDay ?? '—']))
          .fontSize(13).fontColor($r('sys.color.font_secondary')).layoutWeight(1).maxLines(2)
        Button(this.busy ? this.i18n.text('Refreshing…') : this.i18n.text('Refresh')).buttonStyle(ButtonStyleMode.TEXTUAL)
          .constraintSize({ minHeight: 48 }).enabled(!this.busy).onClick((): void => { void this.load(); })
      }
      if (this.feedback !== '') Text(this.feedback).fontSize(14).fontColor($r('sys.color.font_secondary'))
      if (this.summary !== undefined && this.summary.buckets.length > 0) {
        Scroll() {
          Row({ space: 8 }) {
            Button(this.i18n.text('All')).constraintSize({ minHeight: 44 }).accessibilitySelected(this.hiddenProviders.length === 0)
              .buttonStyle(this.hiddenProviders.length === 0 ? ButtonStyleMode.EMPHASIZED : ButtonStyleMode.NORMAL)
              .onClick((): void => this.toggleProvider(''))
            ForEach(this.providers(), (provider: string) => {
              Button(provider).constraintSize({ minHeight: 44 }).accessibilitySelected(!this.hiddenProviders.includes(provider))
                .buttonStyle(this.hiddenProviders.includes(provider) ? ButtonStyleMode.TEXTUAL : ButtonStyleMode.NORMAL)
                .onClick((): void => this.toggleProvider(provider))
            }, (provider: string): string => provider)
          }
        }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).align(Alignment.Start)
        Text(this.i18n.text('Tokens: %1$s · Cost: $%2$s', [formatUsageTokens(this.tokenTotal), this.cost(this.costTotal)])).fontSize(15)
        if (this.thinkingTotal > 0) {
          Text(this.i18n.text('Output: %1$s · Thinking: %2$s', [formatUsageTokens(this.outputTotal), formatUsageTokens(this.thinkingTotal)])).fontSize(13)
        }
      } else if (this.summary !== undefined) {
        Text(this.i18n.text('No usage records for this period.')).fontSize(15).fontColor($r('sys.color.font_secondary'))
      }
      Scroll() {
        Column({ space: 10 }) {
          ForEach(this.buckets(), (bucket: UsageBucketMessage) => {
            Column({ space: 4 }) {
              Text(`${bucket.day} · ${bucket.provider} · ${bucket.model}`).fontSize(14).fontWeight(FontWeight.Medium)
              Text(this.i18n.text('Tokens: %1$s · Cost: $%2$s', [formatUsageTokens(this.tokens(bucket)), this.cost(bucket.costUsd)])).fontSize(13)
              if (this.thinking(bucket) > 0) {
                Text(this.i18n.text('Output: %1$s · Thinking: %2$s', [formatUsageTokens(bucket.totals.outputTokens - this.thinking(bucket)),
                  formatUsageTokens(this.thinking(bucket))])).fontSize(13).fontColor($r('sys.color.font_secondary'))
              }
            }.width('100%').padding(12).alignItems(HorizontalAlign.Start).backgroundColor($r('sys.color.comp_background_tertiary')).borderRadius(8)
          }, (bucket: UsageBucketMessage): string => JSON.stringify([bucket.day, bucket.provider, bucket.model, bucket.totals, bucket.costUsd]))
          ForEach(this.summary?.sources ?? [], (source: UsageSourceMessage) => {
            Text(`${source.status} · ${this.i18n.plural('ohos_session_count', source.distinctSessions, '%1$s sessions')}`).fontSize(13)
          }, (source: UsageSourceMessage, index: number): string => `${index}:${source.status}:${source.distinctSessions}`)
          Text(this.i18n.text('Usage limits')).fontSize(18).fontWeight(FontWeight.Medium)
          if (this.limitsFeedback !== '') Text(this.limitsFeedback).fontSize(14)
          if (this.limits?.accounts.length === 0) Text(this.i18n.text('No usage limits are advertised by this environment.')).fontSize(14)
          ForEach(this.limits?.accounts ?? [], (account: UsageLimitAccountMessage) => { this.account(account) },
            (account: UsageLimitAccountMessage): string => `${account.id}:${account.checkedAt}`)
          ForEach(this.limits?.sourceErrors ?? [], (_message: string) => {
            Text(this.i18n.text('A usage source could not refresh.')).fontSize(13)
          }, (_message: string, index: number): string => `${index}`)
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.layoutWeight(1).width('100%')
    }.width('100%').height('100%').constraintSize({ maxWidth: 900 }).padding(16).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%')
  }
}
