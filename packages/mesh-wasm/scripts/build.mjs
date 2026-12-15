import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const packageDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = resolve(packageDirectory, '..', '..');
const indexEntryFile = resolve(packageDirectory, 'src', 'index.mjs');
const indexOutputFile = resolve(packageDirectory, 'dist', 'index.mjs');
const workerEntryFile = resolve(packageDirectory, 'src', 'worker-entry.mjs');
const workerOutputFile = resolve(packageDirectory, 'dist', 'worker-entry.js');
const wasmDirectory = resolve(packageDirectory, 'wasm');
const packagedWasmFile = resolve(wasmDirectory, 'crucible_mesh_kernel_wasm.wasm');
const targetWasmFile = resolve(
  repositoryRoot,
  'tools',
  'mesh-kernel-rs',
  'target',
  'wasm32-unknown-unknown',
  'release',
  'crucible_mesh_kernel_wasm.wasm',
);
const rustBuildScript = resolve(repositoryRoot, 'scripts', 'build-mesh-kernel-rs.mjs');

function hasCargoAndWasmTarget() {
  const cargoName = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const cargoHome = join(homedir(), '.cargo', 'bin', cargoName);
  const cargoExecutable = existsSync(cargoHome) ? cargoHome : 'cargo';
  const cargoProbe = spawnSync(cargoExecutable, ['--version'], { stdio: 'ignore', windowsHide: true });
  if (cargoProbe.error || cargoProbe.status !== 0) {
    return false;
  }
  const rustupName = process.platform === 'win32' ? 'rustup.exe' : 'rustup';
  const rustupHome = join(homedir(), '.cargo', 'bin', rustupName);
  const rustupExecutable = existsSync(rustupHome) ? rustupHome : 'rustup';
  const targetProbe = spawnSync(rustupExecutable, ['target', 'list', '--installed'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return !targetProbe.error && targetProbe.status === 0 && targetProbe.stdout.includes('wasm32-unknown-unknown');
}

function validateWasmBinary(filePath) {
  const header = readFileSync(filePath).subarray(0, 4);
  if (header.length < 4 || header[0] !== 0x00 || header[1] !== 0x61 || header[2] !== 0x73 || header[3] !== 0x6d) {
    throw new Error(`Invalid WASM binary magic header at ${filePath}.`);
  }
}

function ensureWasmArtifact(forceRebuild) {
  mkdirSync(wasmDirectory, { recursive: true });
  const missingPackagedWasm = !existsSync(packagedWasmFile);
  if ((forceRebuild || missingPackagedWasm) && hasCargoAndWasmTarget() && existsSync(rustBuildScript)) {
    const result = spawnSync(
      process.execPath,
      [rustBuildScript, '--wasm-only', '--out', packagedWasmFile],
      { cwd: repositoryRoot, stdio: 'inherit', windowsHide: true },
    );
    if (result.error) {
      throw result.error;
    }
    if (result.status !== 0) {
      process.exit(result.status ?? 1);
    }
  } else if (missingPackagedWasm && existsSync(targetWasmFile)) {
    copyFileSync(targetWasmFile, packagedWasmFile);
  }

  if (existsSync(packagedWasmFile)) {
    validateWasmBinary(packagedWasmFile);
    console.log(`Validated ${packagedWasmFile} (${statSync(packagedWasmFile).size} bytes)`);
  } else {
    console.warn(`Warning: ${packagedWasmFile} is absent and Rust wasm32 target is unavailable.`);
  }
}

const forceRebuild = process.argv.includes('--rebuild');
ensureWasmArtifact(forceRebuild);
mkdirSync(dirname(indexOutputFile), { recursive: true });

const commonBuildOptions = {
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: ['es2022', 'node20'],
  mainFields: ['module', 'main'],
  minify: false,
  banner: {
    js: '/*! @codepawlhq/crucible-mesh-wasm, MIT License, Copyright (c) 2026 CodePawl. */',
  },
};

await build({
  ...commonBuildOptions,
  entryPoints: [indexEntryFile],
  outfile: indexOutputFile,
});

await build({
  ...commonBuildOptions,
  entryPoints: [workerEntryFile],
  outfile: workerOutputFile,
});

console.log(`Built ${indexOutputFile}`);
console.log(`Built ${workerOutputFile}`);
