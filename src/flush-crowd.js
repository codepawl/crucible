let source;
let transform;

export function nativeCrowdTransform() {
  return transform;
}

export function recordCrowdSource(code, native) {
  transform = native;
  source = code;
}

export function crowdSource() {
  return source;
}

export function canCaptureCrowd(part) {
  const data = part.crowd?.data;
  return Boolean(source && (transform || globalThis.OffscreenCanvas) && data instanceof Float32Array && data.length > 0 && data.length % 16 === 0);
}

// A matching host pose avoids reading deformed positions back from the GPU.
const crowdSamplers = new WeakMap();

export function setCrowdFlushSampler(crowd, sample) {
  if (!crowd || typeof crowd !== 'object' || (sample !== null && typeof sample !== 'function')) {
    throw new TypeError('Pass the crowd object and a world position function, or null to remove it.');
  }
  if (sample) crowdSamplers.set(crowd, sample);
  else crowdSamplers.delete(crowd);
}

export function sampleCrowd(part, frame) {
  const positions = crowdSamplers.get(part.crowd)?.(part, frame);
  if (positions == null) return null;
  if (!(positions instanceof Float32Array) || positions.length !== part.geometry.positions.length || !positions.every(Number.isFinite)) {
    throw new TypeError('Return one finite world XYZ per crowd vertex in a Float32Array, or null to skip this frame.');
  }
  return positions;
}

export function hasCrowdSampler(part) {
  return crowdSamplers.has(part.crowd);
}
