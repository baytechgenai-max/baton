#!/usr/bin/env node
// Import-boundary check for frontend/src (ADR-001, "Dependency rules").
// A grep-level check, run by `npm run typecheck`. Comments are ignored.
//
//   ui/*            no value imports from data/ or flows/; no platform I/O
//   render.ts       imports nothing
//   data/*          no imports from render or ui components (types only)
//   gallery.ts      no platform I/O and no host SDK: abilities arrive as Env ports
//   flows/*         no platform I/O and no host SDK: calls arrive as deps
//   ext-apps        only web.ts, mcp-app.ts and data/mcp-source.ts
//   baton-protocol  type-only imports everywhere (the package has no JavaScript)
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith('.ts') ? [full] : [];
  });
}

function stripComments(code) {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

/** Every import/export-from statement: { typeOnly, spec }. */
function imports(code) {
  const out = [];
  const re = /^\s*(import|export)\s+(type\s+)?([^'"]*?)\s*from\s*['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm;
  for (let m; (m = re.exec(code)); ) {
    if (m[5]) out.push({ typeOnly: false, spec: m[5] });
    else out.push({ typeOnly: Boolean(m[2]), spec: m[4] });
  }
  return out;
}

const IO = [/\bfetch\(/, /\blocalStorage\b/, /document\.cookie/, /\bnavigator\./, /\bsessionStorage\b/];
const problems = [];

for (const file of walk(src)) {
  const rel = path.relative(src, file).split(path.sep).join('/');
  const code = stripComments(readFileSync(file, 'utf8'));
  const deps = imports(code);
  const fail = (why) => problems.push(`${rel}: ${why}`);
  const resolved = (spec) => (spec.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)) : spec);

  for (const { typeOnly, spec } of deps) {
    const target = resolved(spec);
    if (spec === 'baton-protocol' && !typeOnly) fail('baton-protocol must be imported with `import type` (it has no JavaScript)');
    if (spec.startsWith('@modelcontextprotocol/ext-apps') && !['web.ts', 'mcp-app.ts', 'data/mcp-source.ts'].includes(rel)) {
      fail(`only the entries and data/mcp-source.ts may import ${spec}`);
    }
    if (rel.startsWith('ui/') && !typeOnly && (target.startsWith('data/') || target.startsWith('flows/'))) fail(`ui/ may not import ${spec} (types only)`);
    if (rel.startsWith('data/') && !typeOnly && (target === 'render' || target.startsWith('ui/') || target.startsWith('flows/'))) fail(`data/ may not import ${spec}`);
    if (rel.startsWith('flows/') && (target === 'gallery' || target === 'web' || target === 'mcp-app')) fail(`flows/ may not import ${spec}`);
  }
  if (rel === 'render.ts' && deps.length > 0) fail('render.ts must import nothing');
  if (rel.startsWith('ui/') || rel === 'render.ts' || rel === 'gallery.ts' || rel.startsWith('flows/')) {
    for (const re of IO) if (re.test(code)) fail(`platform I/O (${re.source}) belongs in data/ or an entry`);
  }
}

if (problems.length) {
  console.error(`Import boundaries (ADR-001) violated:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log('import boundaries: ok');
