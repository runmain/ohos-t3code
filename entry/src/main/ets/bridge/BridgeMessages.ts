import { ChatCommand, CodeLine, CommandOutputRequest, ThreadHomeSnapshot } from './ChatMessages';

export type CommandType = 'INIT' | 'STOP' | 'NETWORK' | 'ACTIVITY' | 'PAIR' | 'RETRY' | 'REMOVE' | 'ENABLE' |
  'MEASURE' | 'AUTH_BEGIN' | 'AUTH_CALLBACK' | 'AUTH_CANCEL' | 'SIGN_OUT' | 'REFRESH' | 'CHAT' | 'DEVELOPER' |
  'DEVELOPER_CANCEL';
export type NetworkStatus = 'unknown' | 'online' | 'offline';

export type PullRequestListStateMessage = 'all' | 'open' | 'closed' | 'merged';
export type PullRequestChecksStateMessage = 'passing' | 'failing' | 'pending';
export type PullRequestActionMessage = 'merge' | 'close' | 'reopen';
export type IssueListStateMessage = 'all' | 'open' | 'closed';

export interface PullRequestRefMessage {
  projectId: string;
  host?: string;
  expectedAccountId?: string;
  allowStale?: boolean;
  repository: string;
  number: number;
}
export interface PullRequestActionInputMessage extends PullRequestRefMessage {
  action: PullRequestActionMessage;
  mergeMethod?: string;
  expectedHeadSha?: string;
}
export interface PullRequestApproveInputMessage extends PullRequestRefMessage { expectedHeadSha?: string; body?: string }
export interface PullRequestCommentInputMessage extends PullRequestRefMessage { body: string }

export interface PullRequestListFiltersMessage {
  draft?: 'only' | 'hide';
  review?: 'approved' | 'changes-requested' | 'review-required' | 'none';
  checks?: 'passing' | 'failing';
  labels?: string[][];
  excludedLabels?: string[];
  author?: string;
}

export interface PullRequestListInputMessage {
  state: PullRequestListStateMessage;
  involvement?: 'all' | 'reviewing' | 'authored';
  filters?: PullRequestListFiltersMessage;
  projectId?: string;
  projectIds?: string[];
  host?: string;
  limit?: number;
  cursors?: Object;
  query?: string;
}

export interface PullRequestLabelMessage { name: string; color: string | null; description?: string | null }
export interface PullRequestActorMessage {
  isBot?: boolean;
  login: string;
  name: string | null;
  avatarUrl: string | null;
}
export interface PullRequestCheckMessage {
  name: string;
  status: 'pending' | 'action-required' | 'success' | 'failure' | 'skipped' | 'neutral' | 'cancelled';
  description: string | null;
  url: string | null;
  required?: boolean;
  placeholder?: boolean;
}
export interface PullRequestListEntryMessage {
  provider: string;
  host: string;
  projectId: string;
  projectTitle: string;
  repository: string;
  number: number;
  title: string;
  url: string;
  author: PullRequestActorMessage | null;
  headBranch: string;
  baseBranch: string;
  state: 'open' | 'closed' | 'merged';
  isDraft: boolean;
  mergeability: 'mergeable' | 'conflicting' | 'unknown';
  additions: number;
  deletions: number;
  createdAt: string;
  updatedAt: string;
  labels: PullRequestLabelMessage[];
  reviewDecision?: 'approved' | 'changes-requested' | 'review-required';
  checksState?: PullRequestChecksStateMessage;
}
export interface ListProviderMessage { configured: boolean; }
export interface ListErrorMessage { reason?: string; }

export interface PullRequestListResultMessage {
  entries: PullRequestListEntryMessage[];
  providers: ListProviderMessage[];
  errors: ListErrorMessage[];
  failure?: string;
  truncated: boolean;
  nextCursors: Object;
}
export interface PullRequestChecksResultMessage {
  observedAt?: number;
  state: 'open' | 'closed' | 'merged';
  checks: PullRequestCheckMessage[];
  workflowApprovalsRequired?: number;
}
export interface PullRequestCapabilitiesMessage {
  diff: boolean; comment: boolean; actions: string[]; mergeMethods: string[];
  review: { verdicts: string[] };
}
export interface PullRequestPermissionsMessage { actions: string[]; comment: boolean; verdicts: string[] }
export interface PullRequestMergeCapabilitiesMessage { merge: boolean; squash: boolean; rebase: boolean; 'fast-forward'?: boolean }
export interface PullRequestDiffPageInputMessage extends PullRequestRefMessage { cursor?: string; commit?: string; path?: string }
export interface PullRequestDetailMessage extends PullRequestListEntryMessage {
  body: string;
  workspaceRoot: string;
  changedFiles: number;
  mergedAt: string | null;
  closedAt: string | null;
  reviewers: PullRequestActorMessage[];
  checks: PullRequestCheckMessage[];
  comments?: PullRequestCommentMessage[];
  capabilities?: PullRequestCapabilitiesMessage;
  viewerPermissions?: PullRequestPermissionsMessage;
  mergeCapabilities?: PullRequestMergeCapabilitiesMessage;
  headSha?: string;
}
export interface PullRequestCommentMessage {
  id: string;
  kind: string;
  author: PullRequestActorMessage | null;
  body: string;
  createdAt: string;
  path: string | null;
}
export interface PullRequestActivityMessage {
  comments: PullRequestCommentMessage[];
  commentCount: number;
  commits: Object[];
}
export interface PullRequestDiffResultMessage {
  patch: string;
  truncated: boolean;
  nextCursor: string | null;
  omittedFileStats?: Object[];
  withheldFilesReadable?: boolean;
}
export interface PullRequestDiffFileContentsMessage { oldContents: string; newContents: string }

export interface IssueListInputMessage {
  state: IssueListStateMessage;
  involvement?: 'all' | 'assigned' | 'authored' | 'mentioned';
  projectId?: string;
  excludeProjectIds?: string[];
  host?: string;
  limit?: number;
  cursors?: Object;
  refresh?: boolean;
  query?: string;
  labels?: string[];
  assignee?: string;
  sort?: 'updated' | 'created';
}
export interface IssueLabelMessage { name: string; color: string | null; description?: string | null }
export interface IssueActorMessage { login: string; name: string | null; avatarUrl: string | null }
export interface IssueStateMessage { category: 'open' | 'closed'; name: string; closeReason?: string }
export interface IssueListEntryMessage {
  tracker: string;
  host: string;
  scope: string;
  key: string;
  displayKey: string;
  title: string;
  url: string;
  author: IssueActorMessage | null;
  state: IssueStateMessage;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  assignees: IssueActorMessage[];
  labels: IssueLabelMessage[];
  commentCount: number;
  projectId: string;
  projectTitle: string;
}
export interface IssueListResultMessage {
  entries: IssueListEntryMessage[];
  trackers: ListProviderMessage[];
  errors: ListErrorMessage[];
  failure?: string;
  nextCursors: Object;
}
export interface IssueRefMessage {
  projectId: string;
  tracker: string;
  host?: string;
  scope: string;
  key: string;
}
export interface IssueStateInputMessage extends IssueRefMessage { state: string }
export interface IssueCommentInputMessage extends IssueRefMessage { body: string; audience?: string }
export interface IssueDetailInputMessage extends IssueRefMessage { refresh?: boolean }
export interface IssueCommentMessage {
  id: string;
  author: IssueActorMessage | null;
  body: string;
  createdAt: string;
  url: string | null;
  internal?: boolean;
}
export interface IssueCapabilitiesMessage { create: boolean; edit: boolean; comment: boolean; labels: boolean; assignees: boolean; reactions: boolean; templates: boolean; linkedPullRequests: boolean; events: boolean; search: boolean; internalComments?: boolean }
export interface IssueViewerPermissionsMessage { setState: boolean; comment: boolean; edit: boolean; labels: boolean; assignees: boolean }

export interface IssueDetailMessage extends IssueListEntryMessage {
  writable: boolean;
  capabilities: IssueCapabilitiesMessage;
  viewerPermissions: IssueViewerPermissionsMessage;
  states: IssueStateMessage[];
  viewer: string | null;
  body: string;
  comments: IssueCommentMessage[];
  commentsCursor: string | null;
  events: Object[];
  linkedPullRequests: Object[];
}

export interface ProjectDirectoryEntryMessage { path: string; kind: 'file' | 'directory'; ignored?: boolean }
export interface ProjectFilesResultMessage { entries: ProjectDirectoryEntryMessage[]; truncated: boolean }
export interface ProjectFileContentMessage extends ProjectReadFileResultMessage {}

export interface ProjectListEntriesInputMessage { cwd: string; directoryPath?: string }
export interface ProjectEntryMessage { path: string; kind: 'file' | 'directory'; ignored?: boolean }
export interface ProjectListEntriesResultMessage { entries: ProjectEntryMessage[]; truncated: boolean }
export interface BranchMessage { name: string; current: boolean; isDefault: boolean; isRemote?: boolean }
export interface BranchListMessage {
  isRepo: boolean;
  hasPrimaryRemote: boolean;
  hasWorktreeRepositories?: boolean;
  refs: BranchMessage[];
  nextCursor: number | null;
}
export interface ProjectResultMessage { projectId: string; workspaceRoot?: string; title?: string; commitError?: string }
export interface FilesystemBrowseInputMessage { partialPath: string; cwd?: string }
export interface FilesystemBrowseEntryMessage { name: string; fullPath: string }
export interface FilesystemBrowseResultMessage { up?: string; parentPath: string; entries: FilesystemBrowseEntryMessage[] }
export interface ProjectReadFileInputMessage { cwd: string; relativePath: string; allowMissing?: boolean }
export interface ProjectReadFileResultMessage {
  lines?: CodeLine[];
  formatted?: string;
  relativePath: string;
  contents: string;
  byteLength: number;
  truncated: boolean;
  exists?: boolean;
  readOnly?: boolean;
}


export interface UsageModelSelectorMessage { provider?: string; model: string }
export interface UsageModelFilterMessage { include?: UsageModelSelectorMessage[]; exclude?: UsageModelSelectorMessage[] }
export interface UsageSummaryInputMessage {
  sinceDay: string;
  untilDay: string;
  timeZone: string;
  resolution?: 'day' | 'hour';
  sinceTime?: string;
  untilTime?: string;
  awaitRefresh?: boolean;
  provisional?: boolean;
  maxStaleMs?: number;
  modelFilter?: UsageModelFilterMessage;
  ifRevision?: string;
}
export interface UsageTokenTotalsMessage {
  uncachedInputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}
export interface UsageBucketMessage {
  day: string;
  hourStart?: string;
  provider: string;
  model: string;
  totals: UsageTokenTotalsMessage;
  costUsd: number;
  cacheSavingsUsd: number;
  records: number;
  unpricedRecords: number;
  sessions: number;
  costSource?: string;
}
export interface UsageSourceMessage {
  status: string;
  scannedFiles: number;
  skippedFiles: number;
  malformedRecords: number;
  distinctSessions: number;
  message: string | null;
}
export interface UsageSummaryMessage {
  contractVersion: number;
  readAt: string;
  timeZone: string;
  sinceDay: string;
  untilDay: string;
  buckets: UsageBucketMessage[];
  sources: UsageSourceMessage[];
  pricing: Object;
  scanDurationMs: number;
  modelFilter?: UsageModelFilterMessage;
  accessRequests?: Object[];
  revision?: string;
  notModified?: boolean;
}
export interface UsageLimitWindowMessage { id: string; label: string; usedPercent: number; resetsAt?: string }
export interface UsageLimitAccountMessage {
  id: string;
  label: string;
  checkedAt: string;
  windows: UsageLimitWindowMessage[];
  unavailable: boolean;
  needsUsageAccess: boolean;
  zeroSpendCap: boolean;
}
export interface UsageLimitsMessage { accounts: UsageLimitAccountMessage[]; sourceErrors: string[] }

export interface TerminalSessionSnapshotMessage {
  threadId: string;
  terminalId: string;
  cwd: string;
  status: string;
  history: string;
  label: string;
  updatedAt: string;
  pid?: number | null;
  exitCode?: number | null;
  exitSignal?: number | null;
  sequence?: number;
  sessionGeneration?: string;
  incremental?: boolean;
  cols?: number;
  rows?: number;
  error?: string;
}
export interface TerminalAttachInputMessage {
  threadId: string;
  terminalId: string;
  cwd?: string;
  worktreePath?: string | null;
  cols?: number;
  rows?: number;
  maxHistoryBytes?: number;
  afterSequence?: number;
  sessionGeneration?: string;
  resume?: boolean;
  restartIfNotRunning?: boolean;
  stopOnSettle?: boolean;
}
export interface TerminalWriteInputMessage { threadId: string; terminalId: string; data: string }
export interface TerminalResizeInputMessage { threadId: string; terminalId: string; cols: number; rows: number }
export interface TerminalCloseInputMessage { threadId: string; terminalId?: string; deleteHistory?: boolean }
export interface TerminalStreamEventMessage {
  type: string;
  data?: string;
  snapshot?: TerminalSessionSnapshotMessage;
  message?: string;
  exitCode?: number | null;
  exitSignal?: number | null;
  pendingControlSequence?: string;
  hasRunningSubprocess?: boolean;
  label?: string;
  cols?: number;
  rows?: number;
}
export interface DeveloperEvent { kind: 'terminal'; event: TerminalStreamEventMessage }
export interface DeveloperEventEnvelope extends DeveloperEvent { environmentId: string; threadId: string; terminalId: string }
export interface DeveloperAckMessage { ok: boolean }

export type DeveloperCommand =
  | { kind: 'command-output'; environmentId: string; input: CommandOutputRequest }
  | { kind: 'archived-shell-snapshot'; environmentId: string }
  | { kind: 'html-render-preview'; environmentId: string; input: { attachmentId: string; title: string } }
  | { kind: 'markdown-link'; environmentId: string; input: { threadId: string; href: string; workspaceRoot: string } }
  | { kind: 'tool-image-preview'; environmentId: string; input: { threadId: string; itemId: string; index: number } }
  | { kind: 'markdown-image-preview'; environmentId: string; input: { threadId: string; source: string; workspaceRoot: string } }
  | { kind: 'attachment-preview'; environmentId: string; input: { attachmentId: string; fileName: string; mimeType: string } }
  | { kind: 'parse-diff'; environmentId: string; patch: string; offset?: number; path?: string }
  | { kind: 'diff-page'; environmentId: string; diffId: string; offset: number; path?: string }
  | { kind: 'release-diff'; environmentId: string; diffId: string }
  | { kind: 'thread-diff'; environmentId: string; input: { threadId: string; toTurnCount: number } }
  | { kind: 'resolve-pull-request-url'; environmentId: string; input: { url: string; projectId?: string } }
  | { kind: 'pull-request-list'; environmentId: string; input: PullRequestListInputMessage }
  | { kind: 'pull-request-detail'; environmentId: string; input: PullRequestRefMessage }
  | { kind: 'pull-request-checks'; environmentId: string; input: PullRequestRefMessage }
  | { kind: 'pull-request-activity'; environmentId: string; input: PullRequestRefMessage }
  | { kind: 'pull-request-diff'; environmentId: string; input: PullRequestRefMessage & { cursor?: string; commit?: string; path?: string } }
  | { kind: 'pull-request-diff-file-contents'; environmentId: string; input: PullRequestRefMessage & { commit?: string; changeType: string; oldPath: string; newPath: string } }
  | { kind: 'pull-request-approve'; environmentId: string; input: PullRequestRefMessage & { expectedHeadSha?: string; body?: string } }
  | { kind: 'pull-request-action'; environmentId: string; input: PullRequestRefMessage & { action: PullRequestActionMessage; mergeMethod?: string; expectedHeadSha?: string } }
  | { kind: 'pull-request-comment'; environmentId: string; input: PullRequestRefMessage & { body: string } }
  | { kind: 'issue-list'; environmentId: string; input: IssueListInputMessage }
  | { kind: 'issue-detail'; environmentId: string; input: IssueRefMessage & { refresh?: boolean } }
  | { kind: 'issue-comment'; environmentId: string; input: IssueRefMessage & { body: string; audience?: string } }
  | { kind: 'issue-state'; environmentId: string; input: IssueRefMessage & { state: string } }
  | { kind: 'file-tree'; environmentId: string; input: ProjectListEntriesInputMessage }
  | { kind: 'file-search'; environmentId: string; input: { cwd: string; query: string; limit: number; kind?: 'file' | 'directory' } }
  | { kind: 'vcs-list-refs'; environmentId: string; input: { cwd: string; projectId?: string; cursor?: number; limit?: number } }
  | { kind: 'project-ensure-scratch'; environmentId: string }
  | { kind: 'project-create'; environmentId: string; input: { workspaceRoot: string } }
  | { kind: 'project-create-new'; environmentId: string; input: { name: string } }
  | { kind: 'filesystem-browse'; environmentId: string; input: FilesystemBrowseInputMessage }
  | { kind: 'file-content'; environmentId: string; input: ProjectReadFileInputMessage }
  | { kind: 'set-thread-groups-enabled'; environmentId: string; input: { threadGroupsEnabled: boolean } }
  | { kind: 'usage-summary'; environmentId: string; input: UsageSummaryInputMessage }
  | { kind: 'usage-limits'; environmentId: string }
  | { kind: 'terminal-attach'; environmentId: string; input: TerminalAttachInputMessage }
  | { kind: 'terminal-write'; environmentId: string; input: TerminalWriteInputMessage }
  | { kind: 'terminal-resize'; environmentId: string; input: TerminalResizeInputMessage }
  | { kind: 'terminal-close'; environmentId: string; input: TerminalCloseInputMessage };

export interface CloudConfigMessage { clerkPublishableKey: string; clerkTemplate: string; relayUrl: string }

export interface RuntimeCommand {
  cloudConfig?: CloudConfigMessage;
  type: CommandType;
  id?: number;
  value?: string;
  extra?: string;
  ticket?: string;
  enabled?: boolean;
  time?: number;
  network?: NetworkStatus;
  chat?: ChatCommand;
  developer?: DeveloperCommand;
  developerId?: number;
}

export interface EnvironmentRow {
  id: string;
  label: string;
  enabled: boolean;
  route: string;
  phase: string;
  stage: string;
  reason: string;
}

export interface ConnectionSnapshot {
  environments?: EnvironmentRow[];
  home?: ThreadHomeSnapshot;
  network?: NetworkStatus;
  cloudRefreshing?: boolean;
  cloudListed?: boolean;
  cloudError?: boolean;
}

export interface RuntimeEvent {
  type: 'READY' | 'BOOT_FAILED' | 'SNAPSHOT' | 'THREAD' | 'DONE' | 'ERROR' | 'STOPPED' | 'DEVELOPER_EVENT';
  id?: number;
  value?: string;
  extra?: string;
  latency?: number;
  message?: string;
  developerEvent?: DeveloperEvent;
}
