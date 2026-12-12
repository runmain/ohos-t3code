import { parseUnifiedDiff, type DiffPage, type ParsedDiff, type DiffLine } from '../../entry/src/main/ets/features/review/DiffModel.ts';
import { highlightSource, languageForPath } from './codeTokens.ts';

export function makeDiffCache(maxEntries = 4, maxWeight = 16 * 1024 * 1024) {
  const entries = new Map<string, { parsed: ParsedDiff; weight: number; byPath: Map<string, DiffLine[]> }>();
  let sequence = 0;
  let weight = 0;
  const release = (id: string) => {
    const entry = entries.get(id);
    if (entry === undefined) return;
    weight -= entry.weight;
    entries.delete(id);
  };
  const page = (diffId: string, offset = 0, limit = 500, path?: string): DiffPage => {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid diff page');
    const entry = entries.get(diffId);
    if (entry === undefined) throw new Error('Diff preview is unavailable. Reload the diff.');
    entries.delete(diffId);
    entries.set(diffId, entry);
    const parsed = entry.parsed;
    const selected = path === '' ? parsed.files[0]?.path : path;
    const lines = selected === undefined ? parsed.lines : entry.byPath.get(selected);
    if (lines === undefined) throw new Error('Diff file is unavailable.');
    const end = Math.min(lines.length, offset + Math.min(limit, 1000));
    return { diffId, lines: lines.slice(offset, end), files: parsed.files,
      ...(selected !== undefined ? { path: selected } : {}),
      nextOffset: end < lines.length ? end : null, total: lines.length, truncated: parsed.truncated };
  };
  return {
    page,
    release,
    create(patch: string, offset = 0, limit = 500, path?: string): DiffPage {
      if (typeof patch !== 'string' || patch.length > 8 * 1024 * 1024) throw new Error('Diff exceeds preview budget');
      const parsed = parseUnifiedDiff(patch);
      parsed.truncated ||= patch.includes('\n\n[truncated]');
      const cost = patch.length + parsed.lines.length * 128 + parsed.files.length * 128;
      if (cost > maxWeight || maxEntries < 1) throw new Error('Diff exceeds cache budget');
      const id = `diff-${++sequence}`;
      const byPath = new Map<string, DiffLine[]>(parsed.files.map(file => [file.path, []]));
      for (const line of parsed.lines) byPath.get(line.path)?.push(line);
      for (const [path, rows] of byPath) {
        for (const side of ['old', 'new'] as const) {
          let segment: DiffLine[] = [];
          const flush = () => {
            const highlighted = highlightSource(segment.map(row => row.text).join('\n'), languageForPath(path));
            segment.forEach((row, index) => { if (side === 'new' || row.kind === 'delete') row.tokens = highlighted[index]?.tokens; });
            segment = [];
          };
          for (const row of rows) {
            if (row.kind === 'hunk') { flush(); continue; }
            if (side === 'old' ? row.kind !== 'add' : row.kind !== 'delete') segment.push(row);
          }
          flush();
        }
      }
      entries.set(id, { parsed, weight: cost, byPath });
      weight += cost;
      while (entries.size > maxEntries || weight > maxWeight) release(entries.keys().next().value!);
      return page(id, offset, limit, path);
    },
  };
}
