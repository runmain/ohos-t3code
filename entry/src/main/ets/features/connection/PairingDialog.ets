import { LocalizationManager } from '../../wiring/LocalizationManager';
import { RuntimeBridge } from '../../bridge/RuntimeBridge';
import { parsePairingInput } from '../../platform/ConnectionLinks';
import { pairEnvironment } from './PairingService';
import { ScanQrDialog } from './ScanQrDialog';

@ComponentV2
export struct PairingDialog {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param initialLink: string = '';
  @Param close: () => void = () => {};
  @Local address: string = '';
  @Local code: string = '';
  @Local linkMode: boolean = true;
  @Local busy: boolean = false;
  @Local feedback: string = '';
  private visible: boolean = false;

  aboutToAppear(): void { this.visible = true; this.address = this.initialLink; }
  aboutToDisappear(): void { this.visible = false; this.address = ''; this.code = ''; }

  private async submit(): Promise<void> {
    const bridge = this.bridge;
    if (this.busy || bridge === undefined) return;
    const code = this.linkMode ? '' : this.code;
    try { parsePairingInput(this.address, code); }
    catch (error) { this.feedback = this.i18n.text('Enter a valid T3 Code pairing link or a server address and code.'); return; }
    this.busy = true;
    this.feedback = '';
    try {
      await pairEnvironment(bridge, this.address, code);
      if (this.visible) this.close();
    } catch (error) {
      if (this.visible) this.feedback = this.i18n.text('Pairing failed. Check the connection and request a fresh pairing link if the code expired.');
    } finally { if (this.visible) this.busy = false; }
  }

  build() {
    Scroll() {
      Column({ space: 12 }) {
        Text(this.i18n.text('Add environment')).fontSize(24).fontWeight(FontWeight.Bold)
        Text(this.i18n.text('Open Sharing & access on your T3 Code host to get a pairing link or QR code.'))
          .fontSize(15).fontColor($r('sys.color.font_secondary'))
        if (!this.busy) {
          ScanQrDialog({ onScan: (value: string): void => {
            this.linkMode = true;
            this.code = '';
            this.address = value;
            this.feedback = '';
          } })
        }
        Button(this.linkMode ? this.i18n.text('Enter address and code instead') : this.i18n.text('Paste a pairing link instead'))
          .constraintSize({ minHeight: 48 }).buttonStyle(ButtonStyleMode.TEXTUAL).enabled(!this.busy)
          .onClick(() => { this.linkMode = !this.linkMode; this.address = ''; this.code = ''; this.feedback = ''; })
        Text(this.linkMode ? this.i18n.text('Pairing link') : this.i18n.text('Server address')).fontWeight(FontWeight.Medium)
        TextInput({ text: this.address, placeholder: this.linkMode ? this.i18n.text('Paste the pairing link') : 'http://192.168.1.10:3773' })
          .type(this.linkMode ? InputType.Normal : InputType.URL)
          .accessibilityText(this.linkMode ? this.i18n.text('Pairing link') : this.i18n.text('Server address'))
          .enabled(!this.busy).maxLength(16384).onChange((value: string): void => { this.address = value; })
        if (!this.linkMode) {
          Text(this.i18n.text('Pairing code')).fontWeight(FontWeight.Medium)
          TextInput({ text: this.code, placeholder: this.i18n.text('Paste the pairing code') }).type(InputType.Password)
            .accessibilityText(this.i18n.text('Pairing code')).enabled(!this.busy).maxLength(4096)
            .onChange((value: string): void => { this.code = value; })
        }
        if (this.feedback !== '') Text(this.feedback).fontSize(14)
        Button(this.busy ? this.i18n.text('Pairing…') : this.i18n.text('Pair environment')).width('100%').constraintSize({ minHeight: 48 })
          .enabled(!this.busy && this.address.trim() !== '' && (this.linkMode || this.code.trim() !== ''))
          .onClick(() => { void this.submit(); })
        Button(this.i18n.text('Close')).width('100%').constraintSize({ minHeight: 48 }).buttonStyle(ButtonStyleMode.TEXTUAL).onClick(() => this.close())
      }.padding(24).width('100%').constraintSize({ maxWidth: 560 }).alignItems(HorizontalAlign.Start)
    }.width('100%').align(Alignment.Top).scrollBar(BarState.Off)
  }
}
