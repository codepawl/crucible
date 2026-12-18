// house-lint-disable-file code/no-abbreviated-name -- numerical kernels keep the symbols of the papers they implement
// Eigenvalues of small dense matrices without allocation: reduction to upper Hessenberg form by stabilised elementary
// similarity transforms (Wilkinson and Reinsch, Handbook for Automatic Computation II, 1971) and the Francis double
// shift QR iteration on it. Row-major Float64Array of n x n entries, overwritten.

export function reduceToHessenberg(a, n) {
  for (let stage = 1; stage < n - 1; stage++) {
    let pivot = 0;
    let pivotRow = stage;
    for (let row = stage; row < n; row++) {
      if (Math.abs(a[row * n + stage - 1]) > Math.abs(pivot)) {
        pivot = a[row * n + stage - 1];
        pivotRow = row;
      }
    }
    if (pivotRow !== stage) {
      for (let column = stage - 1; column < n; column++) {
        const held = a[pivotRow * n + column];
        a[pivotRow * n + column] = a[stage * n + column];
        a[stage * n + column] = held;
      }
      for (let row = 0; row < n; row++) {
        const held = a[row * n + pivotRow];
        a[row * n + pivotRow] = a[row * n + stage];
        a[row * n + stage] = held;
      }
    }
    if (pivot !== 0) {
      for (let row = stage + 1; row < n; row++) {
        let factor = a[row * n + stage - 1];
        if (factor !== 0) {
          factor /= pivot;
          a[row * n + stage - 1] = 0;
          for (let column = stage; column < n; column++) {
            a[row * n + column] -= factor * a[stage * n + column];
          }
          for (let r = 0; r < n; r++) {
            a[r * n + stage] += factor * a[r * n + row];
          }
        }
      }
    }
  }
  for (let row = 2; row < n; row++) {
    for (let column = 0; column < row - 1; column++) {
      a[row * n + column] = 0;
    }
  }
}

const sign = (magnitude, reference) => (reference >= 0 ? Math.abs(magnitude) : -Math.abs(magnitude));

// Eigenvalues of an upper Hessenberg matrix into real and imaginary parts. Returns false when the iteration stalls.
export function hessenbergEigenvalues(a, n, real, imaginary) {
  let norm = 0;
  for (let row = 0; row < n; row++) {
    for (let column = Math.max(row - 1, 0); column < n; column++) {
      norm += Math.abs(a[row * n + column]);
    }
  }
  let end = n - 1;
  let shift = 0;
  while (end >= 0) {
    let iterations = 0;
    let low;
    do {
      for (low = end; low >= 1; low--) {
        let scale = Math.abs(a[(low - 1) * n + low - 1]) + Math.abs(a[low * n + low]);
        if (scale === 0) {
          scale = norm;
        }
        if (Math.abs(a[low * n + low - 1]) + scale === scale) {
          a[low * n + low - 1] = 0;
          break;
        }
      }
      let x = a[end * n + end];
      if (low === end) {
        real[end] = x + shift;
        imaginary[end--] = 0;
      } else {
        let y = a[(end - 1) * n + end - 1];
        let w = a[end * n + end - 1] * a[(end - 1) * n + end];
        if (low === end - 1) {
          const halfGap = 0.5 * (y - x);
          const discriminant = halfGap * halfGap + w;
          let z = Math.sqrt(Math.abs(discriminant));
          x += shift;
          if (discriminant >= 0) {
            z = halfGap + sign(z, halfGap);
            real[end - 1] = real[end] = x + z;
            if (z !== 0) {
              real[end] = x - w / z;
            }
            imaginary[end - 1] = imaginary[end] = 0;
          } else {
            real[end - 1] = real[end] = x + halfGap;
            imaginary[end - 1] = z;
            imaginary[end] = -z;
          }
          end -= 2;
        } else {
          if (iterations === 60) {
            return false;
          }
          if (iterations === 10 || iterations === 20) {
            shift += x;
            for (let i = 0; i <= end; i++) {
              a[i * n + i] -= x;
            }
            const shiftScale = Math.abs(a[end * n + end - 1]) + Math.abs(a[(end - 1) * n + end - 2]);
            y = x = 0.75 * shiftScale;
            w = -0.4375 * shiftScale * shiftScale;
          }
          iterations++;
          let chaseStart;
          let bulgeFirst = 0;
          let bulgeSecond = 0;
          let bulgeThird = 0;
          let z;
          for (chaseStart = end - 2; chaseStart >= low; chaseStart--) {
            z = a[chaseStart * n + chaseStart];
            bulgeThird = x - z;
            const s0 = y - z;
            bulgeFirst = (bulgeThird * s0 - w) / a[(chaseStart + 1) * n + chaseStart] + a[chaseStart * n + chaseStart + 1];
            bulgeSecond = a[(chaseStart + 1) * n + chaseStart + 1] - z - bulgeThird - s0;
            bulgeThird = a[(chaseStart + 2) * n + chaseStart + 1];
            const bulgeNorm = Math.abs(bulgeFirst) + Math.abs(bulgeSecond) + Math.abs(bulgeThird);
            bulgeFirst /= bulgeNorm;
            bulgeSecond /= bulgeNorm;
            bulgeThird /= bulgeNorm;
            if (chaseStart === low) {
              break;
            }
            const u = Math.abs(a[chaseStart * n + chaseStart - 1]) * (Math.abs(bulgeSecond) + Math.abs(bulgeThird));
            const v = Math.abs(bulgeFirst) * (Math.abs(a[(chaseStart - 1) * n + chaseStart - 1]) + Math.abs(z) + Math.abs(a[(chaseStart + 1) * n + chaseStart + 1]));
            if (u + v === v) {
              break;
            }
          }
          for (let i = chaseStart + 2; i <= end; i++) {
            a[i * n + i - 2] = 0;
            if (i !== chaseStart + 2) {
              a[i * n + i - 3] = 0;
            }
          }
          for (let k = chaseStart; k <= end - 1; k++) {
            if (k !== chaseStart) {
              bulgeFirst = a[k * n + k - 1];
              bulgeSecond = a[(k + 1) * n + k - 1];
              bulgeThird = k !== end - 1 ? a[(k + 2) * n + k - 1] : 0;
              x = Math.abs(bulgeFirst) + Math.abs(bulgeSecond) + Math.abs(bulgeThird);
              if (x !== 0) {
                bulgeFirst /= x;
                bulgeSecond /= x;
                bulgeThird /= x;
              }
            }
            const reflectorNorm = sign(Math.sqrt(bulgeFirst * bulgeFirst + bulgeSecond * bulgeSecond + bulgeThird * bulgeThird), bulgeFirst);
            if (reflectorNorm !== 0) {
              if (k === chaseStart) {
                if (low !== chaseStart) {
                  a[k * n + k - 1] = -a[k * n + k - 1];
                }
              } else {
                a[k * n + k - 1] = -reflectorNorm * x;
              }
              bulgeFirst += reflectorNorm;
              x = bulgeFirst / reflectorNorm;
              y = bulgeSecond / reflectorNorm;
              z = bulgeThird / reflectorNorm;
              bulgeSecond /= bulgeFirst;
              bulgeThird /= bulgeFirst;
              for (let j = k; j <= end; j++) {
                bulgeFirst = a[k * n + j] + bulgeSecond * a[(k + 1) * n + j];
                if (k !== end - 1) {
                  bulgeFirst += bulgeThird * a[(k + 2) * n + j];
                  a[(k + 2) * n + j] -= bulgeFirst * z;
                }
                a[(k + 1) * n + j] -= bulgeFirst * y;
                a[k * n + j] -= bulgeFirst * x;
              }
              const last = end < k + 3 ? end : k + 3;
              for (let i = low; i <= last; i++) {
                bulgeFirst = x * a[i * n + k] + y * a[i * n + k + 1];
                if (k !== end - 1) {
                  bulgeFirst += z * a[i * n + k + 2];
                  a[i * n + k + 2] -= bulgeFirst * bulgeThird;
                }
                a[i * n + k + 1] -= bulgeFirst * bulgeSecond;
                a[i * n + k] -= bulgeFirst;
              }
            }
          }
        }
      }
    } while (low < end - 1);
  }
  return true;
}

// Real roots of a polynomial (coefficients lowest degree first, length degree + 1) through the eigenvalues of its
// companion matrix. Writes the roots into out and returns their count.
export function polynomialRealRoots(coefficients, degree, out) {
  let lead = degree;
  while (lead > 0 && coefficients[lead] === 0) {
    lead--;
  }
  if (lead < 1) {
    return 0;
  }
  const companion = new Float64Array(lead * lead);
  for (let column = 0; column < lead; column++) {
    companion[column] = -coefficients[lead - 1 - column] / coefficients[lead];
  }
  for (let row = 1; row < lead; row++) {
    companion[row * lead + row - 1] = 1;
  }
  const real = new Float64Array(lead);
  const imaginary = new Float64Array(lead);
  if (!hessenbergEigenvalues(companion, lead, real, imaginary)) {
    return 0;
  }
  let count = 0;
  for (let index = 0; index < lead; index++) {
    if (imaginary[index] === 0) {
      out[count++] = real[index];
    }
  }
  return count;
}
