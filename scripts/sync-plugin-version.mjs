// Copies the version in package.json into the Claude Code marketplace entry and the plugin manifest,
// pins the MCP server's npm package to that exact version, and sets the version the Install page shows.
// Run it with `npm run plugin:sync` after bumping the version for a release.
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const packageMetadata = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const marketplacePath = resolve(root, '.claude-plugin/marketplace.json');
const pluginManifestPath = resolve(root, 'skills/.claude-plugin/plugin.json');
const installPagePath = resolve(root, 'docs/learn/install.md');

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function writeJson(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

const marketplace = await readJson(marketplacePath);
for (const plugin of marketplace.plugins) plugin.version = packageMetadata.version;
await writeJson(marketplacePath, marketplace);

const pluginManifest = await readJson(pluginManifestPath);
pluginManifest.version = packageMetadata.version;
const serverArgs = pluginManifest.mcpServers.crucible.args;
const packageArgIndex = serverArgs.findIndex(argument => argument.startsWith(`${packageMetadata.name}@`));
if (packageArgIndex === -1) throw new Error(`No MCP server argument in ${pluginManifestPath} starts with ${packageMetadata.name}@, so the version cannot be set. Put ${packageMetadata.name}@<version> in mcpServers.crucible.args.`);
serverArgs[packageArgIndex] = `${packageMetadata.name}@${packageMetadata.version}`;
await writeJson(pluginManifestPath, pluginManifest);

const installPage = await readFile(installPagePath, 'utf8');
const pinnedPackage = new RegExp(`${packageMetadata.name.replace('/', '\\/')}@\\d+\\.\\d+\\.\\d+`, 'g');
await writeFile(installPagePath, installPage.replace(pinnedPackage, `${packageMetadata.name}@${packageMetadata.version}`));

console.log(`Claude Code plugin and Install page set to ${packageMetadata.version}.`);
