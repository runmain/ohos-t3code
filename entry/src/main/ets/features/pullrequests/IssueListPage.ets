import { ProjectFilter } from './ProjectFilter';
import { EnvironmentPicker } from '../connection/EnvironmentPicker';
import { LocalizationManager } from '../../wiring/LocalizationManager';
import { IssueDetailMessage, IssueListEntryMessage, IssueListResultMessage, IssueRefMessage, ListErrorMessage, ListProviderMessage } from '../../bridge/BridgeMessages';
import { ProjectChoice } from '../../bridge/ChatMessages';
import { RuntimeBridge, RuntimeState } from '../../bridge/RuntimeBridge';

@ComponentV2
export struct IssueListPage {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param state: RuntimeState = new RuntimeState();
  @Param open: (environmentId: string, issue: IssueDetailMessage) => void = (): void => {};
  @Param environmentId: string = '';
  @Local rows: IssueListResultMessage | undefined = undefined;
  @Local filter: 'all' | 'open' | 'closed' = 'open';
  @Local projectId: string = '';
  @Local feedback: string = '';
  @Local busy: boolean = false;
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
    await this.load();
  }

  aboutToDisappear(): void { this.visible = false; this.request++; this.opening = false; this.busy = false; }

  private projects(): ProjectChoice[] {
    if (this.scoped()) return [];
    const id = this.selectedEnvironment || this.environmentId;
    return this.state.home.projects.filter((project: ProjectChoice): boolean => project.environmentId === id && !project.isScratch &&
      project.supportsIssues === true && this.state.home.canRead?.[id] === true);
  }

  private scoped(): boolean { return this.initialProjectId !== ''; }

  private requestEnvironment(): string { return this.scoped() ? this.environmentId : this.selectedEnvironment || this.environmentId; }

  private requestProject(): string | undefined { return this.scoped() ? this.initialProjectId : this.projectId || undefined; }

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
    this.busy = true; this.feedback = ''; this.rows = undefined; this.opening = false;
    try {
      const rows = await bridge.developer<IssueListResultMessage>({ kind: 'issue-list', environmentId,
        input: { state: this.filter, projectId, limit: 50, sort: 'updated' } });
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
      } else if ((rows.trackers ?? []).length > 0 && !(rows.trackers ?? []).some((provider: ListProviderMessage): boolean => provider.configured)) {
        this.feedback = this.i18n.text('No forge provider is configured. Sign in to the forge on the host.');
      }
    } catch (error) {
      if (this.visible && request === this.request) this.feedback = this.i18n.text('Could not load issues. Check the connection and access.');
    } finally { if (this.visible && request === this.request) this.busy = false; }
  }

  private async detail(issue: IssueListEntryMessage): Promise<void> {
    const bridge = this.bridge;
    const environmentId = this.requestEnvironment();
    if (!bridge || environmentId === '' || !this.visible || this.opening) return;
    const projectId = this.requestProject();
    if (projectId !== undefined && issue.projectId !== projectId) {
      this.feedback = this.i18n.text('Could not open the issue.');
      return;
    }
    const request = this.request;
    this.opening = true;
    try {
      const input: IssueRefMessage = { projectId: issue.projectId, tracker: issue.tracker, host: issue.host, scope: issue.scope, key: issue.key };
      const value = await bridge.developer<IssueDetailMessage>({ kind: 'issue-detail', environmentId: environmentId, input: input });
      if (this.visible && request === this.request) this.open(environmentId, value);
    } catch (error) { if (this.visible && request === this.request) this.feedback = this.i18n.text('Could not open the issue.'); }
    finally { if (request === this.request) this.opening = false; }
  }
  private filterLabel(value: string): string {
    if (value === 'open') return this.i18n.text('Open', [], '0b5fd614f5e2d41c');
    if (value === 'closed') return this.i18n.text('Closed');
    return this.i18n.text('All');
  }
  build() {
    Column({ space: 8 }) {
      if (!this.scoped()) {
        EnvironmentPicker({ state: this.state, selected: this.selectedEnvironment || this.environmentId,
          choose: (id: string): void => { void this.switchEnvironment(id); } })
      }
      Scroll() { Row({ space: 8 }) {
        ForEach(['open', 'closed', 'all'], (value: string) =>
          Button(this.filterLabel(value)).constraintSize({ minHeight: 44 })
            .buttonStyle(value === this.filter ? ButtonStyleMode.NORMAL : ButtonStyleMode.TEXTUAL)
            .onClick((): void => { this.filter = value as 'all' | 'open' | 'closed'; void this.load(); }), (value: string): string => value)
        Button(this.i18n.text('Refresh')).buttonStyle(ButtonStyleMode.TEXTUAL).constraintSize({ minHeight: 44 }).enabled(!this.busy).onClick((): void => { void this.load(); })
      } }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
      if (!this.scoped()) {
        ProjectFilter({ choices: this.projects(), selected: this.projectId, choose: (id: string): void => {
          this.projectId = id; void this.load();
        } })
      }
      if (this.feedback !== '') Text(this.feedback).fontSize(14).fontColor($r('sys.color.font_secondary'))
      if (this.feedback !== '') Button(this.i18n.text('Retry')).buttonStyle(ButtonStyleMode.TEXTUAL).constraintSize({ minHeight: 44 }).enabled(!this.busy).onClick((): void => { void this.load(); })
      if (this.busy) Text(this.i18n.text('Loading issues…')).fontSize(14)
      else if (this.feedback === '' && (this.rows?.entries.length ?? 0) === 0) Text(this.i18n.text('No issues found.')).fontSize(14).fontColor($r('sys.color.font_secondary'))
      List({ space: 10 }) {
        ForEach(this.rows?.entries ?? [], (issue: IssueListEntryMessage) => ListItem() {
          Column({ space: 6 }) {
            Text(`${issue.displayKey} · ${issue.title}`).fontSize(16).fontWeight(FontWeight.Medium).maxLines(3)
            Text(issue.state.name).fontSize(14).fontColor($r('sys.color.font_secondary'))
          }.width('100%').padding(14).alignItems(HorizontalAlign.Start)
            .onClick((): void => { void this.detail(issue); })
        }, (issue: IssueListEntryMessage): string => `${issue.host}:${issue.scope}:${issue.key}:${issue.updatedAt}`)
      }.width('100%').layoutWeight(1)
    }.width('100%').height('100%').padding(16)
  }
}
