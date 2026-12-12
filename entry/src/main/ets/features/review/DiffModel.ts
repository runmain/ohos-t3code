import type { MarkdownToken } from '../../bridge/ChatMessages';

export interface DiffLine {
  tokens?: MarkdownToken[];
  key: string;
  path: string;
  index: number;
  kind: 'hunk' | 'add' | 'delete' | 'context';
  text: string;
  oldLine: string;
  newLine: string;
}
export interface DiffFileSummary { path: string; additions: number; deletions: number }
export interface ParsedDiff { lines: DiffLine[]; files: DiffFileSummary[]; truncated: boolean }
export interface DiffPage { path?: string; diffId: string; lines: DiffLine[]; files: DiffFileSummary[]; nextOffset: number | null; total: number; truncated: boolean }

export function parseUnifiedDiff(patch: string): ParsedDiff {
  const lines: DiffLine[] = [];
  const files = new Map<string, DiffFileSummary>();
  let path = 'diff';
  let oldLine = 0;
  let newLine = 0;
  let oldRemaining = 0;
  let newRemaining = 0;
  let active = false;
  let index = 0;
  let truncated = false;
  for (const match of patch.matchAll(/[^\n]*(?:\n|$)/g)) {
    if (lines.length >= 20000 || files.size >= 2000) { truncated = true; break; }
    const raw = match[0].endsWith('\n') ? match[0].slice(0, -1) : match[0];
    index++;
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('diff --git ')) { active = false; oldRemaining = 0; newRemaining = 0; continue; }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk !== null) {
      oldLine = Number(hunk[1]); newLine = Number(hunk[3]);
      oldRemaining = Number(hunk[2] ?? 1); newRemaining = Number(hunk[4] ?? 1); active = true;
      lines.push({ key: `${path}:${index}`, path, index, kind: 'hunk', text: line, oldLine: '', newLine: '' });
      continue;
    }
    if (!active || (oldRemaining === 0 && newRemaining === 0)) {
      if (line.startsWith('+++ ') && line !== '+++ /dev/null') {
        path = line.slice(4).split('\t')[0]!.replace(/^b\//, '');
        if (!files.has(path)) files.set(path, { path, additions: 0, deletions: 0 });
      } else if (line.startsWith('--- ') && line !== '--- /dev/null') {
        path = line.slice(4).split('\t')[0]!.replace(/^a\//, '');
      }
      continue;
    }
    if (line.startsWith('\\')) continue;
    const prefix = line[0];
    if (prefix !== '+' && prefix !== '-' && prefix !== ' ') continue;
    const kind = prefix === '+' ? 'add' : prefix === '-' ? 'delete' : 'context';
    const file = files.get(path) ?? { path, additions: 0, deletions: 0 };
    files.set(path, file);
    if (kind === 'add') file.additions++;
    if (kind === 'delete') file.deletions++;
    const old = kind === 'add' ? '' : String(oldLine++);
    const next = kind === 'delete' ? '' : String(newLine++);
    if (kind !== 'add') oldRemaining--;
    if (kind !== 'delete') newRemaining--;
    lines.push({ key: `${path}:${index}`, path, index, kind, text: line.slice(1), oldLine: old, newLine: next });
  }
  return { lines, files: Array.from(files.values()), truncated };
}
