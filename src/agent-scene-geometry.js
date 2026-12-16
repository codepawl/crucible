import { box, checkTorusShape, circle, cone, cylinder, grid, icoSphere, sphere, torus } from './geometry.js';
import { invalidField, rejectThreeObject } from './field-error.js';
import { agentSceneModule } from './agent-scene-modules.js';
import { CURVE_TEXT_LIMITS } from './agent-scene-capabilities.js';
import { finite, integer, knownKeys, optionalBoolean, vector } from './agent-scene-fields.js';

// A boolean cutter may name another recipe geometry, which may itself cut with a third. Both bounds are static, so they
// do not depend on what the evaluation cache holds.
const MAX_CUTTER_DEPTH = 4;
const MAX_CUTTER_WORK_VERTICES = 250_000;
// Where a geometry is checked before the whole recipe is known: references stay unresolved and count nothing.
const PENDING_CUTTER_SCOPE = Object.freeze({ definitions: null, chain: Object.freeze([]) });
// Terrain meshes carry one more float for each vertex (sky visibility) than the 56 bytes the budget estimates.
export const TERRAIN_SKY_VISIBILITY_BYTES = 4;

let geometryFields = null;

export function setGeometryFields(fields) {
  geometryFields = fields;
}

// A line is a two-point curve; both ends must be finite and apart.
function lineEnds(value) {
  const ends = [value.from, value.to];
  for (const end of ends) {
    vector(end, 3, 'line end');
  }
  if (ends[0].every((component, axis) => component === ends[1][axis])) {
    throw invalidField('to', value.to, `a point different from from ${JSON.stringify(value.from)}, such as [0, 1, 0]`);
  }
  return ends;
}

// A sharp box under a mesh keeps its subdivisions as a grid on each face, welded by the mesh, so edits have vertices to move (#2201).
function meshBaseSplitsBox(base) {
  return base.type === 'box' && base.bevel === 0 && base.subdivisions !== undefined && base.subdivisions !== null;
}

export function geometryEstimate(value, scope = PENDING_CUTTER_SCOPE) {
  rejectThreeObject(value, 'geometry');
  if (!Object.hasOwn(geometryFields, value.type)) {
    throw invalidField('type', value.type, `one of ${Object.keys(geometryFields).join(', ')}`, TypeError);
  }
  knownKeys(value, ['id', 'type', ...geometryFields[value.type]], 'geometry');
  function detail(field, fallback, minimum, maximum) {
    return integer(value[field] ?? fallback, minimum, maximum, field);
  }
  function points(input, size, minimum, field = 'points') {
    if (!Array.isArray(input) || input.length < minimum || input.length > 4096) {
      throw invalidField(field, Array.isArray(input) ? `${input.length} points` : input, `a list of ${minimum} to 4096 points of ${size} numbers, such as ${JSON.stringify(Array.from({ length: minimum }, (_, index) => Array.from({ length: size }, () => index)))}`);
    }
    for (const point of input) {
      vector(point, size, 'geometry point');
    }
    return input.length;
  }
  for (const field of geometryFields[value.type]) {
    // Terrain checks its own numbers (a whole resolution from 2 to 499), so its message names the real range; null is not absent there, so it still fails below.
    if (value.type === 'terrain' && field !== 'seed' && (value[field] !== null || field === 'material')) {
      continue;
    }
    if (value.type === 'cloud' && value[field] !== null) {
      continue;
    }
    if (value[field] !== undefined && !['profile', 'contour', 'holes', 'path', 'closed', 'base', 'edits', 'stack', 'shapeKeys', 'bakedMorphs', 'slots', 'lods', 'points', 'taper', 'text', 'font', 'align', 'from', 'to', 'shape', 'splines', 'kind', 'weights', 'order', 'knots', 'knotMode', 'trim', 'grow', 'root', 'source', 'impact', 'impacts', 'walls', 'openings', 'part', 'paths', 'colors', 'wave', 'species'].includes(field)) {
      finite(value[field], field);
    }
  }
  if (value.colors !== undefined) agentSceneModule('proceduralPrimitives').validateVertexColorsOption(value.colors);
  if (value.wave !== undefined) agentSceneModule('proceduralPrimitives').normalizeWaveOption(value.wave);
  switch (value.type) {
    case 'box':
      return value.bevel === 0 ? 24 : 6 * (2 * detail('subdivisions', 6, 1, 128) + 2) ** 2;
    case 'cylinder':
      return (detail('segments', 80, 3, 2048) + 1) * 2 * (detail('bevelSegments', 6, 1, 128) + 1) + 2 * ((value.segments ?? 80) + 2);
    case 'sphere':
      return (detail('segments', 64, 3, 2048) + 1) * (detail('rings', 40, 2, 2048) + 1);
    case 'grid':
    case 'plane':
      return (detail('segments', 16, 1, 64) + 1) ** 2;
    case 'cone':
      return (detail('segments', 64, 3, 2048) + 1) * 2 + 2 * ((value.segments ?? 64) + 2);
    case 'icoSphere':
      return 10 * 4 ** detail('subdivisions', 2, 0, 7) + 2;
    case 'circle':
      return value.innerRadius > 0 ? (detail('segments', 64, 3, 2048) + 1) * 2 : detail('segments', 64, 3, 2048) + 2;
    case 'line': {
      const sides = detail('radialSegments', 8, 3, 128);
      lineEnds(value);
      return 2 * sides * 2 + 2 * (sides + 1);
    }
    case 'torus':
      checkTorusShape(value.tubeRadius, value.arc);
      return (detail('segments', 96, 3, 2048) + 1) * (detail('sides', 24, 3, 128) + 1) + 2 * ((value.sides ?? 24) + 2);
    case 'lathe': {
      const profileCount = points(value.profile, 2, 2, 'profile');
      agentSceneModule('modeling').checkLatheProfile(value.profile);
      return (detail('segments', 64, 3, 2048) + 1) * profileCount;
    }
    case 'tube':
      points(value.path, 3, value.closed ? 3 : 2, 'path');
      optionalBoolean(value.closed, 'closed');
      agentSceneModule('modeling').checkTubeInputs(value.path, value.radius ?? 0.1, value.closed ?? false);
      return (detail('segments', 64, 3, 2048) + 1) * (detail('radialSegments', 12, 3, 128) + 1);
    case 'curve': {
      if (['shape', 'splines', 'kind', 'weights', 'order', 'knots', 'knotMode', 'trim', 'grow'].some(field => value[field] !== undefined)) {
        return agentSceneModule('modeling').curveGeometryVertexCount(value);
      }
      const knots = value.points;
      if (!Array.isArray(knots) || knots.length < 2 || knots.length > CURVE_TEXT_LIMITS.maxCurvePoints) {
        throw invalidField('points', Array.isArray(knots) ? `${knots.length} points` : knots, `a list of 2 to ${CURVE_TEXT_LIMITS.maxCurvePoints} points, such as [[0, 0, 0], [0, 1, 0]]`);
      }
      const curveChecks = agentSceneModule('modeling');
      curveChecks.checkCurveRadius(value.radius ?? 0.05);
      curveChecks.checkClosedFlag(value.closed ?? false);
      const sides = value.profile === undefined ? detail('radialSegments', 8, 3, 128) : points(value.profile, 2, 3, 'profile');
      const rings = (value.closed ? knots.length : knots.length - 1) * detail('resolution', 12, 1, 64) + 1;
      return rings * sides * 2 + 2 * (sides + 1);
    }
    case 'sdf':
      return agentSceneModule('modeling').sdfVertexEstimate(value);
    case 'text': {
      if (typeof value.text !== 'string') {
        throw invalidField('text', value.text, 'a string, such as "Hello"', TypeError);
      }
      const visible = [...value.text].filter(character => !/\s/.test(character)).length;
      const isDefaultFont = value.font === undefined || value.font === 'default';
      const perSegment = isDefaultFont ? CURVE_TEXT_LIMITS.verticesPerCharacterSegment : CURVE_TEXT_LIMITS.verticesPerCustomCharacterSegment;
      return visible * perSegment * detail('curveSegments', 4, 1, 16);
    }
    case 'terrain':
      return agentSceneModule('terrain').terrainVertexEstimate(value);
    case 'floorPlan':
      return agentSceneModule('floorPlan').floorPlanVertexEstimate(value);
    case 'cloud':
      return agentSceneModule('modeling').cloudVertexEstimate(value);
    case 'foliageCard':
      return agentSceneModule('proceduralPrimitives').foliageCardVertexEstimate(value);
    case 'extrude': {
      const holes = value.holes ?? [];
      if (!Array.isArray(holes) || holes.length > 128) {
        throw invalidField('holes', Array.isArray(holes) ? `${holes.length} rings` : holes, 'a list of at most 128 rings of points, such as []');
      }
      const count = points(value.contour, 2, 3, 'contour') + holes.reduce((total, hole) => total + points(hole, 2, 3, 'holes'), 0);
      if (count > 4096) {
        throw invalidField('contour', `${count} points`, 'a contour and holes with at most 4096 points in total; simplify them');
      }
      agentSceneModule('modeling').checkExtrudeRings(value.contour, holes);
      const beveled = (value.bevel ?? 0) > 0 || (value.bevelThickness ?? value.bevel ?? 0) > 0;
      return 6 * (count + holes.length * 2 - 2) + 6 * count * (detail('steps', 1, 1, 256) + (beveled ? detail('bevelSegments', 3, 1, 32) * 2 : 0));
    }
    case 'fragment':
      return fragmentEstimate(value, scope);
    case 'dented':
      return agentSceneModule('vehicleDamage').dentedVertexEstimate(value, scope.definitions, source => geometryEstimate(source, { definitions: scope.definitions, chain: [] }));
    case 'mesh': {
      const base = value.base;
      if (!base || typeof base !== 'object' || Array.isArray(base) || base.type === 'mesh' || Object.hasOwn(base, 'id')) {
        throw invalidField('base', base, 'a primitive or profile record without an id, such as { "type": "box" } (box, cylinder, sphere, torus, lathe, extrude, tube, grid or plane)', TypeError);
      }
      let estimate = meshBaseSplitsBox(base) ? 6 * (integer(base.subdivisions, 1, 128, 'subdivisions') + 1) ** 2 : geometryEstimate({ id: 'base', ...base });
      const cutterScope = meshCutterScope(value, scope);
      let referencedWork = 0;
      for (const edit of agentSceneModule('mesh').normalizeMeshEdits(value.edits ?? [])) {
        for (const reference of geometryReferencesOf(edit)) {
          const cutterVertices = cutterEstimate(reference, cutterScope);
          estimate += cutterVertices;
          if (isCutterReference(reference)) {
            referencedWork += cutterVertices;
          }
        }
      }
      const stackNodes = agentSceneModule('mesh').normalizeMeshStack(value.stack ?? []);
      for (const node of stackNodes) {
        const references = geometryReferencesOf(node);
        if (references.length > 0) {
          for (const reference of references) {
            const cutterVertices = cutterEstimate(reference, cutterScope);
            estimate += cutterVertices;
            if (isCutterReference(reference)) {
              referencedWork += cutterVertices;
            }
          }
          if (node.op !== 'array') {
            continue;
          }
        }
        // Stack nodes multiply the mesh: arrays by their count, mirror and solidify at most by two.
        estimate *= node.op === 'array' ? node.count : 2;
      }
      if (referencedWork > MAX_CUTTER_WORK_VERTICES) {
        throw invalidField('cutter.geometry', `${referencedWork} estimated cutter vertices in ${cutterScope.chain.join(' -> ')}`, `cutter geometries that total at most ${MAX_CUTTER_WORK_VERTICES} estimated vertices; use fewer segments or fewer referenced cutters`);
      }
      if (value.shapeKeys !== undefined) {
        agentSceneModule('mesh').normalizeShapeKeys(value.shapeKeys);
      }
      if (value.bakedMorphs !== undefined) {
        agentSceneModule('mesh').normalizeBakedMorphs(value.bakedMorphs);
      }
      if (value.slots !== undefined) {
        agentSceneModule('mesh').normalizeMaterialSlots(value.slots);
      }
      if (value.smoothAngle !== undefined && (value.smoothAngle < 0 || value.smoothAngle > 180)) {
        throw invalidField('smoothAngle', value.smoothAngle, 'degrees from 0 to 180, such as 30');
      }
      // Edits can grow the mesh; the real size is checked against maxVertices after generation.
      return estimate * 2;
    }
  }
}

export function normalizeGeometryDefinition(value) {
  geometryEstimate(value);
  const definition = { id: value.id, type: value.type === 'plane' ? 'grid' : value.type };
  for (const field of geometryFields[value.type]) {
    if (Object.hasOwn(value, field)) {
      definition[field] = value[field];
    }
  }
  return definition;
}

// One Voronoi piece of the geometry named by `source`. Its size is only bounded by the source, so it is checked against maxVertices once built.
function fragmentEstimate(value, scope) {
  if (typeof value.source !== 'string') {
    throw invalidField('source', value.source, 'the ID of a convex geometry in geometries, such as "wall"', TypeError);
  }
  const cells = integer(value.cells, 2, 64, 'cells');
  integer(value.index, 0, cells - 1, 'index');
  integer(value.seed ?? 1, 0, 4294967295, 'seed');
  if (value.impact !== undefined) {
    vector(value.impact, 3, 'impact');
  }
  if (value.impactRadius !== undefined && !(value.impactRadius > 0)) {
    throw invalidField('impactRadius', value.impactRadius, 'a distance above 0 in the source local space, such as 0.5');
  }
  if (!scope.definitions) {
    return 16 * cells;
  }
  const source = scope.definitions.get(value.source);
  if (!source || source.type === 'fragment') {
    const reason = source ? 'a geometry that is not itself a fragment' : `the ID of a geometry in geometries, one of ${[...scope.definitions.keys()].slice(0, 8).join(', ') || 'none yet'}`;
    throw invalidField(`geometries.${value.id}.source`, value.source, reason);
  }
  return geometryEstimate(source, { definitions: scope.definitions, chain: [] }) + 16 * cells;
}

function isCutterReference(cutter) {
  return Object.hasOwn(cutter, 'geometry');
}

function meshCutterScope(meshDefinition, scope) {
  return scope && { ...scope, chain: scope.chain.length ? scope.chain : [meshDefinition.id] };
}

function cutterEstimate(cutter, scope) {
  if (isCutterReference(cutter)) {
    return referencedCutterEstimate(cutter, scope);
  }
  if (cutter.type === 'mesh' || Object.hasOwn(cutter, 'id')) {
    throw invalidField('cutter', cutter, 'a primitive or profile record without an id, such as { "type": "box" } (box, cylinder, sphere, torus, lathe, extrude or tube), or { "geometry": "<recipe geometry id>" }', TypeError);
  }
  return geometryEstimate({ id: 'cutter', ...cutter });
}

// A cutter naming a recipe geometry. scope.chain lists the meshes on the way here, the first being the mesh being built.
function referencedCutterEstimate(cutter, scope) {
  if (Object.keys(cutter).length !== 1 || typeof cutter.geometry !== 'string') {
    throw invalidField('cutter', cutter, 'only { "geometry": "<recipe geometry id>" }; put translation, rotation and scale on the boolean edit', TypeError);
  }
  if (!scope) {
    throw invalidField('cutter.geometry', cutter.geometry, 'a primitive or profile record such as { "type": "box" }; only recipe meshes can name another geometry');
  }
  const chain = [...scope.chain, cutter.geometry];
  if (chain.indexOf(cutter.geometry) !== chain.length - 1) {
    throw invalidField('cutter.geometry', chain.join(' -> '), `a geometry that does not cut with itself; remove ${cutter.geometry} from the cutters of ${scope.chain[scope.chain.length - 1]} or give it another cutter`);
  }
  if (chain.length - 1 > MAX_CUTTER_DEPTH) {
    throw invalidField('cutter.geometry', chain.join(' -> '), `a chain of at most ${MAX_CUTTER_DEPTH} cutter geometries; build the inner cutters into one geometry`);
  }
  if (!scope.definitions) {
    return 0;
  }
  const definition = scope.definitions.get(cutter.geometry);
  if (!definition) {
    throw invalidField('cutter.geometry', chain.join(' -> '), `the ID of a geometry in geometries, one of ${[...scope.definitions.keys()].join(', ') || 'none yet'}; add ${cutter.geometry} or pick one of them`);
  }
  return geometryEstimate(definition, { definitions: scope.definitions, chain });
}

// What an edit reads from another recipe geometry or primitive: array's caps, boolean's cutter, shrinkwrap/proximity/surface_deform's targets, corrective_smooth's rest, data_transfer's source, or join's geometry.
const REFERENCE_FIELDS = {
  boolean: ['cutter'],
  shrinkwrap: ['target'],
  vertex_weight_proximity: ['target'],
  laplacian_deform: ['target'],
  data_transfer: ['source'],
  corrective_smooth: ['rest'],
  surface_deform: ['restTarget', 'target'],
  mesh_deform: ['restCage', 'cage'],
  array: ['startCap', 'endCap'],
};

function geometryReferencesOf(edit) {
  if (edit?.op === 'join') {
    return [{ geometry: edit.geometry }];
  }
  return (REFERENCE_FIELDS[edit?.op] ?? []).map(field => edit[field]).filter(Boolean);
}

function namesCutterGeometry(edit) {
  return geometryReferencesOf(edit).some(isCutterReference);
}

// The records of the cutter geometries a mesh names, nested ones included: what its result depends on beyond its own record.
function cutterDependencySignature(meshDefinition, definitions) {
  const parts = [];
  for (const edit of [...(meshDefinition.edits ?? []), ...(meshDefinition.stack ?? [])]) {
    for (const reference of geometryReferencesOf(edit)) {
      if (!isCutterReference(reference)) {
        continue;
      }
      const definition = definitions.get(reference.geometry);
      parts.push(JSON.stringify(definition), cutterDependencySignature(definition, definitions));
    }
  }
  return parts.join('|');
}

// Validates the cutter chain (cycles, depth, missing IDs, work) before returning its signature, so the signature walk ends.
export function checkedCutterDependencies(meshDefinition, definitions) {
  if (![...(meshDefinition.edits ?? []), ...(meshDefinition.stack ?? [])].some(namesCutterGeometry)) {
    return '';
  }
  geometryEstimate(meshDefinition, { definitions, chain: [] });
  return cutterDependencySignature(meshDefinition, definitions);
}

/** Cache identity of a geometry record: its own fields plus the cutter geometries it depends on. */
export function geometrySignature(definition, definitions, heightSources) {
  if (definition.type === 'fragment') {
    // The pieces depend on the source record, so editing the source changes the key. Estimating first rejects a missing or fragment source.
    geometryEstimate(definition, { definitions, chain: [] });
    return `${JSON.stringify(definition)}|source|${geometrySignature(definitions.get(definition.source), definitions, heightSources)}`;
  }
  if (definition.type === 'dented') {
    geometryEstimate(definition, { definitions, chain: [] });
    return `${JSON.stringify(definition)}|source|${geometrySignature(definitions.get(definition.source), definitions, heightSources)}`;
  }
  const dependencies = definition.type === 'mesh' ? checkedCutterDependencies(definition, definitions) : '';
  const heights = definition.type === 'mesh' ? heightDependencies(definition, heightSources) : '';
  return `${JSON.stringify(definition)}${dependencies ? `|cutters|${dependencies}` : ''}${heights ? `|heights|${heights}` : ''}`;
}

// The materials a displace source reads, so editing a graph height rebuilds the mesh that follows it.
function heightDependencies(meshDefinition, heightSources) {
  return agentSceneModule('mesh').displaceHeightSignature(meshDefinition, heightSources);
}

/** The materials and decoded images a mesh displace edit reads its height from. */
export function heightSourcesOf(recipe, images) {
  return { materials: new Map(recipe.materials.map(material => [material.id, material])), images, recipe };
}

export function geometryDefinitions(geometries) {
  return new Map(geometries.map(definition => [definition.id, definition]));
}

export function cutterScopeOf(geometries, heightSources) {
  return { definitions: geometryDefinitions(geometries), chain: [], heightSources };
}

/** Render geometry of a boolean cutter record, checked like the cutters of recipe meshes. Used by imported-part edits. */
export function generateCutterGeometry(cutter, maxVertices) {
  cutterEstimate(cutter);
  return generateGeometry(cutter, maxVertices);
}

// The box a room's walls are drawn with where they meet (#2298): its edges are sharp, so joined walls leave no groove for light to enter.
let sharpJoinBox = null;
export function sharpJoinBoxGeometry() {
  sharpJoinBox ??= Object.freeze(box(0));
  return sharpJoinBox;
}

function decorateGeneratedGeometry(geometry, value) {
  let decorated = geometry;
  if (value.wave !== undefined) decorated = agentSceneModule('proceduralPrimitives').applySineWaveDeform(decorated, value.wave);
  if (value.colors !== undefined) decorated = agentSceneModule('proceduralPrimitives').applyVertexColors(decorated, value.colors);
  return decorated;
}

export function generateGeometry(value, maxVertices, scope) {
  return decorateGeneratedGeometry(generateBaseGeometry(value, maxVertices, scope), value);
}

function generateBaseGeometry(value, maxVertices, scope) {
  switch (value.type) {
    case 'box':
      return box(value.bevel, value.subdivisions);
    case 'cylinder':
      return cylinder(value.segments, value.bevel, value.bevelSegments);
    case 'sphere':
      return sphere(value.segments, value.rings);
    case 'grid':
    case 'plane':
      return grid(value.segments);
    case 'cone':
      return cone(value.radiusTop, value.radiusBottom, value.segments);
    case 'icoSphere':
      return icoSphere(value.subdivisions);
    case 'circle':
      return circle(value.segments, value.innerRadius);
    case 'line':
      return agentSceneModule('modeling').curve(lineEnds(value), { radius: value.radius, radialSegments: value.radialSegments, resolution: 1, maxVertices });
    case 'torus':
      return torus(value.tubeRadius, value.segments, value.sides, value.arc, value.start);
    case 'lathe':
      return agentSceneModule('modeling').lathe(value.profile, { ...value, maxVertices });
    case 'extrude':
      return agentSceneModule('modeling').extrude(value.contour, { ...value, maxVertices });
    case 'tube':
      return agentSceneModule('modeling').tube(value.path, { ...value, maxVertices });
    case 'sdf':
      return agentSceneModule('modeling').sdfGeometry(value, maxVertices);
    case 'curve':
      return agentSceneModule('modeling').curveGeometry(value, maxVertices);
    case 'text':
      return agentSceneModule('text').text(value.text, { ...value, maxVertices });
    case 'terrain':
      return agentSceneModule('terrain').generateTerrainGeometry(value, maxVertices);
    case 'floorPlan':
      return agentSceneModule('floorPlan').generateFloorPlanGeometry(value, maxVertices);
    case 'cloud':
      return agentSceneModule('modeling').cloudGeometry(value, maxVertices);
    case 'foliageCard':
      return agentSceneModule('proceduralPrimitives').generateFoliageCardGeometry(value);
    case 'fragment': {
      if (!scope) {
        throw invalidField('type', 'fragment', 'a geometry inside a recipe, where its source geometry is found by ID');
      }
      const source = scope.definitions.get(value.source);
      return agentSceneModule('fracture').fragmentGeometry(
        value,
        geometrySignature(source, scope.definitions),
        () => generateGeometry(source, maxVertices, { ...scope, chain: [] }),
      );
    }
    case 'dented': {
      if (!scope) {
        throw invalidField('type', 'dented', 'a geometry inside a recipe, where its source geometry is found by ID');
      }
      const { source, id, type, ...dent } = value;
      return agentSceneModule('vehicleDamage').dentGeometry(generateGeometry(scope.definitions.get(source), maxVertices, { ...scope, chain: [] }), dent);
    }
    case 'mesh': {
      const cutterScope = meshCutterScope(value, scope);
      const dependencies = scope ? checkedCutterDependencies(value, scope.definitions) : '';
      const heights = heightDependencies(value, scope?.heightSources);
      return agentSceneModule('mesh').generateMeshGeometry(() => (meshBaseSplitsBox(value.base) ? box(0, value.base.subdivisions, true) : generateGeometry(value.base, maxVertices)), value.edits ?? [], {
        maxVertices,
        ...value,
        stack: value.stack ?? [],
        shapeKeys: value.shapeKeys ?? [],
        // The edits only name a cutter geometry, so that geometry's own record joins the key: editing it changes the key.
        cacheKey: `${JSON.stringify(value.base)}${dependencies ? `|cutters|${dependencies}` : ''}${heights ? `|heights|${heights}` : ''}`,
        heightSources: scope?.heightSources,
        resolveCutter: cutter => {
          cutterEstimate(cutter, cutterScope);
          if (!isCutterReference(cutter)) {
            return generateGeometry(cutter, maxVertices);
          }
          const chain = [...cutterScope.chain, cutter.geometry];
          return generateGeometry(scope.definitions.get(cutter.geometry), maxVertices, { ...scope, chain });
        },
      });
    }
  }
}

/** Render geometry of a candidate recipe's geometry by ID, for an operation that needs the real mesh (fracture-node). */
export function generateOperationGeometry(candidate, geometryId, limits) {
  const definitions = geometryDefinitions(candidate.geometries);
  const definition = definitions.get(geometryId);
  if (!definition) {
    throw invalidField('node', geometryId, `a node whose geometry exists; add the geometry ${geometryId} first`);
  }
  geometryEstimate(definition, { definitions, chain: [] });
  return generateGeometry(definition, Math.min(limits.maxVertices, 1_000_000), { definitions, chain: [], heightSources: heightSourcesOf(candidate) });
}
