import { DEFAULT_RUNTIME_MODE, type OrchestrationV2ArchivedShellSnapshot, type OrchestrationV2ShellSnapshot, type OrchestrationV2ThreadProjection, type OrchestrationV2TurnItem,
  type ServerConfig, orchestrationV2RunWorkStartedAt } from '@t3tools/contracts';
import * as Equal from 'effect/Equal';
import { isScratchProject } from '@t3tools/client-runtime/state/projects';
import { resolveProjectSettings } from '@t3tools/shared/projectSettings';
import { resolveUserMessagePresentation } from '../../../../packages/client-runtime/src/userMessage.ts';
import { isImageReferencesOnly, replaceComposerContextReferences } from '@t3tools/shared/composerContextReferences';
import { getQuestionAnswerText } from '../../../../packages/client-runtime/src/work-log/userInput.ts';
import { derivePendingThreadRequests } from '@t3tools/client-runtime/state/threadRequests';
import type { ActionRequest, ModelChoice, ProjectChoice, ProviderCommand, ReasoningOption, ThreadRowData, TimelineRow, WorkEntry, WorkImage } from '../../entry/src/main/ets/bridge/ChatMessages.ts';
import { latestProviderTurnTokenUsage, deriveLatestContextWindowSnapshot } from '@t3tools/client-runtime/state/contextWindow';
import { REASONING_EFFORT_OPTION_IDS } from '@t3tools/client-runtime/state/threadExecution';
import type { ChildTask, ContextUsage } from '../../entry/src/main/ets/bridge/ChatMessages.ts';
import { makeMarkdownParser } from './markdown.ts';
import { htmlRenderFromToolItem, sentMessageFromToolItem, mcpAppFromToolItem, toolOutputImages } from '@t3tools/shared/toolOutput';
import { commandDisplayText, commandProgramName } from '../../../../packages/client-runtime/src/work-log/commandLabel.ts';

const interruptible = (status: string) => status === 'preparing' || status === 'starting' || status === 'running';

export function projectRunState(runs: OrchestrationV2ThreadProjection['runs']) {
  let latest: typeof runs[number] | undefined;
  for (const run of runs) {
    if (run.status !== 'queued' && (!latest || run.ordinal > latest.ordinal)) latest = run;
  }
  const activity = latest && latest.completedAt == null && (interruptible(latest.status) || latest.status === 'waiting') ? latest : undefined;
  return { activity, active: activity !== undefined && interruptible(activity.status) };
}

export function projectShell(snapshot: OrchestrationV2ShellSnapshot, environmentId: string, environmentLabel: string,
  groupsEnabled = false, scratchWorkspaceRoot?: string, settings?: ServerConfig['settings'],
  capabilities?: ServerConfig['environment']['capabilities']) {
  const projects: ProjectChoice[] = snapshot.projects.filter((p) => p.archivedAt == null).map((p) => {
    const resolvedSettings = settings ? resolveProjectSettings(settings, p.id).settings : undefined;
    const scratch = isScratchProject(p, scratchWorkspaceRoot);
    const git = !scratch && (p.repositoryIdentity?.locator.source === 'git-remote' || (p.trackedFolders?.length ?? 0) > 0);
    const rootGit = !scratch && p.repositoryIdentity?.locator.source === 'git-remote';
    return {
      id: p.id, title: p.title, environmentId, environmentLabel, cwd: p.workspaceRoot,
      startFromOrigin: resolvedSettings?.newWorktreesStartFromOrigin ?? true,
      runtimeMode: resolvedSettings?.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE,
      ...(scratch ? { isScratch: true } : {}),
      ...(git && capabilities?.pullRequests === true ? { supportsPullRequests: true } : {}),
      ...(rootGit && capabilities?.issues === true ? { supportsIssues: true } : {}),
    };
  });
  const names = new Map(snapshot.projects.map((p) => [p.id, isScratchProject(p, scratchWorkspaceRoot) ? 'No project' : p.title]));
  const threads: ThreadRowData[] = [...snapshot.threads, ...snapshot.archivedThreads].flatMap((t) => {
    if (t.deletedAt !== null) return [];
    const at = t.latestVisibleMessage?.updatedAt.epochMilliseconds ?? t.updatedAt.epochMilliseconds;
    return [{ key: JSON.stringify([environmentId, t.id]), id: t.id, environmentId, environmentLabel, title: t.title,
      projectId: t.projectId, projectTitle: names.get(t.projectId) ?? 'project.unknown', cwd: t.worktreePath ?? snapshot.projects.find((p) => p.id === t.projectId)?.workspaceRoot, at,
      parentThreadId: t.delegatedFrom?.threadId ?? t.lineage.parentThreadId ?? undefined,
      parentEnvironmentId: t.delegatedFrom?.environmentId ?? environmentId,
      relationship: t.delegatedFrom ? 'subagent' : t.lineage.relationshipToParent ?? undefined,
      rootThreadId: t.lineage.rootThreadId, settled: t.settledOverride === 'settled',
      group: groupsEnabled && !t.delegatedFrom && t.lineage.relationshipToParent !== 'subagent' ? t.group ?? undefined : undefined,
      status: t.pendingRuntimeRequest === null ? t.status : 'thread.attention',
      interruptibleRunId: t.activeRunId && !t.latestRunStopRequested && interruptible(t.status) &&
        (!t.pendingRuntimeRequest || t.pendingRuntimeRequest.blocking === false) ? t.activeRunId : undefined,
      unread: t.latestVisibleMessage !== null && at > (t.lastVisitedAt?.epochMilliseconds ?? 0), archived: t.archivedAt !== null }];
  });
  return { projects, threads };
}

/** Projects the read-only archive page into the same public rows as the live shell. */
export function projectArchivedThreads(snapshot: OrchestrationV2ArchivedShellSnapshot, environmentId: string,
  environmentLabel: string): ThreadRowData[] {
  const names = new Map(snapshot.projects.map((project) => [project.id, project.title]));
  return snapshot.threads.flatMap((thread) => {
    if (thread.deletedAt !== null) return [];
    const at = thread.latestVisibleMessage?.updatedAt.epochMilliseconds ?? thread.updatedAt.epochMilliseconds;
    return [{ key: JSON.stringify([environmentId, thread.id]), id: thread.id, environmentId, environmentLabel,
      title: thread.title, projectId: thread.projectId, projectTitle: names.get(thread.projectId) ?? 'project.unknown',
      cwd: thread.worktreePath ?? snapshot.projects.find((project) => project.id === thread.projectId)?.workspaceRoot,
      at, parentThreadId: thread.delegatedFrom?.threadId ?? thread.lineage.parentThreadId ?? undefined,
      parentEnvironmentId: thread.delegatedFrom?.environmentId ?? environmentId,
      relationship: thread.delegatedFrom ? 'subagent' : thread.lineage.relationshipToParent ?? undefined,
      rootThreadId: thread.lineage.rootThreadId, settled: thread.settledOverride === 'settled',
      status: thread.pendingRuntimeRequest === null ? thread.status : 'thread.attention',
      interruptibleRunId: undefined, unread: thread.latestVisibleMessage !== null &&
        at > (thread.lastVisitedAt?.epochMilliseconds ?? 0), archived: true }];
  });
}

export { groupThreads } from '../../entry/src/main/ets/bridge/ThreadGroups.ts';

export function projectReviewTurnCount(projection: Pick<OrchestrationV2ThreadProjection, 'runs' | 'checkpoints'>): number {
  const completed = new Set(projection.runs.filter((run) =>
    run.status === 'completed' || run.status === 'interrupted' || run.status === 'cancelled').map((run) => run.id));
  return projection.checkpoints.reduce((latest, checkpoint) =>
    (checkpoint.status === 'ready' || checkpoint.status === 'missing') && checkpoint.runId !== null && completed.has(checkpoint.runId) ?
      Math.max(latest, checkpoint.appRunOrdinal ?? 0) : latest, 0);
}

export function projectCommands(providers: ServerConfig['providers'], instanceId: string, cwd: string) {
  const provider = providers.find((candidate) => candidate.instanceId === instanceId &&
    candidate.status !== 'disabled' && candidate.status !== 'error');
  const workspace = provider?.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
  const commands = new Map<string, ProviderCommand>();
  for (const command of workspace?.slashCommands ?? provider?.slashCommands ?? []) {
    const name = command.name.trim().replace(/^\//, '');
    const key = name.toLowerCase();
    if (!name || key === 'model' || /[\s/\\]/u.test(name)) continue;
    const match = commands.get(key) ?? { name };
    const description = command.description?.trim();
    if (!match.description && description) match.description = description;
    if (!match.input && command.input) match.input = command.input;
    commands.set(key, match);
  }
  if (workspace && provider) {
    for (const { name, description, input } of provider.slashCommands) {
      const match = commands.get(name.toLowerCase());
      if (match && !match.description && description) match.description = description;
      if (match && !match.input && input) match.input = input;
    }
  }
  return { commands: [...commands.values()], commandsPending: workspace ? workspace.slashCommandsPending === true :
    provider?.catalogDigest !== undefined && provider.catalogDigest !== provider.loadedCatalogDigest };
}

export function projectModels(providers: ServerConfig['providers']): ModelChoice[] {
  return providers.flatMap((provider) => provider.status === 'disabled' || provider.status === 'error' ? [] :
    provider.models.map((model) => {
      const reasoning = (model.capabilities?.optionDescriptors ?? []).flatMap((option): ReasoningOption[] => {
        if (option.role === 'mode') return [];
        const supported = option.id === 'thinking' || (option.type === 'select' && (option.role === 'reasoning' ||
          REASONING_EFFORT_OPTION_IDS.includes(option.id) || option.id === 'thinkingLevel'));
        return supported ? [{ type: option.type, id: option.id, label: option.label, currentValue: option.currentValue,
          options: option.type === 'select' ? option.options.map((choice) => ({ ...choice })) : [] }] : [];
      });
      return { provider: provider.displayName ?? provider.driver, instanceId: provider.instanceId,
        slug: model.slug, label: model.name, reasoning, traits: [
          ...(model.isDefault ? ['Default'] : []), ...(model.badge === 'new' ? ['New'] : []),
          ...(model.isCustom ? ['Custom'] : []), ...(model.isLegacy ? ['Legacy'] : []),
          ...(reasoning.length ? ['Reasoning'] : []),
        ] };
    }));
}

function userMessageText(text: string, item: Extract<OrchestrationV2TurnItem, { type: 'user_message' }>): string {
  if (!text.includes('t3-context://')) return text;
  const hasImages = item.attachments?.some((asset) => asset.type === 'image');
  if (hasImages && isImageReferencesOnly(text)) return '';
  return replaceComposerContextReferences(text, (ref) => hasImages && ref.kind === 'image' ? '' : ref.label || ref.kind).trim();
}

export function projectContext(projection: OrchestrationV2ThreadProjection): ContextUsage | undefined {
  const provider = projection.providerThreads.find((row) => row.id === projection.thread.activeProviderThreadId);
  const usage = latestProviderTurnTokenUsage(projection.providerTurns, projection, provider);
  const context = deriveLatestContextWindowSnapshot(projection.visibleTurnItems, usage, provider);
  return context === null ? undefined : { used: context.usedTokens,
    ...(context.maxTokens != null && context.maxTokens > 0 ? { max: context.maxTokens } : {}),
    ...(context.usedPercentage != null ? { percentage: context.usedPercentage } : {}) };
}

export function projectChildTasks(projection: OrchestrationV2ThreadProjection, environmentId: string): ChildTask[] {
  const tasks = new Map<string, ChildTask>();

  for (const item of projection.visibleTurnItems.map((row) => row.item)) {
    if (item.type !== 'subagent') continue;
    const title = item.title || item.prompt.split('\n')[0]!.slice(0, 100) || 'Subtask';
    const remote = item.remoteChild;
    tasks.set(item.subagentId, { key: item.subagentId, startedAt: item.startedAt?.epochMilliseconds, title, status: item.status, model: '',
      detail: item.progress?.slice(0, 240) || '',
      thread: remote ? { environmentId: remote.environmentId, id: remote.threadId, title: remote.title || title } :
        item.childThreadId ? { environmentId, id: item.childThreadId, title } : undefined });
  }
  for (const task of projection.subagents) {
    const title = task.title || task.prompt.split('\n')[0]!.slice(0, 100) || 'Subtask';
    const remote = task.remoteChild;
    tasks.set(task.id, { key: task.id, startedAt: task.startedAt?.epochMilliseconds ?? tasks.get(task.id)?.startedAt,
      instanceId: task.providerInstanceId, title, status: task.status, model: task.executedModel || task.model || '',
      detail: task.progress?.slice(0, 240) || '',
      thread: remote ? { environmentId: remote.environmentId, id: remote.threadId, title: remote.title || title } :
        task.childThreadId ? { environmentId, id: task.childThreadId, title } : undefined });
  }
  const seen = new Set<string>();
  return [...tasks.values()].reverse().sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0)).filter(task => {
    if (!task.thread) return true;
    const key = JSON.stringify([task.thread.environmentId, task.thread.id]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function projectQueue(projection: Pick<OrchestrationV2ThreadProjection, 'messages' | 'runs'>) {
  const messages = new Map(projection.messages.map((message) => [message.id, message]));
  return projection.runs.filter((run) => run.status === 'queued')
    .sort((a, b) => (a.queuePosition ?? a.ordinal) - (b.queuePosition ?? b.ordinal) || a.ordinal - b.ordinal)
    .flatMap((run) => {
      const message = messages.get(run.userMessageId);
      return message && message.delegatedCompletion === undefined && message.notification === undefined ?
        [{ id: run.id, text: message.text }] : [];
    });
}

export function projectRequests(projection: OrchestrationV2ThreadProjection): Map<string, ActionRequest> {
  const pending = derivePendingThreadRequests(projection);
  const result = new Map<string, ActionRequest>();
  for (const approval of pending.approvals) {
    result.set(approval.requestId, {
      id: approval.requestId, kind: 'approval', title: approval.appName ?? 'Approval requested',
      detail: [approval.detail, approval.reason].filter(Boolean).join('\n'), pending: true,
      actionable: approval.responseCapability === 'live', status: 'Pending', questions: [],
      options: (approval.options ?? [{ label: 'Allow', decision: 'accept' }, { label: 'Reject', decision: 'decline' }]).slice(),
    });
  }
  for (const input of pending.userInputs) {
    result.set(input.requestId, { id: input.requestId, kind: 'input', title: 'Input requested', detail: '', pending: true,
      actionable: input.responseCapability !== 'not_resumable', status: 'Pending', questions: input.questions.map((q) => ({
        id: q.id, header: q.header, question: q.question,
        options: q.options.map((o) => ({ label: o.label, description: o.description, value: o.value ?? o.label })),
        multiple: q.multiSelect, minimum: q.minSelections ?? 1,
        custom: q.allowCustomAnswer ?? q.options.length === 0, initial: q.initialAnswer ?? '', required: q.required !== false,
      })), options: input.dismissible ? [{ label: 'Dismiss', decision: 'dismiss' }] : [] });
  }
  const inputs = new Map<string, Extract<OrchestrationV2TurnItem, { type: 'user_input_request' }>>();
  for (const item of projection.turnItems) if (item.type === 'user_input_request') inputs.set(item.requestId, item);
  for (const { item } of projection.visibleTurnItems) {
    if (item.type === 'user_input_request' && (item.questionAnswer || !inputs.has(item.requestId))) inputs.set(item.requestId, item);
  }
  const requests = new Map(projection.runtimeRequests.map((request) => [String(request.id), request]));
  for (const input of inputs.values()) {
    const request = requests.get(input.requestId);
    if (request?.status === 'pending' || (!request && !input.questionAnswer)) continue;
    const resolvedAnswers = input.questions.map((q) => {
      const answer = getQuestionAnswerText(input.questionAnswer?.answers[q.id] ?? request?.answers?.[q.id], q);
      return { id: q.id, question: q.question || q.header, answer: answer.trim() ? answer : '' };
    });
    result.set(input.requestId, { id: input.requestId, kind: 'input', resolvedAnswers, title: 'Input requested',
      detail: '', pending: false, actionable: false, status: request?.status ?? 'resolved', options: [], questions: [] });
  }
  for (const request of projection.runtimeRequests) {
    if (result.has(request.id) || request.status === 'pending') continue;
    const kind = request.kind === 'user_input' ? 'input' : 'approval';
    result.set(request.id, { id: request.id, kind, title: kind === 'input' ? 'Input requested' : 'Approval requested',
      detail: '', pending: false, actionable: false, status: request.decision ?? request.status, options: [], questions: [] });
  }
  return result;
}

// Never forward arbitrary arguments, tool transcripts, credentials or image bytes to ArkUI.
export function publicToolFields(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const source = value as Record<string, unknown>;
  const lines: string[] = [];
  for (const key of ['path', 'filePath', 'file_path', 'relativePath', 'directory', 'line', 'offset', 'limit',
    'count', 'total', 'exitCode', 'success', 'created', 'linkedCount', 'unlinkedCount']) {
    const field = source[key];
    if (typeof field === 'boolean' || typeof field === 'number' ||
      (typeof field === 'string' && /^(path|filePath|file_path|relativePath|directory)$/.test(key) &&
        /^[\p{L}\p{N}_. /@\\-]{1,320}$/u.test(field))) lines.push(key + ': ' + field);
  }
  return lines.join('\n');
}

export function workImages(item: Extract<OrchestrationV2TurnItem, { type: 'dynamic_tool' }>,
  threadId: string = item.threadId, itemId: string = item.id): WorkImage[] {
  if (item.status !== 'completed') return [];
  const images: WorkImage[] = [];
  const path = item.viewedImagePath?.trim();
  if (path) images.push({ key: item.id + ':viewed', threadId, source: path, name: path.split(/[\\/]/).at(-1) ?? '' });
  const seen = new Set<string>();
  toolOutputImages(item.output).forEach((image, index) => {
    if (image.data) {
      if (seen.has(image.data) || (path?.startsWith('data:') && path === 'data:' + image.mimeType + ';base64,' + image.data)) return;
      seen.add(image.data);
    }
    images.push({ key: item.id + ':' + index, threadId, itemId, index, name: '' });
  });
  return images;
}

function workEntry(item: OrchestrationV2TurnItem, sourceThreadId?: string, sourceItemId?: string): WorkEntry | undefined {
  const base = { key: item.id, kind: item.type, status: item.status,
    ...(item.startedAt != null && item.completedAt != null ? { duration: Math.max(0,
      item.completedAt.epochMilliseconds - item.startedAt.epochMilliseconds) } : {}) };
  switch (item.type) {
    case 'command_execution': return { ...base, label: item.title ?? 'Command',
      program: item.status === 'running' && item.input ? commandProgramName(item.input) ?? undefined : undefined,
      summary: commandDisplayText(item.input).replace(/\s+/gu, ' ').slice(0, 200),
      detail: item.input, output: item.outputOmitted ? undefined : item.output, exitCode: item.exitCode };
    case 'file_change': return { ...base, label: item.title ?? 'File change', detail: item.fileName };
    case 'file_search': return { ...base, label: item.title ?? 'File search', detail: item.pattern ?? '' };
    case 'web_search': return { ...base, label: item.title ?? 'Web search', detail: item.patterns?.join(', ') ?? '' };
    case 'reasoning': return { ...base, label: 'Reasoning', detail: '' };
    case 'dynamic_tool': return { ...base, label: item.title || item.toolName || 'Tool call',
      detail: publicToolFields(item.input) || item.viewedImagePath || item.toolName || 'Tool call',
      output: publicToolFields(item.output) || undefined,
      images: workImages(item, sourceThreadId, sourceItemId) };
    default: return undefined;
  }
}

const activeChild = (task: ChildTask) => ['running', 'pending', 'queued'].includes(task.status);

function liveActivity(work: WorkEntry[], active: { id: string; status: string }, tasks: readonly ChildTask[]): WorkEntry[] {
  const waiting = active.status === 'waiting';
  const child = waiting && tasks.find(activeChild);
  const summary = work.findLast((entry) => entry.kind === 'reasoning');
  const tool = !waiting && work.findLast((entry) => entry.kind !== 'reasoning' && entry.status === 'running');
  const lines: WorkEntry[] = [];
  if (summary && tool) lines.push({ ...summary, status: active.status, label: 'Thinking', detail: '' });
  if (tool) {
    lines.push({ key: tool.key, label: tool.label, kind: tool.kind, status: tool.status, program: tool.program, detail: '' });
  } else {
    lines.push({ key: `activity:${active.id}`, kind: child ? 'subagent' : 'reasoning', status: active.status,
      label: waiting ? child ? 'Waiting for subtask' : 'Waiting' : ['preparing', 'starting'].includes(active.status) ? 'Starting…' : 'Thinking',
      detail: child ? child.title : '' });
  }
  return lines;
}

type CachedTimelineRow = { signature: readonly unknown[]; row: TimelineRow; item?: OrchestrationV2TurnItem };
type TurnBounds = { first: number; last: number };
type TurnTimes = Pick<TimelineRow, 'turnStartedAt' | 'turnCompletedAt' | 'turnDurationMs' | 'turnRunningSince'>;

function projectTurnTimes(groups: ReadonlyMap<string, TurnBounds>, runs: OrchestrationV2ThreadProjection['runs'],
  activeId: string | undefined) {
  const times = new Map<number, TurnTimes>();
  for (const run of runs) {
    const group = groups.get(run.id);
    if (!group) continue;
    const start = orchestrationV2RunWorkStartedAt(run)?.epochMilliseconds;
    if (!Number.isFinite(start)) continue;
    times.set(group.first, { turnStartedAt: start });
    const end = run.completedAt?.epochMilliseconds;
    if (end !== undefined && Number.isFinite(end)) {
      times.set(group.last, { ...times.get(group.last), turnCompletedAt: end, turnDurationMs: Math.max(0, end - start) });
    } else if (run.id === activeId && run.completedAt == null) {
      times.set(group.last, { ...times.get(group.last), turnRunningSince: start });
    }
  }
  return times;
}

export function makeTimelineProjector() {
  const parseMarkdown = makeMarkdownParser();
  let revision = 0;
  let previous = new Map<string, CachedTimelineRow>();
  return (visible: ReadonlyArray<{ item: OrchestrationV2TurnItem; sourceThreadId?: string; sourceItemId?: string }>, requests: ReadonlyMap<string, ActionRequest> = new Map(),
    tasks: ReadonlyArray<ChildTask> = [], active?: { id: string; status: string },
    runs: OrchestrationV2ThreadProjection['runs'] = []): TimelineRow[] => {
    const next = new Map<string, CachedTimelineRow>();
    const rows: TimelineRow[] = [];
    const groups = new Map<string, TurnBounds>();
    const append = (entry: CachedTimelineRow, runId: string | null | undefined) => {
      next.set(entry.row.key, entry);
      const index = rows.push(entry.row) - 1;
      if (runId == null) return;
      const group = groups.get(runId);
      if (group) group.last = index;
      else groups.set(runId, { first: index, last: index });
    };
    const add = (key: string, runId: string | null | undefined, signature: readonly unknown[],
      data: () => Omit<TimelineRow, 'key' | 'revision'>, item?: OrchestrationV2TurnItem) => {
      const cached = previous.get(key);
      const row = cached && Equal.equals(cached.signature, signature) ? cached.row : { key, revision: ++revision, ...data() };
      append(cached?.row === row && cached.item === item ? cached : { signature, row, item }, runId);
    };
    const empty = { text: '', blocks: [], attachments: [], streaming: false, work: [] };
    let run: string | null = null;
    let work: WorkEntry[] = [];
    const flush = (activity?: WorkEntry[]) => {
      if (work.length === 0 && !activity) return;
      const entries = work;
      const key = entries.length ? `work:${entries[0]!.key}` : `activity:${active?.id}`;
      add(key, entries.length ? run : active?.id, ['work', entries, activity],
        () => ({ ...empty, kind: 'work', work: entries, streaming: !!activity, activity }));
      work = [];
    };
    let waitingOnVisibleChild = false;
    const shown = new Set<string>();
    const action = (value: ActionRequest, runId?: string | null) => {
      shown.add(value.id);
      add(`request:${value.id}`, runId, ['action', value], () => ({ ...empty, kind: 'action', action: value }));
    };
    for (const { item, sourceThreadId, sourceItemId } of visible) {
      const render = item.type === 'dynamic_tool' && item.status === 'completed' ? htmlRenderFromToolItem(item) : undefined;
      if (render) {
        flush();
        add(item.id, item.runId, ['html', render], () => ({ ...empty, kind: 'html', render }));
        continue;
      }
      if (item.type === 'dynamic_tool' && item.status === 'completed') {
        const text = sentMessageFromToolItem(item);
        if (text) {
          flush();
          add(item.id, item.runId, ['sent', text], () => ({ ...empty, kind: 'assistant', text, blocks: parseMarkdown(text, item.id) }));
          continue;
        }
        const app = mcpAppFromToolItem(item);
        if (app) {
          flush();
          add(item.id, item.runId, ['app', app.server, app.tool], () => ({ ...empty, kind: 'mcpApp', text: app.server + ' · ' + app.tool }));
          continue;
        }
      }
      const entry = workEntry(item, sourceThreadId, sourceItemId);
      if (entry) {
        if ((item.type === 'command_execution' || item.type === 'dynamic_tool') && item.outputOmitted && (sourceThreadId ?? item.threadId)) {
          entry.outputRequest = { threadId: sourceThreadId ?? item.threadId, itemId: sourceItemId ?? item.id };
        }
        if (item.runId !== run) flush();
        run = item.runId;
        work.push(entry);
        continue;
      }
      switch (item.type) {
        case 'user_message': case 'assistant_message': case 'proposed_plan': {
          const cached = previous.get(item.id);
          if (cached?.item === item) { flush(); append(cached, item.runId); break; }
          const user = item.type === 'user_message' ? resolveUserMessagePresentation({ ...item, id: item.messageId, role: 'user' }) : undefined;
          const author = user?.attribution === 'guest' ? { attribution: user.attribution, guestName: user.guestName } as const : undefined;
          const text = item.type === 'proposed_plan' ? item.markdown : item.type === 'user_message' ? userMessageText(user!.text, item) : item.text;
          const streaming = item.type !== 'user_message' && item.streaming;
          const attachments = item.type === 'proposed_plan' ? [] : (item.attachments ?? []).map((asset) =>
            ({ id: asset.id, name: asset.name, type: asset.type, mimeType: asset.mimeType, sizeBytes: asset.sizeBytes }));
          if (text.trim() === '' && attachments.length === 0) break;
          flush();
          const kind = item.type === 'user_message' ? 'user' : 'assistant';
          add(item.id, item.runId, [kind, text, streaming, attachments, author], () => ({ ...empty, ...author, kind, text, streaming, attachments,
            blocks: kind === 'assistant' ? parseMarkdown(text, item.id) : [] }), item);
          break;
        }
        case 'approval_request': case 'user_input_request': {
          const request = requests.get(item.requestId);
          if (request) { flush(); action(request, item.runId); }
          break;
        }
        case 'handoff_request': case 'link_request': {
          flush();
          const handoff = item.type === 'handoff_request';
          const status = handoff ? item.handoffStatus : item.linkStatus;
          action({ id: item.id, kind: handoff ? 'handoff' : 'link', title: handoff ? 'Move this thread?' : 'Link an environment?',
            detail: handoff ? [item.label, item.continuationPrompt].filter(Boolean).join('\n') : [item.reason, item.url].filter(Boolean).join('\n'),
            status, pending: status === 'pending', actionable: status === 'pending', options: [], questions: [],
            destinationId: handoff || item.url === undefined ? item.environmentId : undefined,
            projectId: handoff ? item.projectId : undefined }, item.runId);
          break;
        }
        case 'subagent': {
          const task = tasks.find((value) => value.key === item.subagentId);
          if (!task) break;
          if (active?.status === 'waiting' && item.runId === active.id && activeChild(task)) waitingOnVisibleChild = true;
          flush();
          add(item.id, item.runId, ['task', task], () => ({ ...empty, kind: 'task', task }));
          break;
        }
        case 'secret_request': case 'feedback_request': case 'compaction': case 'notification': {
          const label = item.type === 'secret_request' ? 'Secret requested' : item.type === 'feedback_request' ?
            'Feedback requested' : item.type === 'compaction' ? 'Context compaction' : 'Notification';
          const status = item.type === 'secret_request' ? item.secretStatus : item.type === 'feedback_request' ?
            item.feedbackStatus : item.type === 'notification' ? item.outcome : item.status;
          const text = item.type === 'notification' ? item.summary : item.type === 'secret_request' ? item.label :
            item.type === 'feedback_request' ? item.preview.subject : '';
          flush();
          add(item.id, item.runId, ['notice', label, status, text], () => ({ ...empty, kind: 'notice', label, status, text }));
          break;
        }
        case 'system_notice': case 'error': {
          const text = item.type === 'system_notice' ? item.message : item.failure.message;
          if (!text.trim()) break;
          flush();
          add(item.id, item.runId, ['notice', text], () => ({ ...empty, kind: 'notice', text }));
          break;
        }
      }
    }
    for (const value of requests.values()) {
      if (value.pending && !shown.has(value.id)) { flush(); action(value); }
    }
    if (active && run !== active.id) flush();
    const tail = rows.at(-1);
    const busy = work.length === 0 && (tail?.streaming || tail?.action?.pending);
    flush(active && !busy && !waitingOnVisibleChild ? liveActivity(work, active, tasks) : undefined);
    // A boundary can move or a run can finish even when the cached item itself is unchanged.
    const times = projectTurnTimes(groups, runs, active?.id);
    rows.forEach((row, index) => {
      const time = times.get(index);
      if (row.turnStartedAt === time?.turnStartedAt && row.turnCompletedAt === time?.turnCompletedAt &&
        row.turnDurationMs === time?.turnDurationMs && row.turnRunningSince === time?.turnRunningSince) return;
      const { turnStartedAt, turnCompletedAt, turnDurationMs, turnRunningSince, ...content } = row;
      const entry = next.get(row.key)!;
      const updated = { ...content, ...time, revision: previous.get(row.key)?.row === row ? ++revision : row.revision };
      next.set(row.key, { ...entry, row: updated });
      rows[index] = updated;
    });
    previous = next;
    return rows;
  };
}
