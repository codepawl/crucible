import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import packageMetadata from '../package.json' with { type: 'json' };

const readJson = relativePath => JSON.parse(readFileSync(new URL(relativePath, import.meta.url), 'utf8'));
const marketplace = readJson('../.claude-plugin/marketplace.json');
const pluginManifest = readJson('../skills/.claude-plugin/plugin.json');
const [plugin] = marketplace.plugins;
const syncHint = 'Run `npm run plugin:sync` to copy the version from package.json.';

test('the marketplace lists one plugin whose version matches package.json', () => {
  assert.equal(marketplace.plugins.length, 1);
  assert.equal(plugin.name, 'crucible');
  assert.equal(plugin.version, packageMetadata.version, syncHint);
});

test('the plugin source is the skills folder, so the install cache stays small', () => {
  assert.equal(plugin.source, './skills');
  assert.equal(plugin.strict, undefined, 'skills/.claude-plugin/plugin.json declares the components');
});

test('the plugin manifest matches the marketplace entry and package.json', () => {
  assert.equal(pluginManifest.name, plugin.name);
  assert.equal(pluginManifest.description, plugin.description);
  assert.equal(pluginManifest.version, packageMetadata.version, syncHint);
  assert.equal(pluginManifest.license, packageMetadata.license);
});

test('the plugin ships both skills that exist in the repository', () => {
  assert.deepEqual(pluginManifest.skills, ['./build-crucible-scene', './render-crucible-media']);
  for (const skillPath of pluginManifest.skills) {
    assert.ok(existsSync(new URL(`../skills/${skillPath}/SKILL.md`, import.meta.url)), `${skillPath} has no SKILL.md`);
  }
});

test('the plugin starts the published MCP bin pinned to the package version', () => {
  const server = pluginManifest.mcpServers['crucible'];
  assert.equal(server.command, 'npx');
  const [binName] = Object.keys(packageMetadata.bin);
  const pinnedPackage = `${packageMetadata.name}@${packageMetadata.version}`;
  assert.deepEqual(server.args, ['-y', '-p', pinnedPackage, binName], syncHint);
});

test('the npm package ships the skills but not the plugin manifests', () => {
  assert.ok(packageMetadata.files.includes('skills'));
  assert.ok(packageMetadata.files.includes('!skills/.claude-plugin'), 'the plugin manifests are for the repository, not the npm tarball');
  assert.ok(!packageMetadata.files.includes('.claude-plugin'));
});

test('the plugin README is long enough for the Claude directory', () => {
  const readme = readFileSync(new URL('../skills/README.md', import.meta.url), 'utf8');
  const wordCount = readme.split(/\s+/).filter(Boolean).length;
  assert.ok(wordCount >= 40, `skills/README.md has ${wordCount} words; the directory needs at least 40`);
});

test('the Install page pins the package version from package.json', () => {
  const installPage = readFileSync(new URL('../docs/learn/install.md', import.meta.url), 'utf8');
  const pins = [...installPage.matchAll(/@codepawlhq\/crucible@(\d+\.\d+\.\d+)/g)].map(match => match[1]);
  assert.ok(pins.length >= 2, 'The Install page should show the npm ls output and the jsdelivr URL with a version.');
  for (const version of pins) assert.equal(version, packageMetadata.version, syncHint);
});
