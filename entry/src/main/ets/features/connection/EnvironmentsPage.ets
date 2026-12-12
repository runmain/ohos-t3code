import { ThemeTokens } from '../../wiring/ThemeManager';
import { LocalizationManager } from '../../wiring/LocalizationManager';
import { LengthMetrics } from '@kit.ArkUI';
import { EnvironmentRow, RuntimeCommand } from '../../bridge/BridgeMessages';
import { RuntimeBridge, RuntimeState } from '../../bridge/RuntimeBridge';
import { startCloudSignIn } from '../cloud/ManagedRelayService';
import { PairingDialog } from './PairingDialog';

export function phaseLabel(phase: string): string {
  switch (phase) {
    case 'connected': return 'Connected';
    case 'connecting': return 'Connecting';
    case 'backoff': return 'Reconnecting';
    case 'offline': return 'Offline';
    case 'blocked': return 'Needs attention';
    case 'disabled': return 'Paused';
    default: return 'Waiting to connect';
  }
}

@ComponentV2
export struct EnvironmentsPage {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param state: RuntimeState = new RuntimeState();
  @Param diagnostics: () => void = () => {};
  @Local showPairing: boolean = false;
  @Local initialLink: string = '';
  @Local feedback: string = '';
  @Local busy: boolean = false;
  @Local showRemoval: boolean = false;
  @Local showReset: boolean = false;
  @Local accountExpanded: boolean = false;
  @Local removeRow: EnvironmentRow | undefined = undefined;
  private visible: boolean = false;

  aboutToAppear(): void { this.visible = true; }
  aboutToDisappear(): void { this.visible = false; this.initialLink = ''; }

  private accountMode(): string {
    if (!this.state.cloudConfigured) return 'hidden';
    return this.accountExpanded || ['signed-in', 'waiting', 'signing-in'].includes(this.state.cloud) ? 'account' : 'entry';
  }

  private openPairing(): void {
    this.initialLink = this.bridge?.takePairing() ?? '';
    this.showPairing = true;
  }

  private async signIn(strategy: string): Promise<void> {
    const bridge = this.bridge;
    if (bridge === undefined || this.busy) return;
    this.busy = true;
    this.feedback = '';
    try { await startCloudSignIn(bridge, strategy); }
    catch (error) { bridge.state.cloud = 'failed'; }
    finally { this.busy = false; }
  }

  private async act(command: RuntimeCommand): Promise<void> {
    const bridge = this.bridge;
    if (bridge === undefined || this.busy) return;
    this.busy = true;
    this.feedback = '';
    try {
      await bridge.request(command).result;
      if (command.type === 'AUTH_CANCEL' || command.type === 'SIGN_OUT') { bridge.state.cloud = 'signed-out'; this.accountExpanded = false; }
      if ((command.type === 'REMOVE' && bridge.state.activeId === command.value) ||
        (command.type === 'SIGN_OUT' && !bridge.state.environments.some((row: EnvironmentRow): boolean =>
          row.route === 'direct' && row.id === bridge.state.activeId))) await bridge.select('');
    } catch (error) { if (this.visible) this.feedback = this.i18n.text('Could not complete the action. Try again.'); }
    finally { this.busy = false; }
  }

  private select(id: string): void {
    this.bridge?.select(id).catch((): void => { if (this.visible) this.feedback = this.i18n.text('Could not save the active environment.'); });
  }

  @Builder pairing() {
    PairingDialog({ bridge: this.bridge, initialLink: this.initialLink, close: (): void => { this.showPairing = false; } })
  }

  @Builder resetStorage() {
    Column({ space: 12 }) {
      Text(this.i18n.text('Reset saved credentials?')).fontSize(22).fontWeight(FontWeight.Bold)
      Text(this.i18n.text('The affected credentials will be removed from this device. Pair again or sign in to reconnect.'))
      Button(this.i18n.text('Reset credentials')).constraintSize({ minHeight: 48 }).width('100%').role(ButtonRole.ERROR)
        .onClick((): void => {
          this.showReset = false;
          void this.bridge?.resetCredentials().catch((): void => { this.feedback = this.i18n.text('Could not open saved connections.'); });
        })
      Button(this.i18n.text('Cancel')).constraintSize({ minHeight: 48 }).width('100%').buttonStyle(ButtonStyleMode.TEXTUAL)
        .onClick((): void => { this.showReset = false; })
    }.padding(24).alignItems(HorizontalAlign.Start).width('100%')
  }

  @Builder removal() {
    Column({ space: 12 }) {
      Text(this.i18n.text('Remove environment?')).fontSize(22).fontWeight(FontWeight.Bold)
      Text(this.removeRow?.label ?? '').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      Text(this.i18n.text('This clears the saved connection and offline cache from this device.'))
      Button(this.i18n.text('Remove environment')).constraintSize({ minHeight: 48 }).width('100%').role(ButtonRole.ERROR)
        .onClick((): void => {
          const id = this.removeRow?.id;
          this.showRemoval = false;
          this.removeRow = undefined;
          if (id !== undefined) void this.act({ type: 'REMOVE', value: id });
        })
      Button(this.i18n.text('Cancel')).constraintSize({ minHeight: 48 }).width('100%').buttonStyle(ButtonStyleMode.TEXTUAL)
        .onClick((): void => { this.showRemoval = false; this.removeRow = undefined; })
    }.padding(24).alignItems(HorizontalAlign.Start).width('100%')
  }

  @Builder environment(row: EnvironmentRow) {
    Column({ space: 8 }) {
      Text(row.label).fontSize(19).fontWeight(FontWeight.Medium).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      Row({ space: 8 }) {
        Circle({ width: 8, height: 8 }).fill(row.phase === 'connected' ? this.tokens.Success : row.phase === 'blocked' ? this.tokens.Error : this.tokens.Warning)
          .accessibilityLevel('no')
        Text(this.i18n.text(phaseLabel(row.phase))).fontSize(14)
        Text(row.route === 'relay' ? 'T3 Connect' : this.i18n.text('Direct')).fontSize(14).fontColor($r('sys.color.font_secondary'))
        if (this.state.activeId === row.id) Text(this.i18n.text('Active')).fontSize(12).fontWeight(FontWeight.Medium)
          .fontColor(this.tokens.Success).padding({ left: 8, right: 8, top: 4, bottom: 4 }).borderRadius(10).backgroundColor(this.tokens.Card)
      }
      Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(4) } }) {
        if (this.state.activeId !== row.id) Button(this.i18n.text('Use environment')).enabled(!this.busy).constraintSize({ minHeight: 44 })
          .buttonStyle(ButtonStyleMode.NORMAL).onClick(() => this.select(row.id))
        Button(row.enabled ? this.i18n.text('Pause') : this.i18n.text('Resume')).enabled(!this.busy).constraintSize({ minHeight: 48 })
          .buttonStyle(ButtonStyleMode.TEXTUAL).onClick(() => { void this.act({ type: 'ENABLE', value: row.id, enabled: !row.enabled }); })
        if (row.enabled && row.phase !== 'connected') {
          Button(this.i18n.text('Retry')).enabled(!this.busy).constraintSize({ minHeight: 48 }).buttonStyle(ButtonStyleMode.TEXTUAL)
            .onClick(() => { void this.act({ type: 'RETRY', value: row.id }); })
        }
        Button(this.i18n.text('Remove')).enabled(!this.busy).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL).fontColor(this.tokens.Error)
          .onClick((): void => { this.removeRow = row; this.showRemoval = true; })
      }.width('100%')
    }.alignItems(HorizontalAlign.Start).width('100%').padding(16).borderRadius(16).backgroundColor(this.tokens.Surface)
      .border({ width: 1, color: this.tokens.Border }).margin({ bottom: 8 })
  }

  @Builder account() {
    if (this.accountMode() === 'entry') {
      Button(this.i18n.text('Sign in to T3 Connect')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
        .onClick((): void => { this.accountExpanded = true; })
    } else {
    Column({ space: 8 }) {
      Text('T3 Connect').fontSize(16).fontWeight(FontWeight.Medium)
      if (this.state.cloud === 'signed-in') {
        Text(this.state.cloudError ? this.i18n.text('Could not refresh your environments.') : this.state.cloudRefreshing ? this.i18n.text('Finding your environments…') :
          this.state.cloudListed ? this.i18n.text('Signed in. Linked environments appear above.') : this.i18n.text('Signed in. Waiting for a connection.'))
          .fontSize(15)
        Button(this.i18n.text('Refresh environments')).constraintSize({ minHeight: 48 }).buttonStyle(ButtonStyleMode.NORMAL)
          .enabled(!this.busy && !this.state.cloudRefreshing).onClick(() => { void this.act({ type: 'REFRESH' }); })
        Button(this.i18n.text('Sign out')).constraintSize({ minHeight: 48 }).buttonStyle(ButtonStyleMode.TEXTUAL)
          .enabled(!this.busy).onClick(() => { void this.act({ type: 'SIGN_OUT' }); })
      } else if (this.state.cloud === 'waiting' || this.state.cloud === 'signing-in') {
        Text(this.state.cloud === 'waiting' ? this.i18n.text('Finish signing in in your browser.') : this.i18n.text('Verifying your account…'))
        if (this.state.cloud === 'waiting') {
          Button(this.i18n.text('Cancel sign-in')).constraintSize({ minHeight: 48 }).buttonStyle(ButtonStyleMode.TEXTUAL)
            .enabled(!this.busy).onClick(() => { void this.act({ type: 'AUTH_CANCEL' }); })
        }
      } else {
        Text(this.state.cloud === 'failed' ? this.i18n.text('Sign-in did not finish. Start again to reconnect your account.') :
          this.i18n.text('Sign in to connect to environments linked to your account.')).fontSize(15)
        Button(this.i18n.text('Continue with Google')).width('100%').constraintSize({ minHeight: 48 }).buttonStyle(ButtonStyleMode.NORMAL)
          .enabled(!this.busy).onClick(() => { void this.signIn('oauth_google'); })
        Button(this.i18n.text('Continue with GitHub')).width('100%').constraintSize({ minHeight: 48 }).buttonStyle(ButtonStyleMode.NORMAL)
          .enabled(!this.busy).onClick(() => { void this.signIn('oauth_github'); })
        Button(this.i18n.text('Cancel')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
          .enabled(!this.busy).onClick((): void => { this.accountExpanded = false; })
      }
    }.alignItems(HorizontalAlign.Start).width('100%')
    }
  }

  build() {
    Scroll() {
      Column({ space: 16 }) {
        if (this.state.status === 'starting') {
          Text(this.i18n.text('Opening saved connections…'))
        } else if (this.state.status === 'failed') {
          Text(this.i18n.text(this.state.recoveryRequired ? 'Saved credentials cannot be decrypted. Reset them to reconnect.' :
            'Unlock your device and retry opening saved connections.'))
          Button(this.i18n.text('Retry')).constraintSize({ minHeight: 48 }).onClick(() => this.bridge?.start())
          if (this.state.recoveryRequired) {
            Button(this.i18n.text('Reset credentials')).constraintSize({ minHeight: 48 }).onClick((): void => { this.showReset = true; })
              .bindSheet($$this.showReset, this.resetStorage(), { height: SheetSize.FIT_CONTENT })
          }
          if (this.feedback !== '') Text(this.feedback).fontSize(14)
        } else {
          if (this.state.environments.length === 0) {
            Text(this.state.cloudConfigured ? this.i18n.text('No environments yet. Pair with a host or sign in to T3 Connect.') :
              this.i18n.text('No environments yet. Add an environment to get started.')).fontSize(16)
          }
          Button(this.state.pairingRequested ? this.i18n.text('Review pairing link') : this.i18n.text('Add environment')).width('100%')
            .constraintSize({ minHeight: 48 }).onClick(() => this.openPairing())
            .bindSheet($$this.showPairing, this.pairing(), { height: SheetSize.LARGE,
              onDisappear: (): void => { this.initialLink = ''; } })
          ForEach(this.state.environments, (row: EnvironmentRow) => { this.environment(row) },
            (row: EnvironmentRow): string => `${row.id}:${row.phase}:${row.label}:${row.enabled}`)
          if (this.feedback !== '') Text(this.feedback).fontSize(14)
          if (this.accountMode() !== 'hidden') {
            Divider()
            this.account()
          }
        }
        Button({ type: ButtonType.Normal }) {
          Row({ space: 12 }) {
            SymbolGlyph($r('sys.symbol.waveform')).fontSize(21).fontColor([this.tokens.TextPrimary]).width(24)
            Text(this.i18n.text('Connection diagnostics')).fontSize(16).fontColor(this.tokens.TextPrimary).layoutWeight(1)
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.tokens.TextSecondary])
          }.width('100%').constraintSize({ minHeight: 56 }).padding(16)
        }.width('100%').padding(0).borderRadius(16).buttonStyle(ButtonStyleMode.TEXTUAL)
          .backgroundColor(this.tokens.Surface).border({ width: 1, color: this.tokens.Border, radius: 16 }).clip(true)
          .onClick(() => this.diagnostics())
          .bindSheet($$this.showRemoval, this.removal(), { height: SheetSize.FIT_CONTENT })
      }.width('100%').constraintSize({ maxWidth: 560 }).padding(24).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.Top).scrollBar(BarState.Auto).backgroundColor(this.tokens.Background)
  }
}
