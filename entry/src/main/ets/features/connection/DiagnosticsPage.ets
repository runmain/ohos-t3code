import { LocalizationManager } from '../../wiring/LocalizationManager';
import { EnvironmentRow } from '../../bridge/BridgeMessages';
import { RuntimeBridge, RuntimeState } from '../../bridge/RuntimeBridge';
import { phaseLabel } from './EnvironmentsPage';

@ComponentV2
export struct DiagnosticsPage {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param state: RuntimeState = new RuntimeState();
  @Local probing: boolean = false;
  @Local measuredId: string = '';
  @Local latency: number = -1;
  private generation: number = 0;

  aboutToDisappear(): void { this.generation++; }

  private async measure(id: string): Promise<void> {
    const generation = ++this.generation;
    this.probing = true;
    this.measuredId = id;
    this.latency = -1;
    try {
      const event = await this.bridge?.request({ type: 'MEASURE', value: id }).result;
      if (this.generation === generation) this.latency = event?.latency ?? -1;
    } catch (error) {
      if (this.generation === generation) this.latency = -1;
    } finally { if (this.generation === generation) this.probing = false; }
  }

  build() {
    Scroll() {
      Column({ space: 16 }) {
        Text(this.i18n.text('Network')).fontSize(19).fontWeight(FontWeight.Medium)
        Text(this.state.network === 'online' ? this.i18n.text('Online') : this.state.network === 'offline' ? this.i18n.text('Offline') : this.i18n.text('Unknown'))
        Divider()
        Text(this.i18n.text('DPoP signing key')).fontSize(19).fontWeight(FontWeight.Medium)
        Text(this.state.thumbprint === '' ? this.i18n.text('No key verified yet') : this.i18n.text('HUKS signing verified'))
        if (this.state.thumbprint !== '') Text(this.state.thumbprint).fontSize(14).wordBreak(WordBreak.BREAK_ALL)
          .copyOption(CopyOptions.LocalDevice)
        Divider()
        Text(this.i18n.text('WebSocket sessions')).fontSize(19).fontWeight(FontWeight.Medium)
        if (this.state.environments.length === 0) Text(this.i18n.text('Pair an environment to check its connection.'))
        ForEach(this.state.environments, (row: EnvironmentRow) => {
          Column({ space: 8 }) {
            Text(row.label).fontWeight(FontWeight.Medium)
            Text(this.i18n.text(phaseLabel(row.phase)) + (row.stage !== '' ? ` · ${this.i18n.text(row.stage)}` : '') + (row.reason !== '' ? ` · ${this.i18n.text(row.reason)}` : ''))
            if (this.measuredId === row.id && row.phase === 'connected') {
              Text(this.probing ? this.i18n.text('Measuring round trip…') : this.latency < 0 ? this.i18n.text('No reply to the connection check.') : this.i18n.text('%1$s ms round trip', [String(this.latency)]))
            }
            Button(this.i18n.text('Measure latency')).constraintSize({ minHeight: 48 }).buttonStyle(ButtonStyleMode.NORMAL)
              .enabled(!this.probing && row.phase === 'connected').onClick(() => { void this.measure(row.id); })
          }.width('100%').alignItems(HorizontalAlign.Start)
        }, (row: EnvironmentRow): string => `${row.id}:${row.phase}:${row.stage}:${row.reason}`)
      }.width('100%').constraintSize({ maxWidth: 560 }).padding(24).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.Top).scrollBar(BarState.Auto)
  }
}
