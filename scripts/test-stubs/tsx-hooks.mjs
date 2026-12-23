// Компиляция .tsx для тестов, которые рендерят компонент в строку (Node сам JSX не умеет).
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

export async function load(url, context, nextLoad) {
  if (!url.endsWith('.tsx')) return nextLoad(url, context);
  const { outputText } = ts.transpileModule(await readFile(new URL(url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    fileName: url,
  });
  return { format: 'module', source: outputText, shortCircuit: true };
}

// next/link, next/dynamic и т.п. без расширения Node в ESM не находит.
export async function resolve(specifier, context, nextResolve) {
  return nextResolve(/^next\/[\w-]+$/.test(specifier) ? `${specifier}.js` : specifier, context);
}
