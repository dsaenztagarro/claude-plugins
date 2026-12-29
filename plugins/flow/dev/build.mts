#!/usr/bin/env node

// Builds each workflow under workflows/ from its TypeScript sources. A
// Workflow script is one plain JavaScript file that imports nothing and starts
// with a literal `meta`, so the sources, which share the record's vocabulary
// and answer contract, are bundled into one, and the bundle is committed.
//
//   node build.mts           write every bundle
//   node build.mts --check   exit 1, naming each bundle that differs from a fresh build
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

export const WORKFLOWS = path.resolve(import.meta.dirname, '..', 'workflows');
const SOURCES = path.join(WORKFLOWS, 'src');
const META = /^export const meta = \{[\s\S]*?\n\}\n?$/;

/** The workflows built here: each `<name>.meta.mjs` beside its `<name>.mts` entry. */
export const names = () => fs.readdirSync(SOURCES).filter((f) => f.endsWith('.meta.mjs')).map((f) => f.slice(0, -'.meta.mjs'.length)).sort();

export async function bundle(name: string): Promise<string> {
  const meta = fs.readFileSync(path.join(SOURCES, `${name}.meta.mjs`), 'utf-8');
  if (!META.test(meta)) throw new Error(`${name}.meta.mjs holds the literal \`export const meta = {...}\` and nothing else`);
  const built = await build({
    entryPoints: [path.join(SOURCES, `${name}.mts`)],
    absWorkingDir: SOURCES, bundle: true, write: false, format: 'esm', platform: 'neutral', target: 'es2022', charset: 'utf8', legalComments: 'none',
  });
  const body = built.outputFiles[0]!.text;
  if (/^\s*(?:import|export)\b/m.test(body)) throw new Error(`${name}: the bundle still imports or exports, which a Workflow script cannot`);
  if (!/\b__result = /.test(body)) throw new Error(`${name}.mts sets no __result, so the workflow would return nothing`);
  return `${meta.trimEnd()}\n\n// Built from workflows/src by dev/build.mts: edit the sources, then \`npm --prefix dev run build\`.\nlet __result;\n\n${body.trimEnd()}\n\nreturn __result;\n`;
}

export const target = (name: string) => path.join(WORKFLOWS, `${name}.js`);

/** The bundles whose committed file differs from a fresh build of their sources. */
export async function stale(): Promise<string[]> {
  const found: string[] = [];
  for (const name of names()) {
    const committed = fs.existsSync(target(name)) ? fs.readFileSync(target(name), 'utf-8') : null;
    if (committed !== await bundle(name)) found.push(name);
  }
  return found;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const found = await stale();
    if (found.length) {
      process.stderr.write(`stale: ${found.map((n) => `workflows/${n}.js`).join(', ')}; run \`npm --prefix dev run build\`\n`);
      process.exitCode = 1;
    }
  } else {
    for (const name of names()) fs.writeFileSync(target(name), await bundle(name));
  }
}
