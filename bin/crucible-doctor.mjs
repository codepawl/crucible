// Self-check and safe repair command for Crucible CLI and MCP setup (`crucible doctor`).
// Must stay standalone from `src/` and `scripts/` because npm tarballs ship only `bin/` and `build/`.
import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { homedir, totalmem } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  SUPPORTED_CLIENT_ALIASES,
  clientTargetMatchesAlias,
  inspectMcpConfigTargets,
  registerClientConfig,
  repairClientConfigs,
  resolveClientTarget,
} from './crucible-doctor-clients.mjs';
import { BUILT_IN_PROVIDERS, DEFAULT_PROVIDER_NAME } from './crucible-ai-providers.mjs';
import { MCP_TOOL_PRESET_NAMES } from './crucible-mcp-flags.mjs';
import { defaultPacksFolder } from './crucible-pack-folder.mjs';
import { resolveConfigDirectory } from './crucible-auth-store.mjs';
import { readMcpStatus } from './crucible-mcp-status.mjs';
import { startUpdateCheck, updateCachePath, updateCheckDisabled } from './crucible-update-check.mjs';
import packageMetadata from '../package.json' with { type: 'json' };

const execFileAsync = promisify(execFile);
const MINIMUM_NODE_VERSION = Object.freeze([20, 19, 0]);
const REQUIRED_SKILL_NAMES = Object.freeze(['build-crucible-scene', 'render-crucible-media']);
const OPTIONAL_PACKAGES = Object.freeze(['draco3d', 'three', '@codepawlhq/cook', 'playwright-core']);
const AI_KEY_ENV_NAMES = Object.freeze([
  ...new Set([
    'CRUCIBLE_AGENT_TOKEN',
    'CRUCIBLE_AI_API_KEY',
    ...Object.values(BUILT_IN_PROVIDERS).map(provider => provider.apiKeyEnv).filter(Boolean),
  ]),
]);
const DOCTOR_USAGE = `Usage: crucible doctor [--fix] [--client <name>] [--tools <preset>] [--json] [--cwd <path>]

Audits Node.js, Chrome/Chromium, 9 MCP client configs + Claude plugin, MCP startup probe,
recent MCP runtime status/errors, directories, memory budget, packages, skills, AI routing, and updates.

Options:
  --fix             Create missing folders, repair broken MCP flags, or register Crucible MCP (.bak backup)
  --client <name>   Target client for check/--fix (${SUPPORTED_CLIENT_ALIASES.join(', ')})
  --tools <preset>  Configure MCP toolset preset with --fix (${MCP_TOOL_PRESET_NAMES.join(', ')})
  --json            Print machine-readable JSON report to stdout
  --cwd <path>      Inspect configs and project folders under this working directory`;

/** Parse `crucible doctor` CLI flags into an options object. */
export function parseDoctorArguments(argumentList) {
  const options = { fix: false, json: false, help: false, cwd: undefined, client: undefined, tools: undefined };
  for (let index = 0; index < argumentList.length; index += 1) {
    const argument = argumentList[index];
    if (argument === '--fix') options.fix = true;
    else if (argument === '--json') options.json = true;
    else if (argument === '--help' || argument === '-h') options.help = true;
    else if (argument === '--cwd') {
      const value = argumentList[index + 1];
      if (!value || value.startsWith('--')) throw new TypeError('--cwd: pass a directory path after --cwd.');
      options.cwd = value;
      index += 1;
    } else if (argument === '--client') {
      const value = argumentList[index + 1];
      if (!value || value.startsWith('--')) {
        throw new TypeError(`--client: pass one of ${SUPPORTED_CLIENT_ALIASES.join(', ')}.`);
      }
      if (!SUPPORTED_CLIENT_ALIASES.includes(value)) {
        throw new TypeError(`--client "${value}": unknown client. Choose ${SUPPORTED_CLIENT_ALIASES.join(', ')}.`);
      }
      options.client = value;
      index += 1;
    } else if (argument === '--tools') {
      const value = argumentList[index + 1];
      if (!value || value.startsWith('--')) {
        throw new TypeError(`--tools: pass one of ${MCP_TOOL_PRESET_NAMES.join(', ')}.`);
      }
      if (!MCP_TOOL_PRESET_NAMES.includes(value)) {
        throw new TypeError(`--tools "${value}": unknown preset. Choose ${MCP_TOOL_PRESET_NAMES.join(', ')}.`);
      }
      options.tools = value;
      index += 1;
    } else if (argument.startsWith('--')) {
      throw new TypeError(`${argument}: unknown option for crucible doctor. Pass --fix, --client <name>, --tools <preset>, --json, or --cwd <path>.`);
    } else {
      throw new TypeError(`${argument}: unexpected positional argument for crucible doctor.`);
    }
  }
  return options;
}

function parseSemver(versionText) {
  const match = String(versionText).trim().replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function isAtLeastSemver(actual, minimum) {
  if (!actual) return false;
  for (let index = 0; index < 3; index += 1) {
    if (actual[index] !== minimum[index]) return actual[index] > minimum[index];
  }
  return true;
}

/** Recommended `--memory` MiB value bounded by Crucible's supported [256..1024] sweet spot and host RAM. */
export function recommendedMemoryMiB(totalMemoryBytes) {
  const totalMemoryMiB = Math.floor(totalMemoryBytes / (1024 * 1024));
  const maximumAllowed = Math.min(4096, Math.max(32, Math.floor(totalMemoryMiB / 2)));
  return Math.min(maximumAllowed, Math.max(256, Math.min(1024, Math.floor(totalMemoryMiB / 16))));
}

function defaultBrowserCandidates(platform, environment) {
  const candidates = [];
  if (environment.CRUCIBLE_BROWSER) candidates.push(environment.CRUCIBLE_BROWSER);
  if (environment.CHROME_PATH) candidates.push(environment.CHROME_PATH);
  if (platform === 'win32') {
    const localApplicationData = environment.LOCALAPPDATA ?? '';
    const programFiles = environment.PROGRAMFILES ?? 'C:\\Program Files';
    const programFilesX86 = environment['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)';
    candidates.push(
      join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(localApplicationData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  } else if (platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    );
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium');
  }
  return candidates.filter(Boolean);
}

async function defaultFindBrowser({ platform, environment }) {
  for (const candidate of defaultBrowserCandidates(platform, environment)) {
    if (existsSync(candidate)) return candidate;
  }
  const commands = platform === 'win32' ? ['chrome', 'msedge'] : ['google-chrome', 'chromium', 'chromium-browser'];
  const locator = platform === 'win32' ? 'where' : 'which';
  for (const command of commands) {
    try {
      const { stdout } = await execFileAsync(locator, [command], { encoding: 'utf8', timeout: 1500, windowsHide: true });
      const firstLine = stdout.split(/\r?\n/).find(line => line.trim());
      if (firstLine && existsSync(firstLine.trim())) return firstLine.trim();
    } catch {
      // Binary not found on PATH.
    }
  }
  return null;
}

async function defaultProbeBrowserVersion(executablePath) {
  try {
    const { stdout } = await execFileAsync(executablePath, ['--version'], { encoding: 'utf8', timeout: 2000, windowsHide: true });
    return { ok: true, detail: stdout.trim() || null };
  } catch (error) {
    return { ok: false, detail: error.message };
  }
}

function defaultResolvePackage(packageName, baseDirectory, environment = process.env) {
  const requireFromBase = createRequire(join(baseDirectory, 'package.json'));
  try {
    const resolvedPath = requireFromBase.resolve(packageName);
    let hasNativeBinary = null;
    if (packageName === '@codepawlhq/cook') {
      const cookPackageDirectory = dirname(requireFromBase.resolve('@codepawlhq/cook/package.json'));
      const overridePath = environment.COOK_ADDON_PATH;
      hasNativeBinary = Boolean(overridePath && existsSync(overridePath))
        || existsSync(join(cookPackageDirectory, 'build', 'render-native.node'))
        || existsSync(join(cookPackageDirectory, 'build', 'Release'))
        || existsSync(join(cookPackageDirectory, 'native'));
    }
    return { installed: true, resolvedPath, hasNativeBinary };
  } catch {
    return { installed: false, resolvedPath: null, hasNativeBinary: false };
  }
}

function checkNodePrerequisite(nodeVersion) {
  const parsed = parseSemver(nodeVersion);
  const ok = isAtLeastSemver(parsed, MINIMUM_NODE_VERSION);
  return {
    id: 'node',
    status: ok ? 'ok' : 'fail',
    title: 'Node.js runtime',
    detail: `v${String(nodeVersion).replace(/^v/, '')}`,
    impact: ok ? null : 'Crucible CLI and MCP require Node.js 20.19.0 or newer.',
    fix: ok ? null : 'Install Node.js 20.19.0 or newer (Node 22+ recommended).',
  };
}

async function checkBrowserPrerequisite({ platform, environment, findBrowser, probeBrowserWebGl }) {
  const executablePath = await findBrowser({ platform, environment });
  if (!executablePath) {
    return {
      id: 'browser',
      status: 'warn',
      title: 'Chrome or Chromium browser',
      detail: 'No Chrome, Chromium, or Edge binary found automatically.',
      impact: 'Without a Chromium binary, crucible-mcp fails when starting a live preview or render job.',
      fix: 'Install Chrome/Chromium or configure --browser <absolute-path> in your MCP server args.',
    };
  }
  const probe = await probeBrowserWebGl(executablePath);
  if (probe?.softwareWebGl) {
    return {
      id: 'browser',
      status: 'warn',
      title: 'Chrome or Chromium browser',
      detail: `${executablePath} (software WebGL fallback detected: ${probe.graphics ?? 'SwiftShader'})`,
      impact: 'Software WebGL runs much slower than hardware GPU rendering.',
      fix: 'Check GPU drivers or launch Chrome without software WebGL overrides.',
    };
  }
  return {
    id: 'browser',
    status: 'ok',
    title: 'Chrome or Chromium browser',
    detail: probe?.detail ? `${executablePath} (${probe.detail})` : executablePath,
    impact: null,
    fix: null,
  };
}

async function checkMcpClients({
  homeDirectory,
  workingDirectory,
  platform,
  environment,
  recommendedMiB,
  packageRoot,
  requestedClient,
}) {
  const { discoveredEntries, configErrors, targetsChecked } = await inspectMcpConfigTargets({
    homeDirectory,
    workingDirectory,
    platform,
    environment,
    recommendedMiB,
    packageRoot,
  });

  if (configErrors.length > 0) {
    return {
      result: {
        id: 'mcp-clients',
        status: 'fail',
        title: 'MCP client registrations',
        detail: configErrors.join('; '),
        impact: 'Malformed config files prevent the harness from reading Crucible MCP settings.',
        fix: 'Fix the syntax error in the reported MCP config file.',
      },
      discoveredEntries,
    };
  }

  if (requestedClient) {
    const matchingEntries = discoveredEntries.filter(entry => clientTargetMatchesAlias(entry.client, requestedClient));
    if (matchingEntries.length === 0) {
      const target = resolveClientTarget(requestedClient, { homeDirectory, workingDirectory, platform, environment });
      return {
        result: {
          id: 'mcp-clients',
          status: 'warn',
          title: 'MCP client registrations',
          detail: `Crucible MCP is not registered in ${target.label}.`,
          impact: `${target.label} cannot invoke Crucible tools until crucible-scene is configured.`,
          fix: `Run \`npx crucible doctor --fix --client ${requestedClient}\` to register crucible-scene in ${target.configPath}.`,
          repair: {
            kind: 'register-mcp-client',
            clientAlias: requestedClient,
            configPath: target.configPath,
            containerKey: target.containerKey,
            serverType: target.serverType,
          },
        },
        discoveredEntries,
      };
    }
  }

  if (discoveredEntries.length === 0) {
    const projectConfigPath = join(workingDirectory, '.mcp.json');
    return {
      result: {
        id: 'mcp-clients',
        status: 'warn',
        title: 'MCP client registrations',
        detail: `No Crucible MCP entry found across ${targetsChecked} checked harness locations.`,
        impact: 'Without MCP registration, agents fall back to hand-coding raw 3D without scene_inspect or scene_look.',
        fix: `Run \`npx crucible doctor --fix\` (writes ${projectConfigPath}) or pass \`--client <name>\` for a specific harness.`,
        repair: { kind: 'register-mcp-client', configPath: projectConfigPath, containerKey: 'mcpServers' },
      },
      discoveredEntries,
    };
  }

  const entriesWithIssues = discoveredEntries.filter(item => item.issues.length > 0);
  if (entriesWithIssues.length > 0) {
    const summary = entriesWithIssues.map(item => `${item.label} (${item.serverName}): ${item.issues.join('; ')}`).join(' | ');
    const writableEntries = entriesWithIssues.filter(item => !item.readOnly);
    return {
      result: {
        id: 'mcp-clients',
        status: 'warn',
        title: 'MCP client registrations',
        detail: summary,
        impact: 'Stale flags, --backend cpu, or low --memory degrade render quality or block MCP startup.',
        fix: writableEntries.length > 0
          ? 'Run `npx crucible doctor --fix` to repair Crucible MCP flags with a .bak backup.'
          : 'Update the flagged entry in your Codex config or Claude plugin settings.',
        ...(writableEntries.length > 0 ? { repair: { kind: 'repair-mcp-entries', entries: writableEntries } } : {}),
      },
      discoveredEntries,
    };
  }

  const writableEntries = discoveredEntries.filter(item => !item.readOnly && (!requestedClient || clientTargetMatchesAlias(item.client, requestedClient)));

  return {
    result: {
      id: 'mcp-clients',
      status: 'ok',
      title: 'MCP client registrations',
      detail: discoveredEntries.map(item => `${item.label} (${item.serverName})`).join(', '),
      impact: null,
      fix: null,
      ...(writableEntries.length > 0 ? { optionalRepair: { kind: 'repair-mcp-entries', entries: writableEntries } } : {}),
    },
    discoveredEntries,
  };
}

function chooseProbeEntrypoint({ discoveredEntries, packageRoot }) {
  for (const entry of discoveredEntries) {
    const argumentsList = Array.isArray(entry.entry?.args) ? entry.entry.args : [];
    const scriptToken = argumentsList.find(token => typeof token === 'string' && /crucible-mcp\.mjs$/i.test(token));
    if (scriptToken && isAbsolute(scriptToken) && existsSync(scriptToken)) {
      return scriptToken;
    }
  }
  return join(packageRoot, 'bin', 'crucible-mcp.mjs');
}

/** Spawn `crucible-mcp` once over stdio, perform initialize + tools/list without opening Chrome, and exit cleanly. */
export async function probeMcpServer({
  entrypoint,
  nodeExecutable = process.execPath,
  environment = process.env,
  timeoutMs = 4000,
}) {
  if (!existsSync(entrypoint)) {
    return {
      id: 'mcp-probe',
      status: 'warn',
      title: 'MCP server startup probe',
      detail: `MCP entrypoint missing at ${entrypoint}`,
      impact: 'Harnesses cannot launch crucible-mcp without an installed entrypoint.',
      fix: 'Install `@codepawlhq/crucible` or fix the entrypoint path in your MCP config.',
    };
  }
  const targetRoot = resolve(dirname(entrypoint), '..');
  const builtServerPath = join(targetRoot, 'build', 'mcp', 'server.mjs');
  if (!existsSync(builtServerPath)) {
    return {
      id: 'mcp-probe',
      status: 'warn',
      title: 'MCP server startup probe',
      detail: `Built MCP bundle missing at ${builtServerPath}`,
      impact: 'Running crucible-mcp directly from source fails until the MCP bundle is built.',
      fix: 'Run `node scripts/build-mcp.mjs` (or `npm run build:lib`) in the Crucible checkout.',
    };
  }

  const startedAt = Date.now();
  return new Promise((resolveProbe) => {
    const child = spawn(nodeExecutable, [entrypoint, '--backend', 'cpu'], {
      cwd: targetRoot,
      env: { ...environment, CRUCIBLE_NO_UPDATE_CHECK: '1', CRUCIBLE_MCP_NO_STATUS: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdoutBuffer = '';
    let stderrBuffer = '';
    let settled = false;
    let sawInitialize = false;

    let pendingOutcome = null;

    const finalize = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveProbe(outcome);
    };

    const finishAfterExit = (outcome) => {
      if (settled || pendingOutcome) return;
      pendingOutcome = outcome;
      clearTimeout(timer);
      if (child.exitCode !== null || child.signalCode !== null) {
        finalize(outcome);
        return;
      }
      try {
        child.stdin.end();
        child.kill();
      } catch {
        // Child already exited.
      }
    };

    const timer = setTimeout(() => {
      finishAfterExit({
        id: 'mcp-probe',
        status: 'fail',
        title: 'MCP server startup probe',
        detail: `Timed out after ${timeoutMs} ms${stderrBuffer.trim() ? ` (${stderrBuffer.trim()})` : ''}`,
        impact: 'Harnesses will time out waiting for crucible-mcp to answer initialize/tools/list.',
        fix: 'Run `npx crucible-mcp --version` in a terminal to see the full startup error.',
      });
    }, timeoutMs);

    child.on('error', (error) => {
      finalize({
        id: 'mcp-probe',
        status: 'fail',
        title: 'MCP server startup probe',
        detail: `Failed to spawn: ${error.message}`,
        impact: 'Node cannot launch crucible-mcp.',
        fix: 'Check your Node executable path in MCP config.',
      });
    });

    child.stderr.on('data', (chunk) => {
      if (stderrBuffer.length < 1024) stderrBuffer += chunk.toString('utf8');
    });

    child.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk.toString('utf8');
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let parsed;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          finishAfterExit({
            id: 'mcp-probe',
            status: 'fail',
            title: 'MCP server startup probe',
            detail: `Non-JSON stdout before handshake: "${trimmed.slice(0, 120)}"`,
            impact: 'Any text printed to stdout breaks MCP JSON-RPC framing in all harnesses.',
            fix: 'Ensure no wrapper script prints to stdout before starting crucible-mcp.',
          });
          return;
        }
        if (parsed.id === 1 && parsed.result && !sawInitialize) {
          sawInitialize = true;
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
        } else if (parsed.id === 2 && parsed.result) {
          const toolCount = Array.isArray(parsed.result.tools) ? parsed.result.tools.length : 0;
          const elapsedMs = Date.now() - startedAt;
          finishAfterExit({
            id: 'mcp-probe',
            status: 'ok',
            title: 'MCP server startup probe',
            detail: `Started cleanly (${toolCount} tools, ${elapsedMs} ms)`,
            impact: null,
            fix: null,
          });
          return;
        }
      }
    });

    child.on('exit', (code) => {
      if (settled) return;
      if (pendingOutcome) {
        finalize(pendingOutcome);
        return;
      }
      const reason = stderrBuffer.trim() || `exited with code ${code ?? 'unknown'}`;
      finalize({
        id: 'mcp-probe',
        status: 'fail',
        title: 'MCP server startup probe',
        detail: reason,
        impact: 'Harnesses fail silently or disconnect immediately when crucible-mcp exits at startup.',
        fix: 'Fix the startup failure reported above and re-run `npx crucible doctor`.',
      });
    });

    child.stdin.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'crucible-doctor', version: '1.0.0' } },
    })}\n`);
  });
}

function formatRelativeAge(isoTimestamp, nowMs) {
  const parsed = Date.parse(String(isoTimestamp));
  if (!Number.isFinite(parsed)) return 'unknown time';
  const seconds = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

function checkMcpActivityPrerequisite({ discoveredEntries, mcpStatus, nowMs }) {
  const lastError = mcpStatus?.lastError;
  const lastErrorMs = lastError?.at ? Date.parse(lastError.at) : NaN;
  const lastInitMs = mcpStatus?.lastInitializedAt ? Date.parse(mcpStatus.lastInitializedAt) : NaN;
  if (lastError?.message && (!Number.isFinite(lastInitMs) || (Number.isFinite(lastErrorMs) && lastErrorMs > lastInitMs))) {
    return {
      id: 'mcp-activity',
      status: 'fail',
      title: 'MCP runtime activity',
      detail: `Last ${lastError.stage || 'runtime'} error (${formatRelativeAge(lastError.at, nowMs)}): ${lastError.message}`,
      impact: 'The last crucible-mcp launch crashed or failed before a harness completed initialization.',
      fix: 'Resolve the error above, restart your harness, and verify with `npx crucible doctor`.',
    };
  }
  if (discoveredEntries.length > 0 && !mcpStatus?.lastInitializedAt) {
    return {
      id: 'mcp-activity',
      status: 'warn',
      title: 'MCP runtime activity',
      detail: 'Harness config exists, but no client has completed a Crucible MCP handshake yet.',
      impact: 'Changes to MCP configs only take effect after the client restarts and spawns crucible-mcp.',
      fix: 'Restart your harness and test: "Use Crucible to build a small wooden table and show me a picture."',
    };
  }
  if (mcpStatus?.lastToolCallAt) {
    const clientLabel = mcpStatus.lastClientName || 'MCP client';
    const toolLabel = mcpStatus.lastToolName || 'tool';
    return {
      id: 'mcp-activity',
      status: 'ok',
      title: 'MCP runtime activity',
      detail: `Connected (${clientLabel}), last call \`${toolLabel}\` (${formatRelativeAge(mcpStatus.lastToolCallAt, nowMs)}).`,
      impact: null,
      fix: null,
    };
  }
  if (mcpStatus?.lastInitializedAt) {
    const clientLabel = mcpStatus.lastClientName || 'MCP client';
    return {
      id: 'mcp-activity',
      status: 'info',
      title: 'MCP runtime activity',
      detail: `Connected by ${clientLabel} (${formatRelativeAge(mcpStatus.lastInitializedAt, nowMs)}), no Crucible tool called yet.`,
      impact: null,
      fix: null,
    };
  }
  return {
    id: 'mcp-activity',
    status: 'info',
    title: 'MCP runtime activity',
    detail: 'No recorded MCP activity yet (no harness entry configured).',
    impact: null,
    fix: null,
  };
}

function checkDirectoriesPrerequisite({ discoveredEntries, homeDirectory, workingDirectory, environment }) {
  const configuredDirectories = [];
  const seenDirectories = new Set();
  for (const item of discoveredEntries) {
    for (const flag of ['--assets', '--jobs', '--packs', '--audio']) {
      const value = item.parsed.flags[flag];
      if (!value || (flag === '--packs' && value === 'none') || !isAbsolute(value)) continue;
      const key = `${flag}=${value}`;
      if (seenDirectories.has(key)) continue;
      seenDirectories.add(key);
      configuredDirectories.push({ flag, path: value, source: item.label });
    }
  }
  const missingConfigured = configuredDirectories.filter(entry => !existsSync(entry.path));
  const defaultJobsPath = join(workingDirectory, '.crucible', 'jobs');
  const packsDefault = defaultPacksFolder({ environment, home: homeDirectory });

  if (missingConfigured.length > 0) {
    return {
      id: 'directories',
      status: 'fail',
      title: 'Assets and jobs directories',
      detail: `Missing configured folders: ${missingConfigured.map(entry => `${entry.flag} ${entry.path}`).join(', ')}`,
      impact: 'crucible-mcp refuses to start when configured --assets, --jobs, --packs, or --audio paths do not exist.',
      fix: 'Run `npx crucible doctor --fix` to create missing directories, or update the path in MCP config.',
      repair: { kind: 'mkdir', paths: missingConfigured.map(entry => entry.path) },
    };
  }
  if (configuredDirectories.length === 0) {
    return {
      id: 'directories',
      status: 'info',
      title: 'Assets and jobs directories',
      detail: `No --assets or --jobs flags configured yet (default packs: ${existsSync(packsDefault) ? packsDefault : 'none'}; scene authoring still works).`,
      impact: null,
      fix: null,
      ...(discoveredEntries.some(entry => !entry.readOnly)
        ? {}
        : { optionalRepair: { kind: 'mkdir', paths: [defaultJobsPath] } }),
    };
  }
  return {
    id: 'directories',
    status: 'ok',
    title: 'Assets and jobs directories',
    detail: configuredDirectories.map(entry => `${entry.flag}=${entry.path}`).join(', '),
    impact: null,
    fix: null,
  };
}

function checkMemoryPrerequisite({ discoveredEntries, totalMemoryBytes, recommendedMiB }) {
  const totalGiB = (totalMemoryBytes / (1024 * 1024 * 1024)).toFixed(1);
  const lowMemoryEntries = discoveredEntries.filter(item => {
    if (item.readOnly) return false;
    const value = item.parsed.flags['--memory'];
    const configuredMiB = value === undefined ? 192 : Number(value);
    return Number.isFinite(configuredMiB) && configuredMiB < 256;
  });
  if (totalMemoryBytes >= 8 * 1024 ** 3 && lowMemoryEntries.length > 0) {
    return {
      id: 'memory',
      status: 'warn',
      title: 'Memory budget (--memory)',
      detail: `Host RAM ${totalGiB} GiB; MCP entry uses under 256 MiB (${lowMemoryEntries.map(item => item.serverName).join(', ')}).`,
      impact: 'Low --memory shrinks render targets and can hit OOM guards on 1080p textured scenes.',
      fix: `Set --memory ${recommendedMiB} in your crucible-mcp launch args (or run \`npx crucible doctor --fix\`).`,
    };
  }
  return {
    id: 'memory',
    status: 'ok',
    title: 'Memory budget (--memory)',
    detail: `Host RAM ${totalGiB} GiB; recommended --memory ${recommendedMiB} MiB.`,
    impact: null,
    fix: null,
  };
}

function checkOptionalPackagesPrerequisite({ resolvePackage, packageRoot, environment }) {
  const missingOptional = [];
  const brokenOptional = [];
  const present = [];
  for (const packageName of OPTIONAL_PACKAGES) {
    const info = resolvePackage(packageName, packageRoot, environment);
    if (!info.installed) {
      missingOptional.push(packageName);
    } else if (packageName === '@codepawlhq/cook' && info.hasNativeBinary === false) {
      brokenOptional.push('@codepawlhq/cook (native binary missing)');
    } else {
      present.push(packageName);
    }
  }
  if (brokenOptional.length > 0) {
    return {
      id: 'optional-packages',
      status: 'warn',
      title: 'Optional decoders and native tracer',
      detail: `${brokenOptional.join(', ')}${present.length > 0 ? ` (installed: ${present.join(', ')})` : ''}`,
      impact: 'Native GPU path tracing cannot run without the compiled Cook native binary.',
      fix: 'Run `npx cook fetch-addon` (or `npm run cook:fetch`) to install the native binary.',
    };
  }
  if (missingOptional.length > 0) {
    return {
      id: 'optional-packages',
      status: 'info',
      title: 'Optional decoders and native tracer',
      detail: `${present.length > 0 ? `Installed: ${present.join(', ')}. ` : ''}Optional not installed: ${missingOptional.join(', ')} (only needed for Draco/KTX2/Cook).`,
      impact: null,
      fix: null,
    };
  }
  return {
    id: 'optional-packages',
    status: 'ok',
    title: 'Optional decoders and native tracer',
    detail: present.join(', '),
    impact: null,
    fix: null,
  };
}

async function checkSkillsPrerequisite({ homeDirectory, workingDirectory, packageRoot }) {
  const bundledSkillsRoot = join(packageRoot, 'skills');
  const searchRoots = [
    join(workingDirectory, '.claude', 'skills'),
    join(workingDirectory, '.agents', 'skills'),
    join(homeDirectory, '.claude', 'skills'),
    join(homeDirectory, '.gemini', 'config', 'skills'),
    join(homeDirectory, '.agents', 'skills'),
  ];
  const installedRoots = searchRoots.filter(candidate => REQUIRED_SKILL_NAMES.every(name => existsSync(join(candidate, name, 'SKILL.md'))));
  if (installedRoots.length === 0) {
    return {
      id: 'skills',
      status: 'info',
      title: 'Crucible agent skills',
      detail: 'No standalone skill copies found (normal when using MCP instructions or the Claude plugin).',
      impact: null,
      fix: null,
    };
  }
  const drifted = [];
  if (existsSync(bundledSkillsRoot)) {
    for (const skillName of REQUIRED_SKILL_NAMES) {
      const bundledFile = join(bundledSkillsRoot, skillName, 'SKILL.md');
      if (!existsSync(bundledFile)) continue;
      const bundledContent = readFileSync(bundledFile, 'utf8');
      for (const rootPath of installedRoots) {
        const installedFile = join(rootPath, skillName, 'SKILL.md');
        const installedContent = readFileSync(installedFile, 'utf8');
        if (installedContent !== bundledContent) {
          drifted.push(`${skillName} in ${rootPath}`);
        }
      }
    }
  }
  if (drifted.length > 0) {
    return {
      id: 'skills',
      status: 'warn',
      title: 'Crucible agent skills',
      detail: `Installed skill text differs from Crucible ${packageMetadata.version}: ${drifted.join('; ')}`,
      impact: 'Out-of-date skills can tell agents to pass old field names or miss new verification steps.',
      fix: `Sync updated skills from ${bundledSkillsRoot} (or update the Crucible plugin) for Crucible ${packageMetadata.version}.`,
    };
  }
  return {
    id: 'skills',
    status: 'ok',
    title: 'Crucible agent skills',
    detail: `Synced in ${installedRoots[0]}`,
    impact: null,
    fix: null,
  };
}

async function defaultCheckVersion({ currentVersion, environment }) {
  if (updateCheckDisabled(environment)) {
    return {
      id: 'version',
      status: 'info',
      title: 'Crucible version',
      detail: `v${currentVersion} (update check disabled by env/CI)`,
      impact: null,
      fix: null,
    };
  }
  const cachePath = updateCachePath(environment);
  const tracker = startUpdateCheck({ currentVersion, env: environment, cachePath, timeoutMs: 1500 });
  await tracker.settled;
  const available = tracker.current();
  if (available) {
    return {
      id: 'version',
      status: 'warn',
      title: 'Crucible version',
      detail: `Update available: v${available.current} -> v${available.latest} (${available.releaseNotes})`,
      impact: 'Newer releases include MCP fixes, schema compatibility updates, and renderer improvements.',
      fix: available.update.npx,
    };
  }
  let registryKnown = false;
  try {
    const cached = JSON.parse(readFileSync(cachePath, 'utf8'));
    registryKnown = typeof cached?.latest === 'string';
  } catch {
    registryKnown = false;
  }
  return {
    id: 'version',
    status: registryKnown ? 'ok' : 'info',
    title: 'Crucible version',
    detail: registryKnown ? `Up to date (v${currentVersion})` : `v${currentVersion} (registry check offline or unavailable)`,
    impact: null,
    fix: null,
  };
}

function readJsonQuietly(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Check whether built-in `crucible agent` auth or provider routing credentials are ready (never logs secrets). */
export function checkBuiltInAiReadiness({
  environment = process.env,
  platform = process.platform,
  homeDirectory = homedir(),
} = {}) {
  const configDirectory = resolveConfigDirectory({ environment, platform, homeDirectory });
  const authSession = readJsonQuietly(join(configDirectory, 'auth.json'));
  const providersConfig = readJsonQuietly(join(configDirectory, 'providers.json'));
  const hasOAuthToken = typeof authSession?.accessToken === 'string' && authSession.accessToken.trim().length > 0;
  const customProvidersMap = providersConfig?.providers && typeof providersConfig.providers === 'object' && !Array.isArray(providersConfig.providers)
    ? providersConfig.providers
    : {};
  const customProviderNames = Object.keys(customProvidersMap);
  const defaultProvider = typeof providersConfig?.defaultProvider === 'string' && providersConfig.defaultProvider.trim()
    ? providersConfig.defaultProvider.trim()
    : null;
  const configuredEnvNames = AI_KEY_ENV_NAMES.filter(name => typeof environment?.[name] === 'string' && environment[name].trim().length > 0);
  const envProvider = typeof environment?.CRUCIBLE_AI_PROVIDER === 'string' ? environment.CRUCIBLE_AI_PROVIDER.trim() : '';
  const envBaseUrl = typeof environment?.CRUCIBLE_AI_BASE_URL === 'string' ? environment.CRUCIBLE_AI_BASE_URL.trim() : '';
  const activeName = envProvider || (defaultProvider && defaultProvider !== DEFAULT_PROVIDER_NAME ? defaultProvider : null);

  if (activeName) {
    const activeProfile = BUILT_IN_PROVIDERS[activeName] ?? customProvidersMap[activeName] ?? null;
    if (!activeProfile) {
      return {
        id: 'built-in-ai',
        status: 'warn',
        title: 'Built-in AI CLI and routing',
        detail: `Configured AI provider "${activeName}" is unknown.`,
        impact: `crucible agent cannot route to "${activeName}" until a built-in or custom provider profile exists.`,
        fix: `Run "npx crucible providers list" or add it with "npx crucible providers add ${activeName} --base-url <url> --api-key-env <VAR>".`,
      };
    }
    const requiresApiKey = !activeProfile.managedProxy && activeProfile.auth !== 'none';
    const expectedEnv = typeof activeProfile.apiKeyEnv === 'string' ? activeProfile.apiKeyEnv.trim() : '';
    const hasProviderKey = Boolean(expectedEnv && typeof environment?.[expectedEnv] === 'string' && environment[expectedEnv].trim().length > 0);
    const hasGlobalFallback = Boolean(typeof environment?.CRUCIBLE_AI_API_KEY === 'string' && environment.CRUCIBLE_AI_API_KEY.trim().length > 0);
    if (requiresApiKey && expectedEnv && !hasProviderKey && !hasGlobalFallback) {
      const exportHint = platform === 'win32'
        ? `$env:${expectedEnv}="<key>"`
        : `export ${expectedEnv}="<key>"`;
      return {
        id: 'built-in-ai',
        status: 'warn',
        title: 'Built-in AI CLI and routing',
        detail: `Active provider "${activeName}" is missing ${expectedEnv}.`,
        impact: `crucible agent fails when routing to "${activeName}" until ${expectedEnv} is set.`,
        fix: `Set ${exportHint}, or switch back with "npx crucible providers default ${DEFAULT_PROVIDER_NAME}".`,
      };
    }
  }

  const sources = [];
  if (hasOAuthToken) {
    sources.push('Crucible OAuth session');
  }
  if (defaultProvider && defaultProvider !== DEFAULT_PROVIDER_NAME) {
    sources.push(`default provider "${defaultProvider}"`);
  }
  if (customProviderNames.length > 0) {
    sources.push(`${customProviderNames.length} custom provider(s) (${customProviderNames.join(', ')})`);
  }
  if (envProvider) {
    sources.push(`CRUCIBLE_AI_PROVIDER=${envProvider}`);
  }
  if (envBaseUrl) {
    sources.push('CRUCIBLE_AI_BASE_URL set');
  }
  if (configuredEnvNames.length > 0) {
    sources.push(`env keys: ${configuredEnvNames.join(', ')}`);
  }

  if (sources.length > 0) {
    return {
      id: 'built-in-ai',
      status: 'ok',
      title: 'Built-in AI CLI and routing',
      detail: sources.join('; '),
      impact: null,
      fix: null,
    };
  }
  return {
    id: 'built-in-ai',
    status: 'info',
    title: 'Built-in AI CLI and routing',
    detail: 'Not configured (optional for external MCP clients)',
    impact: null,
    fix: 'Run "npx crucible auth login" for 250 free credits, or configure a provider with "npx crucible providers list".',
  };
}

/** Run all Crucible environment, MCP config, live probe, runtime activity, directory, memory, package, skill, and version checks. */
export async function runDoctorChecks({
  environment = process.env,
  platform = process.platform,
  homeDirectory = homedir(),
  workingDirectory = process.cwd(),
  nodeVersion = process.version,
  totalMemoryBytes = totalmem(),
  requestedClient = undefined,
  findBrowser = defaultFindBrowser,
  probeBrowserWebGl = defaultProbeBrowserVersion,
  resolvePackage = defaultResolvePackage,
  probeMcp = probeMcpServer,
  readStatus = ({ env }) => readMcpStatus({ env }),
  checkVersion = defaultCheckVersion,
  packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  now = () => new Date().toISOString(),
  nowMs = Date.now,
} = {}) {
  const startedAtMs = Date.now();
  const recommendedMiB = recommendedMemoryMiB(totalMemoryBytes);

  const clientAndProbePromise = checkMcpClients({
    homeDirectory,
    workingDirectory,
    platform,
    environment,
    recommendedMiB,
    packageRoot,
    requestedClient,
  }).then(async (clientOutcome) => {
    const entrypoint = chooseProbeEntrypoint({ discoveredEntries: clientOutcome.discoveredEntries, packageRoot });
    const mcpProbeResult = await probeMcp({ entrypoint, environment, packageRoot });
    return { clientOutcome, mcpProbeResult };
  });

  const [browserResult, clientAndProbe, skillsResult, versionResult] = await Promise.all([
    checkBrowserPrerequisite({ platform, environment, findBrowser, probeBrowserWebGl }),
    clientAndProbePromise,
    checkSkillsPrerequisite({ homeDirectory, workingDirectory, packageRoot }),
    checkVersion({ currentVersion: packageMetadata.version, environment }),
  ]);

  const { clientOutcome, mcpProbeResult } = clientAndProbe;
  const { result: mcpCheck, discoveredEntries } = clientOutcome;
  const mcpStatus = readStatus({ env: environment });

  const checks = [
    checkNodePrerequisite(nodeVersion),
    browserResult,
    mcpCheck,
    mcpProbeResult,
    checkMcpActivityPrerequisite({ discoveredEntries, mcpStatus, nowMs: nowMs() }),
    checkDirectoriesPrerequisite({ discoveredEntries, homeDirectory, workingDirectory, environment }),
    checkMemoryPrerequisite({ discoveredEntries, totalMemoryBytes, recommendedMiB }),
    checkOptionalPackagesPrerequisite({ resolvePackage, packageRoot, environment }),
    skillsResult,
    checkBuiltInAiReadiness({ environment, platform, homeDirectory }),
    versionResult,
  ];

  const hasFail = checks.some(check => check.status === 'fail');
  const hasWarn = checks.some(check => check.status === 'warn');
  const durationMs = Date.now() - startedAtMs;
  return {
    version: packageMetadata.version,
    checkedAt: now(),
    durationMs,
    status: hasFail ? 'fail' : hasWarn ? 'warn' : 'ok',
    recommendedMemoryMiB: recommendedMiB,
    checks,
    nextSteps: [...new Set(checks.filter(check => (check.status === 'warn' || check.status === 'fail') && check.fix).map(check => check.fix))],
  };
}

/** Apply safe non-destructive fixes: create missing directories and repair or write MCP configs with `.bak` backups. */
export async function applyDoctorFixes(report, {
  workingDirectory = process.cwd(),
  packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  nodeExecutable = process.execPath,
  toolsPreset = undefined,
} = {}) {
  const actions = [];
  const recommendedMiB = report.recommendedMemoryMiB ?? 256;
  for (const check of report.checks) {
    const repair = check.repair
      ?? (toolsPreset && check.optionalRepair?.kind === 'repair-mcp-entries' ? check.optionalRepair : null);
    if (!repair) continue;
    if (repair.kind === 'mkdir') {
      for (const folderPath of repair.paths) {
        await mkdir(folderPath, { recursive: true });
        actions.push(`Created directory ${folderPath}`);
      }
    } else if (repair.kind === 'register-mcp-client' || repair.kind === 'register-project-mcp') {
      const { jobsFolder, backupPath } = await registerClientConfig({
        configPath: repair.configPath,
        containerKey: repair.containerKey ?? 'mcpServers',
        serverType: repair.serverType,
        workingDirectory,
        packageRoot,
        nodeExecutable,
        recommendedMiB,
        toolsPreset,
      });
      actions.push(`Created jobs directory ${jobsFolder}`);
      const presetNote = toolsPreset && toolsPreset !== 'full' ? ` (--tools ${toolsPreset})` : '';
      actions.push(`Registered crucible-scene in ${repair.configPath}${presetNote}${backupPath ? ` (backup: ${backupPath})` : ''}`);
    } else if (repair.kind === 'repair-mcp-entries') {
      actions.push(...await repairClientConfigs(repair.entries, { recommendedMiB, packageRoot, workingDirectory, toolsPreset }));
    }
  }
  return actions;
}

function colorize(text, ansiCode, enabled) {
  return enabled ? `\x1b[${ansiCode}m${text}\x1b[0m` : text;
}

/** Format human-readable CLI report for `crucible doctor`. */
export function formatDoctorReport(report, actions = [], {
  color = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
} = {}) {
  const tags = {
    ok: colorize('[OK]  ', '32', color),
    info: colorize('[INFO]', '36', color),
    warn: colorize('[WARN]', '33', color),
    fail: colorize('[FAIL]', '31', color),
  };
  const failCount = report.checks.filter(check => check.status === 'fail').length;
  const warnCount = report.checks.filter(check => check.status === 'warn').length;
  let summaryLabel = 'Ready';
  if (failCount > 0) {
    summaryLabel = `Action needed (${failCount} fail${warnCount > 0 ? `, ${warnCount} warn` : ''})`;
  } else if (warnCount > 0) {
    summaryLabel = `Ready with ${warnCount} warning${warnCount === 1 ? '' : 's'}`;
  }
  const durationNote = Number.isFinite(report.durationMs) ? ` (${report.durationMs} ms)` : '';
  const lines = [colorize(`Crucible Doctor v${report.version} - ${summaryLabel}${durationNote}`, '1', color)];

  for (const check of report.checks) {
    lines.push(`${tags[check.status] ?? '[INFO]'} ${check.title}: ${check.detail}`);
    if (check.status === 'warn' || check.status === 'fail') {
      if (check.impact) lines.push(`       ${colorize('Why:', '2', color)} ${check.impact}`);
      if (check.fix) lines.push(`       ${colorize('Fix:', '2', color)} ${check.fix}`);
    }
  }

  if (actions.length > 0) {
    lines.push('', 'Applied fixes:');
    for (const action of actions) lines.push(`- ${action}`);
  }

  const autoFixChecks = report.checks.filter(check => (check.status === 'warn' || check.status === 'fail') && check.fix && check.repair);
  if (autoFixChecks.length > 0 && actions.length === 0) {
    const clientFlag = autoFixChecks.find(check => check.repair?.clientAlias)?.repair?.clientAlias;
    lines.push('', `Quick fix: npx crucible doctor --fix${clientFlag ? ` --client ${clientFlag}` : ''}`);
  }
  return lines.join('\n');
}

/** CLI runner for `crucible doctor`. */
export async function runDoctorCommand(argumentList, options = {}) {
  let parsed;
  try {
    parsed = parseDoctorArguments(argumentList);
  } catch (error) {
    console.error(`crucible doctor: ${error.message}\n${DOCTOR_USAGE}`);
    return 1;
  }
  if (parsed.help) {
    console.log(DOCTOR_USAGE);
    return 0;
  }
  const workingDirectory = parsed.cwd ? resolve(parsed.cwd) : options.workingDirectory ?? process.cwd();
  const checkOptions = { ...options, workingDirectory, requestedClient: parsed.client };
  let report = await runDoctorChecks(checkOptions);
  let appliedActions = [];
  if (parsed.fix) {
    appliedActions = await applyDoctorFixes(report, {
      workingDirectory,
      packageRoot: options.packageRoot,
      nodeExecutable: options.nodeExecutable,
      toolsPreset: parsed.tools,
    });
    if (appliedActions.length > 0) {
      report = await runDoctorChecks(checkOptions);
    }
  }
  if (parsed.json) {
    console.log(JSON.stringify({ ...report, appliedActions }, null, 2));
  } else {
    console.log(formatDoctorReport(report, appliedActions));
  }
  return report.status === 'fail' ? 1 : 0;
}
