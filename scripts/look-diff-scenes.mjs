// Scenes for the look diff (#3761): besides the site's recipe pages, a few small scenes that reach the look paths the pages
// miss: a material graph with a node group, point and spot lights, toon steps with lines, bloom, vignette, colour correction and
// depth of field. Each is a plain recipe, so the branch and the merge base render the same input.
import { createAgentPreviewFixture } from './agent-preview-fixture.mjs';

function floorAndLights(recipe) {
  recipe.geometries.push({ id: 'floor', type: 'box', bevel: 0 });
  recipe.nodes.push({ id: 'floor', geometry: 'floor', material: 'tiles', translation: [0, -0.08, 0], scale: [7, 0.15, 7] });
  recipe.environment = {
    world: true, lightDirection: [-3, 6, 4], keyColor: [3, 2.5, 1.8], fillIntensity: 0.2, ambientIntensity: 0.3,
    skyTop: [0.035, 0.06, 0.09], skyBottom: [0.15, 0.2, 0.23], fogDensity: 0,
    pointLights: [{ position: [0, 1.4, 0], color: [0.15, 1, 0.7], intensity: 3, radius: 0.3 }],
    spotLights: [{ position: [2, 3, 2], direction: [-0.5, -1, -0.5], angle: 0.5, color: [1, 0.8, 0.6], intensity: 8 }],
  };
  recipe.shadow = { extent: 5, far: 20 };
  return recipe;
}

const chipGroup = {
  inputs: { scale: { type: 'number', default: 6 }, tint: { type: 'vector', default: [0.5, 0.45, 0.4] } },
  outputs: {
    mask: { type: 'number', node: { smoothstep: [0.3, 0.7, { noise: { scale: { input: 'scale' }, seed: 4 } }] } },
    color: { type: 'vector', node: { input: 'tint' } },
  },
};

function graphScene() {
  const recipe = floorAndLights(createAgentPreviewFixture());
  recipe.materials.push({ id: 'tiles', pattern: { type: 'graph', mapping: 'box', bump: 1.2, graph: {
    nodeGroups: { chip: chipGroup },
    color: { mix: [{ group: { name: 'chip', output: 'color' } }, [0.12, 0.16, 0.18], { group: { name: 'chip', output: 'mask', inputs: { scale: 9 } } }] },
    roughness: { mix: [0.9, 0.3, { group: { name: 'chip', output: 'mask' } }] },
    height: { noise: { scale: 8, seed: 3 } },
  } } });
  recipe.effects = { exposure: 1.1, vignette: 0.2, bloom: { strength: 0.3, threshold: 1.2 } };
  return recipe;
}

function toonScene() {
  const recipe = floorAndLights(createAgentPreviewFixture());
  recipe.materials.push({ id: 'tiles', color: [0.3, 0.32, 0.36], roughness: 0.8, toon: 3 });
  for (const material of recipe.materials) if (material.id !== 'light') material.toon = 3;
  recipe.environment.lines = { width: 1.5 };
  recipe.effects = { exposure: 1, colorCorrection: { contrast: 0.2, saturation: 0.15 } };
  return recipe;
}

function depthOfFieldScene() {
  const recipe = floorAndLights(createAgentPreviewFixture());
  recipe.materials.push({ id: 'tiles', color: [0.12, 0.16, 0.18], roughness: 0.75 });
  recipe.camera = { ...recipe.camera, fStop: 2 };
  recipe.environment.viewTransform = 'agx';
  return recipe;
}

export const LOOK_DIFF_SCENES = Object.freeze([
  { name: 'look-graph-groups', recipe: graphScene },
  { name: 'look-toon-lines', recipe: toonScene },
  { name: 'look-depth-of-field', recipe: depthOfFieldScene },
]);
