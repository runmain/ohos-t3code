import { ThemeTokens } from '../../wiring/ThemeManager';
import { ProjectFilter } from './ProjectFilter';
import { EnvironmentPicker } from '../connection/EnvironmentPicker';
import { LocalizationManager } from '../../wiring/LocalizationManager';
import { PullRequestDetailMessage, PullRequestRefMessage, PullRequestListEntryMessage, PullRequestListResultMessage, ListErrorMessage, ListProviderMessage } from '../../bridge/BridgeMessages';
import { ProjectChoice } from '../../bridge/ChatMessages';
import { RuntimeBridge, RuntimeState } from '../../bridge/RuntimeBridge';

@ComponentV2
export struct PullRequestListPage {
  @Consumer('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param state: RuntimeState = new RuntimeState();
  @Param environmentId: string = '';
  @Param open: (environmentId: string, pullRequest: PullRequestDetailMessage, reference: PullRequestRefMessage) => void =
    (_environmentId: string, _pullRequest: PullRequestDetailMessage, _reference: PullRequestRefMessage): void => {};
  @Local rows: PullRequestListResultMessage | undefined = undefined;
  @Local filter: 'all' | 'open' | 'merged' | 'closed' = 'open';
  @Local feedback: string = '';
  @Local busy: boolean = false;

  @Local projectId: string = '';
  @Local query: string = '';
  @Local linkFeedback: string = '';
  private navigation: number = 0;
  private request: number = 0;
  private visible: boolean = false;
  private opening: boolean = false;
  @Param initialProjectId: string = '';
  @Local selectedEnvironment: string = '';

  aboutToAppear(): void {
    this.visible = true;
    this.projectId = this.initialProjectId;
    void this.load();
  }

  private async switchEnvironment(id: string): Promise<void> {
    if (this.scoped()) return;
    this.selectedEnvironment = id;
    this.projectId = '';
    this.query = '';
    await this.load();
  }

  aboutToDisappear(): void { this.visible = false; this.request++; this.navigation++; this.opening = false; this.busy = false; }

  private projects(): ProjectChoice[] {
    if (this.scoped()) return [];
    const id = this.selectedEnvironment || this.environmentId;
    return this.state.home.projects.filter((project: ProjectChoice): boolean => project.environmentId === id && !project.isScratch &&
      project.supportsPullRequests === true && this.state.home.canRead?.[id] === true);
  }

  private scoped(): boolean { return this.initialProjectId !== ''; }

  private requestEnvironment(): string { return this.scoped() ? this.environmentId : this.selectedEnvironment || this.environmentId; }

  private requestProject(): string | undefined { return this.scoped() ? this.initialProjectId : this.projectId || undefined; }

  private scopedProjectAvailable(projectId: string | undefined): boolean {
    if (!this.scoped()) return true;
    return projectId !== undefined && this.state.home.projects.some((project: ProjectChoice): boolean =>
      project.environmentId === this.environmentId && project.id === projectId);
  }

  private visibleEntry(entry: PullRequestListEntryMessage): boolean {
    return this.entries().some((candidate: PullRequestListEntryMessage): boolean => candidate === entry);
  }

  @Monitor('state.home')
  projectsChanged(): void {
    if (this.scoped()) return;
    const environmentId = this.requestEnvironment();
    if (!this.projectId || !this.state.home.liveProjects?.[environmentId] ||
      this.state.home.projects.some((project: ProjectChoice): boolean => project.environmentId === environmentId && project.id === this.projectId)) return;
    this.projectId = '';
    if (this.visible) void this.load();
  }

  private async load(): Promise<void> {
    const bridge = this.bridge;
    const environmentId = this.requestEnvironment();
    if (!bridge || environmentId === '') return;
    const projectId = this.requestProject();
    const request = ++this.request;
    this.navigation++; this.linkFeedback = '';
    this.busy = true; this.feedback = ''; this.rows = undefined; this.opening = false;
    try {
      const rows = await bridge.developer<PullRequestListResultMessage>({ kind: 'pull-request-list', environmentId,
        input: { state: this.filter, projectId, limit: 50 } });
      if (!this.visible || request !== this.request) return;
      this.rows = rows;
      if (rows.failure === 'permission') this.feedback = this.i18n.text('Access denied. Check environment permissions.');
      else if (rows.failure === 'cli-missing' || rows.errors.some((error: ListErrorMessage): boolean => error.reason === 'missing-tool')) {
        this.feedback = this.i18n.text('Install or configure the forge CLI on the host, then retry.');
      } else if (rows.failure === 'cli-unauthenticated') this.feedback = this.i18n.text('Project access failed. Sign in to the forge on the host.');
      else if (rows.failure === 'provider-unsupported') this.feedback = this.i18n.text('Unsupported forge on this host.');
      else if (rows.failure === 'connection') this.feedback = this.i18n.text('Connection failed. Reconnect and retry.');
      else if (rows.failure || rows.errors.length > 0) {
        this.feedback = rows.errors.some((error: ListErrorMessage): boolean => error.reason === 'forbidden' || error.reason === 'unauthenticated')
          ? this.i18n.text('Project access failed. Sign in to the forge on the host.')
          : this.i18n.text('Some projects could not be loaded. Check repository remotes and forge tools on the host.');
      } else if ((rows.providers ?? []).length > 0 && !(rows.providers ?? []).some((provider: ListProviderMessage): boolean => provider.configured)) {
        this.feedback = this.i18n.text('No forge provider is configured. Sign in to the forge on the host.');
      }
    } catch (error) {
      if (this.visible && request === this.request) this.feedback = this.i18n.text('Could not load pull requests. Check the connection and access.');
    } finally { if (this.visible && request === this.request) this.busy = false; }
  }

  private normalized(text: string): string {
    return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  }
  private entries(): PullRequestListEntryMessage[] {
    const term = this.normalized(this.query.trim());
    const entries = this.rows?.entries ?? [];
    if (!term) return entries;
    return entries.filter((entry: PullRequestListEntryMessage): boolean =>
      this.normalized([entry.title, '#' + entry.number, entry.repository, entry.headBranch, entry.baseBranch].join(' ')).includes(term));
  }
  private changeQuery(value: string): void {
    const pasted = value.length - this.query.length > 1;
    this.query = value;
    this.navigation++;
    this.opening = false;
    this.linkFeedback = '';
    if (pasted && /^https?:\/\/\S+\/\d+(?:[/?#]\S*)?$/i.test(value.trim())) void this.openEntry();
  }
  private async submitQuery(): Promise<void> {
    if (/^https?:\/\//i.test(this.query.trim())) await this.openEntry();
  }
  private async openEntry(entry?: PullRequestListEntryMessage): Promise<void> {
    const bridge = this.bridge;
    const environmentId = this.requestEnvironment();
    if (!bridge || environmentId === '' || !this.visible || this.opening) return;
    const projectId = this.requestProject();
    if (!this.scopedProjectAvailable(projectId)) {
      this.linkFeedback = this.i18n.text('Could not open the pull request.');
      return;
    }
    if (entry !== undefined && projectId !== undefined && (!this.visibleEntry(entry) || entry.projectId !== projectId)) {
      this.linkFeedback = this.i18n.text('Could not open the pull request.');
      return;
    }
    const navigation = ++this.navigation;
    this.opening = true;
    this.linkFeedback = '';
    try {
      const ref: PullRequestRefMessage = entry ?
        { projectId: entry.projectId, host: entry.host, repository: entry.repository, number: entry.number } :
        await bridge.developer<PullRequestRefMessage>({ kind: 'resolve-pull-request-url', environmentId,
          input: { url: this.query.trim(), projectId } });
      if (projectId !== undefined && ref.projectId !== projectId) {
        throw new Error('Pull request is outside the current project scope');
      }
      if (!this.scopedProjectAvailable(projectId) || this.requestProject() !== projectId || this.requestEnvironment() !== environmentId) {
        throw new Error('Pull request project is unavailable');
      }
      if (!this.visible || navigation !== this.navigation) return;
      const detail = await bridge.developer<PullRequestDetailMessage>({ kind: 'pull-request-detail', environmentId, input: ref });
      if (this.visible && navigation === this.navigation && this.scopedProjectAvailable(projectId) &&
        this.requestProject() === projectId && this.requestEnvironment() === environmentId &&
        (projectId === undefined || detail.projectId === projectId)) {
        detail.host = ref.host ?? detail.host;
        this.open(environmentId, detail, ref);
      } else if (this.visible && navigation === this.navigation) {
        throw new Error('Pull request is outside the current project scope');
      }
    } catch (error) {
      if (this.visible && navigation === this.navigation) this.linkFeedback = this.i18n.text('Could not open the pull request.');
    } finally { if (navigation === this.navigation) this.opening = false; }
  }

  private filterLabel(value: string): string {
    if (value === 'open') return this.i18n.text('Open', [], '0b5fd614f5e2d41c');
    if (value === 'merged') return this.i18n.text('Merged');
    if (value === 'closed') return this.i18n.text('Closed');
    return this.i18n.text('All');
  }

  private checksLabel(value: string): string {
    if (value === 'passing') return this.i18n.text('Passing');
    if (value === 'failing') return this.i18n.text('Failing');
    if (value === 'pending') return this.i18n.text('Pending');
    return this.i18n.text('Unknown');
  }

  @Builder row(entry: PullRequestListEntryMessage) {
    Column({ space: 5 }) {
      Row({ space: 8 }) {
        Text(`#${entry.number}`).fontSize(13).fontColor($r('sys.color.font_secondary'))
        Text(entry.title).fontSize(16).fontWeight(FontWeight.Medium).layoutWeight(1).maxLines(2)
        Text(this.checksLabel(entry.checksState ?? 'unknown')).fontSize(12).fontColor(entry.checksState === 'failing' ? this.tokens.Error : entry.checksState === 'passing' ? this.tokens.Success : this.tokens.TextSecondary)
      }
      Row({ space: 8 }) {
        Text(`${entry.repository} · ${entry.projectTitle}`).fontSize(12).fontColor($r('sys.color.font_secondary')).layoutWeight(1)
        Text(`${entry.additions} + ${entry.deletions} −`).fontSize(12).fontColor($r('sys.color.font_secondary'))
      }
      Text(`${entry.headBranch} → ${entry.baseBranch}${entry.isDraft ? ` · ${this.i18n.text('Draft')}` : ''}`).fontSize(12).fontColor($r('sys.color.font_secondary'))
    }.width('100%').padding(14).borderRadius(10).backgroundColor($r('sys.color.comp_background_tertiary'))
      .onClick((): void => { void this.openEntry(entry); })
  }

  build() {
    Column({ space: 8 }) {
      if (!this.scoped()) {
        EnvironmentPicker({ state: this.state, selected: this.selectedEnvironment || this.environmentId,
          choose: (id: string): void => { void this.switchEnvironment(id); } })
      }
      TextInput({ text: this.query, placeholder: this.i18n.text('Search pull requests or paste URL') })
        .constraintSize({ minHeight: 44 }).enterKeyType(EnterKeyType.Search).accessibilityText(this.i18n.text('Search pull requests or paste URL'))
        .onChange((value: string): void => this.changeQuery(value))
        .onSubmit((): void => { void this.submitQuery(); })
      if (this.linkFeedback !== '') Text(this.linkFeedback).fontSize(14).fontColor(this.tokens.Error)
      Scroll() { Row({ space: 6 }) {
        ForEach(['open', 'merged', 'closed', 'all'], (value: string) =>
          Button(this.filterLabel(value)).buttonStyle(value === this.filter ? ButtonStyleMode.NORMAL : ButtonStyleMode.TEXTUAL)
            .constraintSize({ minHeight: 44 })
            .onClick((): void => { this.filter = value as 'all' | 'open' | 'merged' | 'closed'; void this.load(); }),
          (value: string): string => value)
        Button(this.busy ? this.i18n.text('Refreshing…') : this.i18n.text('Refresh')).buttonStyle(ButtonStyleMode.TEXTUAL).constraintSize({ minHeight: 44 }).enabled(!this.busy)
          .onClick((): void => { void this.load(); })
      } }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
      if (!this.scoped()) {
        ProjectFilter({ choices: this.projects(), selected: this.projectId, choose: (id: string): void => {
          this.projectId = id; void this.load();
        } })
      }
      if (this.feedback !== '') Text(this.feedback).fontSize(14).fontColor($r('sys.color.font_secondary'))
      if (this.feedback !== '') Button(this.i18n.text('Retry')).buttonStyle(ButtonStyleMode.TEXTUAL).constraintSize({ minHeight: 44 }).enabled(!this.busy).onClick((): void => { void this.load(); })
      if (this.rows === undefined && this.busy) Text(this.i18n.text('Loading pull requests…')).fontSize(14)
      else if (this.feedback === '' && this.linkFeedback === '' && this.entries().length === 0) Text(this.i18n.text('No pull requests found.')).fontSize(14).fontColor($r('sys.color.font_secondary'))
      List({ space: 10 }) {
        ForEach(this.entries(), (entry: PullRequestListEntryMessage) => ListItem() { this.row(entry) },
          (entry: PullRequestListEntryMessage): string => `${entry.host}:${entry.repository}:${entry.number}`)
      }.width('100%').layoutWeight(1).scrollBar(BarState.Auto)
    }.width('100%').height('100%').padding(16)
  }
}
