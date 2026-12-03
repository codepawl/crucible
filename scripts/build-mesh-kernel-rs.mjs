// Builds the optional zero-dependency Rust mesh kernel binary and WASM module (`tools/mesh-kernel-rs`).
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifestPath = resolve(root, 'tools', 'mesh-kernel-rs', 'Cargo.toml');
const wasmManifestPath = resolve(root, 'tools', 'mesh-kernel-rs', 'wasm', 'Cargo.toml');
const binaryName = process.platform === 'win32' ? 'crucible-mesh-kernel.exe' : 'crucible-mesh-kernel';
const binaryPath = resolve(root, 'tools', 'mesh-kernel-rs', 'target', 'release', binaryName);
const wasmPath = resolve(root, 'tools', 'mesh-kernel-rs', 'target', 'wasm32-unknown-unknown', 'release', 'crucible_mesh_kernel_wasm.wasm');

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
  throw new Error('Cargo was not found on PATH or in ~/.cargo/bin. Install Rust to build crucible-mesh-kernel.');
}

function hasWasmTarget() {
  const rustupName = process.platform === 'win32' ? 'rustup.exe' : 'rustup';
  const rustupHome = join(homedir(), '.cargo', 'bin', rustupName);
  const executable = existsSync(rustupHome) ? rustupHome : 'rustup';
  const probe = spawnSync(executable, ['target', 'list', '--installed'], { encoding: 'utf8', windowsHide: true });
  return !probe.error && probe.status === 0 && probe.stdout.includes('wasm32-unknown-unknown');
}

const cargoExecutable = resolveCargoExecutable();
const nativeResult = spawnSync(cargoExecutable, ['build', '--release', '--manifest-path', manifestPath], {
  cwd: root,
  stdio: 'inherit',
  windowsHide: true,
});
if (nativeResult.error) throw nativeResult.error;
if (nativeResult.status !== 0) process.exit(nativeResult.status ?? 1);
if (!existsSync(binaryPath)) {
  throw new Error(`Expected release binary at ${binaryPath}, but it was not produced.`);
}
console.log(`Built ${binaryPath} (${statSync(binaryPath).size} bytes)`);

const requireWasm = process.argv.includes('--wasm');
if (requireWasm || hasWasmTarget()) {
  const wasmResult = spawnSync(
    cargoExecutable,
    ['build', '--release', '--target', 'wasm32-unknown-unknown', '--manifest-path', wasmManifestPath],
    { cwd: root, stdio: 'inherit', windowsHide: true },
  );
  if (wasmResult.error) throw wasmResult.error;
  if (wasmResult.status !== 0) process.exit(wasmResult.status ?? 1);
  if (!existsSync(wasmPath)) {
    throw new Error(`Expected WASM module at ${wasmPath}, but it was not produced.`);
  }
  console.log(`Built ${wasmPath} (${statSync(wasmPath).size} bytes)`);
} else {
  console.log('Skipped WASM build: rustup wasm32-unknown-unknown target is not installed.');
}
