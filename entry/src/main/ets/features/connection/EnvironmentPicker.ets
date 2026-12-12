import { EnvironmentRow } from '../../bridge/BridgeMessages';
import { RuntimeState } from '../../bridge/RuntimeBridge';
import { LocalizationManager } from '../../wiring/LocalizationManager';

export function connectedEnvironment(state: RuntimeState): string {
  if (state.network === 'offline') return '';
  const connected = state.environments.filter((row: EnvironmentRow): boolean => row.phase === 'connected');
  return connected.find((row: EnvironmentRow): boolean => row.id === state.activeId)?.id ?? connected[0]?.id ?? '';
}

@ComponentV2
export struct EnvironmentPicker {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param state: RuntimeState = new RuntimeState();
  @Param selected: string = '';
  @Param choose: (id: string) => void = () => {};

  private label(): string {
    const row = this.state.environments.find((item: EnvironmentRow): boolean => item.id === this.selected);
    const name = row?.label || this.selected;
    return row?.phase === 'connected' && this.state.network !== 'offline' ? name :
      name + ' · ' + this.i18n.text('Environment unavailable');
  }

  @Builder menu() {
    Menu() {
      ForEach(this.state.environments, (row: EnvironmentRow) => {
        MenuItem({ content: row.label || row.id }).enabled(row.phase === 'connected' && this.state.network !== 'offline')
          .selected(row.id === this.selected).onClick((): void => { if (row.id !== this.selected) this.choose(row.id); })
      }, (row: EnvironmentRow): string => JSON.stringify([row.id, row.label, row.phase]))
    }
  }

  build() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 8 }) {
        Text(this.i18n.text('Environment')).fontSize(14).fontColor($r('sys.color.font_secondary'))
        Text(this.label()).layoutWeight(1).fontSize(15).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(14).accessibilityLevel('no')
      }.width('100%')
    }.width('100%').constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.NORMAL).bindMenu(this.menu())
  }
}
