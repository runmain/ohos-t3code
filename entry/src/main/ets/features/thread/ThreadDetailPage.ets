import { LocalizationManager } from '../../wiring/LocalizationManager';
import { AnswerValue, ChatCommand, ChildTask, EnvironmentModels, HandoffTarget, ModelChoice, ThreadDetailSnapshot, ThreadRef } from '../../bridge/ChatMessages';
import { RuntimeBridge, RuntimeState } from '../../bridge/RuntimeBridge';
import { threadToolProjectId } from '../../bridge/ThreadSnapshots';
import { ComposerView } from '../composer/ComposerView';
import { MessageList } from './components/MessageList';
import ShareAdapter from '../../platform/ShareAdapter';
import { ThemeTokens } from '../../wiring/ThemeManager';

@ComponentV2
export struct ThreadDetailPage {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param state: RuntimeState = new RuntimeState();
  @Param thread: ThreadRef | undefined = undefined;
  @Param shown: boolean = true;
  @Param taskSidebar: boolean = false;
  @Param openThread: (thread: ThreadRef) => void = () => {};
  @Param back: () => void = () => {};
  @Param openTools: (name: string, environmentId: string, threadId: string, cwd: string, turnCount: number, projectId?: string) => void = () => {};
  @Local detail: ThreadDetailSnapshot | undefined = undefined;
  @Local feedback: string = '';
  @Local jump: number = 0;
  @Local manage: boolean = false;
  @Local inspectorOpen: boolean = false;
  @Local inspectorSheet: boolean = false;
  @Local tasksExpanded: boolean = false;
  private pendingTool: string = '';
  private pendingManagement: boolean = false;
  private pendingChild: ThreadRef | undefined = undefined;
  @Local editTitle: string = '';
  @Local historyBusy: boolean = false;
  @Local manageBusy: boolean = false;
  private watchId: number = 0;
  private sharing = new ShareAdapter();
  private visible: boolean = false;
  private visited: boolean = false;

  aboutToAppear(): void {
    this.visible = true;
    this.subscribe();
  }

  @Monitor('shown')
  shownChanged(): void {
    if (this.shown) this.subscribe();
    else { this.bridge?.unwatchThread(this.watchId); this.watchId = 0; }
  }

  private subscribe(): void {
    if (!this.bridge || !this.thread || this.watchId > 0) return;
    this.visited = false;
    this.watchId = this.bridge.watchThread(this.thread, (snapshot: ThreadDetailSnapshot): void => {
      if (snapshot.status === 'unavailable') {
        this.feedback = this.i18n.text('Could not open the thread timeline.');
        return;
      }
      this.detail = snapshot;
      if (snapshot.status === 'live' && snapshot.canOperate && !this.visited && this.thread !== undefined) {
        this.visited = true;
        void this.bridge?.chat({ kind: 'visit', environmentId: this.thread.environmentId, threadId: this.thread.id }).catch((): void => {});
      }
    });
  }

  aboutToDisappear(): void {
    this.visible = false;
    this.bridge?.unwatchThread(this.watchId);
    this.watchId = 0;
    this.sharing.dispose();
  }

  private workspace(): string {
    return this.detail?.cwd || this.thread?.cwd || this.state.home.threads.find((row): boolean =>
      row.environmentId === this.thread?.environmentId && row.id === this.thread?.id)?.cwd || '';
  }

  private toolProjectId(name: string): string | undefined {
    return this.thread && threadToolProjectId(this.state.home, this.thread, this.detail?.projectId, name);
  }

  private tools(name: string): void {
    if (this.thread === undefined) return;
    const projectId = this.toolProjectId(name);
    if ((name === 'pull-requests' || name === 'issues') &&
      (!projectId || !this.connected() || this.state.network === 'offline')) return;
    if (this.inspectorSheet) { this.pendingTool = name; this.inspectorSheet = false; return; }
    this.openTools(name, this.thread.environmentId, this.thread.id, this.workspace(), this.detail?.turnCount ?? 0, projectId);
  }

  private threadTitle(): string {
    if (this.detail?.status === 'empty' && !this.state.environments.some((row): boolean => row.id === this.thread?.environmentId)) {
      return this.i18n.text('Thread');
    }
    return this.detail?.title || this.thread?.title || this.i18n.text('Thread');
  }

  private async shareThread(): Promise<void> {
    const context = this.bridge?.getContext();
    const title = this.threadTitle();
    const rows = this.detail?.rows ?? [];
    let text = '';
    for (let index = rows.length - 1; index >= 0; index--) {
      const row = rows[index];
      if ((row.kind === 'assistant' || row.kind === 'user') && !row.streaming && row.text.trim() !== '') {
        text = row.text.slice(0, 8192);
        break;
      }
    }
    const sharing = this.sharing;
    const shared = context !== undefined && await sharing.share(context, title, text);
    if (this.visible && this.sharing === sharing && !shared) this.feedback = this.i18n.text('Sharing is unavailable on this device.');
  }

  private connected(): boolean {
    return this.thread !== undefined && this.state.environments.some((row): boolean =>
      row.id === this.thread?.environmentId && row.phase === 'connected');
  }

  private taskCaption(task: ChildTask): string {
    const model = this.models().find((choice: ModelChoice): boolean => choice.slug === task.model &&
      (task.instanceId === undefined || choice.instanceId === task.instanceId));
    const name = model?.label ?? task.model.split('/').pop() ?? '';
    const time = task.startedAt === undefined ? '' : new Date(task.startedAt).toLocaleTimeString(this.i18n.language || undefined,
      { hour: '2-digit', minute: '2-digit' });
    return [this.i18n.text(task.status), name, time].filter((value: string): boolean => value !== '').join(' · ');
  }

  private active(): boolean {
    if (!this.detail?.active || !this.detail.interruptibleRunId || this.detail.status !== 'live' || !this.connected()) return false;
    const row = this.state.home.threads.find((value): boolean => value.environmentId === this.thread?.environmentId && value.id === this.thread?.id);
    return !row || row.interruptibleRunId === this.detail.interruptibleRunId;
  }

  private models(): ModelChoice[] {
    return this.state.home.models.find((row: EnvironmentModels): boolean => row.environmentId === this.thread?.environmentId)?.choices ?? [];
  }

  private async command(command: ChatCommand): Promise<string | undefined> {
    if (!this.bridge || !this.thread || !this.watchId) return undefined;
    const watch = this.watchId;
    this.feedback = '';
    command.environmentId = this.thread.environmentId;
    command.threadId = this.thread.id;
    command.watch = watch;
    try {
      const result = await this.bridge.chat(command);
      return this.watchId === watch ? result : undefined;
    } catch (error) {
      if (this.watchId === watch) this.feedback = command.kind === 'history' ? this.i18n.text('Could not load earlier messages.') :
        this.i18n.text('Could not complete the action. Check your connection and access.');
      return undefined;
    }
  }

  private async history(): Promise<void> {
    if (this.historyBusy) return;
    this.historyBusy = true;
    try { await this.command({ kind: 'history', environmentId: '' }); } finally { this.historyBusy = false; }
  }

  private async destinations(link: boolean): Promise<HandoffTarget[]> {
    const result = await this.command({ kind: link ? 'link-options' : 'handoff-options', environmentId: '' });
    return result === undefined ? [] : JSON.parse(result) as HandoffTarget[];
  }

  private async update(kind: 'rename' | 'archive' | 'restore'): Promise<void> {
    if (this.manageBusy) return;
    this.manageBusy = true;
    try {
      if (await this.command({ kind: kind, environmentId: '', text: this.editTitle }) !== undefined) {
        this.manage = false;
        if (kind === 'archive' || kind === 'restore') await this.bridge?.refreshArchived?.();
      }
    } finally { this.manageBusy = false; }
  }

  @Builder managementSheet() {
    Column({ space: 12 }) {
      Row() {
        Text(this.i18n.text('Thread settings')).fontSize(20).fontWeight(FontWeight.Medium).fontColor(this.tokens.TextPrimary).layoutWeight(1)
        Button(this.i18n.text('Cancel')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL).enabled(!this.manageBusy)
          .onClick((): void => { this.manage = false; })
      }.width('100%')
      Text(this.i18n.text('Title')).fontSize(14).fontWeight(FontWeight.Medium)
      TextInput({ text: this.editTitle }).accessibilityText(this.i18n.text('Thread title')).maxLength(160).constraintSize({ minHeight: 44 })
        .enabled(!this.manageBusy).onChange((text: string): void => { this.editTitle = text; })
      Button(this.i18n.text('Save title')).constraintSize({ minHeight: 44 }).width('100%').enabled(!this.manageBusy && this.editTitle.trim() !== '')
        .onClick((): void => { void this.update('rename'); })
      Button(this.detail?.archived ? this.i18n.text('Restore thread') : this.i18n.text('Archive thread')).constraintSize({ minHeight: 44 }).width('100%')
        .buttonStyle(ButtonStyleMode.NORMAL).enabled(!this.manageBusy)
        .onClick((): void => { void this.update(this.detail?.archived ? 'restore' : 'archive'); })
      if (this.feedback !== '') Text(this.feedback).fontSize(14)
    }.width('100%').padding(20).alignItems(HorizontalAlign.Start)
  }

  private runningTasks(): number {
    return this.detail?.children?.filter((task: ChildTask): boolean =>
      task.status === 'running' || task.status === 'pending' || task.status === 'waiting').length ?? 0;
  }

  private openChild(task: ChildTask): void {
    if (task.thread === undefined) return;
    if (this.inspectorSheet) { this.pendingChild = task.thread; this.inspectorSheet = false; }
    else this.openThread(task.thread);
  }

  @Builder inspectorAction(icon: Resource, label: string, enabled: boolean, action: () => void) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 12 }) {
        SymbolGlyph(icon).fontSize(18).fontColor([this.tokens.TextSecondary]).width(22).accessibilityLevel('no')
        Text(label).fontSize(14).fontColor(this.tokens.TextPrimary).layoutWeight(1).textAlign(TextAlign.Start)
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(11).fontColor([this.tokens.TextSecondary]).accessibilityLevel('no')
      }.width('100%').padding({ left: 8, right: 8 })
    }.width('100%').height(44).padding(0).borderRadius(6).buttonStyle(ButtonStyleMode.TEXTUAL)
      .enabled(enabled).onClick(action)
  }

  @Builder inspectorPanel() {
    Column({ space: 0 }) {
      Row() {
        Text(this.i18n.text('Thread tools')).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.tokens.TextPrimary).layoutWeight(1)
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(16).fontColor([this.tokens.TextSecondary])
        }.width(44).height(44).buttonStyle(ButtonStyleMode.TEXTUAL).accessibilityText(this.i18n.text('Done'))
          .onClick((): void => { this.inspectorOpen = false; this.inspectorSheet = false; })
      }.width('100%').padding({ left: 8 })
      Scroll() {
        Column({ space: 0 }) {
          Column({ space: 4 }) {
            Text(this.state.environments.find((row): boolean => row.id === this.thread?.environmentId)?.label ?? '')
              .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.tokens.TextPrimary).maxLines(1)
            Text(this.workspace().split('/').filter((part: string): boolean => part !== '').slice(-2).join('/'))
              .fontSize(12).fontColor(this.tokens.TextSecondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 8, right: 8, top: 12, bottom: 14 })
          this.inspectorAction($r('sys.symbol.folder'), this.i18n.text('Files'), this.connected(), (): void => this.tools('files'))
          this.inspectorAction($r('sys.symbol.code_square'), this.i18n.text('Terminal'), this.connected(), (): void => this.tools('terminal'))
          this.inspectorAction($r('sys.symbol.doc_text'), this.i18n.text('Review diff'), this.connected(), (): void => this.tools('review'))
          if (this.toolProjectId('pull-requests')) {
            this.inspectorAction($r('sys.symbol.code_square'), this.i18n.text('Pull requests'),
              this.connected() && this.state.network !== 'offline', (): void => this.tools('pull-requests'))
          }
          if (this.toolProjectId('issues')) {
            this.inspectorAction($r('sys.symbol.exclamationmark_circle'), this.i18n.text('Issues'),
              this.connected() && this.state.network !== 'offline', (): void => this.tools('issues'))
          }
          if (this.detail?.parent !== undefined) {
            this.inspectorAction($r('sys.symbol.arrow_left'), this.i18n.text('Back to parent thread'), true, (): void => {
              const parent = this.detail?.parent;
              if (parent === undefined) return;
              if (this.inspectorSheet) { this.pendingChild = parent; this.inspectorSheet = false; }
              else this.openThread(parent);
            })
          }
          Divider().color(this.tokens.Border).margin({ top: 8, bottom: 8 })
          if ((this.detail?.children?.length ?? 0) > 0) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 8 }) {
                Text(this.i18n.text('%1$s subtasks', [String(this.detail?.children?.length ?? 0)]))
                  .fontSize(13).fontColor(this.tokens.TextPrimary).layoutWeight(1).textAlign(TextAlign.Start)
                Text(this.i18n.text('%1$s running', [String(this.runningTasks())])).fontSize(12).fontColor(this.tokens.TextSecondary)
                SymbolGlyph(this.tasksExpanded ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right'))
                  .fontSize(11).fontColor([this.tokens.TextSecondary])
              }.width('100%').padding({ left: 8, right: 8 })
            }.width('100%').height(44).padding(0).borderRadius(6).buttonStyle(ButtonStyleMode.TEXTUAL)
              .onClick((): void => { this.tasksExpanded = !this.tasksExpanded; })
            if (this.tasksExpanded) {
              ForEach(this.detail?.children ?? [], (task: ChildTask) => {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 10 }) {
                    Circle().width(6).height(6).fill(task.status === 'running' ? this.tokens.Success :
                      task.status === 'failed' ? this.tokens.Error : this.tokens.TextSecondary)
                    Column({ space: 4 }) {
                      Text(task.title).fontSize(13).fontColor(this.tokens.TextPrimary).maxLines(2)
                        .textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%').textAlign(TextAlign.Start)
                      Text(this.taskCaption(task))
                        .fontSize(11).fontColor(this.tokens.TextSecondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                    }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                    SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(10).fontColor([this.tokens.TextSecondary])
                  }.width('100%').padding({ left: 8, right: 8, top: 10, bottom: 10 })
                }.width('100%').padding(0).borderRadius(6).constraintSize({ minHeight: 52 }).buttonStyle(ButtonStyleMode.TEXTUAL)
                  .enabled(task.thread !== undefined).onClick((): void => this.openChild(task))
              }, (task: ChildTask) => task.key + ':' + task.status + ':' + String(task.startedAt ?? 0))
            }
            Divider().color(this.tokens.Border).margin({ top: 8, bottom: 8 })
          }
          this.inspectorAction($r('sys.symbol.share'), this.i18n.text('Share latest message'),
            ShareAdapter.available() && this.detail !== undefined, (): void => { void this.shareThread(); })
          this.inspectorAction($r('sys.symbol.gearshape'), this.i18n.text('Thread settings'),
            this.detail?.canOperate === true && this.connected(), (): void => {
              this.editTitle = this.detail?.title ?? '';
              if (this.inspectorSheet) { this.pendingManagement = true; this.inspectorSheet = false; } else this.manage = true;
            })
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).padding({ bottom: 16 }).scrollBar(BarState.Auto).align(Alignment.TopStart)
    }.padding({ left: 12, right: 12, top: 4, bottom: 8 }).width('100%').height('100%')
      .alignItems(HorizontalAlign.Start).backgroundColor(this.tokens.Surface)
  }

  @Builder conversation() {
    Column({ space: 0 }) {
      Row({ space: 8 }) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(22).fontColor([this.tokens.TextPrimary])
        }.width(44).height(44).buttonStyle(ButtonStyleMode.TEXTUAL).accessibilityText(this.i18n.text('Back'))
          .onClick((): void => this.back())
        Column({ space: 3 }) {
          Text(this.threadTitle()).fontSize(18).fontWeight(FontWeight.Bold)
            .fontColor(this.tokens.TextPrimary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          Text(this.detail?.parent ? this.i18n.text('Subtask') : this.i18n.text('Main thread')).fontSize(12).fontColor(this.tokens.TextSecondary)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.square_grid_2x2')).fontSize(20).fontColor([this.tokens.TextPrimary])
        }.width(44).height(44).buttonStyle(ButtonStyleMode.TEXTUAL).accessibilityText(this.i18n.text('Thread tools'))
          .onClick((): void => { if (this.taskSidebar) this.inspectorOpen = !this.inspectorOpen; else this.inspectorSheet = true; })
          .bindSheet($$this.inspectorSheet, this.inspectorPanel(), { height: this.tasksExpanded ? SheetSize.LARGE : 460, showClose: false,
            onDisappear: (): void => {
              const child = this.pendingChild;
              const tool = this.pendingTool;
              const management = this.pendingManagement;
              this.pendingChild = undefined; this.pendingTool = ''; this.pendingManagement = false;
              if (!this.visible) return;
              if (child !== undefined) this.openThread(child);
              else if (tool !== '') this.tools(tool);
              else if (management) this.manage = true;
            } })
      }.width('100%').height(56)
      Divider().color(this.tokens.Border)
      if (this.feedback !== '') Text(this.feedback).fontSize(14).fontColor(this.tokens.Warning).padding(8)
      if (this.detail?.status === 'deleted') {
        Text(this.i18n.text('This thread is no longer available.')).fontSize(15)
      } else if (this.detail?.error) {
        Text(this.i18n.text('The timeline could not sync. Cached messages are shown if available.')).fontSize(14)
      } else if (!this.connected()) {
        Text(this.i18n.text('Environment disconnected. Cached messages remain available.')).fontSize(14).fontColor($r('sys.color.font_secondary'))
      } else if (this.detail === undefined || this.detail.status === 'empty' || this.detail.status === 'synchronizing') {
        Text(this.i18n.text('Syncing thread…')).fontSize(14).fontColor($r('sys.color.font_secondary'))
      }
      if (this.detail?.handoff !== undefined) {
        Button(this.i18n.text('Open moved thread on %1$s', [this.detail.handoff.title])).constraintSize({ minHeight: 44 })
          .buttonStyle(ButtonStyleMode.NORMAL).enabled(this.state.environments.some((row): boolean => row.id === this.detail?.handoff?.environmentId))
          .onClick((): void => { if (this.detail?.handoff !== undefined) this.openThread(this.detail.handoff); })
      }
      Column() {
        MessageList({ bridge: this.bridge, environmentId: this.thread?.environmentId ?? '', threadId: this.thread?.id ?? '', workspaceRoot: this.workspace(), rows: this.detail?.rows ?? [], jump: this.jump, openThread: this.openThread,
          hasEarlier: this.detail?.hasEarlier === true, historyBusy: this.historyBusy, canLoadHistory: this.connected(),
          active: this.shown && this.state.foreground && this.detail?.status === 'live' && this.connected(),
          loadHistory: (): void => { void this.history(); },
          canOperate: this.detail?.canOperate === true && this.connected(), canAdminister: this.detail?.canAdminister === true && this.connected(),
          approval: async (id: string, decision: string): Promise<boolean> => (await this.command({ kind: 'approval', environmentId: '', requestId: id, decision: decision })) !== undefined,
          input: async (id: string, answers: AnswerValue[], dismiss: boolean): Promise<boolean> =>
            (await this.command({ kind: dismiss ? 'dismiss-input' : 'input', environmentId: '', requestId: id, answers: answers })) !== undefined,
          loadDestinations: (link: boolean): Promise<HandoffTarget[]> => this.destinations(link),
          handoff: async (id: string, link: boolean, decline: boolean, to: string, project: string, address: string, code: string): Promise<boolean> =>
            (await this.command({ kind: link ? 'link-answer' : 'handoff', environmentId: '', requestId: id,
              decision: decline ? 'decline' : 'accept', destinationId: to, projectId: project, address: address, pairingCode: code })) !== undefined })
      }.width('100%').layoutWeight(1)
      ComposerView({ bridge: this.bridge, state: this.state, thread: this.thread, detail: this.detail, cwd: this.workspace(), contextUsage: this.detail?.context,
        shown: this.shown, commands: this.detail?.commands ?? [], commandsPending: this.detail?.commandsPending === true,
        foreground: this.state.foreground, models: this.models(), model: this.detail?.model ?? '',
        instanceId: this.detail?.instanceId ?? '', modelOptions: this.detail?.modelOptions ?? [], active: this.active(), queued: this.detail?.queued ?? [],
        canCompose: this.detail?.canOperate === true && this.detail.status === 'live' && !this.detail.archived &&
          this.detail.handoff === undefined && this.connected(), didSend: (): void => { this.jump++; } })
    }.width('100%').height('100%').padding({ left: 16, right: 16 })
      .alignItems(HorizontalAlign.Start).backgroundColor(this.tokens.Background)
      .bindSheet($$this.manage, this.managementSheet(), { height: SheetSize.FIT_CONTENT, showClose: false })
  }
  build() {
    Row({ space: 0 }) {
      Column() { this.conversation() }.layoutWeight(1).height('100%').constraintSize({ maxWidth: 720 })
      if (this.taskSidebar && this.inspectorOpen) {
        Column() { this.inspectorPanel() }.width(300).height('100%')
          .border({ width: { left: 1 }, color: this.tokens.Border }).backgroundColor(this.tokens.Surface)
      }
    }.width('100%').height('100%').justifyContent(FlexAlign.Center).backgroundColor(this.tokens.Background)
  }

}
