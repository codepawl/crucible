import { editMesh, meshData } from './mesh-edit.js';
import { invalidField } from './field-error.js';
import { editField, editAxis, editBoolean, editEdgeRule, editGroupName, editInteger, editRuleObject } from './mesh-edit-field.js';
import { countSelected, selectFaces } from './mesh-select.js';
import {
  extrudeFaceRegion, extrudeIndividual, insetRegion, insetIndividual, deleteFaces, flipFaces, translateFaces, transformFaces, mergeByDistance, tagFaces, assignMaterialSlot,
  FALLOFF_CURVES,
} from './mesh-ops.js';
import { meshBoolean, BOOLEAN_OPERATIONS } from './mesh-boolean.js';
import { createMeshData } from './mesh-data.js';
import { solidifyMesh } from './mesh-stack.js';
import { requireSolidifyComplex } from './solidify-complex-hooks.js';
import { resolveArrayCaps } from './mesh-array-transform.js';
import { ARRAY_SHAPE_FIELDS, arrayMeshShaped, fitLengthCopyBound, fittedCount, normalizeArrayShape } from './mesh-array-shapes.js';
import { bevelWithOptions, normalizeBevelOptions, BEVEL_OPTION_FIELDS } from './mesh-bevel-options.js';
import { mirrorWithOptions, normalizeMirrorOptions, MIRROR_OPTION_FIELDS } from './mesh-mirror-options.js';
import { normalizeRemoveDisconnected } from './mesh-remove-disconnected.js';
import {
  edgeFaces, selectEdges, MAX_BEVEL_SEGMENTS, BEVEL_AFFECT_TYPES, BEVEL_OFFSET_TYPES, BEVEL_VMESH_METHODS, BEVEL_MITER_MODES,
} from './mesh-bevel.js';
import { normalizeMoveSelection, isElementMove, runElementMove } from './mesh-element-move.js';
import { loopCut, MAX_LOOP_CUTS } from './mesh-loopcut.js';
import { CUT_OPERATIONS, normalizeCutEdit, runCutEdit, checkCutBudget } from './mesh-cut-edits.js';
import { RESHAPE_OPERATIONS, normalizeReshapeEdit, runReshapeEdit, checkReshapeBudget } from './mesh-reshape-edits.js';
import { BATCH_OPERATIONS, normalizeBatchEdit, checkBatchBudget, runBatchEdit } from './mesh-batch-ops.js';
import { unwrapUv, UV_UNWRAP_METHODS, UV_PACK_SHAPES, UV_ROTATION_METHODS } from './mesh-uv.js';
import { projectUv, packUvIslands, UV_PROJECTION_MODES } from './mesh-uv-project.js';
import { stitchUvs } from './mesh-uv-edit.js';
import { runKernel, KernelDeferred } from './kernel-offload.js';
import { validateField } from './mesh-fields.js';
import { setPosition, displaceMesh } from './mesh-field-edits.js';
import { normalizeDisplaceSource } from './mesh-displace-keys.js';
import { normalizeVertexColorEdit, normalizeVertexGroupEdit, setNamedAttribute, setVertexColor, setVertexGroup, VERTEX_GROUP_EXTRA_FIELDS } from './mesh-attribute-edits.js';
import { NORMAL_EDIT_EXTRA_FIELDS } from './mesh-normal-modifiers.js';
import { normalizeStoreAttributeEdit } from './mesh-named-attributes.js';
import {
  subdivideMesh,
  subdivisionSize,
  MAX_SUBDIVISION_LEVELS,
  MAX_CREASE_SHARPNESS,
  SUBDIVIDE_MODES,
  SUBDIVIDE_BOUNDARY_SMOOTH,
  SUBDIVIDE_UV_SMOOTH,
} from './mesh-subdivide.js';
import { decimateMesh, DECIMATE_MODES, DECIMATE_DELIMITERS } from './mesh-decimate.js';
import { isModifierOperation, normalizeModifierEdit, runModifierEdit } from './mesh-modifiers.js';
import { sculptMesh, checkSculptBudget } from './mesh-sculpt.js';
import { radialProblem, normalizeRadial } from './sculpt-radial.js';
import { frameProblem, normalizeFrame } from './sculpt-frame.js';
import { isSurfaceBrushStroke, requireSurfaceBrushes, SURFACE_BRUSH_TYPES } from './sculpt-brush-hooks.js';
import { shrinkwrapMesh } from './mesh-shrinkwrap.js';
import { normalizeShrinkwrapProjection, normalizeDisplaceDirection, SHRINKWRAP_PROJECTION_FIELDS } from './mesh-projection-options.js';
import { triangulatedSurface } from './mesh-surface-distance.js';
import { createTriangleSurfaceIndex } from './mesh-query.js';
import './mesh-field-surfaces.js';
import './field-rotation.js';
import './field-matrix.js';
import './field-list.js';
import './field-mesh-inputs.js';
import './field-voronoi.js';
import './field-textures.js';
import './field-coordinates.js';
import './mesh-hull-modifiers.js';
import './mesh-join.js';
import './mesh-ocean-modifier.js';
import './mesh-build-modifier.js';
import './mesh-zone-modifiers.js';
import './mesh-points-modifier.js';
import './mesh-to-curve-modifier.js';
import './mesh-data-transfer.js';
import './mesh-weight-modifiers.js';
import './mesh-surface-deform.js';
import './mesh-relax.js';
import { isSculptFilterEntry, requireSculptFilters } from './sculpt-filter-hooks.js';
import './mesh-advanced-deform.js';
import { assertSlotsKept } from './mesh-material-slots.js';
import { remeshGridSize, REMESH_MODES, MAX_REMESH_RESOLUTION } from './mesh-remesh.js';
import { remeshWithFinish, MAX_REMESH_RELAX_ITERATIONS, REMESH_FINISH_FIELDS } from './mesh-remesh-finish.js';
import { retopoMesh } from './mesh-retopo.js';
import { INSET_FLAG_NAMES } from './mesh-inset-options.js';
import { BRIDGE_OPTION_FIELDS, GRID_FILL_OPTION_FIELDS } from './mesh-bridge-options.js';
import { EDGE_SPLIT_OPTION_FIELDS } from './mesh-edgesplit-options.js';
import { JOIN_COMPARE_NAMES } from './mesh-tris-to-quads-options.js';
import { RETOPO_MODES, MIN_RETOPO_FACES, MAX_RETOPO_FACES, MAX_RETOPO_RELAX_ITERATIONS } from './mesh-operations.js';
import {
  MESH_EDIT_OPERATIONS, MAX_MESH_EDITS, MAX_MATERIAL_SLOTS, STACK_OPERATIONS, MAX_STACK_NODES, ELEMENT_SELECTION_FIELDS, ELEMENT_MOVE_OPERATIONS, SCULPT_STROKE_TYPES, SCULPT_FALLOFF_TYPES, SCULPT_SYMMETRY_AXES, MAX_SCULPT_STROKES, SHRINKWRAP_MODES, SHRINKWRAP_WRAP_MODES,
  MAX_ARRAY_COUNT,
} from './mesh-operations.js';
export { MESH_EDIT_OPERATIONS, MAX_MESH_EDITS, STACK_OPERATIONS, MAX_STACK_NODES };

// Replayable edit log for agent recipes. Each edit is plain JSON; names follow Blender's bmesh.ops where they match.

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;
const MAX_OFFSET = 1e6;


// A failure inside an edit keeps its field path when it has one, so the agent sees edits[2].maxDistance, and otherwise
// gets the edit position and name in front of the message.
function editFailure(error, index, label) {
  if (typeof error?.fieldPath === 'string' && error.message.startsWith(error.fieldPath)) {
    error.message = `edits[${index}].${error.message}`;
    error.fieldPath = `edits[${index}].${error.fieldPath}`;
    return error;
  }
  return new error.constructor(`Mesh edit ${index} (${label}): ${error.message}`);
}

function finiteNumber(value, index, label, { minimum = -MAX_OFFSET, maximum = MAX_OFFSET, exclusiveMinimum = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum || (exclusiveMinimum && value === minimum)) {
    throw editField(index, label, value, `a number ${exclusiveMinimum ? 'above' : 'from'} ${minimum}${maximum < MAX_OFFSET ? ` to ${maximum}` : ''}, such as ${exclusiveMinimum ? minimum + 1 : Math.min(Math.max(1, minimum), maximum)}`);
  }
  return value;
}

function mirrorAxes(value, index) {
  const valid = Array.isArray(value) && value.length >= 1 && value.length <= 3 && value.every(axis => ['x', 'y', 'z'].includes(axis)) && new Set(value).size === value.length;
  if (!valid) throw editField(index, 'axes', value, 'one to three different axes from "x", "y", "z", such as ["x", "z"]');
  return [...value];
}

function vector(value, index, label) {
  if (!Array.isArray(value) || value.length !== 3) throw editField(index, label, value, 'an array of three numbers, such as [0, 1, 0]');
  return value.map(component => finiteNumber(component, index, label));
}

// A displace edit reads its height from a field expression or from a material graph or image `source`, never both.
function normalizeDisplaceHeight(edit, normalized, index) {
  if (edit.field !== undefined && edit.source !== undefined) throw editField(index, 'source', edit.source, 'left out when the edit has a field; pass either "field" or "source"');
  if (edit.source === undefined) {
    normalized.field = checkedField(edit.field, index, 'field', 'scalar');
    return;
  }
  try {
    normalized.source = normalizeDisplaceSource(edit.source);
  } catch (error) {
    throw editField(index, 'source', edit.source, error.message);
  }
}

function checkedField(expression, index, label, kind) {
  try {
    validateField(expression, { kind });
  } catch (error) {
    throw editField(index, label, expression, `a ${kind} field expression such as ${kind === 'vector' ? '[0, 1, 0]' : '0.5'} (${error.message})`);
  }
  return expression;
}

/** translation, rotation (XYZW quaternion) and scale that place a primitive in the mesh's local space. */
function normalizePlacement(edit, normalized, index) {
  normalized.translation = edit.translation === undefined ? [0, 0, 0] : vector(edit.translation, index, 'translation');
  normalized.scale = edit.scale === undefined ? [1, 1, 1] : vector(edit.scale, index, 'scale');
  if (normalized.scale.some(value => value <= 0)) throw editField(index, 'scale', normalized.scale, 'three numbers above 0, such as [1, 1, 1]');
  if (edit.rotation === undefined) {
    normalized.rotation = [0, 0, 0, 1];
    return;
  }
  if (!Array.isArray(edit.rotation) || edit.rotation.length !== 4) throw editField(index, 'rotation', edit.rotation, 'an XYZW quaternion of four numbers, such as [0, 0, 0, 1]');
  const rotation = edit.rotation.map(component => finiteNumber(component, index, 'rotation'));
  const length = Math.hypot(...rotation);
  if (length === 0) throw editField(index, 'rotation', rotation, 'a nonzero XYZW quaternion, such as [0, 0, 0, 1]');
  normalized.rotation = rotation.map(component => component / length);
}

const SCULPT_STROKE_EXTRA_FIELDS = Object.freeze({
  displace: ['direction'],
  grab: ['delta'],
  crease: ['pinch'],
});

function normalizeStroke(stroke, index, strokeIndex) {
  const label = `strokes[${strokeIndex}]`;
  if (isSculptFilterEntry(stroke)) return requireSculptFilters(stroke).normalize(stroke, index, label);
  if (!stroke || typeof stroke !== 'object' || Array.isArray(stroke)) throw editField(index, label, stroke, `an object such as { "type": "${SCULPT_STROKE_TYPES[0]}", "center": [0, 0, 0], "radius": 0.5, "strength": 0.2 }`);
  if (isSurfaceBrushStroke(stroke)) return requireSurfaceBrushes(stroke).prepare(stroke, (field, value, expected) => editField(index, `${label}.${field}`, value, expected));
  if (!SCULPT_STROKE_TYPES.includes(stroke.type)) throw editField(index, `${label}.type`, stroke.type, `one of ${[...SCULPT_STROKE_TYPES, ...SURFACE_BRUSH_TYPES].join(', ')}`);
  const allowed = ['type', 'center', 'radius', 'strength', 'falloff', ...(SCULPT_STROKE_EXTRA_FIELDS[stroke.type] ?? [])];
  for (const key of Object.keys(stroke)) {
    if (!allowed.includes(key)) throw editField(index, `${label}.${key}`, stroke[key], `one of ${allowed.join(', ')}; remove "${key}"`);
  }
  const normalized = {
    type: stroke.type,
    center: vector(stroke.center, index, `${label}.center`),
    radius: finiteNumber(stroke.radius, index, `${label}.radius`, { minimum: 0, exclusiveMinimum: true }),
    strength: finiteNumber(stroke.strength, index, `${label}.strength`),
  };
  if (stroke.falloff !== undefined) {
    if (!SCULPT_FALLOFF_TYPES.includes(stroke.falloff)) throw editField(index, `${label}.falloff`, stroke.falloff, `one of ${SCULPT_FALLOFF_TYPES.join(', ')}`);
    normalized.falloff = stroke.falloff;
  }
  if (['smooth', 'smooth_mask', 'flatten'].includes(stroke.type) && (normalized.strength < 0 || normalized.strength > 1)) {
    throw editField(index, `${label}.strength`, normalized.strength, `a number from 0 to 1 for a ${stroke.type} stroke, such as 0.5`);
  }
  if (['pinch', 'scrape', 'mask'].includes(stroke.type) && (normalized.strength < -1 || normalized.strength > 1)) {
    throw editField(index, `${label}.strength`, normalized.strength, `a number from -1 to 1 for a ${stroke.type} stroke, such as 0.5`);
  }
  if (stroke.type === 'displace') {
    normalized.direction = vector(stroke.direction, index, `${label}.direction`);
    if (normalized.direction.every(component => component === 0)) throw editField(index, `${label}.direction`, normalized.direction, 'a nonzero direction, such as [0, 0, 1]');
  } else if (stroke.type === 'grab') {
    normalized.delta = vector(stroke.delta, index, `${label}.delta`);
  } else if (stroke.type === 'crease' && stroke.pinch !== undefined) {
    normalized.pinch = finiteNumber(stroke.pinch, index, `${label}.pinch`, { minimum: 0, maximum: 1 });
  }
  return normalized;
}

function normalizeFalloff(falloff, index) {
  if (!falloff || typeof falloff !== 'object') throw editField(index, 'falloff', falloff, 'an object such as { "radius": 1, "curve": "smooth", "connected": false }');
  for (const key of Object.keys(falloff)) {
    if (!['radius', 'curve', 'connected'].includes(key)) throw editField(index, `falloff.${key}`, falloff[key], `one of the falloff fields radius, curve, connected; remove "${key}"`);
  }
  const curve = falloff.curve ?? 'smooth';
  if (!Object.hasOwn(FALLOFF_CURVES, curve)) throw editField(index, 'falloff.curve', curve, `one of ${Object.keys(FALLOFF_CURVES).join(', ')}`);
  if (falloff.connected !== undefined && typeof falloff.connected !== 'boolean') throw editField(index, 'falloff.connected', falloff.connected, 'true or false');
  return {
    radius: finiteNumber(falloff.radius, index, 'falloff.radius', { minimum: 0, exclusiveMinimum: true }),
    curve, connected: falloff.connected ?? false,
  };
}

const MAX_TRANSFORM_SCALE = 1000;

function normalizeTransformRotation(rotation, index) {
  if (!rotation || typeof rotation !== 'object' || Array.isArray(rotation)) throw editField(index, 'rotation', rotation, 'an object such as { "axis": [0, 1, 0], "angle": 1.5708 } (angle in radians)');
  for (const key of Object.keys(rotation)) {
    if (!['axis', 'angle'].includes(key)) throw editField(index, `rotation.${key}`, rotation[key], `one of the rotation fields axis, angle; remove "${key}"`);
  }
  const axis = vector(rotation.axis, index, 'rotation.axis');
  if (axis.every(component => component === 0)) throw editField(index, 'rotation.axis', axis, 'a direction that is not all zeros, such as [0, 1, 0]');
  const angle = finiteNumber(rotation.angle, index, 'rotation.angle', { minimum: -2 * Math.PI, maximum: 2 * Math.PI });
  return { axis, angle };
}

// A factor may be negative, which mirrors the selection across that axis (its faces are turned back outward); 0 would flatten it.
function normalizeScaleFactor(factor, index) {
  const bounds = { minimum: 0, maximum: MAX_TRANSFORM_SCALE, exclusiveMinimum: true };
  if (typeof factor !== 'number') return finiteNumber(factor, index, 'scale', bounds);
  const magnitude = finiteNumber(Math.abs(factor), index, 'scale', bounds);
  return factor < 0 ? -magnitude : magnitude;
}

function normalizeTransformScale(scale, index) {
  if (!Array.isArray(scale)) return normalizeScaleFactor(scale, index);
  if (scale.length !== 3) throw editField(index, 'scale', scale, 'one number other than 0, or an array of three, such as 0.5 or [1, -1, 1] (a negative factor mirrors)');
  return scale.map(component => normalizeScaleFactor(component, index));
}

/** True when the scale has an odd number of negative factors, which turns the selection inside out unless its faces are flipped. */
export function mirrorsSelection(scale) {
  if (scale === undefined) return false;
  const factors = Array.isArray(scale) ? scale : [scale, scale, scale];
  return factors.filter(factor => factor < 0).length % 2 === 1;
}

// rotation.angle is radians; a value in degrees is the usual slip, so the bound error says so.
function normalizeTransformSelection(edit, normalized, index) {
  if (edit.rotation === undefined && edit.scale === undefined) throw editField(index, 'rotation', undefined, 'a rotation such as { "axis": [0, 1, 0], "angle": 0.5 } (radians; 90 degrees is 1.5708), a scale such as 0.5, or both');
  if (edit.pivot !== undefined) normalized.pivot = vector(edit.pivot, index, 'pivot');
  if (edit.rotation !== undefined) {
    try {
      normalized.rotation = normalizeTransformRotation(edit.rotation, index);
    } catch (error) {
      if (error.fieldPath?.endsWith('rotation.angle')) error.message += ' The angle is in radians (90 degrees is 1.5708), not degrees.';
      throw error;
    }
  }
  if (edit.scale !== undefined) normalized.scale = normalizeTransformScale(edit.scale, index);
  if (edit.falloff !== undefined) normalized.falloff = normalizeFalloff(edit.falloff, index);
  if (edit.falloff !== undefined && mirrorsSelection(normalized.scale)) {
    throw editField(index, 'scale', edit.scale, 'positive when a falloff is given, because a fading mirror folds the mesh through itself; mirror without a falloff');
  }
  if ((edit.verts !== undefined || edit.edges !== undefined) && mirrorsSelection(normalized.scale)) {
    throw editField(index, 'scale', edit.scale, 'positive when verts or edges are given, because a mirrored part of a mesh has no faces to turn outward; select faces with select to mirror');
  }
}

// Option fields of the inset, triangulate and tris to quads edits, listed here because MESH_EDIT_OPERATIONS loads with the core scene bundle.
const OPTION_FIELDS_OUTSIDE_CORE = Object.freeze({
  inset_region: INSET_FLAG_NAMES,
  inset_individual: INSET_FLAG_NAMES,
  triangulate: Object.freeze(['quadMethod', 'ngonMethod']),
  tris_to_quads: Object.freeze(['shapeAngle', ...JOIN_COMPARE_NAMES]),
  bridge_edge_loops: BRIDGE_OPTION_FIELDS,
  subdivide_edges: EDGE_SPLIT_OPTION_FIELDS,
  grid_fill: GRID_FILL_OPTION_FIELDS,
  retopo: Object.freeze(['creaseAngle']),
  vertex_group: VERTEX_GROUP_EXTRA_FIELDS,
  normal_edit: NORMAL_EDIT_EXTRA_FIELDS,
});

// The fields an op takes: its listed fields, plus the vertex and edge selections a move takes instead of a face rule.
function editFields(op, definition) {
  if (op === 'solidify') return [...definition.fields, ...SOLIDIFY_OPTION_FIELDS];
  if (op === 'remesh') return [...definition.fields, ...REMESH_FINISH_FIELDS];
  if (op === 'array') return [...definition.fields, ...ARRAY_SHAPE_FIELDS];
  if (op === 'shrinkwrap') return [...definition.fields, ...SHRINKWRAP_PROJECTION_FIELDS];
  if (op === 'mirror') return [...definition.fields, ...MIRROR_OPTION_FIELDS];
  if (Object.hasOwn(OPTION_FIELDS_OUTSIDE_CORE, op)) return [...definition.fields, ...OPTION_FIELDS_OUTSIDE_CORE[op]];
  if (op === 'bevel') return [...definition.fields, ...BEVEL_OPTION_FIELDS];
  return ELEMENT_MOVE_OPERATIONS.includes(op) ? [...definition.fields, ...ELEMENT_SELECTION_FIELDS] : definition.fields;
}

const MAX_UV_STITCH_EDGES = 65536;
const UV_STITCH_FIELDS = Object.freeze(['edges']);

function normalizeUvStitchEdit(edit, index) {
  for (const key of Object.keys(edit)) {
    if (key !== 'op' && !UV_STITCH_FIELDS.includes(key)) {
      throw editField(index, key, edit[key], `one of the fields uv_stitch takes: ${UV_STITCH_FIELDS.join(', ')}; remove "${key}"`);
    }
  }
  const normalized = { op: 'uv_stitch' };
  if (Array.isArray(edit.edges)) {
    if (edit.edges.length === 0 || edit.edges.length > MAX_UV_STITCH_EDGES) {
      throw editField(index, 'edges', edit.edges, `an array of 1 to ${MAX_UV_STITCH_EDGES} whole edge indices such as [0, 1], or an edge rule such as { "edges": [[0, 1]] }`);
    }
    for (const edge of edit.edges) {
      if (!Number.isInteger(edge) || edge < 0) {
        throw editField(index, 'edges', edit.edges, 'whole edge indices >= 0, such as [0, 1]');
      }
    }
    normalized.edges = [...edit.edges];
    return normalized;
  }
  const rule = editEdgeRule(
    edit.edges,
    index,
    'edges',
    'an array of edge indices such as [0, 1] or an edge rule such as { "edges": [[0, 1]] } or { "all": true }',
  );
  if (Object.keys(rule).length === 0) {
    throw editField(index, 'edges', edit.edges, 'an array of edge indices such as [0, 1] or an edge rule such as { "edges": [[0, 1]] } or { "all": true }');
  }
  normalized.edges = rule;
  return normalized;
}

/** Validate an edit list without running it. Returns normalized copies with default names filled in. */
export function normalizeMeshEdits(edits) {
  if (!Array.isArray(edits)) throw invalidField('edits', edits, 'an array of edits, such as [{ "op": "subdivide", "levels": 1 }]', TypeError);
  if (edits.length > MAX_MESH_EDITS) throw new RangeError(`A mesh holds at most ${MAX_MESH_EDITS} edits. Apply fewer or start from a new base.`);
  return edits.map((edit, index) => {
    if (!edit || typeof edit !== 'object' || Array.isArray(edit)) throw invalidField(`edits[${index}]`, edit, 'an object such as { "op": "subdivide", "levels": 1 }', TypeError);
    if (edit.op === 'uv_stitch') return normalizeUvStitchEdit(edit, index);
    const definition = Object.hasOwn(MESH_EDIT_OPERATIONS, edit.op) ? MESH_EDIT_OPERATIONS[edit.op] : undefined;
    if (!definition) throw editField(index, 'op', edit.op, `one of ${Object.keys(MESH_EDIT_OPERATIONS).join(', ')}`);
    for (const key of Object.keys(edit)) {
      if (key !== 'op' && !editFields(edit.op, definition).includes(key)) throw editField(index, key, edit[key], `one of the fields ${edit.op} takes: ${editFields(edit.op, definition).join(', ')}; remove "${key}"`);
    }
    const normalized = { op: edit.op };
    const movesElements = normalizeMoveSelection(edit, normalized, index);
    const skipDefaultSelect = (edit.op === 'spin' && edit.edges !== undefined)
      || (edit.op === 'vertex_group' && (edit.verts !== undefined || edit.action === 'rename' || edit.action === 'delete'));
    if (definition.fields.includes('select') && !movesElements && !skipDefaultSelect) {
      if (edit.select === undefined && ['delete', 'tag', 'dissolve_faces', 'material_slot'].includes(edit.op)) throw editField(index, 'select', edit.select, 'a face rule such as { "all": true } or { "tag": "top" }');
      normalized.select = edit.select ?? { all: true };
    }
    if (definition.fields.includes('name')) {
      const name = edit.name ?? (['tag', 'vertex_group', 'store_attribute'].includes(edit.op) ? undefined : `${edit.op.split('_')[0]}-${index + 1}`);
      if (typeof name !== 'string' || !NAME_PATTERN.test(name)) throw editField(index, 'name', name, '1 to 48 letters, digits, dots, dashes or underscores, such as "lid.cap"');
      normalized.name = name;
    }
    switch (edit.op) {
      case 'extrude_face_region':
      case 'extrude_individual':
        normalized.offset = finiteNumber(edit.offset, index, 'offset');
        if (edit.direction !== undefined) normalized.direction = vector(edit.direction, index, 'direction');
        if (edit.alongNormals !== undefined) {
          if (typeof edit.alongNormals !== 'boolean') throw editField(index, 'alongNormals', edit.alongNormals, 'true or false');
          if (edit.alongNormals && edit.direction !== undefined) throw editField(index, 'direction', edit.direction, 'left out when alongNormals is true');
          normalized.alongNormals = edit.alongNormals;
        }
        break;
      case 'inset_region':
      case 'inset_individual':
        normalized.thickness = finiteNumber(edit.thickness, index, 'thickness', { minimum: 0, exclusiveMinimum: true });
        normalized.depth = edit.depth === undefined ? 0 : finiteNumber(edit.depth, index, 'depth');
        for (const flag of INSET_FLAG_NAMES) {
          if (edit[flag] === undefined) continue;
          if (typeof edit[flag] !== 'boolean') throw editField(index, flag, edit[flag], 'true or false');
          normalized[flag] = edit[flag];
        }
        break;
      case 'translate':
        normalized.offset = vector(edit.offset, index, 'offset');
        if (edit.falloff !== undefined) normalized.falloff = normalizeFalloff(edit.falloff, index);
        break;
      case 'transform_selection':
        normalizeTransformSelection(edit, normalized, index);
        break;
      case 'boolean': {
        if (!BOOLEAN_OPERATIONS.includes(edit.operation)) throw editField(index, 'operation', edit.operation, `one of ${BOOLEAN_OPERATIONS.join(', ')}`);
        normalized.operation = edit.operation;
        const isRecord = edit.cutter && typeof edit.cutter === 'object' && !Array.isArray(edit.cutter);
        const namesGeometry = isRecord && Object.hasOwn(edit.cutter, 'geometry');
        if (!isRecord || (!namesGeometry && typeof edit.cutter.type !== 'string')) {
          throw editField(index, 'cutter', edit.cutter, 'a primitive record such as { "type": "cylinder", "segments": 32 } or a recipe geometry such as { "geometry": "tool" }');
        }
        normalized.cutter = edit.cutter;
        normalizePlacement(edit, normalized, index);
        break;
      }
      case 'sculpt':
        if (!Array.isArray(edit.strokes) || edit.strokes.length < 1 || edit.strokes.length > MAX_SCULPT_STROKES) {
          throw editField(index, 'strokes', edit.strokes, `an array of 1 to ${MAX_SCULPT_STROKES} brush strokes, such as [{ "type": "${SCULPT_STROKE_TYPES[0]}", "center": [0, 0, 0], "radius": 0.5, "strength": 0.2 }]`);
        }
        normalized.strokes = edit.strokes.map((stroke, strokeIndex) => normalizeStroke(stroke, index, strokeIndex));
        if (edit.symmetry !== undefined) {
          if (!Array.isArray(edit.symmetry) || edit.symmetry.some(axis => !SCULPT_SYMMETRY_AXES.includes(axis))) {
            throw editField(index, 'symmetry', edit.symmetry, `an array of axes from ${SCULPT_SYMMETRY_AXES.join(', ')}, such as ["x"]`);
          }
          normalized.symmetry = Array.from(new Set(edit.symmetry));
        }
        if (edit.radial !== undefined) {
          const radialIssue = radialProblem(edit.radial);
          if (radialIssue) throw editField(index, 'radial', edit.radial, radialIssue);
          normalized.radial = normalizeRadial(edit.radial);
        }
        if (edit.frame !== undefined) {
          const frameIssue = frameProblem(edit.frame);
          if (frameIssue) throw editField(index, 'frame', edit.frame, frameIssue);
          normalized.frame = normalizeFrame(edit.frame);
        }
        break;
      case 'shrinkwrap': {
        const isRecord = edit.target && typeof edit.target === 'object' && !Array.isArray(edit.target);
        const namesGeometry = isRecord && Object.hasOwn(edit.target, 'geometry');
        if (
          !isRecord
          || (namesGeometry && (typeof edit.target.geometry !== 'string' || edit.target.geometry.length === 0 || Object.hasOwn(edit.target, 'type')))
          || (!namesGeometry && typeof edit.target.type !== 'string')
        ) {
          throw editField(index, 'target', edit.target, 'a primitive record such as { "type": "sphere", "radius": 0.5 } or a recipe geometry such as { "geometry": "target" }');
        }
        normalized.target = edit.target;
        normalizePlacement(edit, normalized, index);
        if (!SHRINKWRAP_MODES.includes(edit.mode ?? 'nearest')) throw editField(index, 'mode', edit.mode, `one of ${SHRINKWRAP_MODES.join(', ')}`);
        normalized.mode = edit.mode ?? 'nearest';
        if (edit.wrapMode !== undefined) {
          if (!SHRINKWRAP_WRAP_MODES.includes(edit.wrapMode)) throw editField(index, 'wrapMode', edit.wrapMode, `one of ${SHRINKWRAP_WRAP_MODES.join(', ')}`);
          normalized.wrapMode = edit.wrapMode;
        }
        normalizeShrinkwrapProjection(edit, normalized, index, vector);
        normalized.offset = edit.offset === undefined ? 0 : finiteNumber(edit.offset, index, 'offset', { minimum: 0 });
        if (edit.maxDistance !== undefined) normalized.maxDistance = finiteNumber(edit.maxDistance, index, 'maxDistance', { minimum: 0 });
        if (!['error', 'keep'].includes(edit.onMiss ?? 'error')) throw editField(index, 'onMiss', edit.onMiss, '"error" or "keep"');
        normalized.onMiss = edit.onMiss ?? 'error';
        if (edit.group !== undefined) {
          if (typeof edit.group !== 'string' || !NAME_PATTERN.test(edit.group)) throw editField(index, 'group', edit.group, '1 to 48 letters, digits, dots, dashes or underscores naming a vertex group, such as "mask"');
          normalized.group = edit.group;
        }
        break;
      }
      case 'mirror':
        if (edit.axes !== undefined && edit.axis !== undefined) throw editField(index, 'axes', edit.axes, 'left out when axis is given: pass axis for one plane or axes for one to three, not both');
        if (edit.axes === undefined && !['x', 'y', 'z'].includes(edit.axis ?? 'x')) throw editField(index, 'axis', edit.axis, '"x", "y" or "z"');
        if (edit.axes === undefined) normalized.axis = edit.axis ?? 'x';
        else normalized.axes = mirrorAxes(edit.axes, index);
        for (const flag of ['bisect', 'flip']) {
          if (editBoolean(edit[flag], index, flag)) normalized[flag] = true;
        }
        normalizeMirrorOptions(edit, normalized, index, finiteNumber);
        if (normalized.flip && !normalized.bisect && !normalized.clipping) throw editField(index, 'flip', true, 'used with bisect: true, because flip chooses the side bisect keeps; remove flip or set bisect');
        normalized.merge = edit.merge === undefined ? 0.001 : finiteNumber(edit.merge, index, 'merge', { minimum: 0, maximum: 1e3 });
        break;
      case 'array':
        if (!Number.isInteger(edit.count ?? 2) || (edit.count ?? 2) < 1 || (edit.count ?? 2) > MAX_ARRAY_COUNT) throw editField(index, 'count', edit.count, `a whole number from 1 to ${MAX_ARRAY_COUNT}, such as 4`);
        normalized.count = edit.count ?? 2;
        normalized.offset = edit.offset === undefined ? [0, 0, 0] : vector(edit.offset, index, 'offset');
        normalized.relativeOffset = edit.relativeOffset === undefined ? (edit.offset === undefined ? [1, 0, 0] : [0, 0, 0]) : vector(edit.relativeOffset, index, 'relativeOffset');
        normalized.merge = edit.merge === undefined ? 0 : finiteNumber(edit.merge, index, 'merge', { minimum: 0, maximum: 1e3 });
        Object.assign(normalized, normalizeArrayShape(edit, (field, value, expected) => { throw editField(index, field, value, expected); }));
        // Budget checks read count; for fitLength it holds an upper bound and the array runner drops it.
        if (edit.fitLength !== undefined) normalized.count = fitLengthCopyBound(normalized);
        if (normalized.shape !== undefined && normalized.shape !== 'line') {
          for (const field of ['offset', 'relativeOffset']) {
            if (normalized.shape !== 'transform' || edit[field] === undefined) delete normalized[field];
          }
        }
        break;
      case 'solidify':
        normalized.thickness = finiteNumber(edit.thickness, index, 'thickness', { minimum: 0, exclusiveMinimum: true });
        normalized.offset = edit.offset === undefined ? -1 : finiteNumber(edit.offset, index, 'offset', { minimum: -1, maximum: 1 });
        if (edit.mode !== undefined && !['simple', 'complex'].includes(edit.mode)) throw editField(index, 'mode', edit.mode, '"simple" or "complex"');
        if (edit.mode !== undefined) normalized.mode = edit.mode;
        if (edit.evenThickness !== undefined && typeof edit.evenThickness !== 'boolean') throw editField(index, 'evenThickness', edit.evenThickness, 'true or false');
        if (normalized.mode !== 'complex') normalized.evenThickness = edit.evenThickness ?? true;
        else if (edit.evenThickness !== undefined) throw editField(index, 'evenThickness', edit.evenThickness, 'left out with mode "complex"; use thicknessMode instead');
        normalizeSolidifyOptions(edit, normalized, index);
        break;
      case 'bevel': {
        if (edit.affect !== undefined && !BEVEL_AFFECT_TYPES.includes(edit.affect)) throw editField(index, 'affect', edit.affect, `one of ${BEVEL_AFFECT_TYPES.join(', ')}`);
        if (edit.affect !== undefined) normalized.affect = edit.affect;
        const affect = normalized.affect ?? 'edges';
        if (affect === 'vertices') {
          if (edit.edges !== undefined) normalized.edges = editEdgeRule(edit.edges, index, 'edges', 'an edge rule such as { "all": true }, { "angle": 30 }, { "between": [faceRule, faceRule] } or { "boundaryOf": faceRule }');
          if (edit.verts !== undefined) normalized.verts = editRuleObject(edit.verts, index, 'verts', 'a vertex rule such as { "all": true }, { "vertices": [0, 1] }, { "valence": 4 } or { "inside": { "min": [x, y, z], "max": [x, y, z] } }');
        } else {
          if (edit.verts !== undefined) throw editField(index, 'verts', edit.verts, 'left out unless affect is "vertices"');
          normalized.edges = edit.edges === undefined ? { angle: 30 } : editEdgeRule(edit.edges, index, 'edges', 'an edge rule such as { "all": true }, { "angle": 30 }, { "between": [faceRule, faceRule] } or { "boundaryOf": faceRule }');
        }
        normalized.width = finiteNumber(edit.width, index, 'width', { minimum: 0, exclusiveMinimum: true });
        if (!Number.isInteger(edit.segments ?? 1) || (edit.segments ?? 1) < 1 || (edit.segments ?? 1) > MAX_BEVEL_SEGMENTS) throw editField(index, 'segments', edit.segments, `a whole number from 1 to ${MAX_BEVEL_SEGMENTS}, such as 3`);
        normalized.segments = edit.segments ?? 1;
        normalizeBevelOptions(edit, normalized, index);
        if (edit.clampOverlap !== undefined && typeof edit.clampOverlap !== 'boolean') throw editField(index, 'clampOverlap', edit.clampOverlap, 'true or false');
        normalized.clampOverlap = edit.clampOverlap ?? true;
        if (edit.offsetType !== undefined) {
          if (!BEVEL_OFFSET_TYPES.includes(edit.offsetType)) throw editField(index, 'offsetType', edit.offsetType, `one of ${BEVEL_OFFSET_TYPES.join(', ')}`);
          normalized.offsetType = edit.offsetType;
        }
        if (edit.vmeshMethod !== undefined) {
          if (!BEVEL_VMESH_METHODS.includes(edit.vmeshMethod)) throw editField(index, 'vmeshMethod', edit.vmeshMethod, `one of ${BEVEL_VMESH_METHODS.join(', ')}`);
          normalized.vmeshMethod = edit.vmeshMethod;
        }
        if (edit.miterOuter !== undefined) {
          if (!BEVEL_MITER_MODES.includes(edit.miterOuter)) throw editField(index, 'miterOuter', edit.miterOuter, `one of ${BEVEL_MITER_MODES.join(', ')}`);
          normalized.miterOuter = edit.miterOuter;
        }
        if (edit.miterInner !== undefined) {
          if (edit.miterInner !== 'sharp' && edit.miterInner !== 'arc') throw editField(index, 'miterInner', edit.miterInner, 'sharp or arc');
          normalized.miterInner = edit.miterInner;
        }
        if (edit.spread !== undefined) normalized.spread = finiteNumber(edit.spread, index, 'spread', { minimum: 0 });
        for (const flag of ['loopSlide', 'markSeam', 'markSharp', 'useWeights']) {
          if (edit[flag] !== undefined) normalized[flag] = editBoolean(edit[flag], index, flag);
        }
        break;
      }
      case 'loop_cut':
        normalized.edges = editEdgeRule(edit.edges, index, 'edges', 'a rule that picks the ring, such as { "along": [0, 1, 0] } for the vertical edges');
        if (!Number.isInteger(edit.cuts ?? 1) || (edit.cuts ?? 1) < 1 || (edit.cuts ?? 1) > MAX_LOOP_CUTS) throw editField(index, 'cuts', edit.cuts, `a whole number from 1 to ${MAX_LOOP_CUTS}, such as 1`);
        normalized.cuts = edit.cuts ?? 1;
        if (edit.factor !== undefined && normalized.cuts !== 1) throw editField(index, 'factor', edit.factor, 'left out when cuts is above 1, because factor applies only to a single cut');
        normalized.factor = edit.factor === undefined ? 0.5 : finiteNumber(edit.factor, index, 'factor', { minimum: 0, maximum: 1 });
        if (normalized.factor === 0 || normalized.factor === 1) throw editField(index, 'factor', normalized.factor, 'a number above 0 and below 1, such as 0.5');
        break;
      case 'uv_unwrap':
        if (edit.method !== 'semantic' || edit.seams !== undefined) {
          normalized.seams = edit.seams === undefined ? { angle: 60 } : editEdgeRule(edit.seams, index, 'seams', 'an edge rule such as { "angle": 60 } or { "boundaryOf": { "tag": "lid.cap" } }');
        }
        normalized.margin = edit.margin === undefined ? 0.01 : finiteNumber(edit.margin, index, 'margin', { minimum: 0, maximum: 0.2 });
        normalized.maxDistortion = edit.maxDistortion === undefined ? 0.25 : finiteNumber(edit.maxDistortion, index, 'maxDistortion', { minimum: 0, maximum: 100 });
        if (edit.method !== undefined) {
          if (!UV_UNWRAP_METHODS.includes(edit.method)) throw editField(index, 'method', edit.method, `one of ${UV_UNWRAP_METHODS.join(', ')}`);
          normalized.method = edit.method;
        }
        if (edit.shape !== undefined) {
          if (!UV_PACK_SHAPES.includes(edit.shape)) throw editField(index, 'shape', edit.shape, `one of ${UV_PACK_SHAPES.join(', ')}`);
          normalized.shape = edit.shape;
        }
        if (edit.rotationMethod !== undefined) {
          if (!UV_ROTATION_METHODS.includes(edit.rotationMethod)) throw editField(index, 'rotationMethod', edit.rotationMethod, `one of ${UV_ROTATION_METHODS.join(', ')}`);
          normalized.rotationMethod = edit.rotationMethod;
        }
        if (edit.fast !== undefined) normalized.fast = editBoolean(edit.fast, index, 'fast');
        if (edit.raysPerEdge !== undefined) normalized.raysPerEdge = editInteger(edit.raysPerEdge, index, 'raysPerEdge', 4, 64);
        break;
      case 'uv_project':
        if (!UV_PROJECTION_MODES.includes(edit.mode)) throw editField(index, 'mode', edit.mode, `one of ${UV_PROJECTION_MODES.join(', ')}`);
        normalized.mode = edit.mode;
        if (!['x', 'y', 'z'].includes(edit.axis ?? 'y')) throw editField(index, 'axis', edit.axis, '"x", "y" or "z", the cylinder or sphere axis');
        normalized.axis = edit.axis ?? 'y';
        normalized.pack = edit.pack ?? true;
        normalized.margin = edit.margin === undefined ? 0.01 : finiteNumber(edit.margin, index, 'margin', { minimum: 0, maximum: 0.2 });
        normalized.rotate = edit.rotate ?? true;
        editBoolean(normalized.pack, index, 'pack');
        editBoolean(normalized.rotate, index, 'rotate');
        if (edit.angleLimit !== undefined) normalized.angleLimit = finiteNumber(edit.angleLimit, index, 'angleLimit', { minimum: 1, maximum: 89 });
        if (edit.shape !== undefined) {
          if (!UV_PACK_SHAPES.includes(edit.shape)) throw editField(index, 'shape', edit.shape, `one of ${UV_PACK_SHAPES.join(', ')}`);
          normalized.shape = edit.shape;
        }
        if (edit.rotationMethod !== undefined) {
          if (!UV_ROTATION_METHODS.includes(edit.rotationMethod)) throw editField(index, 'rotationMethod', edit.rotationMethod, `one of ${UV_ROTATION_METHODS.join(', ')}`);
          normalized.rotationMethod = edit.rotationMethod;
        }
        break;
      case 'uv_pack':
        normalized.margin = edit.margin === undefined ? 0.01 : finiteNumber(edit.margin, index, 'margin', { minimum: 0, maximum: 0.2 });
        normalized.rotate = edit.rotate ?? true;
        editBoolean(normalized.rotate, index, 'rotate');
        if (edit.shape !== undefined) {
          if (!UV_PACK_SHAPES.includes(edit.shape)) throw editField(index, 'shape', edit.shape, `one of ${UV_PACK_SHAPES.join(', ')}`);
          normalized.shape = edit.shape;
        }
        if (edit.rotationMethod !== undefined) {
          if (!UV_ROTATION_METHODS.includes(edit.rotationMethod)) throw editField(index, 'rotationMethod', edit.rotationMethod, `one of ${UV_ROTATION_METHODS.join(', ')}`);
          normalized.rotationMethod = edit.rotationMethod;
        }
        break;
      case 'subdivide':
        if (!Number.isInteger(edit.levels ?? 1) || (edit.levels ?? 1) < 1 || (edit.levels ?? 1) > MAX_SUBDIVISION_LEVELS) {
          throw editField(index, 'levels', edit.levels, `a whole number from 1 to ${MAX_SUBDIVISION_LEVELS}, such as 1`);
        }
        normalized.levels = edit.levels ?? 1;
        if (edit.crease !== undefined) {
          normalized.crease = editEdgeRule(edit.crease, index, 'crease', 'an edge rule such as { "angle": 60 } or { "between": [faceRule, faceRule] }');
          normalized.sharpness = edit.sharpness === undefined
            ? MAX_CREASE_SHARPNESS
            : finiteNumber(edit.sharpness, index, 'sharpness', { minimum: 0, maximum: MAX_CREASE_SHARPNESS, exclusiveMinimum: true });
        } else if (edit.sharpness !== undefined) {
          throw editField(index, 'sharpness', edit.sharpness, 'left out unless a crease rule is given, such as "crease": { "angle": 60 }');
        }
        if (edit.mode !== undefined) {
          if (!SUBDIVIDE_MODES.includes(edit.mode)) throw editField(index, 'mode', edit.mode, `one of ${SUBDIVIDE_MODES.join(', ')}`);
          normalized.mode = edit.mode;
        }
        if (edit.uvSmooth !== undefined) {
          if (!SUBDIVIDE_UV_SMOOTH.includes(edit.uvSmooth)) throw editField(index, 'uvSmooth', edit.uvSmooth, `one of ${SUBDIVIDE_UV_SMOOTH.join(', ')}`);
          normalized.uvSmooth = edit.uvSmooth;
        }
        if (edit.boundarySmooth !== undefined) {
          if (!SUBDIVIDE_BOUNDARY_SMOOTH.includes(edit.boundarySmooth)) throw editField(index, 'boundarySmooth', edit.boundarySmooth, `one of ${SUBDIVIDE_BOUNDARY_SMOOTH.join(', ')}`);
          normalized.boundarySmooth = edit.boundarySmooth;
        }
        break;
      case 'set_position':
        if (edit.position === undefined && edit.offset === undefined) throw editField(index, 'position', undefined, 'a vector field expression such as [0, 1, 0], given as position or as offset');
        if (edit.position !== undefined) normalized.position = checkedField(edit.position, index, 'position', 'vector');
        if (edit.offset !== undefined) normalized.offset = checkedField(edit.offset, index, 'offset', 'vector');
        break;
      case 'displace':
        normalizeDisplaceHeight(edit, normalized, index);
        normalized.strength = edit.strength === undefined ? 1 : finiteNumber(edit.strength, index, 'strength');
        normalized.midlevel = edit.midlevel === undefined ? 0.5 : finiteNumber(edit.midlevel, index, 'midlevel');
        normalized.direction = normalizeDisplaceDirection(edit.direction, index, vector);
        if (edit.group !== undefined) {
          if (typeof edit.group !== 'string' || !NAME_PATTERN.test(edit.group)) throw editField(index, 'group', edit.group, '1 to 48 letters, digits, dots, dashes or underscores naming a vertex group, such as "mask"');
          normalized.group = edit.group;
        }
        break;
      case 'vertex_group':
        normalizeVertexGroupEdit(edit, normalized, index, { finiteNumber, checkedField });
        break;
      case 'store_attribute':
        normalizeStoreAttributeEdit(edit, normalized, index, checkedField);
        break;
      case 'vertex_color':
        normalizeVertexColorEdit(edit, normalized, index, { finiteNumber, checkedField });
        break;
      case 'decimate': {
        const mode = edit.mode ?? 'collapse';
        if (!DECIMATE_MODES.includes(mode)) throw editField(index, 'mode', edit.mode, `one of ${DECIMATE_MODES.join(', ')}`);
        if (edit.mode !== undefined) normalized.mode = mode;
        if (mode === 'collapse' || mode === 'planar') {
          if (edit.angleLimit !== undefined) normalized.angleLimit = finiteNumber(edit.angleLimit, index, 'angleLimit', { minimum: 0, maximum: 180 });
          if (edit.delimit !== undefined) {
            if (!Array.isArray(edit.delimit)) throw editField(index, 'delimit', edit.delimit, `an array of delimiters from ${DECIMATE_DELIMITERS.join(', ')}`);
            for (const entry of edit.delimit) {
              if (!DECIMATE_DELIMITERS.includes(entry)) throw editField(index, 'delimit', entry, `one of ${DECIMATE_DELIMITERS.join(', ')}`);
            }
            normalized.delimit = [...edit.delimit];
          }
          if (edit.allBoundaries !== undefined) {
            if (typeof edit.allBoundaries !== 'boolean') throw editField(index, 'allBoundaries', edit.allBoundaries, 'true or false');
            normalized.allBoundaries = edit.allBoundaries;
          }
        }
        if (mode === 'collapse') {
          normalized.ratio = finiteNumber(edit.ratio, index, 'ratio', { minimum: 0, maximum: 1, exclusiveMinimum: true });
          if (edit.symmetry !== undefined) normalized.symmetry = editAxis(edit.symmetry, index, 'symmetry');
          if (edit.group !== undefined) normalized.group = editGroupName(edit.group, index, 'group', 'keep');
          if (edit.invertGroup !== undefined) normalized.invertGroup = editBoolean(edit.invertGroup, index, 'invertGroup');
        } else if (mode === 'unsubdivide') {
          if (edit.iterations !== undefined) normalized.iterations = editInteger(edit.iterations, index, 'iterations', 1, 16);
        }
        break;
      }
      case 'remesh':
        if (edit.mode !== undefined) {
          if (!REMESH_MODES.includes(edit.mode)) throw editField(index, 'mode', edit.mode, `one of ${REMESH_MODES.join(', ')}`);
          normalized.mode = edit.mode;
        }
        if ((edit.voxelSize === undefined) === (edit.resolution === undefined)) throw editField(index, 'voxelSize', edit.voxelSize, 'exactly one of voxelSize and resolution, such as "voxelSize": 0.1');
        if (edit.voxelSize !== undefined) normalized.voxelSize = finiteNumber(edit.voxelSize, index, 'voxelSize', { minimum: 0, exclusiveMinimum: true });
        if (edit.resolution !== undefined) {
          if (!Number.isInteger(edit.resolution) || edit.resolution < 4 || edit.resolution > MAX_REMESH_RESOLUTION) {
            throw editField(index, 'resolution', edit.resolution, `a whole number from 4 to ${MAX_REMESH_RESOLUTION}, such as 32`);
          }
          normalized.resolution = edit.resolution;
        }
        if (edit.smoothIterations !== undefined) normalized.smoothIterations = editInteger(edit.smoothIterations, index, 'smoothIterations', 0, 8);
        if (edit.sharpness !== undefined) normalized.sharpness = finiteNumber(edit.sharpness, index, 'sharpness', { minimum: 0, maximum: 2 });
        if (edit.shellThickness !== undefined) normalized.shellThickness = finiteNumber(edit.shellThickness, index, 'shellThickness', { minimum: 0 });
        if (edit.relaxIterations !== undefined) normalized.relaxIterations = editInteger(edit.relaxIterations, index, 'relaxIterations', 0, MAX_REMESH_RELAX_ITERATIONS);
        if (edit.adaptivity !== undefined) normalized.adaptivity = finiteNumber(edit.adaptivity, index, 'adaptivity', { minimum: 0, maximum: 1 });
        if (edit.preserveVolume !== undefined) {
          if (typeof edit.preserveVolume !== 'boolean') throw editField(index, 'preserveVolume', edit.preserveVolume, 'true or false');
          normalized.preserveVolume = edit.preserveVolume;
        }
        normalizeRemoveDisconnected(edit, normalized, index, editField, finiteNumber);
        break;
      case 'retopo':
        normalized.targetFaces = editInteger(edit.targetFaces, index, 'targetFaces', MIN_RETOPO_FACES, MAX_RETOPO_FACES);
        if (edit.mode !== undefined) {
          if (!RETOPO_MODES.includes(edit.mode)) throw editField(index, 'mode', edit.mode, `one of ${RETOPO_MODES.join(', ')}`);
          normalized.mode = edit.mode;
        }
        if (edit.relaxIterations !== undefined) normalized.relaxIterations = editInteger(edit.relaxIterations, index, 'relaxIterations', 0, MAX_RETOPO_RELAX_ITERATIONS);
        if (edit.creaseAngle !== undefined) normalized.creaseAngle = finiteNumber(edit.creaseAngle, index, 'creaseAngle', { minimum: 0, maximum: 180 });
        break;
      case 'material_slot':
        normalized.slot = editInteger(edit.slot, index, 'slot', 0, MAX_MATERIAL_SLOTS - 1);
        break;
      case 'merge_by_distance':
        normalized.distance =finiteNumber(edit.distance ?? 1e-4, index, 'distance', { minimum: 0, maximum: 1e3 });
        break;
    }
    if (CUT_OPERATIONS.includes(edit.op)) normalizeCutEdit(edit, normalized, index, { finiteNumber, vector });
    if (RESHAPE_OPERATIONS.includes(edit.op)) normalizeReshapeEdit(edit, normalized, index, { finiteNumber, vector });
    if (BATCH_OPERATIONS.includes(edit.op)) normalizeBatchEdit(edit, normalized, index, { vector });
    if (isModifierOperation(edit.op)) normalizeModifierEdit(edit, normalized, index, { finiteNumber, checkedField });
    return normalized;
  });
}

// An array multiplies a mesh in one step, so its size must be known before it allocates.
function checkSubdivideBudget(mesh, edit, limits, index) {
  const size = subdivisionSize(mesh, edit.levels);
  if (size.vertices > limits.maxVertices || size.faces > limits.maxFaces) {
    throw editField(index, 'levels', edit.levels, `a number of levels that keeps the mesh within ${limits.maxVertices} vertices and ${limits.maxFaces} faces (this edit would make ${size.vertices} vertices and ${size.faces} faces), such as 1, or use a simpler mesh`, RangeError);
  }
}

function checkArrayBudget(mesh, edit, limits, index) {
  checkCutBudget(mesh, edit, limits, index);
  checkReshapeBudget(mesh, edit, limits, index);
  if (BATCH_OPERATIONS.includes(edit.op)) checkBatchBudget(mesh, edit, limits, index, editFailure);
  if (edit.op === 'sculpt') {
    try {
      checkSculptBudget(mesh, edit.strokes.length);
    } catch (error) {
      throw editFailure(error, index, `sculpt`);
    }
    return;
  }
  if (edit.op === 'subdivide') {
    checkSubdivideBudget(mesh, edit, limits, index);
    return;
  }
  if (edit.op === 'remesh') {
    try {
      remeshGridSize(mesh, edit);
    } catch (error) {
      throw editFailure(error, index, `remesh`);
    }
    return;
  }
  if (edit.op !== 'array') return;
  const fitted = edit.fitLength !== undefined;
  let count = edit.count;
  if (fitted) {
    try {
      count = fittedCount(mesh, edit);
    } catch (error) {
      throw editFailure(error, index, 'array');
    }
  }
  const vertices = mesh.vertexCount * count;
  const faces = mesh.faceCount * count;
  if (vertices > limits.maxVertices || faces > limits.maxFaces) {
    const field = fitted ? 'fitLength' : 'count';
    const wanted = fitted ? 'a fitLength that fits' : 'a count that keeps';
    throw editField(index, field, edit[field], `${wanted} the mesh within ${limits.maxVertices} vertices and ${limits.maxFaces} faces (this edit would make ${vertices} vertices and ${faces} faces from ${count} copies), such as ${fitted ? 'a shorter fitLength, or a larger offset' : '2'}, or use a simpler mesh`, RangeError);
  }
}

function checkBudget(mesh, limits, index, op) {
  if (mesh.vertexCount > limits.maxVertices || mesh.faceCount > limits.maxFaces) {
    throw new RangeError(`Mesh edit ${index} (${op}) grows the mesh to ${mesh.vertexCount} vertices and ${mesh.faceCount} faces, over the limit of ${limits.maxVertices} vertices or ${limits.maxFaces} faces.`);
  }
}

/** Copy of a mesh with positions scaled, rotated by a unit XYZW quaternion, then translated. */
export function transformMesh(mesh, { translation, rotation, scale }) {
  const [x, y, z, w] = rotation;
  const positions = new Float32Array(mesh.positions.length);
  for (let offset = 0; offset < positions.length; offset += 3) {
    const pointX = mesh.positions[offset] * scale[0];
    const pointY = mesh.positions[offset + 1] * scale[1];
    const pointZ = mesh.positions[offset + 2] * scale[2];
    // v' = v + 2w(q x v) + 2q x (q x v)
    const crossX = y * pointZ - z * pointY;
    const crossY = z * pointX - x * pointZ;
    const crossZ = x * pointY - y * pointX;
    positions[offset] = pointX + 2 * (w * crossX + y * crossZ - z * crossY) + translation[0];
    positions[offset + 1] = pointY + 2 * (w * crossY + z * crossX - x * crossZ) + translation[1];
    positions[offset + 2] = pointZ + 2 * (w * crossZ + x * crossY - y * crossX) + translation[2];
  }
  return createMeshData({
    positions, faceOffsets: mesh.faceOffsets, cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices, cornerEdges: mesh.cornerEdges, attributes: mesh.attributes,
  });
}

function runShrinkwrap(current, edit, resolveCutter, resolveJoinMesh) {
  if (!resolveCutter && !(Object.hasOwn(edit.target, 'geometry') && resolveJoinMesh)) {
    throw new TypeError('shrinkwrap needs a target resolver; recipe meshes provide one.');
  }
  const resolved = Object.hasOwn(edit.target, 'geometry') && resolveJoinMesh
    ? resolveJoinMesh(edit.target.geometry)
    : resolveCutter(edit.target);
  return shrinkwrapMesh(current, transformMesh(resolved, edit), edit);
}

/** Run one normalized edit on MeshData and describe what it did. */
// Field inputs that read another surface take a geometry record here, built by the same resolver as a boolean cutter.
function surfaceLoader(resolveCutter) {
  return surface => {
    if (!resolveCutter || typeof surface === 'string') throw new TypeError('A mesh edit field reads a surface given as a geometry record such as { "type": "terrain", ... }, not an id.');
    return createTriangleSurfaceIndex(triangulatedSurface(resolveCutter(surface)));
  };
}

function runEdit(current, edit, index, { resolveCutter, resolveHeight, resolveJoinMesh, limits }) {
  const loadSurface = surfaceLoader(resolveCutter);
  const result = { op: edit.op };
  if (edit.name) result.name = edit.name;
  if (isModifierOperation(edit.op)) {
    let outcome;
    try {
      outcome = runModifierEdit(current, edit, { ...limits, resolveJoinMesh, resolveCutter, transformMesh });
    } catch (error) {
      throw editFailure(error, index, `${edit.op}`);
    }
    Object.assign(result, outcome.result);
    return { mesh: outcome.mesh, result };
  }
  if (edit.op === 'boolean') {
    if (!resolveCutter) throw new TypeError(`Mesh edit ${index} (boolean) needs a cutter resolver; recipe meshes provide one.`);
    let cutter;
    try {
      cutter = transformMesh(resolveCutter(edit.cutter), edit);
    } catch (error) {
      throw editFailure(error, index, `boolean cutter`);
    }
    const cutTag = `${edit.name}.cut`;
    let outcome;
    try {
      outcome = meshBoolean(current, cutter, edit.operation, { cutTag });
    } catch (error) {
      throw editFailure(error, index, `boolean ${edit.operation}`);
    }
    result.operation = edit.operation;
    result.tags = { [cutTag]: outcome.cutterFaces };
    return { mesh: outcome.mesh, result };
  }
  if (edit.op === 'merge_by_distance') {
    const merged = mergeByDistance(current, edit.distance);
    result.removedVertices = merged.removedVertices;
    result.removedFaces = merged.removedFaces;
    return { mesh: merged.mesh, result };
  }
  if (edit.op === 'loop_cut') {
    let outcome;
    try {
      outcome = loopCut(current, edit.edges, edit);
    } catch (error) {
      throw editFailure(error, index, `loop_cut`);
    }
    result.rings = outcome.rings;
    result.closedRings = outcome.closedRings;
    result.splitEdges = outcome.splitEdges;
    result.tags = tagSummary(outcome.mesh, edit.name);
    return { mesh: outcome.mesh, result };
  }
  if (edit.op === 'bevel') {
    let outcome;
    try {
      outcome = bevelWithOptions(current, edit.edges, edit);
    } catch (error) {
      throw editFailure(error, index, `bevel`);
    }
    result.edges = outcome.bevelEdges;
    result.width = outcome.width;
    result.profile = outcome.profile;
    if (outcome.profileClamped) result.profileClamped = true;
    if (outcome.clamped) result.clamped = true;
    result.tags = tagSummary(outcome.mesh, edit.name);
    return { mesh: outcome.mesh, result };
  }
  if (CUT_OPERATIONS.includes(edit.op) || RESHAPE_OPERATIONS.includes(edit.op) || BATCH_OPERATIONS.includes(edit.op)) {
    let outcome;
    try {
      if (CUT_OPERATIONS.includes(edit.op)) outcome = runCutEdit(current, edit);
      else if (RESHAPE_OPERATIONS.includes(edit.op)) outcome = runReshapeEdit(current, edit, limits);
      else outcome = runBatchEdit(current, edit, limits);
    } catch (error) {
      throw editFailure(error, index, `${edit.op}`);
    }
    Object.assign(result, outcome.result);
    const tags = tagSummary(outcome.mesh, edit.name);
    if (Object.keys(tags).length) result.tags = tags;
    return { mesh: outcome.mesh, result };
  }
  if (edit.op === 'set_position' || edit.op === 'displace') {
    let outcome;
    try {
      outcome = edit.op === 'set_position' ? setPosition(current, edit, loadSurface) : displaceMesh(current, edit, loadSurface, resolveHeight);
    } catch (error) {
      throw editFailure(error, index, `${edit.op}`);
    }
    result.movedVertices = outcome.movedVertices;
    return { mesh: outcome.mesh, result };
  }
  if (edit.op === 'vertex_group' || edit.op === 'vertex_color') {
    let outcome;
    try {
      outcome = edit.op === 'vertex_group' ? setVertexGroup(current, edit, loadSurface) : setVertexColor(current, edit, loadSurface);
    } catch (error) {
      throw editFailure(error, index, `${edit.op}`);
    }
    if (edit.op === 'vertex_group') {
      result.group = edit.name;
      result.assignedVertices = outcome.assignedVertices;
    } else {
      result.assignedCorners = outcome.assignedCorners;
    }
    return { mesh: outcome.mesh, result };
  }
  if (edit.op === 'store_attribute') {
    let outcome;
    try {
      outcome = setNamedAttribute(current, edit, loadSurface);
    } catch (error) {
      throw editFailure(error, index, 'store_attribute');
    }
    result.attribute = edit.name;
    result.storedVertices = outcome.storedVertices;
    return { mesh: outcome.mesh, result };
  }
  if (edit.op === 'sculpt' || edit.op === 'shrinkwrap') {
    let outcome;
    try {
      outcome = edit.op === 'sculpt' ? sculptMesh(current, edit) : runShrinkwrap(current, edit, resolveCutter, resolveJoinMesh);
    } catch (error) {
      throw editFailure(error, index, `${edit.op}`);
    }
    result.movedVertices = outcome.movedVertices;
    if (outcome.missedVertices) result.missedVertices = outcome.missedVertices;
    return { mesh: outcome.mesh, result };
  }
  if (edit.op === 'subdivide') {
    let subdivided;
    try {
      subdivided = subdivideMesh(current, {
        levels: edit.levels,
        crease: edit.crease,
        sharpness: edit.sharpness,
        mode: edit.mode,
        uvSmooth: edit.uvSmooth,
        boundarySmooth: edit.boundarySmooth,
      });
    } catch (error) {
      throw editFailure(error, index, `subdivide`);
    }
    result.levels = edit.levels;
    return { mesh: subdivided, result };
  }
  if (edit.op === 'decimate') {
    let outcome;
    try {
      outcome = decimateMesh(current, edit);
    } catch (error) {
      throw editFailure(error, index, `decimate`);
    }
    result.triangles = outcome.triangles;
    if (outcome.faces) result.faces = outcome.faces;
    if (outcome.iterationsApplied !== undefined) result.iterationsApplied = outcome.iterationsApplied;
    if (!outcome.reachedTarget) result.stoppedEarly = true;
    return { mesh: outcome.mesh, result };
  }
  if (edit.op === 'remesh') {
    let outcome;
    try {
      outcome = remeshWithFinish(current, edit);
    } catch (error) {
      throw editFailure(error, index, `remesh`);
    }
    result.voxelSize = Number(outcome.voxelSize.toPrecision(5));
    if (edit.mode) result.mode = edit.mode;
    return { mesh: outcome.mesh, result };
  }
  if (edit.op === 'retopo') {
    let outcome;
    try {
      outcome = retopoMesh(current, edit);
    } catch (error) {
      throw editFailure(error, index, `retopo`);
    }
    const { faces, quadShare, deviation, relativeDeviation } = outcome.report;
    Object.assign(result, { faces, quadShare, deviation, relativeDeviation });
    return { mesh: outcome.mesh, result };
  }
  if (edit.op === 'uv_unwrap') {
    let outcome;
    try {
      // The semantic kernel is registered on the page, not in the kernel worker, so it always runs on this thread.
      const unwrapped = edit.method === 'semantic' ? unwrapUv(current, edit) : runKernel('uvUnwrap', [current, edit], unwrapUv);
      outcome = { ...unwrapped, mesh: createMeshData(unwrapped.mesh) };
    } catch (error) {
      if (error instanceof KernelDeferred) {
        throw error;
      }
      throw editFailure(error, index, `uv_unwrap`);
    }
    result.islands = outcome.islands;
    result.seamEdges = outcome.seamEdges;
    result.cutEdges = outcome.cutEdges;
    result.chartEdges = outcome.chartEdges;
    result.flipped = outcome.flipped;
    result.areaDistortion = Number(outcome.areaDistortion.toFixed(4));
    result.utilization = Number(outcome.utilization.toFixed(4));
    return { mesh: outcome.mesh, result };
  }
  if (edit.op === 'uv_project' || edit.op === 'uv_pack') {
    let outcome;
    try {
      outcome = edit.op === 'uv_project' ? projectUv(current, edit) : packUvIslands(current, edit);
    } catch (error) {
      throw editFailure(error, index, edit.op);
    }
    result.islands = outcome.islands;
    return { mesh: outcome.mesh, result };
  }
  if (edit.op === 'uv_stitch') {
    let edges;
    if (Array.isArray(edit.edges)) {
      edges = edit.edges;
    } else {
      let mask;
      try {
        mask = selectEdges(current, edit.edges, edgeFaces(current));
      } catch (error) {
        throw editFailure(error, index, 'uv_stitch');
      }
      edges = [];
      for (let edge = 0; edge < mask.length; edge += 1) {
        if (mask[edge]) edges.push(edge);
      }
      if (edges.length === 0) {
        throw editField(
          index,
          'edges',
          edit.edges,
          'an edge rule that matches at least one mesh edge, such as { "all": true } or vertex pairs { "edges": [[0, 1]] }',
        );
      }
    }
    let outcome;
    try {
      outcome = stitchUvs(current, { edges });
    } catch (error) {
      throw editFailure(error, index, 'uv_stitch');
    }
    result.stitched = outcome.stitched;
    if (outcome.skipped.length > 0) result.skipped = outcome.skipped.length;
    return { mesh: outcome.mesh, result };
  }
  if (Object.hasOwn(GENERATORS, edit.op)) {
    const generated = GENERATORS[edit.op](current, edit, { resolveCutter, resolveJoinMesh });
    result.tags = tagSummary(generated, edit.name);
    return { mesh: generated, result };
  }
  if (isElementMove(edit)) return runElementMove(current, edit, index, result, editFailure);
  let mask;
  try {
    mask = selectFaces(current, edit.select);
  } catch (error) {
    throw editFailure(error, index, `${edit.op}`);
  }
  const selected = countSelected(mask);
  if (selected === 0) throw editField(index, 'select', edit.select, 'a rule that matches at least one face, such as { "all": true } (check tags and counts with mesh_inspect)', RangeError);
  result.selected = selected;
  const editable = editMesh(current);
  let created = null;
  switch (edit.op) {
    case 'extrude_face_region':
      created = extrudeFaceRegion(editable, mask, edit);
      break;
    case 'extrude_individual':
      created = extrudeIndividual(editable, mask, edit);
      break;
    case 'inset_region':
    case 'inset_individual': {
      const inset = edit.op === 'inset_region' ? insetRegion(editable, mask, edit) : insetIndividual(editable, mask, edit);
      created = { capFaces: inset.capFaces, sideFaces: inset.sideFaces, sideTag: 'rim' };
      result.thickness = inset.thickness;
      if (inset.clamped) result.clamped = true;
      break;
    }
    case 'delete':
      result.deletedFaces = deleteFaces(editable, mask).deletedFaces;
      break;
    case 'flip_normals':
      flipFaces(editable, mask);
      break;
    case 'translate':
      result.movedVertices = translateFaces(editable, mask, edit).movedVertices;
      break;
    case 'transform_selection':
      result.movedVertices = transformFaces(editable, mask, edit).movedVertices;
      if (mirrorsSelection(edit.scale)) flipFaces(editable, mask);
      break;
    case 'material_slot':
      assignMaterialSlot(editable, Array.from(mask.keys()).filter(face => mask[face]), edit.slot);
      result.slot = edit.slot;
      break;
    case 'tag':
      tagFaces(editable, Array.from(mask.keys()).filter(face => mask[face]), edit.name);
      result.tags = { [edit.name]: selected };
      break;
  }
  if (created) {
    const sideTag = `${edit.name}.${created.sideTag ?? 'side'}`;
    tagFaces(editable, created.capFaces, `${edit.name}.cap`);
    tagFaces(editable, created.sideFaces, sideTag);
    result.tags = { [`${edit.name}.cap`]: created.capFaces.length, [sideTag]: created.sideFaces.length };
  }
  return { mesh: meshData(editable), result };
}

// Kept here, not in MESH_EDIT_OPERATIONS, because that list loads with the core scene bundle, which may not grow.
const SOLIDIFY_OPTION_FIELDS = Object.freeze(['mode', 'thicknessMode', 'maxReach', 'group', 'groupFactor', 'clamp', 'rim', 'rimOnly', 'materialOffset', 'rimMaterialOffset']);

function normalizeSolidifyOptions(edit, normalized, index) {
  const isComplex = normalized.mode === 'complex';
  if (edit.thicknessMode !== undefined) {
    if (!isComplex) throw editField(index, 'thicknessMode', edit.thicknessMode, 'used with mode "complex"; set mode: "complex" or remove thicknessMode');
    if (!['fixed', 'even', 'constraints'].includes(edit.thicknessMode)) throw editField(index, 'thicknessMode', edit.thicknessMode, '"fixed", "even" or "constraints"');
    normalized.thicknessMode = edit.thicknessMode;
  }
  if (edit.maxReach !== undefined) {
    if (!isComplex) throw editField(index, 'maxReach', edit.maxReach, 'used with mode "complex"; set mode: "complex" or remove maxReach');
    normalized.maxReach = finiteNumber(edit.maxReach, index, 'maxReach', { minimum: 1, maximum: 100 });
  }
  if (edit.group !== undefined) {
    if (typeof edit.group !== 'string' || !NAME_PATTERN.test(edit.group)) throw editField(index, 'group', edit.group, '1 to 48 letters, digits, dots, dashes or underscores naming a vertex group, such as "mask"');
    normalized.group = edit.group;
  }
  if (edit.groupFactor !== undefined) {
    if (edit.group === undefined) throw editField(index, 'groupFactor', edit.groupFactor, 'used with group, because it sets the thickness at weight 0; add group or remove groupFactor');
    normalized.groupFactor = finiteNumber(edit.groupFactor, index, 'groupFactor', { minimum: 0, maximum: 1 });
  }
  if (edit.clamp !== undefined) {
    if (isComplex) throw editField(index, 'clamp', edit.clamp, 'left out with mode "complex"; use maxReach instead');
    normalized.clamp = finiteNumber(edit.clamp, index, 'clamp', { minimum: 0, maximum: 100 });
  }
  if (edit.rim !== undefined) normalized.rim = editBoolean(edit.rim, index, 'rim');
  if (edit.rimOnly !== undefined) {
    if (isComplex) throw editField(index, 'rimOnly', edit.rimOnly, 'left out with mode "complex"');
    normalized.rimOnly = editBoolean(edit.rimOnly, index, 'rimOnly');
  }
  if (normalized.rimOnly && normalized.rim === false) throw editField(index, 'rimOnly', true, 'used with rim true, because rimOnly keeps only the rim; remove rim: false or rimOnly');
  for (const label of ['materialOffset', 'rimMaterialOffset']) {
    if (edit[label] !== undefined) normalized[label] = editInteger(edit[label], index, label, 0, MAX_MATERIAL_SLOTS - 1);
  }
}

const GENERATORS = Object.freeze({
  mirror: mirrorWithOptions,
  array: (mesh, edit, resolvers) => arrayMeshShaped(mesh, resolveArrayCaps(edit.fitLength === undefined ? edit : { ...edit, count: undefined }, resolvers)),
  solidify: (mesh, edit) => {
    if (edit.mode === 'complex') {
      const { op: unusedOp, ...options } = edit;
      return requireSolidifyComplex()(mesh, options).mesh;
    }
    return solidifyMesh(mesh, edit);
  },
});

/** Face counts of the tags an edit named `name` created (tags starting with "<name>."). */
function tagSummary(mesh, name) {
  const summary = {};
  for (const [attributeName, attribute] of Object.entries(mesh.attributes.face)) {
    if (!attributeName.startsWith(`tag:${name}.`)) continue;
    let count = 0;
    for (let face = 0; face < mesh.faceCount; face++) count += attribute.data[face] ? 1 : 0;
    summary[attributeName.slice(4)] = count;
  }
  return summary;
}

/**
 * Run an edit log on MeshData. Returns the final mesh and one compact result per edit: how many faces it selected,
 * the tags it created (and their face counts) and the mesh size after it.
 * An edit that selects no faces throws, because silently doing nothing hides a wrong selection from the agent.
 */
export function applyMeshEdits(mesh, edits, { maxVertices = 250_000, maxFaces = 250_000, resolveCutter, resolveHeight, resolveJoinMesh } = {}) {
  const normalized = normalizeMeshEdits(edits);
  const limits = { maxVertices, maxFaces };
  const results = [];
  let current = mesh;
  normalized.forEach((edit, index) => {
    checkArrayBudget(current, edit, limits, index);
    const outcome = runEdit(current, edit, index, { resolveCutter, resolveHeight, resolveJoinMesh, limits });
    assertSlotsKept(current, outcome.mesh, edit.op);
    current = outcome.mesh;
    checkBudget(current, limits, index, edit.op);
    outcome.result.after = { vertices: current.vertexCount, faces: current.faceCount };
    results.push(outcome.result);
  });
  return { mesh: current, results };
}


/**
 * Validate a modifier stack: nodes restricted to STACK_OPERATIONS, at most 16. A node may carry `enabled: false`, the
 * switch that hides a modifier without deleting it: it stays in the stack and is skipped when the stack runs.
 * `enabled: true` is the default and is not kept.
 */
export function normalizeMeshStack(stack) {
  if (!Array.isArray(stack)) throw new TypeError('stack must be an array.');
  if (stack.length > MAX_STACK_NODES) throw new RangeError(`A stack holds at most ${MAX_STACK_NODES} nodes.`);
  for (const [index, node] of stack.entries()) {
    if (!STACK_OPERATIONS.includes(node?.op)) throw new TypeError(`Stack node ${index} op must be one of ${STACK_OPERATIONS.join(', ')}.`);
    if (node.enabled !== undefined && typeof node.enabled !== 'boolean') throw editField(index, 'enabled', node.enabled, 'true or false');
  }
  // Stack nodes default their names from their own position, separately from the edit log.
  const nodes = stack.map((node, index) => {
    const { enabled, ...operationFields } = node;
    if (!MESH_EDIT_OPERATIONS[node.op].fields.includes('name')) return operationFields;
    return { ...operationFields, name: node.name ?? `${node.op}-s${index + 1}` };
  });
  let normalized;
  try {
    normalized = normalizeMeshEdits(nodes);
  } catch (error) {
    // The agent passed stack nodes, so the path names stack[n] rather than edits[n].
    if (typeof error?.fieldPath === 'string' && error.fieldPath.startsWith('edits[')) {
      error.message = error.message.replace(/^edits\[/, 'stack[');
      error.fieldPath = error.fieldPath.replace(/^edits\[/, 'stack[');
    }
    throw error;
  }
  return normalized.map((node, index) => (stack[index].enabled === false ? { ...node, enabled: false } : node));
}

/**
 * Evaluate a modifier stack after the edits, non-destructively, as Blender's modifier stack does. With a cache
 * ({ get(key), set(key, value) }) and a key for the input, every prefix of the stack is cached, so changing a late
 * node reuses the earlier ones. Returns the mesh and one result per node, marked `cached` when reused.
 */
export function evaluateMeshStack(mesh, stack, { maxVertices = 250_000, maxFaces = 250_000, cache, cacheKey, resolveHeight, resolveCutter, resolveJoinMesh } = {}) {
  const normalized = normalizeMeshStack(stack);
  const limits = { maxVertices, maxFaces };
  const results = [];
  let current = mesh;
  let key = cacheKey;
  normalized.forEach((node, index) => {
    if (node.enabled === false) {
      results.push({ op: node.op, enabled: false, after: { vertices: current.vertexCount, faces: current.faceCount } });
      return;
    }
    key = key === undefined ? undefined : `${key}|${JSON.stringify(node)}`;
    const hit = key === undefined ? undefined : cache?.get(key);
    let result;
    if (hit) {
      // The cache key holds no limits, so a result built under larger limits is checked again under these.
      checkBudget(hit.mesh, limits, index, node.op);
      current = hit.mesh;
      result = { ...hit.result, cached: true };
    } else {
      checkArrayBudget(current, node, limits, index);
      const outcome = runEdit(current, node, index, { resolveHeight, resolveCutter, resolveJoinMesh, limits });
      assertSlotsKept(current, outcome.mesh, node.op);
      current = outcome.mesh;
      checkBudget(current, limits, index, node.op);
      outcome.result.after = { vertices: current.vertexCount, faces: current.faceCount };
      result = outcome.result;
      if (key !== undefined) cache?.set(key, { mesh: current, result });
    }
    results.push(result);
  });
  return { mesh: current, results };
}
