#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.cwd(), 'src');

function walk(dir, out = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

function rel(p) {
  return path.relative(process.cwd(), p).replace(/\\/g, '/');
}

const files = walk(root);
const tsBases = new Set(
  files
    .filter((f) => /\.(ts|tsx)$/.test(f))
    .map((f) => f.replace(/\.(ts|tsx)$/, ''))
);

const duplicateJs = files.filter((f) => /\.(js|jsx)$/.test(f) && tsBases.has(f.replace(/\.(js|jsx)$/, '')));

const explicitJsImports = files
  .filter((f) => /\.(ts|tsx)$/.test(f))
  .flatMap((f) => {
    const content = fs.readFileSync(f, 'utf8');
    const matches = content.match(
      /(?:from\s+['\"](?:\.{1,2}\/)[^'\"]+\.js['\"]|import\(\s*['\"](?:\.{1,2}\/)[^'\"]+\.js['\"]\s*\))/g
    ) || [];
    return matches.length ? [{ file: f, matches }] : [];
  });

if (duplicateJs.length === 0 && explicitJsImports.length === 0) {
  console.log('TS-only source hygiene check passed.');
  process.exit(0);
}

if (duplicateJs.length > 0) {
  console.error('Found JS files in src with matching TS/TSX source:');
  for (const f of duplicateJs) console.error(` - ${rel(f)}`);
}

if (explicitJsImports.length > 0) {
  console.error('Found explicit .js imports in TS/TSX files:');
  for (const item of explicitJsImports) {
    console.error(` - ${rel(item.file)}`);
    for (const m of item.matches) console.error(`   ${m}`);
  }
}

process.exit(1);
