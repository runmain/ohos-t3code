import { ProjectChoice } from '../../bridge/ChatMessages';
import { LocalizationManager } from '../../wiring/LocalizationManager';

@ComponentV2
export struct ProjectFilter {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param choices: ProjectChoice[] = [];
  @Param selected: string = '';
  @Param choose: (id: string) => void = () => {};

  build() {
    Scroll() {
      Row({ space: 8 }) {
        Button(this.i18n.text('All projects')).constraintSize({ minHeight: 44 }).accessibilitySelected(!this.selected)
          .buttonStyle(!this.selected ? ButtonStyleMode.NORMAL : ButtonStyleMode.TEXTUAL)
          .onClick((): void => { this.choose(''); })
        ForEach(this.choices, (project: ProjectChoice) => {
          Button(project.title).constraintSize({ minHeight: 44 }).accessibilitySelected(this.selected === project.id)
            .buttonStyle(this.selected === project.id ? ButtonStyleMode.NORMAL : ButtonStyleMode.TEXTUAL)
            .onClick((): void => { this.choose(project.id); })
        }, (project: ProjectChoice): string => JSON.stringify([project.id, project.title]))
      }
    }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).align(Alignment.Start)
  }
}
