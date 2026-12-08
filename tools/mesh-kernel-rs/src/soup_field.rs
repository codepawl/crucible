use std::collections::{BTreeMap, BinaryHeap};
use std::f64::consts::PI;

use crate::bvh::TriangleBvh;
use crate::remesh::{
    closest_point_on_triangle, nearest_surface_query, point_box_distance_sq, solve_regularized_qef,
    HeapNode, RemeshGrid, BAND_VOXELS, OUTER_LAYER, SURFACE_TOLERANCE,
};

const WINDING_LEAF_SIZE: usize = 16;
const WINDING_BETA: f64 = 2.5;
const SOLID_COVERAGE_THRESHOLD: f64 = 0.85;
// Dihedral angle thresholds (cos 30 deg, cos 5 deg) on |dot(n_a, n_b)| to distinguish smooth curvature from sharp/flat walls.
const COS_CURVED_MAX_DEG: f64 = 0.8660254037844387;
const COS_CURVED_MIN_DEG: f64 = 0.9961946980917455;

#[derive(Clone)]
struct WindingTriangleRecord {
    vertex_a: [f64; 3],
    vertex_b: [f64; 3],
    vertex_c: [f64; 3],
    centroid: [f64; 3],
    area_normal: [f64; 3],
    area: f64,
}

struct WindingBvhNode {
    center: [f64; 3],
    radius_sq: f64,
    dipole: [f64; 3],
    quadrupole: [f64; 9],
    quad_trace: f64,
    left_or_start: usize,
    right_or_count: usize,
    is_leaf: bool,
}

pub(crate) struct WindingBvh {
    records: Vec<WindingTriangleRecord>,
    nodes: Vec<WindingBvhNode>,
}

#[inline]
fn sub3(first: [f64; 3], second: [f64; 3]) -> [f64; 3] {
    [first[0] - second[0], first[1] - second[1], first[2] - second[2]]
}

#[inline]
fn dot3(first: [f64; 3], second: [f64; 3]) -> f64 {
    first[0] * second[0] + first[1] * second[1] + first[2] * second[2]
}

#[inline]
fn cross3(first: [f64; 3], second: [f64; 3]) -> [f64; 3] {
    [
        first[1] * second[2] - first[2] * second[1],
        first[2] * second[0] - first[0] * second[2],
        first[0] * second[1] - first[1] * second[0],
    ]
}

#[inline]
fn norm_sq3(vec: [f64; 3]) -> f64 {
    vec[0] * vec[0] + vec[1] * vec[1] + vec[2] * vec[2]
}

#[inline]
fn norm3(vec: [f64; 3]) -> f64 {
    norm_sq3(vec).sqrt()
}

fn build_winding_node(
    records: &mut [WindingTriangleRecord],
    tri_start: usize,
    tri_end: usize,
    nodes: &mut Vec<WindingBvhNode>,
) -> usize {
    let count = tri_end - tri_start;
    let mut weight_sum = 0.0_f64;
    let mut weighted_center = [0.0_f64; 3];
    let mut geom_center = [0.0_f64; 3];
    let mut dipole = [0.0_f64; 3];
    let mut c_min = [f64::INFINITY; 3];
    let mut c_max = [f64::NEG_INFINITY; 3];

    for record in &records[tri_start..tri_end] {
        weight_sum += record.area;
        for axis in 0..3 {
            weighted_center[axis] += record.area * record.centroid[axis];
            geom_center[axis] += record.centroid[axis];
            dipole[axis] += record.area_normal[axis];
            c_min[axis] = c_min[axis].min(record.centroid[axis]);
            c_max[axis] = c_max[axis].max(record.centroid[axis]);
        }
    }

    let center = if weight_sum > 1e-18 {
        [
            weighted_center[0] / weight_sum,
            weighted_center[1] / weight_sum,
            weighted_center[2] / weight_sum,
        ]
    } else {
        let inv = 1.0 / (count.max(1) as f64);
        [
            geom_center[0] * inv,
            geom_center[1] * inv,
            geom_center[2] * inv,
        ]
    };

    let mut radius_sq = 0.0_f64;
    let mut quadrupole = [0.0_f64; 9];
    for record in &records[tri_start..tri_end] {
        radius_sq = radius_sq
            .max(norm_sq3(sub3(record.vertex_a, center)))
            .max(norm_sq3(sub3(record.vertex_b, center)))
            .max(norm_sq3(sub3(record.vertex_c, center)));
        let offset = sub3(record.centroid, center);
        for row_idx in 0..3 {
            let area_norm_row = record.area_normal[row_idx];
            for col_idx in 0..3 {
                quadrupole[row_idx * 3 + col_idx] += area_norm_row * offset[col_idx];
            }
        }
    }
    let quad_trace = quadrupole[0] + quadrupole[4] + quadrupole[8];

    let node_index = nodes.len();
    let span_x = c_max[0] - c_min[0];
    let span_y = c_max[1] - c_min[1];
    let span_z = c_max[2] - c_min[2];
    let max_span = span_x.max(span_y).max(span_z);

    if count <= WINDING_LEAF_SIZE || max_span <= 1e-12 {
        nodes.push(WindingBvhNode {
            center,
            radius_sq,
            dipole,
            quadrupole,
            quad_trace,
            left_or_start: tri_start,
            right_or_count: count,
            is_leaf: true,
        });
        return node_index;
    }

    let split_axis = if span_x >= span_y && span_x >= span_z {
        0usize
    } else if span_y >= span_z {
        1usize
    } else {
        2usize
    };
    let mid_coord = 0.5 * (c_min[split_axis] + c_max[split_axis]);
    let mut left_cursor = tri_start;
    let mut right_cursor = tri_end;
    while left_cursor < right_cursor {
        if records[left_cursor].centroid[split_axis] <= mid_coord {
            left_cursor += 1;
        } else {
            right_cursor -= 1;
            records.swap(left_cursor, right_cursor);
        }
    }
    let split_index = if left_cursor == tri_start || left_cursor == tri_end {
        tri_start + count / 2
    } else {
        left_cursor
    };

    nodes.push(WindingBvhNode {
        center,
        radius_sq,
        dipole,
        quadrupole,
        quad_trace,
        left_or_start: 0,
        right_or_count: 0,
        is_leaf: false,
    });

    let left_child = build_winding_node(records, tri_start, split_index, nodes);
    let right_child = build_winding_node(records, split_index, tri_end, nodes);
    nodes[node_index].left_or_start = left_child;
    nodes[node_index].right_or_count = right_child;
    node_index
}

impl WindingBvh {
    pub(crate) fn build(positions: &[f64], indices: &[u32]) -> Self {
        let tri_count = indices.len() / 3;
        let mut records = Vec::with_capacity(tri_count);
        for tri_idx in 0..tri_count {
            let ia = indices[tri_idx * 3] as usize * 3;
            let ib = indices[tri_idx * 3 + 1] as usize * 3;
            let ic = indices[tri_idx * 3 + 2] as usize * 3;
            let vertex_a = [positions[ia], positions[ia + 1], positions[ia + 2]];
            let vertex_b = [positions[ib], positions[ib + 1], positions[ib + 2]];
            let vertex_c = [positions[ic], positions[ic + 1], positions[ic + 2]];
            let centroid = [
                (vertex_a[0] + vertex_b[0] + vertex_c[0]) / 3.0,
                (vertex_a[1] + vertex_b[1] + vertex_c[1]) / 3.0,
                (vertex_a[2] + vertex_b[2] + vertex_c[2]) / 3.0,
            ];
            let raw_cross = cross3(sub3(vertex_b, vertex_a), sub3(vertex_c, vertex_a));
            let area_normal = [0.5 * raw_cross[0], 0.5 * raw_cross[1], 0.5 * raw_cross[2]];
            let area = norm3(area_normal);
            if area <= 1e-18 {
                continue;
            }
            records.push(WindingTriangleRecord {
                vertex_a,
                vertex_b,
                vertex_c,
                centroid,
                area_normal,
                area,
            });
        }
        let mut nodes = Vec::with_capacity((records.len() / 6).max(16));
        if !records.is_empty() {
            let record_count = records.len();
            build_winding_node(&mut records, 0, record_count, &mut nodes);
        }
        Self { records, nodes }
    }

    pub(crate) fn winding_number(&self, query_point: [f64; 3]) -> f64 {
        if self.nodes.is_empty() {
            return 0.0;
        }
        let beta_sq = WINDING_BETA * WINDING_BETA;
        let mut solid_sum = 0.0_f64;
        let mut stack = Vec::with_capacity(64);
        stack.push(0usize);

        while let Some(node_idx) = stack.pop() {
            let node = &self.nodes[node_idx];
            let delta = sub3(node.center, query_point);
            let dist_sq = norm_sq3(delta);
            if !node.is_leaf && dist_sq > beta_sq * node.radius_sq {
                let safe_dist_sq = dist_sq.max(1e-12);
                let inv_dist = 1.0 / safe_dist_sq.sqrt();
                let inv_dist_3 = inv_dist / safe_dist_sq;
                let inv_dist_5 = inv_dist_3 / safe_dist_sq;
                let dipole_term = dot3(delta, node.dipole) * inv_dist_3;
                let row0 = node.quadrupole[0] * delta[0] + node.quadrupole[1] * delta[1] + node.quadrupole[2] * delta[2];
                let row1 = node.quadrupole[3] * delta[0] + node.quadrupole[4] * delta[1] + node.quadrupole[5] * delta[2];
                let row2 = node.quadrupole[6] * delta[0] + node.quadrupole[7] * delta[1] + node.quadrupole[8] * delta[2];
                let quad_bilinear = delta[0] * row0 + delta[1] * row1 + delta[2] * row2;
                let quad_term = node.quad_trace * inv_dist_3 - 3.0 * quad_bilinear * inv_dist_5;
                solid_sum += dipole_term + quad_term;
            } else if node.is_leaf {
                let end = node.left_or_start + node.right_or_count;
                for record in &self.records[node.left_or_start..end] {
                    let vec_a = sub3(record.vertex_a, query_point);
                    let vec_b = sub3(record.vertex_b, query_point);
                    let vec_c = sub3(record.vertex_c, query_point);
                    let len_a = norm3(vec_a).max(1e-12);
                    let len_b = norm3(vec_b).max(1e-12);
                    let len_c = norm3(vec_c).max(1e-12);
                    let determinant = dot3(vec_a, cross3(vec_b, vec_c));
                    let dot_ab = dot3(vec_a, vec_b);
                    let dot_bc = dot3(vec_b, vec_c);
                    let dot_ca = dot3(vec_c, vec_a);
                    let denominator =
                        len_a * len_b * len_c + dot_ab * len_c + dot_bc * len_a + dot_ca * len_b;
                    solid_sum += 2.0 * determinant.atan2(denominator);
                }
            } else {
                stack.push(node.left_or_start);
                stack.push(node.right_or_count);
            }
        }
        solid_sum / (4.0 * PI)
    }
}

pub(crate) fn classify_planar_triangles(positions: &[f64], indices: &[u32]) -> Vec<bool> {
    let tri_count = indices.len() / 3;
    if tri_count == 0 {
        return Vec::new();
    }
    let mut min_bound = [f64::INFINITY; 3];
    let mut max_bound = [f64::NEG_INFINITY; 3];
    for chunk in positions.chunks_exact(3) {
        for axis in 0..3 {
            min_bound[axis] = min_bound[axis].min(chunk[axis]);
            max_bound[axis] = max_bound[axis].max(chunk[axis]);
        }
    }
    let longest = (max_bound[0] - min_bound[0])
        .max(max_bound[1] - min_bound[1])
        .max(max_bound[2] - min_bound[2]);
    let quant_step = (longest * 1e-4).max(1e-8);
    let vert_count = positions.len() / 3;
    let mut weld_map: BTreeMap<(i64, i64, i64), usize> = BTreeMap::new();
    let mut weld_ids = vec![0usize; vert_count];
    for vert_idx in 0..vert_count {
        let base = vert_idx * 3;
        let qx = ((positions[base] - min_bound[0]) / quant_step + 0.5).floor() as i64;
        let qy = ((positions[base + 1] - min_bound[1]) / quant_step + 0.5).floor() as i64;
        let qz = ((positions[base + 2] - min_bound[2]) / quant_step + 0.5).floor() as i64;
        let next_id = weld_map.len();
        let mapped = *weld_map.entry((qx, qy, qz)).or_insert(next_id);
        weld_ids[vert_idx] = mapped;
    }

    let mut tri_normals = vec![[0.0_f64; 3]; tri_count];
    let mut tri_valid = vec![false; tri_count];
    let mut edge_to_tris: BTreeMap<(usize, usize), Vec<usize>> = BTreeMap::new();
    let mut tri_edges = vec![[(0usize, 0usize); 3]; tri_count];

    for tri_idx in 0..tri_count {
        let i0 = indices[tri_idx * 3] as usize;
        let i1 = indices[tri_idx * 3 + 1] as usize;
        let i2 = indices[tri_idx * 3 + 2] as usize;
        let p0 = [positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2]];
        let p1 = [positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]];
        let p2 = [positions[i2 * 3], positions[i2 * 3 + 1], positions[i2 * 3 + 2]];
        let raw_n = cross3(sub3(p1, p0), sub3(p2, p0));
        let norm_len = norm3(raw_n);
        if norm_len > 1e-12 {
            tri_normals[tri_idx] = [raw_n[0] / norm_len, raw_n[1] / norm_len, raw_n[2] / norm_len];
            tri_valid[tri_idx] = true;
        }
        let w0 = weld_ids[i0];
        let w1 = weld_ids[i1];
        let w2 = weld_ids[i2];
        let pairs = [(w0, w1), (w1, w2), (w2, w0)];
        for (slot, (va, vb)) in pairs.into_iter().enumerate() {
            let key = if va < vb { (va, vb) } else { (vb, va) };
            tri_edges[tri_idx][slot] = key;
            if va != vb && tri_valid[tri_idx] {
                edge_to_tris.entry(key).or_default().push(tri_idx);
            }
        }
    }

    let mut is_planar = vec![true; tri_count];
    for tri_idx in 0..tri_count {
        if !tri_valid[tri_idx] {
            is_planar[tri_idx] = false;
            continue;
        }
        let norm_self = tri_normals[tri_idx];
        let mut curved_neighbors = 0usize;
        let mut seen_nbrs = [usize::MAX; 8];
        let mut seen_count = 0usize;
        for slot in 0..3 {
            let key = tri_edges[tri_idx][slot];
            if let Some(inc) = edge_to_tris.get(&key) {
                for &other_idx in inc {
                    if other_idx == tri_idx || !tri_valid[other_idx] {
                        continue;
                    }
                    if seen_nbrs[..seen_count].contains(&other_idx) {
                        continue;
                    }
                    if seen_count < seen_nbrs.len() {
                        seen_nbrs[seen_count] = other_idx;
                        seen_count += 1;
                    }
                    let abs_dot = dot3(norm_self, tri_normals[other_idx]).abs();
                    if abs_dot > COS_CURVED_MAX_DEG && abs_dot < COS_CURVED_MIN_DEG {
                        curved_neighbors += 1;
                    }
                }
            }
        }
        if curved_neighbors >= 1 {
            is_planar[tri_idx] = false;
        }
    }
    is_planar
}

pub(crate) fn hybrid_surface_query(
    point: [f64; 3],
    positions: &[f64],
    indices: &[u32],
    is_planar: &[bool],
    bvh: &TriangleBvh,
    heap: &mut BinaryHeap<HeapNode>,
) -> (f64, usize, [f64; 3], [f64; 3], bool) {
    heap.clear();
    let root_dist_sq = point_box_distance_sq(point, &bvh.node_bounds, 0);
    heap.push(HeapNode {
        distance_sq: root_dist_sq,
        node: 0,
    });
    let mut best_metric_sq = f64::INFINITY;
    let mut best_l2_sq = f64::INFINITY;
    let mut best_perp_sq = -1.0_f64;
    let mut best_tri = 0usize;
    let mut best_closest = [0.0_f64; 3];
    let mut best_normal = [0.0_f64; 3];
    let mut best_is_planar = false;
    let mut found_any = false;

    while let Some(item) = heap.pop() {
        let max_l2_sq_bound = if best_metric_sq.is_finite() {
            2.0 * best_metric_sq + 1e-12
        } else {
            f64::INFINITY
        };
        if item.distance_sq > max_l2_sq_bound {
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
                let diff = sub3(point, candidate);
                let l2_sq = norm_sq3(diff);
                if best_metric_sq.is_finite() && l2_sq > 2.0 * best_metric_sq + 1e-12 {
                    continue;
                }
                let raw_n = cross3(sub3(tri[1], tri[0]), sub3(tri[2], tri[0]));
                let norm_len = norm3(raw_n);
                let unit_n = if norm_len > 1e-12 {
                    [raw_n[0] / norm_len, raw_n[1] / norm_len, raw_n[2] / norm_len]
                } else {
                    [0.0, 0.0, 0.0]
                };
                let tri_planar = is_planar[tri_idx] && norm_len > 1e-12;
                let (metric_sq, perp_sq) = if tri_planar {
                    let signed_perp = dot3(diff, unit_n);
                    let perp = signed_perp * signed_perp;
                    let par = (l2_sq - perp).max(0.0);
                    (perp.max(par), perp)
                } else {
                    (l2_sq, l2_sq)
                };

                let accept = if !found_any {
                    true
                } else if metric_sq < best_metric_sq - 1e-12 {
                    true
                } else if (metric_sq - best_metric_sq).abs() <= 1e-12 {
                    if l2_sq < best_l2_sq - 1e-12 {
                        true
                    } else if (l2_sq - best_l2_sq).abs() <= 1e-12 {
                        if perp_sq > best_perp_sq + 1e-12 {
                            true
                        } else if (perp_sq - best_perp_sq).abs() <= 1e-12 {
                            tri_idx < best_tri
                        } else {
                            false
                        }
                    } else {
                        false
                    }
                } else {
                    false
                };

                if accept {
                    best_metric_sq = metric_sq;
                    best_l2_sq = l2_sq;
                    best_perp_sq = perp_sq;
                    best_tri = tri_idx;
                    best_closest = candidate;
                    best_normal = unit_n;
                    best_is_planar = tri_planar;
                    found_any = true;
                }
            }
        } else {
            let left_node = item.node + 1;
            let right_node = right as usize;
            let left_sq = point_box_distance_sq(point, &bvh.node_bounds, left_node * 6);
            let right_sq = point_box_distance_sq(point, &bvh.node_bounds, right_node * 6);
            if left_sq <= max_l2_sq_bound {
                heap.push(HeapNode {
                    distance_sq: left_sq,
                    node: left_node,
                });
            }
            if right_sq <= max_l2_sq_bound {
                heap.push(HeapNode {
                    distance_sq: right_sq,
                    node: right_node,
                });
            }
        }
    }

    (
        best_metric_sq.max(0.0).sqrt(),
        best_tri,
        best_closest,
        best_normal,
        best_is_planar,
    )
}

pub(crate) enum SoupFieldKind {
    SolidFwn,
    ThinShell { shell_radius: f64, is_planar: Vec<bool> },
}

fn mark_soup_band(
    positions: &[f64],
    indices: &[u32],
    grid: &RemeshGrid,
    band_voxels: isize,
) -> Vec<u8> {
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
            let raw_low = ((v0.min(v1).min(v2) - grid.origin[axis]) / grid.edge).floor() as isize - band_voxels;
            let raw_high = ((v0.max(v1).max(v2) - grid.origin[axis]) / grid.edge).ceil() as isize + band_voxels;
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

fn fill_octree_solid_fwn(
    block_min: [usize; 3],
    block_max: [usize; 3],
    mesh_min_voxel: [isize; 3],
    mesh_max_voxel: [isize; 3],
    grid: &RemeshGrid,
    marked: &[u8],
    winding_bvh: &WindingBvh,
    positions: &[f64],
    indices: &[u32],
    bvh: &TriangleBvh,
    far_value: f64,
    tolerance: f64,
    distances: &mut [f64],
    heap: &mut BinaryHeap<HeapNode>,
) {
    let [points_x, points_y, points_z] = grid.points;
    let span_x = block_max[0] - block_min[0];
    let span_y = block_max[1] - block_min[1];
    let span_z = block_max[2] - block_min[2];
    if span_x == 0 || span_y == 0 || span_z == 0 {
        return;
    }

    let completely_outside_aabb = (block_max[0] as isize) <= mesh_min_voxel[0]
        || (block_min[0] as isize) >= mesh_max_voxel[0]
        || (block_max[1] as isize) <= mesh_min_voxel[1]
        || (block_min[1] as isize) >= mesh_max_voxel[1]
        || (block_max[2] as isize) <= mesh_min_voxel[2]
        || (block_min[2] as isize) >= mesh_max_voxel[2];
    if completely_outside_aabb {
        for gz in block_min[2]..block_max[2] {
            for gy in block_min[1]..block_max[1] {
                let row = (gz * points_y + gy) * points_x;
                for gx in block_min[0]..block_max[0] {
                    distances[row + gx] = far_value;
                }
            }
        }
        return;
    }

    let max_span = span_x.max(span_y).max(span_z);
    if max_span > 4 {
        let mut any_marked = false;
        'scan: for gz in block_min[2]..block_max[2] {
            for gy in block_min[1]..block_max[1] {
                let row = (gz * points_y + gy) * points_x;
                for gx in block_min[0]..block_max[0] {
                    if marked[row + gx] != 0 {
                        any_marked = true;
                        break 'scan;
                    }
                }
            }
        }
        if !any_marked {
            let touches_outer = block_min[0] == 0
                || block_min[1] == 0
                || block_min[2] == 0
                || block_max[0] == points_x
                || block_max[1] == points_y
                || block_max[2] == points_z;
            let mut all_inside = true;
            let mut all_outside = true;
            let mut w_min = f64::INFINITY;
            let mut w_max = f64::NEG_INFINITY;
            for corner_z in [block_min[2], block_max[2] - 1] {
                for corner_y in [block_min[1], block_max[1] - 1] {
                    for corner_x in [block_min[0], block_max[0] - 1] {
                        let pt = [
                            grid.origin[0] + corner_x as f64 * grid.edge,
                            grid.origin[1] + corner_y as f64 * grid.edge,
                            grid.origin[2] + corner_z as f64 * grid.edge,
                        ];
                        let w_abs = winding_bvh.winding_number(pt).abs();
                        w_min = w_min.min(w_abs);
                        w_max = w_max.max(w_abs);
                        if w_abs >= 0.5 {
                            all_outside = false;
                        } else {
                            all_inside = false;
                        }
                    }
                }
            }
            if !touches_outer && (w_max - w_min) < 0.25 && (all_outside || all_inside) {
                let fill_val = if all_inside { -far_value } else { far_value };
                for gz in block_min[2]..block_max[2] {
                    for gy in block_min[1]..block_max[1] {
                        let row = (gz * points_y + gy) * points_x;
                        for gx in block_min[0]..block_max[0] {
                            distances[row + gx] = fill_val;
                        }
                    }
                }
                return;
            }
        }

        let mid = [
            if span_x > 1 { block_min[0] + span_x / 2 } else { block_max[0] },
            if span_y > 1 { block_min[1] + span_y / 2 } else { block_max[1] },
            if span_z > 1 { block_min[2] + span_z / 2 } else { block_max[2] },
        ];
        let x_ranges = if span_x > 1 { [(block_min[0], mid[0]), (mid[0], block_max[0])] } else { [(block_min[0], block_max[0]), (0, 0)] };
        let y_ranges = if span_y > 1 { [(block_min[1], mid[1]), (mid[1], block_max[1])] } else { [(block_min[1], block_max[1]), (0, 0)] };
        let z_ranges = if span_z > 1 { [(block_min[2], mid[2]), (mid[2], block_max[2])] } else { [(block_min[2], block_max[2]), (0, 0)] };
        for (za, zb) in z_ranges {
            if za == zb {
                continue;
            }
            for (ya, yb) in y_ranges {
                if ya == yb {
                    continue;
                }
                for (xa, xb) in x_ranges {
                    if xa == xb {
                        continue;
                    }
                    fill_octree_solid_fwn(
                        [xa, ya, za],
                        [xb, yb, zb],
                        mesh_min_voxel,
                        mesh_max_voxel,
                        grid,
                        marked,
                        winding_bvh,
                        positions,
                        indices,
                        bvh,
                        far_value,
                        tolerance,
                        distances,
                        heap,
                    );
                }
            }
        }
        return;
    }

    for gz in block_min[2]..block_max[2] {
        for gy in block_min[1]..block_max[1] {
            let row = (gz * points_y + gy) * points_x;
            for gx in block_min[0]..block_max[0] {
                let index = row + gx;
                if gx == 0
                    || gy == 0
                    || gz == 0
                    || gx + 1 >= points_x
                    || gy + 1 >= points_y
                    || gz + 1 >= points_z
                {
                    distances[index] = far_value;
                    continue;
                }
                let pt = [
                    grid.origin[0] + gx as f64 * grid.edge,
                    grid.origin[1] + gy as f64 * grid.edge,
                    grid.origin[2] + gz as f64 * grid.edge,
                ];
                let w_abs = winding_bvh.winding_number(pt).abs();
                let sign_val = 0.5 - w_abs;
                let winding_proxy = sign_val * (4.0 * grid.edge);
                let raw = if marked[index] != 0 {
                    let (dist_l2, _, _) = nearest_surface_query(pt, positions, indices, bvh, heap);
                    let mag = dist_l2.min(winding_proxy.abs());
                    if w_abs >= 0.5 { -mag } else { mag }
                } else {
                    winding_proxy.clamp(-far_value, far_value)
                };
                distances[index] = if raw.abs() < tolerance { tolerance } else { raw };
            }
        }
    }
}

pub(crate) fn sample_soup_distances(
    positions: &[f64],
    indices: &[u32],
    bvh: &TriangleBvh,
    grid: &RemeshGrid,
    shell_thickness: f64,
) -> (Vec<f64>, SoupFieldKind) {
    let [points_x, points_y, points_z] = grid.points;
    let shell_radius = if shell_thickness > 0.0 {
        (0.5 * shell_thickness).max(0.65 * grid.edge)
    } else {
        0.75 * grid.edge
    };
    let band_voxels = BAND_VOXELS.max((shell_radius / grid.edge).ceil() as isize + 1);
    let marked = mark_soup_band(positions, indices, grid, band_voxels);
    let far_value = (band_voxels as f64 + 1.0) * grid.edge;
    let tolerance = SURFACE_TOLERANCE * grid.edge;
    let mut distances = vec![far_value; marked.len()];
    let mut heap = BinaryHeap::with_capacity(64);

    let mut use_thin_shell = shell_thickness > 0.0;
    let winding_bvh = WindingBvh::build(positions, indices);

    if !use_thin_shell {
        let mut inside_grid = vec![false; marked.len()];
        for gz in 1..(points_z - 1) {
            for gy in 1..(points_y - 1) {
                let row = (gz * points_y + gy) * points_x;
                for gx in 1..(points_x - 1) {
                    let index = row + gx;
                    if marked[index] != 0 {
                        let pt = [
                            grid.origin[0] + gx as f64 * grid.edge,
                            grid.origin[1] + gy as f64 * grid.edge,
                            grid.origin[2] + gz as f64 * grid.edge,
                        ];
                        inside_grid[index] = winding_bvh.winding_number(pt).abs() >= 0.5;
                    }
                }
            }
        }

        let tri_count = indices.len() / 3;
        let mut valid_tris = 0usize;
        let mut covered_tris = 0usize;
        for tri_idx in 0..tri_count {
            let i0 = indices[tri_idx * 3] as usize * 3;
            let i1 = indices[tri_idx * 3 + 1] as usize * 3;
            let i2 = indices[tri_idx * 3 + 2] as usize * 3;
            let p0 = [positions[i0], positions[i0 + 1], positions[i0 + 2]];
            let p1 = [positions[i1], positions[i1 + 1], positions[i1 + 2]];
            let p2 = [positions[i2], positions[i2 + 1], positions[i2 + 2]];
            if norm3(cross3(sub3(p1, p0), sub3(p2, p0))) <= 1e-12 {
                continue;
            }
            valid_tris += 1;
            let centroid = [
                (p0[0] + p1[0] + p2[0]) / 3.0,
                (p0[1] + p1[1] + p2[1]) / 3.0,
                (p0[2] + p1[2] + p2[2]) / 3.0,
            ];
            let cx = (((centroid[0] - grid.origin[0]) / grid.edge).floor() as isize)
                .clamp(0, points_x as isize - 2) as usize;
            let cy = (((centroid[1] - grid.origin[1]) / grid.edge).floor() as isize)
                .clamp(0, points_y as isize - 2) as usize;
            let cz = (((centroid[2] - grid.origin[2]) / grid.edge).floor() as isize)
                .clamp(0, points_z as isize - 2) as usize;
            let mut has_inside = false;
            for dz in 0..=1 {
                for dy in 0..=1 {
                    for dx in 0..=1 {
                        if inside_grid[((cz + dz) * points_y + (cy + dy)) * points_x + (cx + dx)] {
                            has_inside = true;
                        }
                    }
                }
            }
            if has_inside {
                covered_tris += 1;
            }
        }
        let coverage = if valid_tris > 0 {
            covered_tris as f64 / valid_tris as f64
        } else {
            0.0
        };
        if coverage < SOLID_COVERAGE_THRESHOLD {
            use_thin_shell = true;
        }
    }

    if !use_thin_shell {
        let mut min_bound = [f64::INFINITY; 3];
        let mut max_bound = [f64::NEG_INFINITY; 3];
        for tri in indices.chunks_exact(3) {
            for &vid in tri {
                let base = vid as usize * 3;
                for axis in 0..3 {
                    min_bound[axis] = min_bound[axis].min(positions[base + axis]);
                    max_bound[axis] = max_bound[axis].max(positions[base + axis]);
                }
            }
        }
        let mesh_min_voxel = [
            ((min_bound[0] - grid.origin[0]) / grid.edge).floor() as isize - band_voxels - 1,
            ((min_bound[1] - grid.origin[1]) / grid.edge).floor() as isize - band_voxels - 1,
            ((min_bound[2] - grid.origin[2]) / grid.edge).floor() as isize - band_voxels - 1,
        ];
        let mesh_max_voxel = [
            ((max_bound[0] - grid.origin[0]) / grid.edge).ceil() as isize + band_voxels + 2,
            ((max_bound[1] - grid.origin[1]) / grid.edge).ceil() as isize + band_voxels + 2,
            ((max_bound[2] - grid.origin[2]) / grid.edge).ceil() as isize + band_voxels + 2,
        ];
        fill_octree_solid_fwn(
            [0, 0, 0],
            grid.points,
            mesh_min_voxel,
            mesh_max_voxel,
            grid,
            &marked,
            &winding_bvh,
            positions,
            indices,
            bvh,
            far_value,
            tolerance,
            &mut distances,
            &mut heap,
        );
        return (distances, SoupFieldKind::SolidFwn);
    }

    let is_planar = classify_planar_triangles(positions, indices);
    for gz in 1..(points_z - 1) {
        for gy in 1..(points_y - 1) {
            let row = (gz * points_y + gy) * points_x;
            for gx in 1..(points_x - 1) {
                let index = row + gx;
                if marked[index] == 0 {
                    distances[index] = far_value;
                    continue;
                }
                let pt = [
                    grid.origin[0] + gx as f64 * grid.edge,
                    grid.origin[1] + gy as f64 * grid.edge,
                    grid.origin[2] + gz as f64 * grid.edge,
                ];
                let (d_hybrid, _, _, _, _) =
                    hybrid_surface_query(pt, positions, indices, &is_planar, bvh, &mut heap);
                let raw = d_hybrid - shell_radius;
                distances[index] = if raw.abs() < tolerance { tolerance } else { raw };
            }
        }
    }
    (
        distances,
        SoupFieldKind::ThinShell {
            shell_radius,
            is_planar,
        },
    )
}

pub(crate) fn solve_soup_hermite_cell_point(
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
    field_kind: &SoupFieldKind,
    heap: &mut BinaryHeap<HeapNode>,
) -> [f64; 3] {
    if sharpness <= 0.0 || crossings.is_empty() {
        return mean_point;
    }
    let mut ata = [[0.0_f64; 3]; 3];
    let mut atb = [0.0_f64; 3];
    let mut constraint_count = 0usize;

    match field_kind {
        SoupFieldKind::SolidFwn => {
            let max_snap_dist = 0.90 * grid.edge;
            for &sample_point in crossings {
                let (dist_l2, tri_idx, closest) =
                    nearest_surface_query(sample_point, positions, indices, bvh, heap);
                if dist_l2 > max_snap_dist {
                    continue;
                }
                let i0 = indices[tri_idx * 3] as usize * 3;
                let i1 = indices[tri_idx * 3 + 1] as usize * 3;
                let i2 = indices[tri_idx * 3 + 2] as usize * 3;
                let p0 = [positions[i0], positions[i0 + 1], positions[i0 + 2]];
                let p1 = [positions[i1], positions[i1 + 1], positions[i1 + 2]];
                let p2 = [positions[i2], positions[i2 + 1], positions[i2 + 2]];
                let raw_n = cross3(sub3(p1, p0), sub3(p2, p0));
                let len = norm3(raw_n);
                if len <= 1e-18 {
                    continue;
                }
                let unit = [raw_n[0] / len, raw_n[1] / len, raw_n[2] / len];
                let rhs = dot3(unit, sub3(closest, mean_point));
                for row in 0..3 {
                    for col in 0..3 {
                        ata[row][col] += unit[row] * unit[col];
                    }
                    atb[row] += unit[row] * rhs;
                }
                constraint_count += 1;
            }
        }
        SoupFieldKind::ThinShell {
            shell_radius,
            is_planar,
        } => {
            for &sample_point in crossings {
                let (_, _, closest, unit_norm, tri_is_planar) =
                    hybrid_surface_query(sample_point, positions, indices, is_planar, bvh, heap);
                let diff = sub3(sample_point, closest);
                let plane_norm = if tri_is_planar && norm_sq3(unit_norm) > 0.25 {
                    let signed_perp = dot3(diff, unit_norm);
                    let par_vec = [
                        diff[0] - signed_perp * unit_norm[0],
                        diff[1] - signed_perp * unit_norm[1],
                        diff[2] - signed_perp * unit_norm[2],
                    ];
                    let par_len = norm3(par_vec);
                    if signed_perp.abs() >= par_len || par_len <= 1e-12 {
                        let sign = if signed_perp < 0.0 { -1.0 } else { 1.0 };
                        [unit_norm[0] * sign, unit_norm[1] * sign, unit_norm[2] * sign]
                    } else {
                        [
                            par_vec[0] / par_len,
                            par_vec[1] / par_len,
                            par_vec[2] / par_len,
                        ]
                    }
                } else {
                    let diff_len = norm3(diff);
                    if diff_len > 1e-12 {
                        [diff[0] / diff_len, diff[1] / diff_len, diff[2] / diff_len]
                    } else if norm_sq3(unit_norm) > 0.25 {
                        unit_norm
                    } else {
                        continue;
                    }
                };
                let plane_pt = [
                    closest[0] + plane_norm[0] * shell_radius,
                    closest[1] + plane_norm[1] * shell_radius,
                    closest[2] + plane_norm[2] * shell_radius,
                ];
                let rhs = dot3(plane_norm, sub3(plane_pt, mean_point));
                for row in 0..3 {
                    for col in 0..3 {
                        ata[row][col] += plane_norm[row] * plane_norm[col];
                    }
                    atb[row] += plane_norm[row] * rhs;
                }
                constraint_count += 1;
            }
        }
    }

    if constraint_count == 0 {
        return mean_point;
    }
    solve_regularized_qef(
        &mut ata,
        &atb,
        mean_point,
        sharpness,
        cell_x,
        cell_y,
        cell_z,
        grid,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bvh::build_triangle_bvh;

    #[test]
    fn hybrid_prism_preserves_90deg_corner_and_curved_l2_bowl() {
        // Two perpendicular triangles sharing edge (0, y, 0) form an open 90-deg corner.
        let corner_pos = vec![
            0.0, -1.0, 0.0,
            0.0,  1.0, 0.0,
           -1.0,  0.0, 0.0,
            0.0,  0.0, -1.0,
        ];
        let corner_idx = vec![0, 1, 2, 0, 3, 1];
        let planar_flags = classify_planar_triangles(&corner_pos, &corner_idx);
        assert_eq!(planar_flags, vec![true, true]);

        let bvh = build_triangle_bvh(&corner_pos, &corner_idx, 8, 64).expect("bvh");
        let mut heap = BinaryHeap::new();
        let (dist_corner, _, _, _, hit_planar) =
            hybrid_surface_query([0.1, 0.0, 0.1], &corner_pos, &corner_idx, &planar_flags, &bvh, &mut heap);
        assert!(hit_planar);
        assert!((dist_corner - 0.1).abs() < 1e-9, "prism corner dist should be r=0.1, got {dist_corner}");

        // Smooth curved quad ring (~22.5 deg dihedral) must classify as non-planar (false -> smooth L2).
        let mut ring_pos = Vec::new();
        let mut ring_idx = Vec::new();
        let segs = 16usize;
        for s_i in 0..segs {
            let theta = 2.0 * PI * (s_i as f64) / (segs as f64);
            let (cx, cz) = (theta.cos(), theta.sin());
            ring_pos.extend_from_slice(&[cx, -0.5, cz, cx, 0.5, cz]);
        }
        for s_i in 0..segs {
            let next_i = (s_i + 1) % segs;
            let a0 = (s_i * 2) as u32;
            let a1 = (s_i * 2 + 1) as u32;
            let b0 = (next_i * 2) as u32;
            let b1 = (next_i * 2 + 1) as u32;
            ring_idx.extend_from_slice(&[a0, b0, b1, a0, b1, a1]);
        }
        let ring_flags = classify_planar_triangles(&ring_pos, &ring_idx);
        assert!(ring_flags.iter().all(|&flag| !flag), "curved cylinder tris must use smooth L2");
    }
}
