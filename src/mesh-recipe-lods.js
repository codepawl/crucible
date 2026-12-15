import { invalidField } from './field-error.js';
import { generateGeometryLods } from './mesh-lod.js';

// A recipe mesh geometry's `lods: { levels: [0.5, 0.25] }` asks for coarser copies of the drawn mesh that a GLB export
// writes next to it (src/export-lods.js). The scene itself keeps drawing level 0, so a recipe with `lods` renders the
// same pixels as one without. The levels are made on the first export, not when the scene is built.

export const MAX_RECIPE_LOD_LEVELS = 4;
const LODS_FIELDS = ['levels'];

/** Check `lods` and return the ratios; each error names the value and what to pass. */
export function normalizeRecipeLods(lods) {
  if (!lods || typeof lods !== 'object' || Array.isArray(lods)) {
    throw invalidField('lods', lods, 'an object such as { "levels": [0.5, 0.25] }', TypeError);
  }
  for (const key of Object.keys(lods)) {
    if (!LODS_FIELDS.includes(key)) throw invalidField(`lods.${key}`, lods[key], `one of ${LODS_FIELDS.join(', ')}; remove "${key}"`);
  }
  const { levels } = lods;
  if (!Array.isArray(levels) || levels.length < 1 || levels.length > MAX_RECIPE_LOD_LEVELS) {
    throw invalidField('lods.levels', levels, `1 to ${MAX_RECIPE_LOD_LEVELS} triangle ratios, such as [0.5, 0.25]`);
  }
  levels.forEach((ratio, index) => {
    if (typeof ratio !== 'number' || !(ratio > 0) || !(ratio < 1)) {
      throw invalidField(`lods.levels[${index}]`, ratio, 'a number above 0 and below 1, the share of triangles the level keeps, such as 0.5');
    }
    if (index > 0 && ratio >= levels[index - 1]) {
      throw invalidField(`lods.levels[${index}]`, ratio, `a ratio below ${levels[index - 1]}, because levels go from finest to coarsest, such as [0.5, 0.25]`);
    }
  });
  return [...levels];
}

/**
 * Put the levels on a built geometry as `exportLods`, a list of { ratio, triangles, error, geometry } for levels 1 and up.
 * It is not enumerable and made on first read, so a geometry compares and draws as before. The vertices of every level
 * count against `maxVertices`, and a morphed or material-slot mesh is refused because decimation drops those.
 */
export function attachExportLods(geometry, lods, { maxVertices, smoothAngle, hasSlots }) {
  const ratios = normalizeRecipeLods(lods);
  if (geometry.morphTargets || hasSlots) {
    throw invalidField('lods', lods, 'absent on a mesh with shapeKeys or slots, because the coarser levels would lose the morph targets and material groups; remove lods');
  }
  const vertices = geometry.positions.length / 3;
  const total = Math.ceil(ratios.reduce((sum, ratio) => sum + vertices * ratio, vertices));
  if (total > maxVertices) {
    throw invalidField('lods.levels', ratios, `levels whose vertices plus the ${vertices} of the mesh stay within ${maxVertices} (maxVertices), got up to ${total}; use fewer or smaller levels`);
  }
  let made;
  let renderMade;
  Object.defineProperty(geometry, 'exportLods', {
    configurable: true,
    get() {
      made ??= generateGeometryLods(geometry, { ratios, smoothAngle }).slice(1);
      return made;
    },
  });
  Object.defineProperty(geometry, 'renderLods', {
    configurable: true,
    get() {
      if (!renderMade) {
        const levels = [{ geometry, error: 0 }];
        let previousError = 0;
        for (const entry of geometry.exportLods) {
          const error = Math.max(previousError, Number.isFinite(entry.error) ? entry.error : previousError);
          levels.push({ geometry: entry.geometry, error });
          previousError = error;
        }
        renderMade = Object.freeze(levels);
      }
      return renderMade;
    },
  });
  return geometry;
}
