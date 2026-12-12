import type { CodeLine, MarkdownToken } from '../../entry/src/main/ets/bridge/ChatMessages.ts';

type Token = Omit<MarkdownToken, 'key'>;
const keywords = new Set(('abstract as assert async await boolean break byte case catch char class const constructor continue crate debugger ' +
  'def default defer delete do double dyn else enum except export extends extern false final finally float fn for from func function go ' +
  'if impl implements import in instanceof int interface let long loop map match mod move mut native new nil none null override package ' +
  'pass private protected pub public raise range readonly record ref return rune self short signed sizeof static string struct super switch ' +
  'synchronized this throw throws trait true try type typedef typeof undefined union unsafe unsigned use val var virtual void volatile where while with yield').split(' '));
const aliases: Record<string, string> = { rs: 'rust', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript', ets: 'typescript', arkts: 'typescript',
  py: 'python', sh: 'shell', bash: 'shell', zsh: 'shell', yml: 'yaml', md: 'markdown', mdx: 'markdown',
  h: 'c', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', 'c++': 'cpp', cs: 'csharp' };
const supported = new Set(['rust', 'go', 'java', 'toml', 'ini', 'javascript', 'typescript', 'json', 'yaml', 'shell',
  'markdown', 'python', 'c', 'cpp', 'csharp', 'sql', 'css', 'html', 'xml']);
const budget = 64 * 1024;

export function languageForPath(path: string): string {
  const name = path.split('/').at(-1)?.toLowerCase() ?? '';
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name;
  const language = aliases[extension] ?? extension;
  return supported.has(language) ? language : 'text';
}

export function tokenizeCode(text: string, language: string): Token[] {
  language = aliases[language.toLowerCase()] ?? language.toLowerCase();
  if (!supported.has(language)) return [{ text, kind: 'plain' }];
  const config = language === 'ini' || language === 'toml' || language === 'yaml';
  const comments = language === 'ini' ? '[;#][^\\n]*' : language === 'sql' ? '--[^\\n]*|/\\*[\\s\\S]*?(?:\\*/|$)' :
    ['toml', 'yaml', 'shell', 'python'].includes(language) ? '#[^\\n]*' :
      language === 'json' ? '(?!)' : language === 'markdown' || language === 'html' || language === 'xml' ? '<!--[\\s\\S]*?(?:-->|$)' :
        '/\\*[\\s\\S]*?(?:\\*/|$)|//[^\\n]*';
  const expression = new RegExp([
    comments,
    language === 'rust' ? '(?:br|r)(#{0,8})"[\\s\\S]*?"\\1' : '(?!)',
    '"""[\\s\\S]*?(?:"""|$)|\'\'\'[\\s\\S]*?(?:\'\'\'|$)',
    '"(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\'|\x60(?:\\\\.|[^\x60\\\\])*\x60',
    config ? '\\[+[^\\n]*?\\]+|[\\w.-]+(?=\\s*[:=])' : language === 'markdown' ? '#{1,6}[^\\n]*|\\*\\*[^\\n]*?\\*\\*' : '(?!)',
    '\\b(?:0[xob][\\da-f_]+|\\d[\\d_]*(?:\\.\\d[\\d_]*)?(?:e[+-]?\\d+)?)[a-z0-9_]*\\b',
    '\\b[a-z_$][\\w$]*\\b',
  ].join('|'), 'gi');
  const source = text.slice(0, budget);
  const tokens: Token[] = [];
  const append = (value: string, kind: Token['kind']) => {
    if (value === '') return;
    const previous = tokens.at(-1);
    if (previous?.kind === kind) previous.text += value;
    else tokens.push({ text: value, kind });
  };
  let end = 0;
  for (const match of source.matchAll(expression)) {
    const start = match.index;
    append(source.slice(end, start), 'plain');
    const value = match[0];
    const comment = (language === 'ini' && /^[;#]/.test(value)) ||
      (['toml', 'yaml', 'shell', 'python'].includes(language) && value.startsWith('#')) ||
      (language === 'sql' && (value.startsWith('--') || value.startsWith('/*'))) ||
      (!config && !['shell', 'python', 'json', 'sql'].includes(language) && /^(?:\/\/|\/\*|<!--)/.test(value));
    const quoted = /^["'\x60]/.test(value) || (language === 'rust' && /^(?:br|r)#*"/.test(value));
    append(value, comment ? 'comment' : quoted ? 'string' : /^\d/.test(value) ? 'number' :
      (keywords.has(value.toLowerCase()) || (config && (/^\s*\[/.test(value) || /^\s*[:=]/.test(source.slice(start + value.length)))) ||
        (language === 'markdown' && /^(?:#{1,6}|\*\*)/.test(value))) ? 'keyword' : 'plain');
    end = start + value.length;
    if (tokens.length >= 12000) break;
  }
  append(text.slice(end), 'plain');
  return tokens;
}

export function highlightSource(text: string, language: string): CodeLine[] {
  const lines: CodeLine[] = [{ key: '0', number: 1, tokens: [] }];
  for (const token of tokenizeCode(text, language)) {
    const parts = token.text.split('\n');
    parts.forEach((part, index) => {
      if (index > 0) lines.push({ key: String(lines.length), number: lines.length + 1, tokens: [] });
      const line = lines.at(-1)!;
      if (part !== '') line.tokens.push({ key: line.key + ':' + line.tokens.length, text: part, kind: token.kind });
    });
  }
  return lines;
}
