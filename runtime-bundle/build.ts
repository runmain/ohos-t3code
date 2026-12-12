import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { prepareArkBundle } from './scripts/ark-compat.mjs';

const repo = resolve(import.meta.dirname, '../../..');
const fromScripts = createRequire(resolve(repo, 'scripts/package.json'));
const { build } = fromScripts('esbuild') as typeof import('esbuild');
const runtime = resolve(repo, 'packages/client-runtime');
const { outputFiles, warnings } = await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ['src/index.ts'],
  nodePaths: [resolve(runtime, 'node_modules')],
  tsconfig: 'tsconfig.json',
  bundle: true,
  treeShaking: true,
  platform: 'browser',
  conditions: ['worker'],
  target: 'es2022',
  supported: { 'class-field': false },
  // es2abc reserves `await` in class member names; rename it within this closed bundle.
  mangleProps: /^await$/,
  mangleCache: { await: 't3ArkAwait' },
  mangleQuoted: true,
  format: 'cjs',
  define: { 'process.env.NODE_ENV': '"production"' },
  minifyWhitespace: true,
  // Syntax minification can fold generator statements into a for initializer that es2abc rejects.
  minifySyntax: false,
  legalComments: 'inline',
  write: false,
});
if (warnings.length !== 0) throw new Error('Runtime bundle emitted build warnings');
// esbuild mangles source reads but not the keys of generated namespace exports.
const bundle = prepareArkBundle(outputFiles[0].text);
// Defer module initialization until the worker has installed the required host primitives.
const source = `let runtime;\nexport function createRuntime(host) {\n` +
  `  if (!runtime) {\n    const module = { exports: {} };\n${bundle}\n    runtime = module.exports;\n  }\n` +
  `  return runtime.createRuntime(host);\n}\n`;
for (const path of ['dist/t3-runtime.js', '../entry/src/main/ets/workers/t3-runtime.js']) {
  const output = resolve(import.meta.dirname, path);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, source);
}
console.log(`HarmonyOS runtime bundle: ${Buffer.byteLength(source)} bytes`);
