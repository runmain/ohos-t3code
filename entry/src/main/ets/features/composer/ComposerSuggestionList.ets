import { ProviderCommand } from '../../bridge/ChatMessages';
import { ThemeTokens } from '../../wiring/ThemeManager';
import { LocalizationManager } from '../../wiring/LocalizationManager';

export interface ComposerFileSuggestion { path: string; kind: 'file' | 'directory' }
export interface ComposerPullRequestSuggestion { number: number; title: string; state?: string }

@ComponentV2
export struct ComposerSuggestionList {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param kind: 'path' | 'pull-request' | 'slash-command' = 'path';
  @Param files: ComposerFileSuggestion[] = [];
  @Param pullRequests: ComposerPullRequestSuggestion[] = [];
  @Param loading: boolean = false;
  @Param hint: string = '';
  @Param empty: string = '';
  @Param chooseFile: (item: ComposerFileSuggestion) => void = () => {};
  @Param choosePullRequest: (item: ComposerPullRequestSuggestion) => void = () => {};
  @Param commands: ProviderCommand[] = [];
  @Param chooseSlash: (name: string) => void = () => {};

  build() {
    if (this.kind === 'slash-command') {
      List() {
        ForEach(this.commands, (item: ProviderCommand) => {
          ListItem() {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 12 }) {
                Text('/' + item.name).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.tokens.Primary)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '48%' })
                Text(item.description ?? '').fontSize(13).fontColor(this.tokens.TextSecondary).layoutWeight(1)
                  .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).textAlign(TextAlign.Start)
              }.width('100%').padding({ left: 10, right: 10 })
            }.width('100%').height(44).buttonStyle(ButtonStyleMode.TEXTUAL).onClick((): void => this.chooseSlash(item.name))
          }
        }, (item: ProviderCommand): string => item.name + ':' + (item.description ?? ''))
        if (this.commands.length === 0 && this.hint !== '') {
          ListItem() {
            Text(this.hint).fontSize(13).fontColor(this.tokens.TextSecondary).padding(10).width('100%')
          }
        }
      }.width('100%').constraintSize({ maxHeight: 132 }).scrollBar(BarState.Auto)
    } else if (this.hint !== '') {
      Text(this.hint).fontSize(13).fontColor(this.tokens.TextSecondary).padding(12).width('100%');
    } else if (this.loading) {
      Row({ space: 8 }) {
        LoadingProgress().width(20).height(20).color(this.tokens.Primary);
        Text(this.i18n.text('Loading…')).fontSize(13).fontColor(this.tokens.TextSecondary);
      }.padding(12).width('100%');
    } else if (this.kind === 'path' && this.files.length > 0) {
      List({ space: 2 }) {
        ForEach(this.files, (item: ComposerFileSuggestion) => {
          ListItem() {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 8 }) {
                SymbolGlyph(item.kind === 'directory' ? $r('sys.symbol.folder') : $r('sys.symbol.doc'))
                  .fontSize(17).fontColor([this.tokens.TextSecondary]);
                Text(item.path).fontSize(14).fontColor(this.tokens.TextPrimary).maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1).textAlign(TextAlign.Start);
              }.width('100%').padding(10)
            }.width('100%').buttonStyle(ButtonStyleMode.TEXTUAL).onClick((): void => this.chooseFile(item));
          }
        }, (item: ComposerFileSuggestion): string => item.kind + ':' + item.path)
      }.width('100%').constraintSize({ maxHeight: 220 }).scrollBar(BarState.Auto);
    } else if (this.kind === 'pull-request' && this.pullRequests.length > 0) {
      List({ space: 2 }) {
        ForEach(this.pullRequests, (item: ComposerPullRequestSuggestion) => {
          ListItem() {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 8 }) {
                Text('#' + String(item.number)).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.tokens.Primary);
                Text(item.title).fontSize(14).fontColor(this.tokens.TextPrimary).maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1).textAlign(TextAlign.Start);
              }.width('100%').padding(10)
            }.width('100%').buttonStyle(ButtonStyleMode.TEXTUAL).onClick((): void => this.choosePullRequest(item));
          }
        }, (item: ComposerPullRequestSuggestion): string => String(item.number) + ':' + item.title)
      }.width('100%').constraintSize({ maxHeight: 220 }).scrollBar(BarState.Auto);
    } else if (this.empty !== '') {
      Text(this.empty).fontSize(13).fontColor(this.tokens.TextSecondary).padding(12).width('100%');
    }
  }
}
