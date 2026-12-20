import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveConfigDirectory } from '../bin/crucible-ai-providers.mjs';

const crucibleCliPath = fileURLToPath(new URL('../bin/crucible.mjs', import.meta.url));
const mcpCliPath = fileURLToPath(new URL('../bin/crucible-mcp.mjs', import.meta.url));

test('provider profiles respect platform config directories', () => {
  assert.equal(
    resolveConfigDirectory({ environment: { CRUCIBLE_CONFIG_DIR: '/tmp/custom-crucible' }, platform: 'linux', homeDirectory: '/home/user' }),
    resolve('/tmp/custom-crucible'),
  );
  assert.equal(
    resolveConfigDirectory({ environment: { APPDATA: 'C:\\ConfigRoot\\Roaming' }, platform: 'win32', homeDirectory: 'C:\\Homes\\demo' }),
    join('C:\\ConfigRoot\\Roaming', 'crucible'),
  );
  assert.equal(
    resolveConfigDirectory({ environment: { XDG_CONFIG_HOME: '/home/demo/.xdg' }, platform: 'linux', homeDirectory: '/home/demo' }),
    join('/home/demo/.xdg', 'crucible'),
  );
});

test('both CLIs explain how to select a provider', () => {
  const helpResult = spawnSync(process.execPath, [crucibleCliPath, '--help'], { encoding: 'utf8' });
  assert.equal(helpResult.status, 0);
  assert.match(helpResult.stdout, /crucible agent/);
  assert.match(helpResult.stdout, /crucible providers list/);

  const mcpHelpResult = spawnSync(process.execPath, [mcpCliPath, '--help'], { encoding: 'utf8' });
  assert.equal(mcpHelpResult.status, 0);
  assert.match(mcpHelpResult.stdout, /crucible providers list/);
  assert.match(mcpHelpResult.stdout, /crucible agent/);
});
