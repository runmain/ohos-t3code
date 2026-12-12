import { LocalizationManager } from '../../../wiring/LocalizationManager';
import { MessageAttachmentView } from './MessageAttachmentView';
import { CommandOutput } from './CommandOutput';
import { RuntimeBridge } from '../../../bridge/RuntimeBridge';
import { WorkEntry, WorkImage } from '../../../bridge/ChatMessages';
import { ThemeTokens } from '../../../wiring/ThemeManager';
import { pasteboard } from '@kit.BasicServicesKit';

interface ToolImageResult { images?: WorkImage[] }

export function visibleWorkImages(work: WorkEntry[], recovered?: Map<string, WorkImage[]>): WorkImage[] {
  const images: WorkImage[] = [];
  const seen = new Set<string>();
  for (const entry of work) {
    if (entry.kind === 'reasoning') continue;
    for (const image of (entry.images ?? []).concat(recovered?.get(entry.key) ?? [])) {
      const key = JSON.stringify([image.threadId, image.source, image.itemId ?? (image.source ? '' : image.key), image.index]);
      if (seen.has(key)) continue;
      seen.add(key);
      images.push(image);
    }
  }
  return images;
}

@ComponentV2
export struct CollapsibleWorkLog {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param environmentId: string = '';
  @Param threadId: string = '';
  @Param workspaceRoot: string = '';
  @Param galleryPrefix: string = '';
  @Param openGallery: (key: string) => void = () => {};
  @Param imagesDiscovered: (images: Map<string, WorkImage[]>) => void = () => {};
  @Param work: WorkEntry[] = [];
  @Param activity: WorkEntry[] = [];
  @Param live: boolean = false;
  @Param expanded: boolean = false;
  @Param expandedEntries: string[] = [];
  @Event toggleEntry: (key: string) => void = () => {};
  @Event toggle: () => void = () => {};
  @Event revealed: () => void = () => {};
  @Local recoveredImages: Map<string, WorkImage[]> = new Map<string, WorkImage[]>();
  @Local discoveryFailed: boolean = false;
  private visible: boolean = false;
  private generation: number = 0;
  private discovered: Set<string> = new Set<string>();
  private queued: Array<() => void> = [];

  aboutToDisappear(): void {
    this.visible = false;
    this.invalidateImages();
  }

  @Monitor('work')
  updated(): void { this.discoverImages(); }

  @Monitor('bridge', 'environmentId', 'threadId', 'workspaceRoot', 'galleryPrefix')
  changed(): void {
    this.invalidateImages();
    this.discoverImages();
  }

  private invalidateImages(): void {
    this.generation++;
    this.queued.forEach((cancel: () => void): void => cancel());
    this.queued = [];
    this.discovered.clear();
    if (this.recoveredImages.size > 0) {
      this.recoveredImages = new Map<string, WorkImage[]>();
      this.imagesDiscovered(this.recoveredImages);
    }
    this.discoveryFailed = false;
  }

  private discoverImages(): void {
    const bridge = this.bridge;
    if (!bridge || !this.visible) return;
    const generation = this.generation;
    for (const entry of this.work) {
      if (entry.kind !== 'dynamic_tool' || entry.status !== 'completed' || !entry.outputRequest || this.discovered.has(entry.key)) continue;
      this.discovered.add(entry.key);
      const input = entry.outputRequest;
      this.queued.push(bridge.scheduleImage((release: () => void): void => {
        void bridge.developer<ToolImageResult>({ kind: 'command-output', environmentId: this.environmentId, input })
          .then((result: ToolImageResult): void => {
            if (generation !== this.generation) return;
            if (!result.images?.length) return;
            const recovered = new Map<string, WorkImage[]>(this.recoveredImages);
            recovered.set(entry.key, result.images);
            this.recoveredImages = recovered;
            this.imagesDiscovered(this.recoveredImages);
          }).catch((): void => {
            if (generation !== this.generation) return;
            this.discovered.delete(entry.key);
            this.discoveryFailed = true;
          }).finally(release);
      }));
    }
  }

  private summaryEntries(): WorkEntry[] {
    if (this.live) return this.activity;
    const lines: WorkEntry[] = [];
    const operations: WorkEntry[] = [];
    let reasoningCount = 0;
    let summary: WorkEntry | undefined = undefined;
    for (const entry of this.work) {
      if (entry.kind !== 'reasoning') operations.push(entry);
      else { reasoningCount++; summary = entry; }
    }
    if (summary && operations.length === 0) {
      const status = this.work.some((entry: WorkEntry): boolean => entry.status === 'running') ? 'running' : 'completed';
      lines.push({ key: 'reasoning-summary', kind: 'reasoning-count', label: 'Reasoning', detail: String(reasoningCount), status });
    } else if (summary && summary.status === 'running') lines.push(summary);
    if (operations.length === 1) lines.push(operations[0]);
    if (operations.length > 1) {
      const commands = operations.every((entry: WorkEntry): boolean => entry.kind === 'command_execution');
      lines.push({ key: 'count', kind: commands ? 'commands' : 'operations', detail: String(operations.length), label: '',
        status: operations.some((entry: WorkEntry): boolean => entry.status === 'failed') ? 'failed' : 'completed' });
    }
    return lines;
  }

  private activityTitle(entry: WorkEntry): string {
    if (entry.kind === 'reasoning') {
      if (entry.label === 'Waiting' || entry.label === 'Starting…') return this.i18n.text(entry.label);
      return this.i18n.text(entry.status === 'running' ? 'Thinking' : 'Reasoning');
    }
    if (entry.kind === 'reasoning-count') return this.i18n.text('Reasoning') + ' · ' + entry.detail + ' · ' + this.i18n.text(entry.status);
    if (entry.kind === 'subagent') return this.i18n.text(entry.label) + ' · ' + entry.detail;
    if (entry.kind === 'command_execution' && entry.status === 'running') {
      if (entry.program) return this.i18n.text('Running %1$s', [entry.program]);
      if (entry.label === 'Command' || entry.label === 'Run command') return this.i18n.text('Running command');
    }
    let title = this.i18n.text(entry.label);
    if (entry.kind === 'commands') title = this.i18n.text('%1$s commands', [entry.detail]);
    if (entry.kind === 'operations') title = this.i18n.text('%1$s operations', [entry.detail]);
    return entry.status === 'failed' ? title + ' · ' + this.i18n.text('failed') : title;
  }

  private entryTitle(entry: WorkEntry): string {
    if (entry.kind === 'reasoning') return this.activityTitle(entry);
    return entry.summary || this.i18n.text(entry.label);
  }

  private hasOperations(): boolean {
    return this.work.some((entry: WorkEntry): boolean => entry.kind !== 'reasoning');
  }

  private imageRows(): WorkImage[][] {
    const images = visibleWorkImages(this.work, this.recoveredImages);
    const rows: WorkImage[][] = [];
    for (let index = 0; index < images.length; index += 2) rows.push(images.slice(index, index + 2));
    return rows;
  }

  private imageCount(rows: WorkImage[][]): number {
    return rows.reduce((count: number, row: WorkImage[]): number => count + row.length, 0);
  }

  private canExpand(entry: WorkEntry): boolean {
    return entry.kind !== 'reasoning' && (entry.detail !== '' || !!entry.output || entry.outputRequest !== undefined);
  }

  private copyEntry(entry: WorkEntry): void {
    const text = [entry.detail, entry.output].filter((value: string | undefined): boolean => value !== undefined && value !== '').join('\n\n');
    if (text === '') return;
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    pasteboard.getSystemPasteboard().setData(data).catch((): void => {});
  }

  @Builder summaryLine(entry: WorkEntry) {
    Row({ space: 8 }) {
      if (entry.kind === 'command_execution' || entry.kind === 'commands') {
        Text('>_').width(18).fontSize(14).fontFamily('monospace').fontColor(this.tokens.TextSecondary).accessibilityLevel('no')
      } else {
        SymbolGlyph(entry.kind?.startsWith('reasoning') ? $r('sys.symbol.AI_deep_thinking') : entry.kind === 'subagent' ?
          $r('sys.symbol.dot_grid_1x2') : $r('sys.symbol.code_square')).width(18).fontSize(16)
          .fontColor([this.tokens.TextSecondary]).accessibilityLevel('no')
      }
      Text(this.activityTitle(entry)).fontSize(13).lineHeight(21).fontColor(entry.status === 'failed' ? this.tokens.Error : this.tokens.TextSecondary)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
    }.width('100%')
  }

  @Builder entryDetails(entry: WorkEntry) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(this.i18n.text(entry.status) + (entry.exitCode === undefined ? '' : this.i18n.text(' · Exit %1$s', [String(entry.exitCode)])) +
          (entry.duration === undefined ? '' : this.i18n.text(' · %1$s s', [(entry.duration / 1_000).toFixed(1)])))
          .fontSize(12).fontColor(entry.status === 'failed' ? this.tokens.Error : this.tokens.TextSecondary).layoutWeight(1)
        Button(this.i18n.text('Copy')).fontSize(12).buttonStyle(ButtonStyleMode.TEXTUAL).constraintSize({ minHeight: 36 })
          .accessibilityText(this.i18n.text('Copy')).onClick((): void => this.copyEntry(entry))
      }.width('100%')
      if (entry.detail !== '') Text(entry.detail).fontFamily('monospace').fontSize(12).lineHeight(19)
        .fontColor(this.tokens.TextPrimary).wordBreak(WordBreak.BREAK_WORD).copyOption(CopyOptions.LocalDevice)
      if (entry.output || entry.outputRequest !== undefined) {
        Text(this.i18n.text('Output')).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.tokens.TextSecondary)
        Scroll() {
          Column() {
            if (entry.outputRequest !== undefined) {
              CommandOutput({ bridge: this.bridge, environmentId: this.environmentId, threadId: entry.outputRequest.threadId,
                itemId: entry.outputRequest.itemId, status: entry.status })
            } else {
              Text(entry.output ?? '').fontFamily('monospace').fontSize(12).lineHeight(19)
                .fontColor(this.tokens.TextPrimary).wordBreak(WordBreak.BREAK_WORD).copyOption(CopyOptions.LocalDevice)
            }
          }.width('100%').alignItems(HorizontalAlign.Start)
        }.width('100%').constraintSize({ maxHeight: 200 }).scrollBar(BarState.Auto)
          .nestedScroll({ scrollForward: NestedScrollMode.SELF_FIRST, scrollBackward: NestedScrollMode.SELF_FIRST })
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12)
      .backgroundColor(this.tokens.Card).borderRadius(10).margin({ bottom: 8 })
  }

  @Builder imageGallery(rows: WorkImage[][]) {
    Column({ space: 10 }) {
      ForEach(rows, (images: WorkImage[]) => {
        Row({ space: 10 }) {
          ForEach(images, (image: WorkImage) => {
            Column() {
              MessageAttachmentView({ bridge: this.bridge, environmentId: this.environmentId, threadId: image.threadId ?? this.threadId,
                workspaceRoot: this.workspaceRoot, markdownSource: image.source ?? '', toolItemId: image.itemId ?? '', toolImageIndex: image.index ?? 0,
                tile: this.imageCount(rows) > 1, galleryKey: `work:${this.environmentId}:${this.threadId}:${this.galleryPrefix}:${image.key}`, openGallery: this.openGallery,
                attachment: { id: image.key, name: image.name, type: 'image', mimeType: 'image/*', sizeBytes: 0 } })
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          }, (image: WorkImage): string => image.key)
          if (images.length === 1 && this.imageCount(rows) > 1) Blank().layoutWeight(1)
        }.width('100%').alignItems(VerticalAlign.Top)
      }, (images: WorkImage[]): string => JSON.stringify([rows.length > 1, images]))
    }.width('100%').constraintSize({ maxWidth: 640 }).alignItems(HorizontalAlign.Start).padding({ bottom: 8 })
  }

  @Builder entryHeader(entry: WorkEntry) {
    Row({ space: 8 }) {
      if (entry.kind === 'command_execution') {
        Text('>_').width(18).fontSize(13).fontFamily('monospace').fontColor(this.tokens.TextSecondary).accessibilityLevel('no')
      } else {
        SymbolGlyph(entry.kind?.startsWith('reasoning') ? $r('sys.symbol.AI_deep_thinking') : $r('sys.symbol.code_square'))
          .width(18).fontSize(15).fontColor([this.tokens.TextSecondary]).accessibilityLevel('no')
      }
      Text(this.entryTitle(entry)).fontSize(13).lineHeight(20).layoutWeight(1)
        .fontColor(entry.status === 'failed' ? this.tokens.Error : this.tokens.TextSecondary)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      if (this.canExpand(entry)) {
        SymbolGlyph(this.expandedEntries.includes(entry.key) ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right'))
          .fontSize(10).fontColor([this.tokens.TextSecondary]).accessibilityLevel('no')
      }
    }.width('100%').constraintSize({ minHeight: 44 }).padding({ left: 8, right: 8 })
      .accessibilityDescription(this.canExpand(entry) ?
        (this.expandedEntries.includes(entry.key) ? this.i18n.text('Show less') : this.i18n.text('Expand')) : '')
      .onClick((): void => { if (this.canExpand(entry)) this.toggleEntry(entry.key); })
  }

  @Builder details() {
    Column() {
      Repeat<WorkEntry>(this.work.filter((entry: WorkEntry): boolean => entry.kind !== 'reasoning')).each((row: RepeatItem<WorkEntry>) => {
        Column() {
          this.entryHeader(row.item)
          if (this.expandedEntries.includes(row.item.key) && this.canExpand(row.item)) this.entryDetails(row.item)
        }.width('100%').alignItems(HorizontalAlign.Start)
      }).key((entry: WorkEntry): string => entry.key)
    }.width('100%').padding({ left: 6, right: 6 })
      .border({ width: { left: 1 }, color: this.tokens.Border })
      .onAreaChange((_old: Area, area: Area): void => { if (Number(area.height) > 0) this.revealed(); })
  }

  @Builder disclosure() {
      Row({ space: 8 }) {
        Column({ space: 4 }) {
          ForEach(this.summaryEntries(), (entry: WorkEntry) => {
            this.summaryLine(entry)
          }, (entry: WorkEntry): string => JSON.stringify([entry.key, entry.kind, entry.status, this.activityTitle(entry)]))
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        if (this.hasOperations()) {
          SymbolGlyph(this.expanded ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right')).fontSize(11)
            .fontColor([this.tokens.TextSecondary]).accessibilityLevel('no')
        }
      }.width('100%').constraintSize({ minHeight: 44 }).padding({ right: 4 })
        .accessibilityDescription(!this.hasOperations() ? '' : this.expanded ? this.i18n.text('Hide work log (%1$s)', [String(this.work.length)]) :
          this.i18n.text('Show work log (%1$s)', [String(this.work.length)]))
        .onClick((): void => { if (this.hasOperations()) this.toggle(); })
  }

  build() {
    Column({ space: 6 }) {
      this.disclosure()
      if (this.recoveredImages.size > 0 || this.work.some((entry: WorkEntry): boolean => entry.kind !== 'reasoning' && !!entry.images?.length)) {
        this.imageGallery(this.imageRows())
      }
      if (this.discoveryFailed) Button(this.i18n.text('Image unavailable · Retry')).fontSize(12)
        .buttonStyle(ButtonStyleMode.TEXTUAL).constraintSize({ minHeight: 44 })
        .onClick((): void => { this.discoveryFailed = false; this.discoverImages(); })
      if (this.expanded) this.details()
    }.width('100%').alignItems(HorizontalAlign.Start)
      .onVisibleAreaChange([0.0, 0.01], (isExpanding: boolean, currentRatio: number): void => {
        this.visible = isExpanding || currentRatio > 0;
        if (this.visible) this.discoverImages();
      })
  }
}
