// Line art (outlines, bevel collapse, hatching, per-node overrides, polylines and toon default) on WebGPU (#4364).
// Ports src/line-art.js using WebGpuRenderPasses for the object ID and normal guides in the same command encoder.
import {
  BEVEL_MONOTONIC_MARGIN,
  COPLANAR_DEPTH,
  COPLANAR_NORMAL_COSINE,
  MAX_BEVEL_SPAN,
  NEARER_DEPTH_MARGIN,
  OUTLINE_RING_LIMIT,
  POLYLINE_STYLE_CODE,
  drawsOutlines,
  lineNodeTable,
  needsNormalGuide,
  polylineSegmentOffsets,
  polylineSegments,
  resolveLineArt,
} from './line-art-data.js';
import { ensureWebGpuPassSupport, WEBGPU_RENDER_PASS_MODES } from './glaze-webgpu-passes.js';
import { FULLSCREEN_TRIANGLE_WGSL } from './glaze-webgpu-shaders.js';
import { alignBytes4, gpuBufferUsageFlags, gpuShaderStageFlags, gpuTextureUsageFlags } from './glaze-webgpu-resources.js';

// Outline uniforms: 8 vec4 = 32 floats (128 bytes).
const OUTLINE_UNIFORM_FLOATS = 32;
// Polyline uniforms: 16 + 4 + 4 + 4 + 4 = 32 floats (128 bytes), aligned to 256-byte dynamic slots.
const POLYLINE_UNIFORM_STRIDE = 256;
const POLYLINE_UNIFORM_FLOATS = 32;

function depthReadWgsl(multisampled, reversedDepth) {
  if (!multisampled) {
    return reversedDepth ? '  return 1.0 - textureLoad(sceneDepth, coord, 0);' : '  return textureLoad(sceneDepth, coord, 0);';
  }
  if (reversedDepth) {
    return `  var nearest = 0.0;
  for (var sampleIndex = 0u; sampleIndex < textureNumSamples(sceneDepth); sampleIndex++) {
    nearest = max(nearest, textureLoad(sceneDepth, coord, i32(sampleIndex)));
  }
  return 1.0 - nearest;`;
  }
  return `  var nearest = 1.0;
  for (var sampleIndex = 0u; sampleIndex < textureNumSamples(sceneDepth); sampleIndex++) {
    nearest = min(nearest, textureLoad(sceneDepth, coord, i32(sampleIndex)));
  }
  return nearest;`;
}

/** WGSL outline + bevel collapse + pen hatching shader matching `outlineFragment` in src/line-art.js. */
export function createWebGpuOutlineShader({ multisampled, reversedDepth = false }) {
  return `struct OutlineUniforms {
  projectionDepthAndHalfWidth: vec4<f32>,
  lineColorAndUseBoundaries: vec4<f32>,
  creaseJumpNodeDarken: vec4<f32>,
  frontConvexAndPad: vec4<f32>,
  cameraRight: vec4<f32>,
  cameraUp: vec4<f32>,
  hatchShape: vec4<f32>,
  hatchDirection: vec4<f32>,
};
@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
@group(0) @binding(1) var sceneDepth: ${multisampled ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
@group(0) @binding(2) var partTexture: texture_2d<f32>;
@group(0) @binding(3) var normalTexture: texture_2d<f32>;
@group(0) @binding(4) var<storage, read> nodeTable: array<vec4<f32>>;
@group(0) @binding(5) var<uniform> params: OutlineUniforms;
${FULLSCREEN_TRIANGLE_WGSL}

struct NodeLine {
  mode: f32,
  index: f32,
  color: vec3<f32>,
};

struct BevelState {
  coverage: f32,
  convex: bool,
};

struct EdgeResult {
  hit: bool,
  color: vec3<f32>,
  isConvex: bool,
};

struct WalkResult {
  boundary: i32,
  sideNormal: vec3<f32>,
  flatRun: i32,
};

struct AxisBevelResult {
  matched: bool,
  minusSteps: i32,
  plusSteps: i32,
  sideMinus: vec3<f32>,
  sidePlus: vec3<f32>,
};

fn gpuCoord(glPixel: vec2<i32>, lastPixel: vec2<i32>) -> vec2<i32> {
  let clamped = clamp(glPixel, vec2<i32>(0), lastPixel);
  return vec2<i32>(clamped.x, lastPixel.y - clamped.y);
}

fn partAt(glPixel: vec2<i32>, lastPixel: vec2<i32>) -> vec3<f32> {
  return textureLoad(partTexture, gpuCoord(glPixel, lastPixel), 0).rgb;
}

fn normalAt(glPixel: vec2<i32>, lastPixel: vec2<i32>) -> vec3<f32> {
  return normalize(textureLoad(normalTexture, gpuCoord(glPixel, lastPixel), 0).rgb * 2.0 - 1.0);
}

fn rawDepthAt(glPixel: vec2<i32>, lastPixel: vec2<i32>) -> f32 {
  let coord = gpuCoord(glPixel, lastPixel);
${depthReadWgsl(multisampled, reversedDepth)}
}

fn depthAt(glPixel: vec2<i32>, lastPixel: vec2<i32>) -> f32 {
  let ndc = rawDepthAt(glPixel, lastPixel) * 2.0 - 1.0;
  let proj = params.projectionDepthAndHalfWidth.xyz;
  return select(proj.y / (ndc + proj.x), -(ndc - proj.y) / proj.x, proj.z > 0.5);
}

fn hasPart(part: vec3<f32>) -> bool {
  return dot(part, vec3<f32>(1.0)) > 0.0;
}

fn samePart(partA: vec3<f32>, partB: vec3<f32>) -> bool {
  return dot(abs(partA - partB), vec3<f32>(1.0)) <= 0.001;
}

fn nodeAt(part: vec3<f32>) -> NodeLine {
  var node = NodeLine(0.0, 0.0, params.lineColorAndUseBoundaries.xyz);
  let nodeCount = i32(params.creaseJumpNodeDarken.z);
  if (nodeCount == 0 || !hasPart(part)) {
    return node;
  }
  let identifier = i32(dot(floor(part * 255.0 + 0.5), vec3<f32>(1.0, 256.0, 65536.0)));
  if (identifier >= nodeCount) {
    return node;
  }
  let texel = nodeTable[identifier];
  node.index = floor(texel.a / 4.0);
  node.mode = texel.a - node.index * 4.0;
  node.color = texel.rgb;
  return node;
}

fn drawsOnFrontSide(other: vec2<i32>, otherPart: vec3<f32>, centerNormal: vec3<f32>, centerDepth: f32, lastPixel: vec2<i32>) -> bool {
  if (!hasPart(otherPart)) {
    return true;
  }
  let otherDepth = depthAt(other, lastPixel);
  if (centerDepth > otherDepth) {
    return false;
  }
  let isFlat = abs(centerDepth - otherDepth) < ${COPLANAR_DEPTH} * abs(centerDepth) && dot(centerNormal, normalAt(other, lastPixel)) > ${COPLANAR_NORMAL_COSINE};
  return !isFlat;
}

fn walkBevelSide(start: vec2<i32>, step: vec2<i32>, basePart: vec3<f32>, baseNormal: vec3<f32>, lastPixel: vec2<i32>) -> WalkResult {
  let creaseCosine = params.creaseJumpNodeDarken.x;
  var result = WalkResult(-1, vec3<f32>(0.0), 0);
  for (var i = 1; i <= ${MAX_BEVEL_SPAN * 2}; i++) {
    let samplePixel = start + step * i;
    if (!samePart(partAt(samplePixel, lastPixel), basePart)) {
      if (result.boundary < 0) {
        return result;
      }
      result.flatRun = ${MAX_BEVEL_SPAN};
      return result;
    }
    let candidate = normalAt(samplePixel, lastPixel);
    if (result.boundary < 0) {
      if (i > ${MAX_BEVEL_SPAN}) {
        return result;
      }
      if (dot(baseNormal, candidate) < creaseCosine) {
        result.sideNormal = candidate;
        result.boundary = i;
      }
    } else if (dot(result.sideNormal, candidate) < creaseCosine) {
      return result;
    } else {
      result.flatRun += 1;
    }
  }
  return result;
}

fn bevelAlongAxis(bevelPixel: vec2<i32>, axis: vec2<i32>, basePart: vec3<f32>, bevelNormal: vec3<f32>, lastPixel: vec2<i32>) -> AxisBevelResult {
  var result = AxisBevelResult(false, -1, -1, vec3<f32>(0.0), vec3<f32>(0.0));
  let minusWalk = walkBevelSide(bevelPixel, -axis, basePart, bevelNormal, lastPixel);
  if (minusWalk.boundary < 0) {
    return result;
  }
  let plusWalk = walkBevelSide(bevelPixel, axis, basePart, bevelNormal, lastPixel);
  let span = minusWalk.boundary + plusWalk.boundary - 1;
  if (plusWalk.boundary < 0 || span > ${MAX_BEVEL_SPAN} || minusWalk.flatRun < span || plusWalk.flatRun < span) {
    return result;
  }
  if (dot(minusWalk.sideNormal, plusWalk.sideNormal) < min(dot(minusWalk.sideNormal, bevelNormal), dot(bevelNormal, plusWalk.sideNormal)) - ${BEVEL_MONOTONIC_MARGIN}) {
    result.matched = true;
    result.minusSteps = minusWalk.boundary;
    result.plusSteps = plusWalk.boundary;
    result.sideMinus = minusWalk.sideNormal;
    result.sidePlus = plusWalk.sideNormal;
  }
  return result;
}

fn recordBevelCoverage(bevel: ptr<function, BevelState>, distSteps: f32, axis: vec2<i32>, sideMinus: vec3<f32>, sidePlus: vec3<f32>) {
  let halfWidth = params.projectionDepthAndHalfWidth.w;
  let cov = clamp(min(2.0 * halfWidth, halfWidth + 0.5 - distSteps * length(vec2<f32>(axis))), 0.0, 1.0);
  if (cov <= (*bevel).coverage) {
    return;
  }
  (*bevel).coverage = cov;
  let convexLift = params.frontConvexAndPad.y;
  (*bevel).convex = convexLift > 0.0 && dot(sidePlus - sideMinus, params.cameraRight.xyz * f32(axis.x) + params.cameraUp.xyz * f32(axis.y)) > 0.0;
}

fn bevelOnAnyAxis(bevel: ptr<function, BevelState>, pixel: vec2<i32>, basePart: vec3<f32>, baseNormal: vec3<f32>, otherNormal: vec3<f32>, offsetToPixel: vec2<f32>, isCenter: bool, lastPixel: vec2<i32>) -> bool {
  let creaseCosine = params.creaseJumpNodeDarken.x;
  let axes = array<vec2<i32>, 4>(vec2<i32>(1, 0), vec2<i32>(0, 1), vec2<i32>(1, 1), vec2<i32>(1, -1));
  for (var i = 0; i < 4; i++) {
    let axis = axes[i];
    let axisResult = bevelAlongAxis(pixel, axis, basePart, baseNormal, lastPixel);
    if (!axisResult.matched) {
      continue;
    }
    if (dot(otherNormal, axisResult.sideMinus) < creaseCosine && dot(otherNormal, axisResult.sidePlus) < creaseCosine) {
      continue;
    }
    let centerOffset = 0.5 * f32(axisResult.plusSteps - axisResult.minusSteps);
    let axisF = vec2<f32>(axis);
    let distSteps = select(abs(dot(offsetToPixel, axisF) / dot(axisF, axisF) + centerOffset), abs(centerOffset), isCenter);
    recordBevelCoverage(bevel, distSteps, axis, axisResult.sideMinus, axisResult.sidePlus);
    return true;
  }
  return false;
}

fn differs(bevel: ptr<function, BevelState>, center: vec2<i32>, other: vec2<i32>, centerPart: vec3<f32>, centerNormal: vec3<f32>, centerDepth: f32, centerNode: NodeLine, lastPixel: vec2<i32>) -> EdgeResult {
  var result = EdgeResult(false, centerNode.color, false);
  let otherPart = partAt(other, lastPixel);
  let otherNode = nodeAt(otherPart);
  let centerDrawn = hasPart(centerPart);
  if (otherNode.mode == 1.0) {
    return result;
  }
  let silhouetteOnly = centerDrawn && centerNode.mode == 2.0;
  let useBoundaries = params.lineColorAndUseBoundaries.w;
  let frontOnly = params.frontConvexAndPad.x;
  let creaseCosine = params.creaseJumpNodeDarken.x;
  let convexLift = params.frontConvexAndPad.y;
  if (useBoundaries > 0.5 && !samePart(otherPart, centerPart) && (!silhouetteOnly || otherNode.index != centerNode.index)) {
    if (frontOnly > 0.5 && (!centerDrawn || !drawsOnFrontSide(other, otherPart, centerNormal, centerDepth, lastPixel))) {
      return result;
    }
    result.color = select(otherNode.color, centerNode.color, centerDrawn);
    result.hit = true;
    return result;
  }
  if (!silhouetteOnly && creaseCosine > -1.5 && centerDrawn && hasPart(otherPart)) {
    let otherNormal = normalAt(other, lastPixel);
    if (dot(centerNormal, otherNormal) >= creaseCosine) {
      return result;
    }
    let delta = vec2<f32>(other - center);
    if (bevelOnAnyAxis(bevel, center, centerPart, centerNormal, otherNormal, delta, true, lastPixel)) {
      return result;
    }
    if (bevelOnAnyAxis(bevel, other, centerPart, otherNormal, centerNormal, delta, false, lastPixel)) {
      return result;
    }
    result.isConvex = convexLift > 0.0 && dot(otherNormal - centerNormal, params.cameraRight.xyz * delta.x + params.cameraUp.xyz * delta.y) > 0.0;
    result.hit = true;
    return result;
  }
  return result;
}

fn depthEdge(center: vec2<i32>, offset: vec2<i32>, centerDepth: f32, lastPixel: vec2<i32>) -> bool {
  let plusDepth = depthAt(center + offset, lastPixel);
  let minusDepth = depthAt(center - offset, lastPixel);
  let isOrtho = params.projectionDepthAndHalfWidth.z > 0.5;
  let expectedDepth = select(
    (2.0 * plusDepth * minusDepth) / max(plusDepth + minusDepth, 1e-6),
    0.5 * (plusDepth + minusDepth),
    isOrtho,
  );
  let jump = 2.0 * abs(expectedDepth - centerDepth);
  let depthJump = params.creaseJumpNodeDarken.y;
  if (jump <= depthJump * abs(centerDepth)) {
    return false;
  }
  if (params.frontConvexAndPad.x < 0.5) {
    return true;
  }
  let farthestDepth = max(plusDepth, minusDepth);
  let nearerBy = farthestDepth - centerDepth;
  return nearerBy > ${NEARER_DEPTH_MARGIN} * abs(centerDepth);
}

fn checkInteriorBevel(bevel: ptr<function, BevelState>, pixel: vec2<i32>, centerPart: vec3<f32>, centerNormal: vec3<f32>, lastPixel: vec2<i32>) {
  let creaseCosine = params.creaseJumpNodeDarken.x;
  let axes = array<vec2<i32>, 4>(vec2<i32>(1, 0), vec2<i32>(0, 1), vec2<i32>(1, 1), vec2<i32>(1, -1));
  for (var i = 0; i < 4; i++) {
    let axis = axes[i];
    var nearChange = false;
    for (var probe = 3; probe <= 5; probe += 2) {
      for (var dir = -1; dir <= 1; dir += 2) {
        let samplePixel = pixel + axis * (probe * dir);
        if (samePart(partAt(samplePixel, lastPixel), centerPart) && dot(centerNormal, normalAt(samplePixel, lastPixel)) < creaseCosine) {
          nearChange = true;
        }
      }
    }
    if (!nearChange) {
      continue;
    }
    let axisResult = bevelAlongAxis(pixel, axis, centerPart, centerNormal, lastPixel);
    if (axisResult.matched) {
      recordBevelCoverage(bevel, 0.5 * abs(f32(axisResult.plusSteps - axisResult.minusSteps)), axis, axisResult.sideMinus, axisResult.sidePlus);
    }
  }
}

fn ringHasEdge(bevel: ptr<function, BevelState>, center: vec2<i32>, ring: i32, centerPart: vec3<f32>, centerNormal: vec3<f32>, centerDepth: f32, centerNode: NodeLine, lastPixel: vec2<i32>) -> EdgeResult {
  let diagonal = max(1, i32(round(f32(ring) * 0.70710678)));
  let offsets = array<vec2<i32>, 4>(vec2<i32>(ring, 0), vec2<i32>(0, ring), vec2<i32>(diagonal, diagonal), vec2<i32>(diagonal, -diagonal));
  let depthJump = params.creaseJumpNodeDarken.y;
  let nodeCount = i32(params.creaseJumpNodeDarken.z);
  for (var index = 0; index < 4; index++) {
    let offset = offsets[index];
    let plusResult = differs(bevel, center, center + offset, centerPart, centerNormal, centerDepth, centerNode, lastPixel);
    if (plusResult.hit) {
      return plusResult;
    }
    let minusResult = differs(bevel, center, center - offset, centerPart, centerNormal, centerDepth, centerNode, lastPixel);
    if (minusResult.hit) {
      return minusResult;
    }
    if (depthJump > 0.0 && centerNode.mode == 0.0
      && (nodeCount == 0 || (nodeAt(partAt(center + offset, lastPixel)).mode != 1.0 && nodeAt(partAt(center - offset, lastPixel)).mode != 1.0))
      && depthEdge(center, offset, centerDepth, lastPixel)) {
      return EdgeResult(true, centerNode.color, false);
    }
  }
  return EdgeResult(false, centerNode.color, false);
}

fn hatchStrokes(position: vec2<f32>, direction: vec2<f32>, spacing: f32, halfStroke: f32, darkness: f32) -> f32 {
  let across = dot(position, vec2<f32>(-direction.y, direction.x));
  let phase = across - spacing * floor(across / spacing + 0.5);
  let reach = halfStroke * (0.25 + 0.75 * darkness);
  return clamp(reach + 0.5 - abs(phase), 0.0, 1.0) * darkness;
}

fn hatchCoverage(litColor: vec3<f32>, glFragCoord: vec2<f32>) -> f32 {
  let brightness = pow(clamp(dot(litColor, vec3<f32>(0.2126, 0.7152, 0.0722)), 0.0, 1.0), 1.0 / 2.2);
  let darkness = clamp((params.hatchShape.z - brightness) / params.hatchShape.z, 0.0, 1.0);
  if (darkness <= 0.0) {
    return 0.0;
  }
  let firstDarkness = clamp(darkness / 0.35, 0.0, 1.0);
  let coverage = hatchStrokes(glFragCoord, params.hatchDirection.xy, params.hatchShape.x, params.hatchShape.y, firstDarkness);
  if (params.hatchDirection.z < 0.5) {
    return coverage;
  }
  let crossDarkness = clamp((darkness - 0.25) / 0.25, 0.0, 1.0);
  if (crossDarkness <= 0.0) {
    return coverage;
  }
  let crossCoverage = hatchStrokes(glFragCoord, vec2<f32>(-params.hatchDirection.y, params.hatchDirection.x), params.hatchShape.x, params.hatchShape.y, crossDarkness);
  return max(coverage, crossCoverage);
}

@fragment
fn fragmentMain(input: FullscreenVertexOutput) -> @location(0) vec4<f32> {
  let size = vec2<i32>(textureDimensions(sourceTexture));
  let lastPixel = size - vec2<i32>(1);
  let glPixel = vec2<i32>(i32(input.clipPosition.x), lastPixel.y - i32(input.clipPosition.y));
  let glFragCoord = vec2<f32>(input.clipPosition.x, f32(size.y) - input.clipPosition.y);
  let source = textureLoad(sourceTexture, gpuCoord(glPixel, lastPixel), 0);
  let centerPart = partAt(glPixel, lastPixel);
  let creaseCosine = params.creaseJumpNodeDarken.x;
  let frontOnly = params.frontConvexAndPad.x;
  let useBoundaries = params.lineColorAndUseBoundaries.w;
  let centerNormal = select(vec3<f32>(0.0), normalAt(glPixel, lastPixel), creaseCosine > -1.5 || (frontOnly > 0.5 && useBoundaries > 0.5));
  let centerDepth = depthAt(glPixel, lastPixel);
  let centerNode = nodeAt(centerPart);
  var edgeColor = centerNode.color;
  var edgeIsConvex = false;
  var bevel = BevelState(0.0, false);
  let halfWidth = params.projectionDepthAndHalfWidth.w;
  let fullRings = floor(halfWidth);
  let partial = halfWidth - fullRings;
  var coverage = 0.0;
  for (var ring = 1; ring <= ${OUTLINE_RING_LIMIT}; ring++) {
    if (f32(ring) > ceil(halfWidth) || centerNode.mode == 1.0) {
      break;
    }
    let edge = ringHasEdge(&bevel, glPixel, ring, centerPart, centerNormal, centerDepth, centerNode, lastPixel);
    if (edge.hit) {
      coverage = select(partial, 1.0, f32(ring) <= fullRings);
      edgeColor = edge.color;
      edgeIsConvex = edge.isConvex;
      break;
    }
  }
  if (coverage < 1.0 && creaseCosine > -1.5 && hasPart(centerPart) && centerNode.mode == 0.0) {
    checkInteriorBevel(&bevel, glPixel, centerPart, centerNormal, lastPixel);
  }
  if (bevel.coverage > coverage) {
    coverage = bevel.coverage;
    edgeColor = centerNode.color;
    edgeIsConvex = bevel.convex;
  }
  let darkenFactor = params.creaseJumpNodeDarken.w;
  let convexLift = params.frontConvexAndPad.y;
  var ink = edgeColor;
  if (darkenFactor >= 0.0) {
    ink = source.rgb * darkenFactor;
  }
  if (edgeIsConvex) {
    ink = source.rgb * (1.0 + convexLift);
  }
  var body = source.rgb;
  if (params.hatchShape.x > 0.0 && hasPart(centerPart) && centerNode.mode != 1.0) {
    let hatchInk = select(centerNode.color, source.rgb * darkenFactor, darkenFactor >= 0.0);
    body = mix(source.rgb, hatchInk, hatchCoverage(source.rgb, glFragCoord));
  }
  return vec4<f32>(body * (1.0 - coverage) + ink * coverage, source.a * (1.0 - coverage) + coverage);
}`;
}

/** WGSL screen-width instanced polyline shader matching `polylineVertex` and `polylineFragment` in src/line-art.js. */
export function createWebGpuPolylineShader({ multisampled, reversedDepth = false }) {
  return `struct PolylineUniforms {
  viewProjection: mat4x4<f32>,
  resolutionAndWidthStyle: vec4<f32>,
  projectionDepthAndTest: vec4<f32>,
  lineColor: vec4<f32>,
  dashPattern: vec4<f32>,
};
@group(0) @binding(0) var<uniform> params: PolylineUniforms;
@group(0) @binding(1) var sceneDepth: ${multisampled ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};

struct PolylineVertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) localPixel: vec2<f32>,
  @location(1) @interpolate(flat) segmentLength: f32,
  @location(2) @interpolate(flat) segmentOffset: f32,
};

const NEAR_W = 0.001;

@vertex
fn vertexMain(
  @builtin(vertex_index) vertexIndex: u32,
  @location(0) startPoint: vec3<f32>,
  @location(1) endPoint: vec3<f32>,
  @location(2) startOffset: f32,
) -> PolylineVertexOutput {
  var output: PolylineVertexOutput;
  var startClip = params.viewProjection * vec4<f32>(startPoint, 1.0);
  var endClip = params.viewProjection * vec4<f32>(endPoint, 1.0);
  if (startClip.w < NEAR_W && endClip.w < NEAR_W) {
    output.clipPosition = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    output.localPixel = vec2<f32>(0.0);
    output.segmentLength = 0.0;
    output.segmentOffset = 0.0;
    return output;
  }
  if (startClip.w < NEAR_W) {
    startClip = mix(startClip, endClip, (NEAR_W - startClip.w) / (endClip.w - startClip.w));
  }
  if (endClip.w < NEAR_W) {
    endClip = mix(endClip, startClip, (NEAR_W - endClip.w) / (startClip.w - endClip.w));
  }
  let resolution = params.resolutionAndWidthStyle.xy;
  let lineWidth = params.resolutionAndWidthStyle.z;
  let lineStyle = params.resolutionAndWidthStyle.w;
  let startPixel = startClip.xy / startClip.w * resolution * 0.5;
  let endPixel = endClip.xy / endClip.w * resolution * 0.5;
  let segmentPixels = distance(startPixel, endPixel);
  let along = select(vec2<f32>(1.0, 0.0), (endPixel - startPixel) / segmentPixels, segmentPixels > 0.0001);
  let across = vec2<f32>(-along.y, along.x);
  let halfWidth = lineWidth * 0.5;
  let railOffset = select(0.0, (lineWidth + params.dashPattern.y) * 0.5, lineStyle > 2.5);
  let endMargin = halfWidth + 1.0;
  let sideMargin = halfWidth + railOffset + 1.0;
  let atEnd = vertexIndex == 1u || vertexIndex == 4u || vertexIndex == 5u;
  let upper = vertexIndex == 2u || vertexIndex == 3u || vertexIndex == 5u;
  let lengthwise = select(-endMargin, segmentPixels + endMargin, atEnd);
  let sideways = select(-sideMargin, sideMargin, upper);
  let anchor = select(startClip, endClip, atEnd);
  let pixel = select(startPixel, endPixel, atEnd) + along * select(-endMargin, endMargin, atEnd) + across * sideways;
  // Map OpenGL clip z [-w, w] to WebGPU clip z [0, w] so clipping and fragment clipPosition.z match WebGL2 gl_FragCoord.z.
  output.clipPosition = vec4<f32>(pixel / (resolution * 0.5) * anchor.w, 0.5 * (anchor.z + anchor.w), anchor.w);
  output.localPixel = vec2<f32>(lengthwise, sideways);
  output.segmentLength = segmentPixels;
  output.segmentOffset = startOffset;
  return output;
}

fn glMod(x: f32, y: f32) -> f32 {
  return x - y * floor(x / y);
}

fn rawDepthAt(coord: vec2<i32>) -> f32 {
${depthReadWgsl(multisampled, reversedDepth)}
}

fn eyeDepth(depth: f32) -> f32 {
  let ndc = depth * 2.0 - 1.0;
  let proj = params.projectionDepthAndTest.xyz;
  return select(proj.y / (ndc + proj.x), -(ndc - proj.y) / proj.x, proj.z > 0.5);
}

@fragment
fn fragmentMain(input: PolylineVertexOutput) -> @location(0) vec4<f32> {
  let lineWidth = params.resolutionAndWidthStyle.z;
  let lineStyle = params.resolutionAndWidthStyle.w;
  let halfWidth = lineWidth * 0.5;
  let endDistance = input.localPixel.x - clamp(input.localPixel.x, 0.0, input.segmentLength);
  var alpha = 0.0;
  if (lineStyle < 0.5) {
    let distanceToSegment = length(vec2<f32>(endDistance, input.localPixel.y));
    alpha = clamp(halfWidth - distanceToSegment + 0.5, 0.0, 1.0);
  } else if (lineStyle > 2.5) {
    let railOffset = (lineWidth + params.dashPattern.y) * 0.5;
    let distanceToSegment = length(vec2<f32>(endDistance, abs(input.localPixel.y) - railOffset));
    alpha = clamp(halfWidth - distanceToSegment + 0.5, 0.0, 1.0);
  } else if (lineStyle < 1.5) {
    let dashLength = params.dashPattern.x;
    let period = dashLength + params.dashPattern.y;
    let fromDashCenter = glMod(input.segmentOffset + input.localPixel.x + params.dashPattern.z - dashLength * 0.5 + period * 0.5, period) - period * 0.5;
    let dashAlpha = clamp(dashLength * 0.5 - abs(fromDashCenter) + 0.5, 0.0, 1.0);
    let endAlpha = clamp(halfWidth - length(vec2<f32>(endDistance, input.localPixel.y)) + 0.5, 0.0, 1.0);
    alpha = min(endAlpha, dashAlpha);
  } else {
    let period = lineWidth + params.dashPattern.y;
    let fromDotCenter = glMod(input.segmentOffset + input.localPixel.x + params.dashPattern.z + period * 0.5, period) - period * 0.5;
    let dotAlpha = clamp(halfWidth - length(vec2<f32>(fromDotCenter, input.localPixel.y)) + 0.5, 0.0, 1.0);
    let endAlpha = clamp(halfWidth - length(vec2<f32>(endDistance, input.localPixel.y)) + 0.5, 0.0, 1.0);
    alpha = min(endAlpha, dotAlpha);
  }
  if (alpha <= 0.0) {
    discard;
  }
  if (params.projectionDepthAndTest.w > 0.5) {
    let size = vec2<i32>(params.resolutionAndWidthStyle.xy);
    let coord = clamp(vec2<i32>(input.clipPosition.xy), vec2<i32>(0), size - vec2<i32>(1));
    let sceneDistance = eyeDepth(rawDepthAt(coord));
    if (eyeDepth(input.clipPosition.z) > sceneDistance * 1.005 + 0.002) {
      discard;
    }
  }
  return vec4<f32>(params.lineColor.rgb * alpha, alpha);
}`;
}

function activeLinesOf(renderer, frame) {
  if (!frame?.lines || frame.pass !== undefined || frame.reflectionTarget || renderer.benchmark) return null;
  const lines = frame.lines;
  const hasOutlines = drawsOutlines(lines);
  const hasPolylines = lines.polylines?.length > 0;
  return hasOutlines || hasPolylines ? lines : null;
}

/** Installs line art (outlines, bevel collapse, hatching, per-node overrides, polylines and toon default) on WebGPU. */
export function installWebGpuLineArt(renderer) {
  if (renderer.lineArt) return renderer;
  if (!renderer.passSupport) throw new Error('Line art needs installRenderPasses(renderer) from crucible/addons/render-passes first.');
  const device = renderer.device;
  const stageFlags = gpuShaderStageFlags();
  const bufferUsage = gpuBufferUsageFlags();
  const textureUsage = gpuTextureUsageFlags();

  const outlineUniformBuffer = device.createBuffer({
    label: 'glaze-webgpu-line-art-outline-uniforms',
    size: OUTLINE_UNIFORM_FLOATS * 4,
    usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
  });
  const outlineFloats = new Float32Array(OUTLINE_UNIFORM_FLOATS);
  const outlineLayouts = new Map();
  const outlinePipelines = new Map();
  const polylineLayouts = new Map();
  const polylinePipelines = new Map();

  let partTexture = null;
  let partView = null;
  let normalTexture = null;
  let normalView = null;
  let guideSize = { width: 0, height: 0 };

  let nodeBuffer = device.createBuffer({
    label: 'glaze-webgpu-line-art-nodes',
    size: 16,
    usage: bufferUsage.STORAGE | bufferUsage.COPY_DST,
  });
  let nodeCapacity = 1;
  let cachedNodeState = null;

  let polylineUniformBuffer = null;
  let polylineUniformCapacity = 0;
  const segmentBuffers = new Map();
  let offsetBuffer = null;
  let offsetCapacity = 0;

  function ensureGuides(width, height, withNormal) {
    if (partTexture && guideSize.width === width && guideSize.height === height && (!withNormal || normalTexture)) return;
    if (guideSize.width !== width || guideSize.height !== height) {
      partTexture?.destroy?.();
      normalTexture?.destroy?.();
      partTexture = null;
      partView = null;
      normalTexture = null;
      normalView = null;
      guideSize = { width, height };
    }
    if (!partTexture) {
      partTexture = device.createTexture({
        label: 'glaze-webgpu-line-art-part-guide',
        size: [width, height, 1],
        format: 'rgba8unorm',
        usage: textureUsage.RENDER_ATTACHMENT | textureUsage.TEXTURE_BINDING,
      });
      partView = partTexture.createView();
    }
    if (withNormal && !normalTexture) {
      normalTexture = device.createTexture({
        label: 'glaze-webgpu-line-art-normal-guide',
        size: [width, height, 1],
        format: 'rgba8unorm',
        usage: textureUsage.RENDER_ATTACHMENT | textureUsage.TEXTURE_BINDING,
      });
      normalView = normalTexture.createView();
    }
  }

  function ensureNodeTable(rendererInUse, lines) {
    const hasNodes = Boolean(lines.nodes) && Object.keys(lines.nodes).length > 0;
    if (!hasNodes) {
      cachedNodeState = null;
      return 0;
    }
    const passes = ensureWebGpuPassSupport(rendererInUse);
    const groups = passes.objectNodes();
    const key = JSON.stringify([lines.color, lines.nodes, groups]);
    if (cachedNodeState?.key === key && cachedNodeState.batches === rendererInUse.batches) {
      return cachedNodeState.count;
    }
    const table = lineNodeTable(lines, groups);
    const count = Math.max(1, table.count);
    if (count > nodeCapacity) {
      nodeBuffer?.destroy?.();
      nodeCapacity = count;
      nodeBuffer = device.createBuffer({
        label: 'glaze-webgpu-line-art-nodes',
        size: alignBytes4(count * 16),
        usage: bufferUsage.STORAGE | bufferUsage.COPY_DST,
      });
    }
    device.queue.writeBuffer(nodeBuffer, 0, table.data.subarray(0, table.count * 4));
    cachedNodeState = { key, batches: rendererInUse.batches, count: table.count };
    return table.count;
  }

  function outlinePipelineFor(colorFormat, multisampled, reversedDepth) {
    const layoutKey = multisampled ? 'ms' : 'ss';
    let layout = outlineLayouts.get(layoutKey);
    if (!layout) {
      layout = device.createBindGroupLayout({
        label: `glaze-webgpu-line-art-outline-layout-${layoutKey}`,
        entries: [
          { binding: 0, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 1, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'depth', multisampled } },
          { binding: 2, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 3, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 4, visibility: stageFlags.FRAGMENT, buffer: { type: 'read-only-storage' } },
          { binding: 5, visibility: stageFlags.FRAGMENT, buffer: { type: 'uniform' } },
        ],
      });
      outlineLayouts.set(layoutKey, layout);
    }
    const key = `${colorFormat}:${layoutKey}:${reversedDepth ? 1 : 0}`;
    let pipeline = outlinePipelines.get(key);
    if (!pipeline) {
      const module = device.createShaderModule({
        label: `glaze-webgpu-line-art-outline-${key}`,
        code: createWebGpuOutlineShader({ multisampled, reversedDepth }),
      });
      pipeline = device.createRenderPipeline({
        label: `glaze-webgpu-line-art-outline-pipeline-${key}`,
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: 'vertexMain' },
        fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: colorFormat }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
      outlinePipelines.set(key, pipeline);
    }
    return { layout, pipeline };
  }

  function polylinePipelineFor(colorFormat, multisampled, reversedDepth) {
    const layoutKey = multisampled ? 'ms' : 'ss';
    let layout = polylineLayouts.get(layoutKey);
    if (!layout) {
      layout = device.createBindGroupLayout({
        label: `glaze-webgpu-line-art-polyline-layout-${layoutKey}`,
        entries: [
          { binding: 0, visibility: stageFlags.VERTEX | stageFlags.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: POLYLINE_UNIFORM_FLOATS * 4 } },
          { binding: 1, visibility: stageFlags.FRAGMENT, texture: { sampleType: 'depth', multisampled } },
        ],
      });
      polylineLayouts.set(layoutKey, layout);
    }
    const key = `${colorFormat}:${layoutKey}:${reversedDepth ? 1 : 0}`;
    let pipeline = polylinePipelines.get(key);
    if (!pipeline) {
      const module = device.createShaderModule({
        label: `glaze-webgpu-line-art-polyline-${key}`,
        code: createWebGpuPolylineShader({ multisampled, reversedDepth }),
      });
      pipeline = device.createRenderPipeline({
        label: `glaze-webgpu-line-art-polyline-pipeline-${key}`,
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: {
          module,
          entryPoint: 'vertexMain',
          buffers: [
            {
              arrayStride: 24,
              stepMode: 'instance',
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x3' },
                { shaderLocation: 1, offset: 12, format: 'float32x3' },
              ],
            },
            {
              arrayStride: 4,
              stepMode: 'instance',
              attributes: [{ shaderLocation: 2, offset: 0, format: 'float32' }],
            },
          ],
        },
        fragment: {
          module,
          entryPoint: 'fragmentMain',
          targets: [{
            format: colorFormat,
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            },
          }],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
      polylinePipelines.set(key, pipeline);
    }
    return { layout, pipeline };
  }

  function segmentBufferFor(polyline) {
    const key = JSON.stringify([polyline.points, polyline.closed]);
    let entry = segmentBuffers.get(key);
    if (!entry) {
      const segments = polylineSegments(polyline);
      const buffer = device.createBuffer({
        label: 'glaze-webgpu-line-art-segments',
        size: alignBytes4(segments.byteLength),
        usage: bufferUsage.VERTEX | bufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(buffer, 0, segments);
      entry = { buffer, count: segments.length / 6 };
      segmentBuffers.set(key, entry);
    }
    return { key, ...entry };
  }

  function releaseSegmentBuffers(keep = new Set()) {
    for (const [key, entry] of segmentBuffers) {
      if (keep.has(key)) continue;
      entry.buffer?.destroy?.();
      segmentBuffers.delete(key);
    }
  }

  function ensurePolylineUniformBuffer(count) {
    if (polylineUniformBuffer && count <= polylineUniformCapacity) return polylineUniformBuffer;
    polylineUniformBuffer?.destroy?.();
    polylineUniformCapacity = Math.max(1, count);
    polylineUniformBuffer = device.createBuffer({
      label: 'glaze-webgpu-line-art-polyline-uniforms',
      size: polylineUniformCapacity * POLYLINE_UNIFORM_STRIDE,
      usage: bufferUsage.UNIFORM | bufferUsage.COPY_DST,
    });
    return polylineUniformBuffer;
  }

  function ensureOffsetBuffer(totalFloats) {
    const needed = Math.max(4, totalFloats);
    if (offsetBuffer && needed <= offsetCapacity) return offsetBuffer;
    offsetBuffer?.destroy?.();
    offsetCapacity = needed;
    offsetBuffer = device.createBuffer({
      label: 'glaze-webgpu-line-art-polyline-offsets',
      size: alignBytes4(needed * 4),
      usage: bufferUsage.VERTEX | bufferUsage.COPY_DST,
    });
    return offsetBuffer;
  }

  function projectionDepthOf(rendererInUse) {
    const projection = rendererInUse.projection;
    return [projection[10], projection[14], projection[15] === 1 ? 1 : 0];
  }

  function recordPolylines(rendererInUse, encoder, targetView, polylines, width, height, colorFormat) {
    const multisampled = rendererInUse.samples > 1;
    const { layout, pipeline } = polylinePipelineFor(colorFormat, multisampled, rendererInUse.reversedDepth);
    const uniformBuf = ensurePolylineUniformBuffer(polylines.length);
    const projDepth = projectionDepthOf(rendererInUse);
    const used = new Set();
    const prepared = [];
    let totalSegments = 0;

    for (const polyline of polylines) {
      const entry = segmentBufferFor(polyline);
      used.add(entry.key);
      const style = polyline.style ?? 'solid';
      const offsets = (style === 'dashed' || style === 'dotted')
        ? polylineSegmentOffsets(polyline, rendererInUse.viewProjection, width, height)
        : new Float32Array(entry.count);
      prepared.push({ polyline, entry, style, offsets, offsetStart: totalSegments });
      totalSegments += entry.count;
    }
    releaseSegmentBuffers(used);

    const packedOffsets = new Float32Array(Math.max(1, totalSegments));
    const uniformStaging = new ArrayBuffer(polylines.length * POLYLINE_UNIFORM_STRIDE);
    for (let index = 0; index < prepared.length; index++) {
      const { polyline, style, offsets, offsetStart } = prepared[index];
      packedOffsets.set(offsets, offsetStart);
      const floats = new Float32Array(uniformStaging, index * POLYLINE_UNIFORM_STRIDE, POLYLINE_UNIFORM_FLOATS);
      floats.set(rendererInUse.viewProjection, 0);
      floats[16] = width;
      floats[17] = height;
      floats[18] = polyline.width;
      floats[19] = POLYLINE_STYLE_CODE[style];
      floats[20] = projDepth[0];
      floats[21] = projDepth[1];
      floats[22] = projDepth[2];
      floats[23] = polyline.depthTest ? 1 : 0;
      floats[24] = polyline.color[0];
      floats[25] = polyline.color[1];
      floats[26] = polyline.color[2];
      floats[27] = 1;
      floats[28] = polyline.dashLength ?? 0;
      floats[29] = polyline.gapLength ?? 0;
      floats[30] = polyline.dashOffset ?? 0;
    }
    device.queue.writeBuffer(uniformBuf, 0, uniformStaging);
    const offsetsGpu = ensureOffsetBuffer(packedOffsets.length);
    device.queue.writeBuffer(offsetsGpu, 0, packedOffsets);

    const bindGroup = device.createBindGroup({
      label: 'glaze-webgpu-line-art-polyline-bg',
      layout,
      entries: [
        { binding: 0, resource: { buffer: uniformBuf, offset: 0, size: POLYLINE_UNIFORM_FLOATS * 4 } },
        { binding: 1, resource: rendererInUse.msaaDepthView },
      ],
    });
    const pass = encoder.beginRenderPass({
      label: 'glaze-webgpu-line-art-polylines',
      colorAttachments: [{ view: targetView, loadOp: 'load', storeOp: 'store' }],
    });
    pass.setPipeline(pipeline);
    for (let index = 0; index < prepared.length; index++) {
      const { entry, offsetStart } = prepared[index];
      pass.setBindGroup(0, bindGroup, [index * POLYLINE_UNIFORM_STRIDE]);
      pass.setVertexBuffer(0, entry.buffer);
      pass.setVertexBuffer(1, offsetsGpu, offsetStart * 4);
      pass.draw(6, entry.count);
    }
    pass.end();
    return prepared.length;
  }

  const stage = {
    name: 'Line art',
    isActive(rendererInUse, frame) {
      return activeLinesOf(rendererInUse, frame) !== null;
    },
    needsDepth(rendererInUse, frame) {
      return activeLinesOf(rendererInUse, frame) !== null;
    },
    record(rendererInUse, { encoder, sourceTexture, sourceView, targetTexture, targetView, width, height, colorFormat, frame, environment, pixelsPerUnit }) {
      const lines = activeLinesOf(rendererInUse, frame);
      if (!lines) return { applied: false, drawCalls: 0 };
      const outlines = drawsOutlines(lines);
      const polylines = lines.polylines?.length > 0;
      let drawCalls = 0;

      if (outlines) {
        const passes = ensureWebGpuPassSupport(rendererInUse);
        const withNormal = needsNormalGuide(lines);
        ensureGuides(width, height, withNormal);
        if (withNormal) {
          drawCalls += passes.recordDraws(
            encoder, WEBGPU_RENDER_PASS_MODES.normal, 'normal',
            { ...frame, pass: 'normal' }, environment, pixelsPerUnit,
            { colorView: normalView, preserveLastObjectId: true },
          ).drawCalls;
        }
        drawCalls += passes.recordDraws(
          encoder, WEBGPU_RENDER_PASS_MODES.objectId, 'objectId',
          { ...frame, pass: 'objectId' }, environment, pixelsPerUnit,
          { colorView: partView, preserveLastObjectId: true },
        ).drawCalls;

        const projDepth = projectionDepthOf(rendererInUse);
        const nodeCount = ensureNodeTable(rendererInUse, lines);
        const { view } = rendererInUse;
        const hatch = lines.hatch;
        const radians = hatch ? hatch.angle * Math.PI / 180 : 0;

        outlineFloats.fill(0);
        outlineFloats[0] = projDepth[0];
        outlineFloats[1] = projDepth[1];
        outlineFloats[2] = projDepth[2];
        outlineFloats[3] = lines.width / 2;
        outlineFloats[4] = lines.color[0];
        outlineFloats[5] = lines.color[1];
        outlineFloats[6] = lines.color[2];
        outlineFloats[7] = lines.boundaries ? 1 : 0;
        outlineFloats[8] = lines.creaseAngle > 0 ? Math.cos(lines.creaseAngle * Math.PI / 180) : -2;
        outlineFloats[9] = lines.depthJump;
        outlineFloats[10] = nodeCount;
        outlineFloats[11] = lines.colorMode === 'darken' ? lines.darkenFactor : -1;
        outlineFloats[12] = lines.silhouetteSide === 'front' ? 1 : 0;
        outlineFloats[13] = lines.convexHighlight;
        outlineFloats[16] = view[0];
        outlineFloats[17] = view[4];
        outlineFloats[18] = view[8];
        outlineFloats[20] = view[1];
        outlineFloats[21] = view[5];
        outlineFloats[22] = view[9];
        if (hatch) {
          outlineFloats[24] = 100 / hatch.density;
          outlineFloats[25] = hatch.width / 2;
          outlineFloats[26] = hatch.threshold;
          outlineFloats[28] = Math.cos(radians);
          outlineFloats[29] = Math.sin(radians);
          outlineFloats[30] = hatch.cross ? 1 : 0;
        } else {
          outlineFloats[28] = 1;
        }
        device.queue.writeBuffer(outlineUniformBuffer, 0, outlineFloats);

        const multisampled = rendererInUse.samples > 1;
        const { layout, pipeline } = outlinePipelineFor(colorFormat, multisampled, rendererInUse.reversedDepth);
        const bindGroup = device.createBindGroup({
          label: 'glaze-webgpu-line-art-outline-bg',
          layout,
          entries: [
            { binding: 0, resource: sourceView },
            { binding: 1, resource: rendererInUse.msaaDepthView },
            { binding: 2, resource: partView },
            { binding: 3, resource: withNormal ? normalView : partView },
            { binding: 4, resource: { buffer: nodeBuffer } },
            { binding: 5, resource: { buffer: outlineUniformBuffer } },
          ],
        });
        const pass = encoder.beginRenderPass({
          label: 'glaze-webgpu-line-art-outlines',
          colorAttachments: [{ view: targetView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
        });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.draw(3);
        pass.end();
        drawCalls += 1;
      } else {
        encoder.copyTextureToTexture({ texture: sourceTexture }, { texture: targetTexture }, [width, height, 1]);
      }

      if (polylines) {
        drawCalls += recordPolylines(rendererInUse, encoder, targetView, lines.polylines, width, height, colorFormat);
      }
      return { applied: true, drawCalls };
    },
    releaseTargets() {
      partTexture?.destroy?.();
      normalTexture?.destroy?.();
      partTexture = null;
      partView = null;
      normalTexture = null;
      normalView = null;
      guideSize = { width: 0, height: 0 };
      cachedNodeState = null;
    },
    dispose() {
      stage.releaseTargets();
      releaseSegmentBuffers();
      outlineUniformBuffer?.destroy?.();
      nodeBuffer?.destroy?.();
      polylineUniformBuffer?.destroy?.();
      offsetBuffer?.destroy?.();
      polylineUniformBuffer = null;
      offsetBuffer = null;
      polylineUniformCapacity = 0;
      offsetCapacity = 0;
    },
  };

  renderer.postStages ??= [];
  renderer.postStages.push(stage);

  const drawFrame = renderer.render.bind(renderer);
  renderer.render = (frame, postTarget = null) => {
    const lines = frame?.lines && frame.pass === undefined && !frame.reflectionTarget && !renderer.benchmark ? frame.lines : null;
    renderer.toonDefault = lines?.toon ?? 0;
    try {
      return drawFrame(frame, postTarget);
    } finally {
      renderer.toonDefault = 0;
    }
  };
  renderer.lineArt = { resolve: resolveLineArt };
  return renderer;
}
