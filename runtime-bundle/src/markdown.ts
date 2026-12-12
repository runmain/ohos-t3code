import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { MarkdownBlock, MarkdownSpan } from '../../entry/src/main/ets/bridge/ChatMessages.ts';
import { tokenizeCode } from './codeTokens.ts';
import { parseMarkdownFileLink } from '@t3tools/shared/markdownLinks';
import { isNetworkPath } from '@t3tools/shared/path';

const parser = unified().use(remarkParse).use(remarkGfm).freeze();

function keyed<T extends object>(nodes: readonly T[], prefixKeys: readonly string[] = []): Array<T & { key: string }> {
  const counts = new Map<string, number>();
  for (const key of prefixKeys) {
    const fingerprint = key.slice(0, key.lastIndexOf(':'));
    counts.set(fingerprint, (counts.get(fingerprint) ?? 0) + 1);
  }
  return nodes.map((node) => {
    const content = JSON.stringify(node);
    let hash = 2166136261;
    for (let index = 0; index < content.length; index++) hash = Math.imul(hash ^ content.charCodeAt(index), 16777619) >>> 0;
    const fingerprint = `${content.length}:${hash}`;
    const occurrence = counts.get(fingerprint) ?? 0;
    counts.set(fingerprint, occurrence + 1);
    return { ...node, key: `${fingerprint}:${occurrence}` };
  });
}

const controlCharacters = /[\u0000-\u001f\u007f]/;

function safeLink(value: string): string | undefined {
  if (controlCharacters.test(value)) return undefined;
  if (!/^https?:\/\//i.test(value)) {
    const file = parseMarkdownFileLink(value);
    return !file || isNetworkPath(file.path) || controlCharacters.test(file.path) ? undefined : value;
  }
  try {
    const url = new URL(value);
    return url.username || url.password ? undefined : url.href;
  } catch { return undefined; }
}

export function isImageEmbed(source: string): boolean {
  if (/^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/]+=*$/i.test(source)) return true;
  const url = safeLink(source);
  if (!url) return false;
  if (/^https?:\/\//i.test(url)) {
    return !/\.(?:mp3|wav|m4a|ogg|oga|flac|aac|opus|aiff?|weba|wma|mp4|webm|mov|m4v|pdf)$/i.test(new URL(url).pathname);
  }
  return /\.(?:png|jpe?g|gif|webp|bmp|avif|heic|heif|svg)$/i.test(parseMarkdownFileLink(url)?.path ?? '');
}

type MarkdownNode = {
  type: string;
  children?: readonly MarkdownNode[];
  value?: string;
  url?: string;
  alt?: string | null;
  identifier?: string;
  depth?: number;
  lang?: string | null;
  start?: number | null;
  ordered?: boolean | null;
  checked?: boolean | null;
  position?: { start: { offset?: number } };
};

type InlineSpan = Omit<MarkdownSpan, 'key'>;

function parseDocument(text: string, prefixKeys: readonly string[]): { blocks: MarkdownBlock[]; headCount: number; tailStart: number } {
  const root = parser.parse(text);
  const definitions = new Map<string, string>();
  const collect = (node: MarkdownNode): void => {
    if (node.type === 'definition' && node.identifier && node.url && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node.url);
    }
    node.children?.forEach(collect);
  };
  collect(root);

  const spans = (node: MarkdownNode, style: Omit<InlineSpan, 'text'> = {}): InlineSpan[] => {
    switch (node.type) {
      case 'strong': style = { ...style, bold: true }; break;
      case 'emphasis': style = { ...style, italic: true }; break;
      case 'delete': style = { ...style, strike: true }; break;
      case 'link':
      case 'linkReference': {
        const url = safeLink(node.url ?? definitions.get(node.identifier ?? '') ?? '');
        if (url !== undefined) style = { ...style, url };
        break;
      }
      case 'text': {
        const text = (node.value ?? '').replace(/\ue200cite[^\ue201\n]*\ue201|[ \t]?\bcite[ \t]+turn\d+(?:search|view|news|image)\d+\b/gu, '');
        return text ? [{ text, ...style }] : [];
      }
      case 'inlineCode': return [{ text: node.value ?? '', ...style, code: true }];
      case 'break': return [{ text: '\n', ...style }];
      case 'image': case 'imageReference': {
        const url = safeLink(node.url ?? definitions.get(node.identifier ?? '') ?? '');
        if (!url) return node.alt ? [{ text: node.alt, ...style }] : [];
        return [{ text: node.alt || url.split(/[?#]/)[0]?.split(/[\\/]/).pop() || url, ...style, url: style.url ?? url }];
      }
    }
    return node.children?.flatMap((child) => spans(child, style)) ??
      (node.value === undefined ? [] : [{ text: node.value, ...style }]);
  };

  const rawBlocks = (nodes: readonly MarkdownNode[], depth = 0): Omit<MarkdownBlock, 'key'>[] => nodes.flatMap((node): Omit<MarkdownBlock, 'key'>[] => {
    switch (node.type) {
      case 'heading': return [{ kind: 'heading', level: node.depth ?? 1, spans: keyed(spans(node)) }];
      case 'paragraph': {
        const blocks: Omit<MarkdownBlock, 'key'>[] = [];
        let inline: InlineSpan[] = [];
        const flush = () => { if (inline.length > 0) blocks.push({ kind: 'paragraph', spans: keyed(inline) }); inline = []; };
        for (const child of node.children ?? []) {
          if (child.type === 'image' || child.type === 'imageReference') {
            const source = child.url ?? definitions.get(child.identifier ?? '') ?? '';
            if (isImageEmbed(source)) {
              flush();
              blocks.push({ kind: 'image', text: child.alt ?? '', source });
            } else inline.push(...spans(child));
          } else inline.push(...spans(child));
        }
        flush();
        return blocks;
      }
      case 'code': return [{ kind: 'code', text: node.value ?? '', language: node.lang ?? '', tokens: keyed(tokenizeCode(node.value ?? '', node.lang ?? '')) }];
      case 'list': return depth >= 24 ? [{ kind: 'paragraph', spans: keyed(spans(node)) }] : [{ kind: 'list',
        ordered: node.ordered === true, start: node.start ?? 1, items: keyed((node.children ?? []).map((child) => ({
          blocks: keyed(rawBlocks(child.children ?? [], depth + 1)), ...(child.checked == null ? {} : { checked: child.checked }),
        }))),
      }];
      case 'blockquote': return depth >= 24 ? [{ kind: 'paragraph', spans: keyed(spans(node)) }] :
        [{ kind: 'quote', blocks: keyed(rawBlocks(node.children ?? [], depth + 1)) }];
      case 'table': return [{ kind: 'table', rows: keyed((node.children ?? []).map((row) => ({
        cells: keyed((row.children ?? []).map((cell) => ({ spans: keyed(spans(cell)) }))),
      }))) }];
      case 'thematicBreak': return [{ kind: 'rule' }];
      case 'definition': return [];
      default: {
        const inline = spans(node);
        return inline.length === 0 ? [] : [{ kind: 'paragraph', spans: keyed(inline) }];
      }
    }
  });
  const head = rawBlocks(root.children.slice(0, -1));
  return { blocks: keyed([...head, ...rawBlocks(root.children.slice(-1))], prefixKeys), headCount: head.length,
    tailStart: root.children.at(-1)?.position?.start.offset ?? 0 };
}

export function makeMarkdownParser() {
  const cache = new Map<string, { text: string; blocks: MarkdownBlock[]; headCount: number; tailStart: number }>();
  let size = 0;
  return (text: string, owner = text): MarkdownBlock[] => {
    const old = cache.get(owner);
    if (old?.text === text) return old.blocks;
    const append = old !== undefined && text.startsWith(old.text) && !text.includes('[');
    const prefix = append ? old.blocks.slice(0, old.headCount) : [];
    const offset = append ? old.tailStart : 0;
    const parsed = parseDocument(text.slice(offset), prefix.map((block) => block.key));
    const entry = { text, blocks: [...prefix, ...parsed.blocks], headCount: prefix.length + parsed.headCount,
      tailStart: offset + parsed.tailStart };
    if (old) size -= old.text.length;
    cache.delete(owner);
    cache.set(owner, entry);
    size += text.length;
    while (cache.size > 128 || size > 2 * 1024 * 1024) {
      const first = cache.keys().next().value;
      if (first === undefined) break;
      size -= cache.get(first)!.text.length;
      cache.delete(first);
    }
    return entry.blocks;
  };
}

export const parseMarkdown = makeMarkdownParser();
