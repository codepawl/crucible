// Pure pixel-grid normalization, camera snapping and proxy canvas helpers shared by WebGL2 (src/pixel-grid.js)
// and WebGPU (src/glaze-webgpu-pixel-grid.js). Zero WebGL imports so WebGPU never pulls in GL program helpers.

/** Largest side of a pixel grid and of its outer pad, in grid pixels. */
export const MAXIMUM_PIXEL_GRID_SIDE = 4096;
export const MAXIMUM_PIXEL_GRID_PAD = 32;
export const DEFAULT_PIXEL_GRID_PAD = 2;

/**
 * Checks the recipe field pixelGrid: `{ width, height, pad }` in grid pixels, or null for the normal full-resolution render.
 * `pad` (default 2) is the extra ring of pixels rendered outside the visible grid so a sub-pixel camera shift always has
 * something to show at the edge. Returns the grid with every field filled in.
 */
export function normalizePixelGrid(input) {
  if (input === null || input === undefined) return null;
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError(`pixelGrid must be an object like {"width":256,"height":144,"pad":2} or null, got ${JSON.stringify(input)}.`);
  }
  const unknownKeys = Object.keys(input).filter(key => !['width', 'height', 'pad'].includes(key));
  if (unknownKeys.length > 0) throw new TypeError(`pixelGrid has no field "${unknownKeys[0]}". Fix: pass only width, height and pad.`);
  const { width, height, pad = DEFAULT_PIXEL_GRID_PAD } = input;
  for (const [name, value] of [['width', width], ['height', height]]) {
    if (!Number.isInteger(value) || value < 1 || value > MAXIMUM_PIXEL_GRID_SIDE) {
      throw new RangeError(`pixelGrid.${name} must be a whole number of pixels from 1 to ${MAXIMUM_PIXEL_GRID_SIDE}, got ${JSON.stringify(value)}. Fix: pass the low-resolution size you want, for example 256 by 144.`);
    }
  }
  if (!Number.isInteger(pad) || pad < 0 || pad > MAXIMUM_PIXEL_GRID_PAD) {
    throw new RangeError(`pixelGrid.pad must be a whole number of pixels from 0 to ${MAXIMUM_PIXEL_GRID_PAD}, got ${JSON.stringify(pad)}. Fix: 1 or 2 covers a half-pixel camera shift.`);
  }
  return { width, height, pad };
}

/** The size of the internal render target: the visible grid plus the pad on every side. */
export function paddedGridSize(grid) {
  return { width: grid.width + 2 * grid.pad, height: grid.height + 2 * grid.pad };
}

function crossProduct(first, second) {
  return [first[1] * second[2] - first[2] * second[1], first[2] * second[0] - first[0] * second[2], first[0] * second[1] - first[1] * second[0]];
}

function normalized(vector) {
  const length = Math.hypot(...vector);
  return length === 0 ? vector : vector.map(component => component / length);
}

function dotProduct(first, second) {
  return first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
}

/**
 * Prepares one camera frame for the padded grid. An orthographic frame has its eye and target moved onto whole texels of the
 * view plane (a texel is orthographicHeight / grid height) and its height widened to cover the pad; what the snap moved is
 * returned as `remainder`, in texels along the camera's right and up, for the final blit to put back, and the whole texel the
 * eye landed on as `texel`. Any other frame is returned unchanged with a zero remainder and texel.
 */
export function snapFrameToGrid(frame, grid) {
  if (frame.projection !== 'orthographic' || frame.reflectionTarget) return { frame, remainder: [0, 0], texel: [0, 0] };
  const visibleHeight = frame.orthographicHeight ?? frame.orthoScale ?? 4;
  if (!Number.isFinite(visibleHeight) || visibleHeight <= 0) throw new RangeError('Orthographic height must be positive and finite');
  const eye = frame.eye;
  const target = frame.target ?? [0, 1.2, 0];
  const forward = normalized([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
  const right = normalized(crossProduct(forward, frame.up ?? [0, 1, 0]));
  const up = crossProduct(right, forward);
  const texelSize = visibleHeight / grid.height;
  const rightOffset = dotProduct(eye, right);
  const upOffset = dotProduct(eye, up);
  const snappedRight = Math.round(rightOffset / texelSize) * texelSize;
  const snappedUp = Math.round(upOffset / texelSize) * texelSize;
  const moveRight = snappedRight - rightOffset;
  const moveUp = snappedUp - upOffset;
  const move = [0, 1, 2].map(axis => right[axis] * moveRight + up[axis] * moveUp);
  const padded = paddedGridSize(grid);
  const snapped = {
    ...frame,
    eye: eye.map((value, axis) => value + move[axis]),
    target: target.map((value, axis) => value + move[axis]),
    orthographicHeight: visibleHeight * padded.height / grid.height,
  };
  delete snapped.orthoScale;
  return { frame: snapped, remainder: [-moveRight / texelSize, -moveUp / texelSize], texel: [Math.round(rightOffset / texelSize), Math.round(upOffset / texelSize)] };
}

/**
 * Where blocks of `blockSize` grid pixels start, so they stay on the same geometry while the snapped camera moves: a block edge
 * sits at every grid pixel p with (p + origin) a multiple of blockSize. `texel` is the eye's whole texel from snapFrameToGrid.
 */
export function blockLatticeOrigin(texel, blockSize) {
  return texel.map(index => ((index % blockSize) + blockSize) % blockSize);
}

/** Maps the size and position the rest of the renderer reads from canvas onto the internal grid, and passes everything else to the real canvas. */
export function createRenderSurface(realCanvas, state) {
  return new Proxy(realCanvas, {
    get(target, property) {
      if (property === 'width' || property === 'clientWidth') return state.size.width;
      if (property === 'height' || property === 'clientHeight') return state.size.height;
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, property, value) {
      if (property === 'width' || property === 'height') return true;
      return Reflect.set(target, property, value, target);
    },
  });
}
