// The scenes `npm run parity:backends` draws on both backends (#4359): every frame the look diff draws, plus plain PBR scenes
// that the WebGPU renderer supports today, so the table always has rows that compare pixels and not only rows that refuse.
import { createAgentPreviewFixture } from './agent-preview-fixture.mjs';
import { lookDiffFrames } from './look-diff.mjs';

function plainPbrScene() {
  const recipe = createAgentPreviewFixture();
  for (const material of recipe.materials) delete material.pattern;
  recipe.environment.pointLights = [];
  // The plain scenes switch the default bloom off so they keep measuring the scene pass alone; the scenes below turn the effects on.
  recipe.effects = { exposure: 1.06, bloom: { strength: 0 } };
  return recipe;
}

function plainMetalScene() {
  const recipe = plainPbrScene();
  recipe.environment = { ...recipe.environment, viewTransform: 'aces', lightDirection: [-0.4, 0.8, 0.5], keyColor: [3, 2.8, 2.5], fillIntensity: 0.4 };
  recipe.camera = { ...recipe.camera, eye: [-2.2, 1.4, 3.2] };
  return recipe;
}

// The preview fixture with its pattern materials kept: baked colour, normal and metallic-roughness maps, box-mapped (#4360).
function patternScene() {
  const recipe = createAgentPreviewFixture();
  recipe.environment.pointLights = [];
  recipe.effects = { exposure: 1.06, bloom: { strength: 0 } };
  return recipe;
}

// A recipe that sets no effects gets the default bloom (strength 0.12, threshold 1, radius 1), which every default scene draws.
function defaultBloomScene() {
  const recipe = plainPbrScene();
  delete recipe.effects;
  return recipe;
}

// The colour grade of the cinematic preset with a wider bloom, whose radius above 1.5 also switches the output dither on.
function gradedScene() {
  const recipe = plainPbrScene();
  recipe.effects = { exposure: 1.06, saturation: 0.88, contrast: 1.08, temperature: 0.08, vignette: 0.16, grain: 0.012, bloom: { strength: 0.25, threshold: 1, radius: 2 } };
  return recipe;
}

// Depth of field (#4361) on the plain scene, focused near the plinth at the middle of the frame so the floor and the far wall
// blur in front and behind it. The `look-depth-of-field` scene draws the same lens through camera.fStop, but with pattern textures.
function depthOfFieldPlainScene() {
  const recipe = plainPbrScene();
  recipe.effects = { ...recipe.effects, depthOfField: { blur: 0.8, focusDistance: 4.9 } };
  return recipe;
}

// Clear coat (#4363) on the three large materials of the plain scene: a glossy lacquer on the ceramic cradle, a rough one on the
// plinth that fills the foreground and a medium one on the walnut swatch. The studio variant takes the plain backdrop and the
// agent ground, so the coat mirrors the studio softboxes instead of the outdoor sky, and the HDRI variant mirrors an environment map.
function clearCoatScene({ studio = false, hdri } = {}) {
  const recipe = plainPbrScene();
  const coats = { ceramic: [1, 0.04], graphite: [0.7, 0.3], walnut: [1, 0.12] };
  for (const material of recipe.materials) {
    const coat = coats[material.id];
    if (coat) Object.assign(material, { clearcoat: coat[0], clearcoatRoughness: coat[1] });
  }
  if (studio) recipe.environment = { ...recipe.environment, world: false };
  if (hdri) recipe.environment = { ...recipe.environment, world: false, hdri };
  // Close on the cradle and the swatches, so the coat covers most of the frame and a missing coat shows in the mean FLIP.
  recipe.camera = { ...recipe.camera, eye: [1.7, 1.15, 2.2], target: [0.1, 0.3, -0.05] };
  return recipe;
}

// Sheen (#4363) on the three large materials of the plain scene: a pale violet fuzz on the ceramic cradle, a warm one on the
// plinth that fills the foreground and a cool, tight one on the walnut swatch. The studio variant takes the plain backdrop and the
// agent ground, and the HDRI variant lights the rim with an environment map. The camera is close, so a missing sheen shows in the mean FLIP.
function sheenScene({ studio = false, hdri } = {}) {
  const recipe = plainPbrScene();
  const sheens = { ceramic: [[0.9, 0.8, 1], 0.35], graphite: [[1, 0.7, 0.5], 0.6], walnut: [[0.8, 0.9, 1], 0.2] };
  for (const material of recipe.materials) {
    const sheen = sheens[material.id];
    if (sheen) Object.assign(material, { sheenColor: sheen[0], sheenRoughness: sheen[1] });
  }
  if (studio) recipe.environment = { ...recipe.environment, world: false };
  if (hdri) recipe.environment = { ...recipe.environment, world: false, hdri };
  recipe.camera = { ...recipe.camera, eye: [1.7, 1.15, 2.2], target: [0.1, 0.3, -0.05] };
  return recipe;
}

// Cascaded sun shadows (#4362). A low sun from the left throws long shadows across the visible floor. The port
// measures the same FLIP as plain-pbr (about 0.003). With the WebGPU slices switched off the near scenes measure 0.008
// to 0.022, so read the cascade rows against plain-pbr and not only against the 0.02 limit.
const LOW_SUN = [-0.7, 0.55, 0.45];

// A sun about 20 degrees above the horizon draws acne stripes on a flat floor when the slice bias is too small (#4416).
const GRAZING_SUN = [0.78, 0.34, 0.52];

function cascadeScene({ count, sunAngularRadius, eye, tintedCaster = false, studio = false, shadow, lightDirection = LOW_SUN }) {
  const recipe = plainPbrScene();
  recipe.environment = { ...recipe.environment, lightDirection, ...(count === undefined ? {} : { shadowCascades: count }), ...(sunAngularRadius ? { sunAngularRadius } : {}) };
  // A studio scene draws the plain backdrop and the agent ground instead of the world sky, which is the common agent case.
  if (studio) recipe.environment.world = false;
  if (shadow) recipe.shadow = shadow;
  if (eye) recipe.camera = { ...recipe.camera, eye };
  if (tintedCaster) {
    const ceramic = recipe.materials.find(material => material.id === 'ceramic');
    Object.assign(ceramic, { alphaMode: 'blend', opacity: 0.45 });
  }
  return recipe;
}

// Wet ground (#4363). The graphite plinth is the road: rough, dark and facing up, so it takes the grit, the stone tilt and the
// cavity shading; the ceramic is too light for any of it and the metals stay dry. The close camera sees the plinth top at about
// 1 mm a pixel, where all three stone octaves draw.
const PLINTH_CLOSE_CAMERA = Object.freeze({ eye: [0.95, 0.62, 1.25], target: [0.55, 0.16, 0.45] });

function wetScene({ wetness, close = false }) {
  const recipe = plainPbrScene();
  recipe.environment = { ...recipe.environment, wetness };
  if (close) recipe.camera = { ...recipe.camera, ...PLINTH_CLOSE_CAMERA };
  return recipe;
}

// Area lights (#4362): a warm panel from the front left and a cool one from the right, one of them facing away so its cosine term is zero for the rig.
// A portal panel marks a window and emits nothing, so it must change no pixel. `sunOff` leaves the panels as the key light.
function areaLightScene({ sunOff = false, portal = false } = {}) {
  const recipe = plainPbrScene();
  recipe.environment = {
    ...recipe.environment,
    ...(sunOff ? { keyIntensity: 0, fillIntensity: 0.15 } : { keyIntensity: 0.35 }),
    areaLights: [
      { position: [-1.8, 2.4, 1.8], direction: [0.5, -0.8, -0.45], width: 2.4, height: 1.2, color: [1, 0.85, 0.7], intensity: 22 },
      { position: [2.6, 1.6, 1.2], direction: [-0.8, -0.3, -0.4], up: [0, 0, 1], width: 1.4, height: 2, color: [0.6, 0.75, 1], intensity: 16 },
      { position: [0, 2.8, -2.5], direction: [0, 0.3, 1], width: 3, height: 1, color: [1, 1, 1], intensity: 20, ...(portal ? { portal: true } : {}) },
    ],
  };
  return recipe;
}

const PLAIN_SCENES = Object.freeze([
  { name: 'default-bloom', recipe: defaultBloomScene },
  { name: 'grade-vignette-grain', recipe: gradedScene },
  { name: 'plain-pbr', recipe: plainPbrScene },
  { name: 'plain-pbr-aces-side-light', recipe: plainMetalScene },
  { name: 'pattern-box-mapped', recipe: patternScene },
  { name: 'plain-pbr-depth-of-field', recipe: depthOfFieldPlainScene },
  { name: 'plain-pbr-clear-coat', recipe: clearCoatScene },
  { name: 'plain-pbr-clear-coat-studio', recipe: () => clearCoatScene({ studio: true }) },
  { name: 'plain-pbr-clear-coat-hdri', recipe: () => clearCoatScene({ hdri: 'studio-softbox' }) },
  { name: 'plain-pbr-sheen', recipe: sheenScene },
  { name: 'plain-pbr-sheen-studio', recipe: () => sheenScene({ studio: true }) },
  { name: 'plain-pbr-sheen-hdri', recipe: () => sheenScene({ hdri: 'studio-softbox' }) },
  { name: 'area-lights', recipe: areaLightScene },
  { name: 'area-lights-only', recipe: () => areaLightScene({ sunOff: true }) },
  { name: 'area-lights-portal', recipe: () => areaLightScene({ portal: true }) },
  { name: 'cascades-hard', recipe: () => cascadeScene({ count: 3 }) },
  { name: 'cascades-hard-low-sun', recipe: () => cascadeScene({ count: 3, lightDirection: GRAZING_SUN }) },
  { name: 'cascades-soft-sun', recipe: () => cascadeScene({ sunAngularRadius: 0.08 }) },
  { name: 'cascades-soft-studio', recipe: () => cascadeScene({ sunAngularRadius: 0.05, studio: true }) },
  { name: 'cascades-soft-wide', recipe: () => cascadeScene({ count: 3, sunAngularRadius: 0.02, eye: [7.5, 4.2, 10.5] }) },
  // A shadow extent above 40 m switches three hard slices on by itself (effectiveShadowCascades), with a far slice of long depth range.
  { name: 'cascades-auto-extent', recipe: () => cascadeScene({ shadow: { extent: 48, distance: 115, near: 1, far: 240 }, eye: [3.6, 2.2, 5.2] }) },
  { name: 'cascades-soft-tint', recipe: () => cascadeScene({ sunAngularRadius: 0.08, tintedCaster: true }) },
  { name: 'wet-damp', recipe: () => wetScene({ wetness: 0.35 }) },
  { name: 'wet-soaked-close', recipe: () => wetScene({ wetness: 1, close: true }) },
]);

// Wet ground on mapped surfaces: a UV colour map gives the road its stone heights from its tone, and the relief reads it at the shifted UV.
const WET_TEXTURE_SCENES = Object.freeze([
  { name: 'wet-tex-colour-close', textures: 'tex-colour', recipe: () => wetScene({ wetness: 0.8, close: true }) },
  { name: 'wet-tex-height-close', textures: 'tex-height', recipe: () => wetScene({ wetness: 0.9, close: true }) },
]);

// The plain scene with procedural texture maps (scripts/parity-backends-textures.js): one scene per map, and one with all five.
const TEXTURE_SCENES = Object.freeze(['tex-colour', 'tex-normal', 'tex-metal-rough', 'tex-occlusion', 'tex-emissive', 'tex-detail', 'tex-detail-only', 'tex-height-detail', 'tex-all', 'tex-height']);

// Clip planes (#4362). The rig stands 1 m tall, so a plane at 0.55 m cuts the core, the drum and the ring open and their shadows with them.
// `clip-part-planes` also gives the drum planes of its own, which replace the renderer's, and exempts the core with an empty list.
const CLIP_HEIGHT = { normal: [0, -1, 0], constant: 0.55 };
const CLIP_PART_PLANES = [{ normal: [0.7071, 0, 0.7071], constant: 0.3 }, { normal: [0, -1, 0], constant: 0.7 }];

// Shadow parts (#4362). The sun map of the plain scene holds about 290 texels per metre, so a box level that is wrong by 3 mm is within one texel
// and the shadow draws from it. Its shadow differs from the part's own, so a backend that picks another level shows a different picture.
const BOX_SHADOW_PARTS = ['drum', 'brass-ring', 'core'];

/** Scenes that need renderer options or part fields a recipe cannot hold: name, recipe, and the `patch` the page applies on both backends. */
const PATCHED_SCENES = Object.freeze([
  { name: 'clip-renderer-plane', recipe: plainPbrScene, patch: () => ({ rendererOptions: { clipPlanes: [CLIP_HEIGHT] } }) },
  {
    name: 'clip-part-planes',
    recipe: plainPbrScene,
    patch: () => ({
      rendererOptions: { clipPlanes: [CLIP_HEIGHT] },
      partFields: [{ names: ['drum', 'brass-ring'], fields: { clipPlanes: CLIP_PART_PLANES } }, { names: ['core', 'core-bezel'], fields: { clipPlanes: [] } }],
    }),
  },
  { name: 'shadow-only', recipe: plainPbrScene, patch: () => ({ partFields: [{ names: ['drum'], fields: { shadowOnly: true } }] }) },
  {
    name: 'holdout-shadow-catcher',
    recipe: plainPbrScene,
    patch: () => ({ partFields: [{ names: ['swatch-tray'], fields: { holdout: true } }, { names: ['plinth'], fields: { shadowCatcher: true } }] }),
  },
  { name: 'shadow-lods-box', recipe: plainPbrScene, patch: () => ({ partFields: [{ names: BOX_SHADOW_PARTS, fields: { shadowLodsBox: 0.003 } }] }) },
  {
    name: 'shadow-lods-box-cascades',
    recipe: () => cascadeScene({ count: 3 }),
    patch: () => ({ partFields: [{ names: BOX_SHADOW_PARTS, fields: { shadowLodsBox: 0.003 } }] }),
  },
]);

/** Every scene for the parity check: name, recipe and the motion time to draw it at (0 for a still). */
export function parityFrames({ width, height }) {
  const frames = lookDiffFrames({ width, height }).map(frame => ({ name: frame.name, recipe: frame.recipe, time: frame.settings.motion?.start ?? 0 }));
  for (const scene of PLAIN_SCENES) frames.push({ name: scene.name, recipe: scene.recipe(), time: 0 });
  for (const scene of PATCHED_SCENES) frames.push({ name: scene.name, recipe: scene.recipe(), time: 0, patch: scene.patch() });
  for (const textures of TEXTURE_SCENES) frames.push({ name: textures, recipe: plainPbrScene(), time: 0, textures });
  for (const scene of WET_TEXTURE_SCENES) frames.push({ name: scene.name, recipe: scene.recipe(), time: 0, textures: scene.textures });
  return frames;
}
