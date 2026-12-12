import { LocalizationManager } from '../../wiring/LocalizationManager';
import { BusinessError } from '@kit.BasicServicesKit';
import { scanBarcode, scanCore } from '@kit.ScanKit';

@ComponentV2
export struct ScanQrDialog {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param onScan: (value: string) => void = () => {};
  @Local scanning: boolean = false;
  @Local message: string = '';
  private generation: number = 0;

  aboutToDisappear(): void { this.generation++; }

  private async scan(): Promise<void> {
    if (!canIUse('SystemCapability.Multimedia.Scan.ScanBarcode')) {
      this.message = this.i18n.text('QR scanning is unavailable. Paste the pairing link below.');
      return;
    }
    const context = this.getUIContext().getHostContext();
    if (context === undefined) return;
    const generation = ++this.generation;
    this.scanning = true;
    this.message = '';
    try {
      const result = await scanBarcode.startScanForResult(context, { scanTypes: [scanCore.ScanType.QR_CODE], enableMultiMode: false });
      if (generation !== this.generation) return;
      if (result.originalValue.trim() !== '') this.onScan(result.originalValue);
      else this.message = this.i18n.text('The QR code was empty. Paste a pairing link instead.');
    } catch (error) {
      if (generation === this.generation && (error as BusinessError).code !== 1000500002) {
        this.message = this.i18n.text('Could not scan the QR code. Paste the pairing link below.');
      }
    } finally { if (generation === this.generation) this.scanning = false; }
  }

  build() {
    Column({ space: 8 }) {
      Button(this.scanning ? this.i18n.text('Opening scanner…') : this.i18n.text('Scan QR code')).constraintSize({ minHeight: 48 }).width('100%')
        .buttonStyle(ButtonStyleMode.NORMAL).enabled(!this.scanning).onClick(() => { void this.scan(); })
      if (this.message !== '') Text(this.message).fontSize(14)
    }.alignItems(HorizontalAlign.Start).width('100%')
  }
}
