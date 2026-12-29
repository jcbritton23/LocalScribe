import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const appDir = path.resolve(process.cwd());
const repoRoot = path.resolve(appDir, '..');
const targetOs = (process.env.LOCALSCRIBE_TARGET_OS || process.platform).toLowerCase();
const scriptPath = path.join(repoRoot, 'packages', 'attachments', 'server', 'test_stt_runtime_paths.py');
const forwardedArgs = process.argv.slice(2);

if (!fs.existsSync(scriptPath)) {
  console.error(`[test-stt-runtime-paths] Missing script: ${scriptPath}`);
  process.exit(1);
}

function exists(relPath) {
  return fs.existsSync(path.join(appDir, relPath));
}

function resolveBundledPython(target) {
  if (target === 'win32' || target === 'windows') {
    const candidates = ['runtime/python/win-x64/python.exe', 'runtime/python/win-x64/python/python.exe'];
    for (const rel of candidates) {
      if (exists(rel)) return path.join(appDir, rel);
    }
    return '';
  }

  if (target === 'darwin' || target === 'macos' || target === 'mac') {
    const candidates = [
      'runtime/python/mac-universal/bin/python3',
      'runtime/python/mac-arm64/bin/python3',
      'runtime/python/mac-x64/bin/python3',
    ];
    for (const rel of candidates) {
      if (exists(rel)) return path.join(appDir, rel);
    }
    return '';
  }

  if (target === 'linux') {
    const candidates = ['runtime/python/linux-x64/bin/python3', 'runtime/python/linux-arm64/bin/python3'];
    for (const rel of candidates) {
      if (exists(rel)) return path.join(appDir, rel);
    }
    return '';
  }

  return '';
}

const explicitPython = (process.env.LOCALSCRIBE_PYTHON || process.env.LOCALSCRIBE_PYTHON_PATH || '').trim();
const bundledPython = resolveBundledPython(targetOs);
const attachmentsVenvPython = path.join(
  repoRoot,
  'packages',
  'attachments',
  'server',
  '.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
);

const candidates = [];
if (fs.existsSync(attachmentsVenvPython)) candidates.push({ cmd: attachmentsVenvPython, args: [] });
if (explicitPython) candidates.push({ cmd: explicitPython, args: [] });
if (bundledPython) candidates.push({ cmd: bundledPython, args: [] });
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
    if (child.error.code === 'ENOENT') {
      continue;
    }
    lastError = `${candidate.cmd}: ${child.error.message}`;
    continue;
  }
  if (child.signal) {
    console.error(`[test-stt-runtime-paths] ${candidate.cmd} terminated by signal ${child.signal}`);
    process.exit(1);
  }

  if (typeof child.status === 'number') {
    process.exit(child.status);
  }
}

console.error(
  `[test-stt-runtime-paths] Failed to execute runtime smoke script. ${lastError || 'No Python executable found.'}`
);
process.exit(1);
