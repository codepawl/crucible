use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};

use crate::bmesh::{derive_edges, MeshAttributes, MeshData};
use crate::bvh::{build_triangle_bvh, TriangleBvh};
use crate::decimate::triangulate_mesh_with_faces;
use crate::soup_field::{sample_soup_distances, solve_soup_hermite_cell_point, SoupFieldKind};

pub const MAX_REMESH_RESOLUTION: usize = 256;
pub const MAX_REMESH_CELLS: usize = 16_777_216;
pub(crate) const BAND_VOXELS: isize = 2;
pub(crate) const PADDING_VOXELS: usize = 3;
pub(crate) const OUTER_LAYER: isize = 1;
pub(crate) const SURFACE_TOLERANCE: f64 = 1e-3;
const SPLIT_PULL: f64 = 0.1;
const TAUBIN_LAMBDA: f64 = 0.5;
const TAUBIN_MU: f64 = -0.53;

const CELL_CORNERS: [[usize; 3]; 8] = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [1, 1, 0],
    [0, 0, 1],
    [1, 0, 1],
    [0, 1, 1],
    [1, 1, 1],
];

const CELL_EDGES: [[usize; 2]; 12] = [
    [0, 1],
    [2, 3],
    [4, 5],
    [6, 7],
    [0, 2],
    [1, 3],
    [4, 6],
    [5, 7],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
];

const AXIS_BASES: [[usize; 2]; 3] = [[1, 2], [2, 0], [0, 1]];
const QUAD_OFFSETS: [[isize; 2]; 4] = [[-1, -1], [0, -1], [0, 0], [-1, 0]];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum RemeshMode {
    Voxel = 0,
    Blocks = 1,
    Smooth = 2,
    Sharp = 3,
    Soup = 4,
}

impl RemeshMode {
    pub fn from_byte(byte: u8) -> Result<Self, String> {
        match byte {
            0 => Ok(RemeshMode::Voxel),
            1 => Ok(RemeshMode::Blocks),
            2 => Ok(RemeshMode::Smooth),
            3 => Ok(RemeshMode::Sharp),
            4 => Ok(RemeshMode::Soup),
            other => Err(format!("Unknown remesh mode id {other}.")),
        }
    }
}

#[derive(Clone, Debug)]
pub struct RemeshResult {
    pub mesh: MeshData,
    pub voxel_size: f64,
    pub cells: usize,
}

pub(crate) struct RemeshGrid {
    pub(crate) edge: f64,
    pub(crate) points: [usize; 3],
    pub(crate) cells: usize,
    pub(crate) origin: [f64; 3],
}

fn validate_closed_outward(mesh: &MeshData) -> Result<(), String> {
    let (_, corner_edges) = if !mesh.edge_vertices.is_empty() && mesh.corner_edges.len() == mesh.corner_count() {
        (mesh.edge_vertices.clone(), mesh.corner_edges.clone())
    } else {
        derive_edges(mesh.vertex_count(), &mesh.face_offsets, &mesh.corner_vertices)
    };
    let edge_count = if corner_edges.is_empty() {
        0
    } else {
        (*corner_edges.iter().max().unwrap_or(&0) as usize) + 1
    };
    let mut edge_uses = vec![0_u32; edge_count];
    for &edge in &corner_edges {
        edge_uses[edge as usize] += 1;
    }
    for &count in &edge_uses {
        if count != 2 {
            return Err("remesh needs a closed surface: every edge must join exactly two faces. Run fill_holes first.".to_string());
        }
    }
    let mut volume = 0.0_f64;
    for face in 0..mesh.face_count() {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        let anchor = mesh.corner_vertices[start] as usize * 3;
        let ax = mesh.positions[anchor] as f64;
        let ay = mesh.positions[anchor + 1] as f64;
        let az = mesh.positions[anchor + 2] as f64;
        for corner in (start + 1)..(end.saturating_sub(1)) {
            let b_offset = mesh.corner_vertices[corner] as usize * 3;
            let c_offset = mesh.corner_vertices[corner + 1] as usize * 3;
            let bx = mesh.positions[b_offset] as f64;
            let by = mesh.positions[b_offset + 1] as f64;
            let bz = mesh.positions[b_offset + 2] as f64;
            let cx = mesh.positions[c_offset] as f64;
            let cy = mesh.positions[c_offset + 1] as f64;
            let cz = mesh.positions[c_offset + 2] as f64;
            volume += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6.0;
        }
    }
    if volume < 0.0 {
        return Err("remesh needs outward-facing normals: inverted surface detected. Run recalc_normals first.".to_string());
    }
    Ok(())
}

fn compute_grid(
    mesh: &MeshData,
    mode: RemeshMode,
    voxel_size: Option<f64>,
    resolution: Option<f64>,
    shell_thickness: f64,
) -> Result<RemeshGrid, String> {
    if mesh.positions.is_empty() {
        return Err("remesh needs a mesh with volume.".to_string());
    }
    let mut min_bound = [f64::INFINITY; 3];
    let mut max_bound = [f64::NEG_INFINITY; 3];
    for chunk in mesh.positions.chunks_exact(3) {
        for axis in 0..3 {
            let value = chunk[axis] as f64;
            min_bound[axis] = min_bound[axis].min(value);
            max_bound[axis] = max_bound[axis].max(value);
        }
    }
    let extent = [
        max_bound[0] - min_bound[0],
        max_bound[1] - min_bound[1],
        max_bound[2] - min_bound[2],
    ];
    let longest = extent[0].max(extent[1]).max(extent[2]);
    if !(longest > 0.0) {
        return Err("remesh needs a mesh with volume.".to_string());
    }
    let edge = match (voxel_size, resolution) {
        (Some(size), None) => {
            if !size.is_finite() || size <= 0.0 {
                return Err("remesh: voxelSize must be a positive number.".to_string());
            }
            size
        }
        (None, Some(res)) => {
            if !res.is_finite() || res <= 0.0 {
                return Err("remesh: resolution must be a positive number.".to_string());
            }
            longest / res
        }
        _ => return Err("remesh takes either voxelSize or resolution.".to_string()),
    };
    let padding = if mode == RemeshMode::Soup && shell_thickness > 0.0 {
        PADDING_VOXELS.max(((0.5 * shell_thickness) / edge).ceil() as usize + 2)
    } else {
        PADDING_VOXELS
    };
    let mut points = [0usize; 3];
    for axis in 0..3 {
        points[axis] = (extent[axis] / edge).ceil() as usize + 1 + padding * 2;
    }
    let cells = (points[0] - 1)
        .checked_mul(points[1] - 1)
        .and_then(|value| value.checked_mul(points[2] - 1))
        .unwrap_or(usize::MAX);
    if longest / edge > MAX_REMESH_RESOLUTION as f64 || cells > MAX_REMESH_CELLS {
        return Err(format!(
            "remesh would use {cells} cells and {} along the longest side, over the limits of {MAX_REMESH_CELLS} cells and {MAX_REMESH_RESOLUTION} per side. Use a larger voxelSize or a lower resolution.",
            (longest / edge).ceil() as usize
        ));
    }
    let origin = [
        min_bound[0] - padding as f64 * edge,
        min_bound[1] - padding as f64 * edge,
        min_bound[2] - padding as f64 * edge,
    ];
    Ok(RemeshGrid { edge, points, cells, origin })
}

fn mark_band(positions: &[f64], indices: &[u32], grid: &RemeshGrid) -> Vec<u8> {
    let [points_x, points_y, points_z] = grid.points;
    let mut marked = vec![0_u8; points_x * points_y * points_z];
    let limit = [
        points_x as isize - 1 - OUTER_LAYER,
        points_y as isize - 1 - OUTER_LAYER,
        points_z as isize - 1 - OUTER_LAYER,
    ];
    for tri in indices.chunks_exact(3) {
        let mut low = [0isize; 3];
        let mut high = [0isize; 3];
        for axis in 0..3 {
            let v0 = positions[tri[0] as usize * 3 + axis];
            let v1 = positions[tri[1] as usize * 3 + axis];
            let v2 = positions[tri[2] as usize * 3 + axis];
            let min_val = v0.min(v1).min(v2);
            let max_val = v0.max(v1).max(v2);
            let raw_low = ((min_val - grid.origin[axis]) / grid.edge).floor() as isize - BAND_VOXELS;
            let raw_high = ((max_val - grid.origin[axis]) / grid.edge).ceil() as isize + BAND_VOXELS;
            low[axis] = raw_low.max(OUTER_LAYER).min(limit[axis]);
            high[axis] = raw_high.max(low[axis]).min(limit[axis]);
        }
        for gz in low[2]..=high[2] {
            for gy in low[1]..=high[1] {
                let row = (gz as usize * points_y + gy as usize) * points_x;
                for gx in low[0]..=high[0] {
                    marked[row + gx as usize] = 1;
                }
            }
        }
    }
    marked
}

fn flood_outside(marked: &[u8], points: [usize; 3]) -> Vec<u8> {
    let [points_x, points_y, points_z] = points;
    let mut outside = vec![0_u8; marked.len()];
    let mut stack = vec![0usize];
    outside[0] = 1;
    let strides = [1usize, points_x, points_x * points_y];
    while let Some(point) = stack.pop() {
        let coords = [
            point % points_x,
            (point / points_x) % points_y,
            point / (points_x * points_y),
        ];
        for axis in 0..3 {
            let coord = coords[axis];
            if coord > 0 {
                let neighbor = point - strides[axis];
                if marked[neighbor] == 0 && outside[neighbor] == 0 {
                    outside[neighbor] = 1;
                    stack.push(neighbor);
                }
            }
            if coord + 1 < [points_x, points_y, points_z][axis] {
                let neighbor = point + strides[axis];
                if marked[neighbor] == 0 && outside[neighbor] == 0 {
                    outside[neighbor] = 1;
                    stack.push(neighbor);
                }
            }
        }
    }
    outside
}

#[derive(Clone, Copy)]
pub(crate) struct HeapNode {
    pub(crate) distance_sq: f64,
    pub(crate) node: usize,
}

impl PartialEq for HeapNode {
    fn eq(&self, other: &Self) -> bool {
        self.distance_sq == other.distance_sq && self.node == other.node
    }
}

impl Eq for HeapNode {}

impl PartialOrd for HeapNode {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for HeapNode {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .distance_sq
            .total_cmp(&self.distance_sq)
            .then_with(|| self.node.cmp(&other.node))
    }
}

#[inline]
pub(crate) fn point_box_distance_sq(point: [f64; 3], bounds: &[f64], offset: usize) -> f64 {
    let mut dist_sq = 0.0_f64;
    for axis in 0..3 {
        let coord = point[axis];
        if coord < bounds[offset + axis] {
            let delta = bounds[offset + axis] - coord;
            dist_sq += delta * delta;
        } else if coord > bounds[offset + 3 + axis] {
            let delta = coord - bounds[offset + 3 + axis];
            dist_sq += delta * delta;
        }
    }
    dist_sq
}

#[inline]
pub(crate) fn closest_point_on_triangle(point: [f64; 3], tri: [[f64; 3]; 3]) -> [f64; 3] {
    let [first, second, third] = tri;
    let ab = [second[0] - first[0], second[1] - first[1], second[2] - first[2]];
    let ac = [third[0] - first[0], third[1] - first[1], third[2] - first[2]];
    let ap = [point[0] - first[0], point[1] - first[1], point[2] - first[2]];
    let d1 = ab[0] * ap[0] + ab[1] * ap[1] + ab[2] * ap[2];
    let d2 = ac[0] * ap[0] + ac[1] * ap[1] + ac[2] * ap[2];
    if d1 <= 0.0 && d2 <= 0.0 {
        return first;
    }

    let bp = [point[0] - second[0], point[1] - second[1], point[2] - second[2]];
    let d3 = ab[0] * bp[0] + ab[1] * bp[1] + ab[2] * bp[2];
    let d4 = ac[0] * bp[0] + ac[1] * bp[1] + ac[2] * bp[2];
    if d3 >= 0.0 && d4 <= d3 {
        return second;
    }

    let vc = d1 * d4 - d3 * d2;
    if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
        let denom = d1 - d3;
        if denom.abs() > 0.0 {
            let weight = d1 / denom;
            return [first[0] + ab[0] * weight, first[1] + ab[1] * weight, first[2] + ab[2] * weight];
        }
    }

    let cp = [point[0] - third[0], point[1] - third[1], point[2] - third[2]];
    let d5 = ab[0] * cp[0] + ab[1] * cp[1] + ab[2] * cp[2];
    let d6 = ac[0] * cp[0] + ac[1] * cp[1] + ac[2] * cp[2];
    if d6 >= 0.0 && d5 <= d6 {
        return third;
    }

    let vb = d5 * d2 - d1 * d6;
    if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
        let denom = d2 - d6;
        if denom.abs() > 0.0 {
            let weight = d2 / denom;
            return [first[0] + ac[0] * weight, first[1] + ac[1] * weight, first[2] + ac[2] * weight];
        }
    }

    let va = d3 * d6 - d5 * d4;
    if va <= 0.0 && (d4 - d3) >= 0.0 && (d5 - d6) >= 0.0 {
        let denom = (d4 - d3) + (d5 - d6);
        if denom.abs() > 0.0 {
            let weight = (d4 - d3) / denom;
            return [
                second[0] + (third[0] - second[0]) * weight,
                second[1] + (third[1] - second[1]) * weight,
                second[2] + (third[2] - second[2]) * weight,
            ];
        }
    }

    let sum = va + vb + vc;
    if sum.abs() > 0.0 && sum.is_finite() {
        let scale = 1.0 / sum;
        let v_weight = vb * scale;
        let w_weight = vc * scale;
        let out = [
            first[0] + ab[0] * v_weight + ac[0] * w_weight,
            first[1] + ab[1] * v_weight + ac[1] * w_weight,
            first[2] + ab[2] * v_weight + ac[2] * w_weight,
        ];
        if out[0].is_finite() && out[1].is_finite() && out[2].is_finite() {
            return out;
        }
    }

    let mut best = first;
    let mut best_sq = f64::INFINITY;
    for edge in [[first, second], [second, third], [third, first]] {
        let step = [edge[1][0] - edge[0][0], edge[1][1] - edge[0][1], edge[1][2] - edge[0][2]];
        let len_sq = step[0] * step[0] + step[1] * step[1] + step[2] * step[2];
        let along = if len_sq > 0.0 {
            (((point[0] - edge[0][0]) * step[0]
                + (point[1] - edge[0][1]) * step[1]
                + (point[2] - edge[0][2]) * step[2])
                / len_sq)
                .clamp(0.0, 1.0)
        } else {
            0.0
        };
        let candidate = [
            edge[0][0] + step[0] * along,
            edge[0][1] + step[1] * along,
            edge[0][2] + step[2] * along,
        ];
        let dist_sq = (point[0] - candidate[0]).powi(2)
            + (point[1] - candidate[1]).powi(2)
            + (point[2] - candidate[2]).powi(2);
        if dist_sq < best_sq {
            best_sq = dist_sq;
            best = candidate;
        }
    }
    best
}

fn barycentric_weights(point: [f64; 3], tri: [[f64; 3]; 3]) -> Option<[f64; 3]> {
    let v0 = [tri[1][0] - tri[0][0], tri[1][1] - tri[0][1], tri[1][2] - tri[0][2]];
    let v1 = [tri[2][0] - tri[0][0], tri[2][1] - tri[0][1], tri[2][2] - tri[0][2]];
    let v2 = [point[0] - tri[0][0], point[1] - tri[0][1], point[2] - tri[0][2]];
    let d00 = v0[0] * v0[0] + v0[1] * v0[1] + v0[2] * v0[2];
    let d01 = v0[0] * v1[0] + v0[1] * v1[1] + v0[2] * v1[2];
    let d11 = v1[0] * v1[0] + v1[1] * v1[1] + v1[2] * v1[2];
    let d20 = v2[0] * v0[0] + v2[1] * v0[1] + v2[2] * v0[2];
    let d21 = v2[0] * v1[0] + v2[1] * v1[1] + v2[2] * v1[2];
    let denom = d00 * d11 - d01 * d01;
    if denom.abs() <= 1e-18 {
        return None;
    }
    let w1 = (d11 * d20 - d01 * d21) / denom;
    let w2 = (d00 * d21 - d01 * d20) / denom;
    let w0 = 1.0 - w1 - w2;
    Some([w0, w1, w2])
}

fn angle_weighted_vertex_normals(vertex_count: usize, positions: &[f64], indices: &[u32]) -> Vec<f64> {
    let mut normals = vec![0.0_f64; vertex_count * 3];
    for tri in indices.chunks_exact(3) {
        let i0 = tri[0] as usize;
        let i1 = tri[1] as usize;
        let i2 = tri[2] as usize;
        let p0 = [positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2]];
        let p1 = [positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]];
        let p2 = [positions[i2 * 3], positions[i2 * 3 + 1], positions[i2 * 3 + 2]];
        let e10 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
        let e20 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
        let fnx = e10[1] * e20[2] - e10[2] * e20[1];
        let fny = e10[2] * e20[0] - e10[0] * e20[2];
        let fnz = e10[0] * e20[1] - e10[1] * e20[0];
        let len = (fnx * fnx + fny * fny + fnz * fnz).sqrt();
        if len <= 1e-18 {
            continue;
        }
        let unit = [fnx / len, fny / len, fnz / len];
        let corners = [i0, i1, i2];
        let pts = [p0, p1, p2];
        for corner in 0..3 {
            let previous_point = pts[(corner + 2) % 3];
            let current_point = pts[corner];
            let next_point = pts[(corner + 1) % 3];
            let u_vec = [
                previous_point[0] - current_point[0],
                previous_point[1] - current_point[1],
                previous_point[2] - current_point[2],
            ];
            let v_vec = [
                next_point[0] - current_point[0],
                next_point[1] - current_point[1],
                next_point[2] - current_point[2],
            ];
            let u_len = (u_vec[0] * u_vec[0] + u_vec[1] * u_vec[1] + u_vec[2] * u_vec[2]).sqrt();
            let v_len = (v_vec[0] * v_vec[0] + v_vec[1] * v_vec[1] + v_vec[2] * v_vec[2]).sqrt();
            if u_len <= 1e-18 || v_len <= 1e-18 {
                continue;
            }
            let cosine = ((u_vec[0] * v_vec[0] + u_vec[1] * v_vec[1] + u_vec[2] * v_vec[2]) / (u_len * v_len))
                .clamp(-1.0, 1.0);
            let angle = cosine.acos();
            let target = corners[corner] * 3;
            normals[target] += unit[0] * angle;
            normals[target + 1] += unit[1] * angle;
            normals[target + 2] += unit[2] * angle;
        }
    }
    for vertex in 0..vertex_count {
        let base = vertex * 3;
        let len = (normals[base] * normals[base] + normals[base + 1] * normals[base + 1] + normals[base + 2] * normals[base + 2]).sqrt();
        if len > 0.0 {
            normals[base] /= len;
            normals[base + 1] /= len;
            normals[base + 2] /= len;
        }
    }
    normals
}

pub(crate) fn nearest_surface_query(
    point: [f64; 3],
    positions: &[f64],
    indices: &[u32],
    bvh: &TriangleBvh,
    heap: &mut BinaryHeap<HeapNode>,
) -> (f64, usize, [f64; 3]) {
    heap.clear();
    let root_dist_sq = point_box_distance_sq(point, &bvh.node_bounds, 0);
    heap.push(HeapNode {
        distance_sq: root_dist_sq,
        node: 0,
    });
    let mut best_sq = f64::INFINITY;
    let mut best_tri = 0usize;
    let mut best_closest = [0.0_f64; 3];

    while let Some(item) = heap.pop() {
        if item.distance_sq > best_sq {
            break;
        }
        let right = bvh.right_child[item.node];
        if right < 0 {
            let start = bvh.range_start[item.node] as usize;
            let count = bvh.range_count[item.node] as usize;
            for &tri_id in &bvh.triangle_order[start..start + count] {
                let tri_idx = tri_id as usize;
                let i0 = indices[tri_idx * 3] as usize * 3;
                let i1 = indices[tri_idx * 3 + 1] as usize * 3;
                let i2 = indices[tri_idx * 3 + 2] as usize * 3;
                let tri = [
                    [positions[i0], positions[i0 + 1], positions[i0 + 2]],
                    [positions[i1], positions[i1 + 1], positions[i1 + 2]],
                    [positions[i2], positions[i2 + 1], positions[i2 + 2]],
                ];
                let candidate = closest_point_on_triangle(point, tri);
                let dist_sq = (candidate[0] - point[0]).powi(2)
                    + (candidate[1] - point[1]).powi(2)
                    + (candidate[2] - point[2]).powi(2);
                if dist_sq < best_sq {
                    best_sq = dist_sq;
                    best_tri = tri_idx;
                    best_closest = candidate;
                }
            }
        } else {
            let left_node = item.node + 1;
            let right_node = right as usize;
            let left_sq = point_box_distance_sq(point, &bvh.node_bounds, left_node * 6);
            let right_sq = point_box_distance_sq(point, &bvh.node_bounds, right_node * 6);
            if left_sq <= best_sq {
                heap.push(HeapNode {
                    distance_sq: left_sq,
                    node: left_node,
                });
            }
            if right_sq <= best_sq {
                heap.push(HeapNode {
                    distance_sq: right_sq,
                    node: right_node,
                });
            }
        }
    }

    (best_sq.sqrt(), best_tri, best_closest)
}

fn signed_distance_at(
    point: [f64; 3],
    positions: &[f64],
    indices: &[u32],
    vertex_normals: &[f64],
    bvh: &TriangleBvh,
    heap: &mut BinaryHeap<HeapNode>,
) -> f64 {
    let (distance, tri_idx, candidate) = nearest_surface_query(point, positions, indices, bvh, heap);
    let i0 = indices[tri_idx * 3] as usize;
    let i1 = indices[tri_idx * 3 + 1] as usize;
    let i2 = indices[tri_idx * 3 + 2] as usize;
    let tri = [
        [positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2]],
        [positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]],
        [positions[i2 * 3], positions[i2 * 3 + 1], positions[i2 * 3 + 2]],
    ];
    let Some(weights) = barycentric_weights(candidate, tri) else {
        return distance;
    };
    let corners = [i0, i1, i2];
    let mut along = 0.0_f64;
    for axis in 0..3 {
        let mut interpolated = 0.0_f64;
        for (slot, &vertex) in corners.iter().enumerate() {
            interpolated += weights[slot] * vertex_normals[vertex * 3 + axis];
        }
        along += interpolated * (point[axis] - candidate[axis]);
    }
    if along < 0.0 {
        -distance
    } else {
        distance
    }
}

fn sample_distances(
    positions: &[f64],
    indices: &[u32],
    vertex_normals: &[f64],
    bvh: &TriangleBvh,
    grid: &RemeshGrid,
) -> Vec<f64> {
    let [points_x, points_y, points_z] = grid.points;
    let marked = mark_band(positions, indices, grid);
    let outside = flood_outside(&marked, grid.points);
    let mut distances = vec![0.0_f64; marked.len()];
    let far_value = (BAND_VOXELS as f64 + 1.0) * grid.edge;
    let tolerance = SURFACE_TOLERANCE * grid.edge;
    let mut heap = BinaryHeap::with_capacity(64);
    for gz in 0..points_z {
        for gy in 0..points_y {
            let row = (gz * points_y + gy) * points_x;
            for gx in 0..points_x {
                let index = row + gx;
                if marked[index] == 0 {
                    distances[index] = if outside[index] != 0 { far_value } else { -far_value };
                    continue;
                }
                let point = [
                    grid.origin[0] + gx as f64 * grid.edge,
                    grid.origin[1] + gy as f64 * grid.edge,
                    grid.origin[2] + gz as f64 * grid.edge,
                ];
                let raw = signed_distance_at(point, positions, indices, vertex_normals, bvh, &mut heap);
                distances[index] = if raw.abs() < tolerance { tolerance } else { raw };
            }
        }
    }
    distances
}

pub(crate) fn solve_regularized_qef(
    ata: &mut [[f64; 3]; 3],
    atb: &[f64; 3],
    mean_point: [f64; 3],
    sharpness: f64,
    cell_x: usize,
    cell_y: usize,
    cell_z: usize,
    grid: &RemeshGrid,
) -> [f64; 3] {
    let reg = 0.02 / sharpness.max(0.05);
    ata[0][0] += reg;
    ata[1][1] += reg;
    ata[2][2] += reg;

    let determinant = ata[0][0] * (ata[1][1] * ata[2][2] - ata[1][2] * ata[2][1])
        - ata[0][1] * (ata[1][0] * ata[2][2] - ata[1][2] * ata[2][0])
        + ata[0][2] * (ata[1][0] * ata[2][1] - ata[1][1] * ata[2][0]);
    if determinant.abs() <= 1e-18 {
        return mean_point;
    }
    let dx = (atb[0] * (ata[1][1] * ata[2][2] - ata[1][2] * ata[2][1])
        - ata[0][1] * (atb[1] * ata[2][2] - ata[1][2] * atb[2])
        + ata[0][2] * (atb[1] * ata[2][1] - ata[1][1] * atb[2]))
        / determinant;
    let dy = (ata[0][0] * (atb[1] * ata[2][2] - ata[1][2] * atb[2])
        - atb[0] * (ata[1][0] * ata[2][2] - ata[1][2] * ata[2][0])
        + ata[0][2] * (ata[1][0] * atb[2] - atb[1] * ata[2][0]))
        / determinant;
    let dz = (ata[0][0] * (ata[1][1] * atb[2] - atb[1] * ata[2][1])
        - ata[0][1] * (ata[1][0] * atb[2] - atb[1] * ata[2][0])
        + atb[0] * (ata[1][0] * ata[2][1] - ata[1][1] * ata[2][0]))
        / determinant;
    if !dx.is_finite() || !dy.is_finite() || !dz.is_finite() {
        return mean_point;
    }
    let gain = sharpness.min(1.5);
    let min_x = grid.origin[0] + cell_x as f64 * grid.edge;
    let min_y = grid.origin[1] + cell_y as f64 * grid.edge;
    let min_z = grid.origin[2] + cell_z as f64 * grid.edge;
    [
        (mean_point[0] + dx * gain).clamp(min_x, min_x + grid.edge),
        (mean_point[1] + dy * gain).clamp(min_y, min_y + grid.edge),
        (mean_point[2] + dz * gain).clamp(min_z, min_z + grid.edge),
    ]
}

fn solve_hermite_cell_point(
    cell_x: usize,
    cell_y: usize,
    cell_z: usize,
    mean_point: [f64; 3],
    crossings: &[[f64; 3]],
    grid: &RemeshGrid,
    sharpness: f64,
    positions: &[f64],
    indices: &[u32],
    bvh: &TriangleBvh,
    heap: &mut BinaryHeap<HeapNode>,
) -> [f64; 3] {
    if sharpness <= 0.0 || crossings.is_empty() {
        return mean_point;
    }
    let mut ata = [[0.0_f64; 3]; 3];
    let mut atb = [0.0_f64; 3];
    for &sample_point in crossings {
        let (_, tri_idx, closest) = nearest_surface_query(sample_point, positions, indices, bvh, heap);
        let i0 = indices[tri_idx * 3] as usize * 3;
        let i1 = indices[tri_idx * 3 + 1] as usize * 3;
        let i2 = indices[tri_idx * 3 + 2] as usize * 3;
        let ux = positions[i1] - positions[i0];
        let uy = positions[i1 + 1] - positions[i0 + 1];
        let uz = positions[i1 + 2] - positions[i0 + 2];
        let vx = positions[i2] - positions[i0];
        let vy = positions[i2 + 1] - positions[i0 + 1];
        let vz = positions[i2 + 2] - positions[i0 + 2];
        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        let len = (nx * nx + ny * ny + nz * nz).sqrt();
        if len <= 1e-18 {
            continue;
        }
        let unit = [nx / len, ny / len, nz / len];
        let rhs = unit[0] * (closest[0] - mean_point[0])
            + unit[1] * (closest[1] - mean_point[1])
            + unit[2] * (closest[2] - mean_point[2]);
        for row in 0..3 {
            for col in 0..3 {
                ata[row][col] += unit[row] * unit[col];
            }
            atb[row] += unit[row] * rhs;
        }
    }
    solve_regularized_qef(&mut ata, &atb, mean_point, sharpness, cell_x, cell_y, cell_z, grid)
}

enum SharpRefiner<'a> {
    None,
    Hermite {
        sharpness: f64,
        positions: &'a [f64],
        indices: &'a [u32],
        bvh: &'a TriangleBvh,
    },
    Soup {
        sharpness: f64,
        positions: &'a [f64],
        indices: &'a [u32],
        bvh: &'a TriangleBvh,
        field_kind: &'a SoupFieldKind,
    },
}

fn place_cell_vertices(
    distances: &[f64],
    grid: &RemeshGrid,
    refiner: SharpRefiner<'_>,
) -> (Vec<i32>, Vec<f64>) {
    let [points_x, points_y, points_z] = grid.points;
    let cells_x = points_x - 1;
    let cells_y = points_y - 1;
    let cells_z = points_z - 1;
    let mut cell_vertex = vec![-1_i32; cells_x * cells_y * cells_z];
    let mut out_positions = Vec::new();
    let mut values = [0.0_f64; 8];
    let mut heap = BinaryHeap::with_capacity(64);
    let mut crossings_buf = Vec::with_capacity(12);
    let collect_crossings = !matches!(refiner, SharpRefiner::None);

    for gz in 0..cells_z {
        for gy in 0..cells_y {
            for gx in 0..cells_x {
                let mut negative = 0usize;
                for corner in 0..8 {
                    let [dx, dy, dz] = CELL_CORNERS[corner];
                    values[corner] = distances[((gz + dz) * points_y + gy + dy) * points_x + gx + dx];
                    if values[corner] < 0.0 {
                        negative += 1;
                    }
                }
                if negative == 0 || negative == 8 {
                    continue;
                }
                let mut sum = [0.0_f64; 3];
                let mut crossings = 0usize;
                crossings_buf.clear();
                for [start, end] in CELL_EDGES {
                    if (values[start] < 0.0) == (values[end] < 0.0) {
                        continue;
                    }
                    let fraction = values[start] / (values[start] - values[end]);
                    let mut local = [0.0_f64; 3];
                    for axis in 0..3 {
                        local[axis] = CELL_CORNERS[start][axis] as f64
                            + fraction * (CELL_CORNERS[end][axis] as f64 - CELL_CORNERS[start][axis] as f64);
                        sum[axis] += local[axis];
                    }
                    if collect_crossings {
                        crossings_buf.push([
                            grid.origin[0] + (gx as f64 + local[0]) * grid.edge,
                            grid.origin[1] + (gy as f64 + local[1]) * grid.edge,
                            grid.origin[2] + (gz as f64 + local[2]) * grid.edge,
                        ]);
                    }
                    crossings += 1;
                }
                let mean_point = [
                    grid.origin[0] + (gx as f64 + sum[0] / crossings as f64) * grid.edge,
                    grid.origin[1] + (gy as f64 + sum[1] / crossings as f64) * grid.edge,
                    grid.origin[2] + (gz as f64 + sum[2] / crossings as f64) * grid.edge,
                ];
                let final_point = match &refiner {
                    SharpRefiner::None => mean_point,
                    SharpRefiner::Hermite {
                        sharpness,
                        positions,
                        indices,
                        bvh,
                    } => solve_hermite_cell_point(
                        gx,
                        gy,
                        gz,
                        mean_point,
                        &crossings_buf,
                        grid,
                        *sharpness,
                        positions,
                        indices,
                        bvh,
                        &mut heap,
                    ),
                    SharpRefiner::Soup {
                        sharpness,
                        positions,
                        indices,
                        bvh,
                        field_kind,
                    } => solve_soup_hermite_cell_point(
                        gx,
                        gy,
                        gz,
                        mean_point,
                        &crossings_buf,
                        grid,
                        *sharpness,
                        positions,
                        indices,
                        bvh,
                        field_kind,
                        &mut heap,
                    ),
                };
                cell_vertex[(gz * cells_y + gy) * cells_x + gx] = (out_positions.len() / 3) as i32;
                out_positions.extend_from_slice(&final_point);
            }
        }
    }
    (cell_vertex, out_positions)
}

#[inline]
fn cell_vertex_at(
    cell_vertex: &[i32],
    cells_per_axis: [usize; 3],
    point: [usize; 3],
    u_axis: usize,
    v_axis: usize,
    step_u: isize,
    step_v: isize,
) -> i32 {
    let mut cell = [point[0] as isize, point[1] as isize, point[2] as isize];
    cell[u_axis] += step_u;
    cell[v_axis] += step_v;
    if cell[0] < 0
        || cell[1] < 0
        || cell[2] < 0
        || cell[0] as usize >= cells_per_axis[0]
        || cell[1] as usize >= cells_per_axis[1]
        || cell[2] as usize >= cells_per_axis[2]
    {
        return -1;
    }
    cell_vertex[(cell[2] as usize * cells_per_axis[1] + cell[1] as usize) * cells_per_axis[0] + cell[0] as usize]
}

fn quads_around_edges(
    distances: &[f64],
    grid: &RemeshGrid,
    cell_vertex: &[i32],
) -> (Vec<[usize; 4]>, Vec<usize>, Vec<usize>) {
    let cells_per_axis = [grid.points[0] - 1, grid.points[1] - 1, grid.points[2] - 1];
    let [points_x, points_y, points_z] = grid.points;
    let strides = [1usize, points_x, points_x * points_y];
    let mut quads = Vec::new();
    let mut inside_points = Vec::new();
    let mut outside_points = Vec::new();

    for gz in 0..points_z {
        for gy in 0..points_y {
            for gx in 0..points_x {
                let point = [gx, gy, gz];
                let index = (gz * points_y + gy) * points_x + gx;
                for axis in 0..3 {
                    let [u_axis, v_axis] = AXIS_BASES[axis];
                    if point[axis] + 1 >= grid.points[axis] || point[u_axis] == 0 || point[v_axis] == 0 {
                        continue;
                    }
                    let here = distances[index];
                    if (here < 0.0) == (distances[index + strides[axis]] < 0.0) {
                        continue;
                    }
                    let mut quad = [0usize; 4];
                    let mut valid = true;
                    for (slot, [step_u, step_v]) in QUAD_OFFSETS.iter().enumerate() {
                        let cv = cell_vertex_at(cell_vertex, cells_per_axis, point, u_axis, v_axis, *step_u, *step_v);
                        if cv < 0 {
                            valid = false;
                            break;
                        }
                        quad[slot] = cv as usize;
                    }
                    if !valid {
                        continue;
                    }
                    if here >= 0.0 {
                        quad.reverse();
                    }
                    quads.push(quad);
                    if here < 0.0 {
                        inside_points.push(index);
                        outside_points.push(index + strides[axis]);
                    } else {
                        inside_points.push(index + strides[axis]);
                        outside_points.push(index);
                    }
                }
            }
        }
    }
    (quads, inside_points, outside_points)
}

fn find_root(parents: &mut [usize], mut slot: usize) -> usize {
    let mut root = slot;
    while parents[root] != root {
        root = parents[root];
    }
    while parents[slot] != root {
        let next = parents[slot];
        parents[slot] = root;
        slot = next;
    }
    root
}

fn quads_by_edge(quads: &[[usize; 4]]) -> HashMap<u64, Vec<usize>> {
    let mut edges: HashMap<u64, Vec<usize>> = HashMap::new();
    for (quad_idx, quad) in quads.iter().enumerate() {
        for corner in 0..4 {
            let first = quad[corner];
            let second = quad[(corner + 1) % 4];
            let low = first.min(second) as u64;
            let high = first.max(second) as u64;
            edges.entry((low << 32) | high).or_default().push(quad_idx);
        }
    }
    edges
}

fn has_four_quad_edge(quads: &[[usize; 4]]) -> bool {
    quads_by_edge(quads).values().any(|list| list.len() == 4)
}

fn split_by_sheet_points(
    quads: &[[usize; 4]],
    sheet_points: &[usize],
    positions: &[f64],
) -> (Vec<[usize; 4]>, Vec<f64>) {
    let edges = quads_by_edge(quads);
    let mut parents: Vec<usize> = (0..quads.len() * 4).collect();
    for (edge_key, quad_indices) in edges {
        let first = (edge_key >> 32) as usize;
        let second = (edge_key & 0xFFFF_FFFF) as usize;
        let groups: Vec<Vec<usize>> = if quad_indices.len() == 4 {
            let mut by_point: HashMap<usize, Vec<usize>> = HashMap::new();
            for &qi in &quad_indices {
                by_point.entry(sheet_points[qi]).or_default().push(qi);
            }
            if by_point.len() == 2 && by_point.values().all(|list| list.len() == 2) {
                by_point.into_values().collect()
            } else {
                vec![quad_indices]
            }
        } else {
            vec![quad_indices]
        };

        for group in groups {
            for vertex in [first, second] {
                let first_corner = quads[group[0]].iter().position(|&v| v == vertex).unwrap_or(0);
                let root_slot = find_root(&mut parents, group[0] * 4 + first_corner);
                for &qi in group.iter().skip(1) {
                    let corner = quads[qi].iter().position(|&v| v == vertex).unwrap_or(0);
                    let other_root = find_root(&mut parents, qi * 4 + corner);
                    parents[other_root] = root_slot;
                }
            }
        }
    }

    let mut copy_of_root: HashMap<usize, usize> = HashMap::new();
    let mut copies_per_vertex: HashMap<usize, usize> = HashMap::new();
    let mut copy_quads: HashMap<usize, (usize, Vec<usize>)> = HashMap::new();
    let mut next_positions = positions.to_vec();
    let mut next_quads = Vec::with_capacity(quads.len());

    for (quad_idx, quad) in quads.iter().enumerate() {
        let mut out_quad = [0usize; 4];
        for (corner, &vertex) in quad.iter().enumerate() {
            let root = find_root(&mut parents, quad_idx * 4 + corner);
            let copy_index = if let Some(&existing) = copy_of_root.get(&root) {
                existing
            } else {
                let copies_so_far = copies_per_vertex.get(&vertex).copied().unwrap_or(0);
                let index = if copies_so_far == 0 {
                    vertex
                } else {
                    next_positions.extend_from_slice(&[0.0, 0.0, 0.0]);
                    next_positions.len() / 3 - 1
                };
                copies_per_vertex.insert(vertex, copies_so_far + 1);
                copy_of_root.insert(root, index);
                copy_quads.insert(index, (vertex, Vec::new()));
                index
            };
            if let Some((_, list)) = copy_quads.get_mut(&copy_index) {
                if !list.contains(&quad_idx) {
                    list.push(quad_idx);
                }
            }
            out_quad[corner] = copy_index;
        }
        next_quads.push(out_quad);
    }

    for (copy_index, (vertex, quad_indices)) in copy_quads {
        if copies_per_vertex.get(&vertex).copied().unwrap_or(0) < 2 {
            continue;
        }
        let mut middle = [0.0_f64; 3];
        let mut count = 0usize;
        for qi in quad_indices {
            for &other in &quads[qi] {
                for axis in 0..3 {
                    middle[axis] += positions[other * 3 + axis];
                }
                count += 1;
            }
        }
        if count > 0 {
            for axis in 0..3 {
                let here = positions[vertex * 3 + axis];
                next_positions[copy_index * 3 + axis] = here + SPLIT_PULL * (middle[axis] / count as f64 - here);
            }
        }
    }

    (next_quads, next_positions)
}

fn split_saddle_vertices(
    quads: Vec<[usize; 4]>,
    inside_points: &[usize],
    positions: Vec<f64>,
    outside_points: &[usize],
) -> Result<(Vec<[usize; 4]>, Vec<f64>), String> {
    if !has_four_quad_edge(&quads) {
        return Ok((quads, positions));
    }
    let split_in = split_by_sheet_points(&quads, inside_points, &positions);
    if !has_four_quad_edge(&split_in.0) {
        return Ok(split_in);
    }
    let split_out = split_by_sheet_points(&quads, outside_points, &positions);
    if !has_four_quad_edge(&split_out.0) {
        return Ok(split_out);
    }
    Err("the mesh met a saddle it could not separate: the surface is thinner than one cell where two parts touch at a corner. Use a smaller or a different voxelSize.".to_string())
}

fn extract_blocks_surface(
    distances: &[f64],
    grid: &RemeshGrid,
) -> Result<(Vec<[usize; 4]>, Vec<f64>), String> {
    let [points_x, points_y, points_z] = grid.points;
    let corner_dims = [points_x + 1, points_y + 1, points_z + 1];
    let strides = [1usize, points_x, points_x * points_y];
    let mut corner_map: HashMap<usize, usize> = HashMap::new();
    let mut out_positions = Vec::new();
    let mut quads = Vec::new();
    let mut inside_points = Vec::new();
    let mut outside_points = Vec::new();

    let mut get_corner = |cx: usize, cy: usize, cz: usize| -> usize {
        let key = (cz * corner_dims[1] + cy) * corner_dims[0] + cx;
        if let Some(&corner_index) = corner_map.get(&key) {
            return corner_index;
        }
        let corner_index = out_positions.len() / 3;
        out_positions.push(grid.origin[0] + (cx as f64 - 0.5) * grid.edge);
        out_positions.push(grid.origin[1] + (cy as f64 - 0.5) * grid.edge);
        out_positions.push(grid.origin[2] + (cz as f64 - 0.5) * grid.edge);
        corner_map.insert(key, corner_index);
        corner_index
    };

    for gz in 0..points_z {
        for gy in 0..points_y {
            for gx in 0..points_x {
                let index = (gz * points_y + gy) * points_x + gx;
                if distances[index] >= 0.0 {
                    continue;
                }
                let coords = [gx, gy, gz];
                for axis in 0..3 {
                    let [u_axis, v_axis] = AXIS_BASES[axis];
                    for step in [-1_isize, 1_isize] {
                        let neighbor_axis = coords[axis] as isize + step;
                        if neighbor_axis < 0 || neighbor_axis as usize >= grid.points[axis] {
                            continue;
                        }
                        let neighbor_idx = if step > 0 {
                            index + strides[axis]
                        } else {
                            index - strides[axis]
                        };
                        if distances[neighbor_idx] < 0.0 {
                            continue;
                        }
                        let plane_coord = if step > 0 { coords[axis] + 1 } else { coords[axis] };
                        let corner_offsets = [[0usize, 0usize], [1, 0], [1, 1], [0, 1]];
                        let mut quad = [0usize; 4];
                        for (slot, [du, dv]) in corner_offsets.iter().enumerate() {
                            let mut corner_coord = [0usize; 3];
                            corner_coord[axis] = plane_coord;
                            corner_coord[u_axis] = coords[u_axis] + du;
                            corner_coord[v_axis] = coords[v_axis] + dv;
                            quad[slot] = get_corner(corner_coord[0], corner_coord[1], corner_coord[2]);
                        }
                        if step < 0 {
                            quad.reverse();
                        }
                        quads.push(quad);
                        inside_points.push(index);
                        outside_points.push(neighbor_idx);
                    }
                }
            }
        }
    }

    split_saddle_vertices(quads, &inside_points, out_positions, &outside_points)
}

fn taubin_smooth_positions(quads: &[[usize; 4]], positions: &mut Vec<f64>, iterations: usize) {
    if iterations == 0 || positions.is_empty() {
        return;
    }
    let vertex_count = positions.len() / 3;
    let mut neighbors: Vec<Vec<usize>> = vec![Vec::new(); vertex_count];
    for quad in quads {
        for corner in 0..4 {
            let a = quad[corner];
            let b = quad[(corner + 1) % 4];
            if !neighbors[a].contains(&b) {
                neighbors[a].push(b);
            }
            if !neighbors[b].contains(&a) {
                neighbors[b].push(a);
            }
        }
    }

    let mut scratch = vec![0.0_f64; positions.len()];
    for _ in 0..iterations {
        for factor in [TAUBIN_LAMBDA, TAUBIN_MU] {
            for vertex in 0..vertex_count {
                let adj = &neighbors[vertex];
                let base = vertex * 3;
                if adj.is_empty() {
                    scratch[base..base + 3].copy_from_slice(&positions[base..base + 3]);
                    continue;
                }
                let mut avg = [0.0_f64; 3];
                for &other in adj {
                    let other_base = other * 3;
                    avg[0] += positions[other_base];
                    avg[1] += positions[other_base + 1];
                    avg[2] += positions[other_base + 2];
                }
                let inv = 1.0 / adj.len() as f64;
                for axis in 0..3 {
                    let average = avg[axis] * inv;
                    scratch[base + axis] = positions[base + axis] + factor * (average - positions[base + axis]);
                }
            }
            positions.copy_from_slice(&scratch);
        }
    }
}

pub fn remesh_mesh(
    mesh: &MeshData,
    mode: RemeshMode,
    voxel_size: Option<f64>,
    resolution: Option<f64>,
    smooth_iterations: usize,
    sharpness: f64,
    shell_thickness: f64,
) -> Result<RemeshResult, String> {
    if !sharpness.is_finite() || !(0.0..=2.0).contains(&sharpness) {
        return Err("remesh: sharpness must be from 0 to 2.".to_string());
    }
    if !shell_thickness.is_finite() || shell_thickness < 0.0 {
        return Err("remesh: shellThickness must be a non-negative number.".to_string());
    }
    if smooth_iterations > 8 {
        return Err("remesh: smoothIterations must be an integer from 0 to 8.".to_string());
    }
    if mode != RemeshMode::Soup {
        validate_closed_outward(mesh)?;
    } else if mesh.face_count() == 0 {
        return Err("remesh needs at least one face.".to_string());
    }
    let grid = compute_grid(mesh, mode, voxel_size, resolution, shell_thickness)?;
    let (triangle_corners, _) = triangulate_mesh_with_faces(mesh)?;
    let indices: Vec<u32> = triangle_corners
        .into_iter()
        .map(|corner| mesh.corner_vertices[corner as usize])
        .collect();
    if indices.is_empty() {
        return Err("remesh needs at least one non-degenerate triangle.".to_string());
    }
    let surface_positions: Vec<f64> = mesh.positions.iter().map(|&value| value as f64).collect();
    let bvh = build_triangle_bvh(&surface_positions, &indices, 8, 64)?;

    let (quads, mut out_positions) = if mode == RemeshMode::Soup {
        let (distances, field_kind) =
            sample_soup_distances(&surface_positions, &indices, &bvh, &grid, shell_thickness);
        let (cell_vertex, placed_positions) = place_cell_vertices(
            &distances,
            &grid,
            SharpRefiner::Soup {
                sharpness,
                positions: &surface_positions,
                indices: &indices,
                bvh: &bvh,
                field_kind: &field_kind,
            },
        );
        let (built_quads, inside_pts, outside_pts) = quads_around_edges(&distances, &grid, &cell_vertex);
        split_saddle_vertices(built_quads, &inside_pts, placed_positions, &outside_pts)?
    } else {
        let vertex_normals = angle_weighted_vertex_normals(mesh.vertex_count(), &surface_positions, &indices);
        let distances = sample_distances(&surface_positions, &indices, &vertex_normals, &bvh, &grid);

        match mode {
            RemeshMode::Blocks => extract_blocks_surface(&distances, &grid)?,
            RemeshMode::Voxel | RemeshMode::Smooth => {
                let (cell_vertex, placed_positions) = place_cell_vertices(&distances, &grid, SharpRefiner::None);
                let (built_quads, inside_pts, outside_pts) = quads_around_edges(&distances, &grid, &cell_vertex);
                let (final_quads, mut final_pos) =
                    split_saddle_vertices(built_quads, &inside_pts, placed_positions, &outside_pts)?;
                if mode == RemeshMode::Smooth {
                    taubin_smooth_positions(&final_quads, &mut final_pos, smooth_iterations);
                }
                (final_quads, final_pos)
            }
            RemeshMode::Sharp => {
                let (cell_vertex, placed_positions) = place_cell_vertices(
                    &distances,
                    &grid,
                    SharpRefiner::Hermite {
                        sharpness,
                        positions: &surface_positions,
                        indices: &indices,
                        bvh: &bvh,
                    },
                );
                let (built_quads, inside_pts, outside_pts) = quads_around_edges(&distances, &grid, &cell_vertex);
                split_saddle_vertices(built_quads, &inside_pts, placed_positions, &outside_pts)?
            }
            RemeshMode::Soup => unreachable!(),
        }
    };

    if quads.is_empty() {
        return Err("remesh found no surface: the voxel size is larger than the mesh.".to_string());
    }

    let mut used = vec![false; out_positions.len() / 3];
    for quad in &quads {
        for &vertex in quad {
            used[vertex] = true;
        }
    }
    let mut remap = vec![0_u32; used.len()];
    let mut compact_positions = Vec::new();
    for (old_vertex, &is_used) in used.iter().enumerate() {
        if is_used {
            remap[old_vertex] = (compact_positions.len() / 3) as u32;
            compact_positions.push(out_positions[old_vertex * 3] as f32);
            compact_positions.push(out_positions[old_vertex * 3 + 1] as f32);
            compact_positions.push(out_positions[old_vertex * 3 + 2] as f32);
        }
    }
    out_positions.clear();

    let mut corner_vertices = Vec::with_capacity(quads.len() * 4);
    for quad in &quads {
        for &vertex in quad {
            corner_vertices.push(remap[vertex]);
        }
    }
    let face_offsets: Vec<u32> = (0..=quads.len()).map(|face_index| (face_index * 4) as u32).collect();
    let vertex_count = compact_positions.len() / 3;
    let (edge_vertices, corner_edges) = derive_edges(vertex_count, &face_offsets, &corner_vertices);
    let edge_count = edge_vertices.len() / 2;
    let mut edge_uses = vec![0_u32; edge_count];
    for &edge in &corner_edges {
        edge_uses[edge as usize] += 1;
    }
    for &count in &edge_uses {
        if count < 2 {
            return Err("remesh could not close the surface on this grid. Try another resolution or voxelSize.".to_string());
        }
    }

    let result = MeshData {
        positions: compact_positions,
        face_offsets,
        corner_vertices,
        edge_vertices,
        corner_edges,
        attributes: MeshAttributes::default(),
    };
    Ok(RemeshResult {
        mesh: result,
        voxel_size: grid.edge,
        cells: grid.cells,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn remeshes_cube_across_all_four_modes_closed() {
        let cube = unit_cube();
        let voxel = remesh_mesh(&cube, RemeshMode::Voxel, None, Some(12.0), 2, 1.0, 0.0).expect("voxel");
        let blocks = remesh_mesh(&cube, RemeshMode::Blocks, None, Some(12.0), 2, 1.0, 0.0).expect("blocks");
        let smooth = remesh_mesh(&cube, RemeshMode::Smooth, None, Some(12.0), 2, 1.0, 0.0).expect("smooth");
        let sharp = remesh_mesh(&cube, RemeshMode::Sharp, None, Some(12.0), 2, 1.0, 0.0).expect("sharp");
        for outcome in [&voxel, &blocks, &smooth, &sharp] {
            assert!(outcome.mesh.face_count() >= 6);
        }
        let max_voxel_coord = voxel.mesh.positions.iter().map(|v| v.abs()).fold(0.0_f32, f32::max);
        let max_sharp_coord = sharp.mesh.positions.iter().map(|v| v.abs()).fold(0.0_f32, f32::max);
        assert!(max_sharp_coord >= max_voxel_coord);
    }

    fn signed_mesh_volume(mesh: &MeshData) -> f64 {
        let mut volume = 0.0_f64;
        for face in 0..mesh.face_count() {
            let start = mesh.face_offsets[face] as usize;
            let end = mesh.face_offsets[face + 1] as usize;
            let a = mesh.corner_vertices[start] as usize * 3;
            let ax = mesh.positions[a] as f64;
            let ay = mesh.positions[a + 1] as f64;
            let az = mesh.positions[a + 2] as f64;
            for corner in (start + 1)..(end - 1) {
                let b = mesh.corner_vertices[corner] as usize * 3;
                let c = mesh.corner_vertices[corner + 1] as usize * 3;
                let (bx, by, bz) = (mesh.positions[b] as f64, mesh.positions[b + 1] as f64, mesh.positions[b + 2] as f64);
                let (cx, cy, cz) = (mesh.positions[c] as f64, mesh.positions[c + 1] as f64, mesh.positions[c + 2] as f64);
                volume += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6.0;
            }
        }
        volume
    }

    #[test]
    fn remeshes_inverted_cracked_and_thin_shell_soups_cleanly() {
        let mut inverted = unit_cube();
        inverted.corner_vertices.reverse();
        let out_inv = remesh_mesh(&inverted, RemeshMode::Soup, None, Some(12.0), 2, 1.0, 0.0).expect("inverted soup");
        assert!(out_inv.mesh.face_count() >= 24);
        assert!(signed_mesh_volume(&out_inv.mesh) > 0.7);

        let cube = unit_cube();
        let cracked = MeshData {
            positions: cube.positions.clone(),
            face_offsets: vec![0, 4, 8, 12, 16, 20],
            corner_vertices: cube.corner_vertices[..20].to_vec(),
            edge_vertices: Vec::new(),
            corner_edges: Vec::new(),
            attributes: MeshAttributes::default(),
        };
        let out_cracked = remesh_mesh(&cracked, RemeshMode::Soup, None, Some(12.0), 2, 1.0, 0.0).expect("cracked soup");
        assert!(signed_mesh_volume(&out_cracked.mesh) > 0.7);

        let out_tray = remesh_mesh(&cracked, RemeshMode::Soup, None, Some(14.0), 2, 1.0, 0.16).expect("thin shell soup");
        assert!(out_tray.mesh.face_count() >= 48);
        let max_coord = out_tray.mesh.positions.iter().map(|v| v.abs()).fold(0.0_f32, f32::max);
        assert!(max_coord > 0.56, "expected outward shell offset beyond 0.5, got {max_coord}");
    }
}
