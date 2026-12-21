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

function tintedShadowScene() {
  const recipe = plainPbrScene();
  for (const material of recipe.materials) Object.assign(material, { alphaMode: 'blend', opacity: 0.9 });
  return recipe;
}

function plainMetalScene() {
  const recipe = plainPbrScene();
  recipe.environment = { ...recipe.environment, viewTransform: 'aces', lightDirection: [-0.4, 0.8, 0.5], keyColor: [3, 2.8, 2.5], fillIntensity: 0.4 };
  recipe.camera = { ...recipe.camera, eye: [-2.2, 1.4, 3.2] };
  return recipe;
}

function aerialFogScene() {
  const recipe = plainPbrScene();
  recipe.materials[0].tag = 'unlit';
  recipe.environment = { ...recipe.environment, fogStart: 4, fogDensity: 0.8, fogUnlit: true, fogColor: [0.6, 0.7, 1] };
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

// Ambient occlusion (#4361) on the plain scene: the contact shade where the plinth and the props meet the floor, from the half-resolution
// depth pass. The wide one reaches further across the floor and the wall.
function ambientOcclusionPlainScene(strength, radius) {
  const recipe = plainPbrScene();
  recipe.effects = { ...recipe.effects, ambientOcclusion: strength, ambientOcclusionRadius: radius };
  return recipe;
}

function specularScene(weight) {
  const recipe = plainPbrScene();
  for (const material of recipe.materials) {
    if (material.id === 'ceramic' || material.id === 'graphite') {
      Object.assign(material, { specular: weight, specularColor: [1, 0.4, 0.15], ior: 1.8, metallic: 0, roughness: 0.24 });
    }
  }
  recipe.camera = { ...recipe.camera, eye: [1.7, 1.15, 2.2], target: [0.1, 0.3, -0.05] };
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

// Subsurface scattering (#4363) on the three large materials of the plain scene: skin on the ceramic cradle, a warm wax on the
// walnut swatch and a deep, pale scatter on the plinth that fills the foreground. The back-lit variant puts the sun behind the
// parts, so their shadowed sides show the light that passes through them, which the shadow map thickness measures.
const BACK_SUN = [-0.35, 0.55, -0.75];

function subsurfaceScene({ studio = false, backLit = false } = {}) {
  const recipe = plainPbrScene();
  const blocks = {
    ceramic: { weight: 1, radius: [1, 0.2, 0.1], scale: 0.05 },
    graphite: { weight: 0.7, radius: [1, 0.6, 0.4], scale: 0.2, color: [0.85, 0.75, 0.7] },
    walnut: { weight: 1, radius: [1, 0.5, 0.25], scale: 0.1, color: [0.95, 0.6, 0.35] },
  };
  for (const material of recipe.materials) {
    if (blocks[material.id]) material.subsurface = blocks[material.id];
  }
  if (studio) recipe.environment = { ...recipe.environment, world: false };
  if (backLit) recipe.environment = { ...recipe.environment, lightDirection: BACK_SUN };
  recipe.camera = { ...recipe.camera, eye: [1.7, 1.15, 2.2], target: [0.1, 0.3, -0.05] };
  return recipe;
}

// Thin glass (#4363): the ceramic parts turn into clear glass with no thickness, so each pixel reads the opaque scene straight
// behind it, takes a Fresnel reflection and casts a tinted shadow. The studio variant draws the plain backdrop and the HDRI
// variant reflects an environment map. The camera is close, so missing glass shows in the mean FLIP.
function thinGlassScene({ studio = false, hdri } = {}) {
  const recipe = plainPbrScene();
  const ceramic = recipe.materials.find(material => material.id === 'ceramic');
  Object.assign(ceramic, { color: [0.9, 0.96, 1], metallic: 0, roughness: 0.05, transmission: 1, ior: 1.5 });
  if (studio) recipe.environment = { ...recipe.environment, world: false };
  if (hdri) recipe.environment = { ...recipe.environment, world: false, hdri };
  recipe.camera = { ...recipe.camera, eye: [1.7, 1.15, 2.2], target: [0.1, 0.3, -0.05] };
  return recipe;
}

// Thick glass, nested shells, overlapping refraction layers, additive behind/through glass, and liquid/foam (#4363).
function thickGlassScene({ nested = false, layered = false, roughness = 0.04 } = {}) {
  const recipe = thinGlassScene();
  const ceramic = recipe.materials.find(material => material.id === 'ceramic');
  Object.assign(ceramic, {
    color: [0.88, 0.96, 1],
    roughness,
    transmission: 1,
    ior: 1.52,
    thickness: 0.45,
    attenuationColor: [0.55, 0.85, 0.98],
    attenuationDistance: 0.9,
  });
  if (nested) {
    recipe.materials.push({
      id: 'inner-glass',
      color: [1, 0.86, 0.68],
      metallic: 0,
      roughness: 0.05,
      transmission: 1,
      ior: 1.45,
      thickness: 0.25,
      attenuationColor: [0.95, 0.55, 0.25],
      attenuationDistance: 0.6,
    });
    recipe.geometries.push({ id: 'outer-shell', type: 'sphere', radius: 0.42, segments: 28 }, { id: 'inner-shell', type: 'sphere', radius: 0.21, segments: 24 });
    recipe.nodes.push(
      { id: 'outer-glass', geometry: 'outer-shell', material: 'ceramic', translation: [0.25, 0.55, 0.4] },
      { id: 'inner-glass', geometry: 'inner-shell', material: 'inner-glass', translation: [0.25, 0.55, 0.4] },
    );
  }
  if (layered) {
    recipe.geometries.push({ id: 'glass-orb', type: 'sphere', radius: 0.28, segments: 28 });
    recipe.nodes.push(
      { id: 'lens-back', geometry: 'glass-orb', material: 'ceramic', translation: [-0.05, 0.52, -0.35] },
      { id: 'lens-front', geometry: 'glass-orb', material: 'ceramic', translation: [0.22, 0.52, 0.48] },
    );
  }
  return recipe;
}

function glassAdditiveScene() {
  const recipe = thickGlassScene();
  recipe.materials.push(
    { id: 'beam-behind', color: [0.95, 0.42, 0.14], metallic: 0, roughness: 0.5, emission: 2.2, alphaMode: 'add', opacity: 0.85, doubleSided: true },
    { id: 'beam-through', color: [0.2, 0.85, 1], metallic: 0, roughness: 0.5, emission: 2.0, alphaMode: 'add', opacity: 0.75, doubleSided: true },
  );
  recipe.geometries.push({ id: 'beam-pane', type: 'box', width: 0.65, height: 0.45, depth: 0.03 });
  recipe.nodes.push(
    { id: 'beam-behind', geometry: 'beam-pane', material: 'beam-behind', translation: [-0.25, 0.48, -0.85] },
    { id: 'beam-through', geometry: 'beam-pane', material: 'beam-through', translation: [0.25, 0.58, -0.4] },
  );
  return recipe;
}

function liquidFoamScene() {
  const recipe = plainPbrScene();
  recipe.environment = {
    ...recipe.environment,
    liquid: { thickness: 0.65, ior: 1.33, refraction: 1.2, scattering: 1.4, foamOpacity: 0.7, foamSoftness: 0.6 },
  };
  recipe.materials.push(
    { id: 'liquid-body', color: [0.28, 0.68, 0.82], metallic: 0, roughness: 0.06, tag: 'liquid' },
    { id: 'foam-crest', color: [0.94, 0.97, 1], metallic: 0, roughness: 0.7, tag: 'foam' },
  );
  recipe.geometries.push(
    { id: 'liquid-drop', type: 'sphere', radius: 0.34, segments: 28 },
    { id: 'foam-puff', type: 'sphere', radius: 0.18, segments: 20 },
  );
  recipe.nodes.push(
    { id: 'liquid-drop', geometry: 'liquid-drop', material: 'liquid-body', translation: [0.2, 0.5, 0.45] },
    { id: 'foam-puff', geometry: 'foam-puff', material: 'foam-crest', translation: [-0.28, 0.42, 0.52] },
  );
  recipe.camera = { ...recipe.camera, eye: [1.7, 1.15, 2.2], target: [0.1, 0.35, 0.1] };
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

// Light linking (#4362). The sun, a warm point light and a spot light each light only some parts of the rig, so the picture shows each bit of the part mask:
// the sun reaches the plinth and the swatch tray, the warm light the left half and the spot light the cradle, drum and ring. `sunUnlinked` leaves the sun on every part.
const LINK_GROUND = ['plinth', 'swatch-tray', 'swatch-0', 'swatch-1', 'swatch-2', 'swatch-3'];
const LINK_LEFT = ['saddle', 'cradle', 'core-bezel', 'core', 'drum-mount', 'drum', 'brass-ring'];

function lightLinkScene({ sunUnlinked = false } = {}) {
  const recipe = plainPbrScene();
  recipe.environment = {
    ...recipe.environment,
    ...(sunUnlinked ? {} : { keyAffects: LINK_GROUND }),
    pointLights: [
      { position: [-0.14, 0.74, 0.46], color: [1.0, 0.74, 0.38], intensity: 2.6, radius: 0.34, affects: LINK_LEFT },
      { position: [2.35, 1.85, -1.65], color: [0.72, 0.84, 1.0], intensity: 3.8, radius: 0.55, affects: LINK_GROUND },
    ],
    spotLights: [{ position: [-0.3, 1.9, 0.9], direction: [0, -1, -0.45], color: [1, 0.95, 0.85], intensity: 14, angle: 0.5, penumbra: 0.3, affects: ['cradle', 'drum', 'brass-ring'] }],
  };
  return recipe;
}

// Auto exposure (#4361) on the plain scene. The defaults clamp at a limit on a dark frame, which a wrong meter would also reach, so each
// scene sets limits wide enough that the exposure each backend chooses sits strictly between them. The run prints both choices.
function autoExposureScene(autoExposure) {
  const recipe = plainPbrScene();
  recipe.effects = { ...recipe.effects, autoExposure: { minimum: 0.05, maximum: 16, ...autoExposure } };
  return recipe;
}

// Opaque water (#4364): a small sea with ocean foam, ripples, a colour ramp and glint, a rock that stands in the water and one that
// lies under it. The frame time is fixed, because the ripples, the swell and the sparkles move with it.
const WATER_TIME = 1.7;

function waterScene({ ramp = false, glint = false, plain = false } = {}) {
  const recipe = plainPbrScene();
  const water = { id: 'water', tag: 'water', color: [0.02, 0.05, 0.08], metallic: 0, roughness: 0.1 };
  if (!plain) Object.assign(water, { ripples: { strength: 0.8, speed: 1 }, foamWidth: 1.4, foamVeins: { amount: 0.6, scale: 1 }, foamColor: [0.9, 0.97, 1] });
  if (ramp) water.waterRamp = { colors: ['#0b3a52', '#1f7a8c', '#7fd1c9'], drivers: { height: 1, sun: 0.4 }, heightRange: [-0.4, 0.4], steps: 'soft', crestTint: { color: [0.8, 0.95, 1], strength: 0.3 } };
  if (glint) water.waterGlint = { edge: { threshold: 0.45 }, sparkle: { shape: 'star', size: 0.3, density: 0.4 } };
  recipe.geometries = [
    {
      id: 'sea', type: 'mesh', base: { type: 'box', bevel: 0.002 },
      edits: [
        { op: 'delete', select: { not: { normal: [0, 1, 0], maxAngle: 10 } } },
        { op: 'subdivide_edges', edges: { all: true }, cuts: 16 },
        { op: 'subdivide', levels: 2 },
        { op: 'set_position', position: { mul: [{ attr: 'position' }, [14, 1, 14]] } },
      ],
      stack: [{ op: 'ocean', axis: 'y', windSpeed: 9, direction: 100, choppiness: 1.6, size: 12, seed: 5, time: WATER_TIME, resolution: 5, foamMemory: 1 }],
    },
    { id: 'rock', type: 'box', bevel: 0.08, subdivisions: 1 },
  ];
  recipe.materials = [water, { id: 'stone', color: [0.34, 0.32, 0.3], metallic: 0, roughness: 0.8 }];
  recipe.nodes = [
    { id: 'sea', geometry: 'sea', material: 'water' },
    { id: 'rock-above', geometry: 'rock', material: 'stone', translation: [-1.4, 0.15, -0.6], scale: [0.9, 0.9, 0.9] },
    { id: 'rock-below', geometry: 'rock', material: 'stone', translation: [1.2, -0.7, 0.2], scale: [1.2, 0.5, 1.2] },
  ];
  // A motion track makes the recipe sampleable, so frame.time can be pinned; the sea keeps the same shape at every time.
  recipe.motion = { duration: 4, tracks: [{ kind: 'geometry', id: 'sea', property: 'oceanTime', keyframes: [{ time: 0, value: WATER_TIME }, { time: 4, value: WATER_TIME }] }] };
  recipe.camera = { eye: [0, 2.4, 6.5], target: [0, 0, -0.5], fov: 40, near: 0.1, far: 200 };
  recipe.environment = { world: true, ground: false, lightDirection: [-0.25, 0.42, -0.85], keyColor: [3.2, 3, 2.7], fillIntensity: 0.3, ambientIntensity: 0.32, viewTransform: 'aces' };
  recipe.shadow = { extent: 14, distance: 24, far: 40 };
  recipe.effects = { exposure: 1, bloom: { strength: 0 } };
  return recipe;
}

// A flat pond sets a water level and casts no sun shadow (castsShadow in src/renderer.js), so the bank around it stays lit.
function waterPondScene() {
  const recipe = waterScene({ plain: true });
  recipe.geometries = [{ id: 'sheet', type: 'box' }, { id: 'rock', type: 'box', bevel: 0.08, subdivisions: 1 }];
  recipe.materials[0] = { ...recipe.materials[0], waterPreset: 'river', turbidity: 0.5 };
  recipe.nodes = [
    { id: 'pond', geometry: 'sheet', material: 'water', scale: [6, 0.02, 6] },
    { id: 'bank', geometry: 'rock', material: 'stone', translation: [0, -0.8, 0], scale: [9, 0.2, 9] },
    { id: 'rock-above', geometry: 'rock', material: 'stone', translation: [-1.4, 0.15, -0.6], scale: [0.9, 0.9, 0.9] },
    { id: 'rock-below', geometry: 'rock', material: 'stone', translation: [1.2, -0.45, 0.4], scale: [1.2, 0.5, 1.2] },
  ];
  delete recipe.motion;
  return recipe;
}

// Look under the opaque sheet so the bed, rather than the top of the water, fills the frame.
function causticPond(intensity) {
  const recipe = waterPondScene();
  recipe.materials[0].caustics = { intensity, scale: 0.55, speed: 0.8, depthFade: 0.3 };
  recipe.nodes[0].castShadow = false;
  recipe.camera = { ...recipe.camera, eye: [2.4, -0.18, 2.6], target: [0, -0.68, 0] };
  return recipe;
}

// Sky visibility (#4490): the pond as a stone slab that casts no shadow, seen from beside it and a little below its top. The floor
// sky trace darkens the bank under the slab through geometry.skyVisibility, which the ambient light and the fill lights read.
function stoneSheetScene() {
  const recipe = waterPondScene();
  recipe.materials[0] = { id: 'water', color: [0.34, 0.32, 0.3], metallic: 0, roughness: 0.8 };
  recipe.nodes[0] = { ...recipe.nodes[0], castShadow: false };
  recipe.camera = { ...recipe.camera, eye: [5.5, -0.25, 4.5], target: [0, -0.6, 0] };
  return recipe;
}

// Area lights (#4362): `linked` limits the warm panel to the left half of the rig and the cool one to the plinth and the swatch tray, so the area bits of the part mask show.
// A warm panel from the front left and a cool one from the right, one of them facing away so its cosine term is zero for the rig.
// A portal panel marks a window and emits nothing, so it must change no pixel. `sunOff` leaves the panels as the key light.
function areaLightScene({ sunOff = false, portal = false, linked = false } = {}) {
  const recipe = plainPbrScene();
  recipe.environment = {
    ...recipe.environment,
    ...(sunOff ? { keyIntensity: 0, fillIntensity: 0.15 } : { keyIntensity: 0.35 }),
    areaLights: [
      { position: [-1.8, 2.4, 1.8], direction: [0.5, -0.8, -0.45], width: 2.4, height: 1.2, color: [1, 0.85, 0.7], intensity: 22, ...(linked ? { affects: LINK_LEFT } : {}) },
      { position: [2.6, 1.6, 1.2], direction: [-0.8, -0.3, -0.4], up: [0, 0, 1], width: 1.4, height: 2, color: [0.6, 0.75, 1], intensity: 16, ...(linked ? { affects: LINK_GROUND } : {}) },
      { position: [0, 2.8, -2.5], direction: [0, 0.3, 1], width: 3, height: 1, color: [1, 1, 1], intensity: 20, ...(portal ? { portal: true } : {}) },
    ],
  };
  return recipe;
}

// The bevel leaves a red rim and a green centre. The still must use the cut mesh, the moving version only the ranks.
function flushPanels(moving) {
  const recipe = {
    format: 'crucible.scene', schemaVersion: 1,
    environment: { resolveCoplanar: 'offset', ground: false },
    geometries: [{ id: 'wall', type: 'box', bevel: 0 }, { id: 'trim', type: 'box', bevel: 0.02 }],
    materials: [{ id: 'red', color: [0.6, 0.1, 0.1] }, { id: 'green', color: [0.1, 0.6, 0.1] }],
    nodes: [
      { id: 'panel', geometry: 'wall', material: 'red', translation: [0, 1, 0], scale: [1, 1, 0.1] },
      { id: 'detail', geometry: 'trim', material: 'green', translation: [0, 1, 0], scale: [1, 1, 0.1] },
    ],
    camera: { eye: [0.65, 1.35, 1.6], target: [0, 1, 0], fov: 45 },
  };
  if (moving) recipe.motion = { duration: 1, tracks: [{
    kind: 'node', id: 'detail', property: 'translation',
    keyframes: [{ time: 0, value: [0, 1, 0] }, { time: 1, value: [2, 1, 0] }],
  }] };
  return recipe;
}

// The bone puts the subdivided panel against the wall at the sampled time. Only its posed vertices are flush.
function skinnedPanels() {
  const recipe = flushPanels(true);
  recipe.geometries[1] = { id: 'trim', type: 'mesh', base: { type: 'box', bevel: 0, subdivisions: 2 } };
  recipe.armatures = [{ id: 'rig', bones: [{ name: 'root', parent: null, head: [0, 0, 0], tail: [0, 2, 0] }] }];
  recipe.nodes[1].skin = { armature: 'rig', preserveVolume: true };
  recipe.nodes[1].translation[0] = 2;
  recipe.motion.tracks[0] = {
    kind: 'node', id: 'root', property: 'translation',
    keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [-2, 0, 0] }],
  };
  return recipe;
}

function profileScene(kind) {
  const recipe = areaLightScene({ sunOff: true });
  if (kind !== 'spot') {
    recipe.environment.areaLights[0].ies = 'batwing';
    recipe.environment.areaLights[1].ies = 'narrow-spot';
  } else {
    recipe.environment.areaLights = [];
  }
  if (kind !== 'area') {
    recipe.environment.spotLights = [{
      position: [0, 2.8, 1.6], direction: [0, -1, -0.5], angle: 1, intensity: 36,
      color: [1, 0.7, 0.35], ies: { angles: [0, 12, 32, 75], candela: [0, 5, 1, 0] },
    }];
  }
  return recipe;
}

// Local light shadows (#4362): point lights (6 cube faces), spot lights (1 tile, with optional IES profile) and soft area lights (PCSS).
function localShadowScene(kind) {
  const recipe = plainPbrScene();
  recipe.environment = { ...recipe.environment, keyIntensity: 0, fillIntensity: 0, ambientIntensity: 0.15 };
  if (kind === 'point' || kind === 'mixed') {
    recipe.environment.pointLights = [{
      position: [-1.4, 1.5, 0.8], color: [1, 0.85, 0.65], intensity: 30, range: 12, castShadow: true,
    }];
  }
  if (kind === 'spot' || kind === 'mixed') {
    recipe.environment.spotLights = [{
      position: [1.6, 1.8, 1.1], direction: [-0.7, -0.75, -0.35], angle: 0.8, penumbra: 0.25,
      color: [0.75, 0.88, 1], intensity: 48, range: 14, castShadow: true, ies: 'downlight',
    }];
  }
  if (kind === 'area' || kind === 'mixed') {
    recipe.environment.areaLights = [{
      position: [-1.5, 1.6, 1.2], direction: [0.65, -0.7, -0.4], width: 1.6, height: 0.9,
      color: [1, 0.82, 0.68], intensity: 36, castShadow: true, ies: 'batwing',
    }];
  }
  return recipe;
}

// Additive and overlay parts (#4363). Two glowing additive panels cross in front of the rig, where they add over each other and
// over a blended blue sheet, and cast no shadow. The overlay variant turns the depth test off, so a blended sheet and an additive
// panel behind the drum and the core still draw on top, after every depth-tested part, as WebGL2 orders them. The effects
// variant keeps the default bloom and adds ambient occlusion, which read the frame the panels draw into.
function translucentPanelScene({ overlay = false, effects = false } = {}) {
  const recipe = plainPbrScene();
  recipe.materials.push(
    { id: 'glow-warm', color: [1, 0.55, 0.2], metallic: 0, roughness: 0.6, emission: 1.6, emissiveColor: [1, 0.5, 0.2], alphaMode: 'add', opacity: 0.55 },
    { id: 'glow-cool', color: [0.25, 0.6, 1], metallic: 0, roughness: 0.6, emission: 1.2, emissiveColor: [0.3, 0.6, 1], alphaMode: 'add', opacity: 0.7 },
    { id: 'tint', color: [0.2, 0.35, 0.9], metallic: 0, roughness: 0.3, alphaMode: 'blend', opacity: 0.45 },
  );
  if (overlay) for (const material of recipe.materials.slice(-3)) material.depthTest = false;
  const panel = (id, material, translation, scale) => ({ id, parent: 'rig', geometry: 'slab', material, translation, scale });
  recipe.nodes.push(
    panel('glow-a', 'glow-warm', overlay ? [-0.3, 0.55, -0.5] : [0.15, 0.55, 0.62], [0.9, 0.42, 0.02]),
    panel('glow-b', 'glow-cool', overlay ? [-0.75, 0.75, -0.4] : [0.5, 0.72, 0.7], [0.7, 0.36, 0.02]),
    panel('tint-sheet', 'tint', overlay ? [-0.2, 0.45, -0.7] : [-0.05, 0.48, 0.78], [0.8, 0.5, 0.02]),
  );
  // Close on the panels, so a wrong blend or order covers enough of the frame to show in the mean FLIP.
  recipe.camera = { ...recipe.camera, eye: [1.1, 0.95, 2.2], target: [-0.1, 0.5, 0] };
  if (effects) recipe.effects = { exposure: 1.06, ambientOcclusion: 0.8, ambientOcclusionRadius: 0.5 };
  return recipe;
}

// Blended panes (#4363): the panes alternate between two geometries, so they fall in two batches and every pane is its own run. The
// renderers must interleave the batches to draw the panes back to front. A pane count of 60 or more makes a run list longer than the
// 48 runs WebGL2 draws before it falls back to whole batches in mean depth order.
function blendOrderScene({ count = 9, materialCount = 3 } = {}) {
  const recipe = plainPbrScene();
  const colors = [[0.9, 0.18, 0.12], [0.12, 0.45, 0.9], [0.95, 0.8, 0.15]];
  recipe.geometries = [{ id: 'pane-0', type: 'box', bevel: 0.01 }, { id: 'pane-1', type: 'box', bevel: 0.012 }, { id: 'floor', type: 'box' }];
  recipe.materials = [
    { id: 'ground', color: [0.3, 0.3, 0.32], metallic: 0, roughness: 0.85 },
    ...Array.from({ length: materialCount }, (_, index) => ({ id: `glass-${index}`, color: colors[index], metallic: 0, roughness: 0.3, alphaMode: 'blend', opacity: 0.7 })),
  ];
  recipe.nodes = [
    { id: 'ground', geometry: 'floor', material: 'ground', translation: [0, -0.03, -2], scale: [8, 0.06, 9] },
    ...Array.from({ length: count }, (_, index) => ({
      id: `pane-${index}`,
      geometry: `pane-${index % 2}`,
      material: `glass-${index % materialCount}`,
      translation: [-2.4 + (index * 4.8) / Math.max(count - 1, 1), 0.7, -index * (6 / count)],
      scale: [1.1, 1.3, 0.04],
    })),
  ];
  recipe.camera = { eye: [0, 1.4, 7.5], target: [0, 0.7, -2], fov: 40, near: 0.1, far: 60 };
  recipe.environment = { ...recipe.environment, ground: false, pointLights: [] };
  delete recipe.motion;
  return recipe;
}

// Every material of the rig blended: the parts overlap in depth, so the order they draw in decides every overlap, and a part at opacity 1
// draws as a cutout first (src/glaze-webgpu-blend-pass.js). `shadows: false` leaves the tinted shadows out (#4363).
function blendRigScene({ opacity = 0.9, shadows = true } = {}) {
  const recipe = plainPbrScene();
  for (const material of recipe.materials) Object.assign(material, { alphaMode: 'blend', opacity });
  if (!shadows) for (const node of recipe.nodes) if (node.geometry) Object.assign(node, { castShadow: false, receiveShadow: false });
  return recipe;
}

// A pale block of opacity `blockOpacity` on a dark blended slab: at 1 the block is a cutout that hides the slab whatever the draw order (#4363).
function blendStackScene({ opacity = 0.9, blockOpacity = opacity } = {}) {
  const recipe = plainPbrScene();
  recipe.geometries = [{ id: 'slab', type: 'box', bevel: 0.02 }];
  recipe.materials = [
    { id: 'dark', color: [0.12, 0.14, 0.2], metallic: 0, roughness: 0.6, alphaMode: 'blend', opacity },
    { id: 'pale', color: [0.85, 0.82, 0.76], metallic: 0, roughness: 0.5, alphaMode: 'blend', opacity: blockOpacity },
  ];
  recipe.nodes = [
    { id: 'slab', geometry: 'slab', material: 'dark', translation: [0, 0.1, 0], scale: [3.6, 0.2, 2.4] },
    { id: 'block', geometry: 'slab', material: 'pale', translation: [-0.4, 0.55, 0], scale: [1.4, 0.7, 1.0] },
  ];
  recipe.camera = { eye: [2.6, 2.4, 4.4], target: [0, 0.4, 0], fov: 40, near: 0.1, far: 60 };
  recipe.environment = { ...recipe.environment, ground: false, pointLights: [] };
  delete recipe.motion;
  return recipe;
}

const SKIN_TIME = 1;

// A subdivided bar skinned to a two bone armature, bent by a motion track: skinning rewrites the drawn positions every frame (#4350).
function skinnedBarScene() {
  const bendAboutZ = degrees => [0, 0, Math.sin(degrees * Math.PI / 360), Math.cos(degrees * Math.PI / 360)];
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'block', type: 'mesh', base: { type: 'box', bevel: 0 }, stack: [{ op: 'subdivide', levels: 3 }] }],
    materials: [{ id: 'cloth', color: [0.55, 0.5, 0.45] }],
    armatures: [{ id: 'rig', bones: [
      { name: 'root', parent: null, head: [0, 0, 0], tail: [0, 1, 0] },
      { name: 'tip', parent: 'root', head: [0, 1, 0], tail: [0, 2, 0] },
    ] }],
    nodes: [{ id: 'bar', geometry: 'block', material: 'cloth', skin: { armature: 'rig' }, translation: [0, 1, 0], scale: [0.2 / 0.8492, 2 / 0.8492, 0.2 / 0.8492] }],
    camera: { eye: [0, 1.2, 4.5], target: [-0.4, 1, 0], fov: 45 },
    environment: { world: true, lightDirection: [0.58, 0.72, 0.44], keyColor: [2.6, 2.46, 2.26], fillIntensity: 0.26, ambientIntensity: 0.28 },
    effects: { exposure: 1.06, bloom: { strength: 0 } },
    motion: { duration: 2, tracks: [{ kind: 'node', id: 'tip', property: 'rotation', interpolation: 'SMOOTH', keyframes: [{ time: 0, value: bendAboutZ(0) }, { time: 1, value: bendAboutZ(90) }] }] },
  };
}

const MORPH_TIME = 1;

// A subdivided box whose top lifts by a shape key: a morph target adds its offsets to the positions on the GPU (#4350).
function morphedBoxScene() {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'face', type: 'mesh', base: { type: 'box', bevel: 0, subdivisions: 4 }, shapeKeys: [{ name: 'lift', offsets: [{ select: { tag: 'top' }, offset: [0.2, 0.7, 0] }] }] }],
    materials: [{ id: 'paint', color: [0.55, 0.5, 0.45] }],
    nodes: [{ id: 'head', geometry: 'face', material: 'paint', translation: [0, 0.5, 0] }],
    camera: { eye: [2.4, 1.6, 3.4], target: [0, 0.9, 0], fov: 40 },
    environment: { world: true, lightDirection: [0.58, 0.72, 0.44], keyColor: [2.6, 2.46, 2.26], fillIntensity: 0.26, ambientIntensity: 0.28 },
    effects: { exposure: 1.06, bloom: { strength: 0 } },
    motion: { duration: 2, tracks: [{ kind: 'morph', id: 'lift', property: 'weight', keyframes: [{ time: 0, value: 0 }, { time: MORPH_TIME, value: 1 }] }] },
  };
}

const PLAIN_SCENES = Object.freeze([
  { name: 'flush-cut', recipe: () => flushPanels(false) },
  { name: 'flush-moving', recipe: () => flushPanels(true) },
  { name: 'default-bloom', recipe: defaultBloomScene },
  { name: 'grade-vignette-grain', recipe: gradedScene },
  { name: 'aerial-fog', recipe: aerialFogScene },
  { name: 'plain-pbr', recipe: plainPbrScene },
  { name: 'plain-pbr-aces-side-light', recipe: plainMetalScene },
  { name: 'blend-tinted-shadows', recipe: tintedShadowScene },
  { name: 'pattern-box-mapped', recipe: patternScene },
  { name: 'plain-pbr-depth-of-field', recipe: depthOfFieldPlainScene },
  { name: 'plain-pbr-ambient-occlusion', recipe: () => ambientOcclusionPlainScene(0.8, 0.5) },
  { name: 'plain-pbr-ambient-occlusion-wide', recipe: () => ambientOcclusionPlainScene(1, 1.4) },
  { name: 'plain-pbr-auto-exposure', recipe: () => autoExposureScene({ key: 0.12 }) },
  // The frame before this one looks at the model from close, so the exposure steps from its value and the adapt path runs, not the snap.
  { name: 'plain-pbr-auto-exposure-adapting', recipe: () => autoExposureScene({ key: 0.12, speed: 1 }), warmup: { time: -0.5, eye: [-0.5, 0.8, 1.1], target: [0, 0.3, 0] } },
  { name: 'plain-pbr-auto-exposure-centre', recipe: () => autoExposureScene({ key: 0.12, metering: 'centre-weighted' }) },
  { name: 'dielectric-tint', recipe: () => specularScene(2) },
  { name: 'dielectric-off', recipe: () => specularScene(0) },
  { name: 'plain-pbr-clear-coat', recipe: clearCoatScene },
  { name: 'plain-pbr-clear-coat-studio', recipe: () => clearCoatScene({ studio: true }) },
  { name: 'plain-pbr-clear-coat-hdri', recipe: () => clearCoatScene({ hdri: 'studio-softbox' }) },
  { name: 'plain-pbr-sheen', recipe: sheenScene },
  { name: 'plain-pbr-sheen-studio', recipe: () => sheenScene({ studio: true }) },
  { name: 'plain-pbr-sheen-hdri', recipe: () => sheenScene({ hdri: 'studio-softbox' }) },
  { name: 'light-linking', recipe: lightLinkScene },
  { name: 'light-linking-sun-unlinked', recipe: () => lightLinkScene({ sunUnlinked: true }) },
  { name: 'subsurface', recipe: subsurfaceScene },
  { name: 'subsurface-back-lit', recipe: () => subsurfaceScene({ backLit: true }) },
  { name: 'subsurface-studio', recipe: () => subsurfaceScene({ studio: true, backLit: true }) },
  {
    name: 'subsurface-cascades',
    recipe: () => {
      const recipe = subsurfaceScene({ backLit: true });
      recipe.environment = { ...recipe.environment, shadowCascades: 3 };
      return recipe;
    },
  },
  { name: 'spot-profile', recipe: () => profileScene('spot') },
  { name: 'area-profile', recipe: () => profileScene('area') },
  { name: 'mixed-profiles', recipe: () => profileScene('mixed') },
  { name: 'local-shadows-point', recipe: () => localShadowScene('point') },
  { name: 'local-shadows-spot', recipe: () => localShadowScene('spot') },
  { name: 'local-shadows-area', recipe: () => localShadowScene('area') },
  { name: 'local-shadows-mixed', recipe: () => localShadowScene('mixed') },
  { name: 'area-lights', recipe: areaLightScene },
  { name: 'blend-order', recipe: blendOrderScene },
  { name: 'blend-order-rig', recipe: () => blendRigScene({ shadows: false }) },
  { name: 'blend-cutout-rig', recipe: () => blendRigScene({ opacity: 1 }) },
  { name: 'blend-cutout-stack', recipe: () => blendStackScene({ blockOpacity: 1 }) },
  { name: 'blend-order-many-runs', recipe: () => blendOrderScene({ count: 60, materialCount: 2 }) },
  { name: 'area-lights-only', recipe: () => areaLightScene({ sunOff: true }) },
  { name: 'area-lights-portal', recipe: () => areaLightScene({ portal: true }) },
  { name: 'area-lights-linked', recipe: () => areaLightScene({ linked: true }) },
  { name: 'cascades-hard', recipe: () => cascadeScene({ count: 3 }) },
  { name: 'cascades-hard-low-sun', recipe: () => cascadeScene({ count: 3, lightDirection: GRAZING_SUN }) },
  { name: 'cascades-soft-sun', recipe: () => cascadeScene({ sunAngularRadius: 0.08 }) },
  { name: 'cascades-soft-studio', recipe: () => cascadeScene({ sunAngularRadius: 0.05, studio: true }) },
  { name: 'cascades-soft-wide', recipe: () => cascadeScene({ count: 3, sunAngularRadius: 0.02, eye: [7.5, 4.2, 10.5] }) },
  // A shadow extent above 40 m switches three hard slices on by itself (effectiveShadowCascades), with a far slice of long depth range.
  { name: 'cascades-auto-extent', recipe: () => cascadeScene({ shadow: { extent: 48, distance: 115, near: 1, far: 240 }, eye: [3.6, 2.2, 5.2] }) },
  { name: 'cascades-soft-tint', recipe: () => cascadeScene({ sunAngularRadius: 0.08, tintedCaster: true }) },
  { name: 'skinned-bar-bent', recipe: skinnedBarScene, time: SKIN_TIME },
  { name: 'morphed-box-lifted', recipe: morphedBoxScene, time: MORPH_TIME },
  { name: 'thin-glass', recipe: thinGlassScene },
  { name: 'thin-glass-studio', recipe: () => thinGlassScene({ studio: true }) },
  { name: 'thin-glass-hdri', recipe: () => thinGlassScene({ hdri: 'studio-softbox' }) },
  { name: 'additive-panels', recipe: translucentPanelScene },
  { name: 'overlay-panels', recipe: () => translucentPanelScene({ overlay: true }) },
  { name: 'additive-panels-bloom-ao', recipe: () => translucentPanelScene({ effects: true }) },
  { name: 'water-plain', recipe: () => waterScene({ plain: true }), time: WATER_TIME },
  { name: 'water-foam-ripples', recipe: () => waterScene(), time: WATER_TIME },
  { name: 'water-ramp', recipe: () => waterScene({ ramp: true }), time: WATER_TIME },
  { name: 'water-glint', recipe: () => waterScene({ glint: true }), time: WATER_TIME },
  { name: 'water-pond', recipe: waterPondScene },
  { name: 'flush-water', recipe: () => {
    const recipe = waterPondScene();
    recipe.environment.resolveCoplanar = 'offset';
    recipe.nodes.push({ ...recipe.nodes[0], id: 'second-pond' });
    return recipe;
  } },
  { name: 'water-caustics', recipe: () => causticPond(4), patch: () => ({ frame: { time: WATER_TIME } }) },
  { name: 'water-caustics-off', recipe: () => causticPond(0), patch: () => ({ frame: { time: WATER_TIME } }) },
  { name: 'sky-visibility-under-slab', recipe: stoneSheetScene },
  { name: 'wet-damp', recipe: () => wetScene({ wetness: 0.35 }) },
  { name: 'wet-soaked-close', recipe: () => wetScene({ wetness: 1, close: true }) },
]);

// Wet ground on mapped surfaces: a UV colour map gives the road its stone heights from its tone, and the relief reads it at the shifted UV.
const WET_TEXTURE_SCENES = Object.freeze([
  { name: 'wet-tex-colour-close', textures: 'tex-colour', recipe: () => wetScene({ wetness: 0.8, close: true }) },
  { name: 'wet-tex-height-close', textures: 'tex-height', recipe: () => wetScene({ wetness: 0.9, close: true }) },
]);

// The plain scene with procedural texture maps (scripts/parity-backends-textures.js): one scene per map, and one with all five.
const TEXTURE_SCENES = Object.freeze(['tex-colour', 'tex-aux-maps', 'tex-ktx2-bc3', 'tex-ktx2-bc7', 'tex-normal', 'tex-normal-tangents', 'tex-metal-rough', 'tex-occlusion', 'tex-emissive', 'tex-light', 'tex-uv1-mask', 'tex-uv1-mixed', 'tex-uv1-baked', 'tex-uv1-detail-only', 'tex-uv1-detail', 'tex-uv1-detail-tangents', 'tex-uv1-primary-detail', 'tex-detail', 'tex-detail-only', 'tex-detail-tangents', 'tex-detail-only-tangents', 'tex-height-detail', 'tex-all', 'tex-height', 'tex-box-mask', 'tex-box-blend', 'tex-box-add', 'tex-blend']);

// Clip planes (#4362). The rig stands 1 m tall, so a plane at 0.55 m cuts the core, the drum and the ring open and their shadows with them.
// `clip-part-planes` also gives the drum planes of its own, which replace the renderer's, and exempts the core with an empty list.
const CLIP_HEIGHT = { normal: [0, -1, 0], constant: 0.55 };
const CLIP_PART_PLANES = [{ normal: [0.7071, 0, 0.7071], constant: 0.3 }, { normal: [0, -1, 0], constant: 0.7 }];

// Shadow parts (#4362). The sun map of the plain scene holds about 290 texels per metre, so a box level that is wrong by 3 mm is within one texel
// and the shadow draws from it. Its shadow differs from the part's own, so a backend that picks another level shows a different picture.
const BOX_SHADOW_PARTS = ['drum', 'brass-ring', 'core'];

// Camera motion blur (#4361) on the plain scene. The frame carries the camera of an earlier instant, as a clip or the MCP preview samples it,
// and the pass smears each pixel toward where its world point was then. The slide moves the eye sideways, so near parts streak further
// than far ones, and the turn only pans, so the whole frame smears alike and the longest streaks hit the limit.
const SLIDE_METRES = 0.4;

function slidePatch() {
  const eye = plainPbrScene().camera.eye.map((value, axis) => (axis === 0 ? value - SLIDE_METRES : value));
  return { frame: { previousCamera: { eye } } };
}

function turnPatch() {
  return { frame: { previousCamera: { target: [0.9, 0.5, 0] } } };
}

function motionBlurScene({ depthOfField = false } = {}) {
  const recipe = plainPbrScene();
  recipe.effects = { ...recipe.effects, motionBlur: { shutter: 0.2 }, ...(depthOfField ? { depthOfField: { blur: 0.8, focusDistance: 4.9 } } : {}) };
  return recipe;
}

/** Scenes that need renderer options or part fields a recipe cannot hold: name, recipe, and the `patch` the page applies on both backends. */
const PATCHED_SCENES = Object.freeze([
  {
    name: 'transparent-direct',
    recipe: plainPbrScene,
    patch: () => ({
      rendererOptions: { transparent: true, hdr: false, world: false, ground: false },
      partFields: [{ names: ['drum', 'brass-ring'], materialFields: { alphaMode: 'blend', opacity: 0.45 } }],
    }),
  },
  {
    name: 'transparent-direct-hdri',
    recipe: () => clearCoatScene({ hdri: 'studio-softbox' }),
    patch: () => ({
      rendererOptions: { transparent: true, hdr: false, ground: false, samples: 1 },
      partFields: [{ names: ['drum'], fields: { holdout: true } }, { names: ['plinth'], fields: { shadowCatcher: true } }],
    }),
  },
  {
    name: 'transparent-grade',
    recipe: gradedScene,
    patch: () => ({
      rendererOptions: { transparent: true, world: false, ground: false },
      frame: { fade: 0.32, monochrome: 0.5 },
      partFields: [{ names: ['drum', 'brass-ring'], materialFields: { alphaMode: 'blend', opacity: 0.45 } }],
    }),
  },
  {
    name: 'transparent-hdri',
    recipe: () => clearCoatScene({ hdri: 'studio-softbox' }),
    patch: () => ({
      rendererOptions: { transparent: true, ground: false },
      partFields: [{ names: ['drum'], fields: { holdout: true } }, { names: ['plinth'], fields: { shadowCatcher: true } }],
    }),
  },
  { name: 'wear-metal', recipe: plainPbrScene, patch: () => ({ partFields: [{ names: ['plinth', 'drum'], materialFields: { wear: { mask: 'edge' } } }] }) },
  {
    name: 'wear-dirt-coat',
    recipe: plainPbrScene,
    patch: () => ({ partFields: [{ names: ['plinth', 'drum', 'swatch-tray'], materialFields: {
      clearcoat: 0.9, wear: { mask: 'edge', metal: { color: [0.8, 0.48, 0.22] }, dirt: { mask: 'dust' } },
    } }] }),
  },
  {
    name: 'wear-wet-clipped',
    recipe: () => wetScene({ wetness: 0.75 }),
    patch: () => ({
      rendererOptions: { clipPlanes: [CLIP_HEIGHT] },
      partFields: [{ names: ['plinth', 'drum'], materialFields: { wear: { mask: 'edge', dirt: { mask: 'dust', threshold: 0.3 } } } }],
    }),
  },
  { name: 'terrain-clipped', recipe: plainPbrScene, patch: () => ({ rendererOptions: { clipPlanes: [CLIP_HEIGHT] }, partFields: [{ names: ['plinth', 'drum'], materialFields: { tag: 'terrain' } }] }) },
  { name: 'terrain-grain', recipe: plainPbrScene, patch: () => ({ partFields: [{ names: ['plinth', 'drum'], materialFields: { tag: 'terrain' } }] }) },
  { name: 'moss-cover', recipe: plainPbrScene, patch: () => ({ partFields: [{ names: ['plinth', 'drum'], materialFields: { moss: 0.63 } }] }) },
  {
    name: 'terrain-and-moss',
    recipe: plainPbrScene,
    patch: () => ({ partFields: [
      { names: ['plinth'], materialFields: { tag: 'terrain' } },
      { names: ['drum', 'swatch-tray', 'swatch-1'], materialFields: { moss: 0.7, mossColor: [0.14, 0.23, 0.035] } },
    ] }),
  },
  { name: 'benchmark-mode', recipe: plainPbrScene, patch: () => ({ rendererOptions: { benchmark: true, hdr: true, world: false, ground: false } }) },
  { name: 'reversed-depth-on', recipe: () => ambientOcclusionPlainScene(0.8, 0.5), patch: () => ({ rendererOptions: { reversedDepth: true } }) },
  { name: 'reversed-depth-off', recipe: plainPbrScene, patch: () => ({ rendererOptions: { reversedDepth: false } }) },
  { name: 'reversed-depth-dof', recipe: depthOfFieldPlainScene, patch: () => ({ rendererOptions: { reversedDepth: true } }) },
  { name: 'light-shading', recipe: plainPbrScene, patch: () => ({ rendererOptions: { shading: 'light' } }) },
  { name: 'light-shading-hdri', recipe: () => clearCoatScene({ hdri: 'studio-softbox' }), patch: () => ({ rendererOptions: { shading: 'light' } }) },
  { name: 'light-shading-cascades', recipe: () => cascadeScene({ count: 3 }), patch: () => ({ rendererOptions: { shading: 'light' } }) },
  { name: 'frame-flat-background', recipe: plainPbrScene, patch: () => ({ frame: { flatBackground: [0.04, 0.16, 0.32] } }) },
  { name: 'frame-dip-black', recipe: gradedScene, patch: () => ({ frame: { fade: 1 } }) },
  { name: 'frame-fade-monochrome', recipe: gradedScene, patch: () => ({ frame: { fade: 0.42, monochrome: 0.85 } }) },
  { name: 'frame-cinematic', recipe: gradedScene, patch: () => ({ frame: { cinematic: true } }) },
  {
    name: 'look-warm',
    recipe: () => {
      const recipe = gradedScene();
      recipe.environment.look = 'warm';
      return recipe;
    },
    patch: () => ({}),
  },
  {
    name: 'look-agx-high-contrast',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.environment.viewTransform = 'agx';
      recipe.environment.look = 'agx-high-contrast';
      return recipe;
    },
    patch: () => ({}),
  },
  {
    name: 'look-teal-orange',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.environment.look = 'teal-orange';
      return recipe;
    },
    patch: () => ({}),
  },
  {
    name: 'frame-linear-output',
    recipe: () => {
      const recipe = plainPbrScene();
      const neon = recipe.materials.find(material => material.emissiveColor);
      neon.emissiveColor = [1, 0.35, 0.1];
      neon.emission = 6;
      recipe.effects.bloom = { strength: 0.35, radius: 1, threshold: 1 };
      return recipe;
    },
    patch: () => ({ frame: { linearOutput: true } }),
  },
  {
    name: 'frame-overlay-title',
    recipe: () => {
      const recipe = gradedScene();
      recipe.environment.frameOverlay = {
        text: [
          { text: 'CRUCIBLE', font: 'inter', weight: 'bold', size: 0.1, tracking: 0.2, position: [0.5, 0.82], color: '#f4f1ea', opacity: 0.92 },
          { text: 'WEBGPU PARITY', font: 'jetbrains-mono', weight: 'regular', size: 0.045, tracking: 0.15, position: [0.5, 0.91], color: '#d0d7e2', opacity: 0.85 },
        ],
      };
      return recipe;
    },
    patch: () => ({ frame: { fade: 0.25 } }),
  },
  { name: 'depth-target-enabled', recipe: plainPbrScene, patch: () => ({ rendererOptions: { depth: true } }) },
  {
    name: 'bloom-keep-hue',
    recipe: () => {
      const recipe = plainPbrScene();
      const neon = recipe.materials.find(material => material.emissiveColor);
      neon.emissiveColor = [1, 0.02, 0.08];
      neon.emission = 8;
      recipe.effects.bloom = { strength: 0.8, radius: 4, threshold: 1, keepHue: true };
      return recipe;
    },
    patch: () => ({}),
  },
  { name: 'plain-pbr-motion-blur', recipe: motionBlurScene, patch: slidePatch },
  { name: 'plain-pbr-motion-blur-turn', recipe: motionBlurScene, patch: turnPatch },
  { name: 'plain-pbr-motion-blur-depth-of-field', recipe: () => motionBlurScene({ depthOfField: true }), patch: slidePatch },
  // A shutter with no earlier camera has no known motion, so both renderers draw the plain frame.
  { name: 'plain-pbr-motion-blur-no-previous-camera', recipe: motionBlurScene, patch: () => ({}) },
  // Built-in render passes (#4364): raw passes, lit/auxiliary passes, material.aov/aovMap/transmissionMap, wireframe and per-object motion blur.
  ...['albedo', 'normal', 'emission', 'objectId', 'diffuse', 'glossy', 'shadow', 'ao', 'mist', 'position', 'uv', 'volume', 'environment', 'cryptomatte', 'roughness', 'metallic', 'lighting', 'wireframe'].map(pass => ({
    name: `pass-${pass}`,
    recipe: plainPbrScene,
    patch: () => ({ frame: { pass } }),
  })),
  { name: 'pass-depth-range', recipe: plainPbrScene, patch: () => ({ frame: { pass: 'depth', passDepthRange: 12 } }) },
  {
    name: 'pass-velocity',
    recipe: plainPbrScene,
    patch: () => ({
      frame: { pass: 'velocity', previousCamera: { eye: [2.95, 1.58, 3.92] } },
      objectShift: { names: ['drum', 'brass-ring'], offset: [-0.35, 0.08, 0] },
    }),
  },
  {
    name: 'pass-aov',
    recipe: plainPbrScene,
    patch: () => ({
      frame: { pass: 'aov' },
      partFields: [
        { names: ['cradle', 'drum'], materialFields: { aov: [0.9, 0.35, 0.15] } },
        { names: ['plinth'], materialFields: { aov: [0.85, 0.9, 1], aovMap: 'checker' } },
      ],
    }),
  },
  {
    name: 'pass-transmission',
    recipe: () => thinGlassScene(),
    patch: () => ({
      frame: { pass: 'transmission' },
      partFields: [{ names: ['cradle'], materialFields: { transmissionMap: 'checker' } }],
    }),
  },
  {
    name: 'object-motion-blur',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.effects = { ...recipe.effects, motionBlur: { shutter: 0.25, objects: 1 } };
      return recipe;
    },
    patch: () => ({
      objectShift: { names: ['drum', 'brass-ring', 'cradle'], offset: [-0.45, 0.1, 0] },
    }),
  },
  {
    name: 'object-motion-blur-with-camera',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.effects = { ...recipe.effects, motionBlur: { shutter: 0.25, objects: 0.8 } };
      return recipe;
    },
    patch: () => ({
      frame: { previousCamera: { eye: [2.95, 1.58, 3.92] } },
      objectShift: { names: ['drum', 'brass-ring'], offset: [-0.4, 0.12, 0], autoObjectId: true },
    }),
  },
  { name: 'clip-renderer-plane', recipe: plainPbrScene, patch: () => ({ rendererOptions: { clipPlanes: [CLIP_HEIGHT] } }) },
  {
    name: 'clip-part-planes',
    recipe: plainPbrScene,
    patch: () => ({
      rendererOptions: { clipPlanes: [CLIP_HEIGHT] },
      partFields: [{ names: ['drum', 'brass-ring'], fields: { clipPlanes: CLIP_PART_PLANES } }, { names: ['core', 'core-bezel'], fields: { clipPlanes: [] } }],
    }),
  },
  // opacityBias (#4363) shifts the opacity before the blend: the blended sheet becomes almost solid and the additive panels fade.
  // A recipe cannot hold it, so the page sets it on each part's material.
  {
    name: 'opacity-bias',
    recipe: translucentPanelScene,
    patch: () => ({ partFields: [{ names: ['tint-sheet'], materialFields: { opacityBias: 0.4 } }, { names: ['glow-a', 'glow-b'], materialFields: { opacityBias: -0.3 } }] }),
  },
  { name: 'shadow-only', recipe: plainPbrScene, patch: () => ({ partFields: [{ names: ['drum'], fields: { shadowOnly: true } }] }) },
  {
    name: 'holdout-shadow-catcher',
    recipe: plainPbrScene,
    patch: () => ({ partFields: [{ names: ['swatch-tray'], fields: { holdout: true } }, { names: ['plinth'], fields: { shadowCatcher: true } }] }),
  },
  {
    name: 'dense-samples',
    recipe: plainPbrScene,
    patch: () => ({
      rendererOptions: { denseSamples: 1 },
      partFields: [{ names: ['drum'], fields: { denseMesh: true } }],
    }),
  },
  ...[0, 4].map(lodPixelError => ({
    name: 'lod-pixel-error-' + lodPixelError,
    recipe: plainPbrScene,
    patch: () => ({
      rendererOptions: { lodPixelError },
      partFields: [{ names: BOX_SHADOW_PARTS, fields: { lodsBox: 0.006, shadowLodsBox: 0.003 } }],
    }),
  })),
  { name: 'shadow-lods-box', recipe: plainPbrScene, patch: () => ({ partFields: [{ names: BOX_SHADOW_PARTS, fields: { shadowLodsBox: 0.003 } }] }) },
  {
    name: 'shadow-lods-box-cascades',
    recipe: () => cascadeScene({ count: 3 }),
    patch: () => ({ partFields: [{ names: BOX_SHADOW_PARTS, fields: { shadowLodsBox: 0.003 } }] }),
  },
  {
    name: 'tex-light-lods',
    recipe: plainPbrScene,
    textures: 'tex-light',
    patch: () => ({
      rendererOptions: { lodPixelError: 0.001 },
      partFields: [{ names: BOX_SHADOW_PARTS, fields: { lodsBox: 0.006 } }],
    }),
  },
  { name: 'tex-light-water', recipe: () => waterScene({ plain: true }), textures: 'tex-light-water', time: WATER_TIME, patch: () => ({}) },
  // Live geometry, vertex alpha, coloured water and additive water (#4364).
  {
    name: 'live-geometry-update',
    recipe: plainPbrScene,
    warmup: {},
    patch: () => ({
      partFields: [{ names: ['drum'], fields: { liveGeometry: true } }],
      liveStep: { names: ['drum'], liftY: 0.22, waveY: 0.04, waveZ: 0.08 },
    }),
  },
  {
    name: 'vertex-opacity-blend',
    recipe: translucentPanelScene,
    patch: () => ({
      partFields: [
        { names: ['tint-sheet'], fields: { vertexOpacityRamp: true }, materialFields: { opacity: 0.9 } },
        { names: ['glow-a'], fields: { vertexOpacityRamp: true }, materialFields: { alphaMode: 'mask', alphaCutoff: 0.5, opacity: 1 } },
      ],
    }),
  },
  {
    name: 'vertex-color-alpha',
    recipe: translucentPanelScene,
    patch: () => ({
      partFields: [
        { names: ['tint-sheet'], fields: { colorAlphaRamp: true }, materialFields: { opacity: 0.9 } },
        { names: ['glow-a'], fields: { colorAlphaRamp: true }, materialFields: { alphaMode: 'mask', alphaCutoff: 0.45, opacity: 1 } },
      ],
    }),
  },
  {
    name: 'water-vertex-colors',
    recipe: waterPondScene,
    patch: () => ({
      partFields: [{ names: ['pond'], fields: { vertexColorRamp: true } }],
    }),
  },
  {
    name: 'water-additive',
    recipe: waterPondScene,
    patch: () => ({
      partFields: [{ names: ['pond'], materialFields: { alphaMode: 'add', opacity: 0.65, ripples: { strength: 0.6, speed: 1 } } }],
    }),
  },
  // Armor override, normal inspection, hair fibres, fire/smoke with explosionProgress, and exploded-view assembly (#4363).
  {
    name: 'tag-armor',
    recipe: plainPbrScene,
    patch: () => ({
      partFields: [{ names: ['drum', 'core'], materialFields: { tag: 'armor' } }],
      frame: { armorColor: [0.22, 0.48, 0.72], armorSurface: [0.78, 0.24] },
    }),
  },
  {
    name: 'frame-inspection',
    recipe: plainPbrScene,
    patch: () => ({ frame: { inspection: true } }),
  },
  {
    name: 'tag-hair',
    recipe: plainPbrScene,
    patch: () => ({
      partFields: [{ names: ['drum', 'core'], materialFields: { tag: 'hair', color: [0.42, 0.24, 0.14], roughness: 0.35 } }],
    }),
  },
  {
    name: 'tag-fire-smoke',
    recipe: plainPbrScene,
    patch: () => ({
      partFields: [
        { names: ['core'], materialFields: { tag: 'fire', emission: 6 } },
        { names: ['drum'], materialFields: { tag: 'smoke', color: [0.35, 0.34, 0.38] } },
      ],
      environment: { explosionCenter: [0, 0.2, 0] },
      frame: { time: 1.25, explosionProgress: 0.55 },
    }),
  },
  {
    name: 'part-assembly',
    recipe: plainPbrScene,
    patch: () => ({
      partFields: [
        { names: ['drum', 'brass-ring'], fields: { assembly: { offset: [0.45, 0.35, -0.2], detailOffset: [0, 0.25, 0.15] } } },
        { names: ['core'], fields: { assembly: { offset: [-0.4, 0.2, 0.25] } } },
      ],
      frame: { assemblyAmount: 0.7 },
    }),
  },
  // Blended (refractive) water, contact foam, planar water reflections and standing-water puddles (#4364, #4363).
  {
    name: 'water-blended',
    recipe: () => {
      const recipe = waterPondScene();
      recipe.materials[0] = { ...recipe.materials[0], alphaMode: 'blend', opacity: 0.38 };
      return recipe;
    },
    patch: () => ({}),
  },
  {
    name: 'water-contact-foam',
    recipe: () => {
      const recipe = waterPondScene();
      recipe.materials[0] = {
        ...recipe.materials[0],
        alphaMode: 'blend',
        opacity: 0.45,
        contactFoam: { width: 12, hardness: 0.85, noise: 0.35, drift: 0.4, rim: true, color: [0.95, 0.98, 1] },
      };
      return recipe;
    },
    patch: () => ({}),
  },
  {
    name: 'water-reflection-lake',
    recipe: () => {
      const recipe = waterPondScene();
      recipe.nodes.push({ id: 'beacon', geometry: 'rock', material: 'stone', translation: [0.4, 0.9, -1.6], scale: [0.8, 1.8, 0.8] });
      recipe.camera = { ...recipe.camera, eye: [2.8, 1.8, 4.2], target: [0, 0.2, -0.4] };
      return recipe;
    },
    patch: () => ({ waterReflection: true }),
  },
  {
    name: 'water-reflection-blended',
    recipe: () => {
      const recipe = waterPondScene();
      recipe.materials[0] = {
        ...recipe.materials[0],
        alphaMode: 'blend',
        opacity: 0.45,
        contactFoam: { width: 10, hardness: 0.8, noise: 0.3, drift: 0.25, rim: true, color: [0.94, 0.97, 1] },
      };
      recipe.nodes.push({ id: 'beacon', geometry: 'rock', material: 'stone', translation: [0.4, 0.9, -1.6], scale: [0.8, 1.8, 0.8] });
      recipe.camera = { ...recipe.camera, eye: [2.8, 1.8, 4.2], target: [0, 0.2, -0.4] };
      return recipe;
    },
    patch: () => ({ waterReflection: true }),
  },
  {
    name: 'water-reflection-floor',
    recipe: () => {
      const recipe = plainPbrScene();
      const plinth = recipe.materials.find(material => material.id === 'graphite');
      Object.assign(plinth, { roughness: 0.08, metallic: 0.05 });
      const plinthNode = recipe.nodes.find(node => node.id === 'plinth');
      if (plinthNode) {
        plinthNode.translation = [0, 0.12, 0];
        plinthNode.scale = [6, 0.08, 6];
      }
      recipe.camera = { ...recipe.camera, eye: [1.9, 1.1, 2.6], target: [0, 0.35, 0] };
      return recipe;
    },
    patch: () => ({ waterReflection: true }),
  },
  {
    name: 'puddles-height',
    recipe: () => {
      const recipe = wetScene({ wetness: 0.9 });
      recipe.environment = { ...recipe.environment, puddles: { coverage: 0.85, from: 'height' } };
      const plinthNode = recipe.nodes.find(node => node.id === 'plinth');
      if (plinthNode) {
        plinthNode.translation = [0, 0.12, 0];
        plinthNode.scale = [6, 0.08, 6];
      }
      recipe.camera = { ...recipe.camera, eye: [1.8, 1.05, 2.5], target: [0, 0.25, 0] };
      return recipe;
    },
    patch: () => ({}),
  },
  {
    name: 'puddles-cavity',
    recipe: () => {
      const recipe = wetScene({ wetness: 0.9 });
      recipe.environment = { ...recipe.environment, puddles: { coverage: 0.85, from: 'cavity' } };
      const plinthNode = recipe.nodes.find(node => node.id === 'plinth');
      if (plinthNode) {
        plinthNode.translation = [0, 0.12, 0];
        plinthNode.scale = [6, 0.08, 6];
      }
      recipe.camera = { ...recipe.camera, eye: [1.8, 1.05, 2.5], target: [0, 0.25, 0] };
      return recipe;
    },
    textures: 'tex-all',
    patch: () => ({}),
  },
  {
    name: 'puddles-mask',
    recipe: () => {
      const recipe = wetScene({ wetness: 0.9 });
      recipe.environment = { ...recipe.environment, puddles: { coverage: 0.85, from: 'mask', mask: 'a'.repeat(64) } };
      const plinthNode = recipe.nodes.find(node => node.id === 'plinth');
      if (plinthNode) {
        plinthNode.translation = [0, 0.12, 0];
        plinthNode.scale = [6, 0.08, 6];
      }
      recipe.camera = { ...recipe.camera, eye: [1.8, 1.05, 2.5], target: [0, 0.25, 0] };
      return recipe;
    },
    patch: () => ({ puddleMaskId: 'a'.repeat(64) }),
  },
  // Surface cover, material layers, layerMaps and splat terrain (#4363).
  {
    name: 'surface-cover-snow',
    recipe: plainPbrScene,
    patch: () => ({
      partFields: [
        {
          names: ['drum', 'plinth', 'cradle'],
          materialFields: {
            clearcoat: 0.8,
            clearcoatRoughness: 0.15,
            surfaceCover: { output: 'slope', edge: 0.55, softness: 0.08, noise: { scale: 2.5, amount: 0.35, seed: 3 }, color: [0.92, 0.95, 0.98], roughness: 0.85 },
          },
        },
      ],
    }),
  },
  {
    name: 'surface-cover-height',
    recipe: plainPbrScene,
    patch: () => ({
      partFields: [
        {
          names: ['cradle', 'drum', 'plinth'],
          materialFields: {
            surfaceCover: { output: 'height', range: [0.1, 1.1], edge: 0.5, softness: 0.1, color: [0.22, 0.38, 0.18], roughness: 0.9 },
          },
        },
      ],
    }),
  },
  {
    name: 'layer-aniso-irid',
    recipe: translucentPanelScene,
    patch: () => ({
      partFields: [
        { names: ['drum', 'brass-ring'], materialFields: { metallic: 0.95, roughness: 0.25, anisotropy: 0.85, anisotropyRotation: 0.6 } },
        { names: ['plinth', 'cradle'], materialFields: { metallic: 0.2, roughness: 0.2, iridescence: 1, iridescenceIor: 1.5, iridescenceThickness: 420 } },
        { names: ['core'], materialFields: { emission: 2.5, emissiveColor: [0.3, 0.8, 1], emissionFresnel: 1.6, emissionMask: { axis: 'y', from: -0.2, to: 0.25 } } },
        { names: ['tint-sheet'], materialFields: { softEdge: 1.4, opacity: 0.85 } },
      ],
    }),
  },
  {
    name: 'layer-maps-coat',
    recipe: plainPbrScene,
    patch: () => ({
      partFields: [
        { names: ['drum', 'plinth'], materialFields: { clearcoat: 1, clearcoatRoughness: 0.4, layerMapsPreset: 'coat' } },
        { names: ['cradle'], materialFields: { normalTransformPreset: true } },
      ],
    }),
  },
  {
    name: 'layer-maps-sheen-aniso',
    recipe: plainPbrScene,
    patch: () => ({
      partFields: [
        { names: ['plinth', 'cradle'], materialFields: { sheenColor: [0.9, 0.7, 0.5], sheenRoughness: 0.6, layerMapsPreset: 'sheen' } },
        { names: ['drum', 'brass-ring'], materialFields: { metallic: 0.9, roughness: 0.28, anisotropy: 0.9, anisotropyRotation: 0.4, layerMapsPreset: 'aniso' } },
      ],
    }),
  },
  {
    name: 'splat-terrain',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.geometries = [{ id: 'ground', type: 'box' }];
      recipe.materials = [{ id: 'terrain', color: [1, 1, 1], metallic: 0, roughness: 0.85 }];
      recipe.nodes = [{ id: 'hill', geometry: 'ground', material: 'terrain' }];
      recipe.camera = { eye: [2.6, 2.3, 3.1], target: [0, 0.25, 0], fov: 42, near: 0.1, far: 40 };
      recipe.environment = { ...recipe.environment, ground: false, world: true, pointLights: [] };
      delete recipe.motion;
      return recipe;
    },
    patch: () => ({
      partFields: [{ names: ['hill'], fields: { hillMesh: true }, materialFields: { splatPreset: true } }],
    }),
  },
  // Foliage, grass, impostor tags, windScale, frame.wind and seamless loops (#4363).
  {
    name: 'tag-foliage-wind',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.environment.world = true;
      return recipe;
    },
    patch: () => ({
      partFields: [
        { names: ['drum', 'core'], fields: { skyVisibilityRamp: true }, materialFields: { tag: 'foliage', color: [0.24, 0.44, 0.16], roughness: 0.75, doubleSided: true, windScale: 0.7 } },
      ],
      frame: { time: 1.4, wind: 0.85 },
    }),
  },
  {
    name: 'tag-grass-wind',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.environment.world = true;
      return recipe;
    },
    patch: () => ({
      partFields: [
        { names: ['drum'], materialFields: { tag: 'grass', color: [0.26, 0.48, 0.14], roughness: 0.8, windScale: 1.2 } },
        { names: ['core'], fields: { stripUvs: true }, materialFields: { tag: 'grass', color: [0.22, 0.44, 0.12], roughness: 0.8 } },
      ],
      frame: { time: 1.1, wind: 0.9 },
    }),
  },
  {
    name: 'tag-impostor',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.environment.world = true;
      return recipe;
    },
    patch: () => ({
      partFields: [
        { names: ['drum'], fields: { impostorCard: { radius: 0.48, centerHeight: 0.55 } }, materialFields: { tag: 'impostor', color: [0.9, 0.95, 0.85], roughness: 0.75, alphaMode: 'mask', alphaCutoff: 0.45 } },
      ],
      frame: { time: 0.9, wind: 0.6 },
    }),
  },
  {
    name: 'seamless-loop-wind-sky',
    recipe: () => waterScene({ plain: true }),
    patch: () => ({
      partFields: [
        { names: ['rock-above'], materialFields: { tag: 'foliage', color: [0.25, 0.46, 0.18], roughness: 0.75, windScale: 0.9 } },
      ],
      frame: { time: 1.7, wind: 0.8, loop: { seconds: 4 } },
    }),
  },
  // Full glass, liquid and foam parity (#4363).
  { name: 'thick-glass', recipe: () => thickGlassScene(), patch: () => ({}) },
  { name: 'thick-glass-nested', recipe: () => thickGlassScene({ nested: true }), patch: () => ({}) },
  { name: 'thick-glass-layered', recipe: () => thickGlassScene({ layered: true }), patch: () => ({}) },
  {
    name: 'glass-medium-continues',
    recipe: () => thickGlassScene(),
    patch: () => ({ partFields: [{ names: ['cradle'], materialFields: { mediumContinues: true } }] }),
  },
  { name: 'glass-rough', recipe: () => thickGlassScene({ roughness: 0.34 }), patch: () => ({}) },
  {
    name: 'glass-combos',
    recipe: () => thickGlassScene({ roughness: 0.12 }),
    textures: 'tex-metal-rough',
    patch: () => ({
      rendererOptions: { clipPlanes: [CLIP_HEIGHT] },
      partFields: [{ names: ['cradle'], fields: { vertexColorRamp: true }, materialFields: { alphaMode: 'blend', opacity: 0.55, metallic: 0.65, dispersion: 0.4 } }],
    }),
  },
  {
    name: 'glass-probe',
    recipe: () => thickGlassScene({ roughness: 0.08 }),
    patch: () => ({
      partFields: [{ names: ['cradle'], materialFields: { environmentProbe: 'room' } }],
    }),
  },
  {
    name: 'glass-sdr-single-sample',
    recipe: () => thickGlassScene(),
    patch: () => ({
      rendererOptions: { hdr: false, samples: 1, shading: 'light' },
    }),
  },
  {
    name: 'glass-skinned-bent',
    recipe: skinnedBarScene,
    time: SKIN_TIME,
    patch: () => ({
      partFields: [{ names: ['bar'], materialFields: { color: [0.85, 0.95, 1], roughness: 0.05, transmission: 1, ior: 1.5, thickness: 0.28, attenuationColor: [0.6, 0.85, 1], attenuationDistance: 0.7 } }],
    }),
  },
  {
    name: 'glass-morphed-lifted',
    recipe: morphedBoxScene,
    time: MORPH_TIME,
    patch: () => ({
      partFields: [{ names: ['panel'], materialFields: { color: [0.9, 0.95, 1], roughness: 0.06, transmission: 1, ior: 1.5, thickness: 0.3, attenuationColor: [0.7, 0.9, 1], attenuationDistance: 0.8 } }],
    }),
  },
  {
    name: 'glass-additive-through',
    recipe: glassAdditiveScene,
    patch: () => ({
      partFields: [{ names: ['beam-through'], materialFields: { throughGlass: true } }],
    }),
  },
  {
    name: 'tag-liquid-foam',
    recipe: liquidFoamScene,
    patch: () => ({}),
  },
  // Installed passes parity (#4364): mesh blend, pixel grid, and line art (outlines, hatch, nodes, polylines, toon).
  {
    name: 'pass-mesh-blend',
    recipe: plainPbrScene,
    patch: () => ({
      partFields: [
        { names: ['drum', 'cradle'], fields: { blend: { radius: 0.25 } } },
      ],
    }),
  },
  {
    name: 'pass-pixel-grid-ortho',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.camera = { eye: [2.43, 1.87, 3.61], target: [0.05, 0.35, 0], up: [0, 1, 0], projection: 'orthographic', orthoScale: 3.6 };
      return recipe;
    },
    patch: () => ({
      pixelGrid: { width: 160, height: 90, pad: 2 },
    }),
  },
  {
    name: 'pass-pixel-grid-perspective',
    recipe: plainPbrScene,
    patch: () => ({
      pixelGrid: { width: 192, height: 108, pad: 2 },
    }),
  },
  {
    name: 'pass-line-art-outlines',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.environment = { ...recipe.environment, lines: { width: 2, color: [0.02, 0.02, 0.02], boundaries: true, creaseAngle: 35, depthJump: 0.08 } };
      return recipe;
    },
    patch: () => ({}),
  },
  // Global volume fog with sun shafts, point/spot light scattering and glow (#4363).
  {
    name: 'volume-fog-basic',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.environment = {
        ...recipe.environment,
        lightDirection: [-2.4, 2.2, -2.5],
        pointLights: [{ position: [-1.1, 1.35, 0.3], color: [1.0, 0.62, 0.25], intensity: 4.5, radius: 0.25, range: 6 }],
        spotLights: [{ position: [1.3, 2.3, 0.4], direction: [-0.48, -0.86, -0.16], color: [0.45, 0.78, 1.0], intensity: 6.5, angle: 0.42, penumbra: 0.3, range: 7 }],
      };
      return recipe;
    },
    patch: () => ({
      rendererOptions: { depth: true },
      frame: { time: 1.5 },
      environment: {
        volumeFog: {
          density: 0.14,
          minimum: [-6, 0, -6],
          maximum: [6, 5, 6],
          color: [0.85, 0.88, 0.94],
          ambient: [0.05, 0.06, 0.08],
          steps: 24,
          anisotropy: 0.55,
          noiseAmount: 0.45,
          noiseScale: 0.65,
          heightFalloff: 3.2,
          glow: 0.8,
        },
      },
    }),
  },
  // Volume fog with 2D height/flow field, detail octaves/warp/contrast, multi-scatter, surface transmittance and 3D fogSkyVisibility (#4363).
  {
    name: 'volume-fog-detail-field',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.environment = { ...recipe.environment, lightDirection: [-2.5, 2.6, -1.8] };
      return recipe;
    },
    patch: () => ({
      rendererOptions: { depth: true },
      frame: { time: 2.2 },
      fogSkyVisibility: true,
      fogField: true,
      environment: {
        volumeFog: {
          density: 0.18,
          minimum: [-5, 0, -5],
          maximum: [5, 4.5, 5],
          color: [0.88, 0.84, 0.78],
          ambient: [0.04, 0.045, 0.055],
          steps: 24,
          anisotropy: 0.5,
          noiseAmount: 0.6,
          noiseScale: 0.55,
          profile: 'smoothstep',
          profileSoftness: 0.25,
          flowStrength: 0.6,
          flowPeriod: 4,
          detailOctaves: 3,
          detailAmount: 0.65,
          warp: 0.45,
          contrast: 1.35,
          scatterOctaves: 3,
          multiScatter: 0.55,
          multiExtinction: 0.5,
          multiAnisotropy: 0.5,
          keyTransmittance: 0.8,
          surfaceTransmittance: 0.7,
          beamRadius: 0.35,
        },
      },
    }),
  },
  // Overlapping box and sphere local volumes with fractal noise, emission ramp, scattering, surface shadow + emission mask and background blur (#4363).
  {
    name: 'local-volumes-shapes',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.materials[0].emission = 2.2;
      recipe.materials[0].emissiveColor = [1.0, 0.45, 0.12];
      return recipe;
    },
    patch: () => ({
      rendererOptions: { depth: true },
      environment: {
        localVolumes: [
          {
            shape: 'box',
            center: [-0.45, 0.95, 0.25],
            size: [1.8, 1.4, 1.4],
            falloff: 0.45,
            density: 0.9,
            absorption: [0.85, 0.88, 0.92],
            scatter: 0.75,
            noiseAmount: 0.55,
            noiseScale: 1.8,
            noiseOctaves: 3,
            castShadow: true,
            shadowDetail: true,
            blur: 0.65,
            steps: 20,
          },
          {
            shape: 'sphere',
            center: [0.45, 1.05, 0.1],
            radius: 0.85,
            falloff: 0.55,
            density: 0.8,
            absorption: [0.7, 0.75, 0.85],
            emissionStrength: 0.9,
            emissionRamp: { source: 'density', range: [0.05, 1], stops: [[0.8, 0.18, 0.04], [1.0, 0.75, 0.25]] },
            scatter: 0.5,
            noiseAmount: 0.4,
            noiseScale: 2.2,
            steps: 18,
          },
        ],
      },
    }),
  },
  // 3D grid local volume with blackbody fire, fire point light (lightsScene), pre-bloom composite, grid detail and velocity motion blur (#4363).
  {
    name: 'local-volumes-grid-fire',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.effects = { exposure: 1.05, bloom: { strength: 0.35, threshold: 0.9, radius: 1.4 } };
      return recipe;
    },
    patch: () => ({
      rendererOptions: { depth: true },
      volumeGridId: 'parity-fire-grid',
      environment: {
        volumeShutter: 0.08,
        localVolumes: [
          {
            shape: 'grid',
            grid: 'parity-fire-grid',
            center: [0.0, 1.05, 0.15],
            size: [1.6, 1.8, 1.6],
            density: 1.6,
            absorption: [0.9, 0.92, 0.95],
            emission: [0.9, 0.35, 0.05],
            emissionStrength: 1.2,
            temperatureScale: 2800,
            blackbodyIntensity: 0.85,
            scatter: 0.65,
            castShadow: true,
            lightsScene: true,
            noiseAmount: 0.35,
            noiseScale: 3.0,
            steps: 28,
          },
        ],
      },
    }),
  },
  // Procedural 3D cloud bank with field sun disc and cloud light depths (#4363).
  {
    name: 'local-volumes-cloud',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.camera = { ...recipe.camera, eye: [0, 1.1, 4.4], target: [0, 2.2, -2.0] };
      recipe.environment = { ...recipe.environment, lightDirection: [0.2, 0.45, -0.88] };
      return recipe;
    },
    patch: () => ({
      rendererOptions: { depth: true },
      environment: {
        localVolumes: [
          {
            shape: 'grid',
            cloud: { layout: 'field', seed: 7, coverage: 0.62, resolution: 32 },
            center: [0, 2.6, -2.5],
            size: [9, 3, 9],
            density: 0.7,
            absorption: [0.92, 0.94, 0.98],
            scatter: 0.95,
            scatterOctaves: 3,
            anisotropy: 0.65,
            noiseAmount: 0.4,
            noiseScale: 1.2,
            steps: 24,
          },
        ],
      },
    }),
  },
  // Closed mesh local volume (fit: 'mesh') using the non-convex cradle shell (#4363).
  {
    name: 'local-volumes-mesh',
    recipe: () => plainPbrScene(),
    patch: () => ({
      rendererOptions: { depth: true },
      partFields: [{ names: ['cradle'], fields: { shadowOnly: true, castShadow: false } }],
      environment: {
        localVolumes: [
          {
            shape: 'mesh',
            part: 'cradle',
            fit: 'mesh',
            density: 1.4,
            absorption: [0.35, 0.75, 0.95],
            emission: [0.18, 0.65, 1.0],
            emissionStrength: 0.9,
          },
        ],
      },
    }),
  },
  // Volumetric explosion post step after tone mapping (#4363).
  {
    name: 'volume-explosion',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.camera = { ...recipe.camera, eye: [0, 10, 34], target: [0, 11, 0], fov: 45 };
      recipe.effects = { exposure: 1.0, vignette: 0.14, bloom: { strength: 0 } };
      return recipe;
    },
    patch: () => ({
      frame: { time: 1.2, volumeExplosion: true, explosionProgress: 0.72 },
    }),
  },
  {
    name: 'pass-line-art-darken-hatch',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.environment = {
        ...recipe.environment,
        lines: {
          width: 2,
          colorMode: 'darken',
          darkenFactor: 0.45,
          silhouetteSide: 'front',
          convexHighlight: 0.35,
          hatch: { density: 16, angle: 45, width: 1.2, cross: true, threshold: 0.55 },
        },
      };
      return recipe;
    },
    patch: () => ({}),
  },
  {
    name: 'pass-line-art-nodes-polylines',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.environment = {
        ...recipe.environment,
        lines: {
          width: 1.8,
          color: [0.03, 0.03, 0.04],
          nodes: {
            plinth: { lines: false },
            cradle: { silhouetteOnly: true, color: [0.75, 0.12, 0.08] },
          },
          polylines: [
            { points: [[-1.1, 0.85, 0.2], [0, 1.35, 0.2], [1.1, 0.85, 0.2]], color: [0.95, 0.2, 0.1], width: 2.5, style: 'solid', depthTest: true },
            { points: [[-1.2, 0.5, 0.8], [1.2, 0.5, 0.8]], color: [0.1, 0.55, 0.95], width: 2.5, style: 'dashed', dashLength: 12, gapLength: 6, depthTest: false },
            { points: [[-1.0, 0.2, 0.9], [1.0, 0.2, 0.9]], color: [0.1, 0.75, 0.35], width: 3, style: 'dotted', gapLength: 8, depthTest: false },
            { points: [[-0.9, 1.05, -0.2], [0.9, 1.05, -0.2]], color: [0.95, 0.72, 0.1], width: 1.8, style: 'double', gapLength: 4, depthTest: true },
          ],
        },
      };
      return recipe;
    },
    patch: () => ({}),
  },
  {
    name: 'pass-line-art-toon',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.environment = { ...recipe.environment, lines: { width: 1.8, toon: 4 } };
      return recipe;
    },
    patch: () => ({}),
  },
  {
    name: 'pass-combo-blend-lines-grid',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.environment = { ...recipe.environment, lines: { width: 1.5, creaseAngle: 35 } };
      return recipe;
    },
    patch: () => ({
      partFields: [{ names: ['drum', 'cradle'], fields: { blend: { radius: 0.2 } } }],
      pixelGrid: { width: 240, height: 135, pad: 2 },
    }),
  },
  // User post-process passes (`installUserPasses`, `postPasses`) on WebGPU (#4364).
  {
    name: 'user-pass-grade-tint',
    recipe: plainPbrScene,
    patch: () => ({
      frame: { time: 0.5, passTime: 1.25 },
      postPassesAntialias: 'fxaa',
      postPasses: [{
        name: 'grade-tint',
        uniforms: {
          tint: [1.08, 0.96, 0.88],
          strength: 0.65,
          mode: { type: 'int', value: 1 },
        },
        fragment: `vec4 userPass(vec2 uv) {
          vec4 base = texture(sceneColor, uv);
          float pulse = 0.5 + 0.5 * sin(time * 2.0 + uv.x * 3.14159);
          float eyeFactor = clamp(length(cameraEye) * 0.08, 0.0, 0.25);
          vec3 graded = base.rgb * tint;
          if (mode == 1) {
            graded = mix(base.rgb, graded, strength * (0.8 + 0.2 * pulse));
          }
          float scan = 0.96 + 0.04 * sin(gl_FragCoord.y * 0.5);
          return vec4(clamp(graded * scan + vec3(eyeFactor * 0.05), 0.0, 1.0), 1.0);
        }`,
      }],
    }),
  },
  {
    name: 'user-pass-depth-normal',
    recipe: plainPbrScene,
    patch: () => ({
      postPassesAntialias: 'off',
      postPasses: [{
        name: 'depth-normal',
        needs: ['normal'],
        fragment: `vec4 userPass(vec2 uv) {
          vec3 base = texture(sceneColor, uv).rgb;
          float d = depthAt(uv);
          if (d >= 0.9999) return vec4(base, 1.0);
          vec3 wn = worldNormalAt(uv);
          vec3 exact = normalAt(uv);
          vec3 wp = worldPointAt(uv);
          float rim = clamp(1.0 - max(dot(exact, normalize(cameraEye - wp)), 0.0), 0.0, 1.0);
          float agree = clamp(dot(wn, exact) * 0.5 + 0.5, 0.0, 1.0);
          vec3 shaded = mix(base, exact * 0.5 + 0.5, 0.45) * (0.75 + 0.25 * agree);
          return vec4(clamp(shaded + vec3(0.25, 0.18, 0.1) * rim * rim, 0.0, 1.0), 1.0);
        }`,
      }],
    }),
  },
  {
    name: 'user-pass-object-slots',
    recipe: () => {
      const recipe = plainPbrScene();
      const ceramic = recipe.materials.find(material => material.id === 'ceramic');
      if (ceramic) Object.assign(ceramic, { emission: 1.5, emissiveColor: [0.2, 0.85, 0.55] });
      return recipe;
    },
    patch: () => ({
      postPassesAntialias: 'off',
      postPasses: [{
        name: 'object-slots',
        objects: ['plinth', 'drum'],
        needs: ['objectId', 'albedo', 'emission'],
        fragment: `vec4 userPass(vec2 uv) {
          vec3 base = texture(sceneColor, uv).rgb;
          int slot = objectSlotAt(uv);
          int rawId = objectIdAt(uv);
          vec3 alb = albedoAt(uv);
          vec3 em = emissionAt(uv);
          if (slot == 0) return vec4(mix(base, vec3(0.95, 0.45, 0.18), 0.55), 1.0);
          if (slot == 1) return vec4(mix(base, vec3(0.18, 0.72, 0.92), 0.65), 1.0);
          if (em.g > 0.15) return vec4(clamp(base + em * 0.4, 0.0, 1.0), 1.0);
          float idTint = rawId > 0 ? float(rawId % 5) * 0.04 : 0.0;
          return vec4(mix(base, alb, 0.25) + vec3(idTint), 1.0);
        }`,
      }],
    }),
  },
  {
    name: 'user-pass-luts',
    recipe: plainPbrScene,
    patch: () => ({
      postPassesAntialias: 'off',
      postPasses: [{
        name: 'lut-dither',
        uniforms: { spread: 0.12 },
        luts: {
          palette: {
            colors: [
              ['#141824', '#384b6e', '#7c93b4', '#e8eef5'],
              ['#241614', '#7a3b2e', '#d1824b', '#f6e4c4'],
            ],
          },
          ramp: { colors: ['#182030', '#4f7c8a', '#e8c27a', '#fff6e0'] },
        },
        fragment: `const float bayer[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
        vec4 userPass(vec2 uv) {
          vec3 color = texture(sceneColor, uv).rgb;
          ivec2 cell = ivec2(gl_FragCoord.xy) & 3;
          float threshold = (bayer[cell.y * 4 + cell.x] + 0.5) / 16.0 - 0.5;
          float luma = clamp(dot(color, vec3(0.299, 0.587, 0.114)) + threshold * spread, 0.0, 0.999);
          int col = int(floor(luma * 4.0));
          int row = uv.x > 0.5 ? 1 : 0;
          vec3 palColor = texelFetch(palette, ivec2(col, row), 0).rgb;
          vec3 rampColor = texture(ramp, vec2(luma, 0.5)).rgb;
          return vec4(mix(palColor, rampColor, 0.35), 1.0);
        }`,
      }],
    }),
  },
  {
    name: 'user-pass-scale-offset-chain',
    recipe: plainPbrScene,
    patch: () => ({
      postPassesAntialias: 'fxaa',
      postPasses: [
        {
          name: 'pixel-step',
          scale: 0.25,
          offset: [0.5, -0.25],
          uniforms: { levels: 6 },
          fragment: `vec4 userPass(vec2 uv) {
            vec3 color = texture(sceneColor, uv).rgb;
            vec3 q = floor(color * (levels - 1.0) + 0.5) / (levels - 1.0);
            return vec4(q, 1.0);
          }`,
        },
        {
          name: 'finish-grade',
          scale: 1,
          uniforms: { vignette: 0.35 },
          fragment: `vec4 userPass(vec2 uv) {
            vec3 color = texture(sceneColor, uv).rgb;
            vec2 centered = uv * 2.0 - 1.0;
            float vig = 1.0 - vignette * dot(centered, centered) * 0.5;
            return vec4(clamp(color * vig, 0.0, 1.0), 1.0);
          }`,
        },
      ],
    }),
  },
  {
    name: 'user-pass-band-limited-line',
    recipe: plainPbrScene,
    patch: () => ({
      postPassesAntialias: 'fxaa',
      postPasses: [{
        name: 'contour-lines',
        uniforms: { pitch: 0.14, linePixels: 1.5 },
        fragment: `vec4 userPass(vec2 uv) {
          vec3 base = texture(sceneColor, uv).rgb;
          vec2 pfp = pixelFootprintAt(uv);
          float fp = worldFootprintAt(uv, vec3(0.0, 1.0, 0.0));
          if (fp <= 0.0) return vec4(base, 1.0);
          float cov = bandLimitedLine(worldPointAt(uv).y, pitch, linePixels * fp, fp);
          float tint = clamp(pfp.x * 2.0, 0.0, 0.2);
          return vec4(mix(base + vec3(0.0, tint * 0.2, 0.0), vec3(0.08, 0.09, 0.12), cov * 0.85), 1.0);
        }`,
      }],
    }),
  },
  {
    name: 'user-pass-pixel-grid',
    recipe: plainPbrScene,
    patch: () => ({
      pixelGrid: { width: 240, height: 135, pad: 2 },
      postPassesAntialias: 'off',
      postPasses: [{
        name: 'grid-blocks',
        scale: 0.5,
        offset: [0.5, 0],
        uniforms: { levels: 5 },
        fragment: `vec4 userPass(vec2 uv) {
          vec3 color = texture(sceneColor, uv).rgb;
          vec3 q = floor(color * (levels - 1.0) + 0.5) / (levels - 1.0);
          return vec4(q, 1.0);
        }`,
      }],
    }),
  },
  // Irradiance grids and crowd deformation (#4363).
  {
    name: 'irradiance-grid-room',
    recipe: plainPbrScene,
    textures: 'tex-colour',
    patch: () => ({
      irradianceGrid: true,
    }),
  },
  {
    name: 'irradiance-grid-splat',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.geometries = [{ id: 'ground', type: 'box' }];
      recipe.materials = [{ id: 'terrain', color: [1, 1, 1], metallic: 0, roughness: 0.85 }];
      recipe.nodes = [{ id: 'hill', geometry: 'ground', material: 'terrain' }];
      recipe.camera = { eye: [2.6, 2.3, 3.1], target: [0, 0.25, 0], fov: 42, near: 0.1, far: 40 };
      recipe.environment = { ...recipe.environment, ground: false, world: true, pointLights: [] };
      delete recipe.motion;
      return recipe;
    },
    patch: () => ({
      irradianceGrid: true,
      partFields: [{ names: ['hill'], fields: { hillMesh: true }, materialFields: { splatPreset: true } }],
    }),
  },
  {
    name: 'crowd-native-pose',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.geometries = [
        { id: 'actor-box', type: 'box', size: [0.45, 0.85, 0.45] },
        { id: 'floor-slab', type: 'box', size: [5, 0.1, 4] },
      ];
      recipe.materials = [
        { id: 'red', color: [0.82, 0.28, 0.22], roughness: 0.45 },
        { id: 'green', color: [0.24, 0.72, 0.36], roughness: 0.45 },
        { id: 'blue', color: [0.22, 0.48, 0.85], roughness: 0.45 },
        { id: 'slab', color: [0.68, 0.66, 0.62], roughness: 0.8 },
      ];
      recipe.nodes = [
        { id: 'floor', geometry: 'floor-slab', material: 'slab', translation: [0, -0.48, 0] },
        { id: 'actor-a', geometry: 'actor-box', material: 'red', translation: [0, 0, 0] },
        { id: 'actor-b', geometry: 'actor-box', material: 'green', translation: [0, 0, 0] },
        { id: 'actor-c', geometry: 'actor-box', material: 'blue', translation: [0, 0, 0] },
      ];
      recipe.camera = { eye: [0.4, 1.8, 3.8], target: [0.35, 0.25, 0], fov: 42, near: 0.1, far: 40 };
      recipe.environment = { ...recipe.environment, ground: false };
      delete recipe.motion;
      return recipe;
    },
    patch: () => ({
      frame: { time: 0.75 },
      crowd: {
        mode: 'native',
        names: ['actor-a', 'actor-b', 'actor-c'],
        transform: { joint: 0, stride: 1, velocity: [0.25, 0, -0.15], spacing: [0.75, 0, 0] },
      },
    }),
  },
  {
    name: 'crowd-glsl-feedback',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.geometries = [
        { id: 'actor-box', type: 'box', size: [0.42, 0.8, 0.42] },
        { id: 'floor-slab', type: 'box', size: [5, 0.1, 4] },
      ];
      recipe.materials = [
        { id: 'amber', color: [0.88, 0.62, 0.22], roughness: 0.4 },
        { id: 'teal', color: [0.18, 0.68, 0.72], roughness: 0.4 },
        { id: 'slab', color: [0.68, 0.66, 0.62], roughness: 0.8 },
      ];
      recipe.nodes = [
        { id: 'floor', geometry: 'floor-slab', material: 'slab', translation: [0, -0.45, 0] },
        { id: 'actor-a', geometry: 'actor-box', material: 'amber', translation: [0, 0, 0] },
        { id: 'actor-b', geometry: 'actor-box', material: 'teal', translation: [0, 0, 0] },
      ];
      recipe.camera = { eye: [0.2, 1.7, 3.6], target: [0.1, 0.2, 0], fov: 42, near: 0.1, far: 40 };
      recipe.environment = { ...recipe.environment, ground: false };
      delete recipe.motion;
      return recipe;
    },
    patch: () => ({
      frame: { time: 0.6 },
      crowd: {
        mode: 'glsl',
        names: ['actor-a', 'actor-b'],
        code: 'uniform float crowdEnabled;\nmat4 crowdTransform() {\n  mat4 pose = jointMatrix(gl_InstanceID);\n  pose[3].x += 0.9 * float(gl_InstanceID) + 0.2 * sin(time * 2.0);\n  pose[3].y += 0.12 * cos(time + float(gl_InstanceID));\n  return pose;\n}',
      },
    }),
  },
  // Camera-local rain streaks, splashes, paired wetness and frame loops (#4363).
  {
    name: 'rain-streaks-splashes',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.environment = {
        ...recipe.environment,
        world: true,
        rain: {
          intensity: 0.85,
          density: 2800,
          volume: [16, 12, 18],
          speed: 14,
          streakLength: 0.55,
          streakWidth: 0.018,
          wind: [1.8, -0.6],
          opacity: 0.55,
          splashes: true,
          splashCount: 600,
          groundHeight: 0,
          wetness: 0.75,
          seed: 7,
        },
      };
      return recipe;
    },
    patch: () => ({ frame: { time: 1.35 } }),
  },
  {
    name: 'rain-puddles-loop',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.environment = {
        ...recipe.environment,
        world: true,
        puddles: { coverage: 0.8, from: 'height' },
        rain: {
          density: 2600,
          volume: [18, 12, 20],
          intensityCurve: [
            { time: 0, value: 0.4 },
            { time: 1.5, value: 0.95 },
            { time: 3, value: 0.4 },
          ],
          opacity: 0.5,
          splashes: true,
          splashCount: 550,
          groundHeight: 0.16,
          wetness: 0.9,
          seed: 19,
        },
      };
      const plinthNode = recipe.nodes.find(node => node.id === 'plinth');
      if (plinthNode) {
        plinthNode.translation = [0, 0.12, 0];
        plinthNode.scale = [6, 0.08, 6];
      }
      recipe.camera = { ...recipe.camera, eye: [1.8, 1.05, 2.5], target: [0, 0.25, 0] };
      return recipe;
    },
    patch: () => ({
      frame: { time: 1.25, loop: { seconds: 2, effects: ['rain'] } },
    }),
  },
  {
    name: 'rain-sdr-single-sample',
    recipe: () => {
      const recipe = wetScene({ wetness: 0.35 });
      return recipe;
    },
    patch: () => ({
      rendererOptions: { hdr: false, samples: 1, shading: 'light', reversedDepth: false },
      frame: {
        time: 0.8,
        rain: {
          intensity: 0.75,
          density: 2200,
          volume: [14, 10, 16],
          streakLength: 0.5,
          streakWidth: 0.018,
          opacity: 0.52,
          splashes: false,
          wetness: 0.95,
          seed: 5,
        },
      },
    }),
  },
  // Remaining #4363 edge combos: assembly with lods/shadowLods, deformed depth modes,
  // depth-peel transmission with blend/mask and heightMap/detailNormalMap.
  {
    name: 'assembly-lods-shadows',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.camera = { ...recipe.camera, eye: [2.2, 1.5, 3.6], target: [0.1, 0.65, 0] };
      return recipe;
    },
    patch: () => ({
      frame: { assemblyAmount: 0.75 },
      partFields: [
        {
          names: ['drum'],
          fields: {
            assembly: { offset: [0, 0.45, 0.15], detailOffset: [0.15, 0.25, 0] },
            lodsBox: 0.002,
            shadowLodsBox: 0.05,
          },
        },
        {
          names: ['core'],
          fields: {
            assembly: { offset: [0.35, 0.65, -0.1], detailOffset: [0, 0.2, 0.1] },
            lodsBox: 0.001,
            shadowLodsBox: 0.04,
          },
        },
      ],
    }),
  },
  {
    name: 'depth-mode-assembly-crowd',
    recipe: () => {
      const recipe = plainPbrScene();
      recipe.geometries = [
        { id: 'panel', type: 'box', size: [1.1, 1.1, 0.04] },
        { id: 'actor-box', type: 'box', size: [0.42, 0.8, 0.42] },
        { id: 'floor-slab', type: 'box', size: [5, 0.1, 4] },
      ];
      recipe.materials = [
        { id: 'coral', color: [0.92, 0.34, 0.26], roughness: 0.4 },
        { id: 'sky', color: [0.22, 0.56, 0.92], roughness: 0.4 },
        { id: 'amber', color: [0.88, 0.66, 0.24], roughness: 0.35 },
        { id: 'slab', color: [0.68, 0.66, 0.62], roughness: 0.8 },
      ];
      recipe.nodes = [
        { id: 'floor', geometry: 'floor-slab', material: 'slab', translation: [0, -0.55, 0] },
        { id: 'base-panel', geometry: 'panel', material: 'coral', translation: [-0.45, 0.2, 0] },
        { id: 'exploded-panel', geometry: 'panel', material: 'sky', translation: [-0.45, -0.25, 0] },
        { id: 'actor-a', geometry: 'actor-box', material: 'amber', translation: [0.6, 0, 0] },
        { id: 'actor-b', geometry: 'actor-box', material: 'amber', translation: [0.6, 0, 0] },
      ];
      recipe.camera = { eye: [0.1, 0.8, 3.4], target: [0.1, 0.15, 0], fov: 44, near: 0.1, far: 40 };
      recipe.environment = { ...recipe.environment, ground: false };
      delete recipe.motion;
      return recipe;
    },
    patch: () => ({
      environment: { resolveCoplanar: 'accurate' },
      frame: { time: 0.5, assemblyAmount: 1 },
      partFields: [
        { names: ['exploded-panel'], fields: { assembly: { offset: [0.18, 0.45, 0], detailOffset: [0, 0, 0] } } },
      ],
      crowd: {
        mode: 'native',
        names: ['actor-a', 'actor-b'],
        transform: { joint: 0, stride: 1, velocity: [0.2, 0, -0.1], spacing: [0.65, 0, 0] },
      },
    }),
  },
  {
    name: 'depth-mode-glass-blend-mask',
    recipe: () => {
      const recipe = thickGlassScene();
      const walnut = recipe.materials.find(material => material.id === 'walnut');
      Object.assign(walnut, {
        color: [0.95, 0.72, 0.42],
        metallic: 0,
        roughness: 0.08,
        transmission: 0.65,
        ior: 1.45,
        thickness: 0,
        alphaMode: 'mask',
        opacity: 0.55,
      });
      const ceramic = recipe.materials.find(material => material.id === 'ceramic');
      Object.assign(ceramic, {
        transmission: 0.6,
        thickness: 0.25,
        alphaMode: 'blend',
        opacity: 0.45,
      });
      return recipe;
    },
    patch: () => ({
      environment: { resolveCoplanar: 'accurate' },
    }),
  },
  {
    name: 'depth-mode-glass-height-detail',
    recipe: () => thickGlassScene(),
    textures: 'tex-height-detail',
    patch: () => ({
      environment: { resolveCoplanar: 'accurate' },
    }),
  },
  // Material snippets on WebGPU (#4363): materialHook, animated 5-arg time, snippetMask + discard (shadows & IDs), and waterHook.
  {
    name: 'snippet-material-hook',
    recipe: () => {
      const recipe = plainPbrScene();
      const ceramic = recipe.materials.find(material => material.id === 'ceramic');
      ceramic.doubleSided = true;
      ceramic.snippet = {
        fragment: `void materialHook(inout vec3 color, inout float alpha, vec2 uv, vec3 worldPosition) {
  float stripes = fract(worldPosition.x * frequency + worldPosition.y * 2.0);
  if (stripes < holeWidth && worldPosition.y > 0.35) discard;
  float band = floor(clamp(stripes, 0.0, 0.999) * float(bands)) / float(bands);
  color = mix(color * tintA, tintB, band);
}`,
        uniforms: { frequency: 3.5, holeWidth: 0.28, bands: { type: 'int', value: 4 }, tintA: [1, 0.72, 0.38], tintB: [0.18, 0.62, 0.95] },
      };
      recipe.camera = { ...recipe.camera, eye: [1.7, 1.15, 2.2], target: [0.1, 0.3, -0.05] };
      return recipe;
    },
    patch: () => ({}),
  },
  {
    name: 'snippet-material-time',
    recipe: () => {
      const recipe = plainPbrScene();
      const ceramic = recipe.materials.find(material => material.id === 'ceramic');
      const walnut = recipe.materials.find(material => material.id === 'walnut');
      ceramic.doubleSided = true;
      ceramic.snippet = {
        fragment: `void materialHook(inout vec3 color, inout float alpha, vec2 uv, vec3 worldPosition, float seconds) {
  float wave = 0.5 + 0.5 * sin(worldPosition.x * 7.0 + seconds * speed);
  color = mix(color * 0.4, accent, wave);
}`,
        uniforms: { speed: 2.2, accent: [0.95, 0.42, 0.22] },
      };
      walnut.snippet = {
        fragment: `void materialHook(inout vec3 color, inout float alpha, vec2 uv, vec3 worldPosition, float seconds) {
  float pulse = 0.6 + 0.4 * cos(worldPosition.z * 5.0 - seconds * 3.0);
  color *= vec3(pulse, 0.85, 1.0 - 0.3 * pulse);
}`,
      };
      recipe.camera = { ...recipe.camera, eye: [1.7, 1.15, 2.2], target: [0.1, 0.3, -0.05] };
      return recipe;
    },
    patch: () => ({ frame: { time: 1.4 } }),
  },
  {
    name: 'snippet-mask-discard',
    recipe: () => {
      const recipe = patternScene();
      const ceramic = recipe.materials.find(material => material.id === 'ceramic');
      const graphite = recipe.materials.find(material => material.id === 'graphite');
      ceramic.pattern = structuredClone(graphite.pattern);
      ceramic.doubleSided = true;
      ceramic.alphaMode = 'mask';
      ceramic.alphaCutoff = 0.5;
      ceramic.snippet = {
        mask: 'map',
        fragment: `void materialHook(inout vec3 color, inout float alpha, vec2 uv, vec3 worldPosition) {
  float maskValue = texture(snippetMask, uv * 2.0).r;
  float stripe = fract(worldPosition.x * 3.0 + maskValue * 0.65);
  if (stripe < discardCutoff) discard;
  alpha = smoothstep(discardCutoff, discardCutoff + 0.35, stripe);
  color = mix(color, edgeTint, 1.0 - alpha);
}`,
        uniforms: { discardCutoff: 0.35, edgeTint: [1, 0.82, 0.28] },
      };
      recipe.camera = { ...recipe.camera, eye: [1.7, 1.15, 2.2], target: [0.1, 0.3, -0.05] };
      return recipe;
    },
    patch: () => ({}),
  },
  {
    name: 'snippet-water-hook',
    recipe: () => {
      const recipe = waterScene();
      const water = recipe.materials.find(material => material.id === 'water');
      water.snippet = {
        fragment: `void waterHook(inout vec3 color, WaterInputs water) {
  float band = floor(clamp(water.lit, 0.0, 0.999) * 4.0) / 3.0;
  float fresnelRim = pow(1.0 - max(dot(water.normal, water.view), 0.0), 3.0);
  vec3 stylized = mix(deep, shallow, band) + vec3(0.18, 0.32, 0.42) * fresnelRim;
  color = mix(color, stylized, blendAmount);
  if (water.foam > 0.45) color = mix(color, vec3(1.0, 0.98, 0.92), 0.65);
}`,
        uniforms: { deep: [0.02, 0.14, 0.34], shallow: [0.14, 0.58, 0.72], blendAmount: 0.75 },
      };
      return recipe;
    },
    patch: () => ({ frame: { time: WATER_TIME } }),
  },
]);

// Vertex colours (#4490): the lamp look scene, whose floor sweep darkens round the lamp base through a vertex_color edit. Its screen space
// occlusion keeps the look scene on WebGL2, so this copy turns it off and WebGPU draws the tint of geometry.colors.
function vertexColourLampFrame(frames) {
  const lamp = structuredClone(frames.find(frame => frame.name === 'view-transform-before'));
  lamp.recipe.effects.ambientOcclusion = 0;
  return { ...lamp, name: 'vertex-colours-lamp-floor' };
}

/** Every scene for the parity check: name, recipe and the motion time to draw it at (0 for a still). */
export function parityFrames({ width, height }) {
  const frames = lookDiffFrames({ width, height }).map(frame => ({ name: frame.name, recipe: frame.recipe, time: frame.settings.motion?.start ?? 0 }));
  frames.push({ name: 'flush-skin', recipe: skinnedPanels(), time: 1 });
  for (const scene of PLAIN_SCENES) frames.push({ name: scene.name, recipe: scene.recipe(), time: scene.time ?? 0, warmup: scene.warmup });
  for (const scene of PATCHED_SCENES) frames.push({ name: scene.name, recipe: scene.recipe(), time: scene.time ?? 0, textures: scene.textures, patch: scene.patch(), warmup: scene.warmup });
  frames.push({
    name: 'material-retro', recipe: plainPbrScene(), time: 0, textures: 'tex-colour',
    patch: { partFields: [{ names: ['plinth', 'drum', 'core'], materialFields: { retro: { vertexSnap: [160, 120], affineUV: true } } }] },
  });
  frames.push({
    name: 'wear-metal-rough', recipe: plainPbrScene(), time: 0, textures: 'tex-metal-rough',
    patch: { partFields: [{ names: ['plinth', 'drum'], materialFields: { roughness: 0.1, wear: { mask: 'edge' } } }] },
  });
  frames.push({ name: 'tex-nearest-mag', recipe: plainPbrScene(), time: 0, textures: 'tex-nearest-mag' });
  frames.push({ name: 'tex-nearest-mip', recipe: plainPbrScene(), time: 0, textures: 'tex-nearest-mip', patch: { rendererOptions: { maxAnisotropy: 1 } } });
  frames.push({ name: 'tex-anisotropy', recipe: plainPbrScene(), time: 0, textures: 'tex-all', patch: { rendererOptions: { maxAnisotropy: 4 } } });
  for (const textures of TEXTURE_SCENES) frames.push({ name: textures, recipe: plainPbrScene(), time: 0, textures });
  frames.push(vertexColourLampFrame(frames));
  for (const scene of WET_TEXTURE_SCENES) frames.push({ name: scene.name, recipe: scene.recipe(), time: 0, textures: scene.textures });
  return frames;
}
