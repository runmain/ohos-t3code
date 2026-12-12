import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type CatalogValue = string | number | boolean | null | CatalogValue[] | { [key: string]: CatalogValue };
type Catalog = Record<string, CatalogValue>;
type ResourceString = { name: string; value: string };
type ResourceFile = { string: ResourceString[] };
export type I18nLocaleMap = Record<string, string>;

const repo = resolve(import.meta.dirname, '../../../..');
const main = resolve(repo, 'apps/ohos/entry/src/main');
const defaultTranslations = resolve(repo, 'apps/mobile/src/i18n/translations');
export const DEFAULT_LOCALES: I18nLocaleMap = {
  en: 'base', zh: 'zh_CN', de: 'de', es: 'es', fr: 'fr', ja: 'ja', ko: 'ko',
  pl: 'pl', 'pt-BR': 'pt_BR', ru: 'ru', sv: 'sv',
};

function placeholderIndex(name: string, names: string[]): number {
  const existing = names.indexOf(name);
  if (existing >= 0) return existing + 1;
  names.push(name);
  return names.length;
}

function compile(value: CatalogValue, names: string[], nested = false): string {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value === null) throw new Error('Null is not a catalog message');
  if (Array.isArray(value)) {
    if (nested && value.length === 1 && typeof value[0] === 'string') {
      return `%${placeholderIndex(value[0], names)}$s`;
    }
    if (value.length === 3 && typeof value[0] === 'string' &&
      (value[1] === 'plural' || value[1] === 'select') && typeof value[2] === 'object' &&
      value[2] !== null && !Array.isArray(value[2])) {
      const variable = value[0];
      placeholderIndex(variable, names);
      const choices = value[2] as Catalog;
      if (!('other' in choices)) throw new Error(`Missing other branch for ${variable}`);
      const branches = Object.entries(choices).map(([key, branch]) => `${key} {${compile(branch, names)}}`).join(' ');
      return `{${variable}, ${value[1]}, ${branches}}`;
    }
    return value.map((part) => compile(part, names, true)).join('');
  }
  if (typeof value.v === 'string') return `%${placeholderIndex(value.v, names)}$s`;
  if ('c' in value) return compile(value.c, names);
  if ((value.t === 'Select' || value.t === 'Plural') && typeof value.d === 'object' && value.d !== null &&
    !Array.isArray(value.d) && typeof value.d.b === 'object' && value.d.b !== null && !Array.isArray(value.d.b)) {
    const variable = `selector${value.i}`;
    placeholderIndex(variable, names);
    const kind = value.t === 'Plural' ? 'plural' : 'select';
    if (!('other' in value.d.b)) throw new Error(`Missing other branch for ${variable}`);
    const branches = Object.entries(value.d.b).map(([key, branch]) => `${key} {${compile(branch, names)}}`).join(' ');
    return `{${variable}, ${kind}, ${branches}}`;
  }
  throw new Error(`Unsupported catalog message: ${JSON.stringify(value).slice(0, 180)}`);
}

/** Preserve ICU selectors instead of silently choosing one branch or dropping compiled JSX nodes. */
export function compileCatalogMessage(value: CatalogValue, placeholderNames: string[] = []): string {
  return compile(value, placeholderNames);
}

export function nativeResourceName(source: string): string {
  let hash = 2166136261;
  for (let index = 0; index < source.length; index++) hash = Math.imul(hash ^ source.charCodeAt(index), 16777619) >>> 0;
  return `ohos_${hash.toString(16)}`;
}

async function readCatalog(source: string, locale: string): Promise<Catalog> {
  return JSON.parse(await readFile(resolve(source, `${locale}.json`), 'utf8')) as Catalog;
}

async function readResource(path: string): Promise<ResourceFile> {
  try { return JSON.parse(await readFile(path, 'utf8')) as ResourceFile; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { string: [] };
    throw error;
  }
}

type NativeSource = { kind: 'text' | 'return'; text: string };

async function nativeSources(path: string): Promise<NativeSource[]> {
  const sources: NativeSource[] = [];
  for (const entry of (await readdir(path, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const child = resolve(path, entry.name);
    if (entry.isDirectory()) sources.push(...await nativeSources(child));
    else if (entry.name.endsWith('.ets')) {
      const code = await readFile(child, 'utf8');
      for (const match of code.matchAll(/(?:\.text\(\s*|return\s+)('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/g)) {
        const literal = match[1];
        const text = literal.startsWith('"') ? JSON.parse(literal) :
          literal.slice(1, -1).replace(/\\'/g, "'").replace(/\\n/g, '\n').replace(/\\\\/g, '\\');
        sources.push({ kind: match[0].startsWith('.') ? 'text' : 'return', text });
      }
    }
  }
  return sources;
}

function nativePlurals(value: CatalogValue, names: string[]): { quantity: string; value: string }[] | undefined {
  const parts = Array.isArray(value) ? value : [value];
  const index = parts.findIndex((part) => Array.isArray(part) && part.length === 3 && part[1] === 'plural');
  if (index < 0) {
    if (typeof value === 'object' && value !== null && !Array.isArray(value) && value.t === 'Plural' &&
      typeof value.d === 'object' && value.d !== null && !Array.isArray(value.d) &&
      typeof value.d.b === 'object' && value.d.b !== null && !Array.isArray(value.d.b)) {
      return Object.entries(value.d.b).map(([quantity, branch]) => ({ quantity, value: compile(branch, [...names]) }));
    }
    return undefined;
  }
  const selector = parts[index] as [string, string, Catalog];
  const quantities: Record<string, true> = { zero: true, one: true, two: true, few: true, many: true, other: true };
  if (Object.keys(selector[2]).some((key) => !quantities[key])) return undefined;
  return Object.entries(selector[2]).map(([quantity, branch]) => ({
    quantity,
    value: parts.map((part, partIndex) => compile(partIndex === index ? branch : part, [...names], partIndex !== index)).join(''),
  }));
}

export async function syncI18n(options: {
  source?: string;
  nativeDir?: string;
  output?: string;
  locales?: I18nLocaleMap;
  keys?: readonly string[];
} = {}): Promise<void> {
  const source = options.source ?? defaultTranslations;
  const output = options.output ?? resolve(main, 'resources');
  const locales = options.locales ?? DEFAULT_LOCALES;
  const english = await readCatalog(source, 'en');
  const englishNames = new Map<string, string[]>();
  const aliases = new Map<string, string>();
  for (const [key, value] of Object.entries(english)) {
    const names: string[] = [];
    const compiled = compileCatalogMessage(value, names);
    englishNames.set(key, names);
    if (!compiled.includes(', plural,') && !compiled.includes(', select,') && !aliases.has(compiled)) aliases.set(compiled, key);
  }
  const dynamic = ['preparing', 'opening', 'synchronizing', 'network', 'authentication', 'unsupported', 'protocol', 'not-found', 'remote-unavailable', 'timeout',
    'idle', 'waiting', 'interrupted', 'cancelled', 'pending', 'running', 'completed', 'failed', 'open', 'closed', 'merged', 'draft', 'success', 'queued',
    'Command', 'File change', 'File search', 'Web search', 'Reasoning', 'Tool call', 'Move this thread?', 'Link an environment?',
    'Default', 'Legacy', 'Custom', 'New', 'Secret requested', 'Feedback requested', 'Context compaction', 'Notification',
    'Thinking', 'Starting…', 'Waiting', 'Waiting for subtask',
    'Saved credentials cannot be decrypted. Reset them to reconnect.', 'Unlock your device and retry opening saved connections.'];
  const nonMessages = new Set(['en', 'en-US', 'zh-CN', '&#91;', '&#93;']);
  const sources = await nativeSources(options.nativeDir ?? resolve(main, 'ets'));
  const messages = sources.filter(({ kind, text }) =>
    kind === 'text' || (!text.startsWith('image/') && !nonMessages.has(text)));
  const used = [...new Set([...messages.map(source => source.text), ...dynamic])].sort();
  const selectedKeys = new Set(options.keys ?? used.flatMap((text) => {
    const key = aliases.get(text);
    return key === undefined ? [] : [key];
  }));
  for (const key of ['1a10df683abcf6e0', '0b5fd614f5e2d41c', '0bfeccb3889fefd7']) selectedKeys.add(key);
  const supplements = JSON.parse(await readFile(resolve(import.meta.dirname, 'native-messages.json'), 'utf8')) as
    Record<string, Record<string, string>>;
  const resourceNames = used.map(nativeResourceName);
  if (new Set(resourceNames).size !== used.length) throw new Error('Native resource hash collision');
  const catalogs = new Map<string, Catalog>();
  const pluralKeys = new Set<string>();
  for (const locale of Object.keys(locales)) {
    const catalog = locale === 'en' ? english : await readCatalog(source, locale);
    catalogs.set(locale, catalog);
    for (const [key, value] of Object.entries(catalog)) {
      if (nativePlurals(value, [...(englishNames.get(key) ?? [])])) pluralKeys.add(key);
    }
  }
  for (const [locale, directory] of Object.entries(locales)) {
    const catalog = catalogs.get(locale)!;
    const path = resolve(output, directory, 'element/string.json');
    const existing = await readResource(path);
    const preserved = existing.string.filter((entry) => !/^(mobile|ohos)_/.test(entry.name) &&
      entry.name !== 'entry_label' && entry.name !== 'microphone_reason');
    preserved.unshift({ name: 'entry_label', value: 'Agent Harbor' }, { name: 'microphone_reason',
      value: supplements[locale]?.['Record audio only while dictation is active.'] ?? 'Record audio only while dictation is active.' });
    const generated: ResourceString[] = [];
    const plurals: { name: string; value: { quantity: string; value: string }[] }[] = [{ name: 'ohos_session_count', value: [
      { quantity: 'one', value: supplements[locale]?.['%1$s session'] ?? '%1$s session' },
      { quantity: 'other', value: supplements[locale]?.['%1$s sessions'] ?? '%1$s sessions' },
    ] }];
    for (const key of [...selectedKeys].sort()) {
      if (english[key] === undefined) continue;
      const value = catalog[key] ?? english[key];
      const names = [...englishNames.get(key)!];
      generated.push({ name: `mobile_${key}`, value: compileCatalogMessage(value, names) });
      const plural = nativePlurals(value, names) ?? (pluralKeys.has(key) ?
        [{ quantity: 'other', value: compileCatalogMessage(value, names) }] : undefined);
      if (plural) plurals.push({ name: `mobile_${key}`, value: plural });
    }
    for (const sourceText of used) {
      const key = aliases.get(sourceText);
      const translated = key === undefined ? undefined : catalog[key];
      generated.push({ name: nativeResourceName(sourceText), value: supplements[locale]?.[sourceText] ??
        (translated === undefined ? sourceText : compileCatalogMessage(translated, [...englishNames.get(key!)!])) });
    }
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify({ string: [...preserved, ...generated] }, null, 2)}\n`);
    await writeFile(resolve(dirname(path), 'plural.json'), `${JSON.stringify({ plural: plurals }, null, 2)}\n`);
    console.log(`HarmonyOS i18n: ${locale} -> ${directory} (${generated.length} strings, ${plurals.length} plurals)`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await syncI18n();
