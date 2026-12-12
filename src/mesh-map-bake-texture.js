import { invalidField } from './field-error.js';

// The colour texture of a high mesh, read by the channel bake (mesh-map-bake-channels.js): the bake finds the hit
// triangle, this module turns the hit point into the high mesh's own UV and reads the RGBA pixels bilinearly. The pixels
// are plain bytes and stay in the encoding they came in (sRGB for a colour picture), filtered as stored.

export const TEXTURE_LIMITS = Object.freeze({ side: 4096 });

function isByteArray(data) {
  return data instanceof Uint8Array || data instanceof Uint8ClampedArray;
}

/** Checks `part.texture` ({ width, height, data }) and `part.uvs`; returns the pair, or null when the part has no texture. */
export function checkedTexture(part, label, vertexCount) {
  if (part.texture === undefined) return null;
  const { texture, uvs } = part;
  const sideRange = `a whole number from 1 to ${TEXTURE_LIMITS.side}`;
  const validSide = side => Number.isInteger(side) && side >= 1 && side <= TEXTURE_LIMITS.side;
  if (!texture || !validSide(texture.width)) throw invalidField(`${label}.texture.width`, texture?.width, sideRange);
  if (!validSide(texture.height)) throw invalidField(`${label}.texture.height`, texture.height, sideRange);
  const expected = texture.width * texture.height * 4;
  if (!isByteArray(texture.data) || texture.data.length !== expected) {
    throw invalidField(`${label}.texture.data`, texture.data?.length, `a Uint8Array or Uint8ClampedArray of ${expected} bytes (rgba, row 0 at v = 0, for ${texture.width} by ${texture.height} pixels)`);
  }
  const validUvs = uvs && typeof uvs.length === 'number' && uvs.length === vertexCount * 2 && Array.prototype.every.call(uvs, Number.isFinite);
  if (!validUvs) throw invalidField(`${label}.uvs`, uvs?.length, `a Float32Array of ${vertexCount * 2} finite numbers (u and v for each of the ${vertexCount} vertices); a part with a texture needs its own UVs`);
  return { width: texture.width, height: texture.height, data: texture.data, uvs };
}

// The texture repeats outside 0..1; a pixel centre sits half a pixel in from its edge.
function wrapped(index, size) {
  return ((index % size) + size) % size;
}

/** The RGBA bytes of `texture` at (u, v) with bilinear filtering and repeat, as four rounded numbers. */
export function sampleTexture(texture, u, v) {
  const x = u * texture.width - 0.5;
  const y = v * texture.height - 0.5;
  const left = Math.floor(x);
  const top = Math.floor(y);
  const shareRight = x - left;
  const shareBottom = y - top;
  const columns = [wrapped(left, texture.width), wrapped(left + 1, texture.width)];
  const rows = [wrapped(top, texture.height), wrapped(top + 1, texture.height)];
  const weights = [(1 - shareRight) * (1 - shareBottom), shareRight * (1 - shareBottom), (1 - shareRight) * shareBottom, shareRight * shareBottom];
  const pixels = [[columns[0], rows[0]], [columns[1], rows[0]], [columns[0], rows[1]], [columns[1], rows[1]]];
  return [0, 1, 2, 3].map(channel => {
    let sum = 0;
    for (let pixel = 0; pixel < 4; pixel++) sum += weights[pixel] * texture.data[(pixels[pixel][1] * texture.width + pixels[pixel][0]) * 4 + channel];
    return Math.round(sum);
  });
}

/** The UV of a hit: the three corner UVs of the triangle (vertex numbers in `corners`) blended by `weights`. */
export function interpolatedUv(uvs, corners, triangle, weights) {
  let u = 0;
  let v = 0;
  for (let corner = 0; corner < 3; corner++) {
    const vertex = corners[triangle * 3 + corner];
    u += weights[corner] * uvs[vertex * 2];
    v += weights[corner] * uvs[vertex * 2 + 1];
  }
  return [u, v];
}
