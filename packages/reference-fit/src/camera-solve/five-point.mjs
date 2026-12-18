// Follows OpenCV (modules/calib3d/src/five-point.cpp), Apache License 2.0. See THIRD_PARTY_NOTICES.md.
// Five-point relative pose (Stewenius, Engels and Nister 2006): the essential matrices consistent with five
// correspondences in normalized image coordinates, from the eigenvectors of a 10 x 10 action matrix.
import { characteristicPolynomial, realRoots, smallestRightVectors, solveLinear } from "./linalg.mjs";

export const MONOMIALS = [
  [3, 0, 0], [0, 3, 0], [0, 0, 3], [2, 1, 0], [2, 0, 1], [1, 2, 0], [0, 2, 1], [1, 0, 2], [0, 1, 2], [1, 1, 1],
  [2, 0, 0], [0, 2, 0], [0, 0, 2], [1, 1, 0], [1, 0, 1], [0, 1, 1], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0],
];
const MONOMIAL_INDEX = new Map(MONOMIALS.map(([x, y, z], index) => [x * 16 + y * 4 + z, index]));
const CUBIC_COUNT = 10;

function polynomialProduct(first, second) {
  const result = new Float64Array(20);
  for (let i = 0; i < 20; i++) {
    if (first[i] === 0) {
      continue;
    }
    for (let j = 0; j < 20; j++) {
      if (second[j] === 0) {
        continue;
      }
      const [ax, ay, az] = MONOMIALS[i];
      const [bx, by, bz] = MONOMIALS[j];
      const index = MONOMIAL_INDEX.get((ax + bx) * 16 + (ay + by) * 4 + (az + bz));
      if (index === undefined) {
        throw new Error("five-point: polynomial degree above 3");
      }
      result[index] += first[i] * second[j];
    }
  }
  return result;
}

function polynomialSum(...terms) {
  const result = new Float64Array(20);
  for (const [scale, polynomial] of terms) {
    for (let i = 0; i < 20; i++) {
      result[i] += scale * polynomial[i];
    }
  }
  return result;
}

export function constraintRows(basis) {
  // E(x, y, z) = x X + y Y + z Z + W, each entry a degree-one polynomial.
  const entries = [];
  for (let entry = 0; entry < 9; entry++) {
    const polynomial = new Float64Array(20);
    polynomial[MONOMIAL_INDEX.get(16)] = basis[0][entry];
    polynomial[MONOMIAL_INDEX.get(4)] = basis[1][entry];
    polynomial[MONOMIAL_INDEX.get(1)] = basis[2][entry];
    polynomial[MONOMIAL_INDEX.get(0)] = basis[3][entry];
    entries.push(polynomial);
  }
  const at = (row, column) => entries[row * 3 + column];
  const gram = [];
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) {
      gram.push(polynomialSum([1, polynomialProduct(at(row, 0), at(column, 0))], [1, polynomialProduct(at(row, 1), at(column, 1))], [1, polynomialProduct(at(row, 2), at(column, 2))]));
    }
  }
  const trace = polynomialSum([1, gram[0]], [1, gram[4]], [1, gram[8]]);
  const rows = [];
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) {
      rows.push(polynomialSum(
        [2, polynomialProduct(gram[row * 3], at(0, column))],
        [2, polynomialProduct(gram[row * 3 + 1], at(1, column))],
        [2, polynomialProduct(gram[row * 3 + 2], at(2, column))],
        [-1, polynomialProduct(trace, at(row, column))],
      ));
    }
  }
  const minor = (topLeft, topRight, bottomLeft, bottomRight) => polynomialSum([1, polynomialProduct(topLeft, bottomRight)], [-1, polynomialProduct(topRight, bottomLeft)]);
  rows.push(polynomialSum(
    [1, polynomialProduct(at(0, 0), minor(at(1, 1), at(1, 2), at(2, 1), at(2, 2)))],
    [-1, polynomialProduct(at(0, 1), minor(at(1, 0), at(1, 2), at(2, 0), at(2, 2)))],
    [1, polynomialProduct(at(0, 2), minor(at(1, 0), at(1, 1), at(2, 0), at(2, 1)))],
  ));
  return rows;
}

// Gauss-Jordan on the cubic columns. Returns G with cubic_k = -G[k] . basis, or null when degenerate.
export function reduceCubics(rows) {
  const matrix = rows.map((row) => Float64Array.from(row));
  for (let pivotColumn = 0; pivotColumn < CUBIC_COUNT; pivotColumn++) {
    let pivotRow = pivotColumn;
    for (let row = pivotColumn + 1; row < CUBIC_COUNT; row++) {
      if (Math.abs(matrix[row][pivotColumn]) > Math.abs(matrix[pivotRow][pivotColumn])) {
        pivotRow = row;
      }
    }
    if (Math.abs(matrix[pivotRow][pivotColumn]) < 1e-14) {
      return null;
    }
    [matrix[pivotRow], matrix[pivotColumn]] = [matrix[pivotColumn], matrix[pivotRow]];
    const pivot = matrix[pivotColumn][pivotColumn];
    for (let k = 0; k < 20; k++) {
      matrix[pivotColumn][k] /= pivot;
    }
    for (let row = 0; row < CUBIC_COUNT; row++) {
      if (row === pivotColumn || matrix[row][pivotColumn] === 0) {
        continue;
      }
      const factor = matrix[row][pivotColumn];
      for (let k = 0; k < 20; k++) {
        matrix[row][k] -= factor * matrix[pivotColumn][k];
      }
    }
  }
  return matrix.map((row) => row.subarray(CUBIC_COUNT));
}

export function actionMatrix(reduced) {
  // Basis b = [x2, y2, z2, xy, xz, yz, x, y, z, 1]; row i holds x * b_i in terms of b.
  const action = new Float64Array(100);
  const cubicOf = [0, 5, 7, 3, 4, 9];
  cubicOf.forEach((cubic, row) => {
    for (let k = 0; k < 10; k++) {
      action[row * 10 + k] = -reduced[cubic][k];
    }
  });
  const unitOf = [[6, 0], [7, 3], [8, 4], [9, 6]];
  for (const [row, target] of unitOf) {
    action[row * 10 + target] = 1;
  }
  return action;
}

function eigenvectorWithUnitLast(action, eigenvalue) {
  // Least squares for (A - lambda I) b = 0 with b[9] = 1.
  const normal = new Float64Array(81);
  const rightSide = new Float64Array(9);
  for (let row = 0; row < 10; row++) {
    const shifted = (column) => action[row * 10 + column] - (row === column ? eigenvalue : 0);
    for (let i = 0; i < 9; i++) {
      rightSide[i] -= shifted(i) * shifted(9);
      for (let j = 0; j < 9; j++) {
        normal[i * 9 + j] += shifted(i) * shifted(j);
      }
    }
  }
  return solveLinear(normal, rightSide, 9);
}

// points: [x1, y1, x2, y2] per correspondence, normalized coordinates, x2^T E x1 = 0. Returns up to 10 matrices.
export function fivePointEssentials(correspondences) {
  const design = new Float64Array(5 * 9);
  correspondences.forEach(([x1, y1, x2, y2], row) => {
    design.set([x2 * x1, x2 * y1, x2, y2 * x1, y2 * y1, y2, x1, y1, 1], row * 9);
  });
  const basis = smallestRightVectors(design, 5, 9, 4);
  const reduced = reduceCubics(constraintRows(basis));
  if (!reduced) {
    return [];
  }
  const action = actionMatrix(reduced);
  const solutions = [];
  for (const eigenvalue of realRoots(characteristicPolynomial(action, 10))) {
    const vector = eigenvectorWithUnitLast(action, eigenvalue);
    if (!vector) {
      continue;
    }
    const x = eigenvalue;
    const y = vector[7];
    const z = vector[8];
    const essential = new Float64Array(9);
    let length = 0;
    for (let entry = 0; entry < 9; entry++) {
      essential[entry] = x * basis[0][entry] + y * basis[1][entry] + z * basis[2][entry] + basis[3][entry];
      length += essential[entry] ** 2;
    }
    length = Math.sqrt(length);
    if (!(length > 0) || !Number.isFinite(length)) {
      continue;
    }
    solutions.push(essential.map((value) => value / length));
  }
  return solutions;
}
