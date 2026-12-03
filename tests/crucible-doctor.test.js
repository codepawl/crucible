import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  applyDoctorFixes,
  checkBuiltInAiReadiness,
  formatDoctorReport,
  parseDoctorArguments,
  probeMcpServer,
  recommendedMemoryMiB,
  runDoctorChecks,
  runDoctorCommand,
} from '../bin/crucible-doctor.mjs';

const HEALTHY_PROBE = async () => ({ id: 'mcp-probe', status: 'ok', title: 'MCP server startup probe', detail: 'Started cleanly (26 tools, 12 ms)', impact: null, fix: null });
const UP_TO_DATE_VERSION = async () => ({ id: 'version', status: 'ok', title: 'Crucible version', detail: 'Up to date (v0.22.0)', impact: null, fix: null });

async function makeTempWorkspace(run) {
  const root = await mkdtemp(join(tmpdir(), 'crucible-doctor-'));
  const homeDirectory = join(root, 'home');
  const workingDirectory = join(root, 'project');
  const packageRoot = join(root, 'pkg');
  await mkdir(homeDirectory, { recursive: true });
  await mkdir(workingDirectory, { recursive: true });
  await mkdir(join(packageRoot, 'bin'), { recursive: true });
  await writeFile(join(packageRoot, 'bin', 'crucible-mcp.mjs'), '// stub\n');
  try {
    await run({ root, homeDirectory, workingDirectory, packageRoot });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('parseDoctorArguments parses --fix, --client, --tools, --json, --cwd, and rejects unknown or bad values', () => {
  assert.deepEqual(parseDoctorArguments([]), {
    fix: false, json: false, help: false, cwd: undefined, client: undefined, tools: undefined,
  });
  assert.deepEqual(parseDoctorArguments(['--fix', '--client', 'vscode', '--tools', 'core', '--json', '--cwd', '/tmp/proj']), {
    fix: true, json: true, help: false, cwd: '/tmp/proj', client: 'vscode', tools: 'core',
  });
  assert.throws(() => parseDoctorArguments(['--bogus']), /unknown option/);
  assert.throws(() => parseDoctorArguments(['--cwd']), /pass a directory path/);
  assert.throws(() => parseDoctorArguments(['--client']), /pass one of/);
  assert.throws(() => parseDoctorArguments(['--client', 'notepad']), /unknown client/);
  assert.throws(() => parseDoctorArguments(['--tools']), /pass one of/);
  assert.throws(() => parseDoctorArguments(['--tools', 'bogus']), /unknown preset/);
});

test('runDoctorChecks separates info-level missing optional packages from warn-level software WebGL, missing MCP, broken Cook, and drifted skills', async () => {
  await makeTempWorkspace(async ({ homeDirectory, workingDirectory, packageRoot }) => {
    await mkdir(join(packageRoot, 'skills', 'build-crucible-scene'), { recursive: true });
    await mkdir(join(packageRoot, 'skills', 'render-crucible-media'), { recursive: true });
    await writeFile(join(packageRoot, 'skills', 'build-crucible-scene', 'SKILL.md'), 'version-new\n');
    await writeFile(join(packageRoot, 'skills', 'render-crucible-media', 'SKILL.md'), 'version-new\n');

    await mkdir(join(homeDirectory, '.claude', 'skills', 'build-crucible-scene'), { recursive: true });
    await mkdir(join(homeDirectory, '.claude', 'skills', 'render-crucible-media'), { recursive: true });
    await writeFile(join(homeDirectory, '.claude', 'skills', 'build-crucible-scene', 'SKILL.md'), 'version-old\n');
    await writeFile(join(homeDirectory, '.claude', 'skills', 'render-crucible-media', 'SKILL.md'), 'version-new\n');

    const report = await runDoctorChecks({
      homeDirectory,
      workingDirectory,
      packageRoot,
      nodeVersion: 'v22.12.0',
      totalMemoryBytes: 32 * 1024 ** 3,
      findBrowser: async () => '/usr/bin/google-chrome',
      probeBrowserWebGl: async () => ({ ok: true, softwareWebGl: true, graphics: 'SwiftShader' }),
      resolvePackage: name => ({ installed: name === 'playwright-core', resolvedPath: null, hasNativeBinary: false }),
      probeMcp: HEALTHY_PROBE,
      readStatus: () => null,
      checkVersion: UP_TO_DATE_VERSION,
      environment: {},
    });

    assert.equal(report.status, 'warn');
    assert.equal(report.recommendedMemoryMiB, recommendedMemoryMiB(32 * 1024 ** 3));
    const byId = Object.fromEntries(report.checks.map(check => [check.id, check]));
    assert.equal(byId.node.status, 'ok');
    assert.equal(byId.browser.status, 'warn');
    assert.equal(byId['mcp-clients'].status, 'warn');
    assert.equal(byId['optional-packages'].status, 'info');
    assert.match(byId['optional-packages'].detail, /draco3d/);
    assert.equal(byId.skills.status, 'warn');

    const rendered = formatDoctorReport(report, [], { color: false });
    assert.match(rendered, /Crucible Doctor/);
    assert.match(rendered, /\[INFO\] Optional decoders and native tracer/);
    assert.doesNotMatch(rendered, /\x1b\[/);
    assert.match(rendered, /Quick fix: npx crucible doctor --fix/);

    const cookMissingBinary = await runDoctorChecks({
      homeDirectory,
      workingDirectory,
      packageRoot,
      nodeVersion: 'v22.12.0',
      totalMemoryBytes: 16 * 1024 ** 3,
      findBrowser: async () => '/usr/bin/google-chrome',
      probeBrowserWebGl: async () => ({ ok: true, detail: 'Chrome 131' }),
      resolvePackage: () => ({ installed: true, resolvedPath: 'ok', hasNativeBinary: false }),
      probeMcp: HEALTHY_PROBE,
      readStatus: () => null,
      checkVersion: UP_TO_DATE_VERSION,
      environment: {},
    });
    const cookCheck = cookMissingBinary.checks.find(check => check.id === 'optional-packages');
    assert.equal(cookCheck.status, 'warn');
    assert.match(cookCheck.fix, /cook fetch-addon/);
  });
});

test('runDoctorChecks discovers all 9 documented harnesses + Claude Code plugin and repairs only writable JSON configs', async () => {
  await makeTempWorkspace(async ({ root, homeDirectory, workingDirectory, packageRoot }) => {
    await mkdir(join(homeDirectory, '.claude', 'plugins'), { recursive: true });
    await writeFile(join(homeDirectory, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({
      version: 2,
      plugins: { 'crucible@crucible': [{ scope: 'user', version: '0.22.0' }] },
    }));
    await mkdir(join(workingDirectory, '.vscode'), { recursive: true });
    await writeFile(join(workingDirectory, '.vscode', 'mcp.json'), JSON.stringify({
      servers: { 'crucible-scene': { type: 'stdio', command: 'npx', args: ['-y', '--package', '@codepawlhq/crucible', 'crucible-mcp', '--backend', 'gpu', '--memory', '256'] } },
    }));
    await mkdir(join(homeDirectory, '.codex'), { recursive: true });
    await writeFile(join(homeDirectory, '.codex', 'config.toml'), `[mcp_servers.crucible-scene]\ncommand = "npx"\nargs = ["-y", "--package", "@codepawlhq/crucible", "crucible-mcp", "--backend", "gpu", "--memory", "256"]\n`);
    await mkdir(join(homeDirectory, '.cline', 'data', 'settings'), { recursive: true });
    await writeFile(join(homeDirectory, '.cline', 'data', 'settings', 'cline_mcp_settings.json'), JSON.stringify({
      mcpServers: { 'crucible-scene': { command: 'npx', args: ['-y', '--package', '@codepawlhq/crucible', 'crucible-mcp', '--backend', 'gpu', '--memory', '256'] } },
    }));
    await mkdir(join(root, 'xdg', 'zed'), { recursive: true });
    await writeFile(join(root, 'xdg', 'zed', 'settings.json'), `// Zed settings with JSONC comments\n{\n  "context_servers": {\n    "crucible-scene": { "command": "npx", "args": ["-y", "--package", "@codepawlhq/crucible", "crucible-mcp", "--backend", "gpu", "--memory", "256"], },\n  },\n}\n`);
    await mkdir(join(root, 'xdg', 'Claude'), { recursive: true });
    await writeFile(join(root, 'xdg', 'Claude', 'claude_desktop_config.json'), JSON.stringify({
      mcpServers: { 'crucible-scene': { command: 'npx', args: ['-y', '--package', '@codepawlhq/crucible', 'crucible-mcp', '--backend', 'gpu', '--memory', '256'] } },
    }));

    const report = await runDoctorChecks({
      platform: 'linux',
      environment: { XDG_CONFIG_HOME: join(root, 'xdg') },
      homeDirectory,
      workingDirectory,
      packageRoot,
      nodeVersion: 'v22.12.0',
      totalMemoryBytes: 16 * 1024 ** 3,
      findBrowser: async () => '/usr/bin/chrome',
      probeBrowserWebGl: async () => ({ ok: true, detail: 'Chrome 131' }),
      resolvePackage: () => ({ installed: true, resolvedPath: 'ok', hasNativeBinary: true }),
      probeMcp: HEALTHY_PROBE,
      readStatus: () => ({ lastInitializedAt: '2026-12-02T00:00:00.000Z', lastClientName: 'vscode', lastToolCallAt: '2026-12-02T00:00:05.000Z', lastToolName: 'scene_create' }),
      checkVersion: UP_TO_DATE_VERSION,
      nowMs: () => Date.parse('2026-12-02T00:01:00.000Z'),
    });

    const clientsCheck = report.checks.find(check => check.id === 'mcp-clients');
    assert.equal(clientsCheck.status, 'ok', clientsCheck.detail);
    assert.match(clientsCheck.detail, /Claude Code plugin/);
    assert.match(clientsCheck.detail, /VS Code/);
    assert.match(clientsCheck.detail, /Codex CLI/);
    assert.match(clientsCheck.detail, /Cline/);
    assert.match(clientsCheck.detail, /Zed/);
    assert.match(clientsCheck.detail, /Claude Desktop/);
    assert.equal(report.status, 'ok', JSON.stringify(report.checks.filter(check => check.status !== 'ok')));
  });
});

test('runDoctorChecks + applyDoctorFixes repairs MCP JSON with .bak backup while preserving unrelated keys', async () => {
  await makeTempWorkspace(async ({ root, homeDirectory, workingDirectory, packageRoot }) => {
    const assetsFolder = join(root, 'missing-assets');
    const claudeConfigPath = join(homeDirectory, '.claude.json');
    const originalConfig = {
      theme: 'dark',
      mcpServers: {
        otherTool: { command: 'node', args: ['other.mjs'] },
        'crucible-scene': {
          command: 'node',
          args: [join(packageRoot, 'bin', 'crucible-mcp.mjs'), '--backend', 'cpu', '--memory', '128', '--old-flag', '1', '--assets', assetsFolder],
        },
      },
    };
    await writeFile(claudeConfigPath, JSON.stringify(originalConfig, null, 2));

    const firstReport = await runDoctorChecks({
      homeDirectory,
      workingDirectory,
      packageRoot,
      nodeVersion: 'v22.12.0',
      totalMemoryBytes: 16 * 1024 ** 3,
      findBrowser: async () => 'C:\\chrome.exe',
      probeBrowserWebGl: async () => ({ ok: true, detail: 'Chrome 131' }),
      resolvePackage: () => ({ installed: true, resolvedPath: 'ok', hasNativeBinary: true }),
      probeMcp: HEALTHY_PROBE,
      readStatus: () => ({ lastInitializedAt: '2026-12-02T00:00:00.000Z', lastToolCallAt: '2026-12-02T00:00:02.000Z', lastToolName: 'scene_look' }),
      checkVersion: UP_TO_DATE_VERSION,
      environment: {},
    });
    assert.equal(firstReport.status, 'fail');
    const actions = await applyDoctorFixes(firstReport, { workingDirectory, packageRoot });
    assert.ok(actions.some(item => item.includes(assetsFolder)));
    assert.ok(existsSync(assetsFolder));
    assert.ok(existsSync(`${claudeConfigPath}.bak`));

    const repaired = JSON.parse(await readFile(claudeConfigPath, 'utf8'));
    assert.equal(repaired.theme, 'dark');
    assert.deepEqual(repaired.mcpServers.otherTool, originalConfig.mcpServers.otherTool);
    const fixedArgs = repaired.mcpServers['crucible-scene'].args;
    assert.equal(fixedArgs[fixedArgs.indexOf('--backend') + 1], 'gpu');
    assert.equal(fixedArgs[fixedArgs.indexOf('--memory') + 1], '1024');
    assert.equal(fixedArgs.includes('--old-flag'), false);
    assert.equal(fixedArgs[fixedArgs.indexOf('--assets') + 1], assetsFolder);
  });
});

test('crucible doctor --fix --client <name> writes client-specific MCP formats (vscode servers, zed context_servers)', async () => {
  await makeTempWorkspace(async ({ root, homeDirectory, workingDirectory, packageRoot }) => {
    const exitVsCode = await runDoctorCommand(['--fix', '--client', 'vscode', '--json', '--cwd', workingDirectory], {
      homeDirectory,
      workingDirectory,
      packageRoot,
      nodeVersion: 'v22.12.0',
      totalMemoryBytes: 16 * 1024 ** 3,
      findBrowser: async () => '/usr/bin/chrome',
      probeBrowserWebGl: async () => ({ ok: true, detail: 'Chrome' }),
      resolvePackage: () => ({ installed: true, resolvedPath: 'ok', hasNativeBinary: true }),
      probeMcp: HEALTHY_PROBE,
      readStatus: () => ({ lastInitializedAt: '2026-12-02T00:00:00.000Z', lastToolCallAt: '2026-12-02T00:00:02.000Z', lastToolName: 'scene_look' }),
      checkVersion: UP_TO_DATE_VERSION,
      platform: 'linux',
      environment: { XDG_CONFIG_HOME: join(root, 'xdg') },
    });
    assert.equal(exitVsCode, 0);
    const vscodeConfig = JSON.parse(await readFile(join(workingDirectory, '.vscode', 'mcp.json'), 'utf8'));
    assert.equal(vscodeConfig.servers['crucible-scene'].type, 'stdio');
    assert.ok(vscodeConfig.servers['crucible-scene'].args.includes('--jobs'));

    const exitZed = await runDoctorCommand(['--fix', '--client', 'zed', '--json', '--cwd', workingDirectory], {
      homeDirectory,
      workingDirectory,
      packageRoot,
      nodeVersion: 'v22.12.0',
      totalMemoryBytes: 16 * 1024 ** 3,
      findBrowser: async () => '/usr/bin/chrome',
      probeBrowserWebGl: async () => ({ ok: true, detail: 'Chrome' }),
      resolvePackage: () => ({ installed: true, resolvedPath: 'ok', hasNativeBinary: true }),
      probeMcp: HEALTHY_PROBE,
      readStatus: () => ({ lastInitializedAt: '2026-12-02T00:00:00.000Z', lastToolCallAt: '2026-12-02T00:00:02.000Z', lastToolName: 'scene_look' }),
      checkVersion: UP_TO_DATE_VERSION,
      platform: 'linux',
      environment: { XDG_CONFIG_HOME: join(root, 'xdg') },
    });
    assert.equal(exitZed, 0);
    const zedConfig = JSON.parse(await readFile(join(root, 'xdg', 'zed', 'settings.json'), 'utf8'));
    assert.ok(zedConfig.context_servers['crucible-scene']);
  });
});

test('probeMcpServer catches missing build, non-JSON stdout pollution, and verifies live stdio JSON-RPC handshake', async () => {
  await makeTempWorkspace(async ({ packageRoot }) => {
    const entrypoint = join(packageRoot, 'bin', 'crucible-mcp.mjs');
    const missingBuild = await probeMcpServer({ entrypoint });
    assert.equal(missingBuild.status, 'warn');
    assert.match(missingBuild.detail, /Built MCP bundle missing/);

    await mkdir(join(packageRoot, 'build', 'mcp'), { recursive: true });
    await writeFile(join(packageRoot, 'build', 'mcp', 'server.mjs'), '// stub\n');

    await writeFile(entrypoint, 'console.log("noisy wrapper banner");\n');
    const polluted = await probeMcpServer({ entrypoint, timeoutMs: 2000 });
    assert.equal(polluted.status, 'fail');
    assert.match(polluted.detail, /Non-JSON stdout before handshake/);

    await writeFile(entrypoint, [
      'process.stdin.setEncoding("utf8");',
      'let buffer = "";',
      'process.stdin.on("data", chunk => {',
      '  buffer += chunk;',
      '  for (const line of buffer.split(/\\r?\\n/)) {',
      '    if (!line.trim()) continue;',
      '    const message = JSON.parse(line);',
      '    if (message.id === 1) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { capabilities: {} } }) + "\\n");',
      '    if (message.id === 2) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { tools: [{ name: "scene_look" }, { name: "scene_create" }] } }) + "\\n");',
      '  }',
      '});',
    ].join('\n'));
    const healthy = await probeMcpServer({ entrypoint, timeoutMs: 3000 });
    assert.equal(healthy.status, 'ok');
    assert.match(healthy.detail, /Started cleanly \(2 tools/);
  });
});

test('runDoctorChecks surfaces MCP runtime activity errors, unstarted configs, active calls, and updates cleanly', async () => {
  await makeTempWorkspace(async ({ homeDirectory, workingDirectory, packageRoot }) => {
    await writeFile(join(homeDirectory, '.claude.json'), JSON.stringify({
      mcpServers: { 'crucible-scene': { command: 'npx', args: ['-y', '--package', '@codepawlhq/crucible', 'crucible-mcp', '--backend', 'gpu', '--memory', '512', '--jobs', workingDirectory] } },
    }));

    const baseOptions = {
      homeDirectory,
      workingDirectory,
      packageRoot,
      nodeVersion: 'v22.12.0',
      totalMemoryBytes: 16 * 1024 ** 3,
      findBrowser: async () => '/usr/bin/chrome',
      probeBrowserWebGl: async () => ({ ok: true, detail: 'Chrome' }),
      resolvePackage: () => ({ installed: true, resolvedPath: 'ok', hasNativeBinary: true }),
      probeMcp: HEALTHY_PROBE,
      environment: {},
      nowMs: () => Date.parse('2026-12-02T01:00:00.000Z'),
    };

    const crashedReport = await runDoctorChecks({
      ...baseOptions,
      readStatus: () => ({
        lastInitializedAt: '2026-12-02T00:00:00.000Z',
        lastError: { at: '2026-12-02T00:55:00.000Z', stage: 'startup', message: 'Browser missing' },
      }),
      checkVersion: async () => ({
        id: 'version', status: 'warn', title: 'Crucible version',
        detail: 'Update available: v0.22.0 -> v0.23.0', impact: 'Out of date', fix: 'Update command',
      }),
    });
    assert.equal(crashedReport.status, 'fail');
    const crashCheck = crashedReport.checks.find(check => check.id === 'mcp-activity');
    assert.equal(crashCheck.status, 'fail');
    assert.match(crashCheck.detail, /Browser missing/);
    assert.match(crashCheck.detail, /5m ago/);
    assert.equal(crashedReport.checks.find(check => check.id === 'version').status, 'warn');

    const neverStartedReport = await runDoctorChecks({
      ...baseOptions,
      readStatus: () => null,
      checkVersion: UP_TO_DATE_VERSION,
    });
    assert.equal(neverStartedReport.checks.find(check => check.id === 'mcp-activity').status, 'warn');
  });
});

test('crucible doctor --fix creates project .mcp.json cleanly when no client config exists', async () => {
  await makeTempWorkspace(async ({ homeDirectory, workingDirectory, packageRoot }) => {
    const exitCode = await runDoctorCommand(['--fix', '--json', '--cwd', workingDirectory], {
      homeDirectory,
      workingDirectory,
      packageRoot,
      nodeVersion: 'v22.12.0',
      totalMemoryBytes: 16 * 1024 ** 3,
      findBrowser: async () => '/usr/bin/chrome',
      probeBrowserWebGl: async () => ({ ok: true, detail: 'Chrome' }),
      resolvePackage: () => ({ installed: true, resolvedPath: 'ok', hasNativeBinary: true }),
      probeMcp: HEALTHY_PROBE,
      readStatus: () => ({ lastInitializedAt: '2026-12-02T00:00:00.000Z', lastToolCallAt: '2026-12-02T00:00:05.000Z', lastToolName: 'scene_create' }),
      checkVersion: UP_TO_DATE_VERSION,
      environment: {},
    });
    assert.equal(exitCode, 0);
    const projectMcp = JSON.parse(await readFile(join(workingDirectory, '.mcp.json'), 'utf8'));
    assert.ok(projectMcp.mcpServers['crucible-scene']);
    assert.ok(projectMcp.mcpServers['crucible-scene'].args.includes('--backend'));
    assert.ok(projectMcp.mcpServers['crucible-scene'].args.includes('--jobs'));
    assert.ok(existsSync(join(workingDirectory, '.crucible', 'jobs')));
  });
});

test('checkBuiltInAiReadiness validates active provider keys, flags missing/unknown routes, and never leaks secrets', async () => {
  await makeTempWorkspace(async ({ root, homeDirectory }) => {
    const configDir = join(root, 'crucible-config');
    const unconfigured = checkBuiltInAiReadiness({
      homeDirectory,
      environment: { CRUCIBLE_CONFIG_DIR: configDir },
    });
    assert.equal(unconfigured.id, 'built-in-ai');
    assert.equal(unconfigured.status, 'info');
    assert.match(unconfigured.fix, /crucible auth login/);

    await mkdir(configDir, { recursive: true });
    await writeFile(join(configDir, 'auth.json'), JSON.stringify({ accessToken: 'secret-oauth-jwt-value' }));
    await writeFile(join(configDir, 'providers.json'), JSON.stringify({
      defaultProvider: 'partner',
      providers: {
        partner: { baseUrl: 'https://partner.example/v1', format: 'openai', apiKeyEnv: 'PARTNER_KEY' },
      },
    }));

    const missingActiveKeyPosix = checkBuiltInAiReadiness({
      homeDirectory,
      platform: 'linux',
      environment: {
        CRUCIBLE_CONFIG_DIR: configDir,
        OPENROUTER_API_KEY: 'secret-openrouter-value',
      },
    });
    assert.equal(missingActiveKeyPosix.status, 'warn');
    assert.match(missingActiveKeyPosix.detail, /Active provider "partner" is missing PARTNER_KEY/);
    assert.match(missingActiveKeyPosix.fix, /export PARTNER_KEY=/);

    const missingActiveKeyWin = checkBuiltInAiReadiness({
      homeDirectory,
      platform: 'win32',
      environment: { CRUCIBLE_CONFIG_DIR: configDir },
    });
    assert.equal(missingActiveKeyWin.status, 'warn');
    assert.match(missingActiveKeyWin.fix, /\$env:PARTNER_KEY=/);

    const unknownOverride = checkBuiltInAiReadiness({
      homeDirectory,
      environment: {
        CRUCIBLE_CONFIG_DIR: configDir,
        CRUCIBLE_AI_PROVIDER: 'unknown-partner',
      },
    });
    assert.equal(unknownOverride.status, 'warn');
    assert.match(unknownOverride.detail, /unknown-partner" is unknown/);

    const localNoAuth = checkBuiltInAiReadiness({
      homeDirectory,
      environment: {
        CRUCIBLE_CONFIG_DIR: configDir,
        CRUCIBLE_AI_PROVIDER: 'ollama',
      },
    });
    assert.equal(localNoAuth.status, 'ok');

    const configured = checkBuiltInAiReadiness({
      homeDirectory,
      environment: {
        CRUCIBLE_CONFIG_DIR: configDir,
        PARTNER_KEY: 'secret-partner-value',
        OPENROUTER_API_KEY: 'secret-openrouter-value',
        TOGETHER_API_KEY: 'secret-together-value',
      },
    });
    assert.equal(configured.status, 'ok');
    assert.match(configured.detail, /Crucible OAuth session/);
    assert.match(configured.detail, /default provider "partner"/);
    assert.match(configured.detail, /1 custom provider\(s\) \(partner\)/);
    assert.match(configured.detail, /OPENROUTER_API_KEY/);
    assert.match(configured.detail, /TOGETHER_API_KEY/);
    const serialized = JSON.stringify(configured);
    assert.equal(serialized.includes('secret-oauth-jwt-value'), false);
    assert.equal(serialized.includes('secret-openrouter-value'), false);
    assert.equal(serialized.includes('secret-partner-value'), false);
    assert.equal(serialized.includes('secret-together-value'), false);
  });
});

test('crucible doctor --fix --tools configures, updates, and strips --tools presets while preserving unrelated servers', async () => {
  await makeTempWorkspace(async ({ homeDirectory, workingDirectory, packageRoot }) => {
    const sharedOptions = {
      homeDirectory,
      workingDirectory,
      packageRoot,
      nodeVersion: 'v22.12.0',
      totalMemoryBytes: 16 * 1024 ** 3,
      findBrowser: async () => '/usr/bin/chrome',
      probeBrowserWebGl: async () => ({ ok: true, detail: 'Chrome' }),
      resolvePackage: () => ({ installed: true, resolvedPath: 'ok', hasNativeBinary: true }),
      probeMcp: HEALTHY_PROBE,
      readStatus: () => ({ lastInitializedAt: '2026-12-02T00:00:00.000Z', lastToolCallAt: '2026-12-02T00:00:05.000Z', lastToolName: 'scene_create' }),
      checkVersion: UP_TO_DATE_VERSION,
      environment: {},
    };

    const projectConfigPath = join(workingDirectory, '.mcp.json');
    const firstExit = await runDoctorCommand(['--fix', '--tools', 'core', '--json', '--cwd', workingDirectory], sharedOptions);
    assert.equal(firstExit, 0);
    const createdConfig = JSON.parse(await readFile(projectConfigPath, 'utf8'));
    const createdArgs = createdConfig.mcpServers['crucible-scene'].args;
    assert.equal(createdArgs[createdArgs.indexOf('--tools') + 1], 'core');

    createdConfig.mcpServers.unrelatedTool = { command: 'node', args: ['keep.mjs'] };
    await writeFile(projectConfigPath, JSON.stringify(createdConfig, null, 2));

    const secondExit = await runDoctorCommand(['--fix', '--tools', 'export', '--json', '--cwd', workingDirectory], sharedOptions);
    assert.equal(secondExit, 0);
    assert.ok(existsSync(`${projectConfigPath}.bak`));
    const updatedConfig = JSON.parse(await readFile(projectConfigPath, 'utf8'));
    assert.deepEqual(updatedConfig.mcpServers.unrelatedTool, createdConfig.mcpServers.unrelatedTool);
    const updatedArgs = updatedConfig.mcpServers['crucible-scene'].args;
    assert.equal(updatedArgs[updatedArgs.indexOf('--tools') + 1], 'export');

    const thirdExit = await runDoctorCommand(['--fix', '--tools', 'full', '--json', '--cwd', workingDirectory], sharedOptions);
    assert.equal(thirdExit, 0);
    const fullConfig = JSON.parse(await readFile(projectConfigPath, 'utf8'));
    assert.equal(fullConfig.mcpServers['crucible-scene'].args.includes('--tools'), false);
  });
});
