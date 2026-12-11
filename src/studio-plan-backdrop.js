// A picture of a floor plan laid flat on the ground of the Studio viewport, at a known width, to trace walls and rooms over.
// It is session view state: drawn with the viewport only, never part of the scene, the recipe, an export, a render or a bake.

export const PLAN_BACKDROP_PART_NAME = 'studio-plan-backdrop';
export const PLAN_BACKDROP_MAXIMUM_BYTES = 16 * 1024 * 1024;
export const PLAN_BACKDROP_MAXIMUM_SIDE = 8192;
export const PLAN_BACKDROP_MINIMUM_WIDTH = 0.1;
export const PLAN_BACKDROP_MAXIMUM_WIDTH = 1000;
export const PLAN_BACKDROP_DEFAULT_WIDTH = 10;
export const PLAN_BACKDROP_DEFAULT_OPACITY = 0.7;
// The viewport floor is at 0.019 m and the grid lines start 2.2 mm above it, so the picture lies between them.
const BACKDROP_HEIGHT = 0.0201;
const CORNERS = Object.freeze([[-0.5, -0.5], [-0.5, 0.5], [0.5, 0.5], [0.5, -0.5]]);

/** The corner of the unrotated picture that lands on a corner of the footprint after `quarterTurns` clockwise turns seen from above. */
function sourceCorner([x, z], quarterTurns) {
  let corner = [x, z];
  for (let turn = 0; turn < quarterTurns; turn += 1) {
    corner = [corner[1], -corner[0]];
  }
  return corner;
}

/** The footprint on the ground in metres: the picture's real width, and the height that follows its aspect, swapped on an odd turn. */
export function planBackdropFootprint({ imageWidth, imageHeight, widthMetres, quarterTurns }) {
  const heightMetres = (widthMetres * imageHeight) / imageWidth;
  return quarterTurns % 2 === 0 ? { x: widthMetres, z: heightMetres } : { x: heightMetres, z: widthMetres };
}

export function clampPlanBackdropWidth(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    throw new RangeError(`The plan width must be a number of metres between ${PLAN_BACKDROP_MINIMUM_WIDTH} and ${PLAN_BACKDROP_MAXIMUM_WIDTH}.`);
  }
  return Math.min(PLAN_BACKDROP_MAXIMUM_WIDTH, Math.max(PLAN_BACKDROP_MINIMUM_WIDTH, numeric));
}

export function clampPlanBackdropOpacity(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.min(1, Math.max(0, numeric)) : PLAN_BACKDROP_DEFAULT_OPACITY;
}

/** Refuses a file that is too big to hold as a texture, with the size to pick instead. Throws a message a person can act on. */
export function checkPlanImage({ byteLength, width, height }) {
  if (byteLength !== undefined && byteLength > PLAN_BACKDROP_MAXIMUM_BYTES) {
    throw new RangeError(`This picture is ${(byteLength / 1048576).toFixed(1)} MB. Pick a plan image under ${PLAN_BACKDROP_MAXIMUM_BYTES / 1048576} MB, for example a PNG or JPEG export at a lower resolution.`);
  }
  if (width === undefined) {
    return;
  }
  if (width > PLAN_BACKDROP_MAXIMUM_SIDE || height > PLAN_BACKDROP_MAXIMUM_SIDE) {
    throw new RangeError(`This picture is ${width} by ${height} px. Pick a plan image no larger than ${PLAN_BACKDROP_MAXIMUM_SIDE} px on a side.`);
  }
  if (!(width > 0) || !(height > 0)) {
    throw new RangeError('This picture has no size. Pick a PNG, JPEG or WebP plan image.');
  }
}

function backdropPart({ image, footprint, quarterTurns, opacity }) {
  const positions = [];
  const uvs = [];
  for (const corner of CORNERS) {
    positions.push(corner[0] * footprint.x, 0, corner[1] * footprint.z);
    const source = sourceCorner(corner, quarterTurns);
    uvs.push(source[0] + 0.5, source[1] + 0.5);
  }
  return {
    name: PLAN_BACKDROP_PART_NAME,
    geometry: {
      positions: new Float32Array(positions),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      uvs: new Float32Array(uvs),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    },
    matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, BACKDROP_HEIGHT, 0, 1]),
    material: { color: [1, 1, 1], metallic: 0, roughness: 1, emission: 0, tag: 'unlit', alphaMode: 'blend', opacity, doubleSided: true, map: { image, colorSpace: 'srgb' } },
    castShadow: false,
    receiveShadow: false,
  };
}

/**
 * The backdrop of one Studio window. `decodeImage(file)` turns a picked file into `{ image, width, height }`, where `image`
 * is what the renderer uploads and may have `close()`. `onChange` runs after every change so the viewport redraws.
 */
export function createPlanBackdrop({ decodeImage, onChange = () => {} }) {
  let picture = null;
  let widthMetres = PLAN_BACKDROP_DEFAULT_WIDTH;
  let opacity = PLAN_BACKDROP_DEFAULT_OPACITY;
  let quarterTurns = 0;
  let shown = true;
  let revision = 0;
  let cachedParts = null;

  function changed() {
    revision += 1;
    cachedParts = null;
    onChange();
  }

  function releasePicture() {
    picture?.image?.close?.();
    picture = null;
  }

  return {
    /** Counts every change, so the viewport knows when its parts differ. */
    get revision() { return revision; },
    get hasImage() { return picture !== null; },
    get name() { return picture?.name ?? ''; },
    get widthMetres() { return widthMetres; },
    get opacity() { return opacity; },
    get quarterTurns() { return quarterTurns; },
    get shown() { return shown; },
    get footprint() {
      return picture ? planBackdropFootprint({ imageWidth: picture.width, imageHeight: picture.height, widthMetres, quarterTurns }) : null;
    },
    /** The renderer parts to draw with the viewport: none until an image is set, or while it is hidden. */
    parts() {
      if (!picture || !shown) {
        return [];
      }
      cachedParts ??= [backdropPart({ image: picture.image, footprint: this.footprint, quarterTurns, opacity })];
      return cachedParts;
    },
    async setFile(file) {
      checkPlanImage({ byteLength: file?.size });
      const decoded = await decodeImage(file);
      try {
        checkPlanImage({ width: decoded.width, height: decoded.height });
      } catch (error) {
        decoded.image?.close?.();
        throw error;
      }
      releasePicture();
      picture = { image: decoded.image, width: decoded.width, height: decoded.height, name: String(file?.name ?? '') };
      shown = true;
      changed();
    },
    setWidth(value) {
      widthMetres = clampPlanBackdropWidth(value);
      changed();
    },
    setOpacity(value) {
      opacity = clampPlanBackdropOpacity(value);
      changed();
    },
    rotate() {
      quarterTurns = (quarterTurns + 1) % 4;
      changed();
    },
    setShown(value) {
      shown = Boolean(value);
      changed();
    },
    /** Drops the picture and its texture; the width, opacity and turn go back to their defaults. Safe with no picture. */
    clear() {
      if (!picture) {
        return;
      }
      releasePicture();
      widthMetres = PLAN_BACKDROP_DEFAULT_WIDTH;
      opacity = PLAN_BACKDROP_DEFAULT_OPACITY;
      quarterTurns = 0;
      shown = true;
      changed();
    },
    dispose() {
      releasePicture();
      cachedParts = null;
    },
  };
}

/** Decodes a picked file in the page. Reads the file itself, so nothing is fetched from a URL. */
export async function decodePlanImageFile(file) {
  if (typeof createImageBitmap !== 'function') {
    throw new Error('This browser cannot read pictures from files. Open Studio in a current Chrome, Edge, Firefox or Safari.');
  }
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('This file is not a picture Studio can read. Pick a PNG, JPEG or WebP plan image.');
  }
  return { image: bitmap, width: bitmap.width, height: bitmap.height };
}
