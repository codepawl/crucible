// Buffer type checks that hold for arrays made in another realm (an iframe, a worker): `instanceof` fails across realms,
// the Symbol.toStringTag of a typed array does not.

const MASK_TYPES = new Set(['Uint8Array', 'Uint8ClampedArray']);
const DEPTH_TYPES = new Set(['Float32Array', 'Float64Array']);
const BYTE_IMAGE_TYPES = new Set(['Uint8Array', 'Uint8ClampedArray']);
const IMAGE_TYPES = new Set(['Float32Array', 'Float64Array', 'Uint8Array', 'Uint8ClampedArray']);

/** The typed array's class name such as 'Float32Array', or null for anything else (DataView, plain arrays, null). */
export function typedArrayName(value) {
  if (!ArrayBuffer.isView(value)) return null;
  const name = Object.prototype.toString.call(value).slice(8, -1);
  return name === 'DataView' ? null : name;
}

export const isMaskBuffer = value => MASK_TYPES.has(typedArrayName(value));
export const isDepthBuffer = value => DEPTH_TYPES.has(typedArrayName(value));
export const isByteImage = value => BYTE_IMAGE_TYPES.has(typedArrayName(value));
export const isGrayImage = value => IMAGE_TYPES.has(typedArrayName(value));

/** What a caller passed, for an error message: the typed array name, the type of anything else. */
export function describeBuffer(value) {
  if (value === null) return 'null';
  return typedArrayName(value) ?? (Array.isArray(value) ? 'a plain array' : typeof value);
}
