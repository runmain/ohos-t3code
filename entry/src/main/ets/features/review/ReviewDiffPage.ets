import { ThemeTokens } from '../../wiring/ThemeManager';
import { LocalizationManager } from '../../wiring/LocalizationManager';
import { DeveloperAckMessage, PullRequestDiffResultMessage } from '../../bridge/BridgeMessages';
import { RuntimeBridge } from '../../bridge/RuntimeBridge';
import { ListSource } from '../thread/ListSource';
import { buildFileTree, FileTreeRow } from '../files/FileTreeModel';
import { DiffLineRow } from './components/DiffLineRow';
import { DiffFileSummary, DiffLine, DiffPage } from './DiffModel';

@ComponentV2
export struct ReviewDiffPage {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param environmentId: string = '';
  @Param threadId: string = '';
  @Param toTurnCount: number = 0;
  @Param patch: string = '';
  @Param result: PullRequestDiffResultMessage | undefined = undefined;
  @Param loadNext: (() => Promise<PullRequestDiffResultMessage>) | undefined = undefined;
  @Local selectedPath: string = '';
  @Local indexOpen: boolean = true;
  @Local indexSheet: boolean = false;
  @Local expanded: string[] = [];
  @Local pageWidth: number = 0;
  @Local lines: DiffLine[] = [];
  @Local files: DiffFileSummary[] = [];
  @Local feedback: string = '';
  @Local busy: boolean = false;
  @Local nextOffset: number | null = null;
  @Local truncated: boolean = false;
  private source: ListSource<DiffLine> = new ListSource<DiffLine>();
  private loaded: PullRequestDiffResultMessage | undefined;
  private generation: number = 0;
  private diffId: string = '';

  aboutToAppear(): void { void this.update(); }
  aboutToDisappear(): void {
    this.generation++;
    this.releaseDiff(this.diffId);
    this.diffId = '';
  }

  private releaseDiff(diffId: string): void {
    if (diffId === '') return;
    void this.bridge?.developer<DeveloperAckMessage>({ kind: 'release-diff', environmentId: this.environmentId || 'local', diffId: diffId })
      .catch((): void => {});
  }

  @Monitor('patch', 'result')
  async update(): Promise<void> {
    const generation = ++this.generation;
    this.releaseDiff(this.diffId);
    this.diffId = '';
    this.selectedPath = ''; this.lines = []; this.files = [];
    if (!this.bridge) return;
    this.busy = true;
    this.feedback = '';
    try {
      this.loaded = this.result;
      if (this.threadId !== '') this.loaded = await this.bridge.developer<PullRequestDiffResultMessage>({ kind: 'thread-diff',
        environmentId: this.environmentId, input: { threadId: this.threadId, toTurnCount: this.toTurnCount } });
      if (generation !== this.generation) return;
      await this.parse(0, generation);
    } catch (error) { if (generation === this.generation) this.feedback = this.i18n.text('Could not load the diff.'); }
    finally { if (generation === this.generation) this.busy = false; }
  }

  private async parse(offset: number, generation: number, fresh: boolean = false): Promise<void> {
    const previous = this.diffId;
    let page: DiffPage | undefined;
    try {
      page = await this.bridge?.developer<DiffPage>(previous === '' || fresh ? {
        kind: 'parse-diff', environmentId: this.environmentId || 'local', patch: this.loaded?.patch ?? this.patch, offset: offset, path: this.selectedPath,
      } : { kind: 'diff-page', environmentId: this.environmentId || 'local', diffId: previous, offset: offset, path: this.selectedPath });
    } catch (error) {
      if (generation !== this.generation) return;
      if (previous === '' || fresh) throw new Error('Could not load the diff.');
      this.diffId = '';
      page = await this.bridge?.developer<DiffPage>({
        kind: 'parse-diff', environmentId: this.environmentId || 'local', patch: this.loaded?.patch ?? this.patch, offset: offset, path: this.selectedPath,
      });
    }
    if (page === undefined) return;
    if (generation !== this.generation) { this.releaseDiff(page.diffId); return; }
    if (previous !== page.diffId) this.releaseDiff(previous);
    this.diffId = page.diffId;
    if (this.selectedPath === '') {
      this.selectedPath = page.path ?? page.files[0]?.path ?? '';
      const directories = this.selectedPath.split('/');
      this.expanded = directories.slice(0, -1).map((_value: string, index: number): string => directories.slice(0, index + 1).join('/'));
    }
    this.lines = offset === 0 ? page.lines : [...this.lines, ...page.lines];
    this.files = page.files;
    this.nextOffset = page.nextOffset;
    this.truncated = page.truncated || this.loaded?.truncated === true;
    this.source.replace(this.lines, (line: DiffLine): string => line.key);
  }

  private async more(): Promise<void> {
    if (this.busy) return;
    this.feedback = '';
    this.busy = true;
    const generation = this.generation;
    try {
      if (this.nextOffset !== null) await this.parse(this.nextOffset, generation);
      else if (this.loadNext !== undefined && this.loaded?.nextCursor) {
        const next = await this.loadNext();
        if (generation !== this.generation) return;
        this.loaded = { patch: `${this.loaded.patch}\n${next.patch}`, truncated: next.truncated, nextCursor: next.nextCursor };
        await this.parse(this.lines.length, generation, true);
      }
    } catch (error) { if (generation === this.generation) this.feedback = this.i18n.text('Could not load the diff.'); }
    finally { if (generation === this.generation) this.busy = false; }
  }

  private treeRows(): FileTreeRow[] {
    return buildFileTree(this.files.map((file: DiffFileSummary): FileTreeRow =>
      ({ path: file.path, name: file.path, kind: 'file', depth: 0, expanded: false })), this.expanded, true);
  }

  private async selectFile(path: string): Promise<void> {
    if (this.busy) return;
    this.indexSheet = false;
    if (path === this.selectedPath) return;
    this.selectedPath = path;
    this.lines = []; this.source.replace([], (line: DiffLine): string => line.key);
    this.busy = true;
    this.feedback = '';
    const generation = ++this.generation;
    try { await this.parse(0, generation); }
    catch (error) { if (generation === this.generation) this.feedback = this.i18n.text('Could not load the diff.'); }
    finally { if (generation === this.generation) this.busy = false; }
  }

  @Builder fileIndex() {
    Column({ space: 8 }) {
      Row() {
        Text(this.i18n.text('Files') + ' · ' + String(this.files.length)).fontSize(15).fontWeight(FontWeight.Medium)
          .fontColor(this.tokens.TextPrimary).layoutWeight(1)
        Button('×').constraintSize({ minWidth: 44, minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
          .accessibilityText(this.i18n.text('Close')).onClick((): void => { if (this.pageWidth >= 840) this.indexOpen = false; this.indexSheet = false; })
      }.width('100%')
      List({ space: 0 }) {
        ForEach(this.treeRows(), (row: FileTreeRow) => {
          ListItem() {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                SymbolGlyph(row.kind === 'directory' ? row.expanded ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right') : $r('sys.symbol.doc_text'))
                  .fontSize(14).fontColor([this.tokens.TextSecondary]).width(16).accessibilityLevel('no')
                Text(row.name).fontSize(13).fontColor(row.path === this.selectedPath ? this.tokens.Primary : this.tokens.TextPrimary)
                  .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                if (row.kind !== 'directory') {
                  Text('+' + String(this.files.find((file: DiffFileSummary): boolean => file.path === row.path)?.additions ?? 0))
                    .fontSize(11).fontColor(this.tokens.Success)
                  Text('−' + String(this.files.find((file: DiffFileSummary): boolean => file.path === row.path)?.deletions ?? 0))
                    .fontSize(11).fontColor(this.tokens.Error)
                }
              }.width('100%').padding({ left: Math.min(row.depth, 6) * 12, right: 6, top: 10, bottom: 10 })
            }.width('100%').constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
              .backgroundColor(row.path === this.selectedPath ? this.tokens.Card : Color.Transparent)
              .onClick((): void => {
                if (row.kind === 'directory') this.expanded = row.expanded ?
                  this.expanded.filter((path: string): boolean => path !== row.path) : [...this.expanded, row.path];
                else void this.selectFile(row.path);
              })
          }
        }, (row: FileTreeRow): string => row.path + ':' + String(row.expanded) + ':' + String(row.path === this.selectedPath))
      }.width('100%').layoutWeight(1).scrollBar(BarState.Auto)
    }.padding(12).width('100%').height('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder diffContent() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(this.selectedPath).fontFamily('monospace').fontSize(13).fontColor(this.tokens.TextPrimary).layoutWeight(1)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        Button(this.i18n.text('Files') + ' · ' + String(this.files.length)).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
          .fontSize(13).onClick((): void => { if (this.pageWidth >= 840) this.indexOpen = !this.indexOpen; else this.indexSheet = true; })
          .bindSheet($$this.indexSheet, this.fileIndex(), { height: SheetSize.LARGE, showClose: false })
      }.width('100%')
      if (this.feedback !== '') Text(this.feedback).fontSize(14).fontColor(this.tokens.Warning)
      if (this.busy) Text(this.i18n.text('Loading…')).fontSize(14).fontColor(this.tokens.TextSecondary)
      if (!this.busy && this.lines.length === 0 && this.feedback === '') {
        Text(this.files.length === 0 ? this.i18n.text('No changes to review.') : this.i18n.text('No text changes in this file.'))
          .fontSize(14).fontColor(this.tokens.TextSecondary).padding(20)
      }
      List() {
        LazyForEach(this.source, (line: DiffLine) => ListItem() { DiffLineRow({ line: line }) }, (line: DiffLine): string => line.key)
      }.width('100%').layoutWeight(1).cachedCount(20).scrollBar(BarState.Auto)
      if (this.nextOffset !== null || (this.loaded?.nextCursor && this.loadNext !== undefined)) {
        Button(this.i18n.text('Load more')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
          .enabled(!this.busy).onClick((): void => { void this.more(); })
      }
      if (this.truncated) Text(this.i18n.text('The server truncated this diff.')).fontSize(13).fontColor(this.tokens.TextSecondary)
    }.width('100%').height('100%').padding(12).alignItems(HorizontalAlign.Start)
  }

  build() {
    Row({ space: 0 }) {
      Column() { this.diffContent() }.layoutWeight(1).height('100%')
      if (this.pageWidth >= 840 && this.indexOpen) {
        Column() { this.fileIndex() }.width(280).height('100%').border({ width: { left: 1 }, color: this.tokens.Border })
      }
    }.width('100%').height('100%').alignItems(VerticalAlign.Top)
      .onAreaChange((_old: Area, next: Area): void => { this.pageWidth = Number(next.width); })
  }
}
