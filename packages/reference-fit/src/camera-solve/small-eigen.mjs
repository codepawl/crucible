// house-lint-disable-file code/no-abbreviated-name -- numerical kernels keep the symbols of the papers they implement
// Eigenvalues of small dense matrices without allocation: reduction to upper Hessenberg form by stabilised elementary
// similarity transforms (Wilkinson and Reinsch, Handbook for Automatic Computation II, 1971) and the Francis double
// shift QR iteration on it. Row-major Float64Array of n x n entries, overwritten.

export function reduceToHessenberg(a, n) {
  for (let m = 1; m < n - 1; m++) {
    let pivot = 0;
    let pivotRow = m;
    for (let row = m; row < n; row++) {
      if (Math.abs(a[row * n + m - 1]) > Math.abs(pivot)) {
        pivot = a[row * n + m - 1];
        pivotRow = row;
      }
    }
    if (pivotRow !== m) {
      for (let column = m - 1; column < n; column++) {
        const held = a[pivotRow * n + column];
        a[pivotRow * n + column] = a[m * n + column];
        a[m * n + column] = held;
      }
      for (let row = 0; row < n; row++) {
        const held = a[row * n + pivotRow];
        a[row * n + pivotRow] = a[row * n + m];
        a[row * n + m] = held;
      }
    }
    if (pivot !== 0) {
      for (let row = m + 1; row < n; row++) {
        let factor = a[row * n + m - 1];
        if (factor !== 0) {
          factor /= pivot;
          a[row * n + m - 1] = 0;
          for (let column = m; column < n; column++) {
            a[row * n + column] -= factor * a[m * n + column];
          }
          for (let r = 0; r < n; r++) {
            a[r * n + m] += factor * a[r * n + row];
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
          const p = 0.5 * (y - x);
          const q = p * p + w;
          let z = Math.sqrt(Math.abs(q));
          x += shift;
          if (q >= 0) {
            z = p + sign(z, p);
            real[end - 1] = real[end] = x + z;
            if (z !== 0) {
              real[end] = x - w / z;
            }
            imaginary[end - 1] = imaginary[end] = 0;
          } else {
            real[end - 1] = real[end] = x + p;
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
            const s = Math.abs(a[end * n + end - 1]) + Math.abs(a[(end - 1) * n + end - 2]);
            y = x = 0.75 * s;
            w = -0.4375 * s * s;
          }
          iterations++;
          let m;
          let p = 0;
          let q = 0;
          let r = 0;
          let z;
          for (m = end - 2; m >= low; m--) {
            z = a[m * n + m];
            r = x - z;
            const s0 = y - z;
            p = (r * s0 - w) / a[(m + 1) * n + m] + a[m * n + m + 1];
            q = a[(m + 1) * n + m + 1] - z - r - s0;
            r = a[(m + 2) * n + m + 1];
            const s = Math.abs(p) + Math.abs(q) + Math.abs(r);
            p /= s;
            q /= s;
            r /= s;
            if (m === low) {
              break;
            }
            const u = Math.abs(a[m * n + m - 1]) * (Math.abs(q) + Math.abs(r));
            const v = Math.abs(p) * (Math.abs(a[(m - 1) * n + m - 1]) + Math.abs(z) + Math.abs(a[(m + 1) * n + m + 1]));
            if (u + v === v) {
              break;
            }
          }
          for (let i = m + 2; i <= end; i++) {
            a[i * n + i - 2] = 0;
            if (i !== m + 2) {
              a[i * n + i - 3] = 0;
            }
          }
          for (let k = m; k <= end - 1; k++) {
            if (k !== m) {
              p = a[k * n + k - 1];
              q = a[(k + 1) * n + k - 1];
              r = k !== end - 1 ? a[(k + 2) * n + k - 1] : 0;
              x = Math.abs(p) + Math.abs(q) + Math.abs(r);
              if (x !== 0) {
                p /= x;
                q /= x;
                r /= x;
              }
            }
            const s = sign(Math.sqrt(p * p + q * q + r * r), p);
            if (s !== 0) {
              if (k === m) {
                if (low !== m) {
                  a[k * n + k - 1] = -a[k * n + k - 1];
                }
              } else {
                a[k * n + k - 1] = -s * x;
              }
              p += s;
              x = p / s;
              y = q / s;
              z = r / s;
              q /= p;
              r /= p;
              for (let j = k; j <= end; j++) {
                p = a[k * n + j] + q * a[(k + 1) * n + j];
                if (k !== end - 1) {
                  p += r * a[(k + 2) * n + j];
                  a[(k + 2) * n + j] -= p * z;
                }
                a[(k + 1) * n + j] -= p * y;
                a[k * n + j] -= p * x;
              }
              const last = end < k + 3 ? end : k + 3;
              for (let i = low; i <= last; i++) {
                p = x * a[i * n + k] + y * a[i * n + k + 1];
                if (k !== end - 1) {
                  p += z * a[i * n + k + 2];
                  a[i * n + k + 2] -= p * r;
                }
                a[i * n + k + 1] -= p * q;
                a[i * n + k] -= p;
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
