// ArkTS cannot import outside entry. Keep in sync with shared/path and getNewProjectPathPreview.
const folds: Record<string, string> = {
  ŀ: 'l', ŉ: 'n', đ: 'd', ð: 'd', ß: 'ss', ł: 'l', ø: 'o', æ: 'ae', œ: 'oe', þ: 'th',
  ħ: 'h', ı: 'i', ĸ: 'q', ŋ: 'n', ŧ: 't',
};

export function projectPathPreview(root: string, name: string): string {
  const slug = name.replace(/[ĿŀŉĐđÐðßẞŁłØøÆæŒœÞþĦħıĸŊŋŦŧ]/g, letter => folds[letter.toLowerCase()] ?? letter)
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 64).replace(/-+$/, '') || 'project';
  const folder = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(slug) ? slug + '-project' : slug;
  const windows = /^[A-Za-z]:([/\\]|$)/.test(root) || (!root.startsWith('/') && root.includes('\\'));
  const separator = root.endsWith('/') || (windows && root.endsWith('\\')) ? '' : windows ? '\\' : '/';
  return root + separator + folder;
}
