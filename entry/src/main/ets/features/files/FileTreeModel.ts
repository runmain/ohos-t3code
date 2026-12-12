export interface FileTreeEntry { path: string; kind: 'file' | 'directory' }
export interface FileTreeRow extends FileTreeEntry { name: string; depth: number; expanded: boolean }

export function buildFileTree(entries: FileTreeEntry[], expanded: string[], compact = false): FileTreeRow[] {
  const nodes = new Map<string, FileTreeEntry>();
  for (const entry of entries) {
    const parts = entry.path.split('/').filter(Boolean);
    for (let index = 1; index < parts.length; index++) {
      const path = parts.slice(0, index).join('/');
      nodes.set(path, { path, kind: 'directory' });
    }
    nodes.set(entry.path, entry);
  }
  const children = new Map<string, FileTreeEntry[]>();
  nodes.forEach((entry: FileTreeEntry): void => {
    const parent = entry.path.slice(0, Math.max(0, entry.path.lastIndexOf('/')));
    const group = children.get(parent) ?? [];
    group.push(entry); children.set(parent, group);
  });
  const open = new Set(expanded);
  const result: FileTreeRow[] = [];
  const visit = (parent: string, depth: number): void => {
    const group = children.get(parent) ?? [];
    group.sort((a: FileTreeEntry, b: FileTreeEntry): number =>
      (a.path.slice(a.path.lastIndexOf('/') + 1).startsWith('.') ? 1 : 0) -
      (b.path.slice(b.path.lastIndexOf('/') + 1).startsWith('.') ? 1 : 0) ||
      (a.kind === 'directory' ? 0 : 1) - (b.kind === 'directory' ? 0 : 1) || a.path.localeCompare(b.path));
    for (const start of group) {
      let entry = start;
      let child = children.get(entry.path) ?? [];
      while (compact && entry.kind === 'directory' && child.length === 1 && child[0].kind === 'directory' &&
        !entry.path.slice(entry.path.lastIndexOf('/') + 1).startsWith('.') && !child[0].path.slice(child[0].path.lastIndexOf('/') + 1).startsWith('.')) {
        entry = child[0]; child = children.get(entry.path) ?? [];
      }
      result.push({ path: entry.path, kind: entry.kind, name: entry.path.slice(parent === '' ? 0 : parent.length + 1), depth, expanded: open.has(entry.path) });
      if (entry.kind === 'directory' && open.has(entry.path)) visit(entry.path, depth + 1);
    }
  };
  visit('', 0);
  return result;
}
