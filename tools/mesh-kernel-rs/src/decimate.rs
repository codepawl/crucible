use std::cmp::{Ordering, Reverse};
use std::collections::{BinaryHeap, HashMap, HashSet};

use crate::bmesh::{AttributeBuffer, AttributeColumn, MeshAttributes, MeshData};

const TAG_PREFIX: &str = "tag:";

pub const MIN_DECIMATED_TRIANGLES: usize = 4;
const CONSTRAINT_WEIGHT: f64 = 100.0;
const MINIMUM_NORMAL_AGREEMENT: f64 = 0.2;
const MAXIMUM_DRIFT_IN_EDGE_LENGTHS: f64 = 1.5;
const MAX_EAR_CLIPPING_CORNERS: usize = 4096;

#[derive(Clone, Debug)]
pub struct DecimateResult {
    pub mesh: MeshData,
    pub before: usize,
    pub after: usize,
    pub reached_target: bool,
}

#[derive(Clone, Copy, Debug)]
struct HeapEntry {
    cost: f64,
    first: u32,
    second: u32,
}

impl PartialEq for HeapEntry {
    fn eq(&self, other: &Self) -> bool {
        self.cost == other.cost && self.first == other.first && self.second == other.second
    }
}

impl Eq for HeapEntry {}

impl PartialOrd for HeapEntry {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for HeapEntry {
    fn cmp(&self, other: &Self) -> Ordering {
        self.cost
            .total_cmp(&other.cost)
            .then_with(|| self.first.cmp(&other.first))
            .then_with(|| self.second.cmp(&other.second))
    }
}

fn squared_distance(positions: &[f32], first: usize, second: usize) -> f64 {
    let dx = positions[first * 3] as f64 - positions[second * 3] as f64;
    let dy = positions[first * 3 + 1] as f64 - positions[second * 3 + 1] as f64;
    let dz = positions[first * 3 + 2] as f64 - positions[second * 3 + 2] as f64;
    dx * dx + dy * dy + dz * dz
}

fn face_newell_normal(mesh: &MeshData, start: usize, end: usize) -> [f64; 3] {
    let mut nx = 0.0_f64;
    let mut ny = 0.0_f64;
    let mut nz = 0.0_f64;
    for corner in start..end {
        let next = if corner + 1 == end { start } else { corner + 1 };
        let a = mesh.corner_vertices[corner] as usize * 3;
        let b = mesh.corner_vertices[next] as usize * 3;
        let ax = mesh.positions[a] as f64;
        let ay = mesh.positions[a + 1] as f64;
        let az = mesh.positions[a + 2] as f64;
        let bx = mesh.positions[b] as f64;
        let by = mesh.positions[b + 1] as f64;
        let bz = mesh.positions[b + 2] as f64;
        nx += (ay - by) * (az + bz);
        ny += (az - bz) * (ax + bx);
        nz += (ax - bx) * (ay + by);
    }
    let len = (nx * nx + ny * ny + nz * nz).sqrt();
    if len > 0.0 {
        [nx / len, ny / len, nz / len]
    } else {
        [0.0, 0.0, 0.0]
    }
}

fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn normalize3(v: [f64; 3]) -> [f64; 3] {
    let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if len > 0.0 {
        [v[0] / len, v[1] / len, v[2] / len]
    } else {
        [0.0, 0.0, 0.0]
    }
}

fn triangle_area_2d(first: [f64; 2], second: [f64; 2], third: [f64; 2]) -> f64 {
    (second[0] - first[0]) * (third[1] - first[1]) - (second[1] - first[1]) * (third[0] - first[0])
}

fn point_in_triangle_2d(point: [f64; 2], first: [f64; 2], second: [f64; 2], third: [f64; 2]) -> bool {
    let first_edge = (second[0] - first[0]) * (point[1] - first[1]) - (second[1] - first[1]) * (point[0] - first[0]);
    let second_edge = (third[0] - second[0]) * (point[1] - second[1]) - (third[1] - second[1]) * (point[0] - second[0]);
    let third_edge = (first[0] - third[0]) * (point[1] - third[1]) - (first[1] - third[1]) * (point[0] - third[0]);
    first_edge >= -1e-9 && second_edge >= -1e-9 && third_edge >= -1e-9
}

fn ear_clip_face(mesh: &MeshData, start: usize, end: usize, normal: [f64; 3]) -> Vec<[usize; 3]> {
    let size = end - start;
    let first_v = mesh.corner_vertices[start] as usize * 3;
    let ox = mesh.positions[first_v] as f64;
    let oy = mesh.positions[first_v + 1] as f64;
    let oz = mesh.positions[first_v + 2] as f64;

    let seed = if normal[0].abs() < 0.9 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    let u_axis = normalize3(cross3(seed, normal));
    let v_axis = normalize3(cross3(normal, u_axis));

    let mut points = Vec::with_capacity(size);
    for corner in start..end {
        let vi = mesh.corner_vertices[corner] as usize * 3;
        let dx = mesh.positions[vi] as f64 - ox;
        let dy = mesh.positions[vi + 1] as f64 - oy;
        let dz = mesh.positions[vi + 2] as f64 - oz;
        points.push([
            dx * u_axis[0] + dy * u_axis[1] + dz * u_axis[2],
            dx * v_axis[0] + dy * v_axis[1] + dz * v_axis[2],
        ]);
    }

    let mut remaining: Vec<usize> = (0..size).collect();
    let mut signed_area = 0.0_f64;
    for i in 0..size {
        let next = (i + 1) % size;
        signed_area += points[i][0] * points[next][1] - points[next][0] * points[i][1];
    }
    if signed_area < 0.0 {
        remaining.reverse();
    }

    let mut out = Vec::with_capacity(size - 2);
    let mut limit = size * size;
    while remaining.len() > 3 && limit > 0 {
        limit -= 1;
        let mut clipped = false;
        let count = remaining.len();
        for i in 0..count {
            let prev_idx = remaining[(i + count - 1) % count];
            let curr_idx = remaining[i];
            let next_idx = remaining[(i + 1) % count];
            let prev_point = points[prev_idx];
            let curr_point = points[curr_idx];
            let next_point = points[next_idx];
            if triangle_area_2d(prev_point, curr_point, next_point) <= 1e-12 {
                continue;
            }
            let mut empty = true;
            for &other_idx in &remaining {
                if other_idx == prev_idx || other_idx == curr_idx || other_idx == next_idx {
                    continue;
                }
                if point_in_triangle_2d(points[other_idx], prev_point, curr_point, next_point) {
                    empty = false;
                    break;
                }
            }
            if !empty {
                continue;
            }
            out.push([start + prev_idx, start + curr_idx, start + next_idx]);
            remaining.remove(i);
            clipped = true;
            break;
        }
        if !clipped {
            break;
        }
    }
    while remaining.len() >= 3 {
        let last = remaining.len() - 1;
        out.push([start + remaining[0], start + remaining[1], start + remaining[2]]);
        if last == 2 {
            break;
        }
        remaining.remove(1);
    }
    out
}

pub fn triangulate_mesh_with_faces(mesh: &MeshData) -> Result<(Vec<u32>, Vec<usize>), String> {
    let face_count = mesh.face_count();
    let mut triangle_count = 0usize;
    for face in 0..face_count {
        let size = mesh.face_offsets[face + 1] as usize - mesh.face_offsets[face] as usize;
        if size < 3 {
            return Err(format!("Face {face} has fewer than 3 corners."));
        }
        if size > MAX_EAR_CLIPPING_CORNERS {
            return Err(format!(
                "Face {face} has {size} corners; triangulation supports {MAX_EAR_CLIPPING_CORNERS}."
            ));
        }
        triangle_count += size - 2;
    }

    let mut triangle_corners = Vec::with_capacity(triangle_count * 3);
    let mut triangle_faces = Vec::with_capacity(triangle_count);

    for face in 0..face_count {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        let size = end - start;
        if size == 3 {
            triangle_corners.extend_from_slice(&[start as u32, (start + 1) as u32, (start + 2) as u32]);
            triangle_faces.push(face);
        } else if size == 4 {
            let v0 = mesh.corner_vertices[start] as usize;
            let v1 = mesh.corner_vertices[start + 1] as usize;
            let v2 = mesh.corner_vertices[start + 2] as usize;
            let v3 = mesh.corner_vertices[start + 3] as usize;
            let first_diag = squared_distance(&mesh.positions, v0, v2);
            let second_diag = squared_distance(&mesh.positions, v1, v3);
            if first_diag <= second_diag {
                triangle_corners.extend_from_slice(&[
                    start as u32,
                    (start + 1) as u32,
                    (start + 2) as u32,
                    start as u32,
                    (start + 2) as u32,
                    (start + 3) as u32,
                ]);
            } else {
                triangle_corners.extend_from_slice(&[
                    start as u32,
                    (start + 1) as u32,
                    (start + 3) as u32,
                    (start + 1) as u32,
                    (start + 2) as u32,
                    (start + 3) as u32,
                ]);
            }
            triangle_faces.push(face);
            triangle_faces.push(face);
        } else {
            let normal = face_newell_normal(mesh, start, end);
            for tri in ear_clip_face(mesh, start, end, normal) {
                triangle_corners.extend_from_slice(&[tri[0] as u32, tri[1] as u32, tri[2] as u32]);
                triangle_faces.push(face);
            }
        }
    }

    Ok((triangle_corners, triangle_faces))
}

#[inline]
fn add_plane(
    quadrics: &mut [f64],
    vertex: usize,
    nx: f64,
    ny: f64,
    nz: f64,
    plane_offset: f64,
    weight: f64,
) {
    let base = vertex * 10;
    quadrics[base] += weight * nx * nx;
    quadrics[base + 1] += weight * nx * ny;
    quadrics[base + 2] += weight * nx * nz;
    quadrics[base + 3] += weight * nx * plane_offset;
    quadrics[base + 4] += weight * ny * ny;
    quadrics[base + 5] += weight * ny * nz;
    quadrics[base + 6] += weight * ny * plane_offset;
    quadrics[base + 7] += weight * nz * nz;
    quadrics[base + 8] += weight * nz * plane_offset;
    quadrics[base + 9] += weight * plane_offset * plane_offset;
}

#[inline]
fn quadric_error(quadric: &[f64], x: f64, y: f64, z: f64) -> f64 {
    quadric[0] * x * x
        + 2.0 * quadric[1] * x * y
        + 2.0 * quadric[2] * x * z
        + 2.0 * quadric[3] * x
        + quadric[4] * y * y
        + 2.0 * quadric[5] * y * z
        + 2.0 * quadric[6] * y
        + quadric[7] * z * z
        + 2.0 * quadric[8] * z
        + quadric[9]
}

fn optimal_point(quadric: &[f64; 10]) -> Option<[f64; 3]> {
    let [aa, ab, ac, ad, bb, bc, bd, cc, cd, _] = *quadric;
    let determinant = aa * (bb * cc - bc * bc) - ab * (ab * cc - bc * ac) + ac * (ab * bc - bb * ac);
    let scale = aa.abs() * bb.abs() * cc.abs();
    if determinant.abs() <= 1e-9 * scale || scale == 0.0 {
        return None;
    }
    let x = -(ad * (bb * cc - bc * bc) - ab * (bd * cc - bc * cd) + ac * (bd * bc - bb * cd)) / determinant;
    let y = -(aa * (bd * cc - bc * cd) - ad * (ab * cc - bc * ac) + ac * (ab * cd - bd * ac)) / determinant;
    let z = -(aa * (bb * cd - bd * bc) - ab * (ab * cd - bd * ac) + ad * (ab * bc - bb * ac)) / determinant;
    if x.is_finite() && y.is_finite() && z.is_finite() {
        Some([x, y, z])
    } else {
        None
    }
}

#[inline]
fn edge_key(first: u32, second: u32, vertex_count: usize) -> u64 {
    let a = first.min(second) as u64;
    let b = first.max(second) as u64;
    a * vertex_count as u64 + b
}

fn attribute_nonzero(column: &AttributeColumn, index: usize) -> bool {
    let offset = index * column.size;
    match &column.buffer {
        AttributeBuffer::Uint8(v) => v.get(offset).copied().unwrap_or(0) != 0,
        AttributeBuffer::Uint16(v) => v.get(offset).copied().unwrap_or(0) != 0,
        AttributeBuffer::Uint32(v) => v.get(offset).copied().unwrap_or(0) != 0,
        AttributeBuffer::Int32(v) => v.get(offset).copied().unwrap_or(0) != 0,
        AttributeBuffer::Float32(v) => v.get(offset).copied().unwrap_or(0.0) != 0.0,
    }
}

fn face_signatures(mesh: &MeshData) -> Vec<u64> {
    let mut tag_columns: Vec<&AttributeColumn> = mesh
        .attributes
        .face
        .iter()
        .filter(|col| col.name.starts_with(TAG_PREFIX))
        .collect();
    tag_columns.sort_by(|a, b| a.name.cmp(&b.name));
    let mut signatures = Vec::with_capacity(mesh.face_count());
    for face in 0..mesh.face_count() {
        let mut sig = 0_u64;
        for (index, col) in tag_columns.iter().enumerate() {
            let bit = if attribute_nonzero(col, face) { (index + 1) as u64 } else { 0 };
            sig = sig.wrapping_mul(1315423911).wrapping_add(bit);
        }
        signatures.push(sig);
    }
    signatures
}

struct CollapseState<'mesh> {
    mesh: &'mesh MeshData,
    vertex_count: usize,
    positions: Vec<f64>,
    triangle_count: usize,
    source_faces: Vec<usize>,
    triangles: Vec<u32>,
    alive: Vec<bool>,
    alive_count: usize,
    vertex_alive: Vec<bool>,
    vertex_triangles: Vec<Vec<usize>>,
    quadrics: Vec<f64>,
    constrained_vertex: Vec<bool>,
    constraint_edges: HashSet<u64>,
}

impl<'mesh> CollapseState<'mesh> {
    fn new(mesh: &'mesh MeshData) -> Result<Self, String> {
        let (triangle_corners, source_faces) = triangulate_mesh_with_faces(mesh)?;
        let triangle_count = source_faces.len();
        let triangles: Vec<u32> = triangle_corners
            .into_iter()
            .map(|corner| mesh.corner_vertices[corner as usize])
            .collect();
        let vertex_count = mesh.vertex_count();
        let positions: Vec<f64> = mesh.positions.iter().map(|&value| value as f64).collect();
        let mut vertex_triangles = vec![Vec::new(); vertex_count];
        for (tri, chunk) in triangles.chunks_exact(3).enumerate() {
            for &vertex in chunk {
                vertex_triangles[vertex as usize].push(tri);
            }
        }
        let mut state = Self {
            mesh,
            vertex_count,
            positions,
            triangle_count,
            source_faces,
            triangles,
            alive: vec![true; triangle_count],
            alive_count: triangle_count,
            vertex_alive: vec![true; vertex_count],
            vertex_triangles,
            quadrics: vec![0.0_f64; vertex_count * 10],
            constrained_vertex: vec![false; vertex_count],
            constraint_edges: HashSet::new(),
        };
        state.build_quadrics();
        Ok(state)
    }

    fn triangle_normal_raw(&self, triangle: usize, replaced: Option<(u32, [f64; 3])>) -> [f64; 3] {
        let mut pts = [[0.0_f64; 3]; 3];
        for corner in 0..3 {
            let vertex = self.triangles[triangle * 3 + corner];
            pts[corner] = match replaced {
                Some((rep_v, rep_p)) if vertex == rep_v => rep_p,
                _ => {
                    let base = vertex as usize * 3;
                    [self.positions[base], self.positions[base + 1], self.positions[base + 2]]
                }
            };
        }
        let ux = pts[1][0] - pts[0][0];
        let uy = pts[1][1] - pts[0][1];
        let uz = pts[1][2] - pts[0][2];
        let vx = pts[2][0] - pts[0][0];
        let vy = pts[2][1] - pts[0][1];
        let vz = pts[2][2] - pts[0][2];
        [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
    }

    fn build_quadrics(&mut self) {
        let signatures = face_signatures(self.mesh);
        let mut edge_faces: HashMap<u64, Vec<usize>> = HashMap::new();
        for triangle in 0..self.triangle_count {
            let normal = self.triangle_normal_raw(triangle, None);
            let length = (normal[0] * normal[0] + normal[1] * normal[1] + normal[2] * normal[2]).sqrt();
            if length > 0.0 {
                let ux = normal[0] / length;
                let uy = normal[1] / length;
                let uz = normal[2] / length;
                let first = self.triangles[triangle * 3] as usize * 3;
                let plane_dist = -(ux * self.positions[first] + uy * self.positions[first + 1] + uz * self.positions[first + 2]);
                let weight = length * 0.5;
                for corner in 0..3 {
                    let v = self.triangles[triangle * 3 + corner] as usize;
                    add_plane(&mut self.quadrics, v, ux, uy, uz, plane_dist, weight);
                }
            }
            for corner in 0..3 {
                let a = self.triangles[triangle * 3 + corner];
                let b = self.triangles[triangle * 3 + (corner + 1) % 3];
                let key = edge_key(a, b, self.vertex_count);
                edge_faces.entry(key).or_default().push(triangle);
            }
        }
        for (key, triangles) in edge_faces {
            let first_sig = signatures[self.source_faces[triangles[0]]];
            let same_sig = triangles.iter().all(|&tri| signatures[self.source_faces[tri]] == first_sig);
            if triangles.len() == 2 && same_sig {
                continue;
            }
            self.constraint_edges.insert(key);
            let first = (key / self.vertex_count as u64) as usize;
            let second = (key % self.vertex_count as u64) as usize;
            self.constrained_vertex[first] = true;
            self.constrained_vertex[second] = true;
            for triangle in triangles {
                self.add_constraint_plane(first, second, triangle);
            }
        }
    }

    fn add_constraint_plane(&mut self, first: usize, second: usize, triangle: usize) {
        let ex = self.positions[second * 3] - self.positions[first * 3];
        let ey = self.positions[second * 3 + 1] - self.positions[first * 3 + 1];
        let ez = self.positions[second * 3 + 2] - self.positions[first * 3 + 2];
        let face = self.triangle_normal_raw(triangle, None);
        let nx = ey * face[2] - ez * face[1];
        let ny = ez * face[0] - ex * face[2];
        let nz = ex * face[1] - ey * face[0];
        let len = (nx * nx + ny * ny + nz * nz).sqrt();
        if len == 0.0 {
            return;
        }
        let ux = nx / len;
        let uy = ny / len;
        let uz = nz / len;
        let plane_offset = -(ux * self.positions[first * 3] + uy * self.positions[first * 3 + 1] + uz * self.positions[first * 3 + 2]);
        let weight = CONSTRAINT_WEIGHT * (ex * ex + ey * ey + ez * ez);
        add_plane(&mut self.quadrics, first, ux, uy, uz, plane_offset, weight);
        add_plane(&mut self.quadrics, second, ux, uy, uz, plane_offset, weight);
    }

    fn neighbors(&self, vertex: u32) -> Vec<u32> {
        let mut out = Vec::new();
        for &tri in &self.vertex_triangles[vertex as usize] {
            for corner in 0..3 {
                let v = self.triangles[tri * 3 + corner];
                if v != vertex && !out.contains(&v) {
                    out.push(v);
                }
            }
        }
        out
    }

    fn choose_target(&self, first: u32, second: u32, first_constrained: bool, second_constrained: bool) -> ([f64; 3], f64) {
        let mut combined = [0.0_f64; 10];
        let f_base = first as usize * 10;
        let s_base = second as usize * 10;
        for slot in 0..10 {
            combined[slot] = self.quadrics[f_base + slot] + self.quadrics[s_base + slot];
        }
        let p0 = [
            self.positions[first as usize * 3],
            self.positions[first as usize * 3 + 1],
            self.positions[first as usize * 3 + 2],
        ];
        let p1 = [
            self.positions[second as usize * 3],
            self.positions[second as usize * 3 + 1],
            self.positions[second as usize * 3 + 2],
        ];
        let mut candidates = Vec::with_capacity(4);
        if first_constrained != second_constrained {
            candidates.push(if first_constrained { p0 } else { p1 });
        } else {
            let mid = [
                (p0[0] + p1[0]) * 0.5,
                (p0[1] + p1[1]) * 0.5,
                (p0[2] + p1[2]) * 0.5,
            ];
            candidates.push(p0);
            candidates.push(p1);
            candidates.push(mid);
            if !first_constrained {
                if let Some(opt) = optimal_point(&combined) {
                    let drift = ((opt[0] - mid[0]).powi(2) + (opt[1] - mid[1]).powi(2) + (opt[2] - mid[2]).powi(2)).sqrt();
                    let edge_len = ((p0[0] - p1[0]).powi(2) + (p0[1] - p1[1]).powi(2) + (p0[2] - p1[2]).powi(2)).sqrt();
                    if drift <= MAXIMUM_DRIFT_IN_EDGE_LENGTHS * edge_len {
                        candidates.push(opt);
                    }
                }
            }
        }
        let mut best_point = candidates[0];
        let mut best_cost = f64::INFINITY;
        for point in candidates {
            let cost = quadric_error(&combined, point[0], point[1], point[2]).max(0.0);
            if cost < best_cost {
                best_cost = cost;
                best_point = point;
            }
        }
        (best_point, best_cost)
    }

    fn keeps_orientation(&self, first: u32, second: u32, shared: &[usize], point: [f64; 3]) -> bool {
        for vertex in [first, second] {
            for &tri in &self.vertex_triangles[vertex as usize] {
                if shared.contains(&tri) {
                    continue;
                }
                let before = self.triangle_normal_raw(tri, None);
                let after = self.triangle_normal_raw(tri, Some((vertex, point)));
                let len_before = (before[0] * before[0] + before[1] * before[1] + before[2] * before[2]).sqrt();
                let len_after = (after[0] * after[0] + after[1] * after[1] + after[2] * after[2]).sqrt();
                let lengths = len_before * len_after;
                if lengths == 0.0 {
                    return false;
                }
                let agreement = (before[0] * after[0] + before[1] * after[1] + before[2] * after[2]) / lengths;
                if agreement < MINIMUM_NORMAL_AGREEMENT {
                    return false;
                }
            }
        }
        true
    }

    fn evaluate(&self, first: u32, second: u32) -> Option<([f64; 3], f64)> {
        let mut shared = Vec::with_capacity(2);
        for &tri in &self.vertex_triangles[first as usize] {
            if self.vertex_triangles[second as usize].contains(&tri) {
                shared.push(tri);
            }
        }
        if shared.is_empty() {
            return None;
        }
        let first_constrained = self.constrained_vertex[first as usize];
        let second_constrained = self.constrained_vertex[second as usize];
        if first_constrained
            && second_constrained
            && !self.constraint_edges.contains(&edge_key(first, second, self.vertex_count))
        {
            return None;
        }
        let second_neighbors = self.neighbors(second);
        let first_neighbors = self.neighbors(first);
        let common_count = first_neighbors.iter().filter(|v| second_neighbors.contains(v)).count();
        if common_count != shared.len() {
            return None;
        }
        let (point, cost) = self.choose_target(first, second, first_constrained, second_constrained);
        if !self.keeps_orientation(first, second, &shared, point) {
            return None;
        }
        Some((point, cost))
    }

    fn drop_triangle(&mut self, vertex: u32, triangle: usize) {
        let list = &mut self.vertex_triangles[vertex as usize];
        if let Some(pos) = list.iter().position(|&item| item == triangle) {
            list.swap_remove(pos);
        }
    }

    fn move_constraint_edges(&mut self, first: u32, second: u32) {
        if !self.constrained_vertex[second as usize] {
            return;
        }
        for other in self.neighbors(second) {
            let key = edge_key(second, other, self.vertex_count);
            if self.constraint_edges.remove(&key) && other != first {
                self.constraint_edges.insert(edge_key(first, other, self.vertex_count));
            }
        }
    }

    fn collapse(&mut self, first: u32, second: u32, point: [f64; 3]) {
        let incident = std::mem::take(&mut self.vertex_triangles[second as usize]);
        for tri in incident {
            let base = tri * 3;
            let corners = [self.triangles[base], self.triangles[base + 1], self.triangles[base + 2]];
            if corners.contains(&first) {
                self.alive[tri] = false;
                self.alive_count -= 1;
                for v in corners {
                    self.drop_triangle(v, tri);
                }
                continue;
            }
            for offset in 0..3 {
                if self.triangles[base + offset] == second {
                    self.triangles[base + offset] = first;
                    break;
                }
            }
            self.vertex_triangles[first as usize].push(tri);
        }
        self.move_constraint_edges(first, second);
        let f_pos = first as usize * 3;
        self.positions[f_pos] = point[0];
        self.positions[f_pos + 1] = point[1];
        self.positions[f_pos + 2] = point[2];
        let f_q = first as usize * 10;
        let s_q = second as usize * 10;
        for slot in 0..10 {
            self.quadrics[f_q + slot] += self.quadrics[s_q + slot];
        }
        self.constrained_vertex[first as usize] |= self.constrained_vertex[second as usize];
        self.vertex_alive[second as usize] = false;
    }

    fn has_triangle_on_other_side(&self, first: u32, second: u32, triangle: usize) -> bool {
        self.vertex_triangles[first as usize]
            .iter()
            .any(|&other| other != triangle && self.vertex_triangles[second as usize].contains(&other))
    }

    fn run(&mut self, target_triangles: usize) {
        let mut heap: BinaryHeap<Reverse<HeapEntry>> = BinaryHeap::new();
        for tri in 0..self.triangle_count {
            for corner in 0..3 {
                let first = self.triangles[tri * 3 + corner];
                let second = self.triangles[tri * 3 + (corner + 1) % 3];
                if first < second || !self.has_triangle_on_other_side(first, second, tri) {
                    let fc = self.constrained_vertex[first as usize];
                    let sc = self.constrained_vertex[second as usize];
                    if fc && sc && !self.constraint_edges.contains(&edge_key(first, second, self.vertex_count)) {
                        continue;
                    }
                    let (_, cost) = self.choose_target(first, second, fc, sc);
                    if cost.is_finite() {
                        heap.push(Reverse(HeapEntry { cost, first, second }));
                    }
                }
            }
        }

        while self.alive_count > target_triangles {
            let Some(Reverse(entry)) = heap.pop() else {
                break;
            };
            if !self.vertex_alive[entry.first as usize] || !self.vertex_alive[entry.second as usize] {
                continue;
            }
            let Some((point, current_cost)) = self.evaluate(entry.first, entry.second) else {
                continue;
            };
            if current_cost > entry.cost * 1.0001 + 1e-18 {
                if current_cost.is_finite() {
                    heap.push(Reverse(HeapEntry {
                        cost: current_cost,
                        first: entry.first,
                        second: entry.second,
                    }));
                }
                continue;
            }
            self.collapse(entry.first, entry.second, point);
            let neighbors = self.neighbors(entry.first);
            let fc = self.constrained_vertex[entry.first as usize];
            for neighbor in neighbors {
                let sc = self.constrained_vertex[neighbor as usize];
                if fc && sc && !self.constraint_edges.contains(&edge_key(entry.first, neighbor, self.vertex_count)) {
                    continue;
                }
                let (_, cost) = self.choose_target(entry.first, neighbor, fc, sc);
                if cost.is_finite() {
                    heap.push(Reverse(HeapEntry {
                        cost,
                        first: entry.first,
                        second: neighbor,
                    }));
                }
            }
        }
    }

    fn build_output(&self) -> MeshData {
        let mut vertex_map = vec![-1_i32; self.vertex_count];
        let mut kept_triangles = Vec::with_capacity(self.alive_count);
        for tri in 0..self.triangle_count {
            if self.alive[tri] {
                kept_triangles.push(tri);
            }
        }
        let mut out_positions = Vec::new();
        let mut corner_vertices = vec![0_u32; kept_triangles.len() * 3];
        for (slot, &tri) in kept_triangles.iter().enumerate() {
            for corner in 0..3 {
                let v = self.triangles[tri * 3 + corner] as usize;
                if vertex_map[v] < 0 {
                    let mapped = (out_positions.len() / 3) as i32;
                    vertex_map[v] = mapped;
                    out_positions.push(self.positions[v * 3] as f32);
                    out_positions.push(self.positions[v * 3 + 1] as f32);
                    out_positions.push(self.positions[v * 3 + 2] as f32);
                }
                corner_vertices[slot * 3 + corner] = vertex_map[v] as u32;
            }
        }
        let face_offsets: Vec<u32> = (0..=kept_triangles.len()).map(|i| (i * 3) as u32).collect();
        let mut face_attrs = Vec::new();
        for col in &self.mesh.attributes.face {
            if !col.name.starts_with(TAG_PREFIX) {
                continue;
            }
            let data: Vec<u8> = kept_triangles
                .iter()
                .map(|&tri| if attribute_nonzero(col, self.source_faces[tri]) { 1 } else { 0 })
                .collect();
            face_attrs.push(AttributeColumn {
                name: col.name.clone(),
                size: 1,
                buffer: AttributeBuffer::Uint8(data),
            });
        }
        MeshData {
            positions: out_positions,
            face_offsets,
            corner_vertices,
            edge_vertices: Vec::new(),
            corner_edges: Vec::new(),
            attributes: MeshAttributes {
                point: Vec::new(),
                edge: Vec::new(),
                face: face_attrs,
                corner: Vec::new(),
            },
        }
    }
}

pub fn decimate_collapse(mesh: &MeshData, ratio: f64) -> Result<DecimateResult, String> {
    if !ratio.is_finite() || ratio <= 0.0 || ratio > 1.0 {
        return Err("ratio must be above 0 and at most 1.".to_string());
    }
    let mut state = CollapseState::new(mesh)?;
    let before = state.alive_count;
    let target = MIN_DECIMATED_TRIANGLES.max((before as f64 * ratio).ceil() as usize);
    state.run(target);
    let reduced = state.build_output();
    let after = reduced.face_count();
    Ok(DecimateResult {
        mesh: reduced,
        before,
        after,
        reached_target: after <= target,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::subdivide::subdivide_mesh;

    fn unit_cube() -> MeshData {
        MeshData {
            positions: vec![
                -0.5, -0.5, -0.5,
                 0.5, -0.5, -0.5,
                 0.5,  0.5, -0.5,
                -0.5,  0.5, -0.5,
                -0.5, -0.5,  0.5,
                 0.5, -0.5,  0.5,
                 0.5,  0.5,  0.5,
                -0.5,  0.5,  0.5,
            ],
            face_offsets: vec![0, 4, 8, 12, 16, 20, 24],
            corner_vertices: vec![
                0, 3, 2, 1,
                4, 5, 6, 7,
                0, 1, 5, 4,
                1, 2, 6, 5,
                2, 3, 7, 6,
                3, 0, 4, 7,
            ],
            edge_vertices: Vec::new(),
            corner_edges: Vec::new(),
            attributes: MeshAttributes::default(),
        }
    }

    #[test]
    fn decimates_subdivided_sphere_to_target_ratio_and_keeps_tags() {
        let mut cube = unit_cube();
        cube.attributes.face.push(AttributeColumn {
            name: "tag:top".to_string(),
            size: 1,
            buffer: AttributeBuffer::Uint8(vec![0, 1, 0, 0, 0, 0]),
        });
        let high = subdivide_mesh(&cube, 3, &[]).expect("subdivide");
        let outcome = decimate_collapse(&high, 0.25).expect("decimate");
        assert!(outcome.reached_target);
        assert!(outcome.after < outcome.before);
        assert!(outcome.after >= MIN_DECIMATED_TRIANGLES);
        let top_col = outcome
            .mesh
            .attributes
            .face
            .iter()
            .find(|column| column.name == "tag:top")
            .expect("tag kept");
        if let AttributeBuffer::Uint8(flags) = &top_col.buffer {
            assert!(flags.iter().any(|&flag| flag == 1));
        }
    }
}
