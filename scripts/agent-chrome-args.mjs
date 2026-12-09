import { existsSync } from 'node:fs';

export const CHROME_ARGS_VARIABLE = 'CRUCIBLE_CHROME_ARGS';
export const MAXIMUM_EXTRA_CHROME_FLAGS = 16;
export const MAXIMUM_CHROME_FLAG_LENGTH = 200;
export const NVIDIA_EGL_LIBRARY = 'libEGL_nvidia.so.0';
export const NVIDIA_LIBRARY_FOLDERS = [
  '/usr/lib64-nvidia',
  '/usr/local/nvidia/lib64',
  '/usr/lib/x86_64-linux-gnu',
  '/usr/lib64',
  '/usr/lib/aarch64-linux-gnu',
];

const BASE_ARGS = ['--enable-webgl', '--ignore-gpu-blocklist', '--disable-renderer-backgrounding', '--disable-audio-output'];
const SOFTWARE_ARGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const NVIDIA_EGL_ARGS = ['--use-angle=gl-egl', '--use-gl=angle'];

export function hasNvidiaEglLibrary(fileExists = existsSync) {
  return NVIDIA_LIBRARY_FOLDERS.some(folder => fileExists(`${folder}/${NVIDIA_EGL_LIBRARY}`));
}

// A headless Linux machine has no display for Chrome's default GL path, so Chrome falls back to software; EGL reaches the NVIDIA driver without one.
export function wantsNvidiaEgl({ backend, platform, env, fileExists }) {
  if (backend !== 'gpu' || platform !== 'linux') return false;
  if (env.DISPLAY || env.WAYLAND_DISPLAY) return false;
  return hasNvidiaEglLibrary(fileExists);
}

export function parseExtraChromeFlags(text) {
  const flags = String(text ?? '').split(/\s+/).filter(Boolean);
  if (flags.length > MAXIMUM_EXTRA_CHROME_FLAGS) {
    throw new Error(`${CHROME_ARGS_VARIABLE} holds ${flags.length} flags; pass at most ${MAXIMUM_EXTRA_CHROME_FLAGS}, separated by spaces.`);
  }
  for (const flag of flags) {
    if (!flag.startsWith('--')) {
      throw new Error(`${CHROME_ARGS_VARIABLE} flag "${flag.slice(0, 40)}" does not start with "--"; pass Chrome flags such as --use-gl=angle.`);
    }
    if (flag.length > MAXIMUM_CHROME_FLAG_LENGTH) {
      throw new Error(`${CHROME_ARGS_VARIABLE} has a flag of ${flag.length} characters; keep each flag to ${MAXIMUM_CHROME_FLAG_LENGTH} or fewer.`);
    }
  }
  return flags;
}

export function jobBrowserArguments({ backend, platform = process.platform, env = process.env, fileExists = existsSync } = {}) {
  const args = [...BASE_ARGS];
  if (backend === 'cpu') args.push(...SOFTWARE_ARGS);
  if (wantsNvidiaEgl({ backend, platform, env, fileExists })) args.push(...NVIDIA_EGL_ARGS);
  args.push(...parseExtraChromeFlags(env[CHROME_ARGS_VARIABLE]));
  return args;
}
