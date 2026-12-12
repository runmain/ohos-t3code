import { bundleManager } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { DeveloperAckMessage, EnvironmentRow } from '../../bridge/BridgeMessages';
import { RuntimeBridge, RuntimeState } from '../../bridge/RuntimeBridge';
import { LocalizationManager } from '../../wiring/LocalizationManager';
import { ThemeManager, ThemeMode, ThemeTokens } from '../../wiring/ThemeManager';

type SettingsPanel = 'appearance' | 'language' | 'cloud' | 'about';
interface LanguageChoice { locale: string; label: string }
const LANGUAGES: LanguageChoice[] = [
  { locale: '', label: 'System' }, { locale: 'en', label: 'English' }, { locale: 'zh-CN', label: '简体中文' },
  { locale: 'de', label: 'Deutsch' }, { locale: 'es', label: 'Español' }, { locale: 'fr', label: 'Français' },
  { locale: 'ja', label: '日本語' }, { locale: 'ko', label: '한국어' }, { locale: 'pl', label: 'Polski' },
  { locale: 'pt-BR', label: 'Português (Brasil)' }, { locale: 'ru', label: 'Русский' }, { locale: 'sv', label: 'Svenska' }
];

@ComponentV2
export struct SettingsPage {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param state: RuntimeState = new RuntimeState();
  @Param theme: ThemeManager | undefined = undefined;
  @Param environments: () => void = () => {};
  @Param diagnostics: () => void = () => {};
  @Local feedback: string = '';
  @Local labsRevision: number = 0;
  @Local panel: SettingsPanel = 'appearance';
  @Local showPanel: boolean = false;
  @Local license: string = '';
  @Local busy: boolean = false;
  @Local version: string = '';
  @Local clerkKey: string = '';
  @Local relayUrl: string = '';
  @Local clerkTemplate: string = 't3-relay';
  private visible: boolean = false;

  aboutToAppear(): void {
    this.visible = true;
    const config = this.bridge?.getCloudConfig();
    this.clerkKey = config?.clerkPublishableKey ?? '';
    this.relayUrl = config?.relayUrl ?? '';
    this.clerkTemplate = config?.clerkTemplate ?? 't3-relay';
    try { this.version = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT).versionName; }
    catch (error) { this.version = this.i18n.text('Unknown'); }
    try {
      const bytes = this.bridge?.getContext()?.resourceManager.getRawFileContentSync('LICENSE');
      if (bytes !== undefined) this.license = util.TextDecoder.create('utf-8').decodeToString(bytes);
    } catch (error) { this.feedback = this.i18n.text('Could not load the license.'); }
  }
  aboutToDisappear(): void { this.visible = false; }

  @Computed
  get themeLabel(): string {
    return this.theme?.mode === 'dark' ? this.i18n.text('Dark') :
      this.theme?.mode === 'light' ? this.i18n.text('Light') : this.i18n.text('System');
  }

  @Computed
  get languageLabel(): string {
    const choice = LANGUAGES.find((value: LanguageChoice): boolean => value.locale === this.i18n.language);
    return choice === undefined || choice.locale === '' ? this.i18n.text('System') : choice.label;
  }

  @Computed
  get panelTitle(): string {
    if (this.panel === 'appearance') return this.i18n.text('Appearance');
    if (this.panel === 'language') return this.i18n.text('Language');
    if (this.panel === 'cloud') return this.i18n.text('Cloud settings');
    return this.i18n.text('About and license');
  }

  private openPanel(panel: SettingsPanel): void {
    this.feedback = '';
    this.panel = panel;
    this.showPanel = true;
  }

  private async saveCloud(): Promise<void> {
    const bridge = this.bridge;
    if (this.busy || bridge === undefined) return;
    this.busy = true;
    this.feedback = '';
    try {
      if (this.clerkKey !== '' && (!/^pk_(test|live)_[A-Za-z0-9+/=_-]+$/.test(this.clerkKey.trim()) ||
        !/^https:\/\/[^/?#@]+\/?$/.test(this.relayUrl.trim()) || !/^[\w-]{1,128}$/.test(this.clerkTemplate))) {
        throw new Error('Invalid public tenant settings');
      }
      await bridge.configureCloud({ clerkPublishableKey: this.clerkKey, relayUrl: this.relayUrl, clerkTemplate: this.clerkTemplate });
      if (this.visible) this.feedback = this.i18n.text('Cloud settings saved. Sign in again.');
    } catch (error) { if (this.visible) this.feedback = this.i18n.text('Check the public tenant settings.'); }
    finally { if (this.visible) this.busy = false; }
  }

  private async selectTheme(mode: ThemeMode): Promise<void> {
    if (this.busy || this.theme === undefined) return;
    this.busy = true;
    this.feedback = '';
    try {
      await this.theme.setMode(mode);
      if (this.visible) this.showPanel = false;
    } catch (error) { if (this.visible) this.feedback = this.i18n.text('Could not save the theme preference.'); }
    finally { if (this.visible) this.busy = false; }
  }

  private async selectLanguage(locale: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.feedback = '';
    try {
      await this.i18n.setLanguage(locale);
      if (this.visible) this.showPanel = false;
    } catch (error) { if (this.visible) this.feedback = this.i18n.text('Could not save the language preference.'); }
    finally { if (this.visible) this.busy = false; }
  }

  private writable(id: string): boolean {
    return this.state.home.threadGroupsSupported?.[id] === true && this.state.home.canWriteSettings?.[id] === true &&
      this.state.environments.some((environment: EnvironmentRow): boolean => environment.id === id && environment.phase === 'connected');
  }

  private labsKey(environment: EnvironmentRow): string {
    return JSON.stringify([environment.id, environment.label, environment.phase, this.labsRevision,
      this.state.home.threadGroupsEnabled?.[environment.id], this.state.home.canWriteSettings?.[environment.id]]);
  }

  private async setGroupsEnabled(id: string, enabled: boolean): Promise<void> {
    if (!this.visible || !this.bridge || this.busy || !this.writable(id) ||
      enabled === (this.state.home.threadGroupsEnabled?.[id] === true)) return;
    this.busy = true;
    this.feedback = '';
    try {
      await this.bridge.developer<DeveloperAckMessage>({ kind: 'set-thread-groups-enabled', environmentId: id,
        input: { threadGroupsEnabled: enabled } });
    } catch (error) {
      if (this.visible) {
        this.labsRevision++;
        this.feedback = this.i18n.text('Could not complete the action. Check your connection and access.');
      }
    } finally { if (this.visible) this.busy = false; }
  }

  @Builder labs() {
    Column({ space: 8 }) {
      this.sectionTitle((): string => this.i18n.text('Labs'))
      Column({ space: 8 }) {
        Text(this.i18n.text('Thread groups')).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.tokens.TextPrimary)
        Text(this.i18n.text('Labs features are not stable')).fontSize(13).fontColor(this.tokens.Warning)
        Text(this.i18n.text('Threads in a group list together, also across projects and machines.')).fontSize(13).fontColor(this.tokens.TextSecondary)
        Text(this.i18n.text('Long-press a thread to group it. Subagents stay separate.')).fontSize(13).fontColor(this.tokens.TextSecondary)
        ForEach(this.state.environments, (environment: EnvironmentRow) => {
          Row({ space: 12 }) {
            Text(environment.label).layoutWeight(1).fontSize(15).fontColor(this.tokens.TextPrimary)
            Toggle({ type: ToggleType.Switch, isOn: this.state.home.threadGroupsEnabled?.[environment.id] === true })
              .accessibilityText(this.i18n.text('Thread groups') + ' · ' + environment.label)
              .enabled(!this.busy && this.writable(environment.id))
              .onChange((value: boolean): void => { void this.setGroupsEnabled(environment.id, value); })
          }.width('100%').constraintSize({ minHeight: 48 })
        }, (environment: EnvironmentRow): string => this.labsKey(environment))
      }.width('100%').padding(16).alignItems(HorizontalAlign.Start).backgroundColor(this.tokens.Surface).borderRadius(16)
        .border({ width: 1, color: this.tokens.Border })
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder sectionTitle(label: () => string) {
    Text(label()).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.tokens.TextSecondary)
      .padding({ left: 16 }).width('100%')
  }

  @Builder settingRow(icon: Resource, label: () => string, value: () => string, action: () => void) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        SymbolGlyph(icon).fontSize(21).fontColor([this.tokens.TextPrimary]).width(24).accessibilityLevel('no')
        Text(label()).fontSize(16).fontColor(this.tokens.TextPrimary).layoutWeight(1)
        if (value() !== '') {
          Text(value()).fontSize(14).fontColor(this.tokens.TextSecondary).textAlign(TextAlign.End)
            .constraintSize({ maxWidth: '45%' })
        }
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.tokens.TextSecondary])
          .width(14).accessibilityLevel('no')
      }.width('100%').constraintSize({ minHeight: 56 }).padding({ left: 16, right: 16, top: 12, bottom: 12 })
    }.width('100%').padding(0).borderRadius(0).buttonStyle(ButtonStyleMode.TEXTUAL)
      .backgroundColor(this.tokens.Surface).enabled(!this.busy)
      .accessibilityGroup(true).accessibilityText(value() === '' ? label() : `${label()}: ${value()}`).onClick(action)
  }

  @Builder rowDivider() { Divider().color(this.tokens.Border).margin({ left: 52 }).width('calc(100% - 52vp)') }

  @Builder choiceRow(label: string, selected: boolean, action: () => void) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        Text(label).fontSize(16).fontColor(this.tokens.TextPrimary).layoutWeight(1)
        if (selected) {
          SymbolGlyph($r('sys.symbol.checkmark')).fontSize(20).fontColor([this.tokens.Primary])
            .width(24).accessibilityLevel('no')
        }
      }.width('100%').constraintSize({ minHeight: 56 }).padding({ left: 16, right: 16, top: 12, bottom: 12 })
    }.width('100%').padding(0).borderRadius(10).buttonStyle(ButtonStyleMode.TEXTUAL)
      .backgroundColor(selected ? this.tokens.Background : this.tokens.Surface).enabled(!this.busy)
      .accessibilityGroup(true).accessibilityText(label).accessibilitySelected(selected).onClick(action)
  }

  @Builder appearanceContent() {
    Column({ space: 4 }) {
      this.choiceRow(this.i18n.text('System'), (this.theme?.mode ?? 'system') === 'system',
        (): void => { void this.selectTheme('system'); })
      this.choiceRow(this.i18n.text('Light'), this.theme?.mode === 'light',
        (): void => { void this.selectTheme('light'); })
      this.choiceRow(this.i18n.text('Dark'), this.theme?.mode === 'dark',
        (): void => { void this.selectTheme('dark'); })
    }.width('100%')
  }

  @Builder languageContent() {
    Column({ space: 4 }) {
      ForEach(LANGUAGES, (choice: LanguageChoice) => {
        this.choiceRow(choice.locale === '' ? this.i18n.text('System') : choice.label, choice.locale === this.i18n.language,
          (): void => { void this.selectLanguage(choice.locale); })
      }, (choice: LanguageChoice): string => choice.locale)
    }.width('100%')
  }

  @Builder cloudContent() {
    Column({ space: 16 }) {
      Text(this.i18n.text('Use a test tenant for integration. Confirm brand authorization before production use.'))
        .fontSize(14).fontColor(this.tokens.TextSecondary)
      Column({ space: 8 }) {
        Text(this.i18n.text('Clerk publishable key')).fontSize(14).fontColor(this.tokens.TextSecondary)
        TextInput({ text: this.clerkKey, placeholder: 'pk_test_…' }).maxLength(1024).constraintSize({ minHeight: 48 })
          .fontSize(16).fontColor(this.tokens.TextPrimary).backgroundColor(this.tokens.Background).borderRadius(10)
          .accessibilityText(this.i18n.text('Clerk publishable key')).enabled(!this.busy)
          .onChange((value: string): void => { this.clerkKey = value; })
      }.width('100%').alignItems(HorizontalAlign.Start)
      Column({ space: 8 }) {
        Text(this.i18n.text('Relay URL')).fontSize(14).fontColor(this.tokens.TextSecondary)
        TextInput({ text: this.relayUrl, placeholder: 'https://…' }).type(InputType.URL).maxLength(2048)
          .constraintSize({ minHeight: 48 }).fontSize(16).fontColor(this.tokens.TextPrimary)
          .backgroundColor(this.tokens.Background).borderRadius(10).accessibilityText(this.i18n.text('Relay URL'))
          .enabled(!this.busy).onChange((value: string): void => { this.relayUrl = value; })
      }.width('100%').alignItems(HorizontalAlign.Start)
      Column({ space: 8 }) {
        Text(this.i18n.text('Clerk token template')).fontSize(14).fontColor(this.tokens.TextSecondary)
        TextInput({ text: this.clerkTemplate }).maxLength(128).constraintSize({ minHeight: 48 })
          .fontSize(16).fontColor(this.tokens.TextPrimary).backgroundColor(this.tokens.Background).borderRadius(10)
          .accessibilityText(this.i18n.text('Clerk token template')).enabled(!this.busy)
          .onChange((value: string): void => { this.clerkTemplate = value; })
      }.width('100%').alignItems(HorizontalAlign.Start)
      Button(this.i18n.text('Save cloud settings')).constraintSize({ minHeight: 48 }).width('100%')
        .buttonStyle(ButtonStyleMode.EMPHASIZED).fontSize(16).enabled(!this.busy && this.bridge !== undefined)
        .onClick((): void => { void this.saveCloud(); })
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder aboutContent() {
    Column({ space: 16 }) {
      Text(`Agent Harbor · ${this.version}`).fontSize(22).fontWeight(FontWeight.Bold).fontColor(this.tokens.TextPrimary)
      Text(this.i18n.text('Unofficial HarmonyOS client based on T3 Code. Not affiliated with or endorsed by T3 Tools, Inc.'))
        .fontSize(14).fontColor(this.tokens.TextSecondary)
      Text(this.i18n.text('MIT-licensed source code. T3 trademarks and branding remain the property of their owners.'))
        .fontSize(14).fontColor(this.tokens.TextSecondary)
      Divider().color(this.tokens.Border)
      Text(this.i18n.text('Open source license')).fontSize(18).fontWeight(FontWeight.Medium).fontColor(this.tokens.TextPrimary)
      Text(this.license).fontSize(14).fontColor(this.tokens.TextPrimary).copyOption(CopyOptions.InApp)
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder settingsSheet() {
    Column() {
      Row({ space: 12 }) {
        Text(this.panelTitle).fontSize(22).fontWeight(FontWeight.Bold).fontColor(this.tokens.TextPrimary).layoutWeight(1)
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(18).fontColor([this.tokens.TextSecondary])
        }.width(44).height(44).buttonStyle(ButtonStyleMode.TEXTUAL).enabled(!this.busy)
          .accessibilityText(this.i18n.text('Close')).onClick((): void => { this.showPanel = false; })
      }.width('100%').constraintSize({ maxWidth: 680 }).padding({ left: 20, right: 12, top: 12, bottom: 8 })
      Scroll() {
        Column() {
          Column({ space: 16 }) {
            if (this.panel === 'appearance') this.appearanceContent()
            else if (this.panel === 'language') this.languageContent()
            else if (this.panel === 'cloud') this.cloudContent()
            else this.aboutContent()
            if (this.feedback !== '') Text(this.feedback).fontSize(14).fontColor(this.tokens.TextSecondary).width('100%')
          }.width('100%').constraintSize({ maxWidth: 680 }).padding({ left: 20, right: 20, top: 8, bottom: 24 })
            .alignItems(HorizontalAlign.Start)
        }.width('100%').constraintSize({ minHeight: '100%' }).alignItems(HorizontalAlign.Center)
      }.width('100%').layoutWeight(1).scrollBar(BarState.Auto)
    }.width('100%').height('100%').alignItems(HorizontalAlign.Center).backgroundColor(this.tokens.Surface)
  }

  build() {
    Scroll() {
      Column() {
        Column({ space: 20 }) {
          Column({ space: 8 }) {
            this.sectionTitle((): string => this.i18n.text('Preferences'))
            Column() {
              this.settingRow($r('sys.symbol.paintpalette'), (): string => this.i18n.text('Appearance'), (): string => this.themeLabel,
                (): void => this.openPanel('appearance'))
              this.rowDivider()
              this.settingRow($r('sys.symbol.translate'), (): string => this.i18n.text('Language'), (): string => this.languageLabel,
                (): void => this.openPanel('language'))
            }.width('100%').backgroundColor(this.tokens.Surface).borderRadius(16)
              .border({ width: 1, color: this.tokens.Border }).clip(true)
          }.width('100%').alignItems(HorizontalAlign.Start)
          Column({ space: 8 }) {
            this.sectionTitle((): string => this.i18n.text('Connections'))
            Column() {
              this.settingRow($r('sys.symbol.desktop'), (): string => this.i18n.text('Environments'), (): string => String(this.state.environments.length),
                (): void => this.environments())
            }.width('100%').backgroundColor(this.tokens.Surface).borderRadius(16)
              .border({ width: 1, color: this.tokens.Border }).clip(true)
          }.width('100%').alignItems(HorizontalAlign.Start)
          if (this.state.environments.length > 0) this.labs()
          Column({ space: 8 }) {
            this.sectionTitle((): string => this.i18n.text('Support'))
            Column() {
              this.settingRow($r('sys.symbol.waveform'), (): string => this.i18n.text('Connection diagnostics'), (): string => '',
                (): void => this.diagnostics())
              this.rowDivider()
              this.settingRow($r('sys.symbol.info_circle'), (): string => this.i18n.text('About and license'), (): string => '',
                (): void => this.openPanel('about'))
            }.width('100%').backgroundColor(this.tokens.Surface).borderRadius(16)
              .border({ width: 1, color: this.tokens.Border }).clip(true)
          }.width('100%').alignItems(HorizontalAlign.Start)
          Column({ space: 8 }) {
            this.sectionTitle((): string => this.i18n.text('Advanced'))
            Column() {
              this.settingRow($r('sys.symbol.cloud'), (): string => this.i18n.text('Cloud settings'), (): string => this.i18n.text('Test tenant'),
                (): void => this.openPanel('cloud'))
            }.width('100%').backgroundColor(this.tokens.Surface).borderRadius(16)
              .border({ width: 1, color: this.tokens.Border }).clip(true)
          }.width('100%').alignItems(HorizontalAlign.Start)
          Text(`Agent Harbor · ${this.version}`).fontSize(12).fontColor(this.tokens.TextSecondary).width('100%').textAlign(TextAlign.Center)
          if (this.feedback !== '' && !this.showPanel) Text(this.feedback).fontSize(14).fontColor(this.tokens.TextSecondary)
        }.width('100%').constraintSize({ maxWidth: 680 }).padding({ left: 16, right: 16, top: 20, bottom: 48 })
          .alignItems(HorizontalAlign.Start)
      }.width('100%').alignItems(HorizontalAlign.Center)
    }.width('100%').height('100%').backgroundColor(this.tokens.Background).scrollBar(BarState.Auto)
      .bindSheet($$this.showPanel, this.settingsSheet(), {
        height: this.panel === 'appearance' ? 272 : SheetSize.LARGE,
        backgroundColor: this.tokens.Surface, showClose: false, dragBar: false,
        mode: SheetMode.EMBEDDED, keyboardAvoidMode: SheetKeyboardAvoidMode.NONE,
        shouldDismiss: (action: SheetDismiss): void => { if (!this.busy) action.dismiss(); }
      })
  }
}
