import { AppStorageV2, KeyboardAvoidMode } from '@kit.ArkUI';
import { IssueDetailMessage, ProjectReadFileResultMessage, PullRequestDetailMessage, PullRequestRefMessage } from '../bridge/BridgeMessages';
import { ThreadRef } from '../bridge/ChatMessages';
import { RuntimeBridge, RuntimeState } from '../bridge/RuntimeBridge';
import { ProjectTool, projectTools } from '../bridge/ThreadSnapshots';
import { connectedEnvironment } from '../features/connection/EnvironmentPicker';
import { DiagnosticsPage } from '../features/connection/DiagnosticsPage';
import { EnvironmentsPage } from '../features/connection/EnvironmentsPage';
import { PairingDialog } from '../features/connection/PairingDialog';
import { FileTreePage } from '../features/files/FileTreePage';
import { FilePreviewPage } from '../features/files/FilePreviewPage';
import { IssueListPage } from '../features/pullrequests/IssueListPage';
import { IssueDetailPage } from '../features/pullrequests/IssueDetailPage';
import { PullRequestListPage } from '../features/pullrequests/PullRequestListPage';
import { PullRequestDetailPage } from '../features/pullrequests/PullRequestDetailPage';
import { ReviewDiffPage } from '../features/review/ReviewDiffPage';
import { SettingsPage } from '../features/settings/SettingsPage';
import { TerminalPage } from '../features/terminal/TerminalPage';
import { DEFAULT_TERMINAL_ID } from '../features/terminal/TerminalModel';
import { ThreadDetailPage } from '../features/thread/ThreadDetailPage';
import { ThreadListPage } from '../features/thread/ThreadListPage';
import { UsagePage } from '../features/usage/UsagePage';
import { AvoidAreaManager, InsetsSnapshot, InsetsState } from '../wiring/AvoidAreaManager';
import { EntryServices } from '../wiring/EntryServices';
import { LocalizationManager } from '../wiring/LocalizationManager';
import { ThemeManager, ThemeTokens } from '../wiring/ThemeManager';

const THREAD = 'thread';
const ENVIRONMENTS = 'environments';
const DIAGNOSTICS = 'diagnostics';
const SETTINGS = 'settings';
const PULL_REQUESTS = 'pull-requests';
const PULL_REQUEST_DETAIL = 'pull-request-detail';
const ISSUES = 'issues';
const ISSUE_DETAIL = 'issue-detail';
const FILES = 'files';
const FILE_PREVIEW = 'file-preview';
const REVIEW = 'review';
const USAGE = 'usage';
const TERMINAL = 'terminal';

interface EnvironmentRoute { environmentId: string; projectId?: string; projectTitle?: string }
interface PullRequestRoute extends EnvironmentRoute { pullRequest: PullRequestDetailMessage; reference?: PullRequestRefMessage }
interface IssueRoute extends EnvironmentRoute { issue: IssueDetailMessage }
interface FileRoute extends EnvironmentRoute { cwd: string; file?: ProjectReadFileResultMessage }
interface TerminalRoute extends EnvironmentRoute { threadId: string; cwd: string; turnCount?: number; terminalId?: string }

@Entry
@ComponentV2
struct Index {
  @Local state: RuntimeState = new RuntimeState();
  @Local bridge: RuntimeBridge | undefined = undefined;
  @Local theme: ThemeManager | undefined = undefined;
  @Local insets: InsetsState = new InsetsState();
  @Provider('themeTokens') tokens: ThemeTokens = new ThemeTokens();
  @Provider('localization') i18n: LocalizationManager = new LocalizationManager();
  @Local shownThread: string = '';
  @Local workspaceWidth: number = 0;
  @Local pairing: boolean = false;
  @Local initialLink: string = '';
  private readonly stack: NavPathStack = new NavPathStack();
  private avoidArea: AvoidAreaManager | undefined;
  private previousKeyboardMode: KeyboardAvoidMode = KeyboardAvoidMode.OFFSET;

  aboutToAppear(): void {
    const context = this.getUIContext();
    this.previousKeyboardMode = context.getKeyboardAvoidMode();
    context.setKeyboardAvoidMode(KeyboardAvoidMode.NONE);
    const services = AppStorageV2.connect(EntryServices);
    this.bridge = services?.bridge;
    this.theme = services?.theme;
    this.avoidArea = services?.avoidArea;
    if (this.theme !== undefined) this.tokens = this.theme.tokens;
    if (this.bridge !== undefined) {
      this.state = this.bridge.state;
      this.i18n = this.bridge.localization;
    } else this.state.status = 'failed';
    this.avoidArea?.registerContentOwner((snapshot: InsetsSnapshot): void => {
      this.insets.top = snapshot.top;
      this.insets.right = snapshot.right;
      this.insets.bottom = Math.max(snapshot.bottom, snapshot.keyboard);
      this.insets.left = snapshot.left;
    });
  }

  aboutToDisappear(): void {
    this.avoidArea?.unregisterContentOwner();
    this.avoidArea = undefined;
    this.getUIContext().setKeyboardAvoidMode(this.previousKeyboardMode);
    this.bridge = undefined;
    this.initialLink = '';
  }

  private open(thread: ThreadRef): void {
    const paths = this.stack.getAllPathName();
    for (let index = paths.length - 1; index >= 0; index--) {
      if (paths[index] !== THREAD) continue;
      const existing = this.stack.getParamByIndex(index) as ThreadRef | undefined;
      if (existing?.id === thread.id && existing?.environmentId === thread.environmentId) {
        this.stack.popToIndex(index);
        return;
      }
    }
    this.stack.pushPath({ name: THREAD, param: thread });
  }
  private activeEnvironment(): string {
    return connectedEnvironment(this.state);
  }
  private openProjectTool(name: ProjectTool, environmentId: string, projectId: string): void {
    const project = this.state.home.projects.find((row): boolean => row.environmentId === environmentId && row.id === projectId);
    if (project === undefined || !projectTools(this.state.home, project).includes(name) || this.state.network === 'offline' ||
      !this.state.environments.some((row): boolean => row.id === environmentId && row.phase === 'connected')) return;
    this.stack.pushPath({ name, param: { environmentId, projectId, projectTitle: project.title } as EnvironmentRoute });
  }

  private developerTitle(name: string, param: Object): string {
    const route = param as EnvironmentRoute;
    const operation = name === PULL_REQUESTS ? this.i18n.text('Pull requests') : this.i18n.text('Issues');
    if (!route.projectId) return operation;
    const title = this.state.home.projects.find((project): boolean =>
      project.environmentId === route.environmentId && project.id === route.projectId)?.title ?? route.projectTitle;
    return title ? `${title} · ${operation}` : operation;
  }
  private openDeveloper(name: string): void {
    const environmentId = this.activeEnvironment();
    if (environmentId === '') {
      if (this.state.environments.length > 0) { this.stack.pushPath({ name: ENVIRONMENTS }); return; }
      this.initialLink = this.bridge?.takePairing() ?? '';
      this.pairing = true;
      return;
    }
    this.stack.pushPath({ name: name, param: { environmentId: environmentId } as EnvironmentRoute });
  }

  @Builder homeOverflowMenu() {
    Menu() {
      MenuItem({ content: this.i18n.text('Usage') }).constraintSize({ minHeight: 44 })
        .contentFontColor(this.tokens.TextPrimary).accessibilityText(this.i18n.text('Usage'))
        .onClick((): void => this.openDeveloper(USAGE))
    }.backgroundColor(this.tokens.Surface)
  }

  @Builder homeMenus() {
    Row({ space: 4 }) {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.gearshape')).fontSize(22).fontColor([this.tokens.TextPrimary])
      }.width(44).height(44).buttonStyle(ButtonStyleMode.TEXTUAL)
        .accessibilityText(this.i18n.text('Settings'))
        .onClick((): void => { this.stack.pushPath({ name: SETTINGS }); })
      Button({ type: ButtonType.Circle }) {
        Image($r('sys.media.ohos_ic_public_device_matebook')).width(22).height(22).fillColor(this.tokens.TextPrimary)
      }.width(44).height(44).buttonStyle(ButtonStyleMode.TEXTUAL)
        .accessibilityText(this.i18n.text('Environments'))
        .onClick((): void => { this.stack.pushPath({ name: ENVIRONMENTS }); })
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.ellipsis_circle')).fontSize(22).fontColor([this.tokens.TextPrimary])
      }.width(44).height(44).buttonStyle(ButtonStyleMode.TEXTUAL)
        .accessibilityText(this.i18n.text('More'))
        .bindMenu(this.homeOverflowMenu(), { placement: Placement.BottomRight, backgroundColor: this.tokens.Surface })
    }.alignItems(VerticalAlign.Center).height(56).padding({ right: 16 })
  }

  @Builder pairSheet() {
    PairingDialog({ bridge: this.bridge, initialLink: this.initialLink, close: (): void => { this.pairing = false; } })
  }

  @Builder destinations(name: string, param: Object) {
    if (name === SETTINGS) {
      NavDestination() { SettingsPage({ bridge: this.bridge, state: this.state, theme: this.theme,
        environments: (): void => { this.stack.pushPath({ name: ENVIRONMENTS }); },
        diagnostics: (): void => { this.stack.pushPath({ name: DIAGNOSTICS }); } }) }.title(this.i18n.text('Settings'))
    } else if (name === DIAGNOSTICS) {
      NavDestination() { DiagnosticsPage({ bridge: this.bridge, state: this.state }) }.title(this.i18n.text('Connection diagnostics'))
    } else if (name === ENVIRONMENTS) {
      NavDestination() { EnvironmentsPage({ bridge: this.bridge, state: this.state,
        diagnostics: (): void => { this.stack.pushPath({ name: DIAGNOSTICS }); } }) }.title(this.i18n.text('Environments'))
    } else if (name === THREAD) {
      NavDestination() { ThreadDetailPage({ bridge: this.bridge, state: this.state, thread: param as ThreadRef, taskSidebar: this.workspaceWidth >= 840, back: (): void => { this.stack.pop(); },
        shown: this.shownThread === (param as ThreadRef).id,
        openTools: (name: string, environmentId: string, threadId: string, cwd: string, turnCount: number, projectId?: string): void => {
          const projectTitle = projectId === undefined ? undefined : this.state.home.projects.find((project): boolean =>
            project.environmentId === environmentId && project.id === projectId)?.title;
          this.stack.pushPath({ name: name, param: { environmentId: environmentId, threadId: threadId, cwd: cwd,
            turnCount: turnCount, projectId: projectId, projectTitle: projectTitle } as TerminalRoute });
        }, openThread: (thread: ThreadRef): void => this.open(thread) }) }.hideTitleBar(true)
        .onShown((): void => { this.shownThread = (param as ThreadRef).id; })
        .onHidden((): void => { if (this.shownThread === (param as ThreadRef).id) this.shownThread = ''; })
    } else if (name === PULL_REQUESTS) {
      NavDestination() { PullRequestListPage({ bridge: this.bridge, state: this.state, environmentId: (param as EnvironmentRoute).environmentId,
        initialProjectId: (param as EnvironmentRoute).projectId ?? '',
        open: (environmentId: string, pullRequest: PullRequestDetailMessage, reference: PullRequestRefMessage): void => this.stack.pushPath({ name: PULL_REQUEST_DETAIL,
          param: { environmentId: environmentId, pullRequest: pullRequest, reference: reference } as PullRequestRoute }) }) }.title(this.developerTitle(PULL_REQUESTS, param))
    } else if (name === PULL_REQUEST_DETAIL) {
      NavDestination() { PullRequestDetailPage({ bridge: this.bridge, environmentId: (param as PullRequestRoute).environmentId,
        pullRequest: (param as PullRequestRoute).pullRequest, resolvedReference: (param as PullRequestRoute).reference }) }.title(this.i18n.text('Pull request'))
    } else if (name === ISSUES) {
      NavDestination() { IssueListPage({ bridge: this.bridge, state: this.state, environmentId: (param as EnvironmentRoute).environmentId,
        initialProjectId: (param as EnvironmentRoute).projectId ?? '',
        open: (environmentId: string, issue: IssueDetailMessage): void => this.stack.pushPath({ name: ISSUE_DETAIL,
          param: { environmentId: environmentId, issue: issue } as IssueRoute }) }) }.title(this.developerTitle(ISSUES, param))
    } else if (name === ISSUE_DETAIL) {
      NavDestination() { IssueDetailPage({ bridge: this.bridge, environmentId: (param as IssueRoute).environmentId,
        issue: (param as IssueRoute).issue }) }.title(this.i18n.text('Issue'))
    } else if (name === FILES) {
      NavDestination() { FileTreePage({ bridge: this.bridge, environmentId: (param as FileRoute).environmentId, cwd: (param as FileRoute).cwd,
        open: (file: ProjectReadFileResultMessage): void => this.stack.pushPath({ name: FILE_PREVIEW,
          param: { environmentId: (param as FileRoute).environmentId, cwd: (param as FileRoute).cwd, file: file } as FileRoute }) }) }.title(this.i18n.text('Files'))
    } else if (name === FILE_PREVIEW) {
      NavDestination() { FilePreviewPage({ file: (param as FileRoute).file }) }.title(this.i18n.text('File preview'))
    } else if (name === REVIEW) {
      NavDestination() { ReviewDiffPage({ bridge: this.bridge, environmentId: (param as TerminalRoute).environmentId,
        threadId: (param as TerminalRoute).threadId, toTurnCount: (param as TerminalRoute).turnCount ?? 0 }) }.title(this.i18n.text('Review diff'))
    } else if (name === USAGE) {
      NavDestination() { UsagePage({ bridge: this.bridge, state: this.state, environmentId: (param as EnvironmentRoute).environmentId }) }.title(this.i18n.text('Usage'))
    } else if (name === TERMINAL) {
      NavDestination() { TerminalPage({ bridge: this.bridge, environmentId: (param as TerminalRoute).environmentId,
        threadId: (param as TerminalRoute).threadId, cwd: (param as TerminalRoute).cwd,
        terminalId: (param as TerminalRoute).terminalId ?? DEFAULT_TERMINAL_ID }) }.title(this.i18n.text('Terminal'))
    }
  }

  build() {
    WithTheme({ theme: { colors: { brand: this.tokens.Primary, fontPrimary: this.tokens.TextPrimary,
      fontSecondary: this.tokens.TextSecondary, backgroundPrimary: this.tokens.Background,
      backgroundSecondary: this.tokens.Surface, compBackgroundPrimary: this.tokens.Card,
      compDivider: this.tokens.Border, warning: this.tokens.Warning, alert: this.tokens.Error,
      confirm: this.tokens.Success } } }) {
      Stack({ alignContent: Alignment.TopStart }) {
        Column().width('100%').height('100%').backgroundColor(this.tokens.Background).hitTestBehavior(HitTestMode.None)
        Column() {
          Navigation(this.stack) {
            ThreadListPage({ bridge: this.bridge, state: this.state, openThread: (thread: ThreadRef): void => this.open(thread),
              openProjectTool: (name: ProjectTool, environmentId: string, projectId: string): void =>
                this.openProjectTool(name, environmentId, projectId),
              openEnvironments: (): void => { this.stack.pushPath({ name: ENVIRONMENTS }); },
              pair: (): void => {
                this.initialLink = this.bridge?.takePairing() ?? '';
                this.pairing = true;
              } })
          }.title('T3 Code').titleMode(NavigationTitleMode.Mini).hideBackButton(true)
            .mode(NavigationMode.Stack).navDestination(this.destinations).menus(this.homeMenus())
            .width('100%').height('100%').backgroundColor(this.tokens.Background)
            .onAreaChange((_old: Area, area: Area): void => { this.workspaceWidth = Number(area.width); })
            .bindSheet($$this.pairing, this.pairSheet(), { height: SheetSize.LARGE, onDisappear: (): void => { this.initialLink = ''; } })
        }.width('100%').height('100%').padding({ top: this.insets.top, right: this.insets.right,
          bottom: this.insets.bottom, left: this.insets.left })
      }.width('100%').height('100%').expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
    }
  }
}
