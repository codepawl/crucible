// Everything the agent scene needs for mesh geometry, behind one on-demand import (see agent-scene-modules.js).
export { meshReport, taggedFacePositions, waterFoamGeometry, applySetMeshStack, printPlacementOf } from './agent-mesh.js';
import './mesh-select-rules.js';
import './field-domains.js';
import './mesh-attributes.js';
import './sculpt-surface-brushes.js';
import './sculpt-filters.js';
import './mesh-custom-normals.js';
export { normalizeMeshEdits, normalizeMeshStack } from './mesh-recipe.js';
export { checkDisplaceMaterials } from './mesh-displace-keys.js';
export { generateMeshGeometry, displaceHeightSignature } from './agent-mesh-curves.js';
export { normalizeBakedMorphs, normalizeShapeKeys } from './mesh-shape-keys.js';
export { generateMeshLods, generateGeometryLods, generateAssetLods } from './mesh-lod.js';
export { expandInstancedNodes } from './mesh-instances.js';
export { loadMeshBooleans, meshBooleansLoaded, setManifoldModuleLoader } from './mesh-boolean.js';
export { editImportedGeometry } from './mesh-import.js';
export { meshReport as importedMeshReport, registerEditedMesh } from './agent-mesh.js';
export { normalizeMaterialSlots, checkMaterialSlots, checkRecipeMaterialSlots, geometryOfSlot } from './mesh-material-slots.js';
import { registerTaggedFaceReader } from './object-data-hooks.js';
import { taggedFacePositions } from './agent-mesh.js';

registerTaggedFaceReader(taggedFacePositions);
