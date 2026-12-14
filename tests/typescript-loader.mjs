// Test-only loader: reuse installed TypeScript, with the same @/ root alias as the app.
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import ts from 'typescript';

export function resolve(specifier, context, nextResolve) {
  if (specifier === 'next/server') return nextResolve('next/server.js', context);
  if (specifier.startsWith('@/')) {
    const file = new URL(`../${specifier.slice(2)}.ts`, import.meta.url);
    return nextResolve(existsSync(file) ? file.href : new URL(`../${specifier.slice(2)}/index.ts`, import.meta.url).href, context);
  }
  if (specifier.startsWith('.') && context.parentURL?.endsWith('.ts') && !/\.[cm]?[jt]s$/.test(specifier)) {
    const file = new URL(`${specifier}.ts`, context.parentURL);
    if (existsSync(file)) return nextResolve(file.href, context);
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.endsWith('.ts')) {
    const source = await readFile(new URL(url), 'utf8');
    return { format: 'module', shortCircuit: true, source: ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, isolatedModules: true },
    }).outputText };
  }
  return nextLoad(url, context);
}
