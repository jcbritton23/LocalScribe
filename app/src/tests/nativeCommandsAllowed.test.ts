import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const root = join(__dirname, '../..');
const filesIn = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  if (entry.isDirectory()) return entry.name === 'tests' ? [] : filesIn(join(dir, entry.name));
  return /\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : [];
});

// Tauri refuses a command that no permission file lists. Tests that replace `invoke` cannot notice, which is how
// picture reading once shipped to testing without working at all.
it('every built-in command the screens call is allowed to run', () => {
  const main = readFileSync(join(root, 'src-tauri/src/main.rs'), 'utf8');
  const handler = main.slice(main.indexOf('generate_handler!'));
  const registered = new Set(handler.slice(0, handler.indexOf('])')).match(/\w+(?=\s*,?\s*(?:\/\/.*)?$)/gm));
  const permissions = join(root, 'src-tauri/permissions');
  const allowed = readdirSync(permissions).map((name) => readFileSync(join(permissions, name), 'utf8')).join('\n');
  const called = new Set(filesIn(join(root, 'src')).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/invoke\s*(?:<[^(]*?>)?\(\s*['"]([a-z_]+)['"]/g)].map((match) => match[1])));
  // Left out on purpose: the engine cannot clear a slot that is still writing, so Stop closes the engine instead.
  const knownBlocked = ['clear_llm_slot'];
  const blocked = [...called].filter((name) => registered.has(name) && !allowed.includes(`"${name}"`));
  expect(called.size).toBeGreaterThan(30);
  expect(blocked).toEqual(knownBlocked);
});
