export interface MarkdownSpan {
  key: string;
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  url?: string;
}

export interface MarkdownToken { key: string; text: string; kind: 'plain' | 'keyword' | 'string' | 'number' | 'comment' }
export interface CodeLine { key: string; number: number; tokens: MarkdownToken[] }
export interface MessageAttachment { id: string; name: string; type: string; mimeType: string; sizeBytes: number }
export interface HtmlReport { attachmentId: string; title: string; height: number }
export interface MarkdownCell { key: string; spans: MarkdownSpan[] }
export interface MarkdownRow { key: string; cells: MarkdownCell[] }
export interface MarkdownListItem { key: string; blocks: MarkdownBlock[]; checked?: boolean }
export interface MarkdownBlock {
  key: string;
  kind: 'heading' | 'paragraph' | 'code' | 'list' | 'quote' | 'table' | 'rule' | 'image';
  source?: string;
  spans?: MarkdownSpan[];
  level?: number;
  text?: string;
  language?: string;
  tokens?: MarkdownToken[];
  blocks?: MarkdownBlock[];
  ordered?: boolean;
  start?: number;
  items?: MarkdownListItem[];
  rows?: MarkdownRow[];
}

export interface ThreadRef { environmentId: string; id: string; title: string; cwd?: string }
export interface NamedThreadGroup { id: string; name: string }
export interface ThreadRowData extends ThreadRef {
  group?: NamedThreadGroup;
  settled?: boolean;
  key: string;
  projectId: string;
  projectTitle: string;
  environmentLabel: string;
  at: number;
  status: string;
  interruptibleRunId?: string;
  unread: boolean;
  archived: boolean;
  parentThreadId?: string;
  parentEnvironmentId?: string;
  relationship?: string;
  rootThreadId?: string;
}
export type RuntimeMode = 'approval-required' | 'auto-accept-edits' | 'auto' | 'full-access';
export interface ProjectChoice {
  isScratch?: boolean; startFromOrigin?: boolean; runtimeMode: RuntimeMode; supportsPullRequests?: boolean; supportsIssues?: boolean;
  id: string; title: string; environmentId: string; environmentLabel: string; cwd?: string;
}
export interface ModelOptionSelection { id: string; value: string | boolean }
export interface ModelOptionChoice { id: string; label: string; isDefault?: boolean }
export interface ReasoningOption { type: 'select' | 'boolean'; id: string; label: string; currentValue?: string | boolean; options: ModelOptionChoice[] }
export interface ModelChoice {
  provider: string; instanceId: string; slug: string; label: string; traits: string[];
  reasoning?: ReasoningOption[]; selection?: ModelOptionSelection[];
}
export interface ContextUsage { used: number; max?: number; percentage?: number }
export interface ChildTask { startedAt?: number; instanceId?: string; key: string; title: string; status: string; model: string; detail: string; thread?: ThreadRef }
export interface EnvironmentModels {
  environmentId: string;
  choices: ModelChoice[];
  scratchWorkspaceRoot?: string;
  newProjectsRoot?: string;
  addProjectBaseDirectory?: string;
  defaultRuntimeMode?: RuntimeMode;
}
export interface ThreadHomeSnapshot {
  liveProjects?: Record<string, boolean>;
  threadGroupsEnabled?: Record<string, boolean>;
  threadGroupsSupported?: Record<string, boolean>;
  threadSettlementSupported?: Record<string, boolean>;
  canRead?: Record<string, boolean>;
  canOperate?: Record<string, boolean>;
  canWriteSettings?: Record<string, boolean>;
  threads: ThreadRowData[];
  projects: ProjectChoice[];
  models: EnvironmentModels[];
  syncing: boolean;
  incremental?: boolean;
  removedThreads?: string[];
  threadOrder?: string[];
  archivedStatus?: 'idle' | 'loading' | 'ready' | 'error' | 'unavailable';
}
export interface WorkImage { key: string; name: string; threadId?: string; source?: string; itemId?: string; index?: number }
export interface CommandOutputRequest { threadId: string; itemId: string }
export interface WorkEntry {
  key: string; kind?: string; label: string; detail: string; status: string; summary?: string;
  output?: string; outputRequest?: CommandOutputRequest; program?: string; duration?: number; exitCode?: number; images?: WorkImage[]
}
export interface QuestionOption { label: string; description: string; value: string }
export interface InputQuestion {
  id: string;
  header: string;
  question: string;
  options: QuestionOption[];
  multiple: boolean;
  minimum: number;
  custom: boolean;
  initial: string;
  required: boolean;
}
export interface ApprovalOption { label: string; decision: string; warning?: string }
export interface ResolvedAnswer { id: string; question: string; answer: string }
export interface ActionRequest {
  resolvedAnswers?: ResolvedAnswer[];
  id: string;
  kind: 'approval' | 'input' | 'handoff' | 'link';
  title: string;
  detail: string;
  pending: boolean;
  actionable: boolean;
  status: string;
  options: ApprovalOption[];
  questions: InputQuestion[];
  destinationId?: string;
  projectId?: string;
}
export interface HandoffTarget {
  id: string;
  label: string;
  projectId: string;
  projects: HandoffProject[];
  reason: string;
}
export interface HandoffProject { id: string; title: string }
export interface TimelineRow {
  key: string;
  attribution?: 'guest';
  guestName?: string;
  revision: number;
  kind: 'user' | 'assistant' | 'work' | 'action' | 'notice' | 'task' | 'html' | 'mcpApp';
  label?: string;
  status?: string;
  text: string;
  blocks: MarkdownBlock[];
  attachments: MessageAttachment[];
  streaming: boolean;
  work: WorkEntry[];
  activity?: WorkEntry[];
  render?: HtmlReport;
  action?: ActionRequest;
  task?: ChildTask;
  turnStartedAt?: number;
  turnCompletedAt?: number;
  turnDurationMs?: number;
  turnRunningSince?: number;
}
export interface QueuedPrompt { id: string; text: string }
export interface ProviderCommandInput { hint: string }
export interface ProviderCommand { name: string; description?: string; input?: ProviderCommandInput }
export interface ThreadDetailSnapshot {
  commands: ProviderCommand[];
  commandsPending: boolean;
  projectId?: string;
  watch: number;
  incremental?: boolean;
  removed?: string[];
  order?: string[];
  cwd?: string;
  context?: ContextUsage;
  children?: ChildTask[];
  parent?: ThreadRef;
  modelOptions?: ModelOptionSelection[];
  turnCount?: number;
  title: string;
  status: string;
  error: boolean;
  rows: TimelineRow[];
  queued: QueuedPrompt[];
  active: boolean;
  interruptibleRunId?: string;
  archived: boolean;
  hasEarlier: boolean;
  hasMoreHistory: boolean;
  latestUserMessageAt: string | null;
  model: string;
  instanceId: string;
  canOperate: boolean;
  canAdminister: boolean;
  handoff?: ThreadRef;
}
export interface NativeAttachment {
  name: string;
  mimeType: string;
  type: 'image' | 'file';
  bytes: ArrayBuffer;
}
export interface AnswerValue { id: string; values: string[]; multiple: boolean }
export type ThreadRowAction = 'settle' | 'unsettle' | 'archive' | 'restore';
export interface ChatCommand {
  kind: 'watch' | 'unwatch' | 'history' | 'create' | 'send' | 'edit-queued' | 'reorder-queued' | 'cancel-queued' | 'stop' | 'model' | 'approval' |
    'input' | 'dismiss-input' | 'handoff-options' | 'handoff' | 'link-options' | 'link-answer' | 'visit' | 'set-group' | 'rename' | ThreadRowAction;
  environmentId: string;
  threadId?: string;
  watch?: number;
  projectId?: string;
  instanceId?: string;
  model?: string;
  modelOptions?: ModelOptionSelection[];
  text?: string;
  attachments?: NativeAttachment[];
  requestId?: string;
  decision?: string;
  answers?: AnswerValue[];
  destinationId?: string;
  address?: string;
  pairingCode?: string;
  runId?: string;
  beforeRunId?: string | null;
  group?: NamedThreadGroup | null;
  expectedGroup?: NamedThreadGroup | null;
  newGroupName?: string;
  worktreeBase?: string;
  startFromOrigin?: boolean;
  projectCwd?: string;
  runtimeMode?: RuntimeMode;
}
