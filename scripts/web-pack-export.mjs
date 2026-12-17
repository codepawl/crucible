// Writes a runtime-only <crucible-scene> web bundle in <jobs>/exports/web-<uuid>/ (matching `crucible pack`).
// Keeps zero imports of src/agent-scene.js so the MCP server bundle stays free of scene compiler code.
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const WEB_EXPORT_LIMITS = Object.freeze({ maxEngineBytes: 12 * 1024 * 1024, maxEngineFiles: 400, maxTitleLength: 64 });

export const PACK_FILE_NAME = 'scene.pack';
export const PACK_RUNTIME_FILE_NAME = 'crucible-scene.js';
export const MAX_PACK_BYTES = 32 * 1024 * 1024;

const RELATIVE_IMPORT = /(?:\bfrom\s*|(?:^|[;}\n])\s*import\s*|\bimport\s*\(\s*)["'](\.\/[A-Za-z0-9_.-]+\.js)["']/g;
const ALLOWED_POSTER_EXTENSIONS = Object.freeze(['.webp', '.png', '.jpg', '.jpeg']);

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
}

function pageTitle(title) {
  const clean = String(title ?? 'Crucible scene').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, WEB_EXPORT_LIMITS.maxTitleLength);
  return escapeHtml(clean || 'Crucible scene');
}

/** Walks every JS module `build/crucible-scene.js` imports relative to `buildDirectory`. */
export async function packRuntimeModuleNames(buildDirectory) {
  const found = new Set();
  const pending = [PACK_RUNTIME_FILE_NAME];
  while (pending.length > 0) {
    const name = pending.pop();
    if (found.has(name)) continue;
    let source;
    try {
      source = await readFile(join(buildDirectory, name), 'utf8');
    } catch {
      if (name !== PACK_RUNTIME_FILE_NAME) continue;
      throw new Error(`The packed web export needs the built runtime, and ${PACK_RUNTIME_FILE_NAME} is missing from ${buildDirectory}. Run npm run build:lib, or install the published package.`);
    }
    found.add(name);
    if (found.size > WEB_EXPORT_LIMITS.maxEngineFiles) {
      throw new RangeError(`The packed runtime has more than ${WEB_EXPORT_LIMITS.maxEngineFiles} modules, which is not expected. Rebuild the package.`);
    }
    for (const match of source.matchAll(RELATIVE_IMPORT)) {
      pending.push(match[1].slice(2));
    }
  }
  return [...found].sort();
}

/** Static HTML page hosting the `<crucible-scene>` element with an optional poster. */
export function packIndexHtml({ title, posterName } = {}) {
  const posterAttribute = posterName ? ` poster="./${posterName}"` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${pageTitle(title)}</title>
<style>html,body{margin:0;height:100%;background:#111}crucible-scene{display:block;width:100%;height:100%}</style>
<script type="module" src="./${PACK_RUNTIME_FILE_NAME}"></script>
</head>
<body>
<crucible-scene src="./${PACK_FILE_NAME}"${posterAttribute}></crucible-scene>
</body>
</html>
`;
}

/** Writes `scene.pack`, `crucible-scene.js` + chunks, optional poster, and `index.html` into `outputDirectory`. */
export async function writePackWebBuild({
  packBytes,
  buildDirectory,
  outputDirectory,
  title,
  posterBytes = null,
  posterExtension = '.webp',
}) {
  const packBuffer = Buffer.isBuffer(packBytes) ? packBytes : Buffer.from(packBytes);
  if (packBuffer.byteLength === 0) {
    throw new RangeError('Packed scene is empty; compile a valid scene recipe before exporting.');
  }
  if (packBuffer.byteLength > MAX_PACK_BYTES) {
    throw new RangeError(`scene.pack is ${packBuffer.byteLength} bytes, above the ${MAX_PACK_BYTES} byte limit. Simplify the scene or lower texture resolution.`);
  }
  const names = await packRuntimeModuleNames(buildDirectory);
  let runtimeBytes = 0;
  for (const name of names) {
    runtimeBytes += (await stat(join(buildDirectory, name))).size;
  }
  if (runtimeBytes > WEB_EXPORT_LIMITS.maxEngineBytes) {
    throw new RangeError(`The packed runtime is ${runtimeBytes} bytes, above the ${WEB_EXPORT_LIMITS.maxEngineBytes} byte limit. Rebuild the package.`);
  }
  let posterName = null;
  let posterBuffer = null;
  if (posterBytes !== null && posterBytes !== undefined) {
    if (!ALLOWED_POSTER_EXTENSIONS.includes(posterExtension)) {
      throw new RangeError(`posterExtension ${JSON.stringify(posterExtension)} must be one of ${ALLOWED_POSTER_EXTENSIONS.join(', ')}.`);
    }
    posterBuffer = Buffer.isBuffer(posterBytes) ? posterBytes : Buffer.from(posterBytes);
    posterName = `poster${posterExtension}`;
  }
  await mkdir(outputDirectory, { recursive: true });
  const writtenFiles = [];
  await writeFile(join(outputDirectory, PACK_FILE_NAME), packBuffer);
  writtenFiles.push(PACK_FILE_NAME);
  for (const name of names) {
    await copyFile(join(buildDirectory, name), join(outputDirectory, name));
    writtenFiles.push(name);
  }
  if (posterName && posterBuffer) {
    await writeFile(join(outputDirectory, posterName), posterBuffer);
    writtenFiles.push(posterName);
  }
  const html = packIndexHtml({ title, posterName });
  await writeFile(join(outputDirectory, 'index.html'), html);
  writtenFiles.push('index.html');
  const totalBytes = packBuffer.byteLength + runtimeBytes + (posterBuffer?.byteLength ?? 0) + Buffer.byteLength(html);
  return {
    directory: outputDirectory,
    files: writtenFiles.length,
    writtenFiles,
    runtimeModules: names.length,
    packBytes: packBuffer.byteLength,
    bytes: totalBytes,
    ...(posterName ? { poster: posterName } : {}),
  };
}
