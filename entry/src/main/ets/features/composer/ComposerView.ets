import { LocalizationManager } from '../../wiring/LocalizationManager';
import { NativeAttachment, ChatCommand, ContextUsage, ModelChoice, ModelOptionSelection, ProjectChoice, ProviderCommand, QueuedPrompt, ThreadDetailSnapshot, ThreadRef, ThreadRowData } from '../../bridge/ChatMessages';
import { RuntimeBridge } from '../../bridge/RuntimeBridge';
import { RuntimeState } from '../../bridge/RuntimeBridge';
import { ProjectFilesResultMessage, PullRequestListResultMessage } from '../../bridge/BridgeMessages';
import { projectTools } from '../../bridge/ThreadSnapshots';
import { pickAttachment } from './AttachmentPicker';
import { ModelPickerSheet, modelChipLabel } from './ModelPickerSheet';
import { ComposerSuggestionList, ComposerFileSuggestion, ComposerPullRequestSuggestion } from './ComposerSuggestionList';
import { ComposerTrigger, detectComposerTrigger, isCurrentSuggestionGeneration, pullRequestListInput, replaceComposerText, serializeComposerFileLink } from './ComposerTrigger';

import { ThemeTokens } from '../../wiring/ThemeManager';
import VoiceDictationService, { VoiceDictationState, VoiceFailureReason } from './VoiceDictationService';
@ComponentV2
export struct ComposerView {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param state: RuntimeState = new RuntimeState();
  @Param thread: ThreadRef | undefined = undefined;
  @Param detail: ThreadDetailSnapshot | undefined = undefined;
  @Param cwd: string = '';
  @Param contextUsage: ContextUsage | undefined = undefined;
  @Param models: ModelChoice[] = [];
  @Param model: string = '';
  @Param modelOptions: ModelOptionSelection[] = [];
  @Param instanceId: string = '';
  @Param active: boolean = false;
  @Param foreground: boolean = true;
  @Param shown: boolean = true;
  @Param commands: ProviderCommand[] = [];
  @Param commandsPending: boolean = false;
  @Param canCompose: boolean = false;
  @Param queued: QueuedPrompt[] = [];
  @Param didSend: () => void = () => {};
  @Local draft: string = '';
  @Local editing: string = '';
  @Local editDraft: string = '';
  @Local selected: ModelChoice | undefined = undefined;
  @Local files: NativeAttachment[] = [];
  @Local feedback: string = '';
  @Local busy: boolean = false;
  @Local picking: boolean = false;
  @Local showModels: boolean = false;
  @Local showAttachments: boolean = false;
  @Local showQueue: boolean = false;
  @Local slashQuery: string = '';
  @Local slashAtStart: boolean = false;
  @Local slashAtEnd: boolean = false;
  @Local suggestionVisible: boolean = false;
  @Local suggestionKind: 'path' | 'pull-request' | 'slash-command' = 'path';
  @Local fileSuggestions: ComposerFileSuggestion[] = [];
  @Local pullRequestSuggestions: ComposerPullRequestSuggestion[] = [];
  @Local suggestionLoading: boolean = false;
  @Local suggestionHint: string = '';
  @Local suggestionEmpty: string = '';
  private visible: boolean = false;
  private suggestionTimer: number | undefined;
  private suggestionGeneration: number = 0;
  private caretStart: number = 0;
  private caretEnd: number = 0;
  private composing: boolean = false;
  private readonly textController: TextAreaController = new TextAreaController();
  @Local voiceState: VoiceDictationState = 'idle';
  private dictation = new VoiceDictationService();
  @Local levels: number[] = [];
  @Local elapsed: number = 0;
  @Local noAudio: boolean = false;
  private voiceTimer: number | undefined;
  private noAudioTimer: number | undefined;
  private readonly bars: number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

  aboutToAppear(): void { this.visible = true; this.voiceState = 'idle'; this.caretStart = this.draft.length; this.caretEnd = this.draft.length; }

  @Monitor('instanceId', 'model', 'modelOptions')
  selectionChanged(): void { this.selected = undefined; }

  @Monitor('foreground', 'canCompose', 'shown')
  stopInactiveDictation(): void {
    if (!this.dictating()) return;
    // A permission sheet can briefly background the app, but never keeps a covered page alive.
    if (this.shown && this.canCompose && (this.foreground || this.dictation.isPermissionPromptPending())) return;
    this.stopMeter();
    void this.dictation.cancel();
  }

  private canListen(): boolean {
    return this.visible && this.shown && this.foreground && this.canCompose && !this.busy;
  }

  private stopMeter(): void {
    if (this.voiceTimer !== undefined) clearTimeout(this.voiceTimer);
    if (this.noAudioTimer !== undefined) clearTimeout(this.noAudioTimer);
    this.voiceTimer = undefined;
    this.noAudioTimer = undefined;
    this.elapsed = 0;
    this.noAudio = false;
    this.levels = [];
  }

  private updateElapsed(): void {
    const start = this.dictation.listeningStartedAt();
    if (start === undefined) return;
    const ms = Math.max(0, Date.now() - start);
    this.elapsed = Math.floor(ms / 1000);
    this.voiceTimer = setTimeout((): void => this.updateElapsed(), 1000 - ms % 1000);
  }

  private voiceTime(): string {
    return String(Math.floor(this.elapsed / 60)).padStart(2, '0') + ':' + String(this.elapsed % 60).padStart(2, '0');
  }

  private checkAudio(): void {
    this.noAudioTimer = undefined;
    const delay = this.dictation.noAudioDelay();
    if (delay === undefined) return;
    this.noAudio = delay === 0;
    if (this.noAudio) this.levels = [];
    else this.noAudioTimer = setTimeout((): void => this.checkAudio(), delay);
  }

  private levelHeight(index: number): number {
    const level = this.levels[index - (this.bars.length - this.levels.length)] ?? 0;
    return 4 + Math.min(22, Math.round(Math.sqrt(level) * 38));
  }

  private dictating(): boolean {
    return this.voiceState === 'starting' || this.voiceState === 'listening' || this.voiceState === 'finishing';
  }

  private voiceAvailable(): boolean {
    return VoiceDictationService.available();
  }
  aboutToDisappear(): void {
    this.visible = false;
    this.stopMeter();
    this.closeSuggestions();
    this.files = [];
    void this.dictation.dispose();
  }

  private closeSuggestions(): void {
    this.suggestionGeneration++;
    if (this.suggestionTimer !== undefined) clearTimeout(this.suggestionTimer);
    this.suggestionTimer = undefined;
    this.suggestionVisible = false;
    this.suggestionLoading = false;
    this.suggestionHint = '';
    this.suggestionEmpty = '';
    this.fileSuggestions = [];
    this.pullRequestSuggestions = [];
  }

  private workspace(): string {
    return this.cwd || this.thread?.cwd || this.state.home.threads.find((row: ThreadRowData): boolean =>
      row.environmentId === this.thread?.environmentId && row.id === this.thread?.id)?.cwd || '';
  }

  private project(): ProjectChoice | undefined {
    const row = this.state.home.threads.find((item: ThreadRowData): boolean =>
      item.environmentId === this.thread?.environmentId && item.id === this.thread?.id);
    return this.state.home.projects.find((item: ProjectChoice): boolean =>
      item.environmentId === this.thread?.environmentId && item.id === row?.projectId);
  }

  private connected(): boolean {
    return this.thread !== undefined && this.state.network !== 'offline' && this.state.environments.some((row): boolean =>
      row.id === this.thread?.environmentId && row.phase === 'connected');
  }

  private showHint(hint: string): void {
    this.suggestionVisible = true;
    this.suggestionLoading = false;
    this.suggestionHint = hint;
    this.suggestionEmpty = '';
    this.fileSuggestions = [];
    this.pullRequestSuggestions = [];
  }

  private scheduleSuggestions(value: string, previewText?: PreviewText): void {
    if (previewText !== undefined && previewText.value !== '') {
      this.composing = true;
      this.closeSuggestions();
      return;
    }
    this.composing = false;
    const generation = ++this.suggestionGeneration;
    if (this.suggestionTimer !== undefined) clearTimeout(this.suggestionTimer);
    this.suggestionTimer = undefined;
    if (!this.visible || this.caretStart !== this.caretEnd) { this.closeSuggestions(); return; }
    const trigger = detectComposerTrigger(value, this.caretEnd);
    if (trigger === null) { this.closeSuggestions(); return; }
    if (trigger.kind === 'slash-command') {
      this.slashQuery = trigger.query.toLowerCase();
      this.slashAtStart = value.slice(0, trigger.rangeStart).trim() === '';
      this.slashAtEnd = value.slice(trigger.rangeEnd).trim() === '';
      this.suggestionKind = 'slash-command'; this.suggestionVisible = true; this.suggestionLoading = false;
      this.suggestionHint = ''; this.suggestionEmpty = ''; this.fileSuggestions = []; this.pullRequestSuggestions = [];
      return;
    }
    if (trigger.kind === 'path') {
      const cwd = this.workspace();
      const project = this.project();
      if (!project || project.isScratch || !cwd || !this.connected() || this.state.home.canRead?.[this.thread?.environmentId ?? ''] !== true) {
        this.suggestionKind = 'path'; this.showHint(this.i18n.text('File suggestions are unavailable without a connected project.')); return;
      }
      this.suggestionKind = 'path'; this.suggestionVisible = true; this.suggestionLoading = true; this.suggestionHint = ''; this.suggestionEmpty = '';
      this.suggestionTimer = setTimeout((): void => { void this.loadFiles(trigger, cwd, generation); }, 200);
      return;
    }
    const project = this.project();
    if (!project || !this.connected() || this.state.home.canRead?.[this.thread?.environmentId ?? ''] !== true ||
      !projectTools(this.state.home, project).includes('pull-requests')) {
      this.suggestionKind = 'pull-request'; this.showHint(this.i18n.text('Pull request suggestions are unavailable for this thread.')); return;
    }
    this.suggestionKind = 'pull-request'; this.suggestionVisible = true; this.suggestionLoading = true; this.suggestionHint = ''; this.suggestionEmpty = '';
    this.suggestionTimer = setTimeout((): void => { void this.loadPullRequests(trigger, project, generation); }, 200);
  }

  private async loadFiles(trigger: ComposerTrigger, cwd: string, generation: number): Promise<void> {
    if (!this.bridge || !this.thread) return;
    try {
        const result = await this.bridge.developer<ProjectFilesResultMessage>({ kind: 'file-search', environmentId: this.thread.environmentId,
        input: { cwd, query: trigger.query, limit: 30 } });
      if (!this.visible || !isCurrentSuggestionGeneration(this.suggestionGeneration, generation)) return;
      this.fileSuggestions = result.entries ?? [];
      this.suggestionLoading = false;
      this.suggestionEmpty = this.fileSuggestions.length === 0 ? this.i18n.text('No files found.') : '';
    } catch (error) {
      if (this.visible && isCurrentSuggestionGeneration(this.suggestionGeneration, generation)) this.showHint(this.i18n.text('Could not load file suggestions. Check access and retry.'));
    }
  }

  private async loadPullRequests(trigger: ComposerTrigger, project: ProjectChoice, generation: number): Promise<void> {
    if (!this.bridge || !this.thread) return;
    try {
      const result = await this.bridge.developer<PullRequestListResultMessage>({ kind: 'pull-request-list', environmentId: this.thread.environmentId,
        input: pullRequestListInput(project.id, trigger.query) });
      if (!this.visible || !isCurrentSuggestionGeneration(this.suggestionGeneration, generation)) return;
      this.pullRequestSuggestions = (result.entries ?? []).map((entry): ComposerPullRequestSuggestion => ({ number: entry.number, title: entry.title, state: entry.state }));
      this.suggestionLoading = false;
      this.suggestionEmpty = this.pullRequestSuggestions.length === 0 ? this.i18n.text('No pull requests found.') : '';
    } catch (error) {
      if (this.visible && isCurrentSuggestionGeneration(this.suggestionGeneration, generation)) this.showHint(this.i18n.text('Could not load pull request suggestions. Check access and retry.'));
    }
  }

  private replaceSuggestion(replacement: string, trigger: ComposerTrigger): void {
    const result = replaceComposerText(this.draft, trigger.rangeStart, trigger.rangeEnd, replacement);
    this.draft = result.text;
    this.caretStart = result.cursor; this.caretEnd = result.cursor;
    this.textController.setTextSelection(result.cursor, result.cursor);
    this.closeSuggestions();
  }

  private chooseFile(item: ComposerFileSuggestion): void {
    const trigger = detectComposerTrigger(this.draft, this.caretEnd);
    if (!trigger || trigger.kind !== 'path') return;
    this.replaceSuggestion(serializeComposerFileLink(item.path) + ' ', trigger);
  }

  private choosePullRequest(item: ComposerPullRequestSuggestion): void {
    const trigger = detectComposerTrigger(this.draft, this.caretEnd);
    if (!trigger || trigger.kind !== 'pull-request') return;
    this.replaceSuggestion('#' + String(item.number) + ' ', trigger);
  }

  private canSuggestCompact(): boolean {
    const detail = this.detail;
    if (!this.slashAtEnd || this.files.length > 0 || !this.canCompose || !this.connected() ||
      !this.workspace().trim() || detail?.status !== 'live' || detail.error) return false;
    let hasConversation = detail.hasMoreHistory === true && detail.latestUserMessageAt !== null;
    for (const row of detail.rows) {
      const action = row.action;
      if (action?.pending && (action.kind === 'approval' || action.kind === 'input')) return false;
      if (!hasConversation && row.kind === 'user' &&
        (row.text.trim().toLowerCase() !== '/compact' || row.attachments.length > 0)) hasConversation = true;
    }
    return hasConversation;
  }

  private slashSuggestions(): ProviderCommand[] {
    const model: ProviderCommand = { name: 'model', description: this.i18n.text('Choose a model') };
    const matches: ProviderCommand[] = model.name.startsWith(this.slashQuery) ? [model] : [];
    if (!this.slashAtStart) return matches;
    // Web hides provider /clear only when T3 offers a fresh session, which HarmonyOS does not.
    for (const command of this.commands) {
      const name = command.name.toLowerCase();
      if (!name.startsWith(this.slashQuery)) continue;
      if (name === 'compact' && !this.canSuggestCompact()) continue;
      matches.push(command);
    }
    return matches;
  }

  private slashHint(): string {
    if (!this.slashAtStart) return '';
    if (this.commandsPending) return this.i18n.text('Loading provider commands…');
    if (!this.commands.length) return this.i18n.text('No provider commands available.');
    return '';
  }

  private chooseSlash(name: string): void {
    if (this.composing || !this.suggestionVisible || this.caretStart !== this.caretEnd) return;
    const trigger = detectComposerTrigger(this.draft, this.caretEnd);
    if (!trigger || trigger.kind !== 'slash-command' || trigger.query.toLowerCase() !== this.slashQuery ||
      !this.slashSuggestions().some((item: ProviderCommand): boolean => item.name === name)) return;
    this.replaceSuggestion(name === 'model' ? '' : '/' + name + ' ', trigger);
    if (name === 'model') this.showModels = true;
  }

  private toggleDictation(): void {
    if (!this.canListen() || this.voiceState === 'starting' || this.voiceState === 'finishing') return;
    if (this.voiceState === 'listening') {
      void this.dictation.finish();
      return;
    }
    this.feedback = '';
    this.closeSuggestions();
    const context = this.bridge?.getContext();
    const language = VoiceDictationService.systemLanguage();
    if (context === undefined || !VoiceDictationService.available()) {
      this.feedback = this.i18n.text('Recognition service is unavailable.');
      return;
    }
    const prefix = this.draft;
    void this.dictation.start(context, language, (text: string): void => {
      if (this.visible) this.draft = prefix + (prefix === '' ? '' : '\n') + text;
    }, (state: string): void => {
      if (!this.visible) return;
      this.voiceState = state as VoiceDictationState;
      if (state === 'listening') {
        this.updateElapsed();
        this.checkAudio();
      } else this.stopMeter();
      if (state === 'unavailable') this.feedback = this.i18n.text('Recognition service is unavailable.');
      else if (state === 'denied') this.feedback = this.i18n.text('Microphone access was denied.');
    }, (reason: VoiceFailureReason): void => {
      if (!this.visible) return;
      if (reason === 'microphone-denied') this.feedback = this.i18n.text('Microphone access was denied.');
      else if (reason === 'microphone-unavailable') this.feedback = this.i18n.text('Could not start the microphone. Try again.');
      else if (reason === 'no-speech') this.feedback = this.i18n.text('No speech was detected.');
      else this.feedback = this.i18n.text('Recognition service is unavailable.');
    }, (): boolean => this.canListen(), (level: number): void => {
      if (this.voiceState !== 'listening' || !this.canListen()) return;
      if (this.noAudio) this.checkAudio();
      this.levels = [...this.levels.slice(1 - this.bars.length), level];
    });
  }

  private compact(value: number): string {
    return value >= 1000000 ? (value / 1000000).toFixed(1).replace(/\.0$/, '') + 'm' :
      value >= 1000 ? Math.round(value / 1000).toString() + 'k' : String(value);
  }

  private modelLabel(): string {
    const model = this.selected ?? this.models.find((choice: ModelChoice): boolean =>
      choice.instanceId === this.instanceId && choice.slug === this.model);
    const options = this.selected?.selection ?? this.modelOptions;
    return model ? modelChipLabel(model, options, this.i18n) : (this.model || this.i18n.text('Choose model'));
  }

  private async pick(photo: boolean): Promise<void> {
    const context = this.bridge?.getContext();
    if (!context || this.picking || this.files.length >= 8 || !this.canCompose) return;
    this.showAttachments = false;
    this.picking = true;
    this.feedback = '';
    try {
      const used = this.files.reduce((sum: number, attachment: NativeAttachment) => sum + attachment.bytes.byteLength, 0);
      const file = await pickAttachment(context, photo, 24 * 1024 * 1024 - used);
      if (file !== undefined && this.visible) this.files = [...this.files, file];
    } catch (error) { if (this.visible) this.feedback = this.i18n.text('Could not add the attachment. Check its format and size.'); }
    finally { this.picking = false; }
  }

  private async submit(command: ChatCommand): Promise<boolean> {
    if (this.bridge === undefined || this.busy || !this.canCompose) return false;
    this.busy = true;
    this.feedback = '';
    try { await this.bridge.chat(command); return this.visible; }
    catch (error) { if (this.visible) this.feedback = this.i18n.text('Could not complete the action. Check your connection and access.'); return false; }
    finally { this.busy = false; }
  }

  private async send(): Promise<void> {
    const thread = this.thread;
    const text = this.draft.trim();
    if (thread === undefined || (text === '' && this.files.length === 0)) return;
    this.closeSuggestions();
    if (await this.submit({ kind: 'send', environmentId: thread.environmentId, threadId: thread.id, text: text,
      attachments: this.files, instanceId: this.selected?.instanceId, model: this.selected?.slug, modelOptions: this.selected?.selection })) {
      this.draft = '';
      this.files = [];
      this.didSend();
    }
  }

  private async chooseModel(choice: ModelChoice): Promise<void> {
    const thread = this.thread;
    if (!thread) return;
    this.showModels = false;
    if (await this.submit({ kind: 'model', environmentId: thread.environmentId, threadId: thread.id,
      instanceId: choice.instanceId, model: choice.slug, modelOptions: choice.selection })) this.selected = choice;
  }

  @Monitor('queued')
  queueChanged(): void {
    if (this.editing !== '' && !this.queued.some((prompt: QueuedPrompt): boolean => prompt.id === this.editing)) {
      this.clearQueueEdit();
    }
  }

  private clearQueueEdit(): void {
    this.editing = '';
    this.editDraft = '';
  }

  private canMove(id: string, delta: number): boolean {
    if (this.busy || !this.canCompose || this.editing !== '' || Math.abs(delta) !== 1) return false;
    const index = this.queued.findIndex((item: QueuedPrompt): boolean => item.id === id);
    return index >= 0 && index + delta >= 0 && index + delta < this.queued.length;
  }

  private async reorder(id: string, delta: number): Promise<void> {
    if (!this.thread || !this.canMove(id, delta)) return;
    const index = this.queued.findIndex((item: QueuedPrompt): boolean => item.id === id);
    const before = this.queued[delta < 0 ? index - 1 : index + 2];
    await this.submit({ kind: 'reorder-queued', environmentId: this.thread.environmentId, threadId: this.thread.id,
      runId: id, beforeRunId: before?.id ?? null });
  }

  private async changeQueue(): Promise<void> {
    const thread = this.thread;
    if (!thread) return;
    if (await this.submit({ kind: 'edit-queued', environmentId: thread.environmentId, threadId: thread.id,
      runId: this.editing, text: this.editDraft })) {
      this.clearQueueEdit();
    }
  }

  @Builder modelSheet() {
    ModelPickerSheet({ models: this.models, selectedInstance: this.selected?.instanceId ?? this.instanceId,
      selectedModel: this.selected?.slug ?? this.model, selectedOptions: this.selected?.selection ?? this.modelOptions, close: (): void => { this.showModels = false; },
      choose: (choice: ModelChoice): void => { void this.chooseModel(choice); } })
  }

  @Builder attachmentSheet() {
    Column({ space: 8 }) {
      Text(this.i18n.text('Add attachment')).fontSize(22).fontWeight(FontWeight.Bold)
      Text(this.i18n.text('Up to eight attachments, 24 MiB total. Images can be up to 10 MiB.')).fontSize(14)
      Button(this.i18n.text('Choose photo')).constraintSize({ minHeight: 48 }).width('100%').onClick((): void => { void this.pick(true); })
      Button(this.i18n.text('Choose file')).constraintSize({ minHeight: 48 }).width('100%').buttonStyle(ButtonStyleMode.NORMAL)
        .onClick((): void => { void this.pick(false); })
    }.alignItems(HorizontalAlign.Start).width('100%').padding(20)
  }

  @Builder queueSheet() {
    Scroll() {
      Column({ space: 12 }) {
        Text(this.i18n.text('Queued messages')).fontSize(22).fontWeight(FontWeight.Bold)
        if (this.feedback !== '') Text(this.feedback).fontColor(this.tokens.Error).fontSize(14)
        if (this.queued.length === 0) Text(this.i18n.text('Nothing is queued.'))
        ForEach(this.queued, (prompt: QueuedPrompt) => {
          if (this.editing === prompt.id) {
            TextArea({ text: this.editDraft }).accessibilityText(this.i18n.text('Edit queued message')).maxLines(6).maxLength(120000)
              .enabled(!this.busy).onChange((value: string): void => { this.editDraft = value; })
            Row({ space: 8 }) {
              Button(this.i18n.text('Cancel')).buttonStyle(ButtonStyleMode.TEXTUAL).enabled(!this.busy).constraintSize({ minHeight: 44 })
                .onClick((): void => this.clearQueueEdit())
              Button(this.i18n.text('Save queued message')).constraintSize({ minHeight: 44 }).enabled(!this.busy && this.editDraft.trim() !== '' && this.canCompose)
                .onClick((): void => { void this.changeQueue(); })
            }
          } else {
            Row({ space: 4 }) {
              Text(prompt.text || this.i18n.text('Attachment-only message')).layoutWeight(1).maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis })
              if (this.queued.length > 1) {
                Button({ type: ButtonType.Circle }) { SymbolGlyph($r('sys.symbol.chevron_up')).fontSize(18) }
                  .width(44).height(44).buttonStyle(ButtonStyleMode.TEXTUAL).accessibilityText(this.i18n.text('Move up'))
                  .enabled(this.canMove(prompt.id, -1)).onClick((): void => { void this.reorder(prompt.id, -1); })
                Button({ type: ButtonType.Circle }) { SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(18) }
                  .width(44).height(44).buttonStyle(ButtonStyleMode.TEXTUAL).accessibilityText(this.i18n.text('Move down'))
                  .enabled(this.canMove(prompt.id, 1)).onClick((): void => { void this.reorder(prompt.id, 1); })
              }
            }.width('100%')
            Button(this.i18n.text('Cancel queued run')).constraintSize({ minHeight: 44 }).enabled(this.canCompose && !this.busy)
              .onClick((): void => {
                if (this.thread !== undefined) void this.submit({ kind: 'cancel-queued', environmentId: this.thread.environmentId,
                  threadId: this.thread.id, runId: prompt.id });
              })
            Button(this.i18n.text('Edit message')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL).enabled(this.canCompose && !this.busy)
              .onClick((): void => { this.editing = prompt.id; this.editDraft = prompt.text; })
          }
        }, (prompt: QueuedPrompt) => JSON.stringify([prompt.id, prompt.text]))
        if (this.feedback !== '') Text(this.feedback).fontSize(14)
      }.width('100%').padding(20).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%')
  }

  @Builder voiceBar() {
    Row({ space: 10 }) {
      if (this.voiceState === 'listening') {
        Row({ space: 2 }) {
          ForEach(this.bars, (index: number) => {
            Rect().width(3).height(this.levelHeight(index)).radius(1.5).fill(this.tokens.Primary)
          }, (index: number): string => String(index))
        }.height(28)
        Column({ space: 2 }) {
          Text(this.i18n.text('Listening %1$s', [this.voiceTime()])).fontSize(14).fontWeight(FontWeight.Medium)
            .fontColor(this.tokens.TextPrimary)
          if (this.noAudio) Text(this.i18n.text('No audio detected')).fontSize(12).fontColor(this.tokens.Warning)
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
        Button(this.i18n.text('Tap to stop')).fontSize(14).fontColor(this.tokens.Primary)
          .buttonStyle(ButtonStyleMode.TEXTUAL).constraintSize({ minHeight: 44, maxWidth: '42%' })
          .onClick((): void => this.toggleDictation())
      } else {
        Text(this.voiceState === 'starting' ? this.i18n.text('Starting voice input…') : this.i18n.text('Transcribing…'))
          .fontSize(14).fontColor(this.tokens.Primary)
      }
    }.width('100%').constraintSize({ minHeight: 44 }).padding({ left: 12, right: 4 })
      .backgroundColor($r('sys.color.comp_background_secondary')).borderRadius(12)
  }

  @Builder contextMeter() {
    if (this.contextUsage !== undefined) {
      Row({ space: 10 }) {
        Text(this.i18n.text('Context')).fontSize(12).fontColor(this.tokens.TextSecondary)
        Progress({ value: Math.min(100, this.contextUsage.percentage ?? 0), total: 100, type: ProgressType.Linear })
          .layoutWeight(1).color(this.tokens.Primary).backgroundColor(this.tokens.Border).height(3)
        Text(this.compact(this.contextUsage.used) + ' / ' + (this.contextUsage.max !== undefined ?
          this.compact(this.contextUsage.max) : '—')).fontSize(12).fontColor(this.tokens.TextPrimary)
      }.width('100%').padding({ left: 8, right: 8 })
    }
  }

  build() {
    Column({ space: 6 }) {
      if (this.queued.length > 0) {
        Button(this.i18n.text('Queued messages: %1$s', [String(this.queued.length)])).buttonStyle(ButtonStyleMode.TEXTUAL).constraintSize({ minHeight: 44 })
          .onClick((): void => { this.showQueue = true; }).bindSheet($$this.showQueue, this.queueSheet(), { height: SheetSize.MEDIUM })
      }
      if (this.files.length > 0) {
        Scroll() {
          Row({ space: 6 }) {
            ForEach(this.files, (file: NativeAttachment, index: number) => {
              Button(this.i18n.text('Remove %1$s', [file.name])).buttonStyle(ButtonStyleMode.NORMAL).constraintSize({ minHeight: 44, maxWidth: 200 })
                .enabled(!this.busy).onClick((): void => { this.files = this.files.filter((_item: NativeAttachment, at: number) => at !== index); })
            }, (file: NativeAttachment, index: number) => `${index}:${file.name}`)
          }
        }.scrollable(ScrollDirection.Horizontal).width('100%').align(Alignment.Start)
      }
      this.contextMeter()
      if (this.dictating()) {
        this.voiceBar()
      } else if (this.suggestionVisible && (this.suggestionKind !== 'slash-command' ||
        this.slashSuggestions().length > 0 || this.slashHint() !== '')) {
        ComposerSuggestionList({ kind: this.suggestionKind, files: this.fileSuggestions, pullRequests: this.pullRequestSuggestions,
          loading: this.suggestionLoading, hint: this.suggestionKind === 'slash-command' ? this.slashHint() : this.suggestionHint,
          empty: this.suggestionEmpty, commands: this.suggestionKind === 'slash-command' ? this.slashSuggestions() : [],
          chooseFile: (item: ComposerFileSuggestion): void => this.chooseFile(item),
          choosePullRequest: (item: ComposerPullRequestSuggestion): void => this.choosePullRequest(item),
          chooseSlash: (name: string): void => this.chooseSlash(name) })
          .backgroundColor(this.tokens.Surface).borderRadius(10).width('100%')
      }
      TextArea({ placeholder: this.canCompose ? this.i18n.text('Message the agent…') : this.i18n.text('Thread is read-only or disconnected'), text: this.draft,
        controller: this.textController })
        .accessibilityText(this.i18n.text('Message the agent')).maxLength(120000).maxLines(6)
        .constraintSize({ minHeight: 48, maxHeight: 120 }).backgroundColor(Color.Transparent).fontSize(15)
        .enabled(this.canCompose && !this.busy && !this.dictating())
        .onTextSelectionChange((start: number, end: number): void => {
          this.caretStart = start; this.caretEnd = end;
          if (!this.composing) this.scheduleSuggestions(this.draft);
        })
        .onEditChange((editing: boolean): void => { if (!editing) this.closeSuggestions(); })
        .onChange((value: string, previewText?: PreviewText): void => {
          this.draft = value;
          if (this.voiceState === 'failed' || this.voiceState === 'denied' || this.voiceState === 'unavailable') {
            this.feedback = '';
            this.voiceState = 'idle';
          }
          if (this.caretStart === 0 && this.caretEnd === 0 && value.length > 0) this.caretStart = this.caretEnd = value.length;
          this.scheduleSuggestions(value, previewText);
        })
      if (this.feedback !== '') Text(this.feedback).fontSize(14)
      Row({ space: 4 }) {
        Button({ type: ButtonType.Capsule }) {
          if (this.voiceState === 'listening') {
            SymbolGlyph($r('sys.symbol.stop_circle_fill')).fontSize(24).fontColor([Color.White])
          } else {
            Row({ space: 4 }) {
              Image($r('sys.media.ohos_ic_public_voice')).width(20).height(20).fillColor(this.tokens.TextSecondary)
              Text(this.i18n.text('Tap to speak (Mandarin)')).fontSize(12).fontColor(this.tokens.TextSecondary)
                .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: 'calc(100% - 24vp)' })
            }
          }
        }.height(44).constraintSize({ minWidth: 44, maxWidth: this.voiceState === 'listening' ? 44 : '37%' })
          .padding({ left: 6, right: 6 }).buttonStyle(ButtonStyleMode.TEXTUAL)
          .backgroundColor(this.voiceState === 'listening' ? this.tokens.Primary : Color.Transparent)
          .accessibilityText(this.voiceState === 'listening' ? this.i18n.text('Stop voice') : this.i18n.text('Tap to speak (Mandarin)'))
          .enabled(this.shown && this.canCompose && this.foreground && !this.busy && this.voiceState !== 'starting' &&
            this.voiceState !== 'finishing' && this.voiceAvailable())
          .onClick((): void => this.toggleDictation())
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.plus')).fontSize(20).fontColor([this.tokens.TextSecondary])
        }.width(44).height(44).buttonStyle(ButtonStyleMode.TEXTUAL).accessibilityText(this.i18n.text('Attach'))
          .enabled(this.canCompose && !this.busy && !this.picking && this.files.length < 8)
          .onClick((): void => { this.showAttachments = true; })
          .bindSheet($$this.showAttachments, this.attachmentSheet(), { height: SheetSize.FIT_CONTENT })
        Row() {
          Button({ type: ButtonType.Capsule }) {
            Row({ space: 4 }) {
              Text(this.modelLabel()).fontSize(12).fontColor(this.tokens.TextPrimary).maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: 'calc(100% - 16vp)' })
              SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(11).fontColor([this.tokens.TextSecondary])
            }
          }.constraintSize({ minHeight: 44, maxWidth: '100%' }).padding({ left: 10, right: 10 }).borderRadius(22)
            .buttonStyle(ButtonStyleMode.TEXTUAL).backgroundColor($r('sys.color.comp_background_secondary'))
            .border({ width: 1, color: this.tokens.Border, radius: 22 }).accessibilityText(this.i18n.text('Choose a model'))
            .enabled(this.canCompose && !this.busy && this.models.length > 0)
            .onClick((): void => { this.showModels = true; })
            .bindSheet($$this.showModels, this.modelSheet(), { height: SheetSize.LARGE, showClose: false })
        }.layoutWeight(1).justifyContent(FlexAlign.Start)
        if (this.active) {
          Button({ type: ButtonType.Circle }) {
            Rect().width(12).height(12).radius(2).fill(this.tokens.TextPrimary)
          }.width(44).height(44).buttonStyle(ButtonStyleMode.NORMAL).accessibilityText(this.i18n.text('Stop'))
            .enabled(this.canCompose && !this.busy)
            .onClick((): void => {
              if (this.thread !== undefined) void this.submit({ kind: 'stop', environmentId: this.thread.environmentId, threadId: this.thread.id });
            })
        }
        if (!this.active || this.draft.trim() !== '' || this.files.length > 0) Button({ type: ButtonType.Circle }) {
          Text('↑').fontSize(24).fontWeight(FontWeight.Bold).fontColor(Color.White)
        }.width(44).height(44).backgroundColor(this.tokens.Primary)
          .accessibilityText(this.busy ? this.i18n.text('Working…') : this.active ? this.i18n.text('Queue') : this.i18n.text('Send'))
          .enabled(this.canCompose && !this.busy && !this.dictating() && !this.picking && (this.draft.trim() !== '' || this.files.length > 0))
          .onClick((): void => { void this.send(); })
      }.width('100%')
    }.width('100%').alignItems(HorizontalAlign.Start).padding(8).margin({ top: 6, bottom: 8 })
      .backgroundColor(this.tokens.Surface).border({ width: 1, color: this.tokens.Border }).borderRadius(18)
  }
}
