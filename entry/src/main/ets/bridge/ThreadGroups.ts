import type { NamedThreadGroup, ProjectChoice, ThreadRowData } from './ChatMessages';

export interface ThreadGroup { group?: NamedThreadGroup; project?: ProjectChoice; key: string; title: string; label: string; threads: ThreadRowData[] }

export function groupThreads(threads: ThreadRowData[], query: string, projects?: ProjectChoice[]): ThreadGroup[] {
  const byProject = new Map<string, ProjectChoice>();
  for (const project of projects ?? []) {
    if (!project.isScratch) byProject.set(JSON.stringify([project.environmentId, project.id]), project);
  }
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const sorted = [...threads].sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
  const groups = new Map<string, ThreadGroup>();
  for (const thread of sorted) {
    if (thread.relationship === 'subagent') continue;
    const terms = ((thread.group?.name ?? '') + ' ' + thread.title + ' ' + thread.projectTitle + ' ' + thread.environmentLabel).toLowerCase();
    if (!words.every((word) => terms.includes(word))) continue;
    const projectKey = JSON.stringify([thread.environmentId, thread.projectId || null]);
    const project = byProject.get(projectKey);
    const key = thread.group ? 'named:' + thread.group.id : projectKey;
    let group = groups.get(key);
    if (group === undefined) {
      group = { key, group: thread.group, project: thread.group ? undefined : project,
        title: thread.group?.name ?? (thread.projectId ? project?.title ?? thread.projectTitle : 'No project'),
        label: project?.environmentLabel ?? thread.environmentLabel, threads: [] };
      groups.set(key, group);
    }
    group.threads.push(thread);
  }
  if (!words.length) {
    byProject.forEach((project, key) => {
      if (!groups.has(key)) groups.set(key, { key, project, title: project.title, label: project.environmentLabel, threads: [] });
    });
  }
  const sections = Array.from(groups.values());
  return sections.filter(section => section.group !== undefined).concat(sections.filter(section => section.group === undefined));
}

export function listedActiveThreadGroups(threads: ThreadRowData[]): NamedThreadGroup[] {
  const active = new Map<string, NamedThreadGroup>();
  for (const thread of threads) {
    if (thread.group && thread.relationship !== 'subagent' && !thread.archived && !thread.settled) {
      active.set(thread.group.id, thread.group);
    }
  }
  return Array.from(active.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export function threadGroupEditTargets(threads: ThreadRowData[], groupId: string): ThreadRowData[] {
  return threads.filter(thread => thread.group?.id === groupId && !thread.archived && thread.relationship !== 'subagent');
}

export function normalizeThreadGroupName(raw: string): string | undefined {
  const name = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, 80).trim();
  return name || undefined;
}

export function toggleCollapsedThreadGroup(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id].slice(-200);
}
