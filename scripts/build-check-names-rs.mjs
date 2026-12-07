// Builds the optional zero-dependency Rust binary for `scripts/check-names.mjs`.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifestPath = resolve(root, 'tools', 'check-names-rs', 'Cargo.toml');
const binaryName = process.platform === 'win32' ? 'crucible-check-names.exe' : 'crucible-check-names';
const binaryPath = resolve(root, 'tools', 'check-names-rs', 'target', 'release', binaryName);

function resolveCargoExecutable() {
  const probe = spawnSync('cargo', ['--version'], { stdio: 'ignore', windowsHide: true });
  if (!probe.error && probe.status === 0) {
    return 'cargo';
  }
  const cargoFileName = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const homeCargo = join(homedir(), '.cargo', 'bin', cargoFileName);
  if (existsSync(homeCargo)) {
    return homeCargo;
  }
  throw new Error('Cargo was not found on PATH or in ~/.cargo/bin. Install Rust to build crucible-check-names.');
}

const cargoExecutable = resolveCargoExecutable();
const result = spawnSync(cargoExecutable, ['build', '--release', '--manifest-path', manifestPath], {
  cwd: root,
  stdio: 'inherit',
  windowsHide: true,
});
if (result.error) {
  throw result.error;
}
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}
if (!existsSync(binaryPath)) {
  throw new Error(`Expected release binary at ${binaryPath}, but it was not produced.`);
}
console.log(`Built ${binaryPath}`);
