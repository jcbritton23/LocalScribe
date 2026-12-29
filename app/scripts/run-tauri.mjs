import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(scriptDir, '..');
const srcTauriDir = path.join(appDir, 'src-tauri');
const tauriConfig = JSON.parse(readFileSync(path.join(srcTauriDir, 'tauri.conf.json'), 'utf8'));
const productName = tauriConfig.productName;
const appVersion = tauriConfig.version;

const mode = process.argv[2];
if (!mode || (mode !== 'dev' && mode !== 'build')) {
  console.error('[run-tauri] Usage: node scripts/run-tauri.mjs <dev|build> [--target-os=<os>] [extra args...]');
  process.exit(1);
}

const extraArgs = process.argv.slice(3);
let forcedTargetOs = '';
const forwardedArgs = [];
for (const arg of extraArgs) {
  if (arg.startsWith('--target-os=')) {
    forcedTargetOs = arg.slice('--target-os='.length).toLowerCase();
  } else if (arg === '--') {
    continue;
  } else {
    forwardedArgs.push(arg);
  }
}

const targetOs = (forcedTargetOs || process.env.LOCALSCRIBE_TARGET_OS || process.platform).toLowerCase();
const isWindowsTarget = targetOs === 'win32' || targetOs === 'windows';
const isMacTarget = targetOs === 'darwin' || targetOs === 'mac' || targetOs === 'macos';

function ensureMacSigningIdentity() {
  const autoDetectSigning =
    ['1', 'true', 'yes', 'on'].includes((process.env.LOCALSCRIBE_AUTO_DETECT_APPLE_SIGNING || '').trim().toLowerCase());

  if (!isMacTarget || process.env.APPLE_SIGNING_IDENTITY || !autoDetectSigning) {
    return;
  }

  const identityLookup = spawnSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
    encoding: 'utf8',
  });
  if (identityLookup.status !== 0) {
    return;
  }

  const desiredTeamId = (process.env.APPLE_TEAM_ID || '').trim();
  const matches = (identityLookup.stdout || '')
    .split('\n')
    .map((line) => line.match(/"(Developer ID Application: .* \(([A-Z0-9]+)\))"/))
    .filter(Boolean)
    .map((match) => ({
      identity: match[1],
      teamId: match[2],
    }));
  const candidates = desiredTeamId
    ? matches.filter((match) => match.teamId === desiredTeamId)
    : matches;

  if (candidates.length === 1) {
    process.env.APPLE_SIGNING_IDENTITY = candidates[0].identity;
    process.env.APPLE_TEAM_ID = candidates[0].teamId;
    return;
  }

  if (candidates.length > 1) {
    console.error('[run-tauri] Multiple Developer ID Application identities found. Set APPLE_SIGNING_IDENTITY or APPLE_TEAM_ID to disambiguate.');
    process.exit(1);
  }
}

ensureMacSigningIdentity();

function runWithFallbacks(candidates, options = {}) {
  let result = null;
  for (const candidate of candidates) {
    result = spawnSync(candidate.cmd, candidate.args, {
      stdio: 'inherit',
      shell: candidate.shell,
      ...options,
    });

    if (result.error && result.error.code === 'ENOENT') {
      continue;
    }
    if (result.status === 1 && process.platform === 'win32' && candidate.shell && !result.signal) {
      continue;
    }
    return result;
  }
  return result;
}

function sidecarBuildCandidates(sidecarScriptName) {
  if (process.platform === 'win32') {
    return [
      { cmd: 'pnpm.cmd', args: ['run', sidecarScriptName], shell: true },
      { cmd: 'pnpm', args: ['run', sidecarScriptName], shell: true },
    ];
  }
  return [
    { cmd: 'pnpm', args: ['run', sidecarScriptName], shell: false },
  ];
}

function shouldSkipSidecarBuild() {
  const raw = process.env.LOCALSCRIBE_SKIP_SIDECAR_BUILD || '';
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
}

function terminateWindowsBuildProcesses() {
  if (process.platform !== 'win32') return;

  const currentPid = process.pid;
  const staleBuildNodeCleanup = `
    $self = [System.Collections.Generic.HashSet[int]]::new();
    $cursor = Get-CimInstance Win32_Process -Filter "ProcessId = ${currentPid}";
    while ($cursor) {
      [void]$self.Add([int]$cursor.ProcessId);
      if (-not $cursor.ParentProcessId -or $cursor.ParentProcessId -le 0) { break }
      $cursor = Get-CimInstance Win32_Process -Filter ("ProcessId = " + [int]$cursor.ParentProcessId) -ErrorAction SilentlyContinue;
    }

    Get-CimInstance Win32_Process |
      Where-Object {
        $_.Name -eq 'node.exe' -and
        (-not $self.Contains([int]$_.ProcessId)) -and
        $_.CommandLine -and (
          $_.CommandLine -match 'tauri:build:win' -or
          $_.CommandLine -match 'scripts/run-tauri\\.mjs build' -or
          $_.CommandLine -match '@tauri-apps\\\\cli\\\\tauri\\.js" build' -or
          $_.CommandLine -match 'pnpm\\.js" exec tauri build'
        )
      } |
      ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
      }
  `;
  spawnSync('powershell.exe', ['-NoProfile', '-Command', staleBuildNodeCleanup], {
    stdio: 'ignore',
    shell: false,
  });

  // Interrupted cargo builds can keep holding the target-dir lock on Windows.
  for (const imageName of ['cargo.exe', 'rustc.exe']) {
    spawnSync('taskkill.exe', ['/F', '/T', '/IM', imageName], {
      stdio: 'ignore',
      shell: false,
    });
  }
}

function terminateWindowsLocalScribeRuntimeProcesses() {
  if (process.platform !== 'win32') return;

  for (const imageName of ['localscribe-app.exe', 'localscribe-attachments.exe', 'localscribe-backend.exe']) {
    spawnSync('taskkill.exe', ['/F', '/T', '/IM', imageName], {
      stdio: 'ignore',
      shell: false,
    });
  }
}

const configByOs = {
  win32: 'src-tauri/tauri.conf.windows.json',
  windows: 'src-tauri/tauri.conf.windows.json',
  darwin: 'src-tauri/tauri.conf.macos.json',
  mac: 'src-tauri/tauri.conf.macos.json',
  macos: 'src-tauri/tauri.conf.macos.json',
};

const args = [mode];
const selectedConfig = configByOs[targetOs];
// In dev mode, always rely on base tauri.conf.json so devUrl/frontend wiring
// cannot be accidentally overridden by platform-only bundle configs.
if (selectedConfig && mode !== 'dev') {
  args.push('--config', selectedConfig);
}
args.push(...forwardedArgs);

function parseOptionValues(argv, longName, shortName = '') {
  const values = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === longName || (shortName && arg === shortName)) {
      if (i + 1 < argv.length) {
        values.push(argv[i + 1]);
      }
      i += 1;
      continue;
    }
    if (arg.startsWith(`${longName}=`)) {
      values.push(arg.slice(longName.length + 1));
      continue;
    }
    if (shortName && arg.startsWith(`${shortName}=`)) {
      values.push(arg.slice(shortName.length + 1));
    }
  }
  return values;
}

function hasFlag(argv, longName, shortName = '') {
  return argv.some((arg) => arg === longName || (shortName && arg === shortName));
}

function stripOptionWithValue(argv, longName, shortName = '') {
  const stripped = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === longName || (shortName && arg === shortName)) {
      i += 1;
      continue;
    }
    if (arg.startsWith(`${longName}=`) || (shortName && arg.startsWith(`${shortName}=`))) {
      continue;
    }
    stripped.push(arg);
  }
  return stripped;
}

function parseBundleNames(argv) {
  return parseOptionValues(argv, '--bundles', '-b')
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean);
}

function getMacBundlePlan(argv) {
  if (hasFlag(argv, '--no-bundle')) {
    return null;
  }
  const bundles = parseBundleNames(argv);
  if (bundles.length > 0 && !bundles.includes('app') && !bundles.includes('dmg')) {
    return null;
  }
  return {
    shouldBuildApp: bundles.length === 0 || bundles.includes('app') || bundles.includes('dmg'),
    shouldBuildDmg: bundles.length === 0 || bundles.includes('dmg'),
  };
}

function getMacTargetTriple(argv) {
  const targets = parseOptionValues(argv, '--target', '-t');
  return targets.at(-1) || '';
}

function getMacBundleRoot(targetTriple) {
  const parts = [process.cwd(), 'src-tauri', 'target'];
  if (targetTriple) {
    parts.push(targetTriple);
  }
  parts.push('release', 'bundle');
  return path.join(...parts);
}

function getMacDmgSuffix(targetTriple) {
  if (!targetTriple) {
    if (process.arch === 'arm64') {
      return 'aarch64';
    }
    if (process.arch === 'x64') {
      return 'x64';
    }
    return process.arch;
  }
  if (targetTriple === 'universal-apple-darwin') {
    return 'universal';
  }
  if (targetTriple.startsWith('aarch64-')) {
    return 'aarch64';
  }
  if (targetTriple.startsWith('x86_64-')) {
    return 'x64';
  }
  return targetTriple.replace(/-apple-darwin$/, '');
}

function getTauriEnv() {
  return {
    ...process.env,
    ...(isMacTarget ? {
      SPARKLE_FRAMEWORK_PATH: path.join(process.cwd(), 'src-tauri', 'sparkle-bin'),
    } : {}),
  };
}

function getTauriCandidates(tauriArgs) {
  if (process.platform === 'win32') {
    return [
      { cmd: 'pnpm.cmd', args: ['exec', 'tauri', ...tauriArgs], shell: true },
    ];
  }
  return [
    { cmd: 'pnpm', args: ['exec', 'tauri', ...tauriArgs], shell: false },
    { cmd: 'tauri', args: tauriArgs, shell: false },
    { cmd: 'npx', args: ['tauri', ...tauriArgs], shell: false },
  ];
}

if (mode === 'build') {
  terminateWindowsBuildProcesses();
  terminateWindowsLocalScribeRuntimeProcesses();

  // Release packaging must include compiled sidecars.
  if (isWindowsTarget && !shouldSkipSidecarBuild()) {
    const sidecarBuild = runWithFallbacks(sidecarBuildCandidates('build:sidecars:win'));
    if (!sidecarBuild || typeof sidecarBuild.status !== 'number' || sidecarBuild.status !== 0) {
      process.exit(typeof sidecarBuild?.status === 'number' ? sidecarBuild.status : 1);
    }
  } else if (isMacTarget && !shouldSkipSidecarBuild()) {
    const sidecarScript = process.env.LOCALSCRIBE_MAC_REQUIRE_UNIVERSAL_SIDECAR === '1'
      ? 'build:sidecars:mac:universal'
      : 'build:sidecars:mac';
    const sidecarBuild = runWithFallbacks(sidecarBuildCandidates(sidecarScript));
    if (!sidecarBuild || typeof sidecarBuild.status !== 'number' || sidecarBuild.status !== 0) {
      process.exit(typeof sidecarBuild?.status === 'number' ? sidecarBuild.status : 1);
    }
  }
  const policyScript = path.join(scriptDir, 'check-binary-policy.mjs');
  const policyCheck = spawnSync(process.execPath, [policyScript], {
    stdio: 'inherit',
    env: {
      ...process.env,
      LOCALSCRIBE_TARGET_OS: targetOs,
      LOCALSCRIBE_ENFORCE_BUNDLED_PYTHON: '1',
    },
  });

  if (typeof policyCheck.status === 'number' && policyCheck.status !== 0) {
    process.exit(policyCheck.status);
  }
  if (typeof policyCheck.status !== 'number') {
    process.exit(1);
  }

  if (isMacTarget) {
    const macBundlePlan = getMacBundlePlan(forwardedArgs);
    if (macBundlePlan?.shouldBuildApp) {
      const tauriEnv = getTauriEnv();
      const tauriBuildArgs = [mode];
      if (selectedConfig) {
        tauriBuildArgs.push('--config', selectedConfig);
      }
      tauriBuildArgs.push(...stripOptionWithValue(forwardedArgs, '--bundles', '-b'));
      tauriBuildArgs.push('--bundles', 'app');

      const appBuild = runWithFallbacks(getTauriCandidates(tauriBuildArgs), { env: tauriEnv });
      if (!appBuild || typeof appBuild.status !== 'number' || appBuild.status !== 0) {
        process.exit(typeof appBuild?.status === 'number' ? appBuild.status : 1);
      }

      const targetTriple = getMacTargetTriple(forwardedArgs);
      const bundleRoot = getMacBundleRoot(targetTriple);
      const appBundlePath = path.join(bundleRoot, 'macos', `${productName}.app`);
      const repairScript = path.join(scriptDir, 'repair-macos-app-bundle.sh');
      const repairResult = spawnSync('bash', [repairScript, appBundlePath], {
        stdio: 'inherit',
        env: tauriEnv,
      });
      if (typeof repairResult.status !== 'number' || repairResult.status !== 0) {
        process.exit(typeof repairResult.status === 'number' ? repairResult.status : 1);
      }

      if (macBundlePlan.shouldBuildDmg) {
        const dmgScript = path.join(scriptDir, 'create-macos-dmg.sh');
        const dmgPath = path.join(bundleRoot, 'dmg', `${productName}_${appVersion}_${getMacDmgSuffix(targetTriple)}.dmg`);
        const dmgResult = spawnSync('bash', [dmgScript, appBundlePath, dmgPath, productName], {
          stdio: 'inherit',
          env: tauriEnv,
        });
        if (typeof dmgResult.status !== 'number' || dmgResult.status !== 0) {
          process.exit(typeof dmgResult.status === 'number' ? dmgResult.status : 1);
        }
      }

      process.exit(0);
    }
  }
}

if (mode === 'dev' && process.platform === 'win32') {
  // Dev hygiene: stale LocalScribe processes can lock target/debug/localscribe-app.exe
  // and cause long build stalls at the final cargo link step.
  terminateWindowsLocalScribeRuntimeProcesses();
}

let child = null;
const tauriEnv = getTauriEnv();
child = runWithFallbacks(getTauriCandidates(args), { env: tauriEnv });

if (child && typeof child.status === 'number') {
  process.exit(child.status);
}

process.exit(1);
