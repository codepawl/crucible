#![forbid(unsafe_code)]

use crate::bmesh::MeshData;

const MAX_CG_ITERATIONS: usize = 256;
const CG_TOLERANCE_SQ: f64 = 1e-12;
const MIN_COTANGENT_WEIGHT: f64 = 1e-4;

fn dot3(first: [f64; 3], second: [f64; 3]) -> f64 {
    first[0] * second[0] + first[1] * second[1] + first[2] * second[2]
}

fn sub3(first: [f64; 3], second: [f64; 3]) -> [f64; 3] {
    [first[0] - second[0], first[1] - second[1], first[2] - second[2]]
}

fn add3(first: [f64; 3], second: [f64; 3]) -> [f64; 3] {
    [first[0] + second[0], first[1] + second[1], first[2] + second[2]]
}

fn scale3(vector: [f64; 3], factor: f64) -> [f64; 3] {
    [vector[0] * factor, vector[1] * factor, vector[2] * factor]
}

fn cross3(first: [f64; 3], second: [f64; 3]) -> [f64; 3] {
    [
        first[1] * second[2] - first[2] * second[1],
        first[2] * second[0] - first[0] * second[2],
        first[0] * second[1] - first[1] * second[0],
    ]
}

fn len3(vector: [f64; 3]) -> f64 {
    dot3(vector, vector).sqrt()
}

fn det3(first: [f64; 3], second: [f64; 3], third: [f64; 3]) -> f64 {
    dot3(first, cross3(second, third))
}

fn vertex_position(positions: &[f32], vertex: usize) -> [f64; 3] {
    let base = vertex * 3;
    [
        f64::from(positions[base]),
        f64::from(positions[base + 1]),
        f64::from(positions[base + 2]),
    ]
}

fn cotangent_half_weight(corner_opposite: [f64; 3], corner_a: [f64; 3], corner_b: [f64; 3]) -> f64 {
    let edge_a = sub3(corner_a, corner_opposite);
    let edge_b = sub3(corner_b, corner_opposite);
    let area2 = len3(cross3(edge_a, edge_b));
    if area2 <= 1e-12 {
        return MIN_COTANGENT_WEIGHT;
    }
    let cot = dot3(edge_a, edge_b) / area2;
    (0.5 * cot).max(MIN_COTANGENT_WEIGHT)
}

fn add_edge_weight(neighbors: &mut [Vec<(usize, f64)>], first: usize, second: usize, weight: f64) {
    if first == second {
        return;
    }
    if let Some(entry) = neighbors[first].iter_mut().find(|(neighbor, _)| *neighbor == second) {
        entry.1 += weight;
    } else {
        neighbors[first].push((second, weight));
    }
}

fn build_cotangent_adjacency(mesh: &MeshData) -> (Vec<Vec<(usize, f64)>>, Vec<f64>) {
    let vertex_count = mesh.vertex_count();
    let mut neighbors = vec![Vec::<(usize, f64)>::new(); vertex_count];
    for face in 0..mesh.face_count() {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        if end < start + 3 {
            continue;
        }
        let anchor = mesh.corner_vertices[start] as usize;
        for corner in (start + 1)..(end - 1) {
            let v1 = mesh.corner_vertices[corner] as usize;
            let v2 = mesh.corner_vertices[corner + 1] as usize;
            let p0 = vertex_position(&mesh.positions, anchor);
            let p1 = vertex_position(&mesh.positions, v1);
            let p2 = vertex_position(&mesh.positions, v2);
            let w01 = cotangent_half_weight(p2, p0, p1);
            let w12 = cotangent_half_weight(p0, p1, p2);
            let w20 = cotangent_half_weight(p1, p2, p0);
            add_edge_weight(&mut neighbors, anchor, v1, w01);
            add_edge_weight(&mut neighbors, v1, anchor, w01);
            add_edge_weight(&mut neighbors, v1, v2, w12);
            add_edge_weight(&mut neighbors, v2, v1, w12);
            add_edge_weight(&mut neighbors, v2, anchor, w20);
            add_edge_weight(&mut neighbors, anchor, v2, w20);
        }
    }
    let mut diag = vec![0.0; vertex_count];
    for vertex in 0..vertex_count {
        let sum: f64 = neighbors[vertex].iter().map(|(_, weight)| *weight).sum();
        diag[vertex] = if sum > 1e-12 { sum } else { 1.0 };
    }
    (neighbors, diag)
}

fn apply_laplacian(neighbors: &[Vec<(usize, f64)>], diag: &[f64], input: &[f64], output: &mut [f64]) {
    for (vertex, list) in neighbors.iter().enumerate() {
        if list.is_empty() {
            output[vertex] = 0.0;
            continue;
        }
        let mut avg = 0.0;
        for &(neighbor, weight) in list {
            avg += weight * input[neighbor];
        }
        output[vertex] = input[vertex] - avg / diag[vertex];
    }
}

fn apply_normal_matrix(
    neighbors: &[Vec<(usize, f64)>],
    diag: &[f64],
    anchor_alpha: &[f64],
    input: &[f64],
    scratch: &mut [f64],
    output: &mut [f64],
) {
    apply_laplacian(neighbors, diag, input, scratch);
    for vertex in 0..neighbors.len() {
        output[vertex] = scratch[vertex] + anchor_alpha[vertex] * input[vertex];
    }
    for (vertex, list) in neighbors.iter().enumerate() {
        let inv_diag = 1.0 / diag[vertex];
        let residual = scratch[vertex] * inv_diag;
        for &(neighbor, weight) in list {
            output[neighbor] -= weight * residual;
        }
    }
}

fn apply_laplacian_transpose(neighbors: &[Vec<(usize, f64)>], diag: &[f64], input: &[f64], output: &mut [f64]) {
    for (vertex, list) in neighbors.iter().enumerate() {
        output[vertex] = if list.is_empty() { 0.0 } else { input[vertex] };
    }
    for (vertex, list) in neighbors.iter().enumerate() {
        let residual = input[vertex] / diag[vertex];
        for &(neighbor, weight) in list {
            output[neighbor] -= weight * residual;
        }
    }
}

fn solve_cg(
    neighbors: &[Vec<(usize, f64)>],
    diag: &[f64],
    anchor_alpha: &[f64],
    rhs: &[f64],
    solution: &mut [f64],
) {
    let count = rhs.len();
    let mut scratch = vec![0.0; count];
    let mut matrix_dir = vec![0.0; count];
    let mut residual = vec![0.0; count];
    let mut direction = vec![0.0; count];

    apply_normal_matrix(neighbors, diag, anchor_alpha, solution, &mut scratch, &mut matrix_dir);
    let mut residual_norm = 0.0;
    for index in 0..count {
        residual[index] = rhs[index] - matrix_dir[index];
        direction[index] = residual[index];
        residual_norm += residual[index] * residual[index];
    }
    if residual_norm <= CG_TOLERANCE_SQ {
        return;
    }

    for _ in 0..MAX_CG_ITERATIONS {
        apply_normal_matrix(neighbors, diag, anchor_alpha, &direction, &mut scratch, &mut matrix_dir);
        let mut dir_dot_ap = 0.0;
        for index in 0..count {
            dir_dot_ap += direction[index] * matrix_dir[index];
        }
        if dir_dot_ap.abs() <= 1e-24 {
            break;
        }
        let step = residual_norm / dir_dot_ap;
        let mut next_norm = 0.0;
        for index in 0..count {
            solution[index] += step * direction[index];
            residual[index] -= step * matrix_dir[index];
            next_norm += residual[index] * residual[index];
        }
        if next_norm <= CG_TOLERANCE_SQ {
            break;
        }
        let beta = next_norm / residual_norm;
        for index in 0..count {
            direction[index] = residual[index] + beta * direction[index];
        }
        residual_norm = next_norm;
    }
}

/// Horn's Davenport K-matrix 4x4 Jacobi eigensolver returning the optimal right-handed 3x3 SO(3) rotation.
fn extract_rotation_3x3(covariance: [[f64; 3]; 3]) -> [[f64; 3]; 3] {
    let sxx = covariance[0][0];
    let sxy = covariance[0][1];
    let sxz = covariance[0][2];
    let syx = covariance[1][0];
    let syy = covariance[1][1];
    let syz = covariance[1][2];
    let szx = covariance[2][0];
    let szy = covariance[2][1];
    let szz = covariance[2][2];

    let mut matrix = [
        [sxx + syy + szz, syz - szy, szx - sxz, sxy - syx],
        [syz - szy, sxx - syy - szz, sxy + syx, szx + sxz],
        [szx - sxz, sxy + syx, -sxx + syy - szz, syz + szy],
        [sxy - syx, szx + sxz, syz + szy, -sxx - syy + szz],
    ];
    let mut vectors = [
        [1.0, 0.0, 0.0, 0.0],
        [0.0, 1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0, 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ];

    for _ in 0..16 {
        let mut best_val = 0.0;
        let mut pivot_row = 0;
        let mut pivot_col = 1;
        for row in 0..4 {
            for col in (row + 1)..4 {
                let abs_val = matrix[row][col].abs();
                if abs_val > best_val {
                    best_val = abs_val;
                    pivot_row = row;
                    pivot_col = col;
                }
            }
        }
        if best_val <= 1e-13 {
            break;
        }
        let app = matrix[pivot_row][pivot_row];
        let aqq = matrix[pivot_col][pivot_col];
        let apq = matrix[pivot_row][pivot_col];
        let tau = (aqq - app) / (2.0 * apq);
        let tangent = if tau >= 0.0 {
            1.0 / (tau + (1.0 + tau * tau).sqrt())
        } else {
            -1.0 / (-tau + (1.0 + tau * tau).sqrt())
        };
        let cosine = 1.0 / (1.0 + tangent * tangent).sqrt();
        let sine = tangent * cosine;

        matrix[pivot_row][pivot_row] = app - tangent * apq;
        matrix[pivot_col][pivot_col] = aqq + tangent * apq;
        matrix[pivot_row][pivot_col] = 0.0;
        matrix[pivot_col][pivot_row] = 0.0;
        for row in 0..4 {
            if row == pivot_row || row == pivot_col {
                continue;
            }
            let mrp = matrix[row][pivot_row];
            let mrq = matrix[row][pivot_col];
            matrix[row][pivot_row] = cosine * mrp - sine * mrq;
            matrix[pivot_row][row] = matrix[row][pivot_row];
            matrix[row][pivot_col] = sine * mrp + cosine * mrq;
            matrix[pivot_col][row] = matrix[row][pivot_col];
        }
        for row in 0..4 {
            let vrp = vectors[row][pivot_row];
            let vrq = vectors[row][pivot_col];
            vectors[row][pivot_row] = cosine * vrp - sine * vrq;
            vectors[row][pivot_col] = sine * vrp + cosine * vrq;
        }
    }

    let mut best_col = 0;
    for col in 1..4 {
        if matrix[col][col] > matrix[best_col][best_col] {
            best_col = col;
        }
    }
    let qw = vectors[0][best_col];
    let qx = vectors[1][best_col];
    let qy = vectors[2][best_col];
    let qz = vectors[3][best_col];
    let norm = (qw * qw + qx * qx + qy * qy + qz * qz).sqrt();
    if norm <= 1e-12 {
        return [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    }
    let (w, x, y, z) = (qw / norm, qx / norm, qy / norm, qz / norm);
    [
        [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - w * z), 2.0 * (x * z + w * y)],
        [2.0 * (x * y + w * z), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - w * x)],
        [2.0 * (x * z - w * y), 2.0 * (y * z + w * x), 1.0 - 2.0 * (x * x + y * y)],
    ]
}

pub struct LaplacianDeformOutcome {
    pub positions: Vec<f32>,
    pub anchor_count: u32,
}

pub fn laplacian_deform_mesh(
    mesh: &MeshData,
    iterations: u32,
    anchor_weight: f64,
    anchor_flags: &[u8],
    anchor_targets: &[f32],
) -> Result<LaplacianDeformOutcome, String> {
    let vertex_count = mesh.vertex_count();
    if anchor_flags.len() != vertex_count {
        return Err(format!(
            "Laplacian anchor_flags length ({}) does not match vertexCount ({vertex_count}).",
            anchor_flags.len()
        ));
    }
    if anchor_targets.len() != vertex_count * 3 {
        return Err(format!(
            "Laplacian anchor_targets length ({}) does not match vertexCount*3 ({}).",
            anchor_targets.len(),
            vertex_count * 3
        ));
    }
    let anchor_count = anchor_flags.iter().filter(|&&flag| flag != 0).count() as u32;
    if vertex_count == 0 || anchor_count == 0 {
        return Ok(LaplacianDeformOutcome {
            positions: mesh.positions.clone(),
            anchor_count,
        });
    }

    let (neighbors, diag) = build_cotangent_adjacency(mesh);
    let penalty = anchor_weight * anchor_weight;
    let mut anchor_alpha = vec![0.0; vertex_count];
    for vertex in 0..vertex_count {
        if anchor_flags[vertex] != 0 {
            anchor_alpha[vertex] = penalty;
        }
    }

    let mut rest_axes = [vec![0.0; vertex_count], vec![0.0; vertex_count], vec![0.0; vertex_count]];
    let mut cur_axes = [vec![0.0; vertex_count], vec![0.0; vertex_count], vec![0.0; vertex_count]];
    let mut target_axes = [vec![0.0; vertex_count], vec![0.0; vertex_count], vec![0.0; vertex_count]];
    for vertex in 0..vertex_count {
        for axis in 0..3 {
            let value = f64::from(mesh.positions[vertex * 3 + axis]);
            rest_axes[axis][vertex] = value;
            cur_axes[axis][vertex] = if anchor_flags[vertex] != 0 {
                f64::from(anchor_targets[vertex * 3 + axis])
            } else {
                value
            };
            target_axes[axis][vertex] = f64::from(anchor_targets[vertex * 3 + axis]);
        }
    }

    let mut rest_delta = [vec![0.0; vertex_count], vec![0.0; vertex_count], vec![0.0; vertex_count]];
    for axis in 0..3 {
        apply_laplacian(&neighbors, &diag, &rest_axes[axis], &mut rest_delta[axis]);
    }

    let mut rotated_delta = [vec![0.0; vertex_count], vec![0.0; vertex_count], vec![0.0; vertex_count]];
    let mut rhs = vec![0.0; vertex_count];
    let passes = iterations.max(1);

    for pass in 0..passes {
        if pass == 0 {
            for axis in 0..3 {
                rotated_delta[axis].copy_from_slice(&rest_delta[axis]);
            }
        } else {
            for vertex in 0..vertex_count {
                let mut cov = [[0.0; 3]; 3];
                let pi = [rest_axes[0][vertex], rest_axes[1][vertex], rest_axes[2][vertex]];
                let qi = [cur_axes[0][vertex], cur_axes[1][vertex], cur_axes[2][vertex]];
                for &(neighbor, weight) in &neighbors[vertex] {
                    let pj = [rest_axes[0][neighbor], rest_axes[1][neighbor], rest_axes[2][neighbor]];
                    let qj = [cur_axes[0][neighbor], cur_axes[1][neighbor], cur_axes[2][neighbor]];
                    let ep = sub3(pj, pi);
                    let eq = sub3(qj, qi);
                    for row in 0..3 {
                        for col in 0..3 {
                            cov[row][col] += weight * ep[row] * eq[col];
                        }
                    }
                }
                let rot = extract_rotation_3x3(cov);
                let delta = [rest_delta[0][vertex], rest_delta[1][vertex], rest_delta[2][vertex]];
                for axis in 0..3 {
                    rotated_delta[axis][vertex] = dot3(rot[axis], delta);
                }
            }
        }

        for axis in 0..3 {
            apply_laplacian_transpose(&neighbors, &diag, &rotated_delta[axis], &mut rhs);
            for vertex in 0..vertex_count {
                if anchor_flags[vertex] != 0 {
                    rhs[vertex] += anchor_alpha[vertex] * target_axes[axis][vertex];
                }
            }
            solve_cg(&neighbors, &diag, &anchor_alpha, &rhs, &mut cur_axes[axis]);
        }
    }

    let mut positions = vec![0.0f32; vertex_count * 3];
    for vertex in 0..vertex_count {
        for axis in 0..3 {
            positions[vertex * 3 + axis] = cur_axes[axis][vertex] as f32;
        }
    }
    Ok(LaplacianDeformOutcome { positions, anchor_count })
}

pub struct MeshDeformOutcome {
    pub positions: Vec<f32>,
    pub bound_count: u32,
}

fn barycentric_on_triangle(point: [f64; 3], vertex_a: [f64; 3], vertex_b: [f64; 3], vertex_c: [f64; 3]) -> Option<[f64; 3]> {
    let v0 = sub3(vertex_b, vertex_a);
    let v1 = sub3(vertex_c, vertex_a);
    let v2 = sub3(point, vertex_a);
    let d00 = dot3(v0, v0);
    let d01 = dot3(v0, v1);
    let d11 = dot3(v1, v1);
    let d20 = dot3(v2, v0);
    let d21 = dot3(v2, v1);
    let denom = d00 * d11 - d01 * d01;
    if denom.abs() <= 1e-18 {
        return None;
    }
    let v = (d11 * d20 - d01 * d21) / denom;
    let w = (d00 * d21 - d01 * d20) / denom;
    let u = 1.0 - v - w;
    if u >= -1e-5 && v >= -1e-5 && w >= -1e-5 {
        Some([u, v, w])
    } else {
        None
    }
}

pub fn mesh_deform_evaluate(
    mesh: &MeshData,
    dynamic: bool,
    rest_cage_positions: &[f32],
    deformed_cage_positions: &[f32],
    cage_tri_indices: &[u32],
) -> Result<MeshDeformOutcome, String> {
    if rest_cage_positions.len() != deformed_cage_positions.len() || rest_cage_positions.len() % 3 != 0 {
        return Err("mesh_deform rest_cage and deformed_cage positions must have equal 3*N length.".to_string());
    }
    let cage_vertex_count = rest_cage_positions.len() / 3;
    if cage_tri_indices.len() % 3 != 0 {
        return Err("mesh_deform cage_tri_indices length must be a multiple of 3.".to_string());
    }
    for &idx in cage_tri_indices {
        if (idx as usize) >= cage_vertex_count {
            return Err(format!("mesh_deform cage triangle index {idx} out of range (0..{cage_vertex_count})."));
        }
    }
    let vertex_count = mesh.vertex_count();
    let tri_count = cage_tri_indices.len() / 3;
    let mut out = mesh.positions.clone();
    let mut bound_count = 0u32;
    if cage_vertex_count == 0 || tri_count == 0 {
        return Ok(MeshDeformOutcome { positions: out, bound_count });
    }

    let mut distances = vec![0.0f64; cage_vertex_count];
    let mut unit_dirs = vec![[0.0f64; 3]; cage_vertex_count];
    let mut weights = vec![0.0f64; cage_vertex_count];

    for vertex in 0..vertex_count {
        let point = vertex_position(&mesh.positions, vertex);
        let mut exact_vertex = None;
        for c_idx in 0..cage_vertex_count {
            let cage_pt = vertex_position(rest_cage_positions, c_idx);
            let diff = sub3(cage_pt, point);
            let dist = len3(diff);
            if dist <= 1e-6 {
                exact_vertex = Some(c_idx);
                break;
            }
            distances[c_idx] = dist;
            unit_dirs[c_idx] = scale3(diff, 1.0 / dist);
        }
        if let Some(c_idx) = exact_vertex {
            bound_count += 1;
            let def_pt = vertex_position(deformed_cage_positions, c_idx);
            for axis in 0..3 {
                out[vertex * 3 + axis] = def_pt[axis] as f32;
            }
            continue;
        }

        weights.fill(0.0);
        let mut winding_sum = 0.0;
        let mut exact_tri_pos: Option<[f64; 3]> = None;

        for tri in 0..tri_count {
            let i0 = cage_tri_indices[tri * 3] as usize;
            let i1 = cage_tri_indices[tri * 3 + 1] as usize;
            let i2 = cage_tri_indices[tri * 3 + 2] as usize;
            let u0 = unit_dirs[i0];
            let u1 = unit_dirs[i1];
            let u2 = unit_dirs[i2];

            let determinant = det3(u0, u1, u2);
            let denom = 1.0 + dot3(u0, u1) + dot3(u1, u2) + dot3(u2, u0);
            winding_sum += 2.0 * determinant.atan2(denom);

            let l0 = len3(sub3(u1, u2));
            let l1 = len3(sub3(u2, u0));
            let l2 = len3(sub3(u0, u1));
            let theta0 = 2.0 * (0.5 * l0).clamp(-1.0, 1.0).asin();
            let theta1 = 2.0 * (0.5 * l1).clamp(-1.0, 1.0).asin();
            let theta2 = 2.0 * (0.5 * l2).clamp(-1.0, 1.0).asin();
            let half_sum = 0.5 * (theta0 + theta1 + theta2);

            if (std::f64::consts::PI - half_sum).abs() <= 1e-6 {
                let ra = vertex_position(rest_cage_positions, i0);
                let rb = vertex_position(rest_cage_positions, i1);
                let rc = vertex_position(rest_cage_positions, i2);
                if let Some(bary) = barycentric_on_triangle(point, ra, rb, rc) {
                    let da = vertex_position(deformed_cage_positions, i0);
                    let db = vertex_position(deformed_cage_positions, i1);
                    let dc = vertex_position(deformed_cage_positions, i2);
                    exact_tri_pos = Some(add3(
                        scale3(da, bary[0]),
                        add3(scale3(db, bary[1]), scale3(dc, bary[2])),
                    ));
                    break;
                }
                continue;
            }

            let sin_h = half_sum.sin();
            if sin_h.abs() <= 1e-8 {
                continue;
            }
            let sin_t0 = theta0.sin();
            let sin_t1 = theta1.sin();
            let sin_t2 = theta2.sin();
            if sin_t0.abs() <= 1e-8 || sin_t1.abs() <= 1e-8 || sin_t2.abs() <= 1e-8 {
                continue;
            }

            let c0 = (2.0 * sin_h * (half_sum - theta0).sin()) / (sin_t1 * sin_t2) - 1.0;
            let c1 = (2.0 * sin_h * (half_sum - theta1).sin()) / (sin_t2 * sin_t0) - 1.0;
            let c2 = (2.0 * sin_h * (half_sum - theta2).sin()) / (sin_t0 * sin_t1) - 1.0;

            let det_sign = if determinant >= 0.0 { 1.0 } else { -1.0 };
            let s0 = det_sign * (1.0 - c0 * c0).max(0.0).sqrt();
            let s1 = det_sign * (1.0 - c1 * c1).max(0.0).sqrt();
            let s2 = det_sign * (1.0 - c2 * c2).max(0.0).sqrt();
            if s0.abs() <= 1e-7 || s1.abs() <= 1e-7 || s2.abs() <= 1e-7 {
                continue;
            }

            let w0 = (theta0 - c1 * theta2 - c2 * theta1) / (distances[i0] * sin_t1 * s2);
            let w1 = (theta1 - c2 * theta0 - c0 * theta2) / (distances[i1] * sin_t2 * s0);
            let w2 = (theta2 - c0 * theta1 - c1 * theta0) / (distances[i2] * sin_t0 * s1);
            weights[i0] += w0;
            weights[i1] += w1;
            weights[i2] += w2;
        }

        if let Some(exact) = exact_tri_pos {
            bound_count += 1;
            for axis in 0..3 {
                out[vertex * 3 + axis] = exact[axis] as f32;
            }
            continue;
        }

        let winding_number = (winding_sum / (4.0 * std::f64::consts::PI)).abs();
        if !dynamic && winding_number < 0.5 {
            continue;
        }

        let weight_sum: f64 = weights.iter().sum();
        if weight_sum.abs() <= 1e-12 {
            continue;
        }
        bound_count += 1;
        let mut deformed = [0.0f64; 3];
        for c_idx in 0..cage_vertex_count {
            let def_pt = vertex_position(deformed_cage_positions, c_idx);
            deformed = add3(deformed, scale3(def_pt, weights[c_idx]));
        }
        let normalized = scale3(deformed, 1.0 / weight_sum);
        for axis in 0..3 {
            out[vertex * 3 + axis] = normalized[axis] as f32;
        }
    }

    Ok(MeshDeformOutcome { positions: out, bound_count })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bmesh::MeshAttributes;

    fn unit_tetra_cage() -> (Vec<f32>, Vec<u32>) {
        let positions = vec![
            0.0, 2.0, 0.0,
            -2.0, -1.0, 2.0,
            2.0, -1.0, 2.0,
            0.0, -1.0, -2.5,
        ];
        let tris = vec![
            0, 1, 2,
            0, 2, 3,
            0, 3, 1,
            1, 3, 2,
        ];
        (positions, tris)
    }

    #[test]
    fn mesh_deform_reproduces_exact_affine_transform_inside_cage() {
        let mesh = MeshData {
            positions: vec![0.1, 0.2, -0.1, -0.3, -0.2, 0.4],
            face_offsets: vec![0],
            corner_vertices: vec![],
            edge_vertices: vec![],
            corner_edges: vec![],
            attributes: MeshAttributes::default(),
        };
        let (rest_cage, tris) = unit_tetra_cage();
        let mut deformed_cage = Vec::with_capacity(rest_cage.len());
        for chunk in rest_cage.chunks_exact(3) {
            deformed_cage.push(chunk[0] * 1.5 + 0.4 * chunk[1] + 0.7);
            deformed_cage.push(chunk[1] * 0.8 - 0.3);
            deformed_cage.push(chunk[2] * 1.2 - 0.2 * chunk[0] + 0.5);
        }
        let outcome = mesh_deform_evaluate(&mesh, false, &rest_cage, &deformed_cage, &tris).unwrap();
        assert_eq!(outcome.bound_count, 2);
        for v in 0..2 {
            let x = f64::from(mesh.positions[v * 3]);
            let y = f64::from(mesh.positions[v * 3 + 1]);
            let z = f64::from(mesh.positions[v * 3 + 2]);
            let ex = x * 1.5 + 0.4 * y + 0.7;
            let ey = y * 0.8 - 0.3;
            let ez = z * 1.2 - 0.2 * x + 0.5;
            assert!((f64::from(outcome.positions[v * 3]) - ex).abs() < 1e-4);
            assert!((f64::from(outcome.positions[v * 3 + 1]) - ey).abs() < 1e-4);
            assert!((f64::from(outcome.positions[v * 3 + 2]) - ez).abs() < 1e-4);
        }
    }

    #[test]
    fn laplacian_deform_preserves_rest_and_interpolates_anchors() {
        let mesh = MeshData {
            positions: vec![
                -1.0, 0.0, 0.0,
                0.0, 0.0, 0.0,
                1.0, 0.0, 0.0,
                0.0, 1.0, 0.0,
            ],
            face_offsets: vec![0, 3, 6],
            corner_vertices: vec![0, 1, 3, 1, 2, 3],
            edge_vertices: vec![],
            corner_edges: vec![],
            attributes: MeshAttributes::default(),
        };
        let flags = vec![1, 0, 1, 0];
        let mut targets = mesh.positions.clone();
        targets[0 * 3 + 2] = 0.0;
        targets[2 * 3 + 2] = 1.0;
        let outcome = laplacian_deform_mesh(&mesh, 3, 100.0, &flags, &targets).unwrap();
        assert_eq!(outcome.anchor_count, 2);
        assert!(outcome.positions[1 * 3 + 2] > 0.2 && outcome.positions[1 * 3 + 2] < 0.8);
        assert!((outcome.positions[2 * 3 + 2] - 1.0).abs() < 0.05);
    }
}
