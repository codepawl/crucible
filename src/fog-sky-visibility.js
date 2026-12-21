import { CLOSED_ROOM_MAXIMUM_TRIANGLES, skyVisibilityGrid } from './closed-room.js';
import { buildWorld } from './light-bake.js';
import { createTracer } from './ray-query.js';
import { fogBounceGrid } from './fog-bounce.js';

// The post pass (src/renderer.js) reads the grid from this texture unit.
const FOG_SKY_TEXTURE_UNIT = 5;

const uploaded = new WeakMap();

// Red is the share of sky the cell sees (0 to 1); green, blue and alpha are the light that surfaces give it (fog-bounce.js).
function packCells(grid, bounce) {
  const cellCount = grid.data.length;
  const cells = new Float32Array(cellCount * 4);
  for (let cell = 0; cell < cellCount; cell++) {
    cells[cell * 4] = grid.data[cell] / 255;
    if (bounce) {
      cells.set(bounce.subarray(cell * 3, cell * 3 + 3), cell * 4 + 1);
    }
  }
  return cells;
}

// The irradiance grid's mean light at the centre of each cell, in the layout fogBounceGrid returns.
function gridBounce(irradianceGrid, size, minimum, maximum) {
  const data = new Float32Array(size[0] * size[1] * size[2] * 3);
  const point = [0, 0, 0];
  let cellIndex = 0;
  for (let z = 0; z < size[2]; z++) {
    for (let y = 0; y < size[1]; y++) {
      for (let x = 0; x < size[0]; x++) {
        [x, y, z].forEach((index, axis) => {
          point[axis] = minimum[axis] + (index + 0.5) / size[axis] * (maximum[axis] - minimum[axis]);
        });
        data.set(irradianceGrid.meanRadiance(point), cellIndex * 3);
        cellIndex++;
      }
    }
  }
  return data;
}

// The triangles of the parts that light can fall on, with a BVH, built once for the sky rays and the bounce rays. Null when
// the scene is empty or too large to test, or when a part cannot be read, which leaves the grids to their own checks.
function surfaceWorld(parts) {
  const surfaces = parts.filter(part => !['blend', 'add'].includes(part.material?.alphaMode));
  const triangleCount = surfaces.reduce((total, part) => total + part.geometry.indices.length / 3, 0);
  if (triangleCount === 0 || triangleCount > CLOSED_ROOM_MAXIMUM_TRIANGLES) {
    return null;
  }
  try {
    return buildWorld(surfaces);
  } catch {
    return null;
  }
}

// Whether a ray from `point` along `direction` meets the front face of any triangle: the test the sky grid makes per ray.
export function frontFaceBlocker(world) {
  const tracer = createTracer(world);
  return (point, direction) => tracer.trace(point[0], point[1], point[2], direction[0], direction[1], direction[2], Infinity, true, true).nearestTriangle >= 0;
}

/** Computes the 3D sky visibility and bounce RGBA grid for `volume`, or null when the fog does not use one. */
export function computeFogSkyVisibilityData(parts, volume, environment = {}) {
  if (!(volume.density > 0) || volume.shadowAmbient !== undefined) {
    return null;
  }
  const world = surfaceWorld(parts);
  const grid = skyVisibilityGrid(parts, volume.minimum, volume.maximum, world && frontFaceBlocker(world));
  if (!grid) return null;
  // The sun is left out of the bounce: see docs/volumetric.md. A scene with an irradiance grid already holds the sun's
  // bounce, the lights and the emission over several bounces, so the fog reads the grid instead of tracing its own.
  const irradianceGrid = parts.find(part => part.material?.irradianceGrid && !part.material.irradianceGrid.skyOnly)?.material.irradianceGrid;
  const bounce = irradianceGrid
    ? gridBounce(irradianceGrid, grid.size, volume.minimum, volume.maximum)
    : fogBounceGrid(parts, grid.size, volume.minimum, volume.maximum, { pointLights: environment.pointLights }, world);
  return { size: grid.size, cells: packCells(grid, bounce) };
}

function uploadGrid(context, size, cells) {
  const texture = context.createTexture();
  context.bindTexture(context.TEXTURE_3D, texture);
  context.texImage3D(context.TEXTURE_3D, 0, context.RGBA16F, size[0], size[1], size[2], 0, context.RGBA, context.FLOAT, cells);
  context.texParameteri(context.TEXTURE_3D, context.TEXTURE_MIN_FILTER, context.LINEAR);
  context.texParameteri(context.TEXTURE_3D, context.TEXTURE_MAG_FILTER, context.LINEAR);
  for (const wrap of [context.TEXTURE_WRAP_S, context.TEXTURE_WRAP_T, context.TEXTURE_WRAP_R]) {
    context.texParameteri(context.TEXTURE_3D, wrap, context.CLAMP_TO_EDGE);
  }
  return texture;
}

/**
 * The `fogSkyVisibility` option of `CrucibleRenderer`: a 3D texture of how much sky each point of the fog box sees and how much
 * light the surfaces around it give back, which the fog's ambient follows. It lives outside the core entry like
 * `skyOpenness`, and a scene without the option compiles the sampling out of the post shader. The rays run once per scene and
 * fog box, not per frame. The renderer calls it every frame with its resolved `volume` and the frame's `environment` and
 * gets the texture, already bound to the grid's texture unit, or null (no fog, a `shadowAmbient` the recipe set, or a scene
 * that is empty or too large to test), which draws as before.
 */
export function fogSkyVisibility(parts, volume, context, environment = {}) {
  if (!(volume.density > 0) || volume.shadowAmbient !== undefined) {
    return null;
  }
  const key = `${volume.minimum}|${volume.maximum}`;
  let entry = uploaded.get(parts);
  if (entry?.context !== context || entry.key !== key) {
    const computed = computeFogSkyVisibilityData(parts, volume, environment);
    // The texture of the box this replaces would never be used again, so a fog box that moves would leak one texture per change.
    if (entry?.context === context && entry.texture) context.deleteTexture(entry.texture);
    entry = { context, key, texture: computed && uploadGrid(context, computed.size, computed.cells) };
    uploaded.set(parts, entry);
  }
  if (entry.texture) {
    context.activeTexture(context.TEXTURE0 + FOG_SKY_TEXTURE_UNIT);
    context.bindTexture(context.TEXTURE_3D, entry.texture);
  }
  return entry.texture;
}

fogSkyVisibility.computeData = computeFogSkyVisibilityData;
