// The mesh engine's two entry points that need to know about curves named by id, kept out of agent-mesh.js and
// mesh-displace-keys.js so the mesh entry does not carry the curve reader.
import { defaultSmoothAngle, generateMeshGeometry as buildMeshGeometry } from './agent-mesh.js';
import { attachExportLods } from './mesh-recipe-lods.js';
import { displaceHeightSignature as heightSignature } from './mesh-displace-keys.js';
import { curveDependencies, resolveCurveEdits } from './curve-by-id.js';
import { mirrorNodeDependencies, resolveMirrorNodeEdits } from './mesh-mirror-node.js';

/** generateMeshGeometry with each curve edit's `curveId` read from the recipe the height sources carry. */
export function generateMeshGeometry(baseGeometry, edits, options) {
  const recipe = options.heightSources?.recipe;
  const owner = recipe?.geometries.find(definition => definition.edits === edits || (options.stack && definition.stack === options.stack));
  const resolveNamedNodes = (list, label) => resolveMirrorNodeEdits(resolveCurveEdits(list, recipe, owner?.id), recipe, owner?.id, label);
  const geometry = buildMeshGeometry(baseGeometry, resolveNamedNodes(edits, 'edits'), {
    ...options,
    ...(options.stack && { stack: resolveNamedNodes(options.stack, 'stack') }),
  });
  if (options.lods === undefined) return geometry;
  const smoothAngle = options.smoothAngle ?? defaultSmoothAngle(edits, options.stack);
  return attachExportLods(geometry, options.lods, { maxVertices: options.maxVertices, smoothAngle, hasSlots: Boolean(options.slots) });
}

/** The mesh cache-key part for height sources, plus the curves the mesh's edits name. */
export function displaceHeightSignature(meshDefinition, heightSources) {
  return heightSignature(meshDefinition, heightSources?.materials) + curveDependencies(meshDefinition, heightSources?.recipe) + mirrorNodeDependencies(meshDefinition, heightSources?.recipe);
}
