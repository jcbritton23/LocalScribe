import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const appDir = path.resolve(process.cwd());
const forcedTarget = process.argv.find((arg) => arg.startsWith('--target-os='))?.split('=')[1] || '';
const targetOs = (forcedTarget || process.env.LOCALSCRIBE_TARGET_OS || process.platform).toLowerCase();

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

const pythonExe = resolveBundledPython(targetOs);
if (!pythonExe) {
  console.error(`[verify-python-runtime] No bundled runtime found for target ${targetOs}.`);
  process.exit(1);
}

const modules = [
  'fastapi',
  'uvicorn',
  'pydantic',
  'pypdfium2',
  'pdfplumber',
  'docx',
  'pandas',
  'numpy',
  'cv2',
  'pytesseract',
  'pywhispercpp',
  'fastembed',
  'onnxruntime',
  'faiss',
];

const probeScript = `
import importlib.util, json, sys
mods = ${JSON.stringify(modules)}
missing = [m for m in mods if importlib.util.find_spec(m) is None]
print(json.dumps({
  "python": sys.executable,
  "version": sys.version.split()[0],
  "major": sys.version_info[0],
  "minor": sys.version_info[1],
  "missing": missing
}))
`;

const probe = spawnSync(pythonExe, ['-c', probeScript], {
  encoding: 'utf8',
});

if (probe.error) {
  console.error(`[verify-python-runtime] Failed to execute runtime: ${probe.error.message}`);
  process.exit(1);
}
if (probe.status !== 0) {
  console.error('[verify-python-runtime] Runtime probe failed.');
  if (probe.stdout) process.stderr.write(probe.stdout);
  if (probe.stderr) process.stderr.write(probe.stderr);
  process.exit(probe.status || 1);
}

let payload;
try {
  payload = JSON.parse((probe.stdout || '').trim().split('\n').filter(Boolean).slice(-1)[0] || '{}');
} catch {
  console.error('[verify-python-runtime] Could not parse probe output.');
  process.exit(1);
}

if (!Array.isArray(payload.missing)) {
  console.error('[verify-python-runtime] Invalid probe payload.');
  process.exit(1);
}

const major = Number(payload.major);
const minor = Number(payload.minor);
if (!Number.isFinite(major) || !Number.isFinite(minor)) {
  console.error('[verify-python-runtime] Missing python version info in probe payload.');
  process.exit(1);
}
if (major < 3 || (major === 3 && minor < 10)) {
  console.error(
    `[verify-python-runtime] Unsupported Python runtime ${payload.version || `${major}.${minor}`}. ` +
    'LocalScribe STT runtime requires Python 3.10+ (pywhispercpp compatibility).'
  );
  process.exit(1);
}

if (payload.missing.length > 0) {
  console.error(`[verify-python-runtime] Missing modules: ${payload.missing.join(', ')}`);
  process.exit(1);
}

console.log(
  `[verify-python-runtime] OK (${targetOs}) -> ${payload.python || pythonExe} (python ${payload.version || `${major}.${minor}`})`
);
