// The plane format both Glaze renderers share: a validated list of world-space planes packed as one vec4 each (unit normal, scaled constant).

/** The most planes one draw applies. The shader's plane array has this length. */
export const MAX_CLIP_PLANES = 4;

export const FLOATS_PER_CLIP_PLANE = 4;

function planeError(label, index, problem) {
  return new Error(`${label} plane ${index} ${problem}. Fix: pass { normal: [x, y, z], constant } with finite numbers; a point p stays when dot(normal, p) + constant is 0 or more.`);
}

/**
 * Checks `planes` (an array of { normal: [x, y, z], constant }, at most MAX_CLIP_PLANES) and writes them to `target` as one
 * vec4 each: the unit normal and the constant scaled with it. Returns the number of planes written.
 */
export function packClipPlanes(planes, target, label = 'clipPlanes') {
  if (!Array.isArray(planes)) throw new TypeError(`${label} must be an array of planes. Fix: pass [] for none, or [{ normal: [0, 1, 0], constant: -1 }].`);
  if (planes.length > MAX_CLIP_PLANES) throw new RangeError(`${label} has ${planes.length} planes and a draw takes at most ${MAX_CLIP_PLANES}. Fix: pass ${MAX_CLIP_PLANES} or fewer.`);
  planes.forEach((plane, index) => {
    const { normal, constant } = plane ?? {};
    if (!Array.isArray(normal) || normal.length !== 3 || !normal.every(Number.isFinite)) throw planeError(label, index, 'needs a normal of three finite numbers');
    if (!Number.isFinite(constant)) throw planeError(label, index, 'needs a finite constant');
    const length = Math.hypot(...normal);
    if (length === 0) throw planeError(label, index, 'has a normal of length 0');
    const offset = index * FLOATS_PER_CLIP_PLANE;
    target[offset] = normal[0] / length;
    target[offset + 1] = normal[1] / length;
    target[offset + 2] = normal[2] / length;
    target[offset + 3] = constant / length;
  });
  return planes.length;
}
