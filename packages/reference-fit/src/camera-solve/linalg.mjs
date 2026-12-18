// Small dense linear algebra for the camera solve. Matrices are flat row-major Float64Arrays.

export function multiply(first, second, rows, inner, columns) {
  const result = new Float64Array(rows * columns);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      let sum = 0;
      for (let index = 0; index < inner; index++) {
        sum += first[row * inner + index] * second[index * columns + column];
      }
      result[row * columns + column] = sum;
    }
  }
  return result;
}

export function transpose(matrix, rows, columns) {
  const result = new Float64Array(rows * columns);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      result[column * rows + row] = matrix[row * columns + column];
    }
  }
  return result;
}

export function multiply3(first, second) {
  return multiply(first, second, 3, 3, 3);
}

export function transpose3(matrix) {
  return transpose(matrix, 3, 3);
}

export function apply3(matrix, vector) {
  return [
    matrix[0] * vector[0] + matrix[1] * vector[1] + matrix[2] * vector[2],
    matrix[3] * vector[0] + matrix[4] * vector[1] + matrix[5] * vector[2],
    matrix[6] * vector[0] + matrix[7] * vector[1] + matrix[8] * vector[2],
  ];
}

export function determinant3(matrix) {
  return (
    matrix[0] * (matrix[4] * matrix[8] - matrix[5] * matrix[7]) -
    matrix[1] * (matrix[3] * matrix[8] - matrix[5] * matrix[6]) +
    matrix[2] * (matrix[3] * matrix[7] - matrix[4] * matrix[6])
  );
}

export function cross(first, second) {
  return [
    first[1] * second[2] - first[2] * second[1],
    first[2] * second[0] - first[0] * second[2],
    first[0] * second[1] - first[1] * second[0],
  ];
}

export function dot(first, second) {
  let sum = 0;
  for (let index = 0; index < first.length; index++) {
    sum += first[index] * second[index];
  }
  return sum;
}

export function norm(vector) {
  return Math.sqrt(dot(vector, vector));
}

// Cyclic Jacobi on a symmetric n x n matrix. Returns eigenvalues ascending and the matching eigenvectors as columns.
export function symmetricEigen(input, size) {
  const matrix = Float64Array.from(input);
  const vectors = new Float64Array(size * size);
  for (let index = 0; index < size; index++) {
    vectors[index * size + index] = 1;
  }
  for (let sweep = 0; sweep < 100; sweep++) {
    let offDiagonal = 0;
    for (let row = 0; row < size; row++) {
      for (let column = row + 1; column < size; column++) {
        offDiagonal += matrix[row * size + column] ** 2;
      }
    }
    if (offDiagonal < 1e-30) {
      break;
    }
    for (let rowIndex = 0; rowIndex < size; rowIndex++) {
      for (let columnIndex = rowIndex + 1; columnIndex < size; columnIndex++) {
        const pq = matrix[rowIndex * size + columnIndex];
        if (Math.abs(pq) < 1e-300) {
          continue;
        }
        const theta = (matrix[columnIndex * size + columnIndex] - matrix[rowIndex * size + rowIndex]) / (2 * pq);
        const tangent = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const cosine = 1 / Math.sqrt(tangent * tangent + 1);
        const sine = tangent * cosine;
        for (let k = 0; k < size; k++) {
          const kp = matrix[k * size + rowIndex];
          const kq = matrix[k * size + columnIndex];
          matrix[k * size + rowIndex] = cosine * kp - sine * kq;
          matrix[k * size + columnIndex] = sine * kp + cosine * kq;
        }
        for (let k = 0; k < size; k++) {
          const pk = matrix[rowIndex * size + k];
          const qk = matrix[columnIndex * size + k];
          matrix[rowIndex * size + k] = cosine * pk - sine * qk;
          matrix[columnIndex * size + k] = sine * pk + cosine * qk;
        }
        for (let k = 0; k < size; k++) {
          const kp = vectors[k * size + rowIndex];
          const kq = vectors[k * size + columnIndex];
          vectors[k * size + rowIndex] = cosine * kp - sine * kq;
          vectors[k * size + columnIndex] = sine * kp + cosine * kq;
        }
      }
    }
  }
  const order = [...Array(size).keys()].sort((first, second) => matrix[first * size + first] - matrix[second * size + second]);
  const values = order.map((index) => matrix[index * size + index]);
  const sorted = new Float64Array(size * size);
  order.forEach((source, target) => {
    for (let row = 0; row < size; row++) {
      sorted[row * size + target] = vectors[row * size + source];
    }
  });
  return { values, vectors: sorted };
}

export function column(matrix, size, index) {
  const result = new Float64Array(size);
  for (let row = 0; row < size; row++) {
    result[row] = matrix[row * size + index];
  }
  return result;
}

// Right singular vectors of a rows x columns matrix with the smallest singular values first.
export function smallestRightVectors(matrix, rows, columns, count) {
  const gram = multiply(transpose(matrix, rows, columns), matrix, columns, rows, columns);
  const { vectors } = symmetricEigen(gram, columns);
  return [...Array(count).keys()].map((index) => column(vectors, columns, index));
}

// SVD of a 3 x 3 matrix: matrix = u * diag(s) * v^T, singular values descending.
export function svd3(matrix) {
  const gram = multiply3(transpose3(matrix), matrix);
  const { values, vectors } = symmetricEigen(gram, 3);
  const v = new Float64Array(9);
  const singular = [];
  for (let target = 0; target < 3; target++) {
    const source = 2 - target;
    singular.push(Math.sqrt(Math.max(values[source], 0)));
    for (let row = 0; row < 3; row++) {
      v[row * 3 + target] = vectors[row * 3 + source];
    }
  }
  const columns = [];
  for (let index = 0; index < 2; index++) {
    const image = apply3(matrix, [v[index], v[3 + index], v[6 + index]]);
    const length = norm(image) || 1;
    columns.push(image.map((value) => value / length));
  }
  // The third left vector always comes from the cross product: through the Gram matrix a zero singular value only
  // reaches about 1e-8 of the largest, and A v3 / s3 is then noise (an essential matrix's translation is that vector).
  const third = apply3(matrix, [v[2], v[5], v[8]]);
  const crossed = cross(columns[0], columns[1]);
  const keepsSign = singular[2] <= 1e-6 * singular[0] || dot(crossed, third) >= 0;
  columns.push(keepsSign ? crossed : crossed.map((value) => -value));
  const u = new Float64Array(9);
  for (let index = 0; index < 3; index++) {
    for (let row = 0; row < 3; row++) {
      u[row * 3 + index] = columns[index][row];
    }
  }
  return { u, s: singular, v };
}

// Nearest rotation to a 3 x 3 matrix.
export function nearestRotation(matrix) {
  const { u, v } = svd3(matrix);
  const rotation = multiply3(u, transpose3(v));
  if (determinant3(rotation) < 0) {
    for (let row = 0; row < 3; row++) {
      u[row * 3 + 2] = -u[row * 3 + 2];
    }
    return multiply3(u, transpose3(v));
  }
  return rotation;
}

// Solve a square system by Gaussian elimination with partial pivoting. Returns null when singular.
export function solveLinear(input, rightSide, size) {
  const matrix = Float64Array.from(input);
  const values = Float64Array.from(rightSide);
  for (let pivotColumn = 0; pivotColumn < size; pivotColumn++) {
    let pivotRow = pivotColumn;
    for (let row = pivotColumn + 1; row < size; row++) {
      if (Math.abs(matrix[row * size + pivotColumn]) > Math.abs(matrix[pivotRow * size + pivotColumn])) {
        pivotRow = row;
      }
    }
    const pivot = matrix[pivotRow * size + pivotColumn];
    if (Math.abs(pivot) < 1e-300) {
      return null;
    }
    if (pivotRow !== pivotColumn) {
      for (let k = 0; k < size; k++) {
        [matrix[pivotRow * size + k], matrix[pivotColumn * size + k]] = [matrix[pivotColumn * size + k], matrix[pivotRow * size + k]];
      }
      [values[pivotRow], values[pivotColumn]] = [values[pivotColumn], values[pivotRow]];
    }
    for (let row = pivotColumn + 1; row < size; row++) {
      const factor = matrix[row * size + pivotColumn] / pivot;
      if (factor === 0) {
        continue;
      }
      for (let k = pivotColumn; k < size; k++) {
        matrix[row * size + k] -= factor * matrix[pivotColumn * size + k];
      }
      values[row] -= factor * values[pivotColumn];
    }
  }
  const solution = new Float64Array(size);
  for (let row = size - 1; row >= 0; row--) {
    let sum = values[row];
    for (let k = row + 1; k < size; k++) {
      sum -= matrix[row * size + k] * solution[k];
    }
    solution[row] = sum / matrix[row * size + row];
  }
  return solution;
}

// Rodrigues rotation vector to matrix.
export function rotationFromVector(vector) {
  const angle = norm(vector);
  if (angle < 1e-15) {
    return Float64Array.from([1, -vector[2], vector[1], vector[2], 1, -vector[0], -vector[1], vector[0], 1]);
  }
  const [x, y, z] = vector.map((value) => value / angle);
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const one = 1 - cosine;
  return Float64Array.from([
    cosine + x * x * one, x * y * one - z * sine, x * z * one + y * sine,
    y * x * one + z * sine, cosine + y * y * one, y * z * one - x * sine,
    z * x * one - y * sine, z * y * one + x * sine, cosine + z * z * one,
  ]);
}

// Characteristic polynomial of a square matrix, coefficients lowest degree first, via Hessenberg reduction.
export function characteristicPolynomial(input, size) {
  const matrix = Float64Array.from(input);
  for (let pivotColumn = 0; pivotColumn < size - 2; pivotColumn++) {
    let pivotRow = pivotColumn + 1;
    for (let row = pivotColumn + 2; row < size; row++) {
      if (Math.abs(matrix[row * size + pivotColumn]) > Math.abs(matrix[pivotRow * size + pivotColumn])) {
        pivotRow = row;
      }
    }
    if (pivotRow !== pivotColumn + 1) {
      const swap = pivotColumn + 1;
      for (let k = 0; k < size; k++) {
        [matrix[pivotRow * size + k], matrix[swap * size + k]] = [matrix[swap * size + k], matrix[pivotRow * size + k]];
      }
      for (let k = 0; k < size; k++) {
        [matrix[k * size + pivotRow], matrix[k * size + swap]] = [matrix[k * size + swap], matrix[k * size + pivotRow]];
      }
    }
    const pivot = matrix[(pivotColumn + 1) * size + pivotColumn];
    if (Math.abs(pivot) < 1e-300) {
      continue;
    }
    for (let row = pivotColumn + 2; row < size; row++) {
      const factor = matrix[row * size + pivotColumn] / pivot;
      if (factor === 0) {
        continue;
      }
      for (let k = 0; k < size; k++) {
        matrix[row * size + k] -= factor * matrix[(pivotColumn + 1) * size + k];
      }
      for (let k = 0; k < size; k++) {
        matrix[k * size + pivotColumn + 1] += factor * matrix[k * size + row];
      }
    }
  }
  // Recurrence on the leading principal minors of (H - lambda I).
  const minors = [[1]];
  for (let k = 1; k <= size; k++) {
    const diagonal = matrix[(k - 1) * size + (k - 1)];
    let next = polynomialMultiply(minors[k - 1], [diagonal, -1]);
    let product = 1;
    for (let i = k - 1; i >= 1; i--) {
      product *= matrix[i * size + (i - 1)];
      // Cofactor expansion along column k: the sign alternates with the distance from the diagonal.
      const sign = (k - i) % 2 === 1 ? -1 : 1;
      const coefficient = sign * matrix[(i - 1) * size + (k - 1)] * product;
      if (coefficient !== 0) {
        next = polynomialAdd(next, minors[i - 1].map((value) => coefficient * value));
      }
    }
    minors.push(next);
  }
  return minors[size];
}

function polynomialMultiply(first, second) {
  const result = new Array(first.length + second.length - 1).fill(0);
  for (let i = 0; i < first.length; i++) {
    for (let j = 0; j < second.length; j++) {
      result[i + j] += first[i] * second[j];
    }
  }
  return result;
}

function polynomialAdd(first, second) {
  const result = new Array(Math.max(first.length, second.length)).fill(0);
  first.forEach((value, index) => {
    result[index] += value;
  });
  second.forEach((value, index) => {
    result[index] += value;
  });
  return result;
}

function evaluate(polynomial, x) {
  let value = 0;
  for (let index = polynomial.length - 1; index >= 0; index--) {
    value = value * x + polynomial[index];
  }
  return value;
}

function trimmed(polynomial) {
  const result = [...polynomial];
  const scale = Math.max(...result.map(Math.abs)) || 1;
  while (result.length > 1 && Math.abs(result[result.length - 1]) <= 1e-13 * scale) {
    result.pop();
  }
  return result;
}

function remainder(dividend, divisor) {
  const rest = [...dividend];
  const lead = divisor[divisor.length - 1];
  for (let shift = rest.length - divisor.length; shift >= 0; shift--) {
    const factor = rest[shift + divisor.length - 1] / lead;
    for (let index = 0; index < divisor.length; index++) {
      rest[shift + index] -= factor * divisor[index];
    }
    rest[shift + divisor.length - 1] = 0;
  }
  return trimmed(rest.slice(0, Math.max(divisor.length - 1, 1)));
}

function signChanges(chain, x) {
  let changes = 0;
  let previous = 0;
  for (const polynomial of chain) {
    const value = evaluate(polynomial, x);
    if (value === 0) {
      continue;
    }
    if (previous !== 0 && Math.sign(value) !== previous) {
      changes++;
    }
    previous = Math.sign(value);
  }
  return changes;
}

// Real roots of a polynomial (lowest degree first) by Sturm sequence isolation and bisection.
export function realRoots(input) {
  const polynomial = trimmed(input);
  const degree = polynomial.length - 1;
  if (degree < 1) {
    return [];
  }
  const lead = polynomial[degree];
  const monic = polynomial.map((value) => value / lead);
  const bound = 1 + Math.max(...monic.slice(0, degree).map(Math.abs));
  const derivative = trimmed(monic.slice(1).map((value, index) => value * (index + 1)));
  const chain = [monic, derivative];
  while (chain[chain.length - 1].length > 1) {
    const next = remainder(chain[chain.length - 2], chain[chain.length - 1]).map((value) => -value);
    const scale = Math.max(...next.map(Math.abs));
    if (scale === 0) {
      break;
    }
    chain.push(next.map((value) => value / scale));
  }
  const roots = [];
  const isolate = (low, high, lowChanges, highChanges, depth) => {
    const count = lowChanges - highChanges;
    if (count <= 0) {
      return;
    }
    if (count === 1 || depth > 60) {
      roots.push(bisect(monic, low, high));
      return;
    }
    const middle = (low + high) / 2;
    const middleChanges = signChanges(chain, middle);
    isolate(low, middle, lowChanges, middleChanges, depth + 1);
    isolate(middle, high, middleChanges, highChanges, depth + 1);
  };
  isolate(-bound, bound, signChanges(chain, -bound), signChanges(chain, bound), 0);
  return roots;
}

function bisect(polynomial, low, high) {
  let lowValue = evaluate(polynomial, low);
  for (let iteration = 0; iteration < 200 && high - low > 1e-15 * Math.max(1, Math.abs(low)); iteration++) {
    const middle = (low + high) / 2;
    const middleValue = evaluate(polynomial, middle);
    if (middleValue === 0) {
      return middle;
    }
    if (Math.sign(middleValue) === Math.sign(lowValue)) {
      low = middle;
      lowValue = middleValue;
    } else {
      high = middle;
    }
  }
  return (low + high) / 2;
}

// Seeded generator so a solve repeats exactly for the same seed.
export function seededRandom(seed) {
  let state = (seed * 0x9e3779b1 + 0x6d2b79f5) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
