import { describeKind, partsOf, vectorValue, scalarValue } from './expression.js';
import { eulerMatrix } from './field-rotation.js';
import { registerFieldOperator } from './mesh-fields.js';

// The matrix value of the field language: a 4x4 matrix, row major, with the move in the last column (cells 3, 7, 11).
// Angles are radians and an Euler triple is X then Y then Z, as in field-rotation.js. A matrix is a value inside one
// expression: it cannot be stored, so an expression ends in a number or a vector (apply, translationOf, ...).
//
//   { "compose": [move, euler, size] }       move * rotate * scale; every operand is optional
//   { "matmul": [a, b] }                     a times b (2 to 8 matrices fold left to right)
//   { "invert": [m] }                        the inverse; a singular matrix gives the identity
//   { "transpose": [m] }  { "determinant": [m] }
//   { "apply": [m, point] }                  point with w = 1; { "applyDirection": [m, vector] } has w = 0
//   { "project": [m, point] }                point with w = 1, then divided by w (a w of 0 gives the zero vector)
//   { "translationOf": [m] }  { "eulerOf": [m] }  { "scaleOf": [m] }

const CELLS = 16;
const IDENTITY = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const SINGULAR_FRACTION = 1e-12;
const GIMBAL_LIMIT = 1 - 1e-9;

export const matrixValue = cells => ({ kind: 'matrix', cells });

function fieldError(message) {
  return new TypeError(`Field expression: ${message}`);
}

function matrixOperand(value, operator, operand) {
  if (value.kind !== 'matrix') throw fieldError(`${operator} ${operand} needs a matrix, not ${describeKind(value)}; make one with compose.`);
  return value.cells;
}

function vectorOperand(value, operator, operand, example) {
  if (value.kind !== 'vector') throw fieldError(`${operator} ${operand} needs a vector, such as ${example}.`);
  return value.parts;
}

export function readCells(cells, index) {
  const values = new Array(CELLS);
  for (let cell = 0; cell < CELLS; cell++) values[cell] = cells[cell](index);
  return values;
}

/** Evaluators for each of `width` cells of a result that is computed once per element. */
export function sharedCells(width, compute) {
  let cachedIndex = -1;
  let cachedResult = null;
  return Array.from({ length: width }, (unused, cell) => index => {
    if (index !== cachedIndex) {
      cachedResult = compute(index);
      cachedIndex = index;
    }
    return cachedResult[cell];
  });
}

function multiply(left, right) {
  const product = new Array(CELLS).fill(0);
  for (let row = 0; row < 4; row++) {
    for (let column = 0; column < 4; column++) {
      for (let inner = 0; inner < 4; inner++) product[row * 4 + column] += left[row * 4 + inner] * right[inner * 4 + column];
    }
  }
  return product;
}

function transposed(matrix) {
  return matrix.map((unused, cell) => matrix[(cell % 4) * 4 + Math.floor(cell / 4)]);
}

// Gauss-Jordan with partial pivoting. `pivotFloor` is the size below which a pivot counts as zero.
function eliminate(matrix, pivotFloor) {
  const work = [...matrix];
  const inverse = [...IDENTITY];
  let determinant = 1;
  for (let column = 0; column < 4; column++) {
    let pivotRow = column;
    for (let row = column + 1; row < 4; row++) {
      if (Math.abs(work[row * 4 + column]) > Math.abs(work[pivotRow * 4 + column])) pivotRow = row;
    }
    const pivot = work[pivotRow * 4 + column];
    if (Math.abs(pivot) <= pivotFloor) return { determinant: pivot === 0 ? 0 : determinant * pivot, inverse: null };
    if (pivotRow !== column) {
      for (let entry = 0; entry < 4; entry++) {
        [work[pivotRow * 4 + entry], work[column * 4 + entry]] = [work[column * 4 + entry], work[pivotRow * 4 + entry]];
        [inverse[pivotRow * 4 + entry], inverse[column * 4 + entry]] = [inverse[column * 4 + entry], inverse[pivotRow * 4 + entry]];
      }
      determinant = -determinant;
    }
    determinant *= pivot;
    for (let entry = 0; entry < 4; entry++) {
      work[column * 4 + entry] /= pivot;
      inverse[column * 4 + entry] /= pivot;
    }
    for (let row = 0; row < 4; row++) {
      if (row === column) continue;
      const factor = work[row * 4 + column];
      for (let entry = 0; entry < 4; entry++) {
        work[row * 4 + entry] -= factor * work[column * 4 + entry];
        inverse[row * 4 + entry] -= factor * inverse[column * 4 + entry];
      }
    }
  }
  return { determinant, inverse };
}

function inverseOrIdentity(matrix) {
  const largest = Math.max(...matrix.map(Math.abs));
  return eliminate(matrix, largest * SINGULAR_FRACTION).inverse ?? [...IDENTITY];
}

function determinantOf(matrix) {
  return eliminate(matrix, 0).determinant;
}

function composed(move, euler, size) {
  const rotation = euler ? eulerMatrix(euler) : [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const scale = size ?? [1, 1, 1];
  const matrix = [...IDENTITY];
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) matrix[row * 4 + column] = rotation[row * 3 + column] * scale[column];
    matrix[row * 4 + 3] = move ? move[row] : 0;
  }
  return matrix;
}

function transformPoint(matrix, vector, weight) {
  const row = rowIndex => matrix[rowIndex * 4] * vector[0] + matrix[rowIndex * 4 + 1] * vector[1] + matrix[rowIndex * 4 + 2] * vector[2] + matrix[rowIndex * 4 + 3] * weight;
  return [row(0), row(1), row(2), row(3)];
}

function scaleOfMatrix(matrix) {
  return [0, 1, 2].map(column => Math.hypot(matrix[column], matrix[4 + column], matrix[8 + column]));
}

function eulerOfMatrix(matrix) {
  const scale = scaleOfMatrix(matrix);
  const entry = (row, column) => (scale[column] === 0 ? 0 : matrix[row * 4 + column] / scale[column]);
  if (Math.abs(entry(2, 0)) >= GIMBAL_LIMIT) {
    return [Math.atan2(-entry(1, 2), entry(1, 1)), Math.asin(Math.max(-1, Math.min(1, -entry(2, 0)))), 0];
  }
  return [Math.atan2(entry(2, 1), entry(2, 2)), Math.asin(-entry(2, 0)), Math.atan2(entry(1, 0), entry(0, 0))];
}

function vectorFrom(width, compute) {
  const [partX, partY, partZ] = sharedCells(width, compute);
  return vectorValue(partX, partY, partZ);
}

function readTriple(parts, index) {
  return [parts[0](index), parts[1](index), parts[2](index)];
}

function buildCompose([move, euler, size]) {
  const moveParts = move === undefined ? null : partsOf(move);
  const eulerParts = euler === undefined ? null : vectorOperand(euler, 'compose', 'euler', '[0, 0, 1.57]');
  const sizeParts = size === undefined ? null : partsOf(size);
  return matrixValue(sharedCells(CELLS, index => composed(
    moveParts && readTriple(moveParts, index),
    eulerParts && readTriple(eulerParts, index),
    sizeParts && readTriple(sizeParts, index),
  )));
}

function buildMatmul(operands) {
  const factors = operands.map((operand, position) => matrixOperand(operand, 'matmul', `operand ${position + 1}`));
  return matrixValue(sharedCells(CELLS, index => factors.map(cells => readCells(cells, index)).reduce(multiply)));
}

function buildInvert([operand]) {
  const cells = matrixOperand(operand, 'invert', 'operand');
  return matrixValue(sharedCells(CELLS, index => inverseOrIdentity(readCells(cells, index))));
}

function buildTranspose([operand]) {
  const cells = matrixOperand(operand, 'transpose', 'operand');
  return matrixValue(sharedCells(CELLS, index => transposed(readCells(cells, index))));
}

function buildDeterminant([operand]) {
  const cells = matrixOperand(operand, 'determinant', 'operand');
  return scalarValue(index => determinantOf(readCells(cells, index)));
}

function pointOperator(name, weight, divideByW) {
  return ([matrix, point]) => {
    const cells = matrixOperand(matrix, name, 'matrix');
    const parts = partsOf(point);
    return vectorFrom(3, index => {
      const [x, y, z, w] = transformPoint(readCells(cells, index), readTriple(parts, index), weight);
      if (!divideByW) return [x, y, z];
      return w === 0 ? [0, 0, 0] : [x / w, y / w, z / w];
    });
  };
}

function decomposeOperator(name, decompose) {
  return ([matrix]) => {
    const cells = matrixOperand(matrix, name, 'operand');
    return vectorFrom(3, index => decompose(readCells(cells, index)));
  };
}

export const MATRIX_OPERATORS = Object.freeze({
  compose: { min: 1, max: 3, build: buildCompose },
  matmul: { min: 2, max: 8, build: buildMatmul },
  invert: { min: 1, max: 1, build: buildInvert },
  transpose: { min: 1, max: 1, build: buildTranspose },
  determinant: { min: 1, max: 1, build: buildDeterminant },
  apply: { min: 2, max: 2, build: pointOperator('apply', 1, false) },
  applyDirection: { min: 2, max: 2, build: pointOperator('applyDirection', 0, false) },
  project: { min: 2, max: 2, build: pointOperator('project', 1, true) },
  translationOf: { min: 1, max: 1, build: decomposeOperator('translationOf', matrix => [matrix[3], matrix[7], matrix[11]]) },
  eulerOf: { min: 1, max: 1, build: decomposeOperator('eulerOf', eulerOfMatrix) },
  scaleOf: { min: 1, max: 1, build: decomposeOperator('scaleOf', scaleOfMatrix) },
});

for (const [name, operator] of Object.entries(MATRIX_OPERATORS)) registerFieldOperator(name, operator);
