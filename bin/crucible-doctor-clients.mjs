// Discovers, validates, and repairs Crucible MCP server entries across supported AI harnesses.
// Must stay standalone from `src/` and `scripts/` because npm tarballs ship only `bin/` and `build/`.
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { MCP_OPTION_NAMES } from './crucible-mcp-flags.mjs';

export const SUPPORTED_CLIENT_ALIASES = Object.freeze([
  'claude',
  'project',
  'claude-desktop',
  'cursor',
  'vscode',
  'gemini',
  'antigravity',
  'cline',
  'zed',
]);

function configBaseDirectories({ homeDirectory, platform, environment }) {
  if (platform === 'win32') {
    const appData = environment.APPDATA || join(homeDirectory, 'AppData', 'Roaming');
    return { appData, xdgConfig: appData };
  }
  const xdgConfig = environment.XDG_CONFIG_HOME || join(homeDirectory, '.config');
  return { appData: xdgConfig, xdgConfig };
}

/** Return all supported MCP harness config locations across user and project scopes. */
export function mcpClientTargets({
  homeDirectory,
  workingDirectory,
  platform = process.platform,
  environment = process.env,
}) {
  const { appData, xdgConfig } = configBaseDirectories({ homeDirectory, platform, environment });
  const claudeDesktopConfig = platform === 'darwin'
    ? join(homeDirectory, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
    : join(appData, 'Claude', 'claude_desktop_config.json');
  const zedConfig = platform === 'win32'
    ? join(appData, 'Zed', 'settings.json')
    : join(xdgConfig, 'zed', 'settings.json');
  const codexHome = environment.CODEX_HOME || join(homeDirectory, '.codex');

  return [
    { client: 'claude-code-user', label: 'Claude Code (~/.claude.json)', configPath: join(homeDirectory, '.claude.json'), containerKey: 'mcpServers', format: 'json' },
    { client: 'claude-code-project', label: 'Project MCP (.mcp.json)', configPath: join(workingDirectory, '.mcp.json'), containerKey: 'mcpServers', format: 'json' },
    { client: 'claude-code-plugin', label: 'Claude Code plugin (~/.claude/plugins/installed_plugins.json)', configPath: join(homeDirectory, '.claude', 'plugins', 'installed_plugins.json'), format: 'claude-plugin', readOnly: true },
    { client: 'claude-desktop', label: 'Claude Desktop', configPath: claudeDesktopConfig, containerKey: 'mcpServers', format: 'json' },
    { client: 'cursor-user', label: 'Cursor (~/.cursor/mcp.json)', configPath: join(homeDirectory, '.cursor', 'mcp.json'), containerKey: 'mcpServers', format: 'json' },
    { client: 'cursor-project', label: 'Cursor (.cursor/mcp.json)', configPath: join(workingDirectory, '.cursor', 'mcp.json'), containerKey: 'mcpServers', format: 'json' },
    { client: 'vscode', label: 'VS Code (.vscode/mcp.json)', configPath: join(workingDirectory, '.vscode', 'mcp.json'), containerKey: 'servers', format: 'json', serverType: 'stdio', allowComments: true },
    { client: 'codex-user', label: 'OpenAI Codex CLI (~/.codex/config.toml)', configPath: join(codexHome, 'config.toml'), format: 'codex-toml', readOnly: true },
    { client: 'codex-project', label: 'OpenAI Codex CLI (.codex/config.toml)', configPath: join(workingDirectory, '.codex', 'config.toml'), format: 'codex-toml', readOnly: true },
    { client: 'gemini-cli-user', label: 'Gemini CLI (~/.gemini/settings.json)', configPath: join(homeDirectory, '.gemini', 'settings.json'), containerKey: 'mcpServers', format: 'json' },
    { client: 'gemini-cli-project', label: 'Gemini CLI (.gemini/settings.json)', configPath: join(workingDirectory, '.gemini', 'settings.json'), containerKey: 'mcpServers', format: 'json' },
    { client: 'antigravity', label: 'Antigravity (~/.gemini/antigravity/mcp_config.json)', configPath: join(homeDirectory, '.gemini', 'antigravity', 'mcp_config.json'), containerKey: 'mcpServers', format: 'json' },
    { client: 'antigravity-config', label: 'Antigravity (~/.gemini/config/mcp_config.json)', configPath: join(homeDirectory, '.gemini', 'config', 'mcp_config.json'), containerKey: 'mcpServers', format: 'json' },
    { client: 'antigravity-project', label: 'Antigravity (.agents/mcp_config.json)', configPath: join(workingDirectory, '.agents', 'mcp_config.json'), containerKey: 'mcpServers', format: 'json' },
    { client: 'cline', label: 'Cline (~/.cline/data/settings/cline_mcp_settings.json)', configPath: join(homeDirectory, '.cline', 'data', 'settings', 'cline_mcp_settings.json'), containerKey: 'mcpServers', format: 'json' },
    { client: 'zed', label: 'Zed (settings.json)', configPath: zedConfig, containerKey: 'context_servers', format: 'json', allowComments: true },
  ];
}

/** Resolve a `--client <alias>` flag to its writable config target metadata. */
export function resolveClientTarget(alias, context) {
  const targets = mcpClientTargets(context);
  const aliasToClientId = {
    claude: 'claude-code-user',
    project: 'claude-code-project',
    'claude-desktop': 'claude-desktop',
    cursor: 'cursor-user',
    vscode: 'vscode',
    gemini: 'gemini-cli-user',
    antigravity: 'antigravity',
    cline: 'cline',
    zed: 'zed',
  };
  const targetClientId = aliasToClientId[alias];
  return targets.find(target => target.client === targetClientId) ?? null;
}

export function clientTargetMatchesAlias(clientId, alias) {
  const matchMap = {
    claude: id => id === 'claude-code-user' || id === 'claude-code-plugin',
    project: id => id === 'claude-code-project',
    'claude-desktop': id => id === 'claude-desktop',
    cursor: id => id === 'cursor-user' || id === 'cursor-project',
    vscode: id => id === 'vscode',
    gemini: id => id === 'gemini-cli-user' || id === 'gemini-cli-project',
    antigravity: id => id.startsWith('antigravity'),
    cline: id => id === 'cline',
    zed: id => id === 'zed',
  };
  return Boolean(matchMap[alias]?.(clientId));
}

export function isCrucibleServerEntry(serverName, entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (/crucible/i.test(serverName)) return true;
  const commandText = [entry.command, ...(Array.isArray(entry.args) ? entry.args : [])].join(' ');
  return /crucible-mcp/i.test(commandText);
}

function findMcpFlagsStartIndex(argumentsList) {
  const entrypointIndex = argumentsList.findIndex(token => typeof token === 'string' && /(?:^|[\\/])crucible-mcp(?:\.mjs)?$/i.test(token));
  return entrypointIndex >= 0 ? entrypointIndex + 1 : 0;
}

export function parseMcpServerFlags(argumentsList) {
  const parsed = { unknownFlags: [], missingValues: [], flags: {} };
  const startIndex = findMcpFlagsStartIndex(argumentsList);
  for (let index = startIndex; index < argumentsList.length; index += 1) {
    const token = argumentsList[index];
    if (typeof token !== 'string' || !token.startsWith('--')) continue;
    if (!MCP_OPTION_NAMES.includes(token)) {
      parsed.unknownFlags.push(token);
      continue;
    }
    const nextValue = argumentsList[index + 1];
    if (nextValue === undefined || String(nextValue).startsWith('--')) {
      parsed.missingValues.push(token);
      continue;
    }
    parsed.flags[token] = String(nextValue);
    index += 1;
  }
  return parsed;
}

export function inspectEntryIssues(entry, { recommendedMiB, workingDirectory, packageRoot }) {
  const argumentsList = Array.isArray(entry.args) ? entry.args : [];
  const parsed = parseMcpServerFlags(argumentsList);
  const issues = [];
  if (parsed.unknownFlags.length > 0) {
    issues.push(`Unknown or stale flags: ${parsed.unknownFlags.join(', ')}`);
  }
  if (parsed.missingValues.length > 0) {
    issues.push(`Flags missing values: ${parsed.missingValues.join(', ')}`);
  }
  const backendValue = parsed.flags['--backend'] ?? 'gpu';
  if (backendValue === 'cpu') {
    issues.push('Configured with --backend cpu instead of --backend gpu');
  }
  const memoryValue = parsed.flags['--memory'] !== undefined ? Number(parsed.flags['--memory']) : 192;
  if (!Number.isFinite(memoryValue) || memoryValue < 256) {
    issues.push(`Memory budget (${parsed.flags['--memory'] ?? 'default 192'} MiB) is below recommended ${recommendedMiB} MiB`);
  }
  for (const pathFlag of ['--assets', '--jobs', '--packs', '--audio']) {
    const flagValue = parsed.flags[pathFlag];
    if (flagValue === undefined) continue;
    if (pathFlag === '--packs' && flagValue === 'none') continue;
    if (!isAbsolute(flagValue)) {
      issues.push(`${pathFlag} must be an absolute path (got ${flagValue})`);
    }
  }
  const scriptArgument = argumentsList.find(item => typeof item === 'string' && /crucible-mcp\.mjs$/i.test(item));
  if (scriptArgument && !isAbsolute(scriptArgument) && !scriptArgument.startsWith('@')) {
    const resolvedCandidate = resolve(workingDirectory, scriptArgument);
    if (!existsSync(resolvedCandidate) && packageRoot) {
      issues.push(`MCP entrypoint uses relative path (${scriptArgument})`);
    }
  }
  if (scriptArgument && isAbsolute(scriptArgument) && !existsSync(scriptArgument)) {
    issues.push(`MCP entrypoint missing at ${scriptArgument}`);
  }
  return { parsed, issues };
}

function parseCodexTomlServers(tomlText) {
  const sections = [];
  const sectionPattern = /^\s*\[mcp_servers\.([^\]]+)\]\s*$/gm;
  const matches = [...tomlText.matchAll(sectionPattern)];
  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index];
    const serverName = match[1].trim().replace(/^["']|["']$/g, '');
    const start = match.index + match[0].length;
    const end = index + 1 < matches.length ? matches[index + 1].index : tomlText.length;
    const body = tomlText.slice(start, end);
    const commandMatch = /^\s*command\s*=\s*["']([^"']+)["']/m.exec(body);
    const argsMatch = /^\s*args\s*=\s*\[([\s\S]*?)\]/m.exec(body);
    const args = [];
    if (argsMatch) {
      for (const token of argsMatch[1].matchAll(/["']([^"']*)["']/g)) {
        args.push(token[1]);
      }
    }
    const entry = { command: commandMatch?.[1] ?? '', args };
    if (isCrucibleServerEntry(serverName, entry)) {
      sections.push({ serverName, entry });
    }
  }
  return sections;
}

function stripJsonCommentsAndTrailingCommas(text) {
  let result = '';
  let inString = false;
  let escaping = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    const nextCharacter = text[index + 1];
    if (inString) {
      result += character;
      if (escaping) {
        escaping = false;
      } else if (character === '\\') {
        escaping = true;
      } else if (character === '"') {
        inString = false;
      }
      continue;
    }
    if (character === '"') {
      inString = true;
      result += character;
      continue;
    }
    if (character === '/' && nextCharacter === '/') {
      while (index < text.length && text[index] !== '\n') index += 1;
      result += '\n';
      continue;
    }
    if (character === '/' && nextCharacter === '*') {
      index += 2;
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index += 1;
      index += 1;
      continue;
    }
    result += character;
  }
  return result.replace(/,\s*([}\]])/g, '$1');
}

async function readJsonSafely(filePath, { allowComments = false } = {}) {
  const text = await readFile(filePath, 'utf8');
  return JSON.parse(allowComments ? stripJsonCommentsAndTrailingCommas(text) : text);
}

async function inspectPluginTarget(target, { recommendedMiB, workingDirectory, packageRoot }) {
  const parsedJson = await readJsonSafely(target.configPath);
  const pluginMap = parsedJson?.plugins && typeof parsedJson.plugins === 'object' ? parsedJson.plugins : parsedJson;
  if (!pluginMap || typeof pluginMap !== 'object') return [];
  const discovered = [];
  for (const [pluginKey, installRecords] of Object.entries(pluginMap)) {
    if (!/^crucible(?:@|$)/i.test(pluginKey)) continue;
    const latestInstall = Array.isArray(installRecords) ? installRecords[0] : installRecords;
    const installPath = typeof latestInstall?.installPath === 'string' ? latestInstall.installPath : null;
    let entry = { command: 'npx', args: ['-y', '--package', '@codepawlhq/crucible', 'crucible-mcp'] };
    if (installPath && existsSync(join(installPath, '.mcp.json'))) {
      try {
        const pluginMcp = await readJsonSafely(join(installPath, '.mcp.json'));
        const firstServer = Object.values(pluginMcp?.mcpServers ?? {})[0];
        if (firstServer && typeof firstServer === 'object') entry = firstServer;
      } catch {
        // Keep plugin metadata even when optional .mcp.json is absent.
      }
    }
    const inspection = inspectEntryIssues(entry, { recommendedMiB, workingDirectory, packageRoot });
    // Plugin defaults ship intentionally minimal args; avoid nagging when the user didn't author custom JSON flags.
    const issues = inspection.issues.filter(issue => !issue.startsWith('Memory budget'));
    discovered.push({
      client: target.client,
      label: target.label,
      configPath: target.configPath,
      containerKey: null,
      readOnly: true,
      serverName: pluginKey,
      entry,
      parsed: inspection.parsed,
      issues,
    });
  }
  return discovered;
}

/** Concurrently scan all configured harness files and inspect any Crucible MCP entries. */
export async function inspectMcpConfigTargets({
  homeDirectory,
  workingDirectory,
  platform = process.platform,
  environment = process.env,
  recommendedMiB,
  packageRoot,
}) {
  const targets = mcpClientTargets({ homeDirectory, workingDirectory, platform, environment });
  const existingTargets = targets.filter(target => existsSync(target.configPath));
  const scanResults = await Promise.all(existingTargets.map(async (target) => {
    try {
      if (target.format === 'claude-plugin') {
        return { entries: await inspectPluginTarget(target, { recommendedMiB, workingDirectory, packageRoot }) };
      }
      if (target.format === 'codex-toml') {
        const tomlText = await readFile(target.configPath, 'utf8');
        const entries = parseCodexTomlServers(tomlText).map(({ serverName, entry }) => ({
          client: target.client,
          label: target.label,
          configPath: target.configPath,
          containerKey: null,
          readOnly: true,
          serverName,
          entry,
          ...inspectEntryIssues(entry, { recommendedMiB, workingDirectory, packageRoot }),
        }));
        return { entries };
      }
      const parsedJson = await readJsonSafely(target.configPath, { allowComments: Boolean(target.allowComments) });
      const servers = parsedJson?.[target.containerKey];
      if (!servers || typeof servers !== 'object') return { entries: [] };
      const entries = [];
      for (const [serverName, entry] of Object.entries(servers)) {
        if (!isCrucibleServerEntry(serverName, entry)) continue;
        entries.push({
          client: target.client,
          label: target.label,
          configPath: target.configPath,
          containerKey: target.containerKey,
          readOnly: false,
          serverName,
          entry,
          ...inspectEntryIssues(entry, { recommendedMiB, workingDirectory, packageRoot }),
        });
      }
      return { entries };
    } catch (error) {
      return { error: `${target.label}: invalid config (${error.message})` };
    }
  }));

  const discoveredEntries = [];
  const configErrors = [];
  for (const outcome of scanResults) {
    if (outcome.error) configErrors.push(outcome.error);
    if (outcome.entries) discoveredEntries.push(...outcome.entries);
  }
  return { discoveredEntries, configErrors, targetsChecked: targets.length };
}

export function buildUpdatedArgs(argumentsList, {
  recommendedMiB,
  packageRoot,
  workingDirectory,
  toolsPreset = undefined,
}) {
  const startIndex = findMcpFlagsStartIndex(argumentsList);
  const updated = [];
  let sawBackend = false;
  let sawMemory = false;
  const localEntrypoint = join(packageRoot, 'bin', 'crucible-mcp.mjs');
  for (let index = 0; index < argumentsList.length; index += 1) {
    const token = argumentsList[index];
    if (index < startIndex) {
      if (typeof token === 'string' && !token.startsWith('--') && /crucible-mcp\.mjs$/i.test(token)) {
        const candidateAbsolute = isAbsolute(token) ? token : resolve(workingDirectory, token);
        updated.push(!existsSync(candidateAbsolute) && existsSync(localEntrypoint) ? localEntrypoint : candidateAbsolute);
      } else {
        updated.push(token);
      }
      continue;
    }
    if (typeof token === 'string' && token.startsWith('--')) {
      if (!MCP_OPTION_NAMES.includes(token)) {
        const nextToken = argumentsList[index + 1];
        if (nextToken !== undefined && !String(nextToken).startsWith('--')) index += 1;
        continue;
      }
      const value = argumentsList[index + 1];
      if (value === undefined || String(value).startsWith('--')) continue;
      if (token === '--backend') {
        sawBackend = true;
        updated.push('--backend', 'gpu');
      } else if (token === '--memory') {
        sawMemory = true;
        const numeric = Number(value);
        updated.push('--memory', String(Number.isFinite(numeric) && numeric >= 256 ? numeric : recommendedMiB));
      } else if (token === '--tools') {
        if (toolsPreset === undefined) {
          updated.push('--tools', String(value));
        }
      } else {
        updated.push(token, String(value));
      }
      index += 1;
      continue;
    }
    updated.push(token);
  }
  if (!sawBackend) updated.push('--backend', 'gpu');
  if (!sawMemory) updated.push('--memory', String(recommendedMiB));
  if (toolsPreset !== undefined && toolsPreset !== 'full') {
    updated.push('--tools', toolsPreset);
  }
  return updated;
}

export async function backupAndWriteJson(filePath, updatedObject) {
  await mkdir(dirname(filePath), { recursive: true });
  let backupPath = null;
  try {
    const existingContent = await readFile(filePath, 'utf8');
    backupPath = `${filePath}.bak`;
    await writeFile(backupPath, existingContent, 'utf8');
  } catch (error) {
    if (error?.code !== 'ENOENT' && error?.code !== 'EISDIR') throw error;
  }
  const temporaryPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporaryPath, `${JSON.stringify(updatedObject, null, 2)}\n`, 'utf8');
  await rename(temporaryPath, filePath);
  return backupPath;
}

/** Register `crucible-scene` in a JSON harness config file under its expected container key. */
export async function registerClientConfig({
  configPath,
  containerKey = 'mcpServers',
  serverType = undefined,
  workingDirectory,
  packageRoot,
  nodeExecutable,
  recommendedMiB,
  toolsPreset = undefined,
}) {
  const jobsFolder = join(workingDirectory, '.crucible', 'jobs');
  await mkdir(jobsFolder, { recursive: true });
  let existing = {};
  try {
    existing = await readJsonSafely(configPath, { allowComments: true });
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const serverArgs = [
    join(packageRoot, 'bin', 'crucible-mcp.mjs'),
    '--backend',
    'gpu',
    '--memory',
    String(recommendedMiB),
    '--jobs',
    jobsFolder,
  ];
  if (toolsPreset && toolsPreset !== 'full') {
    serverArgs.push('--tools', toolsPreset);
  }
  const serverRecord = {
    ...(serverType ? { type: serverType } : {}),
    command: nodeExecutable,
    args: serverArgs,
  };
  const nextConfig = {
    ...existing,
    [containerKey]: {
      ...(existing[containerKey] && typeof existing[containerKey] === 'object' ? existing[containerKey] : {}),
      'crucible-scene': serverRecord,
    },
  };
  const backupPath = await backupAndWriteJson(configPath, nextConfig);
  return { jobsFolder, backupPath };
}

/** Repair flags and entrypoints on writable JSON MCP configs while leaving read-only configs untouched. */
export async function repairClientConfigs(entries, {
  recommendedMiB,
  packageRoot,
  workingDirectory,
  toolsPreset = undefined,
}) {
  const actions = [];
  const byConfig = new Map();
  for (const item of entries) {
    if (item.readOnly || !item.containerKey) continue;
    const key = `${item.configPath}::${item.containerKey}`;
    if (!byConfig.has(key)) byConfig.set(key, []);
    byConfig.get(key).push(item);
  }
  for (const items of byConfig.values()) {
    const { configPath, containerKey } = items[0];
    const existing = await readJsonSafely(configPath, { allowComments: true });
    const servers = { ...(existing[containerKey] ?? {}) };
    for (const item of items) {
      const currentEntry = servers[item.serverName] ?? {};
      servers[item.serverName] = {
        ...currentEntry,
        args: buildUpdatedArgs(Array.isArray(currentEntry.args) ? currentEntry.args : [], {
          recommendedMiB,
          packageRoot,
          workingDirectory,
          toolsPreset,
        }),
      };
    }
    const backupPath = await backupAndWriteJson(configPath, { ...existing, [containerKey]: servers });
    const presetNote = toolsPreset ? ` (--tools ${toolsPreset})` : '';
    actions.push(`Repaired Crucible MCP config in ${configPath}${presetNote}${backupPath ? ` (backup: ${backupPath})` : ''}`);
  }
  return actions;
}
