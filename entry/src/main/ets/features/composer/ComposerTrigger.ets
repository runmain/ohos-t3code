import { PullRequestListInputMessage } from '../../bridge/BridgeMessages';

export type ComposerTriggerKind = 'path' | 'pull-request' | 'slash-command';

export interface ComposerTrigger {
  kind: ComposerTriggerKind;
  query: string;
  rangeStart: number;
  rangeEnd: number;
}

export interface TextReplacement { text: string; cursor: number }

const SCRIPT_PUNCTUATION = /(?=[　-〿＀-￯،؛؟۔])[\p{P}\p{S}]/u;

function whitespace(value: string): boolean { return /\s/u.test(value); }

function isLineReference(query: string): boolean { return /[^:]:\d+(?:-\d+)?[^\w/\\]*$/u.test(query); }

/** A second slash or backslash makes a slash token a path, not an app command. */
export function isSlashPathWord(text: string, tokenStart: number, cursor: number): boolean {
  let wordEnd = Math.max(tokenStart, Math.min(text.length, cursor));
  while (wordEnd < text.length && !whitespace(text[wordEnd] ?? '')) wordEnd++;
  return /[/\\]/u.test(text.slice(tokenStart + 1, wordEnd));
}

export function detectComposerTrigger(text: string, cursorInput: number): ComposerTrigger | null {
  const cursor = Math.max(0, Math.min(text.length, Math.floor(Number.isFinite(cursorInput) ? cursorInput : text.length)));
  let start = cursor - 1;
  while (start >= 0 && !whitespace(text[start] ?? '')) start--;
  start++;
  const token = text.slice(start, cursor);
  if (token.startsWith('/')) {
    if (isSlashPathWord(text, start, cursor)) return null;
    return { kind: 'slash-command', query: token.slice(1), rangeStart: start, rangeEnd: cursor };
  }
  if (!/^[@\p{Sc}]/u.test(token)) {
    const match = /(?:^|\p{Ps})#([\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*)?$/u.exec(token);
    if (match !== null) {
      const query = match[1] ?? '';
      return { kind: 'pull-request', query, rangeStart: cursor - query.length - 1, rangeEnd: cursor };
    }
  }
  // Match the shared pattern without lookbehind: only a new mention boundary ends the previous query.
  for (let index = token.length - 1; index >= 0; index--) {
    if (token[index] !== '@' || (index > 0 && !SCRIPT_PUNCTUATION.test(token[index - 1] ?? ''))) continue;
    const query = token.slice(index + 1);
    if (isLineReference(query)) return null;
    return { kind: 'path', query, rangeStart: start + index, rangeEnd: cursor };
  }
  return null;
}

export function pullRequestListInput(projectId: string, query: string): PullRequestListInputMessage {
  const input: PullRequestListInputMessage = { state: 'all', projectId, limit: 30 };
  const trimmed = query.trim();
  if (trimmed !== '') input.query = trimmed;
  return input;
}

function escapeLabel(value: string): string {
  return value.replace(/[\\[\]*_~&`<]/gu, (char: string): string => {
    if (char === '[') return '&#91;';
    if (char === ']') return '&#93;';
    return `\\${char}`;
  });
}

function encodeDestination(value: string): string {
  return encodeURI(value).replaceAll('(', '%28').replaceAll(')', '%29').replaceAll('&', '%26')
    .replaceAll('#', '%23').replaceAll('?', '%3F').replaceAll('\\', '%5C');
}

function needsDotSlash(value: string, encoded: string): boolean {
  if (value.length === 0 || /^(?:[a-z]:[\\/]|[\\/])/iu.test(value) || /^\.{1,2}[\\/]/u.test(value)) return false;
  if (/^[a-z][a-z\d+.-]*:/iu.test(value)) return true;
  if (value.includes('/') || value.includes('\\')) return false;
  return !/^[\p{L}\p{M}\p{N}._$+()[\]&',!#%?-]+\.[\p{L}\p{M}\p{N}_-]+$/u.test(encoded) &&
    !/^(?:Makefile|makefile|GNUmakefile|Dockerfile|Containerfile|Justfile|justfile|Rakefile|Gemfile|Procfile|Brewfile|Caddyfile|Vagrantfile|Jenkinsfile|Podfile|Fastfile|BUILD|WORKSPACE|LICENSE|LICENCE|COPYING|NOTICE|AUTHORS|CONTRIBUTORS|CHANGELOG|README|CODEOWNERS)$/u.test(encoded);
}

export function serializeComposerFileLink(path: string): string {
  const separator = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const label = escapeLabel(separator >= 0 ? path.slice(separator + 1) : path);
  const destination = encodeDestination(path);
  return `[${label}](${needsDotSlash(path, destination) ? './' : ''}${destination})`;
}

export function replaceComposerText(text: string, rangeStart: number, rangeEnd: number, replacement: string): TextReplacement {
  const start = Math.max(0, Math.min(text.length, Math.floor(rangeStart)));
  const end = Math.max(start, Math.min(text.length, Math.floor(rangeEnd)));
  return { text: text.slice(0, start) + replacement + text.slice(end), cursor: start + replacement.length };
}

export function isCurrentSuggestionGeneration(current: number, expected: number): boolean { return current === expected; }
