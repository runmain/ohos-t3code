import { LocalizationManager } from '../../wiring/LocalizationManager';
import { RuntimeBridge, RuntimeState } from '../../bridge/RuntimeBridge';
import { EnvironmentModels, ModelChoice, NamedThreadGroup, ProjectChoice, ThreadRef, ThreadRowAction, ThreadRowData } from '../../bridge/ChatMessages';
import { groupThreads, listedActiveThreadGroups, normalizeThreadGroupName, threadGroupEditTargets,
  toggleCollapsedThreadGroup, ThreadGroup } from '../../bridge/ThreadGroups';
import { ProjectTool, projectTools } from '../../bridge/ThreadSnapshots';
import { ModelPickerSheet, modelChipLabel } from '../composer/ModelPickerSheet';
import { BranchListMessage, BranchMessage, ProjectResultMessage } from '../../bridge/BridgeMessages';
import { connectedEnvironment } from '../connection/EnvironmentPicker';
import { AddProjectView } from './AddProjectView';
import { ListSource } from './ListSource';
import { deriveHomeEmptyState, HomeEmptyState, shouldShowHomeFab } from './HomeEmptyState';
import { ThemeTokens } from '../../wiring/ThemeManager';
import { ThreadRow } from './components/ThreadRow';

// Keep this entry-side fallback aligned with @t3tools/contracts DEFAULT_RUNTIME_MODE.
const DEFAULT_RUNTIME_MODE = 'full-access';

interface HomeRow { key: string; heading: string; label: string; thread?: ThreadRowData; group?: NamedThreadGroup;
  project?: ProjectChoice; count?: number; collapsed?: boolean }
@ObservedV2
class HomeCell {
  readonly key: string;
  @Trace heading: string = '';
  @Trace label: string = '';
  @Trace thread: ThreadRowData | undefined = undefined;
  @Trace group: NamedThreadGroup | undefined = undefined;
  @Trace project: ProjectChoice | undefined = undefined;
  @Trace count: number | undefined = undefined;
  @Trace collapsed: boolean = false;

  constructor(row: HomeRow) { this.key = row.key; this.update(row); }

  update(row: HomeRow): boolean {
    const changed = this.heading !== row.heading || this.label !== row.label || this.count !== row.count ||
      this.collapsed !== (row.collapsed === true) || this.group?.id !== row.group?.id || this.group?.name !== row.group?.name ||
      this.project?.id !== row.project?.id || this.project?.supportsPullRequests !== row.project?.supportsPullRequests ||
      this.project?.supportsIssues !== row.project?.supportsIssues ||
      (this.thread !== row.thread && JSON.stringify(this.thread) !== JSON.stringify(row.thread));
    if (changed) {
      this.heading = row.heading;
      this.label = row.label;
      this.thread = row.thread;
      this.group = row.group;
      this.project = row.project;
      this.count = row.count;
      this.collapsed = row.collapsed === true;
    }
    return changed;
  }
}

interface GroupEdit { thread: ThreadRowData; expectedGroup: NamedThreadGroup | null }
interface PendingRowAction { kind: ThreadRowAction; timer?: number }

@ComponentV2
export struct ThreadListPage {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param state: RuntimeState = new RuntimeState();
  @Param openThread: (thread: ThreadRef) => void = (_thread: ThreadRef): void => {};
  @Param openProjectTool: (name: ProjectTool, environmentId: string, projectId: string) => void = () => {};
  @Param pair: () => void = () => {};
  @Param openEnvironments: () => void = () => {};
  @Local query: string = '';
  @Local includeArchived: boolean = false;
  @Local visibleCount: number = 0;
  @Local newThread: boolean = false;
  @Local pickModel: boolean = false;
  @Local pickProject: boolean = false;
  @Local project: ProjectChoice | undefined = undefined;
  @Local model: ModelChoice | undefined = undefined;
  @Local worktree: boolean = false;
  @Local baseRef: string = '';
  @Local customRef: boolean = false;
  @Local branches: BranchMessage[] = [];
  @Local hasWorktreeRepositories: boolean = false;
  @Local branchStatus: 'idle' | 'loading' | 'ready' | 'plain' | 'error' = 'idle';
  @Local nextCursor: number | undefined = undefined;
  @Local projectSheetMode: 'list' | 'add' = 'list';
  @Local adding: boolean = false;
  private branchRequest: number = 0;
  @Local prompt: string = '';
  @Local busy: boolean = false;
  @Local feedback: string = '';
  private readonly source = new ListSource<HomeCell>();
  private homeRows: Map<string, HomeCell> = new Map();
  private visible: boolean = false;
  private readonly scroller = new ListScroller();
  private readonly expandedProjects = new Set<string>();
  @Local pendingActions: Map<string, PendingRowAction> = new Map<string, PendingRowAction>();
  @Local collapsed: string[] = [];
  @Local showGroups: boolean = false;
  @Local groupMode: 'thread' | 'rename' | 'ungroup' = 'thread';
  @Local groupName: string = '';
  @Local editingGroup: NamedThreadGroup | undefined = undefined;
  @Local groupFeedback: string = '';
  @Local groupBusy: boolean = false;
  private groupTargets: GroupEdit[] = [];
  private collapsedLoaded: boolean = false;

  aboutToAppear(): void { this.visible = true; this.refreshRows(); }
  aboutToDisappear(): void {
    this.visible = false;
    this.branchRequest++;
    this.pendingActions.forEach((action: PendingRowAction): void => {
      if (action.timer !== undefined) clearTimeout(action.timer);
    });
    this.pendingActions = new Map<string, PendingRowAction>();
  }

  @Monitor('bridge')
  bridgeChanged(): void {
    if (this.visible && !this.collapsedLoaded && this.bridge !== undefined) this.refreshRows();
  }

  @Monitor('state.home', 'query', 'includeArchived')
  refreshRows(): void {
    this.reconcileRowActions();
    if (!this.collapsedLoaded && this.bridge !== undefined) {
      this.collapsed = this.bridge.collapsedGroups();
      this.collapsedLoaded = true;
    }
    const groups = groupThreads(this.state.home.threads.filter((thread: ThreadRowData): boolean =>
      this.includeArchived || !thread.archived), this.query, this.state.home.projects);
    const rows: HomeRow[] = [];
    groups.forEach((group: ThreadGroup): void => {
      const named = group.group;
      const key = 'group:' + group.key;
      const collapsed = this.query.trim() === '' && (named ? this.collapsed.includes(named.id) : !this.expandedProjects.has(key));
      rows.push({ key, heading: group.title, label: named ? '' : group.label, group: named, project: group.project,
        count: group.threads.length, collapsed });
      if (collapsed) return;
      const first = group.threads[0];
      const multipleProjects = named && group.threads.some((item: ThreadRowData): boolean => item.projectId !== first.projectId);
      const multipleEnvironments = named && group.threads.some((item: ThreadRowData): boolean => item.environmentId !== first.environmentId);
      group.threads.forEach((thread: ThreadRowData): void => {
        const context = [multipleProjects ? thread.projectTitle : '', multipleEnvironments ? thread.environmentLabel : ''];
        rows.push({ key: 'thread:' + thread.key, heading: '', label: context.filter((text: string): boolean => text !== '').join(' · '), thread });
      });
    });
    this.visibleCount = rows.length;
    const changed: number[] = [];
    const stable = rows.map((row: HomeRow, index: number): HomeCell => {
      const previous = this.homeRows.get(row.key);
      if (previous === undefined) return new HomeCell(row);
      if (previous.update(row)) changed.push(index);
      return previous;
    });
    this.homeRows = new Map(stable.map((row: HomeCell): [string, HomeCell] => [row.key, row]));
    if (stable.length !== this.source.totalCount() || !stable.every((row: HomeCell, index: number): boolean =>
      this.source.getData(index).key === row.key)) {
      this.source.replace(stable, (row: HomeCell): string => row.key);
    }
    changed.forEach((index: number): void => this.source.change(index));
  }

  private toggleProject(key: string): void {
    if (this.query.trim() !== '') return;
    if (!this.expandedProjects.delete(key)) this.expandedProjects.add(key);
    this.refreshRows();
  }

  private projectMenu(project: ProjectChoice): MenuElement[] {
    return projectTools(this.state.home, project).map((name: ProjectTool): MenuElement => ({
      value: name === 'pull-requests' ? this.i18n.text('Pull requests') : this.i18n.text('Issues'),
      action: (): void => this.openProjectTool(name, project.environmentId, project.id)
    }));
  }

  private rowActions(thread: ThreadRowData): ThreadRowAction[] {
    if (thread.archived) return ['restore'];
    if (!this.state.home.threadSettlementSupported?.[thread.environmentId]) return ['archive'];
    return [thread.settled ? 'unsettle' : 'settle', 'archive'];
  }

  private actionLabel(kind: ThreadRowAction): string {
    if (kind === 'settle') return this.i18n.text('Settle');
    if (kind === 'unsettle') return this.i18n.text('Un-settle');
    return kind === 'archive' ? this.i18n.text('Archive') : this.i18n.text('Unarchive');
  }

  private canRunRowAction(thread: ThreadRowData): boolean {
    return this.bridge !== undefined && this.state.status === 'ready' && this.connected(thread.environmentId) &&
      this.state.home.canOperate?.[thread.environmentId] === true && !this.pendingActions.has(thread.key);
  }

  private finishRowAction(key: string): void {
    const timer = this.pendingActions.get(key)?.timer;
    if (timer !== undefined) clearTimeout(timer);
    const next = new Map(this.pendingActions);
    next.delete(key);
    this.pendingActions = next;
  }

  private reconcileRowActions(): void {
    this.pendingActions.forEach((action: PendingRowAction, key: string): void => {
      if (action.timer === undefined) return;
      const row = this.state.home.threads.find((thread: ThreadRowData): boolean => thread.key === key);
      // The live shell can remove archived threads instead of retaining an archived row.
      const matched = action.kind === 'archive' ? !row || row.archived :
        action.kind === 'restore' ? row?.archived === false : row?.settled === (action.kind === 'settle');
      if (matched) this.finishRowAction(key);
    });
  }

  private async runRowAction(thread: ThreadRowData, kind: ThreadRowAction): Promise<void> {
    if (this.pendingActions.has(thread.key)) return;
    const current = this.state.home.threads.find((item: ThreadRowData): boolean =>
      item.environmentId === thread.environmentId && item.id === thread.id);
    if (!current || current.relationship === 'subagent' || !this.rowActions(current).includes(kind)) {
      this.feedback = this.i18n.text('Could not complete the action. Check your connection and access.');
      return;
    }
    const bridge = this.bridge;
    if (!bridge || !this.canRunRowAction(current)) {
      this.feedback = this.state.home.canOperate?.[current.environmentId] === true ?
        this.i18n.text('Connection failed. Reconnect and retry.') : this.i18n.text('Access denied. Check environment permissions.');
      return;
    }
    const pending = new Map(this.pendingActions);
    pending.set(current.key, { kind });
    this.pendingActions = pending;
    this.feedback = '';
    try {
      await bridge.chat({ kind, environmentId: current.environmentId, threadId: current.id });
      if (this.includeArchived && bridge.refreshArchived !== undefined) await bridge.refreshArchived();
      if (this.pendingActions.get(current.key)?.kind !== kind) return;
      const timer = setTimeout((): void => this.finishRowAction(current.key), 5000);
      const updated = new Map(this.pendingActions);
      updated.set(current.key, { kind, timer });
      this.pendingActions = updated;
      this.reconcileRowActions();
    } catch (error) {
      if (this.pendingActions.get(current.key)?.kind !== kind) return;
      this.finishRowAction(current.key);
      if (this.visible) this.feedback = this.i18n.text('Could not complete the action. Check your connection and access.');
    }
  }

  private async archivedChanged(enabled: boolean): Promise<void> {
    this.includeArchived = enabled;
    if (this.bridge === undefined) return;
    await this.bridge.setShowArchived(enabled);
  }

  private offersGroups(thread: ThreadRowData): boolean {
    const home = this.state.home;
    return !thread.archived && thread.relationship !== 'subagent' && home.threadGroupsEnabled?.[thread.environmentId] === true &&
      home.threadGroupsSupported?.[thread.environmentId] === true;
  }

  private canGroup(thread: ThreadRowData): boolean {
    return this.offersGroups(thread) && this.connected(thread.environmentId) && this.state.home.canOperate?.[thread.environmentId] === true;
  }

  private async toggleGroup(id: string): Promise<void> {
    if (this.query.trim() !== '') return;
    this.collapsed = toggleCollapsedThreadGroup(this.collapsed, id);
    this.refreshRows();
    try { await this.bridge?.saveCollapsedGroups(this.collapsed); }
    catch (error) { if (this.visible) this.feedback = this.i18n.text('Could not save the group preference.'); }
  }

  private capture(thread: ThreadRowData): GroupEdit {
    return { thread, expectedGroup: thread.group ? { id: thread.group.id, name: thread.group.name } : null };
  }

  private organize(thread: ThreadRowData): void {
    if (this.groupBusy || !this.offersGroups(thread)) return;
    this.groupTargets = [];
    if (!this.canGroup(thread)) {
      this.feedback = this.i18n.text('Access denied. Check environment permissions.');
      return;
    }
    this.feedback = '';
    this.groupTargets = [this.capture(thread)];
    this.editingGroup = thread.group;
    this.groupMode = 'thread';
    this.groupName = '';
    this.groupFeedback = '';
    this.showGroups = true;
  }

  private editGroup(group: NamedThreadGroup, ungroup: boolean = false): void {
    if (this.groupBusy) return;
    this.feedback = '';
    // Capture membership before prompting, including rows hidden by the current filter.
    this.groupTargets = threadGroupEditTargets(this.state.home.threads, group.id).map((thread: ThreadRowData): GroupEdit => this.capture(thread));
    this.editingGroup = { id: group.id, name: group.name };
    this.groupMode = ungroup ? 'ungroup' : 'rename';
    this.groupName = group.name;
    this.groupFeedback = '';
    this.showGroups = true;
  }

  private groups(): NamedThreadGroup[] { return listedActiveThreadGroups(this.state.home.threads); }

  private async applyGroup(group: NamedThreadGroup | null, newGroupName?: string): Promise<void> {
    const targets = this.groupTargets.slice();
    if (!this.bridge || this.groupBusy || !targets.length) return;
    if (!targets.every((target: GroupEdit): boolean => this.canGroup(target.thread))) {
      this.groupFeedback = this.i18n.text('Access denied. Check environment permissions.');
      return;
    }
    this.groupBusy = true;
    this.groupFeedback = '';
    try {
      for (const target of targets) {
        await this.bridge.chat({ kind: 'set-group', threadId: target.thread.id, environmentId: target.thread.environmentId,
          group, expectedGroup: target.expectedGroup, newGroupName });
        if (!this.visible) return;
      }
      this.showGroups = false;
      this.groupTargets = [];
    } catch (error) {
      this.groupTargets = [];
      this.showGroups = false;
      if (this.visible) this.feedback = this.i18n.text('Could not update group. A thread may have moved. Reopen the group menu and retry.');
    } finally { this.groupBusy = false; }
  }

  private async saveGroupName(): Promise<void> {
    const name = normalizeThreadGroupName(this.groupName);
    if (!name) { this.groupFeedback = this.i18n.text('Enter a group name.'); return; }
    if (this.groupMode === 'rename' && this.editingGroup) {
      await this.applyGroup({ id: this.editingGroup.id, name });
    } else {
      const existing = this.groups().find((group: NamedThreadGroup): boolean => group.name.toLowerCase() === name.toLowerCase());
      await this.applyGroup(existing ?? null, existing ? undefined : name);
    }
  }

  private availableProjects(): ProjectChoice[] {
    const projects = this.state.home.projects.filter((choice: ProjectChoice): boolean => this.connected(choice.environmentId));
    for (const catalog of this.state.home.models) {
      if (!catalog.scratchWorkspaceRoot || !this.connected(catalog.environmentId) ||
        projects.some((choice: ProjectChoice): boolean => choice.environmentId === catalog.environmentId && !!choice.isScratch)) continue;
      const environment = this.state.environments.find((row): boolean => row.id === catalog.environmentId);
      projects.push({ id: '', isScratch: true, title: 'No project', cwd: catalog.scratchWorkspaceRoot,
        environmentId: catalog.environmentId, environmentLabel: environment?.label || catalog.environmentId,
        runtimeMode: catalog.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE });
    }
    return projects;
  }

  private connected(id: string): boolean {
    return this.state.network !== 'offline' && this.state.environments.some((row): boolean => row.id === id && row.phase === 'connected');
  }

  private models(id: string): ModelChoice[] {
    return this.state.home.models.find((value: EnvironmentModels): boolean => value.environmentId === id)?.choices ?? [];
  }

  private chooseProject(value: ProjectChoice): void {
    this.project = value;
    this.branchRequest++;
    this.worktree = false;
    this.baseRef = '';
    this.customRef = false;
    this.branches = [];
    this.hasWorktreeRepositories = false;
    this.nextCursor = undefined;
    this.branchStatus = 'idle';
    this.feedback = '';
    if (!value.isScratch && value.cwd) void this.loadBranches(value);
    const models = this.models(value.environmentId);
    this.model = models.find((choice: ModelChoice): boolean => choice.traits.includes('Default')) ?? models[0];
  }

  private async loadBranches(project: ProjectChoice, cursor?: number): Promise<void> {
    if (!this.bridge || !project.cwd || !this.connected(project.environmentId)) return;
    const request = ++this.branchRequest;
    this.branchStatus = 'loading';
    try {
      const result = await this.bridge.developer<BranchListMessage>({ kind: 'vcs-list-refs', environmentId: project.environmentId,
        input: { cwd: project.cwd, projectId: project.id, cursor, limit: 100 } });
      if (!this.visible || request !== this.branchRequest) return;
      if (cursor === undefined) this.hasWorktreeRepositories = result.hasWorktreeRepositories === true;
      this.branchStatus = result.isRepo || this.hasWorktreeRepositories ? 'ready' : 'plain';
      this.branches = !result.isRepo ? [] : cursor === undefined ? result.refs : [...this.branches, ...result.refs];
      this.nextCursor = result.isRepo ? result.nextCursor ?? undefined : undefined;
      if (!this.branches.length && !this.hasWorktreeRepositories) this.worktree = false;
      if (!this.branches.length) this.customRef = false;
      if (!this.customRef && (!this.baseRef || !this.branches.length)) this.baseRef = this.currentBranch() ||
        this.branches.find((ref: BranchMessage): boolean => ref.isDefault)?.name || this.branches[0]?.name || '';
    } catch (error) {
      if (this.visible && request === this.branchRequest) this.branchStatus = 'error';
    }
  }

  private currentBranch(): string {
    return this.branches.find((ref: BranchMessage): boolean => ref.current)?.name ?? '';
  }

  private branchOptions(): SelectOption[] {
    const options = this.branches.map((ref: BranchMessage): SelectOption => ({ value: ref.name }));
    options.push({ value: this.i18n.text('Custom') + '…' });
    return options;
  }

  private selectBranch(index: number): void {
    if (index === this.branches.length) {
      if (!this.customRef) this.baseRef = '';
      this.customRef = true;
    } else if (this.branches[index]) {
      this.customRef = false;
      this.baseRef = this.branches[index].name;
    }
  }

  private worktreeBase(): string {
    if (!this.branches.length) return this.hasWorktreeRepositories ? this.baseRef.trim() || 'HEAD' : '';
    if (this.customRef) return this.baseRef.trim();
    return this.branches.find((ref: BranchMessage): boolean => ref.name === this.baseRef)?.name ?? '';
  }

  private dismissNewThread(): void {
    this.newThread = false;
    this.branchRequest++;
    this.prompt = '';
    this.feedback = '';
    this.customRef = false;
    this.baseRef = '';
  }

  private startNew(): void {
    const projects = this.availableProjects();
    const environmentId = connectedEnvironment(this.state);
    if (!environmentId) return;
    let project = projects.find((choice: ProjectChoice): boolean => choice.environmentId === environmentId) ?? projects[0];
    let latest = -1;
    for (const thread of this.state.home.threads) {
      if (thread.archived || thread.relationship === 'subagent' || thread.at <= latest) continue;
      const match = projects.find((choice: ProjectChoice): boolean => choice.environmentId === thread.environmentId && choice.id === thread.projectId);
      if (match !== undefined) { project = match; latest = thread.at; }
    }
    this.prompt = '';
    this.feedback = '';
    this.newThread = true;
    if (project) this.chooseProject(project);
    else { this.project = undefined; this.model = undefined; this.worktree = false; this.branchRequest++; }
  }

  private async submit(): Promise<void> {
    const selected = this.project;
    const project = this.state.home.projects.find((choice: ProjectChoice): boolean =>
      choice.environmentId === selected?.environmentId && choice.id === selected?.id) ?? selected;
    const model = this.model;
    const bridge = this.bridge;
    const text = this.prompt.trim();
    if (this.busy || !project || !model || !bridge || !text || !this.connected(project.environmentId) ||
      this.state.home.canOperate?.[project.environmentId] !== true) return;
    const base = this.worktree ? this.worktreeBase() : undefined;
    if (this.worktree && (project.isScratch || !base)) return;
    this.busy = true;
    this.feedback = '';
    try {
      const projectId = project.isScratch ? (await bridge.developer<ProjectResultMessage>({ kind: 'project-ensure-scratch',
        environmentId: project.environmentId })).projectId : project.id;
      if (!this.visible || !this.newThread) return;
      if (!projectId || !this.connected(project.environmentId)) throw new Error('Project unavailable');
      const id = await bridge.chat({ kind: 'create', environmentId: project.environmentId, projectId,
        text, instanceId: model.instanceId, model: model.slug, modelOptions: model.selection, projectCwd: project.cwd,
        worktreeBase: base, startFromOrigin: this.worktree && project.startFromOrigin !== false, runtimeMode: project.runtimeMode });
      if (this.visible && id !== '') {
        this.newThread = false;
        this.prompt = '';
        this.openThread({ environmentId: project.environmentId, id: id, title: text.split('\n')[0].slice(0, 80), cwd: project.cwd });
      }
    } catch (error) { if (this.visible) this.feedback = this.i18n.text('Could not start the thread. Check the connection and your access.'); }
    finally { this.busy = false; }
  }

  @Computed
  get hasHomeRows(): boolean {
    return this.state.home.projects.some((project: ProjectChoice): boolean => !project.isScratch) ||
      this.state.home.threads.some((thread: ThreadRowData): boolean => thread.relationship !== 'subagent') ||
      this.state.environments.some((environment): boolean => environment.phase === 'connected' &&
        this.state.home.canRead?.[environment.id] === true);
  }

  @Computed
  get emptyState(): HomeEmptyState { return deriveHomeEmptyState(this.state, this.i18n); }

  private emptyAction(): void {
    const action = this.emptyState.action.kind;
    if (action === 'pair') this.pair();
    else if (action === 'environments') this.openEnvironments();
    else if (action === 'newThread') this.startNew();
  }

  private statusLine(): string {
    if (this.state.status === 'failed') return this.i18n.text('Could not start the connection runtime.');
    if (this.state.status !== 'ready') return this.i18n.text('Opening saved connections…');
    if (this.state.network === 'offline') return this.i18n.text('Offline. Cached threads are still available.');
    const count = this.state.environments.filter((row): boolean => row.phase === 'connected').length;
    if (this.state.environments.length === 0) return this.i18n.text('Pair with an environment to see your threads.');
    return this.i18n.text('%1$s of %2$s environments connected', [String(count), String(this.state.environments.length)]) +
      (this.state.home.syncing ? this.i18n.text(' · Syncing…') : '');
  }

  private modelLabel(): string {
    const model = this.model;
    if (!model) return this.i18n.text('Choose a model');
    return modelChipLabel(model, model.selection ?? [], this.i18n);
  }

  @Builder groupSheet() {
    Column({ space: 12 }) {
      Row() {
        Text(this.groupMode === 'rename' ? this.i18n.text('Rename group') : this.groupMode === 'ungroup' ? this.i18n.text('Ungroup threads') :
          this.editingGroup ? this.i18n.text('Move to group') : this.i18n.text('Add to group')).fontSize(20).fontWeight(FontWeight.Bold).layoutWeight(1)
        Button(this.i18n.text('Cancel')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL).enabled(!this.groupBusy)
          .onClick((): void => { this.showGroups = false; this.groupTargets = []; })
      }.width('100%')
      if (this.groupMode === 'ungroup') {
        Text(this.i18n.text('Remove all threads from this group?')).fontSize(16)
        Button(this.i18n.text('Ungroup threads')).constraintSize({ minHeight: 44 }).enabled(!this.groupBusy)
          .onClick((): void => { void this.applyGroup(null); })
      } else {
        if (this.groupMode === 'thread') {
          Scroll() {
            Column({ space: 8 }) {
              ForEach(this.groups(), (group: NamedThreadGroup) => {
                if (group.id !== this.editingGroup?.id) {
                  Button(group.name).width('100%').constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.NORMAL).enabled(!this.groupBusy)
                    .onClick((): void => { void this.applyGroup(group); })
                }
              }, (group: NamedThreadGroup): string => JSON.stringify([group.id, group.name]))
            }.width('100%')
          }.width('100%').constraintSize({ maxHeight: 200 })
          if (this.editingGroup) {
            Button(this.i18n.text('Remove from group')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
              .enabled(!this.groupBusy).onClick((): void => { void this.applyGroup(null); })
          }
          Text(this.i18n.text('New group')).fontSize(16)
        }
        TextInput({ text: this.groupName, placeholder: this.i18n.text('Group name') }).accessibilityText(this.i18n.text('Group name'))
          .maxLength(80).constraintSize({ minHeight: 44 }).enabled(!this.groupBusy)
          .onChange((value: string): void => { this.groupName = value; })
        Button(this.groupMode === 'rename' ? this.i18n.text('Rename group') : this.i18n.text('New group')).constraintSize({ minHeight: 44 })
          .enabled(!this.groupBusy && normalizeThreadGroupName(this.groupName) !== undefined).onClick((): void => { void this.saveGroupName(); })
      }
      if (this.groupFeedback !== '') Text(this.groupFeedback).fontSize(14).fontColor(this.tokens.Error)
    }.width('100%').padding(20).alignItems(HorizontalAlign.Start)
  }

  @Builder threadMenu(thread: ThreadRowData) {
    Menu() {
      ForEach(this.rowActions(thread), (kind: ThreadRowAction) => {
        MenuItem({ content: this.actionLabel(kind) }).constraintSize({ minHeight: 44 })
          .enabled(this.canRunRowAction(thread))
          .onClick((): void => { void this.runRowAction(thread, kind); })
      }, (kind: ThreadRowAction): string => kind)
    }
  }

  @Builder swipeActions(thread: ThreadRowData) {
    Row({ space: 4 }) {
      ForEach(this.rowActions(thread), (kind: ThreadRowAction) => {
        Button({ type: ButtonType.Normal }) {
          Text(this.actionLabel(kind)).fontSize(13).textAlign(TextAlign.Center).fontColor(this.tokens.TextPrimary)
        }.constraintSize({ minWidth: 72, maxWidth: 112, minHeight: 48 }).padding(8).borderRadius(10)
          .buttonStyle(ButtonStyleMode.NORMAL).enabled(this.canRunRowAction(thread))
          .accessibilityText(this.actionLabel(kind))
          .onClick((): void => {
            this.scroller.closeAllSwipeActions();
            void this.runRowAction(thread, kind);
          })
      }, (kind: ThreadRowAction): string => kind)
    }
  }

  @Builder sectionHeader(row: HomeCell) {
    Row() {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 8 }) {
          SymbolGlyph(row.collapsed ? $r('sys.symbol.chevron_right') : $r('sys.symbol.chevron_down'))
            .fontSize(14).fontColor([this.tokens.TextSecondary])
          Column({ space: 4 }) {
            Text(!row.group && row.heading === 'No project' ? this.i18n.text('No project') : row.heading)
              .fontSize(17).fontWeight(FontWeight.Bold).fontColor(this.tokens.TextPrimary)
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
            if (row.label) Text(row.label).fontSize(13).fontColor(this.tokens.TextSecondary)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          Text(String(row.count ?? 0)).fontSize(13).fontColor(this.tokens.TextSecondary)
        }.width('100%')
      }.layoutWeight(1).constraintSize({ minHeight: 48 }).buttonStyle(ButtonStyleMode.TEXTUAL)
        .enabled(this.query.trim() === '').accessibilitySelected(!row.collapsed)
        .onClick((): void => {
          if (row.group) void this.toggleGroup(row.group.id);
          else this.toggleProject(row.key);
        })
      if (row.group !== undefined) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.ellipsis_circle')).fontSize(20).fontColor([this.tokens.TextSecondary])
        }.width(44).height(44).buttonStyle(ButtonStyleMode.TEXTUAL).accessibilityText(this.i18n.text('Group'))
          .enabled(!this.groupBusy).bindMenu(this.groupMenu(row.group))
      } else if (row.project && projectTools(this.state.home, row.project).length > 0) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.ellipsis_circle')).fontSize(20).fontColor([this.tokens.TextSecondary])
        }.width(44).height(44).buttonStyle(ButtonStyleMode.TEXTUAL)
          .accessibilityText(this.i18n.text('More') + ' · ' + row.heading)
          .bindMenu(this.projectMenu(row.project))
      }
    }.width('100%').padding({ top: 8 })
  }

  @Builder groupMenu(group: NamedThreadGroup) {
    Menu() {
      MenuItem({ content: this.i18n.text('Rename group') }).onClick((): void => this.editGroup(group))
      MenuItem({ content: this.i18n.text('Ungroup threads') }).onClick((): void => this.editGroup(group, true))
    }
  }

  @Builder modelSheet() {
    ModelPickerSheet({ models: this.models(this.project?.environmentId ?? ''), selectedInstance: this.model?.instanceId ?? '',
      selectedModel: this.model?.slug ?? '', selectedOptions: this.model?.selection ?? [], close: (): void => { this.pickModel = false; },
      choose: (model: ModelChoice): void => { this.model = model; this.pickModel = false; } })
  }

  @Builder projectSheet() {
    if (this.projectSheetMode === 'add') {
      AddProjectView({ state: this.state, bridge: this.bridge, initialEnvironment: this.project?.environmentId ?? '',
        back: (): void => { this.projectSheetMode = 'list'; },
        setBusy: (busy: boolean): void => { this.adding = busy; },
        added: (project: ProjectChoice, warning: string): void => {
          this.chooseProject(project); this.feedback = warning; this.pickProject = false;
        } })
    } else {
      Column({ space: 12 }) {
        Row() {
          Text(this.i18n.text('Project')).fontSize(20).fontWeight(FontWeight.Medium).fontColor(this.tokens.TextPrimary).layoutWeight(1)
          Button(this.i18n.text('Cancel')).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
            .onClick((): void => { this.pickProject = false; })
        }.width('100%')
        Button(this.i18n.text('Add project')).width('100%').constraintSize({ minHeight: 44 })
          .buttonStyle(ButtonStyleMode.NORMAL).onClick((): void => { this.projectSheetMode = 'add'; })
        List({ space: 2 }) {
          ForEach(this.availableProjects(), (choice: ProjectChoice) => {
            ListItem() {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 12 }) {
                  SymbolGlyph($r('sys.symbol.folder')).fontSize(18).fontColor([this.tokens.TextSecondary])
                  Column({ space: 4 }) {
                    Text(choice.isScratch ? this.i18n.text('No project') : choice.title).fontSize(16).fontColor(this.tokens.TextPrimary).maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                    Text(choice.environmentLabel).fontSize(12).fontColor(this.tokens.TextSecondary).maxLines(1)
                  }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                  if (this.project?.id === choice.id && this.project?.environmentId === choice.environmentId) {
                    SymbolGlyph($r('sys.symbol.checkmark')).fontSize(18).fontColor([this.tokens.Primary])
                  }
                }.width('100%').padding(12)
              }.width('100%').constraintSize({ minHeight: 56 }).buttonStyle(ButtonStyleMode.TEXTUAL)
                .onClick((): void => { this.chooseProject(choice); this.pickProject = false; })
            }
          }, (choice: ProjectChoice): string => JSON.stringify([choice.environmentId, choice.id, choice.title, choice.environmentLabel, choice.isScratch]))
        }.width('100%').layoutWeight(1).scrollBar(BarState.Auto)
      }.width('100%').height('100%').padding(20).alignItems(HorizontalAlign.Start)
    }
  }

  @Builder checkout(project: ProjectChoice) {
    Row({ space: 8 }) {
      Button(this.i18n.text('Current checkout')).layoutWeight(1).constraintSize({ minHeight: 44 })
        .buttonStyle(this.worktree ? ButtonStyleMode.NORMAL : ButtonStyleMode.EMPHASIZED)
        .accessibilitySelected(!this.worktree).onClick((): void => { this.worktree = false; })
      Button(this.i18n.text('New worktree')).layoutWeight(1).constraintSize({ minHeight: 44 })
        .buttonStyle(this.worktree ? ButtonStyleMode.EMPHASIZED : ButtonStyleMode.NORMAL)
        .accessibilitySelected(this.worktree).enabled(this.branches.length > 0 || this.hasWorktreeRepositories)
        .onClick((): void => { this.worktree = true; })
    }.width('100%').enabled(!this.busy)
    if (this.currentBranch()) Text(this.i18n.text('Current branch') + ' · ' + this.currentBranch()).fontSize(14)
    if (this.worktree && (this.branches.length > 0 || this.hasWorktreeRepositories)) {
      Text(this.i18n.text('Base branch')).fontSize(14)
      if (this.branches.length > 0) {
        Select(this.branchOptions()).width('100%').value(this.customRef ? this.i18n.text('Custom') + '…' : this.baseRef).enabled(!this.busy)
          .selected(this.customRef ? this.branches.length : this.branches.findIndex((ref: BranchMessage): boolean => ref.name === this.baseRef))
          .accessibilityText(this.i18n.text('Base branch'))
          .onSelect((index: number): void => this.selectBranch(index))
      }
      if (this.customRef || !this.branches.length) {
        TextInput({ text: this.baseRef, placeholder: 'v1.2.3 / a1b2c3d / HEAD' }).enabled(!this.busy)
          .accessibilityText(this.i18n.text('Base branch')).constraintSize({ minHeight: 44 })
          .onChange((value: string): void => { this.baseRef = value; })
      }
    }
    if (this.branchStatus === 'loading') Text(this.i18n.text('Loading branches…')).fontSize(14)
    else if (this.branchStatus === 'plain') Text(this.i18n.text('Not a Git repository')).fontSize(14)
    else if (this.branchStatus === 'error') {
      Text(this.i18n.text('Could not load branches')).fontSize(14).fontColor(this.tokens.Error)
      Button(this.i18n.text('Retry')).buttonStyle(ButtonStyleMode.TEXTUAL).enabled(!this.busy)
        .onClick((): void => { void this.loadBranches(project, this.nextCursor); })
    } else if (this.nextCursor !== undefined && this.worktree) {
      Button(this.i18n.text('Load more')).buttonStyle(ButtonStyleMode.TEXTUAL).enabled(!this.busy)
        .onClick((): void => { void this.loadBranches(project, this.nextCursor); })
    } else if (!this.branches.length && !this.hasWorktreeRepositories) Text(this.i18n.text('No branches available')).fontSize(14)
  }

  @Builder newThreadSheet() {
    Scroll() {
      Column({ space: 12 }) {
        Row() {
          Text(this.i18n.text('New thread')).fontSize(22).fontWeight(FontWeight.Bold).layoutWeight(1)
          Button(this.i18n.text('Cancel')).enabled(!this.busy).constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
            .onClick((): void => { this.dismissNewThread(); })
        }.width('100%')
        Text(this.i18n.text('Project')).fontSize(14).fontWeight(FontWeight.Medium)
        Button({ type: ButtonType.Normal }) {
          Row({ space: 12 }) {
            SymbolGlyph($r('sys.symbol.folder')).fontSize(18).fontColor([this.tokens.TextSecondary])
            Column({ space: 4 }) {
              Text(this.project?.isScratch ? this.i18n.text('No project') : this.project?.title ?? this.i18n.text('Add project')).fontSize(16).fontColor(this.tokens.TextPrimary)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              Text(this.project?.environmentLabel ?? '').fontSize(12).fontColor(this.tokens.TextSecondary).maxLines(1)
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(13).fontColor([this.tokens.TextSecondary])
          }.width('100%').padding(12)
        }.width('100%').constraintSize({ minHeight: 56 }).borderRadius(10).enabled(!this.busy).buttonStyle(ButtonStyleMode.NORMAL)
          .onClick((): void => { this.projectSheetMode = this.project ? 'list' : 'add'; this.pickProject = true; })
          .bindSheet($$this.pickProject, this.projectSheet(), { height: SheetSize.LARGE, showClose: false,
            shouldDismiss: (action: SheetDismiss): void => { if (!this.adding) action.dismiss(); } })
        Text(this.i18n.text('Model')).fontSize(14).fontWeight(FontWeight.Medium)
        Button(this.modelLabel()).constraintSize({ minHeight: 44 }).enabled(!this.busy)
          .buttonStyle(ButtonStyleMode.NORMAL).onClick((): void => { this.pickModel = true; })
          .bindSheet($$this.pickModel, this.modelSheet(), { height: SheetSize.LARGE, showClose: false })
        if (this.project && !this.project.isScratch) this.checkout(this.project)
        Text(this.i18n.text('First message')).fontSize(14).fontWeight(FontWeight.Medium)
        TextArea({ placeholder: this.i18n.text('What should the agent work on?'), text: this.prompt }).accessibilityText(this.i18n.text('First message'))
          .maxLength(120000).maxLines(6).constraintSize({ minHeight: 78, maxHeight: 152 }).enabled(!this.busy)
          .onChange((text: string): void => { this.prompt = text; })
        if (this.feedback !== '') Text(this.feedback).fontSize(14)
        Button(this.busy ? this.i18n.text('Starting…') : this.i18n.text('Start thread')).width('100%').constraintSize({ minHeight: 48 })
          .enabled(!this.busy && (!this.worktree || this.worktreeBase() !== '') && this.prompt.trim() !== '' && this.model !== undefined &&
            this.state.home.canOperate?.[this.project?.environmentId ?? ''] === true && this.connected(this.project?.environmentId ?? ''))
          .onClick((): void => { void this.submit(); })
      }.width('100%').padding(20).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.Top)
  }

  @Builder emptyContent() {
    Column({ space: 16 }) {
      if (this.emptyState.loading) LoadingProgress().width(32).height(32).color(this.tokens.Primary)
      Text(this.emptyState.title).fontSize(22).fontWeight(FontWeight.Bold).fontColor(this.tokens.TextPrimary)
        .textAlign(TextAlign.Center).width('100%')
      if (this.emptyState.detail !== '') {
        Text(this.emptyState.detail).fontSize(16).fontColor(this.tokens.TextSecondary).textAlign(TextAlign.Center).width('100%')
      }
      if (this.emptyState.action.kind !== 'none') {
        Button(this.emptyState.action.label).constraintSize({ minHeight: 48 })
          .buttonStyle(this.emptyState.action.kind === 'environments' ? ButtonStyleMode.NORMAL : ButtonStyleMode.EMPHASIZED)
          .onClick((): void => this.emptyAction())
      }
    }.width('100%').constraintSize({ maxWidth: 430 }).padding(16).alignItems(HorizontalAlign.Center)
  }

  build() {
    Stack({ alignContent: Alignment.BottomEnd }) {
      Column() {
        Column({ space: 8 }) {
          if (this.hasHomeRows) {
            if (this.state.pairingRequested) {
              Button(this.i18n.text('Review pairing link')).constraintSize({ minHeight: 44 })
                .buttonStyle(ButtonStyleMode.TEXTUAL).onClick((): void => this.pair())
            }
            TextInput({ placeholder: this.i18n.text('Search threads, projects, environments'), text: this.query })
              .constraintSize({ minHeight: 44 }).accessibilityText(this.i18n.text('Search threads'))
              .onChange((text: string): void => { this.query = text; })
            Row({ space: 8 }) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  Circle().width(7).height(7).fill(this.state.network !== 'offline' && this.state.environments.length > 0 &&
                    this.state.environments.every((row): boolean => row.phase === 'connected') ? this.tokens.Success : this.tokens.Warning)
                  Text(this.statusLine()).layoutWeight(1).fontSize(13).fontColor(this.tokens.TextSecondary).textAlign(TextAlign.Start)
                }.width('100%')
              }.layoutWeight(1).constraintSize({ minHeight: 44 }).padding(0).buttonStyle(ButtonStyleMode.TEXTUAL)
                .accessibilityText(this.statusLine() + ' · ' + this.i18n.text('Environments')).onClick((): void => this.openEnvironments())
              Text(this.i18n.text('Show archived')).fontSize(13).fontColor(this.tokens.TextPrimary)
              Toggle({ type: ToggleType.Switch, isOn: this.includeArchived }).accessibilityText(this.i18n.text('Show archived threads'))
                .onChange((enabled: boolean): void => { void this.archivedChanged(enabled); })
            }.constraintSize({ minHeight: 44 }).width('100%')
            if (this.feedback !== '') Text(this.feedback).fontSize(14).fontColor(this.tokens.Error)
            if (this.includeArchived && this.state.home.archivedStatus === 'loading') {
              Text(this.i18n.text('Loading archived threads…')).fontSize(14).fontColor(this.tokens.TextSecondary)
            } else if (this.includeArchived && this.state.home.archivedStatus === 'unavailable') {
              Text(this.i18n.text('Archived threads are unavailable for the connected environments.'))
                .fontSize(14).fontColor(this.tokens.Warning)
            } else if (this.includeArchived && this.state.home.archivedStatus === 'error') {
              Text(this.i18n.text('Could not load archived threads. Check access and retry.'))
                .fontSize(14).fontColor(this.tokens.Error)
            }
            if (this.visibleCount === 0) {
              if (this.query.trim() === '' && !this.includeArchived) {
                Scroll() {
                  Column() { this.emptyContent() }.width('100%').constraintSize({ minHeight: '100%' })
                    .justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
                }.width('100%').layoutWeight(1)
              } else {
                Column() {
                  Text(this.query.trim() !== '' ? this.i18n.text('No threads match your search.') :
                    this.includeArchived && this.state.home.archivedStatus === 'ready' ? this.i18n.text('No archived threads found.') :
                    this.i18n.text('No threads yet.'))
                    .padding(16).fontSize(16).fontColor(this.tokens.TextSecondary).textAlign(TextAlign.Center)
                }.width('100%').layoutWeight(1).justifyContent(FlexAlign.Center)
              }
            } else {
              List({ space: 2, scroller: this.scroller }) {
                LazyForEach(this.source, (row: HomeCell) => {
                  if (row.thread !== undefined) {
                    ListItem() {
                      Row() {
                        ThreadRow({ thread: row.thread, contextLabel: row.label, canOrganize: this.offersGroups(row.thread),
                          organize: (): void => { if (row.thread) this.organize(row.thread); },
                          open: (): void => { if (row.thread) this.openThread(row.thread); } }).layoutWeight(1)
                        Button({ type: ButtonType.Circle }) {
                          SymbolGlyph($r('sys.symbol.ellipsis_circle')).fontSize(20).fontColor([this.tokens.TextSecondary])
                        }.width(44).height(44).buttonStyle(ButtonStyleMode.TEXTUAL)
                          .accessibilityText(this.i18n.text('More') + ' · ' + row.thread.title)
                          .bindMenu(this.threadMenu(row.thread))
                      }.width('100%')
                    }.swipeAction({ end: (): void => { if (row.thread) this.swipeActions(row.thread); } })
                  } else {
                    ListItem() { this.sectionHeader(row) }
                  }
                }, (row: HomeCell): string => row.key)
              }.width('100%').layoutWeight(1).cachedCount(5).padding({ bottom: 88 })
            }
          } else {
            Scroll() {
              Column() { this.emptyContent() }.width('100%').constraintSize({ minHeight: '100%' })
                .justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
            }.width('100%').layoutWeight(1)
          }
        }.width('100%').height('100%').constraintSize({ maxWidth: 720 }).padding({ left: 16, right: 16 })
          .alignItems(HorizontalAlign.Center)
      }.width('100%').height('100%').alignItems(HorizontalAlign.Center)
        .bindSheet($$this.showGroups, this.groupSheet(), { height: SheetSize.FIT_CONTENT, showClose: false,
          shouldDismiss: (action: SheetDismiss): void => { if (!this.groupBusy) action.dismiss(); } })
      if (shouldShowHomeFab(this.state, this.availableProjects().length)) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.plus')).fontSize(24).fontColor([Color.White])
        }.width(56).height(56).backgroundColor(this.tokens.Primary).shadow(ShadowStyle.OUTER_DEFAULT_MD)
          .margin({ right: 16, bottom: 16 }).accessibilityText(this.i18n.text('New thread'))
          .onClick((): void => this.startNew())
      }
    }.width('100%').height('100%')
      .bindSheet($$this.newThread, this.newThreadSheet(), { height: SheetSize.LARGE, showClose: false,
        onDisappear: (): void => { if (!this.pickProject && !this.pickModel) this.dismissNewThread(); },
        shouldDismiss: (action: SheetDismiss): void => { if (!this.busy) action.dismiss(); } })
  }
}
