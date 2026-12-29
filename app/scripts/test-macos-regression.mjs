import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const appDir = path.resolve(process.cwd());
const repoRoot = path.resolve(appDir, '..');
const targetOs = (process.env.LOCALSCRIBE_TARGET_OS || process.platform).toLowerCase();
const scriptPath = path.join(repoRoot, 'packages', 'attachments', 'server', 'test_macos_regression.py');
const forwardedArgs = process.argv.slice(2);

if (!fs.existsSync(scriptPath)) {
  console.error(`[test-macos-regression] Missing script: ${scriptPath}`);
  process.exit(1);
}

if (!(targetOs === 'darwin' || targetOs === 'mac' || targetOs === 'macos')) {
  console.error('[test-macos-regression] This suite is macOS-focused. Set LOCALSCRIBE_TARGET_OS=darwin to run intentionally.');
  process.exit(1);
}

const attachmentsVenvPython = path.join(
  repoRoot,
  'packages',
  'attachments',
  'server',
  '.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
);

const explicitPython = (process.env.LOCALSCRIBE_PYTHON || process.env.LOCALSCRIBE_PYTHON_PATH || '').trim();
const candidates = [];
if (fs.existsSync(attachmentsVenvPython)) candidates.push({ cmd: attachmentsVenvPython, args: [] });
if (explicitPython) candidates.push({ cmd: explicitPython, args: [] });
if (process.platform === 'win32') {
  candidates.push({ cmd: 'python', args: [] });
  candidates.push({ cmd: 'py', args: ['-3'] });
} else {
  candidates.push({ cmd: 'python3', args: [] });
  candidates.push({ cmd: 'python', args: [] });
}

let lastError = '';
for (const candidate of candidates) {
  const cmdArgs = [...candidate.args, scriptPath, ...forwardedArgs];
  const child = spawnSync(candidate.cmd, cmdArgs, { stdio: 'inherit' });
  if (child.error) {
    if (child.error.code === 'ENOENT') continue;
    lastError = `${candidate.cmd}: ${child.error.message}`;
    continue;
  }
  if (child.signal) {
    console.error(`[test-macos-regression] ${candidate.cmd} terminated by signal ${child.signal}`);
    process.exit(1);
  }
  if (typeof child.status === 'number') {
    process.exit(child.status);
  }
}

console.error(`[test-macos-regression] Failed to execute regression suite. ${lastError || 'No Python executable found.'}`);
process.exit(1);
