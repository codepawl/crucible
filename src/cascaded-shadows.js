import { mat4, vec3 } from 'gl-matrix';
import { asGlazeBackend, backendFor, resolveGlazeBackend } from './glaze-backend.js';
import { DETAIL_NORMAL_UNIT, HEIGHT_MAP_UNIT, registerShaderFeatureCode } from './shader-registry.js';
import { resolveShadowLight } from './shadow-light.js';
import { farthestDepthOfBounds } from './near-plane-fit.js';
import { HARD_TAP_SPACING_LITERAL } from './cascade-filter.js';

// Cascaded sun shadows. The camera frustum is cut into up to four slices by view depth; each slice gets its own depth
// map, fitted to a bounding sphere of the slice, so a shadow near the camera is sharp and a far one is coarse. Pass
// `shadowCascades: createCascadedShadows({ count: 3 })` to the Renderer. The code lives here, not in the renderer, so a
// scene without cascades never downloads it. The classic single map shrinks to one texel unless volume fog or subsurface still reads it.
// The GLSL has no comments, because comments ship to every page:
// - cascadeMatrices take a world position to the clip space of each slice, cascadeSplits holds the view depth where each
//   slice ends, cascadeTexels the world size of one shadow texel and cascadeRanges the depth range in metres, and
//   cascadeFrame the camera forward axis with the slice count.
// - The receiver is pushed off its surface by 1.5 texels and the depth bias is one texel, as the local shadows do.
// - The last tenth of each slice blends into the next, so no seam shows.
// - cascadeTintTransmittance reads the sun's tint map (blended and transmissive casters, src/renderer.js) with the same blocker search
//   and disc filter, so the tinted shadow of glass has the penumbra of the sun angle: it widens with the gap to the caster, in
//   metres, which cascadeTintView turns into tint map coordinates (depth range of the sun view, map units per metre, bias of a tint texel).
// - The final #defines make the main shader's shadowVisibility(normal) call read the cascades; the classic map is not read.

export const MAXIMUM_CASCADES = 4;
const AUTOMATIC_CASCADE_EXTENT = 40;
const AUTOMATIC_CASCADE_COUNT = 3;
const DEFAULT_RESOLUTION = 2048;
const DEFAULT_MAXIMUM_DISTANCE = 150;
const DEFAULT_SPLIT_LAMBDA = 0.7;
const DEFAULT_CASTER_REACH = 200;
// A sampler that a program never sets reads unit 0, so the cascade array sits on its own unit past detailNormalMap
// (never colliding with the single sun shadowMap on unit 0 when subsurface thickness reads both).
const CASCADE_SHADOW_UNIT = DETAIL_NORMAL_UNIT + 1;
const MAIN_SAMPLER_UNITS = { baseMap: 1, normalMap: 2, metallicRoughnessMap: 3, occlusionMap: 4, emissiveMap: 5, lightMap: 6, localShadowAtlas: 15, heightMap: HEIGHT_MAP_UNIT, detailNormalMap: DETAIL_NORMAL_UNIT };
const NDC_CORNERS = [[-1, -1], [1, -1], [-1, 1], [1, 1]];

const CASCADE_DECLARATIONS = `uniform highp sampler2DArray cascadeShadowMap;
uniform mat4 cascadeMatrices[4];
uniform vec4 cascadeSplits;
uniform vec4 cascadeTexels;
uniform vec4 cascadeRanges;
uniform vec4 cascadeFrame;
uniform float sunSoftness;
uniform vec3 cascadeTintView;
vec2 cascadeVogel(int index, int count, float rotation) {
  float angle = float(index) * 2.399963 + rotation;
  return sqrt((float(index) + 0.5) / float(count)) * vec2(cos(angle), sin(angle));
}
float cascadeTap(int layer, vec2 coordinates, float receiverDepth, ivec2 dimensions) {
  vec2 pixel = coordinates * vec2(dimensions) - 0.5;
  ivec2 origin = ivec2(floor(pixel));
  vec2 blend = fract(pixel);
  ivec2 maximum = dimensions - 1;
  float lowerLeft = step(receiverDepth, texelFetch(cascadeShadowMap, ivec3(clamp(origin, ivec2(0), maximum), layer), 0).r);
  float lowerRight = step(receiverDepth, texelFetch(cascadeShadowMap, ivec3(clamp(origin + ivec2(1, 0), ivec2(0), maximum), layer), 0).r);
  float upperLeft = step(receiverDepth, texelFetch(cascadeShadowMap, ivec3(clamp(origin + ivec2(0, 1), ivec2(0), maximum), layer), 0).r);
  float upperRight = step(receiverDepth, texelFetch(cascadeShadowMap, ivec3(clamp(origin + ivec2(1, 1), ivec2(0), maximum), layer), 0).r);
  return mix(mix(lowerLeft, lowerRight, blend.x), mix(upperLeft, upperRight, blend.x), blend.y);
}
vec2 cascadeSlopePerTexel(int layer, vec3 normal) {
  float slopeScale = min(1.0 / max(dot(normal, normalize(lightDirection)), 0.05), 4.0);
  vec3 uAxis = normalize(vec3(cascadeMatrices[layer][0][0], cascadeMatrices[layer][1][0], cascadeMatrices[layer][2][0]));
  vec3 vAxis = normalize(vec3(cascadeMatrices[layer][0][1], cascadeMatrices[layer][1][1], cascadeMatrices[layer][2][1]));
  return vec2(dot(uAxis, normal), dot(vAxis, normal)) * (cascadeTexels[layer] * slopeScale / cascadeRanges[layer]);
}
float cascadeSoftVisibility(int layer, vec3 projected, float receiverDepth, ivec2 dimensions, vec3 normal) {
  float rotation = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float texelWorld = cascadeTexels[layer];
  float range = cascadeRanges[layer];
  vec2 slopePerTexel = cascadeSlopePerTexel(layer, normal);
  float searchTexels = clamp(sunSoftness * 12.0 / texelWorld, 1.0, 48.0);
  float gapSum = 0.0;
  float blockers = 0.0;
  for (int tap = 0; tap < 16; tap++) {
    vec2 offsetTexels = cascadeVogel(tap, 16, rotation) * searchTexels;
    ivec2 texel = clamp(ivec2(floor(projected.xy * vec2(dimensions) + offsetTexels)), ivec2(0), dimensions - 1);
    float tapDepth = receiverDepth + min(dot(offsetTexels, slopePerTexel), 0.0);
    float stored = texelFetch(cascadeShadowMap, ivec3(texel, layer), 0).r;
    if (stored < tapDepth) {
      gapSum += tapDepth - stored;
      blockers += 1.0;
    }
  }
  float centerStored = texelFetch(cascadeShadowMap, ivec3(clamp(ivec2(floor(projected.xy * vec2(dimensions))), ivec2(0), dimensions - 1), layer), 0).r;
  if (centerStored < receiverDepth) {
    gapSum += receiverDepth - centerStored;
    blockers += 1.0;
  }
  if (blockers == 0.0) return 1.0;
  float penumbraTexels = clamp(sunSoftness * (gapSum / blockers) * range / texelWorld, 1.0, 48.0);
  float lit = 0.0;
  for (int tap = 0; tap < 24; tap++) {
    vec2 offsetTexels = cascadeVogel(tap, 24, rotation) * penumbraTexels;
    float tapDepth = receiverDepth + min(dot(offsetTexels, slopePerTexel), 0.0);
    lit += cascadeTap(layer, projected.xy + offsetTexels / vec2(dimensions), tapDepth, dimensions);
  }
  return lit / 24.0;
}
float cascadeLayerVisibility(int layer, vec3 normal) {
  float normalCosine = dot(normal, normalize(lightDirection));
  vec3 shifted = worldPosition + normal * (cascadeTexels[layer] * 1.5 * clamp(normalCosine, 0.25, 1.0));
  vec3 projected = (cascadeMatrices[layer] * vec4(shifted, 1.0)).xyz * 0.5 + 0.5;
  if (projected.z > 1.0 || projected.z < 0.0 || any(lessThan(projected.xy, vec2(0.0))) || any(greaterThan(projected.xy, vec2(1.0)))) return 1.0;
  float bias = cascadeTexels[layer] / cascadeRanges[layer] * (1.0 + 2.0 * (1.0 - normalCosine));
  ivec2 dimensions = textureSize(cascadeShadowMap, 0).xy;
  if (sunSoftness > 0.0) return cascadeSoftVisibility(layer, projected, projected.z - bias, dimensions, normal);
  vec2 texel = 1.0 / vec2(dimensions);
  vec2 slopePerTexel = cascadeSlopePerTexel(layer, normal);
  float visibility = 0.0;
  for (int row = -1; row <= 1; row++) {
    for (int column = -1; column <= 1; column++) {
      vec2 offsetTexels = vec2(column, row) * ${HARD_TAP_SPACING_LITERAL};
      float tapDepth = projected.z - bias + min(dot(offsetTexels, slopePerTexel), 0.0);
      visibility += cascadeTap(layer, projected.xy + offsetTexels * texel, tapDepth, dimensions);
    }
  }
  return visibility / 9.0;
}
float cascadeVisibility(vec3 normal) {
  float viewDepth = dot(worldPosition - eye, cascadeFrame.xyz);
  int count = int(cascadeFrame.w);
  for (int layer = 0; layer < 4; layer++) {
    if (layer >= count) break;
    float split = cascadeSplits[layer];
    if (viewDepth >= split) continue;
    float visibility = cascadeLayerVisibility(layer, normal);
    float previousSplit = layer > 0 ? cascadeSplits[layer - 1] : 0.0;
    float blendStart = split - (split - previousSplit) * 0.1;
    if (layer + 1 < count && viewDepth > blendStart) {
      visibility = mix(visibility, cascadeLayerVisibility(layer + 1, normal), smoothstep(blendStart, split, viewDepth));
    }
    return visibility;
  }
  return 1.0;
}
vec3 cascadeTintTransmittance(vec3 normal) {
  if (sunSoftness <= 0.0) return tintedShadowTransmittance(normal);
  vec3 projected = shadowPosition.xyz / shadowPosition.w * 0.5 + 0.5;
  if (projected.z > 1.0 || projected.z < 0.0 || any(lessThan(projected.xy, vec2(0.0))) || any(greaterThan(projected.xy, vec2(1.0)))) return vec3(1.0);
  float cosine = max(dot(normal, normalize(lightDirection)), 0.05);
  float receiver = projected.z - cascadeTintView.z * clamp(sqrt(1.0 - cosine * cosine) / cosine, 0.25, 4.0);
  ivec2 dimensions = textureSize(tintShadowMap, 0);
  float rotation = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float minimumRadius = 1.5 / float(dimensions.x);
  float searchRadius = max(sunSoftness * 12.0 * cascadeTintView.y, minimumRadius);
  float gapSum = 0.0;
  float blockers = 0.0;
  for (int tap = 0; tap < 12; tap++) {
    vec2 coordinates = projected.xy + cascadeVogel(tap, 12, rotation) * searchRadius;
    float stored = texelFetch(tintShadowMap, clamp(ivec2(coordinates * vec2(dimensions)), ivec2(0), dimensions - 1), 0).a;
    if (receiver > stored) {
      gapSum += receiver - stored;
      blockers += 1.0;
    }
  }
  if (blockers == 0.0) return vec3(1.0);
  float radius = clamp(sunSoftness * (gapSum / blockers) * cascadeTintView.x * cascadeTintView.y, minimumRadius, searchRadius);
  vec3 passed = vec3(0.0);
  for (int tap = 0; tap < 16; tap++) {
    vec2 coordinates = projected.xy + cascadeVogel(tap, 16, rotation) * radius;
    vec4 stored = texelFetch(tintShadowMap, clamp(ivec2(coordinates * vec2(dimensions)), ivec2(0), dimensions - 1), 0);
    passed += receiver > stored.a ? stored.rgb : vec3(1.0);
  }
  return passed / 16.0;
}
#define shadowVisibility(normal) cascadeVisibility(normal)
#define tintedShadowTransmittance(normal) cascadeTintTransmittance(normal)
`;

registerShaderFeatureCode('cascadedShadows', { declarations: CASCADE_DECLARATIONS });

function integerInRange(value, minimum, maximum, name) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`${name} must be a whole number between ${minimum} and ${maximum}`);
  }
  return value;
}

function numberInRange(value, minimum, maximum, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(`${name} must be between ${minimum} and ${maximum}`);
  }
  return value;
}

/** View depth where each slice ends: a blend of a uniform and a logarithmic split, as in practical split schemes. */
export function cascadeSplitDistances(count, near, far, lambda = DEFAULT_SPLIT_LAMBDA) {
  const distances = [];
  for (let index = 1; index <= count; index++) {
    const fraction = index / count;
    const logarithmic = near * (far / near) ** fraction;
    const uniform = near + (far - near) * fraction;
    distances.push(lambda * logarithmic + (1 - lambda) * uniform);
  }
  distances[count - 1] = far;
  return distances;
}

/**
 * The view depth where each shadow slice ends. The near slices split the range up to `maximumDistance`, where the texels are
 * small enough to matter. When the receivers reach further (`receiverReach`, the far end of what the camera sees inside the
 * scene bounds), one more slice covers everything from there to that reach, so a far slope still gets the shadow of a peak
 * instead of reading as lit. It takes one layer of the 4 the shader holds, so a request for 4 slices keeps 3 near ones.
 */
export function planCascadeSplits(count, near, receiverReach, maximumDistance, lambda = DEFAULT_SPLIT_LAMBDA) {
  // A maximum distance nearer than the camera near plane would put the splits in front of the camera and out of order.
  const nearReach = Math.max(Math.min(receiverReach, maximumDistance), near);
  if (receiverReach <= nearReach) return { splits: cascadeSplitDistances(count, near, nearReach, lambda), farLayer: false };
  const nearCount = Math.min(count, MAXIMUM_CASCADES - 1);
  return { splits: [...cascadeSplitDistances(nearCount, near, nearReach, lambda), receiverReach], farLayer: true };
}

/**
 * The view depth where the receivers end, so the far slice stops there: nothing past it gets a shadow from the single map
 * either. Bounds the scene wrote (`shadowBounds.extent`) say where that is. Without them a studio scene's sun view is a 7 m
 * default box that says nothing about the scene, and a room wider than it would read as sunlit past the box (#3379), so the
 * parts' own bounds decide. A world scene keeps its world view, which its terrain would stretch to the whole far plane. A scene whose parts have no placement keeps the default view.
 */
function receiverBoundsFarDistance(renderer, light) {
  const partBounds = !renderer.world && renderer.shadowBounds?.extent === undefined ? renderer.receiverBounds?.() : null;
  if (partBounds) return farthestDepthOfBounds(partBounds, renderer.view);
  return viewDepthOf(light.target, renderer.view) + light.extent;
}

// The eight corners of the camera frustum, near plane first, from the inverse view-projection matrix.
function frustumCorners(inverseViewProjection) {
  const corners = [];
  for (const ndcDepth of [-1, 1]) {
    for (const [ndcX, ndcY] of NDC_CORNERS) {
      corners.push(vec3.transformMat4(vec3.create(), [ndcX, ndcY, ndcDepth], inverseViewProjection));
    }
  }
  return corners;
}

// The slice of the frustum between two fractions of the way from the near plane to the far plane.
function frustumSlice(corners, startFraction, endFraction) {
  const slice = [];
  for (const fraction of [startFraction, endFraction]) {
    for (let corner = 0; corner < 4; corner++) {
      slice.push(vec3.lerp(vec3.create(), corners[corner], corners[corner + 4], fraction));
    }
  }
  return slice;
}

function viewDepthOf(point, view) {
  return -vec3.transformMat4(vec3.create(), point, view)[2];
}

function boundingSphere(points) {
  const center = vec3.create();
  points.forEach(point => vec3.add(center, center, point));
  vec3.scale(center, center, 1 / points.length);
  const radius = Math.max(...points.map(point => vec3.distance(center, point)));
  return { center, radius };
}

/**
 * Writes the world to clip matrix of one slice into `target`. The slice is covered by a sphere, so turning the camera
 * does not change its size, and the sphere centre is snapped to whole texels so the shadow edges do not crawl.
 * Returns the world size of a texel and the depth range in metres.
 */
export function writeCascadeMatrix(target, { center, radius }, towardLight, resolution, casterReach, extraReach = 0) {
  const rotation = mat4.lookAt(mat4.create(), [0, 0, 0], [-towardLight[0], -towardLight[1], -towardLight[2]], Math.abs(towardLight[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0]);
  const lightSpaceCenter = vec3.transformMat4(vec3.create(), center, rotation);
  const texel = (2 * radius) / resolution;
  const snappedX = Math.round(lightSpaceCenter[0] / texel) * texel;
  const snappedY = Math.round(lightSpaceCenter[1] / texel) * texel;
  const snappedZ = Math.round(lightSpaceCenter[2] / texel) * texel;
  const near = -(snappedZ + casterReach + extraReach);
  const far = -(snappedZ - radius);
  const projection = mat4.ortho(mat4.create(), snappedX - radius, snappedX + radius, snappedY - radius, snappedY + radius, near, far);
  mat4.multiply(target, projection, rotation);
  return { texel, range: far - near, snappedX, snappedY, near, far, radius };
}

// A slice that moved but still sits inside the map drawn for it can keep that map: same light direction, the sphere inside
// the drawn square, and its casters inside the drawn depth range.
function fitCovers(fit, sphere, towardLight, casterReach) {
  if (vec3.squaredDistance(fit.towardLight, towardLight) > 1e-12) return false;
  const rotation = mat4.lookAt(mat4.create(), [0, 0, 0], [-towardLight[0], -towardLight[1], -towardLight[2]], Math.abs(towardLight[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0]);
  const center = vec3.transformMat4(vec3.create(), sphere.center, rotation);
  return Math.abs(center[0] - fit.snappedX) + sphere.radius <= fit.radius
    && Math.abs(center[1] - fit.snappedY) + sphere.radius <= fit.radius
    && -(center[2] + casterReach) >= fit.near
    && -(center[2] - sphere.radius) <= fit.far;
}

// While the camera moves, a slice past the first is drawn this much wider than it needs, so it stays valid for many frames.
const HOLD_MARGIN = 0.1;

export class CascadedShadows {
  constructor({ count = 3, resolution = DEFAULT_RESOLUTION, maximumDistance = DEFAULT_MAXIMUM_DISTANCE, splitLambda = DEFAULT_SPLIT_LAMBDA, casterReach = DEFAULT_CASTER_REACH, cacheStatic = 'auto' } = {}) {
    this.count = integerInRange(count, 1, MAXIMUM_CASCADES, 'cascade count');
    this.resolution = integerInRange(resolution, 256, 4096, 'cascade resolution');
    this.maximumDistance = numberInRange(maximumDistance, 1, 1e5, 'cascade maximumDistance');
    this.splitLambda = numberInRange(splitLambda, 0, 1, 'cascade splitLambda');
    this.casterReach = numberInRange(casterReach, 1, 1e5, 'cascade casterReach');
    if (cacheStatic !== 'auto' && typeof cacheStatic !== 'boolean') {
      throw new TypeError(`cascade cacheStatic must be 'auto', true, or false; got ${String(cacheStatic)}`);
    }
    this.cacheStatic = cacheStatic;
    this.shaderFeature = 'cascadedShadows';
    this.matrices = new Float32Array(MAXIMUM_CASCADES * 16);
    this.drawnMatrices = new Float32Array(MAXIMUM_CASCADES * 16);
    this.staticDrawnMatrices = new Float32Array(MAXIMUM_CASCADES * 16);
    this.holds = [];
    this.layerCount = this.count;
    this.allocatedLayers = 0;
    this.holdMargin = HOLD_MARGIN;
    this.splits = new Float32Array(MAXIMUM_CASCADES).fill(1e9);
    this.texels = new Float32Array(MAXIMUM_CASCADES).fill(1);
    this.ranges = new Float32Array(MAXIMUM_CASCADES).fill(1);
    this.forward = new Float32Array(4);
    this.texture = null;
    this.framebuffer = null;
    this.staticTexture = null;
    this.staticFramebuffer = null;
    this.staticAllocatedLayers = 0;
    this.staticValid = false;
    this.dynamicShadowBatches = new Set();
    this.lastBatches = null;
    this.lastPartsMoveCount = 0;
    this.lastLightKey = '';
    this.lastAssemblyAmount = 0;
    this.lastWindKey = '';
    this.backend = null;
    this.drawCount = 0;
    this.staticDrawCount = 0;
    this.dynamicDrawCount = 0;
    this.staticReuseCount = 0;
    this.locations = null;
    this.locationProgram = null;
  }

  allocate(contextOrBackend) {
    const backend = asGlazeBackend(contextOrBackend);
    this.backend = backend;
    if (this.texture) backend.deleteTexture(this.texture);
    if (this.framebuffer) backend.deleteFramebuffer(this.framebuffer);
    this.disposeStaticCache(backend);
    this.allocatedLayers = this.layerCount;
    backend.activeTextureUnit(0);
    this.texture = backend.createTextureArray({
      width: this.resolution,
      height: this.resolution,
      layers: this.layerCount,
      format: 'depth24',
      wrap: 'clamp',
    });
    this.framebuffer = backend.createFramebuffer();
    // A new array holds no depth yet, so every slice draws on its first update.
    this.drawCount = 0;
    this.drawnMatrices.fill(0);
  }

  allocateStaticCache(backend, renderer) {
    this.disposeStaticCache(backend, renderer?.renderTargets ?? null);
    this.staticAllocatedLayers = this.layerCount;
    backend.activeTextureUnit(0);
    this.staticTexture = backend.createTextureArray({
      width: this.resolution,
      height: this.resolution,
      layers: this.layerCount,
      format: 'depth24',
      wrap: 'clamp',
    });
    this.staticFramebuffer = backend.createFramebuffer();
    this.staticDrawnMatrices.fill(0);
    this.staticValid = false;
    renderer?.renderTargets?.record('cascadedStaticShadowMaps', { width: this.resolution, height: this.resolution, layers: this.layerCount, format: 'DEPTH_COMPONENT24' });
  }

  disposeStaticCache(backend, renderTargets = null) {
    renderTargets?.release('cascadedStaticShadowMaps');
    if (this.staticTexture) backend?.deleteTexture(this.staticTexture);
    if (this.staticFramebuffer) backend?.deleteFramebuffer(this.staticFramebuffer);
    this.staticTexture = null;
    this.staticFramebuffer = null;
    this.staticAllocatedLayers = 0;
    this.staticValid = false;
  }

  syncBatchTracking(renderer, casterChanged) {
    let staticChanged = false;
    const batches = renderer.batches ?? null;
    const moveCount = renderer.partsMoveCount ?? 0;
    const lightKey = renderer.activeLightDirection ? `${renderer.activeLightDirection[0]},${renderer.activeLightDirection[1]},${renderer.activeLightDirection[2]}` : '';
    const assemblyAmount = renderer.assemblyAmount ?? 0;
    const windKey = renderer.windState ? `${renderer.windState.time},${renderer.windState.strength}` : '';
    if (batches !== this.lastBatches) {
      this.dynamicShadowBatches.clear();
      this.lastBatches = batches;
      this.lastPartsMoveCount = moveCount;
      staticChanged = true;
    } else if (moveCount !== this.lastPartsMoveCount) {
      const moveDelta = moveCount - this.lastPartsMoveCount;
      this.lastPartsMoveCount = moveCount;
      if (moveDelta > 1) staticChanged = true;
      for (const batch of renderer.updateBatches ?? []) {
        if (!this.dynamicShadowBatches.has(batch)) {
          this.dynamicShadowBatches.add(batch);
          staticChanged = true;
        }
      }
    } else if (casterChanged) {
      staticChanged = true;
    }
    if (lightKey !== this.lastLightKey || assemblyAmount !== this.lastAssemblyAmount || windKey !== this.lastWindKey) {
      this.lastLightKey = lightKey;
      this.lastAssemblyAmount = assemblyAmount;
      this.lastWindKey = windKey;
      staticChanged = true;
    }
    return staticChanged;
  }

  shouldUseStaticCache(renderer, backend) {
    if (this.cacheStatic === false || typeof backend?.context?.blitFramebuffer !== 'function') return false;
    if (this.dynamicShadowBatches.size === 0 || !Array.isArray(renderer.batches)) return false;
    let staticCasters = 0;
    let dynamicCasters = 0;
    for (const batch of renderer.batches) {
      if (batch.floor || !batch.castShadow) continue;
      if (this.dynamicShadowBatches.has(batch)) dynamicCasters += 1;
      else staticCasters += 1;
    }
    if (staticCasters === 0 || dynamicCasters === 0) return false;
    return this.cacheStatic === true || dynamicCasters < staticCasters;
  }

  // Fits every slice to the current camera. Returns the number of slices whose matrix moved.
  fitToCamera(renderer) {
    const light = resolveShadowLight(renderer.world, renderer.activeLightDirection, renderer.shadowBounds);
    const towardLight = vec3.normalize(vec3.create(), vec3.subtract(vec3.create(), light.eye, light.target));
    const corners = frustumCorners(renderer.inverseViewProjection);
    const nearDistance = viewDepthOf(corners[0], renderer.view);
    const planeFarDistance = viewDepthOf(corners[4], renderer.view);
    // A maximum distance nearer than the camera near plane would put the splits in front of the camera and out of order.
    const boundsFarDistance = receiverBoundsFarDistance(renderer, light);
    const receiverReach = Math.max(Math.min(planeFarDistance, boundsFarDistance), nearDistance);
    const { splits, farLayer } = planCascadeSplits(this.count, nearDistance, receiverReach, this.maximumDistance, this.splitLambda);
    this.layerCount = splits.length;
    const planeSpan = planeFarDistance - nearDistance;
    let previousFraction = 0;
    splits.forEach((split, layer) => {
      const endFraction = Math.min((split - nearDistance) / planeSpan, 1);
      const sphere = boundingSphere(frustumSlice(corners, previousFraction, endFraction));
      // Any caster inside the scene bounds may shadow the far slice, a peak kilometres toward the sun included.
      const reach = farLayer && layer === splits.length - 1 ? Math.max(this.casterReach, light.extent) : this.casterReach;
      const fitted = this.chooseFit(layer, sphere, towardLight, reach);
      this.matrices.set(fitted.matrix, layer * 16);
      this.splits[layer] = split;
      this.texels[layer] = fitted.texel;
      this.ranges[layer] = fitted.range;
      previousFraction = endFraction;
    });
    this.forward.set([...renderer.viewForward, this.layerCount]);
    return this.matrices.some((value, index) => value !== this.drawnMatrices[index]);
  }

  // The nearest slice always fits exactly. A farther slice that moved keeps its last map while the new slice still sits inside
  // it, and is redrawn wider than needed when it does not; a camera that stops settles back on the exact fit.
  chooseFit(layer, sphere, towardLight, casterReach = this.casterReach) {
    const hold = this.holds[layer] ??= { fit: null, tight: null };
    const tight = { matrix: new Float32Array(16), towardLight: vec3.clone(towardLight) };
    Object.assign(tight, writeCascadeMatrix(tight.matrix, sphere, towardLight, this.resolution, casterReach));
    const moved = hold.tight && tight.matrix.some((value, index) => value !== hold.tight.matrix[index]);
    hold.tight = tight;
    if (layer === 0 || !hold.fit || !moved) {
      hold.fit = tight;
    } else if (!fitCovers(hold.fit, sphere, towardLight, casterReach)) {
      const wide = { matrix: new Float32Array(16), towardLight: vec3.clone(towardLight) };
      // The depth range gets the same margin on the light side, so a slice that drifts toward the light stays covered too.
      const margin = sphere.radius * this.holdMargin;
      Object.assign(wide, writeCascadeMatrix(wide.matrix, { center: sphere.center, radius: sphere.radius + margin }, towardLight, this.resolution, casterReach, margin));
      hold.fit = wide;
    }
    return hold.fit;
  }

  /** Drops the wider fits the slices keep while the camera moves, so the next update fits every slice exactly, as on a new renderer. */
  forgetFits() {
    this.holds = [];
  }

  /** Whether the main shader reads the cascades alone: volume fog and subsurface thickness still read the single map. */
  replacesSingleMap(renderer) {
    return !renderer.volumeShadowWanted && !renderer.shaderFeatures.has('subsurface');
  }

  /** Redraws the slice maps when the camera, the light or a caster moved. Call once a frame after the camera is set. */
  update(renderer, casterChanged) {
    const backend = backendFor(renderer);
    let moved = this.fitToCamera(renderer);
    // The far slice appears once the camera sees past maximumDistance, and then the array is one layer taller.
    if (!this.texture || this.allocatedLayers !== this.layerCount) {
      this.allocate(backend);
      renderer.renderTargets.record('cascadedShadowMaps', { width: this.resolution, height: this.resolution, layers: this.layerCount, format: 'DEPTH_COMPONENT24' });
      moved = true;
    }
    const staticChanged = this.syncBatchTracking(renderer, casterChanged);
    if (!moved && !casterChanged && this.drawCount > 0) return;
    this.drawCount++;
    if (this.shouldUseStaticCache(renderer, backend)) {
      this.updateWithStaticCache(renderer, backend, casterChanged, staticChanged);
      return;
    }
    this.staticValid = false;
    backend.beginDepthOnlyPass(this.framebuffer, this.resolution, this.resolution);
    for (let layer = 0; layer < this.layerCount; layer++) {
      const layerMatrix = this.matrices.subarray(layer * 16, layer * 16 + 16);
      const drawnMatrix = this.drawnMatrices.subarray(layer * 16, layer * 16 + 16);
      // A slice whose matrix did not change keeps the depth it holds, because the casters it draws depend on that matrix alone.
      // Far slices have large texels and snap to them, so most of them hold still while the camera orbits.
      if (!casterChanged && this.drawCount > 1 && drawnMatrix.every((value, index) => value === layerMatrix[index])) continue;
      drawnMatrix.set(layerMatrix);
      backend.bindDepthTextureLayer(this.texture, layer, true);
      renderer.drawShadowCasters(layerMatrix, this.resolution, true);
    }
    backend.bindCanvasTarget();
  }

  copyStaticLayer(context, layer) {
    context.bindFramebuffer(context.READ_FRAMEBUFFER, this.staticFramebuffer);
    context.framebufferTextureLayer(context.READ_FRAMEBUFFER, context.DEPTH_ATTACHMENT, this.staticTexture, 0, layer);
    context.bindFramebuffer(context.DRAW_FRAMEBUFFER, this.framebuffer);
    context.framebufferTextureLayer(context.DRAW_FRAMEBUFFER, context.DEPTH_ATTACHMENT, this.texture, 0, layer);
    context.blitFramebuffer(0, 0, this.resolution, this.resolution, 0, 0, this.resolution, this.resolution, context.DEPTH_BUFFER_BIT, context.NEAREST);
    context.bindFramebuffer(context.FRAMEBUFFER, this.framebuffer);
  }

  updateWithStaticCache(renderer, backend, casterChanged, staticChanged) {
    const allBatches = renderer.batches;
    const staticBatches = allBatches.filter(batch => !this.dynamicShadowBatches.has(batch));
    const dynamicBatches = allBatches.filter(batch => this.dynamicShadowBatches.has(batch));
    if (!this.staticTexture || this.staticAllocatedLayers !== this.layerCount) {
      this.allocateStaticCache(backend, renderer);
    }
    try {
      for (let layer = 0; layer < this.layerCount; layer++) {
        const layerMatrix = this.matrices.subarray(layer * 16, layer * 16 + 16);
        const drawnMatrix = this.drawnMatrices.subarray(layer * 16, layer * 16 + 16);
        const staticMatrix = this.staticDrawnMatrices.subarray(layer * 16, layer * 16 + 16);
        const layerMoved = this.drawCount === 1 || drawnMatrix.some((value, index) => value !== layerMatrix[index]);
        const staticMoved = !this.staticValid || staticChanged || staticMatrix.some((value, index) => value !== layerMatrix[index]);
        if (!layerMoved && !casterChanged && !staticMoved) continue;
        if (staticMoved) {
          backend.beginDepthOnlyPass(this.staticFramebuffer, this.resolution, this.resolution);
          backend.bindDepthTextureLayer(this.staticTexture, layer, true);
          renderer.batches = staticBatches;
          renderer.drawShadowCasters(layerMatrix, this.resolution, true);
          staticMatrix.set(layerMatrix);
          this.staticDrawCount += 1;
        } else {
          this.staticReuseCount += 1;
        }
        this.copyStaticLayer(backend.context, layer);
        backend.beginDepthOnlyPass(this.framebuffer, this.resolution, this.resolution);
        backend.bindDepthTextureLayer(this.texture, layer, false);
        renderer.batches = dynamicBatches;
        renderer.drawShadowCasters(layerMatrix, this.resolution, true);
        this.dynamicDrawCount += 1;
        drawnMatrix.set(layerMatrix);
      }
    } finally {
      renderer.batches = allBatches;
    }
    this.staticValid = true;
    backend.bindCanvasTarget();
  }

  /** Uploads the slice matrices and binds the depth array to its dedicated unit, which the main pass reads. */
  bindUniforms(renderer) {
    const backend = backendFor(renderer);
    if (this.locationProgram !== renderer.program) {
      const names = ['cascadeShadowMap', 'cascadeMatrices[0]', 'cascadeSplits', 'cascadeTexels', 'cascadeRanges', 'cascadeFrame', 'sunSoftness', 'cascadeTintView'];
      this.locations = Object.fromEntries(names.map(name => [name, backend.uniformLocation(renderer.program, name)]));
      this.locationProgram = renderer.program;
      for (const [name, unit] of Object.entries(MAIN_SAMPLER_UNITS)) backend.uniform1i(backend.uniformLocation(renderer.program, name), unit);
    }
    backend.bindTextureUnit(CASCADE_SHADOW_UNIT, this.texture, true);
    backend.uniform1i(this.locations.cascadeShadowMap, CASCADE_SHADOW_UNIT);
    backend.uniformMatrix4fv(this.locations['cascadeMatrices[0]'], this.matrices);
    backend.uniform4fv(this.locations.cascadeSplits, this.splits);
    backend.uniform4fv(this.locations.cascadeTexels, this.texels);
    backend.uniform4fv(this.locations.cascadeRanges, this.ranges);
    backend.uniform4fv(this.locations.cascadeFrame, this.forward);
    const sunAngularRadius = renderer.environment?.sunAngularRadius;
    backend.uniform1f(this.locations.sunSoftness, sunAngularRadius > 0 ? Math.tan(sunAngularRadius) : 0);
    backend.uniform3f(this.locations.cascadeTintView, renderer.tintView?.depthRange ?? 1, renderer.tintView?.uvPerMetre ?? 1, renderer.tintView?.biasPerSlope ?? 0);
  }

  dispose(contextOrBackend, renderTargets = null) {
    renderTargets?.release('cascadedShadowMaps');
    const backend = resolveGlazeBackend(contextOrBackend, this.backend);
    this.disposeStaticCache(backend, renderTargets);
    if (this.texture) backend.deleteTexture(this.texture);
    if (this.framebuffer) backend.deleteFramebuffer(this.framebuffer);
    this.texture = null;
    this.framebuffer = null;
  }
}

/** Options: count (1 to 4 slices, default 3), resolution (default 2048), maximumDistance (default 150 m), splitLambda, casterReach. */
export function createCascadedShadows(options) {
  return new CascadedShadows(options);
}

/**
 * Resolves cascaded sun shadows for a scene file or showcase page. Explicit `shadowCascades` options win (`0`, `null` or
 * `false` keeps the single map); when omitted, `environment.sunAngularRadius > 0` enables cascades through
 * `effectiveShadowCascades` so a soft sun works without requiring a manual cascade block (#3379).
 */
export function resolveSceneFileCascades(rendererOptions = {}, environment = {}, shadowBounds = {}) {
  const requested = rendererOptions.shadowCascades;
  if (requested !== undefined) {
    if (!requested) return undefined;
    return createCascadedShadows(typeof requested === 'number' ? { count: requested } : requested);
  }
  if (!(environment?.sunAngularRadius > 0)) return undefined;
  const count = effectiveShadowCascades(environment, shadowBounds);
  return count > 0 ? createCascadedShadows({ count }) : undefined;
}

/**
 * The cascade count a scene draws its sun shadow with. An explicit shadowCascades wins (0 forces the single map). Without
 * one, a scene whose single 2048 map is coarse gets three cascades: the map covers 2 x shadow.extent metres, so a texel is
 * extent / 1024 metres, and from 4 cm (extent above 40 m) a lamp post near the camera is two texels wide.
 * Measured on long-street (extent 85): 0.1555 against Cycles with one map, 0.1398 with three, +0.2 ms on an RTX 3060.
 * It reads only recipe numbers, so a recipe always resolves the same way, and the default extent of 3.5 never trips it.
 */
export function effectiveShadowCascades(environment, shadow) {
  if (environment.shadowCascades !== undefined) {
    return environment.shadowCascades;
  }
  // A hard sun shadow (shadow.hard) has its own one-tap lookup, so the automatic cascades stand aside for it.
  if (shadow.hard && !(environment.sunAngularRadius > 0)) return 0;
  const automaticCount = shadow.extent > AUTOMATIC_CASCADE_EXTENT ? AUTOMATIC_CASCADE_COUNT : 0;
  // A soft sun reads depths from the cascade array, so a scene that names an angle gets at least one slice.
  return environment.sunAngularRadius > 0 ? Math.max(automaticCount, 1) : automaticCount;
}
