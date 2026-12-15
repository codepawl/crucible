// Builds the optional zero-dependency Rust mesh kernel binary and WASM module (`tools/mesh-kernel-rs`).
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifestPath = resolve(root, 'tools', 'mesh-kernel-rs', 'Cargo.toml');
const wasmManifestPath = resolve(root, 'tools', 'mesh-kernel-rs', 'wasm', 'Cargo.toml');
const binaryName = process.platform === 'win32' ? 'crucible-mesh-kernel.exe' : 'crucible-mesh-kernel';
const binaryPath = resolve(root, 'tools', 'mesh-kernel-rs', 'target', 'release', binaryName);
const wasmPath = resolve(root, 'tools', 'mesh-kernel-rs', 'target', 'wasm32-unknown-unknown', 'release', 'crucible_mesh_kernel_wasm.wasm');

function parseOutPath(argumentsList) {
  const outFlagIndex = argumentsList.indexOf('--out');
  if (outFlagIndex >= 0 && outFlagIndex + 1 < argumentsList.length) {
    return resolve(root, argumentsList[outFlagIndex + 1]);
  }
  const equalsFlag = argumentsList.find(argument => argument.startsWith('--out='));
  if (equalsFlag) {
    return resolve(root, equalsFlag.slice('--out='.length));
  }
  return null;
}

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

function hasWasmOpt() {
  const probe = spawnSync('wasm-opt', ['--version'], { stdio: 'ignore', windowsHide: true });
  return !probe.error && probe.status === 0;
}

const argumentsList = process.argv.slice(2);
const requireWasm = argumentsList.includes('--wasm');
const disableSimd = argumentsList.includes('--no-simd');
const disableWasmOpt = argumentsList.includes('--no-wasm-opt');
const wasmOnly = argumentsList.includes('--wasm-only');
const outputCopyPath = parseOutPath(argumentsList);

const cargoExecutable = resolveCargoExecutable();
if (!wasmOnly) {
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
}

if (requireWasm || hasWasmTarget()) {
  const wasmEnv = { ...process.env };
  if (!disableSimd) {
    const existingFlags = wasmEnv.CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS ?? '';
    const simdFlags = '-C target-feature=+simd128 -C opt-level=3';
    wasmEnv.CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS = existingFlags
      ? `${existingFlags} ${simdFlags}`
      : simdFlags;
  }
  const wasmResult = spawnSync(
    cargoExecutable,
    ['build', '--release', '--target', 'wasm32-unknown-unknown', '--manifest-path', wasmManifestPath],
    { cwd: root, env: wasmEnv, stdio: 'inherit', windowsHide: true },
  );
  if (wasmResult.error) throw wasmResult.error;
  if (wasmResult.status !== 0) process.exit(wasmResult.status ?? 1);
  if (!existsSync(wasmPath)) {
    throw new Error(`Expected WASM module at ${wasmPath}, but it was not produced.`);
  }
  if (!disableWasmOpt && hasWasmOpt()) {
    const optFlags = disableSimd ? ['-O3', wasmPath, '-o', wasmPath] : ['-O3', '--enable-simd', wasmPath, '-o', wasmPath];
    const optResult = spawnSync('wasm-opt', optFlags, { cwd: root, stdio: 'inherit', windowsHide: true });
    if (optResult.error) throw optResult.error;
    if (optResult.status !== 0) process.exit(optResult.status ?? 1);
  }
  console.log(`Built ${wasmPath} (${statSync(wasmPath).size} bytes${disableSimd ? ', scalar' : ', simd128'})`);
  if (outputCopyPath) {
    mkdirSync(dirname(outputCopyPath), { recursive: true });
    copyFileSync(wasmPath, outputCopyPath);
    console.log(`Copied ${outputCopyPath} (${statSync(outputCopyPath).size} bytes)`);
  }
} else {
  console.log('Skipped WASM build: rustup wasm32-unknown-unknown target is not installed.');
}
