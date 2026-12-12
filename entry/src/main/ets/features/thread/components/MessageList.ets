import { RuntimeBridge } from '../../../bridge/RuntimeBridge';
import { AnswerValue, HandoffTarget, TimelineRow, ThreadRef, WorkImage, MarkdownBlock, MarkdownCell, MarkdownListItem,
  MarkdownRow, MarkdownSpan, MarkdownToken } from '../../../bridge/ChatMessages';
import { ListSource } from '../ListSource';
import { ApprovalCard } from './ApprovalCard';
import { AssistantMessageBubble } from './AssistantMessageBubble';
import { CollapsibleWorkLog, visibleWorkImages } from './CollapsibleWorkLog';
import { HandoffCard } from './HandoffCard';
import { UserInputCard } from './UserInputCard';
import { ThemeTokens } from '../../../wiring/ThemeManager';
import { LocalizationManager } from '../../../wiring/LocalizationManager';
import { UserMessageBubble } from './UserMessageBubble';
import { HtmlReportView } from './HtmlReportView';
import { GalleryImage, ImageGallery, sameGallerySource } from './ImageGallery';
import { formatTurnCompletedAt, formatTurnDuration, formatTurnStart } from '../turnMetadata';

@ObservedV2
class MessageCell {
  key: string;
  @Trace row: TimelineRow;
  @Trace expanded: boolean = false;
  @Trace expandedEntries: string[] = [];
  revealPending: boolean = false;
  recoveredImages?: Map<string, WorkImage[]>;
  images?: GalleryImage[];
  constructor(row: TimelineRow) { this.key = row.key; this.row = row; }
}

@ComponentV2
export struct MessageList {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param environmentId: string = '';
  @Param threadId: string = '';
  @Param workspaceRoot: string = '';
  @Param openThread: (thread: ThreadRef) => void = () => {};
  @Param rows: TimelineRow[] = [];
  @Param hasEarlier: boolean = false;
  @Param historyBusy: boolean = false;
  @Param canLoadHistory: boolean = false;
  @Param loadHistory: () => void = () => {};
  @Param canOperate: boolean = false;
  @Param canAdminister: boolean = false;
  @Param active: boolean = false;
  @Param jump: number = 0;
  @Param approval: (id: string, decision: string) => Promise<boolean> = async () => false;
  @Param input: (id: string, answers: AnswerValue[], dismiss: boolean) => Promise<boolean> = async () => false;
  @Param loadDestinations: (link: boolean) => Promise<HandoffTarget[]> = async () => [];
  @Param handoff: (id: string, link: boolean, decline: boolean, to: string, project: string, address: string, code: string) => Promise<boolean> = async () => false;
  @Local galleryOpen: boolean = false;
  @Local galleryIndex: number = 0;
  @Local galleryKey: string = '';
  @Local galleryItems: GalleryImage[] = [];
  @Local now: number = Date.now();
  private source: ListSource<MessageCell> = new ListSource<MessageCell>();
  private cells: MessageCell[] = [];
  // update() retains the row object for the same key and revision; evicted rows can be collected.
  private scopedRows: WeakMap<TimelineRow, TimelineRow> = new WeakMap<TimelineRow, TimelineRow>();
  private scroller: Scroller = new Scroller();
  private atEnd: boolean = true;
  private timer: number = -1;
  private mounted: boolean = false;
  private runningSince: number | undefined = undefined;

  aboutToAppear(): void { this.mounted = true; this.update(); }

  aboutToDisappear(): void { this.mounted = false; this.stopTimer(); }

  @Monitor('jump')
  jumpToLatest(): void {
    this.atEnd = true;
    this.scroller.scrollEdge(Edge.Bottom);
  }

  @Monitor('bridge', 'environmentId', 'threadId', 'workspaceRoot')
  galleryContextChanged(): void {
    this.closeGallery();
    for (const cell of this.cells) {
      cell.images = undefined;
      cell.recoveredImages = undefined;
    }
  }

  @Monitor('rows')
  update(): void {
    const prior = new Map<string, MessageCell>();
    this.cells.forEach((cell: MessageCell): void => { prior.set(cell.key, cell); });
    const changed: number[] = [];
    let galleryChanged = this.rows.length !== this.cells.length;
    let runningSince: number | undefined = undefined;
    const next = this.rows.map((row: TimelineRow, index: number): MessageCell => {
      if (row.turnRunningSince !== undefined) runningSince = row.turnRunningSince;
      const kept = prior.get(row.key);
      if (kept === undefined || kept !== this.cells[index]) galleryChanged = true;
      if (kept === undefined) return new MessageCell(row);
      if (row.revision !== kept.row.revision || row.text !== kept.row.text) {
        kept.row = row;
        changed.push(index);
        if (!this.galleryOpen) kept.images = undefined;
        else if (this.updateImages(kept)) galleryChanged = true;
      }
      return kept;
    });
    this.cells = next;
    this.source.replace(next, (cell: MessageCell): string => cell.key);
    changed.forEach((index: number): void => this.source.change(index));
    if (this.atEnd && next.length > 0) this.scroller.scrollToIndex(next.length - 1 + (this.hasEarlier ? 1 : 0), false, ScrollAlign.END);
    if (this.galleryOpen && galleryChanged) this.rebuildGallery(this.galleryKey);
    if (this.runningSince !== runningSince) {
      this.stopTimer();
      this.runningSince = runningSince;
    }
    this.syncTimer();
  }

  @Monitor('active', 'galleryOpen')
  syncTimer(): void {
    if (!this.mounted || !this.active || this.galleryOpen || this.runningSince === undefined) {
      this.stopTimer();
      return;
    }
    if (this.timer >= 0) return;
    this.now = Date.now();
    this.timer = setTimeout((): void => {
      this.timer = -1;
      this.syncTimer();
    }, 5000);
  }

  private stopTimer(): void {
    if (this.timer < 0) return;
    clearTimeout(this.timer);
    this.timer = -1;
  }

  private scopedSpans(spans: MarkdownSpan[], rowKey: string): MarkdownSpan[] {
    return spans.map((span: MarkdownSpan): MarkdownSpan => ({ key: `${rowKey}:${span.key}`, text: span.text,
      bold: span.bold, italic: span.italic, strike: span.strike, code: span.code, url: span.url }));
  }

  private scopedBlocks(blocks: MarkdownBlock[], rowKey: string): MarkdownBlock[] {
    return blocks.map((block: MarkdownBlock): MarkdownBlock => {
      const scoped: MarkdownBlock = { key: `${rowKey}:${block.key}`, kind: block.kind, source: block.source, spans: block.spans,
        level: block.level, text: block.text, language: block.language, tokens: block.tokens, blocks: block.blocks,
        ordered: block.ordered, start: block.start, items: block.items, rows: block.rows };
      if (block.spans !== undefined) scoped.spans = this.scopedSpans(block.spans, rowKey);
      if (block.tokens !== undefined) {
        scoped.tokens = block.tokens.map((token: MarkdownToken): MarkdownToken => ({ key: `${rowKey}:${token.key}`, text: token.text, kind: token.kind }));
      }
      if (block.blocks !== undefined) scoped.blocks = this.scopedBlocks(block.blocks, rowKey);
      if (block.items !== undefined) {
        scoped.items = block.items.map((item: MarkdownListItem): MarkdownListItem => ({ key: `${rowKey}:${item.key}`,
          blocks: this.scopedBlocks(item.blocks, rowKey), checked: item.checked }));
      }
      if (block.rows !== undefined) {
        scoped.rows = block.rows.map((row: MarkdownRow): MarkdownRow => ({ key: `${rowKey}:${row.key}`,
          cells: row.cells.map((cell: MarkdownCell): MarkdownCell => ({ key: `${rowKey}:${cell.key}`,
            spans: this.scopedSpans(cell.spans, rowKey) })) }));
      }
      return scoped;
    });
  }

  private scopedRow(row: TimelineRow): TimelineRow {
    const cached = this.scopedRows.get(row);
    if (cached) return cached;
    const scoped: TimelineRow = { key: row.key, revision: row.revision, kind: row.kind, text: row.text, blocks: this.scopedBlocks(row.blocks, row.key),
      attachments: row.attachments, streaming: row.streaming, work: row.work, attribution: row.attribution, guestName: row.guestName,
      label: row.label, status: row.status, activity: row.activity, render: row.render, action: row.action, task: row.task };
    this.scopedRows.set(row, scoped);
    return scoped;
  }

  private addBlockImages(blocks: MarkdownBlock[], rowKey: string, result: GalleryImage[]): void {
    for (const block of blocks) {
      if (block.kind === 'image') result.push({ key: `markdown:${this.environmentId}:${this.threadId}:${rowKey}:${block.key}`,
        name: block.text ?? '', environmentId: this.environmentId, threadId: this.threadId,
        workspaceRoot: this.workspaceRoot, markdownSource: block.source ?? '' });
      if (block.blocks) this.addBlockImages(block.blocks, rowKey, result);
      for (const item of block.items ?? []) this.addBlockImages(item.blocks, rowKey, result);
    }
  }

  private updateImages(cell: MessageCell): boolean {
    const row = cell.row;
    const images: GalleryImage[] = [];
    if (row.kind === 'assistant') this.addBlockImages(row.blocks, row.key, images);
    for (const attachment of row.attachments ?? []) {
      if (attachment.type !== 'image') continue;
      images.push({ key: `attachment:${this.environmentId}:${row.key}:${attachment.id}`, name: attachment.name,
        environmentId: this.environmentId, threadId: this.threadId, workspaceRoot: this.workspaceRoot,
        attachmentId: attachment.id, fileName: attachment.name, mimeType: attachment.mimeType });
    }
    if (row.kind === 'work') {
      for (const image of visibleWorkImages(row.work, cell.recoveredImages)) {
        images.push({ key: `work:${this.environmentId}:${this.threadId}:${row.key}:${image.key}`,
          name: image.name, environmentId: this.environmentId, threadId: image.threadId ?? this.threadId,
          workspaceRoot: this.workspaceRoot, markdownSource: image.source ?? '',
          toolItemId: image.itemId ?? '', toolImageIndex: image.index ?? 0 });
      }
    }
    const previous = cell.images;
    if (previous && previous.length > 0 && images.length > 0) {
      const byKey = new Map<string, GalleryImage>();
      for (const item of previous) byKey.set(item.key, item);
      images.forEach((item: GalleryImage, index: number): void => {
        const prior = byKey.get(item.key);
        if (prior && prior.name === item.name && sameGallerySource(prior, item)) images[index] = prior;
      });
    }
    if (previous && previous.length === images.length && images.every((item: GalleryImage, i: number): boolean => item === previous[i])) {
      return false;
    }
    cell.images = images;
    return true;
  }

  private rebuildGallery(key: string): void {
    const items: GalleryImage[] = [];
    const pages = new Map<string, number>();
    const markdown = new Map<string, number>();
    for (const cell of this.cells) {
      if (!cell.images) this.updateImages(cell);
      for (const item of cell.images ?? []) {
        if (pages.has(item.key)) continue;
        if (cell.row.kind === 'assistant' && item.markdownSource) {
          const alias = markdown.get(item.markdownSource);
          if (alias !== undefined) {
            // Keep the tapped occurrence as the page owner when older history brings another copy.
            if (item.key === key) items[alias] = item;
            pages.set(item.key, alias);
            continue;
          }
          markdown.set(item.markdownSource, items.length);
        }
        pages.set(item.key, items.length);
        items.push(item);
      }
    }
    const current = this.galleryItems[this.galleryIndex];
    let selected = pages.get(key);
    if (selected === undefined && this.galleryOpen && current?.key.startsWith('markdown:') && current.markdownSource) {
      selected = markdown.get(current.markdownSource);
    }
    if (selected === undefined) { this.closeGallery(); return; }
    if (items.length !== this.galleryItems.length || items.some((item: GalleryImage, i: number): boolean => item !== this.galleryItems[i])) {
      this.galleryItems = items;
    }
    this.galleryIndex = selected;
    this.galleryKey = items[selected].key;
  }

  private openGallery(key: string): void {
    this.rebuildGallery(key);
    this.galleryOpen = this.galleryKey !== '';
  }

  private closeGallery(): void {
    this.galleryOpen = false;
    this.galleryKey = '';
    this.galleryIndex = 0;
    if (this.galleryItems.length > 0) this.galleryItems = [];
  }

  private galleryIndexChanged(index: number): void {
    const item = this.galleryItems[index];
    if (item === undefined) return;
    this.galleryIndex = index;
    this.galleryKey = item.key;
  }

  private recovered(cell: MessageCell, images: Map<string, WorkImage[]>): void {
    cell.recoveredImages = images;
    if (!this.galleryOpen) cell.images = undefined;
    else if (this.updateImages(cell)) this.rebuildGallery(this.galleryKey);
  }

  private toggleEntry(cell: MessageCell, key: string): void {
    if (!cell.row.work.some((entry): boolean => entry.key === key && entry.kind !== 'reasoning')) return;
    cell.expandedEntries = cell.expandedEntries.includes(key) ?
      cell.expandedEntries.filter((value: string): boolean => value !== key) : [...cell.expandedEntries, key];
    this.atEnd = false;
  }

  private turnDurationLabel(row: TimelineRow): string {
    const duration = this.i18n.text('Duration: %1$s', [formatTurnDuration(row.turnDurationMs ?? 0, this.i18n.language)]);
    return row.turnCompletedAt === undefined ? duration : `${formatTurnCompletedAt(row.turnCompletedAt ?? 0)}  ${duration}`;
  }

  @Builder turnMeta(cell: MessageCell) {
    if (cell.row.turnStartedAt !== undefined) {
      Text(formatTurnStart(cell.row.turnStartedAt, this.i18n.language)).fontSize(11).fontColor(this.tokens.TextSecondary)
    }
    if (cell.row.turnDurationMs !== undefined) {
      Text(this.turnDurationLabel(cell.row))
        .fontSize(11).fontColor(this.tokens.TextSecondary)
    } else if (cell.row.turnRunningSince !== undefined && this.active) {
      Text(this.i18n.text('Running for %1$s', [formatTurnDuration(this.now - cell.row.turnRunningSince, this.i18n.language)]))
        .fontSize(11).fontColor(this.tokens.TextSecondary)
    }
  }

  @Builder gallery() {
    ImageGallery({ bridge: this.bridge, items: this.galleryItems, index: this.galleryIndex,
      onIndex: (index: number): void => this.galleryIndexChanged(index), onClose: (): void => this.closeGallery() })
  }

  @Builder row(cell: MessageCell) {
    if (cell.row.kind === 'user') {
      UserMessageBubble({ row: cell.row, bridge: this.bridge, environmentId: this.environmentId, openGallery: (key: string): void => this.openGallery(key) })
    } else if (cell.row.kind === 'assistant') {
      AssistantMessageBubble({ row: this.scopedRow(cell.row), bridge: this.bridge, environmentId: this.environmentId, threadId: this.threadId, workspaceRoot: this.workspaceRoot,
        openGallery: (key: string): void => this.openGallery(key) })
    } else if (cell.row.kind === 'html' && cell.row.render !== undefined) {
      HtmlReportView({ render: cell.row.render, bridge: this.bridge, environmentId: this.environmentId })
    } else if (cell.row.kind === 'work') {
      CollapsibleWorkLog({ work: cell.row.work, activity: cell.row.activity ?? [], live: cell.row.streaming, expanded: cell.expanded,
        expandedEntries: cell.expandedEntries, toggleEntry: (key: string): void => this.toggleEntry(cell, key),
        toggle: (): void => { cell.expanded = !cell.expanded; cell.revealPending = cell.expanded; if (cell.expanded) this.atEnd = false; },
        revealed: (): void => {
          if (!cell.revealPending) return;
          cell.revealPending = false;
          const index = this.cells.findIndex((value: MessageCell): boolean => value.key === cell.key);
          if (index >= 0) this.scroller.scrollToIndex(index + (this.hasEarlier ? 1 : 0), false, ScrollAlign.START);
        },
        openGallery: (key: string): void => this.openGallery(key),
        imagesDiscovered: (images: Map<string, WorkImage[]>): void => this.recovered(cell, images),
        galleryPrefix: cell.key,
        bridge: this.bridge, environmentId: this.environmentId,
        threadId: this.threadId, workspaceRoot: this.workspaceRoot })
    } else if (cell.row.kind === 'task') {
      Button({ type: ButtonType.Normal }) {
        Column({ space: 6 }) {
          Row({ space: 8 }) {
            Text(this.i18n.text('Subtask')).fontSize(12).fontColor(this.tokens.TextSecondary)
            Text(this.i18n.text(cell.row.task?.status ?? '')).fontSize(12).fontColor(this.tokens.Primary)
          }
          Text(cell.row.task?.title ?? '').fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.tokens.TextPrimary)
            .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          if (cell.row.task?.detail) Text(cell.row.task.detail).fontSize(13).fontColor(this.tokens.TextSecondary)
            .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.alignItems(HorizontalAlign.Start).width('100%').padding(12)
      }.width('100%').buttonStyle(ButtonStyleMode.NORMAL).constraintSize({ minHeight: 56 })
        .onClick((): void => { if (cell.row.task?.thread !== undefined) this.openThread(cell.row.task.thread); })
    } else if (cell.row.kind === 'mcpApp') {
      Column({ space: 4 }) {
        Text('MCP App').fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.tokens.Primary)
        Text(cell.row.text).fontSize(15).fontColor(this.tokens.TextPrimary).copyOption(CopyOptions.LocalDevice)
      }.width('100%').alignItems(HorizontalAlign.Start).padding(12).backgroundColor(this.tokens.Card).borderRadius(12)
    } else if (cell.row.kind === 'notice') {
      Column({ space: 4 }) {
        if (cell.row.label) Text(this.i18n.text(cell.row.label) + (cell.row.status ? ' · ' + this.i18n.text(cell.row.status) : ''))
          .fontSize(13).fontColor(this.tokens.TextSecondary)
        if (cell.row.text) Text(cell.row.text).fontSize(14).fontColor(this.tokens.TextSecondary)
          .copyOption(CopyOptions.LocalDevice)
      }.width('100%').alignItems(HorizontalAlign.Start)
    } else if (cell.row.action?.kind === 'approval') {
      ApprovalCard({ request: cell.row.action, canRespond: this.canOperate,
        respond: (decision: string): Promise<boolean> => this.approval(cell.row.action?.id ?? '', decision) })
    } else if (cell.row.action?.kind === 'input') {
      UserInputCard({ request: cell.row.action, canRespond: this.canOperate,
        respond: (answers: AnswerValue[], dismiss: boolean): Promise<boolean> => this.input(cell.row.action?.id ?? '', answers, dismiss) })
    } else if (cell.row.action !== undefined) {
      HandoffCard({ request: cell.row.action, canRespond: cell.row.action.kind === 'link' ? this.canAdminister : this.canOperate,
        load: (): Promise<HandoffTarget[]> => this.loadDestinations(cell.row.action?.kind === 'link'),
        respond: (decline: boolean, to: string, project: string, address: string, code: string): Promise<boolean> =>
          this.handoff(cell.row.action?.id ?? '', cell.row.action?.kind === 'link', decline, to, project, address, code) })
    }
  }

  build() {
    Column() {
      List({ space: 14, scroller: this.scroller, initialIndex: Math.max(0, this.rows.length - 1 + (this.hasEarlier ? 1 : 0)) }) {
      if (this.hasEarlier) {
        ListItem() {
          Row() {
            Button(this.historyBusy ? this.i18n.text('Loading…') : this.i18n.text('Load earlier messages'))
            .height(36).borderRadius(18).fontSize(13).fontColor(this.tokens.TextSecondary).buttonStyle(ButtonStyleMode.NORMAL)
            .enabled(!this.historyBusy && this.canLoadHistory).onClick((): void => { this.atEnd = false; this.loadHistory(); })
          }.width('100%').height(44).justifyContent(FlexAlign.Center)
        }
      }
      LazyForEach(this.source, (cell: MessageCell) => {
        ListItem() {
          Column({ space: 2 }) {
            this.row(cell)
            this.turnMeta(cell)
          }.width('100%').alignItems(cell.row.kind === 'user' ? HorizontalAlign.End : HorizontalAlign.Start)
        }
      }, (cell: MessageCell): string => cell.key)
      }.width('100%').height('100%').cachedCount(6).scrollBar(BarState.Auto).maintainVisibleContentPosition(true)
        .padding({ top: 8, bottom: 8, right: 8 }).onScrollIndex((_start: number, end: number): void => {
          this.atEnd = end >= this.source.totalCount() - 1 + (this.hasEarlier ? 1 : 0);
        })
    }.width('100%').height('100%').bindContentCover($$this.galleryOpen, this.gallery(), {
      onDisappear: (): void => this.closeGallery() })
  }
}
