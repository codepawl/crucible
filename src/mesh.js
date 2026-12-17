// Polygon mesh core for agent modeling: compact MeshData, half-edge EditMesh, conversion, normals, render
// extraction and lint. See docs/mesh.md.
export {
  createMeshData, deriveEdges, meshTags, facesWithTag, tagCounts, meshBounds,
  DOMAINS, TAG_PREFIX, MAX_MESH_VERTICES, MAX_MESH_CORNERS,
} from './mesh-data.js';
export { EditMesh, editMesh, meshData } from './mesh-edit.js';
export { validateTopology } from './mesh-validate.js';
export { faceNormals, cornerNormals, recalculateNormals } from './mesh-normals.js';
export { triangulateMesh, extractRender, gatherRenderPositions } from './mesh-render.js';
export { meshFromGeometry, joinTriangles, tagFacesByAxis, weldVertices, rebuildFromCorners, withFaceAttributes } from './mesh-convert.js';
export { lintMesh } from './mesh-lint.js';
export { lintMeshWithValues } from './mesh-lint-values.js';
import './mesh-select-rules.js';
import './sculpt-filters.js';
import './sculpt-surface-brushes.js';
export { sculptFilterMesh, SCULPT_FILTER_NAMES } from './sculpt-filters.js';
export { expandMask, maskByCavity, maskByColor, extractMask, sliceMask } from './sculpt-mask-select.js';
export {
  faceSetsFromLooseParts, faceSetsFromMaterials, faceSetsFromSeams, faceSetsFromNormals, faceSetsFromSharpEdges, faceSetFromSelection,
  expandFaceSet, shrinkFaceSet, mergeFaceSets, clearFaceSets, renameFaceSet, summarizeFaceSets,
  maskFromFaceSet, withFaceSetMask, visibleFacesFromFaceSets, faceSetBoundaryEdges, FACE_SET_ATTRIBUTE,
} from './sculpt-face-sets.js';
import './field-domains.js';
export { listAttributes, getAttribute, setAttribute, removeAttribute, renameAttribute, convertAttribute, captureField, ATTRIBUTE_TYPES } from './mesh-attributes.js';
export { selectFaces, countSelected } from './mesh-select.js';
export { applyMeshEdits, normalizeMeshEdits, transformMesh, MESH_EDIT_OPERATIONS, MAX_MESH_EDITS } from './mesh-recipe.js';
export { evaluateMeshStack, normalizeMeshStack, STACK_OPERATIONS, MAX_STACK_NODES } from './mesh-recipe.js';
export { mirrorMesh, arrayMesh, solidifyMesh, removeCoincidentFaces } from './mesh-stack.js';
export { bevelEdges, selectEdges } from './mesh-bevel.js';
export { meshEdgesToSplines } from './mesh-to-curve.js';
export { shortestEdgePaths, edgePathsToSelection, edgePathsToCurves } from './mesh-edge-paths.js';
export { loopCut } from './mesh-loopcut.js';
export { unwrapUv, setSemanticUvAccelerator, UV_UNWRAP_METHODS, UV_PACK_SHAPES, UV_ROTATION_METHODS } from './mesh-uv.js';
export { projectUv, packUvIslands, warpUv, UV_PROJECTION_MODES } from './mesh-uv-project.js';
export { SUBDIVIDE_MODES, SUBDIVIDE_BOUNDARY_SMOOTH, SUBDIVIDE_UV_SMOOTH } from './mesh-subdivide.js';
export { decimateMesh, DECIMATE_MODES, DECIMATE_DELIMITERS } from './mesh-decimate.js';
export { remeshMesh, REMESH_MODES, MAX_REMESH_RESOLUTION, MAX_REMESH_CELLS } from './mesh-remesh.js';
export { generateMeshLods, generateGeometryLods, generateAssetLods, DEFAULT_LOD_RATIOS } from './mesh-lod.js';
export { surfaceDeviation, signedVolume } from './mesh-surface-distance.js';
export { loadMeshBooleans, meshBooleansLoaded, meshBoolean, BOOLEAN_OPERATIONS } from './mesh-boolean.js';
export {
  extrudeFaceRegion, extrudeIndividual, insetRegion, insetIndividual, deleteFaces, flipFaces, translateFaces,
  mergeByDistance, tagFaces, connectedRegions, FALLOFF_CURVES,
} from './mesh-ops.js';
export { cornerFaces, cornerCycles, edgeCornerTable, faceParts } from './mesh-topology.js';
export { triangulateFaces, splitSharpEdges } from './mesh-restructure.js';
export { runModifierEdit, normalizeModifierEdit, SIMPLE_DEFORM_MODES, MAX_SMOOTH_ITERATIONS } from './mesh-modifiers.js';
export { markEdges, slideElements, ripElements, spinGeometry, connectVertices } from './mesh-hard-surface.js';
/** Loads flattenPaintStrokes, blendOver and the blend and symmetry lists on first use, so the entry stays small. */
export function loadPaintFlatten() {
  return import('./paint-flatten.js');
}

let baseShapesPromise = null;

/**
 * Load the starter base meshes: resolves to { createBaseShape, BASE_SHAPES, BASE_SHAPE_NAMES }. The part tables and the
 * grid builder load on first use so the rest of this entry stays small. Safe to call repeatedly.
 */
export function loadBaseShapes() {
  baseShapesPromise ??= import('./mesh-base-shapes.js').catch(error => {
    baseShapesPromise = null;
    throw error;
  });
  return baseShapesPromise;
}

/** Loads scatterOnSurface, scatterInVolume and pointsToCurve on first use, so the entry stays small. */
export function loadScatterPoints() {
  return import('./scatter-points.js');
}

/** Loads the weight tools (blur, average, gradient, mirror, normalize, clean, limit, transfer, sample, smear) on first use, so the entry stays small. */
export function loadWeightTools() {
  return import('./weight-tools.js');
}
/** Loads limitSkinInfluences and transferSkinWeights (skin weights of render geometry) on first use. */
export function loadSkinWeightOps() {
  return import('./skin-weight-ops.js');
}
/** Loads computeHeatSkinWeights (skin weights by heat diffusion on the mesh surface, so a bone does not pull a nearby limb or the far side of a gap) on first use. */
export function loadHeatSkinWeights() {
  return import('./skin-heat-weights.js');
}
/** Loads setKeyHandleTypes, refreshKeyHandles, moveKeyHandle, stripKeyHandleTypes, copyKeys and pasteKeys (handle types, copy and paste of motion keys) on first use. */
export function loadKeyHandles() {
  return import('./animation-key-handles.js');
}
/** Loads breakdownKeys, pushKeys, relaxKeys and blendToNeighbourKeys (in-between tools for motion keys) on first use. */
export function loadKeyInbetweens() {
  return import('./animation-key-inbetweens.js');
}
/** Loads arrayMeshShaped (the array modifier with circle, curve and transform layouts, offsets and start and end caps) on first use. */
export function loadArrayShapes() {
  return import('./mesh-array-shapes.js');
}
/** Loads shrinkwrapWithAuxTarget (project a mesh onto a target and an auxiliary target, the nearer hit wins) on first use. */
export function loadShrinkwrapAux() {
  return import('./mesh-shrinkwrap-aux.js');
}
/** Loads uvIslands, weldUvs, stitchUvs, ripUvs, relaxUvs, minimizeUvStretch and uvStretch (edits of a uv layout) on first use. */
export function loadUvEdits() {
  return import('./mesh-uv-edit.js');
}
/** Loads readMaterialVariants, applyMaterialVariant and restoreDefaultMaterials (list and swap the materials of an imported glTF by KHR_materials_variants name) on first use. */
export function loadGltfMaterialVariants() {
  return import('./gltf-material-variants.js');
}
/** Loads mirrorMeshAboutNode and nodeMirrorPlanes (the mirror about the plane of another node, from two world matrices) on first use. */
export function loadMirrorAboutNode() {
  return import('./mesh-mirror-node.js');
}
/** Loads findUvOverlaps (where a uv layout would make a bake write two surface points to one texel) on first use. */
export function loadUvOverlaps() {
  return import('./mesh-uv-overlap.js');
}
/** Loads cameraPathKeysFromTrack and parseCameraTrackText (a tracked camera made elsewhere, as keys for createCameraPath) on first use. */
export function loadCameraTrackImport() {
  return import('./camera-track-import.js');
}
/** Loads createBoids, stepBoids, boidsToInstances (a flock with separation, alignment, cohesion, a goal and things to avoid) and keyedParticlePath (particles morphing through key shapes) on first use. */
export function loadParticleBoids() {
  return import('./particle-boids.js');
}
/** Loads packOrmTexture, collisionMeshFor, collisionNames, texelDensityReport and scaleUvToTexelDensity (game-ready packaging) on first use. */
export function loadGameReadyPack() {
  return import('./game-ready-pack.js');
}
/** Loads listUvMaps, addUvMap, removeUvMap, renameUvMap, setActiveUvMap, getUvMap, joinMeshesWithUvMaps and repairUvMaps (several named uv maps on one mesh) on first use. */
export function loadUvMaps() {
  return import('./mesh-uv-maps.js');
}
/** Loads bakeHighMeshMaps and bakeHighMeshMap (object-space normal, height, position, ID and material channel maps from high meshes) on first use. */
export function loadMeshMapChannels() {
  return import('./mesh-map-bake-channels.js');
}
/** Loads subdivideSmooth (subdivideMesh with a `limitSurface` option and the `keep_boundaries` uv mode) on first use. */
export function loadSubdivisionLimit() {
  return import('./mesh-subdivision-limit.js');
}
/** Loads resetNormals, averageNormals, setNormalsFromFaces, copyNormal, pasteNormal, pointNormalsAt, smoothNormals and flipNormals (edits of the stored corner normals) on first use. */
export function loadCustomNormals() {
  return import('./mesh-custom-normals.js');
}
/** Loads bakeSculptToLowMesh(a sculpt decimated, unwrapped and baked to a low mesh with normal, AO and curvature maps) on first use. */
export function loadSculptBake() {
  return import('./mesh-sculpt-bake.js');
}
/** Loads extrudeBone, duplicateBones, subdivideBone, fillBones, symmetrizeBones and renameBoneSides (edits of a recipe armature) on first use. */
export function loadArmatureEdits() {
  return import('./armature-edit.js');
}
/** Loads setBoneRoll, alignBoneRoll, setBoneConnected, setBoneInherit, setBoneDeform, bone collections and boneWorldMatrices (bone flags of a recipe armature) on first use. */
export function loadArmatureBoneFlags() {
  return import('./armature-bone-flags.js');
}
/** Loads setBoneEnvelope and computeEnvelopeSkinWeights (skin weights from bone envelopes) on first use. */
export function loadArmatureEnvelopes() {
  return import('./armature-envelopes.js');
}
/** Loads applyPoseAsRest, poseJointMatrices, capturePose, applyPoseRecord, flipPoseRecord and propagatePose (pose as rest, pose library, pose propagation) on first use. */
export function loadPoseLibrary() {
  return import('./pose-library.js');
}
/** Loads skinPositionsDualQuaternion (volume preserving skinning of a posed mesh on the CPU) on first use. */
export function loadDualQuaternionSkinning() {
  return import('./skinning-dual-quaternion.js');
}
/** Loads sampleNearest, randomAttribute, setRotationAttribute, convertRotationAttribute and the rotation helpers on first use. */
export function loadAttributeSampling() {
  return import('./mesh-attribute-sampling.js');
}
/** Loads convertAttributeDomain (move an attribute between domains, face to point by plain mean or by face area) on first use. */
export function loadAttributeWeights() {
  return import('./mesh-attribute-weights.js');
}
/** Loads the instance set functions (read, re-transform, filter, per-instance attributes, realize) on first use. */
export function loadInstanceAttributes() {
  return import('./instance-attributes.js');
}
/** Loads blendFromShape and propagateToShapes (shape keys of render geometry as offsets from the base) and setVertexCrease (a point `crease` attribute) on first use. */
export function loadShapeBlend() {
  return import('./mesh-shape-blend.js');
}
/** Loads bakePointsToKeys and bakeInstancesToKeys (a simulated result as morph targets with keyed weights, or per-instance transform tracks, with key reduction) on first use. */
export function loadSimKeyBake() {
  return import('./bake-sim-keys.js');
}
/** Loads explodeMesh, particlesToMesh and particlesToInstances (carry a mesh's faces on particles, copy a mesh at each particle, list particle matrices) on first use. */
export function loadParticleExplode() {
  return import('./particle-explode.js');
}
/** Loads simulateStrands, stepStrands, readStrands and bakeStrands (swinging, colliding hair strands) on first use. */
export function loadStrandDynamics() {
  return import('./hair-dynamics.js');
}
/** Loads growFur, createFurSimulation, stepFur, poseFur, readFur, smoothStrands, buildStrandRibbons, createFurRibbons and createFurSolver (fur that follows a moving or skinned surface, drawn as camera-facing ribbons with the `hair` material tag, whose shading this adds to the renderer; the last two build the ribbons and step the guides on the GPU) on first use. */
export async function loadFur() {
  const [fur, ribbons, gpu, solver] = await Promise.all([import('./hair-fur.js'), import('./hair-ribbons.js'), import('./hair-gpu.js'), import('./hair-gpu-solver.js')]);
  return { ...fur, ...ribbons, ...gpu, ...solver };
}
/** Loads solidifyMeshComplex and solveShellOffset (solidify for non-manifold input and sharp corners that keeps the wall thickness even) on first use. */
export function loadSolidifyComplex() {
  return import('./mesh-solidify-complex.js');
}
/** Loads resampleStrands, coilStrands, braidStrands and shrinkwrapStrands (whole-strand hair groom ops) on first use. */
export function loadHairGroomOps() {
  return import('./hair-groom-ops.js');
}
/** Loads snakeHookStrands and adjustStrandDensity (drag strand tips along a brush stroke, thin or fill the strands under a brush) on first use. */
export function loadHairGroomBrushes() {
  return import('./hair-groom-brushes.js');
}
/** Loads frizzStrands, noiseStrands and trimStrandsToPlane (random and coherent roughening of strands, cutting strands at a plane) on first use. */
export function loadHairTextureOps() {
  return import('./hair-groom-texture-ops.js');
}
/** Loads growChildStrands, followGuideStrands, bakeStrandGroom and readBakedFrame (child strands that follow simulated guides, baked to frames) on first use. */
export function loadStrandChildren() {
  return import('./strand-children.js');
}
/** Loads particleChildren and applyParticleInfluence (children of point or strand particles, and field-driven density, size, velocity and length) on first use. */
export function loadParticleChildren() {
  return import('./particle-children.js');
}
/** Loads the snap search (`buildSnapIndex`, `snapPoint`, `snapRay`) and the pivot helpers (`pivotForSelection`, `transformAboutPivot`) on first use. */
export function loadSnapTargets() {
  return import('./snap-targets.js');
}
/** Loads definePart, instantiatePart and describePart (reusable parts with named parameters) on first use. */
export function loadParametricParts() {
  return import('./parametric-parts.js');
}
