import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const appDir = path.resolve(process.cwd());
const targetOs = (process.env.LOCALSCRIBE_TARGET_OS || process.platform).toLowerCase();
const hostOs = process.platform.toLowerCase();
const lifecycleEvent = (process.env.npm_lifecycle_event || '').toLowerCase();
function fail(message) {
  console.error(`[binary-policy] ${message}`);
  process.exit(1);
}

function exists(p) {
  try {
    fs.accessSync(p, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function ensureMissing(relPath) {
  const p = path.join(appDir, relPath);
  if (exists(p)) fail(`Expected missing (must be archived): ${relPath}`);
}

function ensureFile(relPath) {
  const p = path.join(appDir, relPath);
  if (!exists(p)) fail(`Missing required runtime file: ${relPath}`);
  const st = fs.statSync(p);
  if (!st.isFile()) fail(`Expected file: ${relPath}`);
}

function ensureDir(relPath) {
  const p = path.join(appDir, relPath);
  if (!exists(p)) fail(`Missing required directory: ${relPath}`);
  const st = fs.statSync(p);
  if (!st.isDirectory()) fail(`Expected directory: ${relPath}`);
}

function isWindows(os) {
  return os === 'win32' || os === 'windows';
}

function isMac(os) {
  return os === 'darwin' || os === 'macos' || os === 'mac';
}

function isLinux(os) {
  return os === 'linux';
}

function normalizeOs(os) {
  if (isWindows(os)) return 'windows';
  if (isMac(os)) return 'mac';
  if (isLinux(os)) return 'linux';
  return os;
}

function ensureAnyFile(relPaths, message) {
  for (const relPath of relPaths) {
    if (exists(path.join(appDir, relPath))) return relPath;
  }
  fail(message);
}

function describeMachO(relPath) {
  const absPath = path.join(appDir, relPath);
  const result = spawnSync('file', ['-b', absPath], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
  if (result.error) {
    fail(`Failed to inspect binary architecture (${relPath}): ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`Architecture inspection failed (${relPath}) with exit code ${result.status}: ${(result.stderr || '').trim()}`);
  }
  return (result.stdout || '').trim();
}

function describeCodeSignature(absPath) {
  const result = spawnSync('codesign', ['-dvv', absPath], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
  return `${result.stdout || ''}\n${result.stderr || ''}`;
}

function ensureMachOHasArch(relPath, expectedArch) {
  const desc = describeMachO(relPath);
  if (!desc.includes(expectedArch)) {
    fail(`Expected ${relPath} to include architecture ${expectedArch}, got: ${desc}`);
  }
}

function ensureMachOUniversal(relPath) {
  const desc = describeMachO(relPath);
  if (!(desc.includes('universal binary') && desc.includes('x86_64') && desc.includes('arm64'))) {
    fail(`Expected ${relPath} to be a universal macOS binary, got: ${desc}`);
  }
}

function validateFfmpegLicense(relPath) {
  const absPath = path.join(appDir, relPath);
  const result = spawnSync(absPath, ['-hide_banner', '-version'], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
  if (result.error) {
    fail(`Failed to execute FFmpeg for license check (${relPath}): ${result.error.message}`);
  }
  const output = `${result.stdout || ''}\n${result.stderr || ''}`;
  if (result.status !== 0) {
    fail(`FFmpeg license check failed (${relPath}) with exit code ${result.status}: ${output.slice(0, 300)}`);
  }
  if (output.includes('--enable-gpl')) {
    fail(`FFmpeg binary is GPL-enabled (${relPath}). Use an LGPL build without --enable-gpl.`);
  }
  if (output.includes('--enable-nonfree')) {
    fail(`FFmpeg binary is nonfree (${relPath}). Use an LGPL build without --enable-nonfree.`);
  }
  console.log(`[binary-policy] FFmpeg license check OK: ${relPath}`);
}

function checkFfmpegPolicy() {
  const host = normalizeOs(hostOs);
  const target = normalizeOs(targetOs);
  if (target !== host) {
    console.warn(`[binary-policy] Skipping FFmpeg runtime license check for cross-target build (host=${host} target=${target}).`);
    return;
  }

  if (target === 'windows') {
    const relPath = ensureAnyFile(
      ['bin/ffmpeg/win-x64/ffmpeg.exe'],
      'Missing required FFmpeg binary for Windows target: bin/ffmpeg/win-x64/ffmpeg.exe',
    );
    validateFfmpegLicense(relPath);
    return;
  }

  if (target === 'mac') {
    const relUniversal = 'bin/ffmpeg/mac-universal/ffmpeg';
    const relArm64 = 'bin/ffmpeg/mac-arm64/ffmpeg';
    const relX64 = 'bin/ffmpeg/mac-x64/ffmpeg';
    const hasUniversal = exists(path.join(appDir, relUniversal));
    const hasArm64 = exists(path.join(appDir, relArm64));
    const hasX64 = exists(path.join(appDir, relX64));
    if (!hasUniversal && !(hasArm64 && hasX64)) {
      fail(
        'Missing macOS FFmpeg coverage. Stage either bin/ffmpeg/mac-universal/ffmpeg or both bin/ffmpeg/mac-arm64/ffmpeg and bin/ffmpeg/mac-x64/ffmpeg.',
      );
    }
    if (hasUniversal) ensureMachOUniversal(relUniversal);
    if (hasArm64) ensureMachOHasArch(relArm64, 'arm64');
    if (hasX64) ensureMachOHasArch(relX64, 'x86_64');
    if (hasUniversal) validateFfmpegLicense(relUniversal);
    if (hasArm64) validateFfmpegLicense(relArm64);
    if (hasX64) validateFfmpegLicense(relX64);

    const relTesseract = 'bin/tesseract/mac-universal/tesseract';
    ensureAnyFile(
      ['bin/tesseract/mac-universal/tessdata/eng.traineddata'],
      'Missing Tesseract for macOS. Run scripts/build_tesseract_macos.sh.',
    );
    ensureMachOUniversal(relTesseract);
    return;
  }

  if (target === 'linux') {
    const relPath = ensureAnyFile(
      ['bin/ffmpeg/linux-x64/ffmpeg', 'bin/ffmpeg/linux-arm64/ffmpeg'],
      'Missing required FFmpeg binary for Linux target: bin/ffmpeg/linux-x64/ffmpeg or bin/ffmpeg/linux-arm64/ffmpeg',
    );
    validateFfmpegLicense(relPath);
    return;
  }

  console.warn(`[binary-policy] No FFmpeg policy checks configured for target OS: ${targetOs}`);
}

function checkWhisperCliPolicy() {
  if (isWindows(targetOs)) {
    ensureAnyFile(
      ["bin/whispercpp/win-x64/whisper-cli.exe"],
      "Missing whisper-cli for Windows target: bin/whispercpp/win-x64/whisper-cli.exe",
    );
    return;
  }

  if (isMac(targetOs)) {
    const relUniversal = "bin/whispercpp/mac-universal/whisper-cli";
    const relArm64 = "bin/whispercpp/mac-arm64/whisper-cli";
    const relX64 = "bin/whispercpp/mac-x64/whisper-cli";
    const hasUniversal = exists(path.join(appDir, relUniversal));
    const hasArm64 = exists(path.join(appDir, relArm64));
    const hasX64 = exists(path.join(appDir, relX64));
    if (!hasUniversal && !(hasArm64 && hasX64)) {
      fail(
        "Missing macOS whisper-cli coverage. Stage either bin/whispercpp/mac-universal/whisper-cli or both bin/whispercpp/mac-arm64/whisper-cli and bin/whispercpp/mac-x64/whisper-cli.",
      );
    }
    if (hasUniversal) ensureMachOUniversal(relUniversal);
    if (hasArm64) ensureMachOHasArch(relArm64, 'arm64');
    if (hasX64) ensureMachOHasArch(relX64, 'x86_64');
    return;
  }

  if (isLinux(targetOs)) {
    ensureAnyFile(
      ["bin/whispercpp/linux-x64/whisper-cli", "bin/whispercpp/linux-arm64/whisper-cli"],
      "Missing whisper-cli for Linux target: bin/whispercpp/linux-x64/whisper-cli or bin/whispercpp/linux-arm64/whisper-cli",
    );
    return;
  }

  console.warn(`[binary-policy] No whisper-cli checks configured for target OS: ${targetOs}`);
}

function isBuildLifecycle() {
  return lifecycleEvent.includes('pretauri:build') || lifecycleEvent.includes('tauri:build');
}

function checkCompiledSidecarsPolicy() {
  // Only enforce strict sidecar presence for installer/release build lifecycles.
  // Current release runtime requires the attachments sidecar. The Python LLM backend
  // remains a deprecated fallback path and is not required for production packages.
  if (!isBuildLifecycle()) return;

  if (isWindows(targetOs)) {
    ensureFile('runtime/sidecars/win-x64/attachments/localscribe-attachments/localscribe-attachments.exe');
    return;
  }

  if (isMac(targetOs)) {
    const universalRel = 'runtime/sidecars/mac-universal/attachments/localscribe-attachments/localscribe-attachments';
    const armRel = 'runtime/sidecars/mac-arm64/attachments/localscribe-attachments/localscribe-attachments';
    const x64Rel = 'runtime/sidecars/mac-x64/attachments/localscribe-attachments/localscribe-attachments';
    const hasUniversal = exists(path.join(appDir, universalRel));
    const hasSplit = (
      exists(path.join(appDir, armRel)) &&
      exists(path.join(appDir, x64Rel))
    );
    if (!hasUniversal && !hasSplit) {
      fail(
        'Missing compiled macOS attachments sidecar. Build runtime/sidecars/mac-universal/* or both runtime/sidecars/mac-arm64/* and runtime/sidecars/mac-x64/*.',
      );
    }
    if (hasUniversal) ensureMachOUniversal(universalRel);
    if (exists(path.join(appDir, armRel))) ensureMachOHasArch(armRel, 'arm64');
    if (exists(path.join(appDir, x64Rel))) ensureMachOHasArch(x64Rel, 'x86_64');
    return;
  }

  if (isLinux(targetOs)) {
    ensureAnyFile(
      [
        'runtime/sidecars/linux-x64/attachments/localscribe-attachments/localscribe-attachments',
        'runtime/sidecars/linux-arm64/attachments/localscribe-attachments/localscribe-attachments',
      ],
      'Missing compiled Linux attachments sidecar under runtime/sidecars/linux-*/attachments/localscribe-attachments/.',
    );
    return;
  }

  console.warn(`[binary-policy] No strict sidecar checks configured for target OS: ${targetOs}`);
}

function collectMachOFiles(rootAbs) {
  const output = [];
  function walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = path.relative(appDir, full);
      const desc = describeMachO(rel);
      if (desc.includes('Mach-O')) output.push(full);
    }
  }
  if (exists(rootAbs)) walk(rootAbs);
  return output;
}

function isExecutableMachO(absPath) {
  const rel = path.relative(appDir, absPath);
  const desc = describeMachO(rel);
  return desc.includes('executable');
}

function checkMacDeveloperIdSignatures() {
  if (!isMac(targetOs)) return;
  if (!process.env.APPLE_SIGNING_IDENTITY) return;

  const roots = [
    'qpdf/mac-universal',
    'qpdf/mac-arm64',
    'qpdf/mac-x64',
    'runtime/sidecars/mac-universal/attachments/localscribe-attachments',
    'runtime/sidecars/mac-arm64/attachments/localscribe-attachments',
    'runtime/sidecars/mac-x64/attachments/localscribe-attachments',
  ]
    .map((rel) => path.join(appDir, rel))
    .filter((abs) => exists(abs));

  for (const rootAbs of roots) {
    for (const macho of collectMachOFiles(rootAbs)) {
      const signature = describeCodeSignature(macho);
      const rel = path.relative(appDir, macho);
      if (signature.includes('Signature=adhoc')) {
        fail(`Mach-O remains ad-hoc signed under release mac sidecar tree: ${rel}`);
      }
      if (signature.includes('not signed at all')) {
        fail(`Mach-O is unsigned under release mac sidecar tree: ${rel}`);
      }
      if (!signature.includes('Authority=Developer ID Application:')) {
        fail(`Mach-O is not Developer ID signed under release mac sidecar tree: ${rel}`);
      }
      if (!signature.includes('Timestamp=')) {
        fail(`Mach-O is missing a secure timestamp under release mac resource tree: ${rel}`);
      }
      if (isExecutableMachO(macho) && !signature.includes('Runtime Version=')) {
        fail(`Executable Mach-O is missing hardened runtime under release mac resource tree: ${rel}`);
      }
    }
  }
}

ensureDir('_archive/llama');

if (targetOs === 'win32' || targetOs === 'windows') {
  ensureDir('llama/win-x64-vulkan');
  ensureFile('llama/win-x64-vulkan/llama-server.exe');
  ensureFile('llama/win-x64-vulkan/VERSION.json');
} else if (targetOs === 'darwin' || targetOs === 'macos' || targetOs === 'mac') {
  ensureDir('llama/mac-universal');
  ensureFile('llama/mac-universal/llama-server');
  ensureFile('llama/mac-universal/VERSION.json');
  ensureMachOUniversal('llama/mac-universal/llama-server');
} else {
  console.warn(`[binary-policy] No strict runtime binary checks configured for target OS: ${targetOs}`);
}

// Must not be accidentally used / referenced
ensureMissing('llama-b7818-prebuilt');
ensureMissing('llama-builds');
ensureMissing('llama.cpp-build');

// Legacy engines must not exist in live runtime tree
const enginesDir = path.join(appDir, 'resources/engines');
if (exists(enginesDir)) {
  for (const name of ['engine_vulkan.exe', 'engine_cpu.exe', 'engine_vulkan', 'engine_cpu']) {
    const p = path.join(enginesDir, name);
    if (exists(p)) fail(`Legacy engine present under resources/engines: ${name} (move it to _archive/llama/engines/)`);
  }
}

checkFfmpegPolicy();
checkWhisperCliPolicy();
checkCompiledSidecarsPolicy();
checkMacDeveloperIdSignatures();

console.log(`[binary-policy] OK (${targetOs})`);
