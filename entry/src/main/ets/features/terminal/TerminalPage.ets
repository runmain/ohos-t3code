import { ThemeTokens } from '../../wiring/ThemeManager';
import { LocalizationManager } from '../../wiring/LocalizationManager';
import { CommandRequest } from '../../bridge/CommandRequests';
import { DeveloperAckMessage, DeveloperEvent, TerminalSessionSnapshotMessage } from '../../bridge/BridgeMessages';
import { RuntimeBridge } from '../../bridge/RuntimeBridge';
import { TerminalTextBuffer, DEFAULT_TERMINAL_ID } from './TerminalModel';

@ComponentV2
export struct TerminalPage {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param environmentId: string = '';
  @Param threadId: string = '';
  @Param cwd: string = '';
  @Param terminalId: string = DEFAULT_TERMINAL_ID;
  @Local output: string = '';
  @Local status: string = '';
  @Local truncated: boolean = false;
  @Local input: string = '';
  @Local feedback: string = '';
  @Local busy: boolean = false;
  @Local closed: boolean = false;
  @Local confirmEnd: boolean = false;
  @Local endAction: string = 'close';
  private buffer: TerminalTextBuffer = new TerminalTextBuffer();
  private visible: boolean = false;
  private cols: number = 80;
  private rows: number = 24;
  private resizeTimer: number = -1;
  private attachRequest: CommandRequest | undefined;

  aboutToAppear(): void {
    this.visible = true;
    this.closed = false;
    void this.open();
  }

  aboutToDisappear(): void {
    this.visible = false;
    if (this.resizeTimer >= 0) clearTimeout(this.resizeTimer);
    const request = this.attachRequest;
    this.attachRequest = undefined;
    if (request !== undefined) void this.bridge?.cancelDeveloper(request.commandId).catch((): void => {});
  }

  private snapshot(snapshot: TerminalSessionSnapshotMessage): void {
    const next = this.buffer.reset(snapshot.history);
    this.output = next.output;
    this.truncated = next.truncated;
    this.closed = snapshot.status === 'exited' || snapshot.status === 'closed';
    this.status = this.i18n.text(snapshot.status);
  }

  private handleEvent(event: DeveloperEvent): void {
    const incoming = event.event;
    if (incoming.type === 'snapshot' || incoming.type === 'restarted') {
      this.busy = false;
      if (incoming.snapshot !== undefined) this.snapshot(incoming.snapshot);
    } else if (incoming.type === 'output') {
      const next = this.buffer.append(incoming.data ?? '');
      this.output = next.output;
      this.truncated = next.truncated;
    } else if (incoming.type === 'cleared') {
      this.output = this.buffer.reset('').output;
      this.truncated = false;
    } else if (incoming.type === 'exited') {
      this.busy = false;
      this.closed = true;
      this.status = `${this.i18n.text('Exited')} · ${incoming.exitCode ?? '—'}`;
    } else if (incoming.type === 'closed') {
      this.busy = false;
      this.closed = true;
      this.status = this.i18n.text('Closed');
    } else if (incoming.type === 'error') {
      this.busy = false;
      this.feedback = this.i18n.text('The terminal reported an error.');
    }
  }

  private async open(): Promise<void> {
    const bridge = this.bridge;
    if (!bridge || this.cwd === '' || this.threadId === '') return;
    this.busy = true;
    this.feedback = '';
    try {
      const request = bridge.startDeveloper({ kind: 'terminal-attach', environmentId: this.environmentId,
        input: { threadId: this.threadId, terminalId: this.terminalId, cwd: this.cwd, cols: this.cols, rows: this.rows,
          maxHistoryBytes: 128 * 1024, resume: true, restartIfNotRunning: true } }, (event: DeveloperEvent): void => {
            if (this.visible && this.attachRequest === request) this.handleEvent(event);
          });
      this.attachRequest = request;
      request.result.catch((): void => {
        if (this.visible && this.attachRequest === request) this.feedback = this.i18n.text('Could not open the terminal.');
      }).finally((): void => {
        if (this.attachRequest !== request) return;
        this.attachRequest = undefined;
        if (this.visible) this.busy = false;
      });
    } catch (error) {
      this.feedback = this.i18n.text('Could not open the terminal.');
      this.busy = false;
    }
  }

  private resize(width: number, height: number): void {
    this.cols = Math.min(500, Math.max(20, Math.floor(width / 8)));
    this.rows = Math.min(200, Math.max(5, Math.floor(height / 19)));
    if (this.resizeTimer >= 0) clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout((): void => {
      this.resizeTimer = -1;
      if (!this.visible || this.closed) return;
      void this.bridge?.developer<DeveloperAckMessage>({ kind: 'terminal-resize', environmentId: this.environmentId,
        input: { threadId: this.threadId, terminalId: this.terminalId, cols: this.cols, rows: this.rows } })
        .catch((): void => { if (this.visible) this.feedback = this.i18n.text('Could not resize the terminal.'); });
    }, 120);
  }

  private async send(data: string): Promise<void> {
    if (!this.bridge || this.busy || this.closed || data === '') return;
    this.busy = true;
    try {
      await this.bridge.developer<DeveloperAckMessage>({ kind: 'terminal-write', environmentId: this.environmentId,
        input: { threadId: this.threadId, terminalId: this.terminalId, data: data } });
      this.input = '';
    } catch (error) { this.feedback = this.i18n.text('Could not write to the terminal.'); }
    finally { this.busy = false; }
  }

  private async close(): Promise<void> {
    if (!this.bridge || this.busy || this.closed) return;
    this.busy = true;
    try {
      await this.bridge.developer<DeveloperAckMessage>({ kind: 'terminal-close', environmentId: this.environmentId,
        input: { threadId: this.threadId, terminalId: this.terminalId } });
      this.closed = true;
      this.status = this.i18n.text('Closed');
    } catch (error) { this.feedback = this.i18n.text('Could not close the terminal.'); }
    finally { this.busy = false; }
  }

  private async restart(): Promise<void> {
    const bridge = this.bridge;
    if (this.busy || bridge === undefined) return;
    this.busy = true;
    this.feedback = '';
    const previous = this.attachRequest;
    this.attachRequest = undefined;
    try {
      if (previous !== undefined) await bridge.cancelDeveloper(previous.commandId).catch((): void => {});
      await bridge.developer<DeveloperAckMessage>({ kind: 'terminal-close', environmentId: this.environmentId,
        input: { threadId: this.threadId, terminalId: this.terminalId, deleteHistory: true } });
      if (!this.visible) { this.busy = false; return; }
      this.output = '';
      this.truncated = false;
      this.closed = false;
      await this.open();
    } catch (error) {
      this.feedback = this.i18n.text('Could not close the terminal.');
      this.busy = false;
    }
  }

  private askToEnd(action: string): void {
    if (this.busy) return;
    this.endAction = action;
    this.confirmEnd = true;
  }

  private async resolveEnd(accepted: boolean): Promise<void> {
    this.confirmEnd = false;
    if (!accepted) return;
    if (this.endAction === 'restart') await this.restart();
    else await this.close();
  }

  @Builder endConfirmation() {
    Column({ space: 16 }) {
      Text(this.endAction === 'restart' ? this.i18n.text('Restart terminal?') : this.i18n.text('Close terminal?'))
        .fontSize(20).fontWeight(FontWeight.Medium).fontColor(this.tokens.TextPrimary)
      Text(this.endAction === 'restart' ? this.i18n.text('Restarting stops the current shell and clears its history.') :
        this.i18n.text('Closing stops the current shell. Go back instead to keep it running.'))
        .fontSize(15).fontColor(this.tokens.TextSecondary)
      Row({ space: 12 }) {
        Button(this.i18n.text('Cancel')).layoutWeight(1).constraintSize({ minHeight: 48 }).buttonStyle(ButtonStyleMode.NORMAL)
          .onClick((): void => { void this.resolveEnd(false); })
        Button(this.endAction === 'restart' ? this.i18n.text('Restart') : this.i18n.text('Close'))
          .layoutWeight(1).constraintSize({ minHeight: 48 }).role(ButtonRole.ERROR)
          .onClick((): void => { void this.resolveEnd(true); })
      }.width('100%')
    }.width('100%').padding(24).alignItems(HorizontalAlign.Start)
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Text(this.status || this.i18n.text('Connecting…')).fontSize(13).fontColor(this.tokens.TextSecondary).layoutWeight(1)
        Button(this.closed ? this.i18n.text('Start terminal') : this.i18n.text('Restart')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL).fontSize(14).enabled(!this.busy)
          .onClick((): void => { if (this.closed) void this.open(); else this.askToEnd('restart'); })
        Button(this.i18n.text('Close')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL).fontSize(14)
          .enabled(!this.busy && !this.closed).onClick((): void => { this.askToEnd('close'); })
      }.width('100%')
      if (this.truncated) Text(this.i18n.text('Older terminal output was removed.')).fontSize(13)
      Scroll() { Text(this.closed && this.output === '' ? this.i18n.text('Terminal is empty. Start the terminal to run commands.') : this.output).fontFamily('monospace').fontSize(13).fontColor('#D6E2FF').textAlign(TextAlign.Start).width('100%').padding(12).copyOption(CopyOptions.LocalDevice) }
        .width('100%').layoutWeight(1).backgroundColor('#111827').borderRadius(12).align(Alignment.TopStart)
        .onAreaChange((_old: Area, next: Area): void => this.resize(Number(next.width), Number(next.height)))
      Row({ space: 8 }) {
        TextInput({ placeholder: this.i18n.text('Terminal input'), text: this.input }).constraintSize({ minHeight: 44 }).layoutWeight(1).enabled(!this.closed)
          .onChange((value: string): void => { this.input = value; }).onSubmit((): void => { void this.send(`${this.input}\n`); })
        Button(this.i18n.text('Send')).constraintSize({ minHeight: 44 }).enabled(!this.busy && !this.closed).onClick((): void => { void this.send(`${this.input}\n`); })
        Button('Ctrl+C').constraintSize({ minHeight: 44 }).enabled(!this.busy && !this.closed).onClick((): void => { void this.send('\u0003'); })
      }.width('100%')
      if (this.feedback !== '') Text(this.feedback).fontSize(14).fontColor(this.tokens.Warning)
    }.width('100%').height('100%').padding(12)
      .bindSheet($$this.confirmEnd, this.endConfirmation(), { height: SheetSize.FIT_CONTENT, showClose: false })
  }
}
