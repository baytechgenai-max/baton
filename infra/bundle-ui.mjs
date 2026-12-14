#!/usr/bin/env node
// Copy the built single-file UIs into the packages that serve them, so the
// published npm packages work without the rest of the repository:
//   frontend/dist/index.html   -> backend/dist/ui/index.html  (hub web UI)
//   frontend/dist/mcp-app.html -> code/dist/ui/mcp-app.html   (in-chat MCP App)
import { copyFile, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const copies = [
  ['frontend/dist/index.html', 'backend/dist/ui/index.html'],
  ['frontend/dist/mcp-app.html', 'code/dist/ui/mcp-app.html'],
];

for (const [from, to] of copies) {
  const src = path.join(root, from);
  const dest = path.join(root, to);
  await mkdir(path.dirname(dest), { recursive: true });
  await copyFile(src, dest);
  console.log(`${from} -> ${to} (${(await stat(dest)).size} bytes)`);
}
