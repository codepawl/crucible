// Code that most recipes never run loads on demand, so the agent scene entry stays small. A recipe that uses mesh
// editing, procedural modeling, motion, material patterns, terrain, light linking, cascaded shadows or the anisotropy and iridescence layers needs its module loaded before createAgentScene runs:
// call `await loadAgentSceneModules(recipe)` (or `loadAllAgentSceneModules()` in a host that does not mind the
// size). createAgentScene is still synchronous; when a needed module is missing it says which call to make.

const MODULE_LOADERS = {
  sceneV2: () => import('./agent-scene-v2.js'),
  mesh: () => import('./agent-mesh-engine.js'),
  modeling: () => import('./modeling.js'),
  toCurve: () => import('./mesh-to-curve-sweep.js'),
  text: () => import('./text-geometry.js'),
  motion: () => import('./agent-motion.js'),
  motionBake: () => import('./agent-motion-bake.js'),
  motionTrackRemoval: () => import('./motion-track-removal.js'),
  springs: () => import('./spring-bones.js'),
  face: () => import('./face-animation.js'),
  settle: () => import('./agent-settle.js'),
  applyTransform: () => import('./agent-apply-transform.js'),
  operators: () => import('./agent-operators.js'),
  bakeSimKeys: () => import('./agent-bake-sim-keys.js'),
  bakeSculpt: () => import('./agent-bake-sculpt.js'),
  exportVariants: () => import('./export-scene-variants.js'),
  locks: () => import('./agent-locks.js'),
  physics: () => import('./agent-physics.js'),
  meshParts: () => import('./agent-mesh-parts.js'),
  particles: () => import('./agent-particles.js'),
  textPanel: () => import('./text-panel.js'),
  textBillboard: () => import('./text-billboard.js'),
  bake: () => import('./agent-bake.js'),
  bakeDeferred: () => import('./agent-bake-deferred.js'),
  reflections: () => import('./agent-reflections.js'),
  hiddenTrace: () => import('./agent-hidden-trace.js'),
  waterReflection: () => import('./water-reflection.js'),
  patterns: () => import('./material-patterns.js'),
  materialPresets: () => import('./material-presets.js'),
  assetGraph: () => import('./asset-material-graph.js'),
  relations: () => import('./agent-relations.js'),
  timeline: () => import('./film-timeline.js'),
  layerShaders: () => import('./material-layer-shaders.js'),
  emissionMask: () => import('./emission-mask.js'),
  liquidShader: () => import('./liquid-shader.js'),
  subsurfaceShader: () => import('./subsurface-shader.js'),
  fogShader: () => import('./fog-shader.js'),
  volumeEmissionMask: () => import('./volume-emission-mask.js'),
  retroShader: () => import('./retro-shader.js'),
  glitterShader: () => import('./glitter-shader.js'),
  heightParallaxShader: () => import('./height-parallax-shader.js'),
  detailNormalShader: () => import('./detail-normal-shader.js'),
  surfaceCover: () => import('./surface-cover.js'),
  worldMaterials: () => import('./world-material-shader.js'),
  terrain: () => import('./agent-terrain.js'),
  floorPlan: () => import('./agent-floor-plan.js'),
  measure: () => import('./agent-measure.js'),
  lightLinking: () => import('./light-linking.js'),
  lightParenting: () => import('./light-parenting.js'),
  cascades: () => import('./light-modules.js'),
  assets: () => import('./agent-scene-assets.js'),
  bakeDetail: () => import('./agent-bake-detail.js'),
  vegetation: () => import('./agent-vegetation.js'),
  clutter: () => import('./agent-clutter.js'),
  grass: () => import('./agent-grass.js'),
  lineArt: () => import('./line-art.js'),
  rain: () => import('./rain.js'),
  wetnessPuddles: () => import('./wetness-puddles.js'),
  viewTransform: () => import('./view-transform-shader.js'),
  coplanar: () => import('./coplanar-overlap.js'),
  unsupportedPart: () => import('./unsupported-part.js'),
  physicalSky: () => import('./physical-sky.js'),
  skybox: () => import('./skybox.js'),
  reflectionEnvironment: () => import('./reflection-environment.js'),
  floorSky: () => import('./floor-sky-visibility.js'),
  userPass: () => import('./user-pass.js'),
  pixelGrid: () => import('./pixel-grid.js'),
  collections: () => import('./scene-collections.js'),
  objectMotionBlur: () => import('./object-motion-blur.js'),
  postSteps: () => import('./post-steps.js'),
  materialSnippet: () => import('./material-snippet.js'),
  volumeGrid: () => import('./local-volume-grid.js'),
  volumeRamp: () => import('./local-volume-ramp.js'),
  bloomPyramid: () => import('./bloom-pyramid.js'),
  dualQuaternionSkinning: () => import('./skinning-dual-quaternion-shader.js'),
  proceduralPrimitives: () => import('./procedural-scene-primitives.js'),
};

const loadedModules = {};
const pendingLoads = {};
// Set by loadAllAgentSceneModules: the host runs any recipe and wants every default stage on (the MCP preview).
let hostLoadedEveryModule = false;
let manifoldLoader = null;
let physicsLoader = null;

// The two modules that switch a default stage on for every scene once loaded. Kept apart so createAgentScene can ask for just
// these without carrying the whole marker table.
const DEFAULT_STAGE_MARKERS = {
  // Flush faces are ranked whenever this is loaded (issue #751): the MCP preview registers it, loadAllAgentSceneModules loads it,
  // and so does a recipe that names resolveCoplanar or places an asset, since glTF models nest facades a few millimetres apart.
  // A recipe of plain primitives in a host without it stays free of the 85 KB of flush code, so it needs no on-demand module.
  coplanar: ['"resolveCoplanar"', '"asset":{'],
  // A closed room a sun lights gets the floor sky trace by default. The recipe text can not say whether a room is closed, so a recipe that names its sun loads it and the module skips an open scene.
  floorSky: ['"keyColor"', '"keyIntensity"'],
};

// Each test errs on the side of loading: a false positive costs a chunk, a false negative a clear error.
const MODULE_MARKERS = {
  mesh: ['"type":"mesh"', '"type":"csg"', '"type":"array"', '"instances"', '"separate-faces"', '"join-meshes"', '"apply-transform"', '"set-origin"', '"set-dimensions"', '"bake-sim-keys"', '"bake-sculpt-to-low"'],
  meshParts: ['"separate-faces"', '"join-meshes"', '"assign-face-material"'],
  applyTransform: ['"apply-transform"', '"set-origin"', '"set-dimensions"'],
  operators: ['"operator"'],
  // A recipe that carries a lock needs the check that keeps agent calls off it.
  locks: ['"locked"', '"lockedAxes"'],
  modeling: ['"type":"sweep"', '"type":"lathe"', '"type":"extrude"', '"type":"tube"', '"type":"curve"', '"type":"sdf"', '"type":"cloud"'],
  toCurve: ['"op":"to_curve"'],
  text: ['"type":"text"'],
  motion: ['"motion":{', '"bake-motion"', '"bake-sim-keys"'],
  motionBake: ['"bake-motion"'],
  motionTrackRemoval: ['"removeTracks"'],
  dualQuaternionSkinning: ['"preserveVolume":true'],
  springs: ['"springs":{'],
  face: ['"face":{'],
  settle: ['"type":"settle"'],
  physics: ['"physics":{'],
  particles: ['"particles":{'],
  textPanel: ['"text":{'],
  textBillboard: ['"billboard":{'],
  bake: ['"bake":{'],
  bakeDeferred: ['"bake":{'],
  // A metallic value of 0.5 or more may make a part reflective; the module skips a scene that has no smooth one.
  reflections: [/"metallic":(0\.[5-9]|1(?![0-9]))/],
  // A node hidden by its field, a hidden collection or a shot's hiddenNodes leaves the bake, the floor sky and the probes (src/agent-hidden-trace.js).
  hiddenTrace: ['"visible":false', '"hiddenNodes"'],
  // Wet ground mirrors the scene in its puddles through the water mirror (src/water-reflection.js).
  waterReflection: ['"puddles":'],
  patterns: ['"pattern"', '"layers"', '"preset":"wood"', '"preset":"grass"', '"preset":"brick"', '"preset":"glass"'],
  // Any preset name loads it, so a wrong name gets the error that lists the right ones.
  materialPresets: ['"preset":'],
  // Only a graph on a placed asset needs it: the placement's "pattern" comes after its "asset":{ in the JSON.
  assetGraph: [/"asset":{[^]*"pattern"/],
  relations: ['"relations":', '"ports":'],
  timeline: ['"timeline":{'],
  layerShaders: ['"anisotropy"', '"iridescence"', '"fresnel"', '"preset":"glass"', '"emissionMask"', '"softEdge"'],
  emissionMask: ['"emissionMask"'],
  liquidShader: ['"transmission"', '"preset":"glass"', '"liquid"', '"foam"'],
  subsurfaceShader: ['"subsurface"'],
  retroShader: ['"retro"'],
  glitterShader: ['"waterGlint"'],
  // Relief needs a heightScale above 0; a heightMap alone is ignored, so the scale is the marker (a texture set sets its height the same way).
  heightParallaxShader: ['"heightScale"'],
  detailNormalShader: ['"detailNormalMap"'],
  surfaceCover: ['"surfaceCover"'],
  // Any mention loads it, because an edit can set the density through a path or the environment of an operation.
  fogShader: ['volumeFog', 'localVolumes'],
  // A volume that casts a shadow draws the emission of the parts it covers apart from the dimmed light (#1360); loaded up front, the first frame already has it.
  volumeEmissionMask: ['"castShadow":true'],
  worldMaterials: ['"tag":"water"', '"waterPreset"', '"absorption"', '"turbidity"', '"caustics"', '"waterRamp"', '"vegetation":{', '"tag":"foliage"', '"tag":"grass"', '"tag":"terrain"', '"tag":"fire"', '"tag":"smoke"', '"moss"'],
  terrain: ['"type":"terrain"'],
  floorPlan: ['"type":"floorPlan"'],
  proceduralPrimitives: ['"type":"foliageCard"', '"colors":[', '"wave":{'],
  // Same for the measure option of scene_inspect.
  measure: [],
  lightLinking: ['"affects"', '"keyAffects"'],
  // A light with a parent or a face, in a recipe or in a later set-environment (#3239).
  lightParenting: [/"(?:pointLights|spotLights|areaLights)":\[(?:[^\[\]]|\[[^\]]*\])*?"(?:parent|face)"/],
  // The cascade module also loads light-shapes (soft area shadows, IES profiles), so these markers bring both.
  cascades: [/"(?:shadowCascades|sunAngularRadius|ies|hard)"|"areaLights":\[\{/],
  assets: ['"asset":{', '"sequence":{', '"faceImages":', /"(?:colorMap|normalMap|roughnessMap|metallicMap|occlusionMap|heightMap|detailNormalMap|textureSet)":"|"bakeFrom":|"(?:detailNormalScale|detailUvScale|detailRoughnessStrength)":/, '"bake-sculpt-to-low"'],
  bakeDetail: ['"bakeFrom":', '"bake-sculpt-to-low"'],
  vegetation: ['"vegetation":{', '"wind":{'],
  clutter: ['"clutter":['],
  grass: ['"grass":{'],
  lineArt: ['"lines":{', '"toon'],
  rain: ['"rain":{'],
  wetnessPuddles: [/"from":"(?:cavity|mask)"/],
  viewTransform: ['"viewTransform":"agx"', '"viewTransform":"neutral"', '"viewTransform":"standard"', '"viewTransform":"filmic"', '"look":"'],
  // Flush faces are ranked whenever this is loaded (issue #751): the MCP preview registers it, loadAllAgentSceneModules loads it,
  // and so does a recipe that names resolveCoplanar or places an asset, since glTF models nest facades a few millimetres apart.
  // A recipe of plain primitives in a host without it stays free of the 85 KB of flush code, so it needs no on-demand module.
  coplanar: DEFAULT_STAGE_MARKERS.coplanar,
  // The support check needs no recipe text: the MCP preview and loadAllAgentSceneModules load it, and a plain host stays free of it.
  unsupportedPart: [],
  // A closed room a sun lights gets the floor sky trace by default. The recipe text can not say whether a room is closed, so a recipe that names its sun loads it and the module skips an open scene.
  floorSky: DEFAULT_STAGE_MARKERS.floorSky,
  physicalSky: ['"type":"physical"', '"type":"gradient"'],
  skybox: ['"skybox":{'],
  reflectionEnvironment: ['"reflectionHdri":'],
  userPass: ['"postPasses"', '"postPassesAntialias"'],
  pixelGrid: ['"pixelGrid":{'],
  collections: ['"collections":', '"set-collections"'],
  materialSnippet: ['"snippet":{'],
  volumeGrid: ['"shape":"grid"'],
  volumeRamp: ['"emissionRamp"'],
  // Only a motionBlur object that sets a non-zero `objects` loads it; the common `"shutter":0` look does not.
  objectMotionBlur: [/"motionBlur":\{[^}]*"objects":(?!0[,}])/],
  postSteps: [/"(?:colorBalance|colorCorrection|sunRays|glare|lensDistortion|chromaticAberration|scanlines|stylize|composite|localToneMapping|autoExposure)"|"keepHue":|"(?:distortion|flash)":[\[{]/],
  bloomPyramid: [/"bloom":\{/, /"bloomStrength":/],
  bakeSimKeys: ['"bake-sim-keys"'],
  bakeSculpt: ['"bake-sculpt-to-low"'],
  exportVariants: ['"variants":'],
};

function hasV2Csg(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 16) return false;
  if (Array.isArray(value)) return value.some(entry => hasV2Csg(entry, depth + 1));
  if (value.type === 'csg') return true;
  if (value.geo && hasV2Csg(value.geo, depth + 1)) return true;
  if (value.base && hasV2Csg(value.base, depth + 1)) return true;
  if (value.cutter && hasV2Csg(value.cutter, depth + 1)) return true;
  if (value.item && hasV2Csg(value.item, depth + 1)) return true;
  if (Array.isArray(value.geometries) && hasV2Csg(value.geometries, depth + 1)) return true;
  if (Array.isArray(value.nodes) && hasV2Csg(value.nodes, depth + 1)) return true;
  if (value.node && hasV2Csg(value.node, depth + 1)) return true;
  if (value.geometry && typeof value.geometry === 'object' && hasV2Csg(value.geometry, depth + 1)) return true;
  return false;
}

/** Whether a recipe, operation list or edit list contains a boolean edit or v2 csg, which needs loadMeshBooleans() first. */
export function needsMeshBooleans(value) {
  if (hasV2Csg(value)) return true;
  return JSON.stringify(value ?? null).includes('"op":"boolean"');
}

function hasSemanticUnwrap(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 32) return false;
  if (Array.isArray(value)) return value.some(entry => hasSemanticUnwrap(entry, depth + 1));
  if (value.op === 'uv_unwrap' && value.method === 'semantic') return true;
  return Object.values(value).some(entry => hasSemanticUnwrap(entry, depth + 1));
}

/**
 * Whether a recipe, operation list or edit list holds a uv_unwrap with method 'semantic', as a mesh edit or inside a
 * stack, which needs loadSemanticUv() first.
 */
export function needsSemanticUv(value) {
  return hasSemanticUnwrap(value);
}

/** True when a recipe or an operation list carries a physics section or a settle operation, so the host loads the solver first. */
export function needsPhysics(value) {
  const text = JSON.stringify(value ?? null);
  return text.includes('"physics":{') || text.includes('"type":"settle"');
}

/** True when a recipe has a body with a float field, so the host passes { buoyancy: true } to loadPhysicsEngine. */
export function needsBuoyancy(value) {
  return JSON.stringify(value ?? null).includes('"float":{');
}

function namedModules(value, markers, fallback) {
  let text;
  try {
    text = JSON.stringify(value ?? null);
  } catch {
    return fallback;
  }
  const compact = text.replace(/"\s*:\s*/g, '":');
  return Object.keys(markers).filter(name => markers[name].some(marker => (marker instanceof RegExp ? marker.test(compact) : compact.includes(marker))));
}

function collectV2GeoModules(geo, modules, depth = 0) {
  if (!geo || typeof geo !== 'object' || depth > 16) return;
  const type = geo.type;
  if (type === 'csg') {
    modules.add('mesh');
    collectV2GeoModules(geo.base, modules, depth + 1);
    collectV2GeoModules(geo.cutter, modules, depth + 1);
  } else if (type === 'mesh') {
    modules.add('mesh');
    if (geo.base) collectV2GeoModules(geo.base, modules, depth + 1);
  } else if (type === 'array') {
    modules.add('mesh');
    if (geo.curve) modules.add('modeling');
    collectV2GeoModules(geo.item, modules, depth + 1);
  } else if (['sweep', 'lathe', 'extrude', 'tube', 'curve', 'sdf', 'cloud', 'line'].includes(type)) {
    modules.add('modeling');
  } else if (type === 'text') modules.add('text');
  else if (type === 'terrain') modules.add('terrain');
  else if (type === 'floorPlan') modules.add('floorPlan');
}

function v2RecipeModulesFallback(recipe) {
  const modules = new Set(['sceneV2']);
  for (const geometry of Array.isArray(recipe.geometries) ? recipe.geometries : []) collectV2GeoModules(geometry, modules);
  for (const node of Array.isArray(recipe.nodes) ? recipe.nodes : []) {
    if (!node || typeof node !== 'object') continue;
    if (node.geo) collectV2GeoModules(node.geo, modules);
    if (node.place !== undefined || node.relations !== undefined || node.ports !== undefined) modules.add('relations');
    if (node.asset !== undefined || node.faceImages !== undefined) modules.add('assets');
    if (node.vegetation !== undefined) modules.add('vegetation');
    if (node.clutter !== undefined) modules.add('clutter');
    if (node.grass !== undefined) modules.add('grass');
    if (node.billboard !== undefined) modules.add('textBillboard');
    if (node.collections !== undefined) modules.add('collections');
    if (node.instances !== undefined) modules.add('mesh');
    if (node.properties?.locked !== undefined || node.properties?.lockedAxes !== undefined) modules.add('locks');
  }
  for (const material of Array.isArray(recipe.materials) ? recipe.materials : []) {
    if (!material || typeof material !== 'object') continue;
    if (material.pattern !== undefined || material.layers !== undefined) modules.add('patterns');
    if (material.preset !== undefined) modules.add('materialPresets');
    if (material.text !== undefined) modules.add('textPanel');
    if (material.subsurface !== undefined) modules.add('subsurfaceShader');
    if (material.surfaceCover !== undefined) modules.add('surfaceCover');
    if (material.retro !== undefined) modules.add('retroShader');
    if (material.waterGlint !== undefined) modules.add('glitterShader');
    if (material.emissionMask !== undefined) modules.add('emissionMask');
    if (material.snippet !== undefined) modules.add('materialSnippet');
    if ((material.anisotropy ?? 0) > 0 || (material.iridescence ?? 0) > 0 || (material.softEdge ?? 0) > 0) modules.add('layerShaders');
    if ((material.transmission ?? 0) > 0 || material.tag === 'liquid' || material.tag === 'foam' || material.preset === 'glass') modules.add('liquidShader');
    if ((material.toon ?? 0) > 0 || material.toonRim || material.toonBase) modules.add('lineArt');
    if (material.tag === 'water' || material.waterPreset || material.absorption || material.turbidity || material.caustics || material.waterRamp) modules.add('worldMaterials');
    if ((material.metallic ?? 0) >= 0.5) modules.add('reflections');
    if (material.heightScale > 0) modules.add('heightParallaxShader');
    if (material.detailNormalMap !== undefined) modules.add('detailNormalShader');
    if (material.bakeFrom !== undefined) modules.add('bakeDetail');
    if (['map', 'colorMap', 'normalMap', 'roughnessMap', 'metallicMap', 'occlusionMap', 'heightMap', 'detailNormalMap', 'textureSet', 'bakeFrom'].some(field => material[field] !== undefined)) modules.add('assets');
  }
  if (recipe.motion != null) modules.add('motion');
  if (recipe.physics != null) modules.add('physics');
  if (recipe.particles != null) modules.add('particles');
  if (recipe.timeline != null) modules.add('timeline');
  // A shot that names a look preset switches the display look while it plays.
  if (Array.isArray(recipe.timeline?.shots) && recipe.timeline.shots.some(shot => shot?.stageOverride?.look !== undefined)) modules.add('viewTransform');
  if (recipe.bake != null) { modules.add('bake'); modules.add('bakeDeferred'); }
  if (recipe.postPasses !== undefined || recipe.postPassesAntialias !== undefined) modules.add('userPass');
  if (recipe.pixelGrid != null) modules.add('pixelGrid');
  if (recipe.collections !== undefined) modules.add('collections');
  if (recipe.output?.variants !== undefined) modules.add('exportVariants');
  const environment = recipe.environment;
  if (environment && typeof environment === 'object') {
    if (environment.sky?.type === 'physical' || environment.sky?.type === 'gradient') modules.add('physicalSky');
    if (environment.skybox !== undefined) modules.add('skybox');
    if (environment.reflectionHdri !== undefined) modules.add('reflectionEnvironment');
    if (environment.lines != null) modules.add('lineArt');
    if (environment.rain != null) modules.add('rain');
    if (environment.puddles != null) modules.add('waterReflection');
    if (environment.viewTransform !== undefined || environment.look !== undefined) modules.add('viewTransform');
    if (environment.volumeFog !== undefined || environment.localVolumes !== undefined) modules.add('fogShader');
    for (const volume of Array.isArray(environment.localVolumes) ? environment.localVolumes : []) {
      if (volume?.shape === 'grid') modules.add('volumeGrid');
      if (volume?.emissionRamp !== undefined) modules.add('volumeRamp');
    }
    if (environment.keyAffects !== undefined) modules.add('lightLinking');
    for (const lightField of ['pointLights', 'spotLights', 'areaLights']) {
      for (const light of Array.isArray(environment[lightField]) ? environment[lightField] : []) {
        if (light?.affects !== undefined) modules.add('lightLinking');
        if (light?.parent !== undefined || light?.face !== undefined) modules.add('lightParenting');
      }
    }
    if (environment.shadowCascades !== undefined || (Array.isArray(environment.areaLights) && environment.areaLights.length > 0)) modules.add('cascades');
  }
  const effects = recipe.effects;
  if (effects && typeof effects === 'object') {
    if (effects.bloom !== undefined) modules.add('bloomPyramid');
    if ((effects.motionBlur?.objects ?? 0) > 0) modules.add('objectMotionBlur');
    if (['colorBalance', 'colorCorrection', 'sunRays', 'glare', 'lensDistortion', 'stylize', 'composite', 'localToneMapping', 'autoExposure', 'distortion', 'flash', 'chromaticAberration', 'scanlines'].some(key => effects[key] !== undefined)) modules.add('postSteps');
  }
  return [...modules];
}

/** Names of the on-demand modules a recipe, or a list of edit operations, needs. */
export function agentSceneModulesNeeded(value) {
  if (value && typeof value === 'object' && !Array.isArray(value) && value.schemaVersion === 2) {
    return loadedModules.sceneV2 ? loadedModules.sceneV2.v2ModulesNeeded(value) : v2RecipeModulesFallback(value);
  }
  return namedModules(value, MODULE_MARKERS, Object.keys(MODULE_LOADERS));
}

/** Which default-stage modules (flush ranking, floor sky) a recipe or a list of edit operations names. */
export function defaultStageModulesNamed(value) {
  return namedModules(value, DEFAULT_STAGE_MARKERS, Object.keys(DEFAULT_STAGE_MARKERS));
}

function loadModule(name) {
  if (loadedModules[name]) return Promise.resolve(loadedModules[name]);
  pendingLoads[name] ??= MODULE_LOADERS[name]().then(module => {
    loadedModules[name] = module;
    if (name === 'mesh' && manifoldLoader) module.setManifoldModuleLoader(manifoldLoader);
    if (name === 'physics' && physicsLoader) module.setPhysicsModuleLoader(physicsLoader);
    return module;
  });
  return pendingLoads[name];
}

/** Load the modules a recipe (or a list of edit operations) needs. Safe to call repeatedly. */
export async function loadAgentSceneModules(value) {
  if (value && typeof value === 'object' && !Array.isArray(value) && value.schemaVersion === 2) {
    const sceneV2 = await loadModule('sceneV2');
    const needed = new Set([...sceneV2.v2ModulesNeeded(value), ...defaultStageModulesNamed(value)]);
    await Promise.all([...needed].map(loadModule));
    return;
  }
  await Promise.all(agentSceneModulesNeeded(value).map(loadModule));
}

/** Load every on-demand module, for hosts that run any recipe an agent writes. `onModuleLoaded(loaded, total)` runs as each one arrives. */
export async function loadAllAgentSceneModules({ onModuleLoaded } = {}) {
  hostLoadedEveryModule = true;
  const names = Object.keys(MODULE_LOADERS);
  let loaded = 0;
  await Promise.all(names.map(async name => {
    await loadModule(name);
    loaded += 1;
    onModuleLoaded?.(loaded, names.length);
  }));
}

/** Entries that import a module statically register it here, so createAgentScene finds it without a load call. */
export function registerAgentSceneModule(name, module) {
  loadedModules[name] ??= module;
}

/** The loaded module, or an error that names the call that loads it. */
export function agentSceneModule(name) {
  const module = loadedModules[name];
  if (!module) {
    throw new Error(`This recipe needs the ${name} code, which loads on demand: await loadAgentSceneModules(recipe) before createAgentScene or apply.`);
  }
  return module;
}

export function allAgentSceneModulesLoaded() {
  return Object.keys(MODULE_LOADERS).every(name => loadedModules[name]);
}

export function agentSceneModuleLoaded(name) {
  return Boolean(loadedModules[name]);
}

/**
 * Whether a default stage that needs this module runs for one scene. A module another scene loaded earlier in the same
 * process does not count: the stage runs when the host loaded every module, or when this scene's own recipe or edits
 * asked for it (`requestedNames`, from agentSceneModulesNeeded). So a scene builds the same bytes whatever was built before it.
 */
export function agentSceneModuleActive(name, requestedNames) {
  return Boolean(loadedModules[name]) && (hostLoadedEveryModule || requestedNames.has(name));
}

/** Add a font table that recipes can name in a text geometry. Loads the text code first. */
export async function registerAgentSceneFont(name, fontData) {
  const module = await loadModule('text');
  module.registerFont(name, fontData);
}

/** Replace how the Manifold module is imported. Applied when the mesh code loads, if it has not yet. */
export function setManifoldModuleLoader(loader) {
  if (typeof loader !== 'function') throw new TypeError('The Manifold loader must be a function returning a module promise.');
  manifoldLoader = loader;
  loadedModules.mesh?.setManifoldModuleLoader(loader);
}

export async function loadMeshBooleans(options) {
  const mesh = await loadModule('mesh');
  return mesh.loadMeshBooleans(options);
}

let semanticUvReady = false;

/** Loads the semantic uv_unwrap kernel (foil_wasm.wasm, passed as { wasmBinary }) the first time a build needs it. */
export async function loadSemanticUv(options) {
  const foil = await import('./foil-wasm.js');
  await foil.loadSemanticUv(options);
  semanticUvReady = true;
}

export function semanticUvLoaded() {
  return semanticUvReady;
}

export function meshBooleansLoaded() {
  return loadedModules.mesh?.meshBooleansLoaded() ?? false;
}

/** Replace how the Rapier module is imported. Applied when the physics code loads, if it has not yet. */
export function setPhysicsModuleLoader(loader) {
  if (typeof loader !== 'function') throw new TypeError('The physics loader must be a function returning a module promise.');
  physicsLoader = loader;
  loadedModules.physics?.setPhysicsModuleLoader(loader);
}

export async function loadPhysicsEngine(options) {
  const physics = await loadModule('physics');
  return physics.loadPhysicsEngine(options);
}

export function physicsEngineLoaded() {
  return loadedModules.physics?.physicsEngineLoaded() ?? false;
}
