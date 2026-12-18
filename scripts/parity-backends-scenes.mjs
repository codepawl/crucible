// The scenes `npm run parity:backends` draws on both backends (#4359): every frame the look diff draws, plus plain PBR scenes
// that the WebGPU renderer supports today, so the table always has rows that compare pixels and not only rows that refuse.
import { createAgentPreviewFixture } from './agent-preview-fixture.mjs';
import { lookDiffFrames } from './look-diff.mjs';

function plainPbrScene() {
  const recipe = createAgentPreviewFixture();
  for (const material of recipe.materials) delete material.pattern;
  recipe.environment.pointLights = [];
  // A recipe without bloom still gets the default bloom, which WebGPU does not draw yet (#4361), so the plain scenes switch it off.
  recipe.effects = { exposure: 1.06, bloom: { strength: 0 } };
  return recipe;
}

function plainMetalScene() {
  const recipe = plainPbrScene();
  recipe.environment = { ...recipe.environment, viewTransform: 'aces', lightDirection: [-0.4, 0.8, 0.5], keyColor: [3, 2.8, 2.5], fillIntensity: 0.4 };
  recipe.camera = { ...recipe.camera, eye: [-2.2, 1.4, 3.2] };
  return recipe;
}

const PLAIN_SCENES = Object.freeze([
  { name: 'plain-pbr', recipe: plainPbrScene },
  { name: 'plain-pbr-aces-side-light', recipe: plainMetalScene },
]);

/** Every scene for the parity check: name, recipe and the motion time to draw it at (0 for a still). */
export function parityFrames({ width, height }) {
  const frames = lookDiffFrames({ width, height }).map(frame => ({ name: frame.name, recipe: frame.recipe, time: frame.settings.motion?.start ?? 0 }));
  for (const scene of PLAIN_SCENES) frames.push({ name: scene.name, recipe: scene.recipe(), time: 0 });
  return frames;
}
