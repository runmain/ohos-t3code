import type { ProjectChoice, ThreadDetailSnapshot, ThreadHomeSnapshot, ThreadRef } from './ChatMessages';

export type ProjectTool = 'pull-requests' | 'issues';

export function projectTools(home: ThreadHomeSnapshot, project: ProjectChoice | undefined): ProjectTool[] {
  if (!project?.id || project.isScratch || home.canRead?.[project.environmentId] !== true) return [];
  const tools: ProjectTool[] = [];
  if (project.supportsPullRequests === true) tools.push('pull-requests');
  if (project.supportsIssues === true) tools.push('issues');
  return tools;
}

export function threadToolProjectId(home: ThreadHomeSnapshot, thread: ThreadRef, detailProjectId: string | undefined,
  name: string): string | undefined {
  const projectId = detailProjectId ?? home.threads.find(row =>
    row.environmentId === thread.environmentId && row.id === thread.id)?.projectId;
  if (!projectId) return undefined;
  const project = home.projects.find(row => row.environmentId === thread.environmentId && row.id === projectId);
  if (name === 'pull-requests' || name === 'issues') {
    return projectTools(home, project).includes(name) ? projectId : undefined;
  }
  return project?.isScratch ? undefined : projectId;
}

export function applyHomeUpdate(previous: ThreadHomeSnapshot, next: ThreadHomeSnapshot): ThreadHomeSnapshot {
  if (!next.incremental) return next;
  const threads = new Map(previous.threads.map((thread) => [thread.key, thread]));
  for (const key of next.removedThreads ?? []) threads.delete(key);
  for (const thread of next.threads) threads.set(thread.key, thread);
  const order = next.threadOrder ?? Array.from(threads.keys());
  return { threads: order.flatMap((key) => {
    const thread = threads.get(key);
    return thread === undefined ? [] : [thread];
  }), projects: next.projects, liveProjects: next.liveProjects, models: next.models, syncing: next.syncing,
    threadGroupsEnabled: next.threadGroupsEnabled, threadGroupsSupported: next.threadGroupsSupported,
    threadSettlementSupported: next.threadSettlementSupported, canRead: next.canRead,
    canOperate: next.canOperate, canWriteSettings: next.canWriteSettings,
    archivedStatus: next.archivedStatus ?? previous.archivedStatus };
}

export function applyThreadUpdate(previous: ThreadDetailSnapshot | undefined, next: ThreadDetailSnapshot): ThreadDetailSnapshot {
  if (!next.incremental || previous === undefined) return next;
  const rows = new Map(previous.rows.map((row) => [row.key, row]));
  for (const key of next.removed ?? []) rows.delete(key);
  for (const row of next.rows) rows.set(row.key, row);
  const order = next.order ?? Array.from(rows.keys());
  return { ...next, commands: next.commands ?? previous.commands, rows: order.flatMap((key) => {
    const row = rows.get(key);
    return row === undefined ? [] : [row];
  }) };
}
