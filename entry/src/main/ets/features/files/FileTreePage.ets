import { ThemeTokens } from '../../wiring/ThemeManager';
import { LocalizationManager } from '../../wiring/LocalizationManager';
import { ProjectDirectoryEntryMessage, ProjectFileContentMessage, ProjectFilesResultMessage } from '../../bridge/BridgeMessages';
import { buildFileTree, FileTreeRow } from './FileTreeModel';
import { RuntimeBridge } from '../../bridge/RuntimeBridge';

@ComponentV2
export struct FileTreePage {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param environmentId: string = '';
  @Param cwd: string = '';
  @Param open: (file: ProjectFileContentMessage) => void = (): void => {};
  @Local search: string = '';
  @Local expanded: string[] = [];
  private directories: Map<string, ProjectDirectoryEntryMessage[]> = new Map<string, ProjectDirectoryEntryMessage[]>();
  @Local entries: ProjectDirectoryEntryMessage[] = [];
  @Local feedback: string = '';
  @Local busy: boolean = false;
  private request: number = 0;
  private searchTimer: number = -1;
  aboutToAppear(): void { void this.load(''); }
  aboutToDisappear(): void {
    this.request++;
    if (this.searchTimer >= 0) clearTimeout(this.searchTimer);
    this.searchTimer = -1;
  }
  private searchChanged(value: string): void {
    this.search = value;
    this.request++;
    if (this.searchTimer >= 0) clearTimeout(this.searchTimer);
    this.searchTimer = -1;
    if (value.trim() === '') { void this.load(''); return; }
    this.searchTimer = setTimeout((): void => {
      this.searchTimer = -1;
      void this.load('');
    }, 250);
  }
  private async load(directory: string): Promise<void> {
    if (this.searchTimer >= 0) clearTimeout(this.searchTimer);
    this.searchTimer = -1;
    if (!this.bridge || !this.cwd) { this.feedback = this.i18n.text('Select a workspace first.'); return; }
    const request = ++this.request;
    this.busy = true;
    this.feedback = '';
    try {
      const query = this.search.trim();
      const result = await this.bridge.developer<ProjectFilesResultMessage>(query === '' ? {
        kind: 'file-tree', environmentId: this.environmentId,
        input: { cwd: this.cwd, directoryPath: directory },
      } : { kind: 'file-search', environmentId: this.environmentId, input: { cwd: this.cwd, query: query, limit: 200 } });
      if (request !== this.request) return;
      if (query !== '') this.entries = result.entries;
      else {
        this.directories.set(directory, result.entries);
        this.entries = Array.from(this.directories.values()).flat();
      }
      this.feedback = result.truncated ? this.i18n.text('Results are truncated. Narrow the search.') : '';
    } catch (error) { if (request === this.request) this.feedback = this.i18n.text('Could not load the workspace files.'); }
    finally { if (request === this.request) this.busy = false; }
  }
  private async select(entry: ProjectDirectoryEntryMessage): Promise<void> {
    if (!this.bridge || this.busy) return;
    if (entry.kind === 'directory') {
      if (this.search.trim() !== '') {
        this.search = '';
        await this.load('');
        const parts = entry.path.split('/');
        for (let index = 1; index <= parts.length; index++) {
          const path = parts.slice(0, index).join('/');
          this.expanded = [...this.expanded.filter((value: string): boolean => value !== path), path];
          if (!this.directories.has(path)) await this.load(path);
        }
      } else if (this.expanded.includes(entry.path)) this.expanded = this.expanded.filter((path: string): boolean => path !== entry.path);
      else {
        this.expanded = [...this.expanded, entry.path];
        if (!this.directories.has(entry.path)) await this.load(entry.path);
      }
      return;
    }
    this.busy = true;
    this.feedback = '';
    const request = ++this.request;
    try {
      const file = await this.bridge.developer<ProjectFileContentMessage>({ kind: 'file-content', environmentId: this.environmentId,
        input: { cwd: this.cwd, relativePath: entry.path } });
      if (request === this.request) this.open(file);
    } catch (error) { if (request === this.request) this.feedback = this.i18n.text('Could not read the selected file.'); }
    finally { if (request === this.request) this.busy = false; }
  }
  private treeRows(): FileTreeRow[] { return buildFileTree(this.entries, this.expanded); }
  build() {
    Column({ space: 12 }) {
      TextInput({ placeholder: this.i18n.text('Search workspace files'), text: this.search }).width('100%').constraintSize({ minHeight: 44 })
        .maxLength(256).onChange((value: string): void => this.searchChanged(value)).onSubmit((): void => { void this.load(''); })
      if (this.feedback !== '') Text(this.feedback).fontSize(13).fontColor(this.tokens.Warning)
      if (this.busy) Text(this.i18n.text('Loading…')).fontSize(13).fontColor(this.tokens.TextSecondary)
      if (!this.busy && this.entries.length === 0 && this.feedback === '') {
        Text(this.i18n.text('No files found.')).fontSize(14).fontColor(this.tokens.TextSecondary).padding(20)
      }
      List({ space: 0 }) {
        ForEach(this.search.trim() === '' ? this.treeRows() : this.entries.map((entry: ProjectDirectoryEntryMessage): FileTreeRow =>
          ({ path: entry.path, kind: entry.kind, name: entry.path, depth: 0, expanded: false })), (entry: FileTreeRow) => ListItem() {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 12 }) {
              SymbolGlyph(entry.kind === 'directory' ? entry.expanded ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right') : $r('sys.symbol.doc_text'))
                .fontSize(15).fontColor([this.tokens.TextSecondary]).width(20).accessibilityLevel('no')
              Text(entry.name)
                .fontSize(14).fontColor(this.tokens.TextPrimary).layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
            }.width('100%').padding({ left: Math.min(entry.depth, 8) * 16, top: 12, bottom: 12 })
          }.width('100%').constraintSize({ minHeight: 48 }).buttonStyle(ButtonStyleMode.TEXTUAL)
            .onClick((): void => { void this.select(entry); })
        }, (entry: FileTreeRow): string => entry.path + ':' + String(entry.expanded))
      }.width('100%').layoutWeight(1).scrollBar(BarState.Auto)
    }.width('100%').height('100%').padding(16).alignItems(HorizontalAlign.Start)
  }
}
