// The mesh engine's two entry points that need to know about curves named by id, kept out of agent-mesh.js and
// mesh-displace-keys.js so the mesh entry does not carry the curve reader.
import { generateMeshGeometry as buildMeshGeometry } from './agent-mesh.js';
import { displaceHeightSignature as heightSignature } from './mesh-displace-keys.js';
import { curveDependencies, resolveCurveEdits } from './curve-by-id.js';

/** generateMeshGeometry with each curve edit's `curveId` read from the recipe the height sources carry. */
export function generateMeshGeometry(baseGeometry, edits, options) {
  const recipe = options.heightSources?.recipe;
  const owner = recipe?.geometries.find(definition => definition.edits === edits || (options.stack && definition.stack === options.stack));
  return buildMeshGeometry(baseGeometry, resolveCurveEdits(edits, recipe, owner?.id), {
    ...options,
    ...(options.stack && { stack: resolveCurveEdits(options.stack, recipe, owner?.id) }),
  });
}

/** The mesh cache-key part for height sources, plus the curves the mesh's edits name. */
export function displaceHeightSignature(meshDefinition, heightSources) {
  return heightSignature(meshDefinition, heightSources?.materials) + curveDependencies(meshDefinition, heightSources?.recipe);
}
