import { compileNode, isBoundedNumber, scalarValue } from './expression.js';
import { registerFieldSource } from './mesh-fields.js';
import {
  CELL_METRICS,
  CELL_OUTPUTS,
  FRACTAL_KINDS,
  MAX_GABOR_IMPULSES,
  MAX_MAGIC_DEPTH,
  MAX_TEXTURE_OCTAVES,
  cellularSearch,
  cellsValue,
  fractalValue,
  gaborValue,
  magicValue,
  readProceduralTextureOptions,
  valueNoise4,
} from './procedural-textures.js';

export {
  CELL_METRICS,
  CELL_OUTPUTS,
  FRACTAL_KINDS,
  MAX_GABOR_IMPULSES,
  MAX_MAGIC_DEPTH,
  MAX_TEXTURE_OCTAVES,
  cellularSearch,
  valueNoise4,
};

// The `texture` input of a field expression: procedural patterns that are pure functions of a position (and a seed),
// for displace, scatter and attribute edits. Pure evaluation math lives in src/procedural-textures.js.

function textureError(message) {
  return new TypeError(`Field expression: ${message}`);
}

function compileWCoordinate(settings, state, depth) {
  const raw = settings.w ?? 0;
  if (typeof raw === 'number') {
    if (!isBoundedNumber(raw)) throw textureError(`texture w must be a finite number or a number expression, got ${JSON.stringify(raw)?.slice(0, 24)}; pass e.g. 0.`);
    return { evaluate: () => raw, active: raw !== 0 };
  }
  const compiled = compileNode(raw, state, depth + 1);
  if (compiled.kind !== 'scalar') throw textureError('texture w needs a number or a number expression, not a vector.');
  return { evaluate: compiled.evaluate, active: true };
}

function textureEvaluator(parsed, w) {
  const { seed } = parsed;
  if (parsed.type === 'fractal') {
    const { kind, shape } = parsed;
    return {
      weight: 2 + shape.octaves * (w.active ? 2 : 1) + (shape.distortion > 0 ? 3 : 0),
      at: (x, y, z, index) => fractalValue(kind, x, y, z, w.evaluate(index), seed, shape),
    };
  }
  if (parsed.type === 'cells') {
    const options = { ...parsed.options, fourD: w.active };
    return {
      weight: w.active ? 24 : 8,
      at: (x, y, z, index) => cellsValue(parsed.output, cellularSearch([x, y, z], w.evaluate(index), seed, options)),
    };
  }
  if (parsed.type === 'magic') {
    return {
      weight: 2 + parsed.depth,
      at: (x, y, z) => magicValue(x, y, z, seed, parsed.depth, parsed.distortion),
    };
  }
  return {
    weight: 12,
    at: (x, y, z) => gaborValue(x, y, z, seed, parsed.options),
  };
}

function compileTexture(node, state, depth, positionInput) {
  const settings = node.texture;
  const parsed = readProceduralTextureOptions(settings, textureError);
  const at = settings.at === undefined ? positionInput() : compileNode(settings.at, state, depth + 1);
  if (at.kind !== 'vector') throw textureError('texture "at" needs a vector.');
  const w = compileWCoordinate(settings, state, depth);
  const { weight, at: evaluate } = textureEvaluator(parsed, w);
  state.nodeCount += weight - 1;
  const [partX, partY, partZ] = at.parts;
  const { scale } = parsed;
  return scalarValue(index => evaluate(partX(index) * scale, partY(index) * scale, partZ(index) * scale, index));
}

registerFieldSource('texture', compileTexture);
