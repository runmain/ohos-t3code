import { parse } from '../../../../node_modules/.pnpm/acorn@8.16.0/node_modules/acorn/dist/acorn.mjs';

export function prepareArkBundle(source) {
  const program = parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
  const edits = [];
  const visit = (node) => {
    if (node === null || typeof node !== 'object') return;
    if (node.type === 'CallExpression' && node.callee?.type === 'Identifier' && node.callee.name === '__export') {
      const exports = node.arguments[1];
      if (exports?.type === 'ObjectExpression') for (const property of exports.properties) {
        if (property.type === 'Property' && !property.computed &&
          (property.key.name === 'await' || property.key.value === 'await')) {
          edits.push({ start: property.key.start, end: property.key.end, text: 't3ArkAwait' });
        }
      }
    }
    if ((node.type === 'CallExpression' || node.type === 'NewExpression') && node.arguments.length > 255) {
      // es2abc's direct-call argument count overflows; spread uses the runtime argument list.
      edits.push({ start: node.arguments[0].start, end: node.arguments[0].start, text: '...[' });
      const end = node.arguments.at(-1).end;
      edits.push({ start: end, end, text: ']' });
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value !== null && typeof value === 'object') visit(value);
    }
  };
  visit(program);
  for (const { start, end, text } of edits.sort((left, right) => right.start - left.start)) {
    source = source.slice(0, start) + text + source.slice(end);
  }
  return source;
}
