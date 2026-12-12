import { FilesystemBrowseEntryMessage, FilesystemBrowseResultMessage, ProjectResultMessage } from '../../bridge/BridgeMessages';
import { EnvironmentModels, ProjectChoice } from '../../bridge/ChatMessages';
import { projectPathPreview } from './ProjectPaths';
import { RuntimeBridge, RuntimeState } from '../../bridge/RuntimeBridge';
import { LocalizationManager } from '../../wiring/LocalizationManager';
import { connectedEnvironment, EnvironmentPicker } from '../connection/EnvironmentPicker';

// Keep this entry-side fallback aligned with @t3tools/contracts DEFAULT_RUNTIME_MODE.
const DEFAULT_RUNTIME_MODE = 'full-access';

@ComponentV2
export struct AddProjectView {
  @Consumer('localization') i18n: LocalizationManager = new LocalizationManager();
  @Param state: RuntimeState = new RuntimeState();
  @Param bridge: RuntimeBridge | undefined = undefined;
  @Param initialEnvironment: string = '';
  @Param back: () => void = () => {};
  @Param setBusy: (busy: boolean) => void = () => {};
  @Param added: (project: ProjectChoice, warning: string) => void = () => {};
  @Local environmentId: string = '';
  @Local createNew: boolean = false;
  @Local name: string = '';
  @Local directory: FilesystemBrowseResultMessage | undefined = undefined;
  @Local retryPath: string = '';
  @Local loading: boolean = false;
  @Local saving: boolean = false;
  @Local feedback: string = '';
  private saveFeedback: boolean = false;
  private browseFailed: boolean = false;
  private request: number = 0;
  private userNavigated: boolean = false;
  private initialBase: string = '';

  aboutToAppear(): void {
    const connected = this.state.environments.some((row): boolean => row.id === this.initialEnvironment && row.phase === 'connected');
    void this.switchEnvironment(connected ? this.initialEnvironment : connectedEnvironment(this.state));
  }

  aboutToDisappear(): void { this.request++; }

  @Monitor('state.home', 'state.environments', 'state.network')
  onProjectSettingsChanged(): void {
    this.projectSettingsChanged();
  }

  private projectSettingsChanged(): void {
    if (this.saving) return;
    if (!this.environmentId) {
      const id = connectedEnvironment(this.state);
      if (id) void this.switchEnvironment(id);
      return;
    }
    if (this.createNew && !this.newProjectsRoot()) {
      this.createNew = false;
      this.name = '';
    }
    if (this.createNew || !this.canAdd()) return;
    const canResume = !this.loading && !this.browseFailed;
    if (this.userNavigated) {
      if (canResume && this.retryPath !== '') void this.browse(this.retryPath, 'resume');
      return;
    }
    const target = this.initialDirectory();
    if (target !== this.initialBase || (canResume && (!this.directory || this.retryPath !== ''))) {
      void this.browse(target, 'auto');
    }
  }

  private canAdd(): boolean {
    return this.state.network !== 'offline' && this.state.home.canOperate?.[this.environmentId] === true &&
      this.state.environments.some((row): boolean => row.id === this.environmentId && row.phase === 'connected');
  }

  private selectedEnvironment(): EnvironmentModels | undefined {
    return this.state.home.models.find((row: EnvironmentModels): boolean => row.environmentId === this.environmentId);
  }

  private initialDirectory(): string {
    return this.selectedEnvironment()?.addProjectBaseDirectory?.trim() || '~/';
  }

  private newProjectsRoot(): string {
    return this.selectedEnvironment()?.newProjectsRoot?.trim() ?? '';
  }

  private projectSummary(): string {
    const root = this.newProjectsRoot();
    const name = this.name.trim();
    if (!name) return this.i18n.text('Goes in %1$s', [root]);
    return this.i18n.text('Creates %1$s', [projectPathPreview(root, name)]);
  }

  private clearFeedback(): void {
    this.saveFeedback = false;
    this.feedback = '';
  }

  private selectMode(createNew: boolean): void {
    if (this.createNew === createNew || this.saving) return;
    this.clearFeedback();
    this.browseFailed = false;
    this.createNew = createNew;
    if (createNew) {
      if (this.loading) {
        this.request++;
        this.loading = false;
      }
      if (!this.userNavigated && this.retryPath !== '') this.initialBase = '';
    } else {
      this.projectSettingsChanged();
    }
  }

  private editName(value: string): void {
    this.name = value;
    this.clearFeedback();
  }

  private async switchEnvironment(id: string): Promise<void> {
    if (this.saving) return;
    this.request++;
    this.environmentId = id;
    this.userNavigated = false;
    this.browseFailed = false;
    this.initialBase = '';
    this.name = '';
    this.clearFeedback();
    this.directory = undefined;
    this.retryPath = '';
    this.loading = false;
    if (!this.newProjectsRoot()) this.createNew = false;
    if (!this.createNew) await this.browse(this.initialDirectory(), 'auto');
  }

  private async browse(path: string, kind: 'manual' | 'auto' | 'resume' = 'manual'): Promise<void> {
    if (!this.bridge || !this.canAdd() || this.saving) return;
    if (kind === 'auto') this.initialBase = path;
    else this.userNavigated = true;
    this.browseFailed = false;
    const request = ++this.request;
    this.loading = true;
    this.retryPath = path;
    if (kind === 'manual' || !this.saveFeedback) this.clearFeedback();
    try {
      const directory = await this.bridge.developer<FilesystemBrowseResultMessage>({ kind: 'filesystem-browse',
        environmentId: this.environmentId, input: { partialPath: path } });
      if (request === this.request) {
        this.directory = directory;
        this.retryPath = '';
      }
    } catch (error) {
      if (request === this.request) {
        this.browseFailed = true;
        if (!this.saveFeedback) this.feedback = this.i18n.text('Could not open folder');
      }
    } finally { if (request === this.request) this.loading = false; }
  }

  private async save(): Promise<void> {
    const bridge = this.bridge;
    const name = this.name.trim();
    const workspaceRoot = this.retryPath ? '' : this.directory?.parentPath ?? '';
    if (!bridge || !this.canAdd() || this.saving || this.loading || !(this.createNew ? name && this.newProjectsRoot() : workspaceRoot)) return;
    const environmentId = this.environmentId;
    const request = ++this.request;
    let completed = false;
    this.saving = true;
    this.setBusy(true);
    this.clearFeedback();
    try {
      const result = this.createNew ?
        await bridge.developer<ProjectResultMessage>({ kind: 'project-create-new', environmentId, input: { name } }) :
        await bridge.developer<ProjectResultMessage>({ kind: 'project-create', environmentId, input: { workspaceRoot } });
      if (request !== this.request) return;
      const existing = this.state.home.projects.find((p: ProjectChoice): boolean => p.environmentId === environmentId && p.id === result.projectId);
      const environment = this.state.environments.find((row): boolean => row.id === environmentId);
      const project: ProjectChoice = existing ?? { id: result.projectId, title: result.title || name, cwd: result.workspaceRoot,
        environmentId, environmentLabel: environment?.label || environmentId,
        runtimeMode: this.selectedEnvironment()?.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE };
      completed = true;
      this.added(project, result.commitError ? this.i18n.text('Project created, but the initial commit failed.') : '');
    } catch (error) {
      if (request === this.request) {
        this.saveFeedback = true;
        this.feedback = this.i18n.text('Could not add project');
      }
    } finally {
      this.saving = false;
      this.setBusy(false);
      if (!completed && request === this.request) this.projectSettingsChanged();
    }
  }

  @Builder folders() {
    if (this.loading) {
      LoadingProgress().width(32).height(32)
    } else if (this.directory) {
      Text(this.directory.parentPath).fontSize(14).width('100%')
      if (this.retryPath) {
        Row({ space: 8 }) {
          Button(this.i18n.text('Retry')).onClick((): void => { void this.browse(this.retryPath); })
          Button(this.i18n.text('Back')).onClick((): void => { void this.browse(this.directory?.parentPath ?? this.initialDirectory()); })
        }
      }
      Button(this.i18n.text('Add this folder')).width('100%').constraintSize({ minHeight: 44 }).enabled(!this.retryPath)
        .onClick((): void => { void this.save(); })
      if (this.directory.up) {
        Button(this.i18n.text('Parent folder')).buttonStyle(ButtonStyleMode.TEXTUAL).constraintSize({ minHeight: 44 })
          .onClick((): void => { void this.browse(this.directory?.up ?? this.initialDirectory()); })
      }
      ForEach(this.directory.entries, (item: FilesystemBrowseEntryMessage) => {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 10 }) {
            SymbolGlyph($r('sys.symbol.folder')).fontSize(18)
            Text(item.name).layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).accessibilityLevel('no')
          }.width('100%')
        }.width('100%').constraintSize({ minHeight: 44 }).buttonStyle(ButtonStyleMode.TEXTUAL)
          .onClick((): void => { void this.browse(item.fullPath); })
      }, (item: FilesystemBrowseEntryMessage): string => item.fullPath)
    } else {
      Button(this.i18n.text('Retry')).onClick((): void => {
        this.clearFeedback();
        void this.browse(this.retryPath || this.initialDirectory(), 'auto');
      })
    }
  }

  build() {
    Scroll() {
      Column({ space: 10 }) {
        Row() {
          Text(this.i18n.text('Add project')).fontSize(20).fontWeight(FontWeight.Medium).layoutWeight(1)
          Button(this.i18n.text('Back')).buttonStyle(ButtonStyleMode.TEXTUAL).constraintSize({ minHeight: 44 })
            .onClick((): void => { this.back(); })
        }.width('100%')
        EnvironmentPicker({ state: this.state, selected: this.environmentId,
          choose: (id: string): void => { void this.switchEnvironment(id); } })
        if (!this.canAdd()) {
          Text(this.i18n.text('Project creation unavailable')).fontSize(14)
        } else {
          Row({ space: 8 }) {
            Button(this.i18n.text('Existing folder')).layoutWeight(1).constraintSize({ minHeight: 44 })
              .buttonStyle(this.createNew ? ButtonStyleMode.NORMAL : ButtonStyleMode.EMPHASIZED)
              .accessibilitySelected(!this.createNew).onClick((): void => { this.selectMode(false); })
            Button(this.i18n.text('New project')).layoutWeight(1).constraintSize({ minHeight: 44 })
              .enabled(!!this.newProjectsRoot())
              .buttonStyle(this.createNew ? ButtonStyleMode.EMPHASIZED : ButtonStyleMode.NORMAL)
              .accessibilitySelected(this.createNew).onClick((): void => { this.selectMode(true); })
          }.width('100%')
          if (this.feedback) Text(this.feedback).fontSize(14)
          if (this.createNew && this.newProjectsRoot()) {
            TextInput({ placeholder: this.i18n.text('Project name'), text: this.name }).maxLength(200)
              .onChange((value: string): void => { this.editName(value); })
            Text(this.projectSummary()).width('100%').fontSize(14)
            Button(this.i18n.text('Create project')).width('100%').constraintSize({ minHeight: 44 })
              .enabled(!!this.name.trim()).onClick((): void => { void this.save(); })
          } else {
            this.folders()
          }
        }
      }.width('100%').padding(20).alignItems(HorizontalAlign.Start).enabled(!this.saving)
    }.width('100%').height('100%').align(Alignment.Top)
  }
}
