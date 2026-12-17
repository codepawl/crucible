// Pure runtime-agnostic scene pack compiler shared by Node and browser callers.
// Keeps zero node:fs or node:path imports; Node disk packing stays in src/scene-pack.js.
import { createAgentScene, loadAllAgentSceneModules } from './agent-scene.js';
import { graphImageAssets } from './material-graph.js';
import { fitAgentShadow, resolveAgentShadow } from './agent-look.js';
import { agentSceneModulesNeeded } from './agent-scene-modules.js';
import { BUNDLED_ENVIRONMENT_NAMES, catalogEnvironmentSource } from './look-catalog.js';
import { encodePack } from './scene-pack-format.js';
import { encodePackOrRefuse } from './studio-pack-refusal.js';
import { filterRenderableParts } from './export-render-filter.js';
import { PACK_MAX_IMAGE_TEXELS, checkImageBudget, countImageTexels } from './scene-pack-limits.js';
import { PACK_PATTERN_RESOLUTIONS, packedMaterial, recipeWithPatternResolution } from './scene-pack-patterns.js';
import { packedSkyOf } from './scene-pack-sky.js';
import { PACK_SHADER_MODULES, PACK_UNSUPPORTED_MODULES } from './scene-pack-shaders.js';

export const PACK_FILE_NAME = 'scene.pack';
export const PACK_RUNTIME_FILE_NAME = 'crucible-scene.js';
export const PACK_POSTER_EXTENSIONS = Object.freeze(['.webp', '.png', '.jpg', '.jpeg']);
export { PACK_MAX_IMAGE_TEXELS, checkImageBudget, countImageTexels };
const RECIPE_FORMAT = 'crucible.scene';
// The material fields that name an image of the asset catalog.
const MATERIAL_IMAGE_FIELDS = Object.freeze(['colorMap', 'normalMap', 'roughnessMap', 'metallicMap', 'occlusionMap', 'heightMap']);
// Lightmap texels one pack may carry: 262,144 is 1 MB of raw RGBA bytes. A recipe build may trace up to 1,000,000 texels,
// but a page downloads every texel, so a pack holds a quarter of that.
export const PACK_MAX_LIGHTMAP_TEXELS = 262_144;
// The bake writes bounced light into the emissive slot (parts with their own emission use the light map slot) and sky visibility into the occlusion slot.
const LIGHTMAP_SLOTS = Object.freeze(['emissiveMap', 'lightMap', 'occlusionMap']);
// Sections of a recipe that move or simulate. Slice 1 of #2178 packs the scene at time zero only.
const UNSUPPORTED_SECTIONS = Object.freeze(['motion', 'timeline', 'physics', 'cloth', 'particles', 'game', 'postPasses', 'armatures']);

function refuse(message) {
  throw new TypeError(message);
}

/** The checks that need no compile: they name the recipe field and what to pass instead. */
export function validatePackRecipe(recipe) {
  if (recipe === null || typeof recipe !== 'object' || Array.isArray(recipe)) {
    refuse('recipe: got something that is not an object; pass a .cru scene (or .json recipe) written for format crucible.scene.');
  }
  if (recipe.format !== RECIPE_FORMAT) {
    refuse(`recipe.format: got ${JSON.stringify(recipe.format)}; expected "${RECIPE_FORMAT}". Pass a scene recipe, not a glTF or a pack.`);
  }
  for (const section of UNSUPPORTED_SECTIONS) {
    if (recipe[section] !== undefined) {
      refuse(`recipe.${section}: crucible pack writes a still scene for now; remove "${section}" from the recipe (animated packs are planned in #2178).`);
    }
  }
  const needed = agentSceneModulesNeeded(recipe);
  for (const name of needed) {
    if (Object.hasOwn(PACK_UNSUPPORTED_MODULES, name)) {
      refuse(`recipe: it uses ${PACK_UNSUPPORTED_MODULES[name]}, which crucible pack does not carry yet; remove it from the recipe (planned in #2178).`);
    }
  }
  const environment = recipe.environment ?? {};
  if (environment.sky) {
    refuse('recipe.environment.sky: crucible pack lights a scene with a lighting setup or an HDRI sky image for now; remove "sky" and set environment.setup (daylight, studio and the other names scene_capabilities lists) or environment.hdri.');
  }
  if (environment.reflectionHdri) {
    refuse('recipe.environment.reflectionHdri: crucible pack carries one sky image, so it cannot give reflections a sky of their own; remove "reflectionHdri", or set "hdri" to the sky you want lit and reflected.');
  }
}

/** The texels of every baked light texture on the parts. */
export function countLightmapTexels(parts) {
  let texels = 0;
  for (const part of parts) {
    for (const slot of LIGHTMAP_SLOTS) {
      const image = part.material?.[slot]?.image;
      if (image) texels += image.width * image.height;
    }
  }
  return texels;
}

export function checkLightmapBudget(recipe, parts, maxLightmapTexels = PACK_MAX_LIGHTMAP_TEXELS) {
  const texels = countLightmapTexels(parts);
  if (texels <= maxLightmapTexels) return;
  const density = recipe.bake?.texelsPerUnit ?? recipe.bake?.preset ?? 'standard';
  refuse(`recipe.bake.texelsPerUnit: the bake wrote ${texels} lightmap texels, over the ${maxLightmapTexels} one pack carries (the page downloads every texel). Lower bake.texelsPerUnit (now ${density}; 1 to 12), set bake.preset to "draft", or bake fewer and smaller parts.`);
}

export function isSkyRegistered(reference) {
  try {
    catalogEnvironmentSource(reference);
    return true;
  } catch {
    return false;
  }
}

async function ensureEnvironmentSky(recipe, registerSky) {
  const reference = recipe.environment?.hdri;
  if (typeof reference !== 'string' || isSkyRegistered(reference)) return;
  if (typeof registerSky === 'function') {
    await registerSky(reference);
    if (isSkyRegistered(reference)) return;
  }
  if (!BUNDLED_ENVIRONMENT_NAMES.includes(reference)) {
    refuse(`recipe.environment.hdri: crucible pack reads only the bundled skies (${BUNDLED_ENVIRONMENT_NAMES.join(', ')}); the catalog file ${reference.slice(0, 16)} is not available to the command line. Use a bundled name, or export the web pack from Studio, which has the catalog.`);
  }
  refuse(`recipe.environment.hdri: bundled sky "${reference}" is not loaded; pass registerSky or call registerCatalogEnvironment("${reference}", ...) before packing.`);
}

function requireCatalogImages(recipe, catalogImages) {
  if (catalogImages) return;
  for (const material of recipe.materials ?? []) {
    const field = MATERIAL_IMAGE_FIELDS.find(name => material[name] !== undefined);
    if (field) {
      refuse(`recipe.materials["${material.id}"].${field}: crucible pack cannot read the asset catalog that holds this image. Export the web pack from Studio, which has the catalog, or remove the ${field}.`);
    }
    if (material.pattern?.graph && graphImageAssets(material.pattern.graph).length > 0) {
      refuse(`recipe.materials["${material.id}"].pattern.graph: an image node reads the asset catalog, which crucible pack cannot read here. Export the web pack from Studio, which has the catalog, or remove the image node.`);
    }
  }
}

// A pattern bakes at its recipe resolution up to 512; when the textures then pass the pack budget the patterns are baked at
// 256 before the budget check refuses the recipe.
function buildSceneWithinImageBudget(recipe, catalogImages, assets, maxImageTexels) {
  const options = catalogImages || assets
    ? { ...(assets ? { assets } : {}), ...(catalogImages ? { sequenceFrames: catalogImages } : {}) }
    : undefined;
  let scene = null;
  for (const resolution of PACK_PATTERN_RESOLUTIONS) {
    scene = createAgentScene(recipeWithPatternResolution(recipe, resolution), {}, options);
    if (countImageTexels(scene.parts).texels <= maxImageTexels) break;
  }
  return scene;
}

/**
 * Compiles a recipe to the bytes of a `.pack` file: its parts, camera, lighting and effects, ready for the runtime.
 * A recipe `bake` runs here and its lightmaps travel in the pack as bytes: the page never traces.
 * `catalogImages` is a Map of catalog image IDs to decoded { width, height, data }, for a host that has an asset catalog.
 * `assets` is a Map of placed catalog asset IDs to decoded glTF assets, for a host that has an asset catalog.
 * `registerSky` is an optional `(reference) => Promise<void> | void` hook for loading bundled skies without `node:fs`.
 */
export async function compileRecipeToPack(recipe, { maxLightmapTexels = PACK_MAX_LIGHTMAP_TEXELS, maxImageTexels = PACK_MAX_IMAGE_TEXELS, catalogImages = null, assets = null, registerSky = null } = {}) {
  validatePackRecipe(recipe);
  requireCatalogImages(recipe, catalogImages);
  await ensureEnvironmentSky(recipe, registerSky);
  await loadAllAgentSceneModules();
  const scene = buildSceneWithinImageBudget(recipe, catalogImages, assets, maxImageTexels);
  const exportableParts = filterRenderableParts(scene.parts, 'Web Pack');
  const environment = scene.environment;
  if (recipe.bake) checkLightmapBudget(recipe, exportableParts, maxLightmapTexels);
  checkImageBudget(exportableParts, maxImageTexels);
  return encodePackOrRefuse(encodePack, {
    shaderModules: agentSceneModulesNeeded(recipe).filter(name => Object.hasOwn(PACK_SHADER_MODULES, name)),
    camera: scene.camera,
    environment,
    environmentMap: packedSkyOf(environment),
    effects: scene.effects,
    shadowBounds: resolveAgentShadow(fitAgentShadow(scene.shadow, exportableParts), environment.lightDirection),
    parts: exportableParts.map(part => ({ name: part.name, geometry: part.geometry, material: packedMaterial(part.material), matrix: part.matrix })),
  });
}

export function indexHtml({ title, posterName }) {
  const posterAttribute = posterName ? ` poster="./${posterName}"` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>html,body{margin:0;height:100%;background:#111}crucible-scene{display:block;width:100%;height:100%}</style>
<script type="module" src="./${PACK_RUNTIME_FILE_NAME}"></script>
</head>
<body>
<crucible-scene src="./${PACK_FILE_NAME}"${posterAttribute}></crucible-scene>
</body>
</html>
`;
}
