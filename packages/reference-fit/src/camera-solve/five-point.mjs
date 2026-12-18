// house-lint-disable-file code/no-abbreviated-name -- numerical kernels keep the symbols of the papers they implement
// Five-point relative pose, the essential matrices consistent with five correspondences in normalised coordinates
// (x2^T E x1 = 0), by the action matrix method of Stewenius, Engels and Nister (ISPRS J. 2006) on the ten constraints
// of Nister (PAMI 2004): det(E) = 0 and 2 E E^T E - trace(E E^T) E = 0 over the four-dimensional null space of the
// epipolar constraints. Specialised for speed: monomial product tables fixed at load, no allocation per call, the null
// space and the eigenvectors by Gaussian elimination with full pivoting, the eigenvalues by Hessenberg QR.
import { hessenbergEigenvalues, reduceToHessenberg } from "./small-eigen.mjs";

// Monomials of degree three first (columns 0 to 9), then degree two, one and zero (10 to 19), in x, y, z.
const MONOMIALS = [
  [3, 0, 0], [0, 3, 0], [0, 0, 3], [2, 1, 0], [2, 0, 1], [1, 2, 0], [0, 2, 1], [1, 0, 2], [0, 1, 2], [1, 1, 1],
  [2, 0, 0], [0, 2, 0], [0, 0, 2], [1, 1, 0], [1, 0, 1], [0, 1, 1], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0],
];
const INDEX_OF = new Map(MONOMIALS.map(([x, y, z], index) => [x * 16 + y * 4 + z, index]));
// PRODUCT[(i - 10) * 4 + variable]: monomial i of degree <= 2 times the variable-th of x, y, z, 1.
const PRODUCT = new Int8Array(40);
for (let i = 10; i < 20; i++) {
  for (let variable = 0; variable < 4; variable++) {
    const [ax, ay, az] = MONOMIALS[i];
    const [bx, by, bz] = MONOMIALS[16 + variable];
    PRODUCT[(i - 10) * 4 + variable] = INDEX_OF.get((ax + bx) * 16 + (ay + by) * 4 + (az + bz));
  }
}
// LINEAR_PRODUCT[variable * 4 + n]: monomial index of the variable-th times the n-th of x, y, z, 1.
const LINEAR_PRODUCT = new Int8Array(16);
for (let variable = 0; variable < 4; variable++) {
  for (let n = 0; n < 4; n++) {
    LINEAR_PRODUCT[variable * 4 + n] = PRODUCT[(16 + variable - 10) * 4 + n];
  }
}
const SYMMETRIC_SLOT = [[0, 1, 2], [1, 3, 4], [2, 4, 5]];

const design = new Float64Array(45);
const basis = new Float64Array(36);
const pivotColumns = new Int32Array(5);
const freeColumns = new Int32Array(4);
const columnUsed = new Uint8Array(9);
const gram = [0, 1, 2, 3, 4, 5].map(() => new Float64Array(20));
const trace = new Float64Array(20);
const minors = [0, 1, 2, 3, 4, 5].map(() => new Float64Array(20));
const constraints = new Float64Array(200);
const action = new Float64Array(100);
const hessenberg = new Float64Array(100);
const eigenReal = new Float64Array(10);
const eigenImaginary = new Float64Array(10);
const shifted = new Float64Array(100);
const permutation = new Int32Array(10);
const eigenvector = new Float64Array(10);

// Null space of the five epipolar rows: reduced row echelon form with full pivoting, four vectors into basis.
function nullSpace() {
  columnUsed.fill(0);
  for (let pivot = 0; pivot < 5; pivot++) {
    let best = 0;
    let bestRow = pivot;
    let bestColumn = 0;
    for (let row = pivot; row < 5; row++) {
      for (let column = 0; column < 9; column++) {
        if (!columnUsed[column] && Math.abs(design[row * 9 + column]) > best) {
          best = Math.abs(design[row * 9 + column]);
          bestRow = row;
          bestColumn = column;
        }
      }
    }
    if (best < 1e-12) {
      return false;
    }
    if (bestRow !== pivot) {
      for (let column = 0; column < 9; column++) {
        const held = design[pivot * 9 + column];
        design[pivot * 9 + column] = design[bestRow * 9 + column];
        design[bestRow * 9 + column] = held;
      }
    }
    columnUsed[bestColumn] = 1;
    pivotColumns[pivot] = bestColumn;
    const inverse = 1 / design[pivot * 9 + bestColumn];
    for (let column = 0; column < 9; column++) {
      design[pivot * 9 + column] *= inverse;
    }
    for (let row = 0; row < 5; row++) {
      const factor = design[row * 9 + bestColumn];
      if (row !== pivot && factor !== 0) {
        for (let column = 0; column < 9; column++) {
          design[row * 9 + column] -= factor * design[pivot * 9 + column];
        }
      }
    }
  }
  let free = 0;
  for (let column = 0; column < 9; column++) {
    if (!columnUsed[column]) {
      freeColumns[free++] = column;
    }
  }
  basis.fill(0);
  for (let vector = 0; vector < 4; vector++) {
    const freeColumn = freeColumns[vector];
    basis[vector * 9 + freeColumn] = 1;
    for (let pivot = 0; pivot < 5; pivot++) {
      basis[vector * 9 + pivotColumns[pivot]] = -design[pivot * 9 + freeColumn];
    }
  }
  return true;
}

// E entry k as a polynomial in x, y, z, 1 has coefficients basis[variable * 9 + k], variable = 0 to 3.
const entry = (k, variable) => basis[variable * 9 + k];

function buildConstraints() {
  for (let slot = 0; slot < 6; slot++) {
    gram[slot].fill(0);
  }
  for (let row = 0; row < 3; row++) {
    for (let column = row; column < 3; column++) {
      const target = gram[SYMMETRIC_SLOT[row][column]];
      for (let k = 0; k < 3; k++) {
        for (let variable = 0; variable < 4; variable++) {
          const left = entry(row * 3 + k, variable);
          for (let n = 0; n < 4; n++) {
            target[LINEAR_PRODUCT[variable * 4 + n]] += left * entry(column * 3 + k, n);
          }
        }
      }
    }
  }
  for (let i = 10; i < 20; i++) {
    trace[i] = gram[0][i] + gram[3][i] + gram[5][i];
  }
  constraints.fill(0);
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) {
      const offset = (row * 3 + column) * 20;
      for (let k = 0; k < 3; k++) {
        const source = gram[SYMMETRIC_SLOT[row][k]];
        for (let i = 10; i < 20; i++) {
          const value = 2 * source[i];
          if (value !== 0) {
            for (let variable = 0; variable < 4; variable++) {
              constraints[offset + PRODUCT[(i - 10) * 4 + variable]] += value * entry(k * 3 + column, variable);
            }
          }
        }
      }
      for (let i = 10; i < 20; i++) {
        if (trace[i] !== 0) {
          for (let variable = 0; variable < 4; variable++) {
            constraints[offset + PRODUCT[(i - 10) * 4 + variable]] -= trace[i] * entry(row * 3 + column, variable);
          }
        }
      }
    }
  }
  // Minors of the determinant expansion along the first row, each a quadratic.
  const minorOf = (target, topLeft, topRight, bottomLeft, bottomRight) => {
    target.fill(0);
    for (let variable = 0; variable < 4; variable++) {
      for (let n = 0; n < 4; n++) {
        target[LINEAR_PRODUCT[variable * 4 + n]] += entry(topLeft, variable) * entry(bottomRight, n) - entry(topRight, variable) * entry(bottomLeft, n);
      }
    }
  };
  minorOf(minors[0], 4, 5, 7, 8);
  minorOf(minors[1], 3, 5, 6, 8);
  minorOf(minors[2], 3, 4, 6, 7);
  const offset = 9 * 20;
  const signs = [1, -1, 1];
  for (let column = 0; column < 3; column++) {
    for (let i = 10; i < 20; i++) {
      const value = signs[column] * minors[column][i];
      if (value !== 0) {
        for (let variable = 0; variable < 4; variable++) {
          constraints[offset + PRODUCT[(i - 10) * 4 + variable]] += value * entry(column, variable);
        }
      }
    }
  }
}

// Gauss-Jordan on the ten cubic columns, so cubic k = -constraints[k][10 + j] * b_j. False when degenerate.
function reduceCubics() {
  for (let pivot = 0; pivot < 10; pivot++) {
    let pivotRow = pivot;
    for (let row = pivot + 1; row < 10; row++) {
      if (Math.abs(constraints[row * 20 + pivot]) > Math.abs(constraints[pivotRow * 20 + pivot])) {
        pivotRow = row;
      }
    }
    if (Math.abs(constraints[pivotRow * 20 + pivot]) < 1e-14) {
      return false;
    }
    if (pivotRow !== pivot) {
      for (let column = 0; column < 20; column++) {
        const held = constraints[pivot * 20 + column];
        constraints[pivot * 20 + column] = constraints[pivotRow * 20 + column];
        constraints[pivotRow * 20 + column] = held;
      }
    }
    const inverse = 1 / constraints[pivot * 20 + pivot];
    for (let column = pivot; column < 20; column++) {
      constraints[pivot * 20 + column] *= inverse;
    }
    for (let row = 0; row < 10; row++) {
      const factor = constraints[row * 20 + pivot];
      if (row !== pivot && factor !== 0) {
        for (let column = pivot; column < 20; column++) {
          constraints[row * 20 + column] -= factor * constraints[pivot * 20 + column];
        }
      }
    }
  }
  return true;
}

// Multiplication by x on b = [x2, y2, z2, xy, xz, yz, x, y, z, 1].
function buildAction() {
  action.fill(0);
  const cubicOf = [0, 5, 7, 3, 4, 9];
  for (let row = 0; row < 6; row++) {
    for (let k = 0; k < 10; k++) {
      action[row * 10 + k] = -constraints[cubicOf[row] * 20 + 10 + k];
    }
  }
  action[6 * 10 + 0] = 1;
  action[7 * 10 + 3] = 1;
  action[8 * 10 + 4] = 1;
  action[9 * 10 + 6] = 1;
}

// Right eigenvector of the action matrix for one eigenvalue with the last entry one. The rows of x * b for x2, xy, xz
// and x give b0 = eigenvalue^2, b3 = eigenvalue b7, b4 = eigenvalue b8, b6 = eigenvalue, so five unknowns b1, b2, b5, b7, b8 remain in the other six rows:
// solved by elimination with full pivoting on the 6 x 6 augmented system. False when degenerate.
const reduced = new Float64Array(36);
const unknownOrder = new Int32Array(5);
const solved = new Float64Array(5);
const UNKNOWN_COLUMNS = [1, 2, 5, 7, 8];
function eigenvectorFor(eigenvalue) {
  for (let row = 0; row < 6; row++) {
    const at = (column) => action[row * 10 + column] - (row === column ? eigenvalue : 0);
    reduced[row * 6] = at(1);
    reduced[row * 6 + 1] = at(2);
    reduced[row * 6 + 2] = at(5);
    reduced[row * 6 + 3] = at(7) + eigenvalue * at(3);
    reduced[row * 6 + 4] = at(8) + eigenvalue * at(4);
    reduced[row * 6 + 5] = -(at(0) * eigenvalue * eigenvalue + at(6) * eigenvalue + at(9));
  }
  for (let index = 0; index < 5; index++) {
    unknownOrder[index] = index;
  }
  for (let pivot = 0; pivot < 5; pivot++) {
    let best = 0;
    let bestRow = pivot;
    let bestColumn = pivot;
    for (let row = pivot; row < 6; row++) {
      for (let column = pivot; column < 5; column++) {
        const magnitude = Math.abs(reduced[row * 6 + column]);
        if (magnitude > best) {
          best = magnitude;
          bestRow = row;
          bestColumn = column;
        }
      }
    }
    if (best < 1e-13) {
      return false;
    }
    if (bestRow !== pivot) {
      for (let column = 0; column < 6; column++) {
        const held = reduced[pivot * 6 + column];
        reduced[pivot * 6 + column] = reduced[bestRow * 6 + column];
        reduced[bestRow * 6 + column] = held;
      }
    }
    if (bestColumn !== pivot) {
      for (let row = 0; row < 6; row++) {
        const held = reduced[row * 6 + pivot];
        reduced[row * 6 + pivot] = reduced[row * 6 + bestColumn];
        reduced[row * 6 + bestColumn] = held;
      }
      const held = unknownOrder[pivot];
      unknownOrder[pivot] = unknownOrder[bestColumn];
      unknownOrder[bestColumn] = held;
    }
    const inverse = 1 / reduced[pivot * 6 + pivot];
    for (let row = pivot + 1; row < 6; row++) {
      const factor = reduced[row * 6 + pivot] * inverse;
      if (factor !== 0) {
        for (let column = pivot + 1; column < 6; column++) {
          reduced[row * 6 + column] -= factor * reduced[pivot * 6 + column];
        }
      }
    }
  }
  for (let row = 4; row >= 0; row--) {
    let sum = reduced[row * 6 + 5];
    for (let column = row + 1; column < 5; column++) {
      sum -= reduced[row * 6 + column] * solved[column];
    }
    solved[row] = sum / reduced[row * 6 + row];
  }
  eigenvector.fill(0);
  for (let index = 0; index < 5; index++) {
    eigenvector[UNKNOWN_COLUMNS[unknownOrder[index]]] = solved[index];
  }
  eigenvector[0] = eigenvalue * eigenvalue;
  eigenvector[3] = eigenvalue * eigenvector[7];
  eigenvector[4] = eigenvalue * eigenvector[8];
  eigenvector[6] = eigenvalue;
  eigenvector[9] = 1;
  return true;
}

// samples: x1, y1, x2, y2 of five correspondences (20 numbers). Writes each solution as nine numbers (row-major E,
// unit Frobenius norm) into out, up to ten, and returns how many.
export function fivePointFast(samples, out) {
  for (let row = 0; row < 5; row++) {
    const x1 = samples[row * 4];
    const y1 = samples[row * 4 + 1];
    const x2 = samples[row * 4 + 2];
    const y2 = samples[row * 4 + 3];
    const offset = row * 9;
    design[offset] = x2 * x1;
    design[offset + 1] = x2 * y1;
    design[offset + 2] = x2;
    design[offset + 3] = y2 * x1;
    design[offset + 4] = y2 * y1;
    design[offset + 5] = y2;
    design[offset + 6] = x1;
    design[offset + 7] = y1;
    design[offset + 8] = 1;
  }
  if (!nullSpace()) {
    return 0;
  }
  buildConstraints();
  if (!reduceCubics()) {
    return 0;
  }
  buildAction();
  hessenberg.set(action);
  reduceToHessenberg(hessenberg, 10);
  if (!hessenbergEigenvalues(hessenberg, 10, eigenReal, eigenImaginary)) {
    return 0;
  }
  let count = 0;
  for (let root = 0; root < 10; root++) {
    if (eigenImaginary[root] !== 0 || !eigenvectorFor(eigenReal[root])) {
      continue;
    }
    const scale = eigenvector[9];
    if (!(Math.abs(scale) > 1e-12)) {
      continue;
    }
    const x = eigenReal[root];
    const y = eigenvector[7] / scale;
    const z = eigenvector[8] / scale;
    let length = 0;
    for (let k = 0; k < 9; k++) {
      const value = x * basis[k] + y * basis[9 + k] + z * basis[18 + k] + basis[27 + k];
      out[count * 9 + k] = value;
      length += value * value;
    }
    length = Math.sqrt(length);
    if (!(length > 0) || !Number.isFinite(length)) {
      continue;
    }
    for (let k = 0; k < 9; k++) {
      out[count * 9 + k] /= length;
    }
    count++;
  }
  return count;
}

// Rows of [x1, y1, x2, y2], solutions as Float64Array(9).
export function fivePointEssentials(correspondences) {
  const samples = new Float64Array(20);
  correspondences.forEach((row, index) => samples.set(row, index * 4));
  const out = new Float64Array(90);
  const count = fivePointFast(samples, out);
  return Array.from({ length: count }, (_, index) => out.slice(index * 9, index * 9 + 9));
}
