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

const PLAIN_SCENES = Object.freeze([
  { name: 'default-bloom', recipe: defaultBloomScene },
  { name: 'grade-vignette-grain', recipe: gradedScene },
  { name: 'plain-pbr', recipe: plainPbrScene },
  { name: 'plain-pbr-aces-side-light', recipe: plainMetalScene },
]);

// The plain scene with procedural texture maps (scripts/parity-backends-textures.js): one scene per map, and one with all five.
const TEXTURE_SCENES = Object.freeze(['tex-colour', 'tex-normal', 'tex-metal-rough', 'tex-occlusion', 'tex-emissive', 'tex-all']);

/** Every scene for the parity check: name, recipe and the motion time to draw it at (0 for a still). */
export function parityFrames({ width, height }) {
  const frames = lookDiffFrames({ width, height }).map(frame => ({ name: frame.name, recipe: frame.recipe, time: frame.settings.motion?.start ?? 0 }));
  for (const scene of PLAIN_SCENES) frames.push({ name: scene.name, recipe: scene.recipe(), time: 0 });
  for (const textures of TEXTURE_SCENES) frames.push({ name: textures, recipe: plainPbrScene(), time: 0, textures });
  return frames;
}
