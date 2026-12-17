// Compiles a recipe (format crucible.scene) in Node into a runtime-only web bundle (docs/pack.md).
// The compiler stays here; the page loads src/crucible-scene.js, which reads the result without any agent-scene code.
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { parseRadianceHdr } from './hdri.js';
import { BUNDLED_ENVIRONMENT_NAMES, registerCatalogEnvironment } from './look-catalog.js';
import {
  PACK_FILE_NAME,
  PACK_MAX_IMAGE_TEXELS,
  PACK_MAX_LIGHTMAP_TEXELS,
  PACK_POSTER_EXTENSIONS,
  PACK_RUNTIME_FILE_NAME,
  compileRecipeToPack as compileRecipeToPackCore,
  countLightmapTexels,
  indexHtml,
  validatePackRecipe,
} from './scene-pack-core.js';

export {
  PACK_FILE_NAME,
  PACK_MAX_IMAGE_TEXELS,
  PACK_MAX_LIGHTMAP_TEXELS,
  PACK_POSTER_EXTENSIONS,
  PACK_RUNTIME_FILE_NAME,
  countLightmapTexels,
  indexHtml,
  validatePackRecipe,
};

const BUNDLED_SKY_FOLDER = new URL('../assets/looks/', import.meta.url);

function refuse(message) {
  throw new TypeError(message);
}

// The command line reads bundled skies from assets/looks when not already registered.
function registerBundledSky(reference) {
  if (!BUNDLED_ENVIRONMENT_NAMES.includes(reference)) return;
  registerCatalogEnvironment(reference, parseRadianceHdr(readFileSync(new URL(`${reference}.hdr`, BUNDLED_SKY_FOLDER))));
}

/**
 * Compiles a recipe to the bytes of a `.pack` file: its parts, camera, lighting and effects, ready for the runtime.
 * A recipe `bake` runs here, in Node, and its lightmaps travel in the pack as bytes: the page never traces.
 * `catalogImages` is a Map of catalog image IDs to decoded { width, height, data }, for a host that has an asset catalog.
 */
export async function compileRecipeToPack(recipe, options = {}) {
  return compileRecipeToPackCore(recipe, { registerSky: registerBundledSky, ...options });
}

function requireFile(path, flag, what) {
  if (!path) refuse(`${flag}: pass the path of ${what}.`);
  if (!existsSync(path) || !statSync(path).isFile()) refuse(`${flag}: ${path} is not a file; pass the path of ${what}.`);
}

// A `from "./x.js"`, a bare `import "./x.js"` at the start of a statement or an `import("./x.js")`. An error message that
// only mentions an import ("add import './x.js'") does not count.
const RELATIVE_IMPORT = /(?:\bfrom\s*|(?:^|[;}\n])\s*import\s*|\bimport\s*\(\s*)["'](\.\/[^"']+\.js)["']/g;

// Pages that import the runtime also need the chunks it imports, so the whole relative import tree is copied beside it.
function runtimeFilesOf(entryPath) {
  const found = new Set();
  const pending = [entryPath];
  while (pending.length > 0) {
    const path = pending.pop();
    if (found.has(path)) continue;
    found.add(path);
    const source = readFileSync(path, 'utf8');
    for (const match of source.matchAll(RELATIVE_IMPORT)) {
      pending.push(join(dirname(path), match[1]));
    }
  }
  return [...found];
}

/** The built runtime of this package, build/crucible-scene.js, or the file `--runtime` names. */
export function findRuntimeEntry(runtimePath, packageRoot) {
  if (runtimePath) {
    requireFile(runtimePath, '--runtime', 'a built crucible-scene.js');
    return resolve(runtimePath);
  }
  const built = join(packageRoot, 'build', PACK_RUNTIME_FILE_NAME);
  if (!existsSync(built)) refuse(`--runtime: ${built} does not exist; run npm run build, or pass --runtime <path to a built crucible-scene.js>.`);
  return built;
}

function readRecipe(recipePath) {
  requireFile(recipePath, '<scene.cru>', 'the scene to pack, such as scene.cru');
  try {
    return JSON.parse(readFileSync(recipePath, 'utf8'));
  } catch (error) {
    return refuse(`<scene.cru>: ${recipePath} is not valid JSON (${error.message}); pass a .cru or .json scene file.`);
  }
}

function checkPosterFile(posterPath) {
  requireFile(posterPath, '--poster', 'a WebP, PNG or JPEG picture of the scene');
  if (!PACK_POSTER_EXTENSIONS.includes(extname(posterPath).toLowerCase())) {
    refuse(`--poster: ${posterPath} is not ${PACK_POSTER_EXTENSIONS.join(', ')}; pass a WebP, PNG or JPEG picture.`);
  }
}

/** Reads scene.cru (or .json), writes <outDir>/scene.pack, the runtime, an optional poster and index.html. Returns what it wrote. */
export async function packRecipeFile({ recipePath, outDir, posterPath, runtimePath, packageRoot }) {
  const recipe = readRecipe(recipePath);
  if (!outDir) refuse('--out: pass the folder to write the web bundle into, such as --out dist/scene.');
  if (posterPath) checkPosterFile(posterPath);
  const runtimeEntry = findRuntimeEntry(runtimePath, packageRoot);
  const packBytes = await compileRecipeToPack(recipe);
  mkdirSync(outDir, { recursive: true });
  const files = [];
  writeFileSync(join(outDir, PACK_FILE_NAME), packBytes);
  files.push(PACK_FILE_NAME);
  for (const file of runtimeFilesOf(runtimeEntry)) {
    // The entry is always written as crucible-scene.js; its chunks keep their own names.
    const name = file === runtimeEntry ? PACK_RUNTIME_FILE_NAME : basename(file);
    copyFileSync(file, join(outDir, name));
    files.push(name);
  }
  const posterName = posterPath ? `poster${extname(posterPath).toLowerCase()}` : null;
  if (posterName) {
    copyFileSync(posterPath, join(outDir, posterName));
    files.push(posterName);
  }
  writeFileSync(join(outDir, 'index.html'), indexHtml({ title: basename(recipePath, extname(recipePath)), posterName }));
  files.push('index.html');
  return { outDir, files, packBytes: packBytes.length };
}
