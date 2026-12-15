use std::collections::BinaryHeap;
use std::f64::consts::PI;

use crate::bmesh::{derive_edges, AttributeBuffer, MeshData, EDGE_ATTR_SEAM, EDGE_ATTR_SHARP};
use crate::bvh::{build_triangle_bvh, TriangleBvh};
use crate::decimate::triangulate_mesh_with_faces;
use crate::normals::recalc_normals;
use crate::remesh::{nearest_surface_query, remesh_mesh, HeapNode, RemeshMode, MAX_REMESH_RESOLUTION};

const RETOPO_FACE_TOLERANCE: f64 = 0.15;
const RELAX_STEP: f64 = 0.5;
const SEARCH_ATTEMPTS: usize = 12;
const MIN_RETOPO_FACES: u32 = 6;
const MAX_RETOPO_FACES: u32 = 100_000;
const MAX_RELAX_ITERATIONS: u32 = 16;
const MIN_QUAD_CORNER_COS: f64 = -0.9659258262890683; // cos(165 deg)
const MAX_QUAD_CORNER_COS: f64 = 0.9659258262890683;  // cos(15 deg)
const MIN_QUAD_NORMAL_DOT: f64 = 0.2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum RetopoMode {
    Sharp = 0,
    Soup = 1,
    QuadFlow = 2,
}

impl RetopoMode {
    pub fn from_byte(byte: u8) -> Result<Self, String> {
        match byte {
            0 => Ok(RetopoMode::Sharp),
            1 => Ok(RetopoMode::Soup),
            2 => Ok(RetopoMode::QuadFlow),
            other => Err(format!("Unknown retopo mode id {other}.")),
        }
    }
}

#[derive(Clone, Debug)]
pub struct QuadRetopoResult {
    pub mesh: MeshData,
    pub fold_repairs: u32,
    pub mean_quad_quality: f32,
}

#[inline]
fn dot3(left: [f64; 3], right: [f64; 3]) -> f64 {
    left[0] * right[0] + left[1] * right[1] + left[2] * right[2]
}

#[inline]
fn sub3(left: [f64; 3], right: [f64; 3]) -> [f64; 3] {
    [left[0] - right[0], left[1] - right[1], left[2] - right[2]]
}

#[inline]
fn add3(left: [f64; 3], right: [f64; 3]) -> [f64; 3] {
    [left[0] + right[0], left[1] + right[1], left[2] + right[2]]
}

#[inline]
fn scale3(vector: [f64; 3], factor: f64) -> [f64; 3] {
    [vector[0] * factor, vector[1] * factor, vector[2] * factor]
}

#[inline]
fn cross3(left: [f64; 3], right: [f64; 3]) -> [f64; 3] {
    [
        left[1] * right[2] - left[2] * right[1],
        left[2] * right[0] - left[0] * right[2],
        left[0] * right[1] - left[1] * right[0],
    ]
}

#[inline]
fn norm_sq3(vector: [f64; 3]) -> f64 {
    vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2]
}

#[inline]
fn normalize3(vector: [f64; 3]) -> [f64; 3] {
    let length = norm_sq3(vector).sqrt();
    if length > 1e-18 {
        [vector[0] / length, vector[1] / length, vector[2] / length]
    } else {
        [0.0, 0.0, 0.0]
    }
}

#[inline]
fn read_pos_f64(positions: &[f32], vertex: usize) -> [f64; 3] {
    let base = vertex * 3;
    [
        positions[base] as f64,
        positions[base + 1] as f64,
        positions[base + 2] as f64,
    ]
}

fn edge_attr_flags(mesh: &MeshData, edge_count: usize, name: &str) -> Vec<bool> {
    let mut flags = vec![false; edge_count];
    if let Some(column) = mesh.attributes.edge.iter().find(|entry| entry.name == name) {
        let count = edge_count.min(column.buffer.len() / column.size.max(1));
        match &column.buffer {
            AttributeBuffer::Uint8(values) => {
                for i in 0..count {
                    flags[i] = values[i * column.size] != 0;
                }
            }
            AttributeBuffer::Uint16(values) => {
                for i in 0..count {
                    flags[i] = values[i * column.size] != 0;
                }
            }
            AttributeBuffer::Uint32(values) => {
                for i in 0..count {
                    flags[i] = values[i * column.size] != 0;
                }
            }
            AttributeBuffer::Int32(values) => {
                for i in 0..count {
                    flags[i] = values[i * column.size] != 0;
                }
            }
            AttributeBuffer::Float32(values) => {
                for i in 0..count {
                    flags[i] = values[i * column.size] != 0.0;
                }
            }
        }
    }
    flags
}

fn face_unit_normal(mesh: &MeshData, face: usize) -> [f64; 3] {
    let start = mesh.face_offsets[face] as usize;
    let end = mesh.face_offsets[face + 1] as usize;
    let mut nx = 0.0_f64;
    let mut ny = 0.0_f64;
    let mut nz = 0.0_f64;
    for corner in start..end {
        let next = if corner + 1 == end { start } else { corner + 1 };
        let point_a = read_pos_f64(&mesh.positions, mesh.corner_vertices[corner] as usize);
        let point_b = read_pos_f64(&mesh.positions, mesh.corner_vertices[next] as usize);
        nx += (point_a[1] - point_b[1]) * (point_a[2] + point_b[2]);
        ny += (point_a[2] - point_b[2]) * (point_a[0] + point_b[0]);
        nz += (point_a[0] - point_b[0]) * (point_a[1] + point_b[1]);
    }
    normalize3([nx, ny, nz])
}

#[derive(Clone)]
struct CreaseSpatialIndex {
    cell_size: f64,
    corner_entries: Vec<(u64, usize)>,
    segment_entries: Vec<(u64, usize)>,
}

fn spatial_cell_hash(cell_x: i64, cell_y: i64, cell_z: i64) -> u64 {
    let mut mixed = (cell_x as u64).wrapping_mul(73_856_093)
        ^ (cell_y as u64).wrapping_mul(19_349_663)
        ^ (cell_z as u64).wrapping_mul(83_492_791);
    mixed ^= mixed >> 33;
    mixed = mixed.wrapping_mul(0xff51_afd7_ed55_8ccd);
    mixed ^= mixed >> 33;
    mixed
}

fn cell_coord(value: f64, cell_size: f64) -> i64 {
    (value / cell_size).floor() as i64
}

#[derive(Clone)]
struct CreaseGraph {
    segments: Vec<([f64; 3], [f64; 3])>,
    corners: Vec<[f64; 3]>,
    dominant_frame: [[f64; 3]; 3],
}

fn extract_crease_graph_and_rosy(
    mesh: &MeshData,
    crease_angle_deg: f64,
    preserve_boundaries: bool,
) -> CreaseGraph {
    let vertex_count = mesh.vertex_count();
    let face_count = mesh.face_count();
    let (edge_vertices, corner_edges) = if !mesh.edge_vertices.is_empty() && mesh.corner_edges.len() == mesh.corner_count() {
        (mesh.edge_vertices.clone(), mesh.corner_edges.clone())
    } else {
        derive_edges(vertex_count, &mesh.face_offsets, &mesh.corner_vertices)
    };
    let edge_count = edge_vertices.len() / 2;
    let seam_flags = edge_attr_flags(mesh, edge_count, EDGE_ATTR_SEAM);
    let sharp_flags = edge_attr_flags(mesh, edge_count, EDGE_ATTR_SHARP);

    let mut edge_face_first = vec![-1_i32; edge_count];
    let mut edge_face_second = vec![-1_i32; edge_count];
    let mut edge_face_counts = vec![0_u8; edge_count];
    let mut face_normals = Vec::with_capacity(face_count);
    for face in 0..face_count {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        let normal = face_unit_normal(mesh, face);
        face_normals.push(normal);
        for corner in start..end {
            let edge = corner_edges[corner] as usize;
            let count = edge_face_counts[edge];
            if count == 0 {
                edge_face_first[edge] = face as i32;
                edge_face_counts[edge] = 1;
            } else if count == 1 {
                edge_face_second[edge] = face as i32;
                edge_face_counts[edge] = 2;
            } else {
                edge_face_counts[edge] = 3;
            }
        }
    }

    let cos_threshold = (crease_angle_deg * PI / 180.0).cos();
    let mut vertex_crease_count = vec![0_u16; vertex_count];
    let mut vertex_crease_first = vec![[0.0_f64; 3]; vertex_count];
    let mut vertex_crease_second = vec![[0.0_f64; 3]; vertex_count];
    let mut segments = Vec::new();
    let mut weighted_dir_sum = [0.0_f64; 3];

    for edge in 0..edge_count {
        let first_vertex = edge_vertices[edge * 2] as usize;
        let second_vertex = edge_vertices[edge * 2 + 1] as usize;
        let count = edge_face_counts[edge];
        let boundary = count != 2;
        let dihedral_crease = if count == 2 {
            let face_a = edge_face_first[edge] as usize;
            let face_b = edge_face_second[edge] as usize;
            dot3(face_normals[face_a], face_normals[face_b]) < cos_threshold
        } else {
            false
        };
        let hard = (boundary && preserve_boundaries) || seam_flags[edge] || sharp_flags[edge] || dihedral_crease;
        if hard {
            let point_a = read_pos_f64(&mesh.positions, first_vertex);
            let point_b = read_pos_f64(&mesh.positions, second_vertex);
            let delta = sub3(point_b, point_a);
            let length = norm_sq3(delta).sqrt();
            if length > 1e-12 {
                let direction = scale3(delta, 1.0 / length);
                segments.push((point_a, point_b));
                for endpoint in [first_vertex, second_vertex] {
                    let existing = vertex_crease_count[endpoint];
                    if existing == 0 {
                        vertex_crease_first[endpoint] = direction;
                    } else if existing == 1 {
                        vertex_crease_second[endpoint] = direction;
                    }
                    vertex_crease_count[endpoint] = existing.saturating_add(1);
                }
                let oriented = if direction[0] + direction[1] * 0.37 + direction[2] * 0.13 >= 0.0 {
                    direction
                } else {
                    scale3(direction, -1.0)
                };
                weighted_dir_sum = add3(weighted_dir_sum, scale3(oriented, length));
            }
        }
    }

    let mut corners = Vec::new();
    for vertex in 0..vertex_count {
        let count = vertex_crease_count[vertex];
        if count >= 3 {
            corners.push(read_pos_f64(&mesh.positions, vertex));
        } else if count == 2
            && dot3(vertex_crease_first[vertex], vertex_crease_second[vertex]).abs() < 0.8660254037844387
        {
            corners.push(read_pos_f64(&mesh.positions, vertex));
        }
    }

    let dominant_frame = if norm_sq3(weighted_dir_sum) > 1e-10 {
        let axis_first = normalize3(weighted_dir_sum);
        let mut second_sum = [0.0_f64; 3];
        for (point_a, point_b) in &segments {
            let delta = sub3(*point_b, *point_a);
            let length = norm_sq3(delta).sqrt();
            if length <= 1e-12 {
                continue;
            }
            let unit = scale3(delta, 1.0 / length);
            let projection = sub3(unit, scale3(axis_first, dot3(unit, axis_first)));
            let proj_len = norm_sq3(projection).sqrt();
            if proj_len > 0.25 {
                let proj_unit = scale3(projection, 1.0 / proj_len);
                let oriented = if proj_unit[0] + proj_unit[1] * 0.37 + proj_unit[2] * 0.13 >= 0.0 {
                    proj_unit
                } else {
                    scale3(proj_unit, -1.0)
                };
                second_sum = add3(second_sum, scale3(oriented, length * proj_len));
            }
        }
        let axis_second = if norm_sq3(second_sum) > 1e-10 {
            normalize3(sub3(second_sum, scale3(axis_first, dot3(second_sum, axis_first))))
        } else {
            let helper = if axis_first[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] };
            normalize3(cross3(helper, axis_first))
        };
        let axis_third = normalize3(cross3(axis_first, axis_second));
        let axis_aligned = (axis_first[0].abs() > 0.999 || axis_first[1].abs() > 0.999 || axis_first[2].abs() > 0.999)
            && (axis_second[0].abs() > 0.999 || axis_second[1].abs() > 0.999 || axis_second[2].abs() > 0.999);
        if axis_aligned {
            [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
        } else {
            [axis_first, axis_second, axis_third]
        }
    } else {
        [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
    };

    CreaseGraph {
        segments,
        corners,
        dominant_frame,
    }
}

fn build_crease_spatial_index(crease: &CreaseGraph, voxel_size: f64) -> Option<CreaseSpatialIndex> {
    if crease.segments.len() <= 32 && crease.corners.len() <= 32 {
        return None;
    }
    let mut max_seg_len = voxel_size * 0.5;
    for &(start, end) in &crease.segments {
        let len = norm_sq3(sub3(end, start)).sqrt();
        if len > max_seg_len {
            max_seg_len = len;
        }
    }
    let cell_size = (max_seg_len * 1.5).max(voxel_size).max(1e-6);
    let mut corner_entries = Vec::with_capacity(crease.corners.len());
    for (index, corner) in crease.corners.iter().enumerate() {
        let hash = spatial_cell_hash(
            cell_coord(corner[0], cell_size),
            cell_coord(corner[1], cell_size),
            cell_coord(corner[2], cell_size),
        );
        corner_entries.push((hash, index));
    }
    corner_entries.sort_unstable_by_key(|entry| entry.0);

    let mut segment_entries = Vec::with_capacity(crease.segments.len());
    for (index, &(start, end)) in crease.segments.iter().enumerate() {
        let min_x = cell_coord(start[0].min(end[0]), cell_size);
        let max_x = cell_coord(start[0].max(end[0]), cell_size);
        let min_y = cell_coord(start[1].min(end[1]), cell_size);
        let max_y = cell_coord(start[1].max(end[1]), cell_size);
        let min_z = cell_coord(start[2].min(end[2]), cell_size);
        let max_z = cell_coord(start[2].max(end[2]), cell_size);
        let span = (max_x - min_x + 1) * (max_y - min_y + 1) * (max_z - min_z + 1);
        if span <= 8 {
            for cz in min_z..=max_z {
                for cy in min_y..=max_y {
                    for cx in min_x..=max_x {
                        segment_entries.push((spatial_cell_hash(cx, cy, cz), index));
                    }
                }
            }
        } else {
            let mid = [
                0.5 * (start[0] + end[0]),
                0.5 * (start[1] + end[1]),
                0.5 * (start[2] + end[2]),
            ];
            segment_entries.push((
                spatial_cell_hash(
                    cell_coord(mid[0], cell_size),
                    cell_coord(mid[1], cell_size),
                    cell_coord(mid[2], cell_size),
                ),
                index,
            ));
        }
    }
    segment_entries.sort_unstable_by_key(|entry| entry.0);

    Some(CreaseSpatialIndex {
        cell_size,
        corner_entries,
        segment_entries,
    })
}

fn rotate_mesh_positions(positions: &[f32], frame: &[[f64; 3]; 3], transpose: bool) -> Vec<f32> {
    let mut output = vec![0.0_f32; positions.len()];
    let mut offset = 0;
    while offset + 2 < positions.len() {
        let point = [
            positions[offset] as f64,
            positions[offset + 1] as f64,
            positions[offset + 2] as f64,
        ];
        if transpose {
            output[offset] = dot3(point, frame[0]) as f32;
            output[offset + 1] = dot3(point, frame[1]) as f32;
            output[offset + 2] = dot3(point, frame[2]) as f32;
        } else {
            output[offset] = (point[0] * frame[0][0] + point[1] * frame[1][0] + point[2] * frame[2][0]) as f32;
            output[offset + 1] = (point[0] * frame[0][1] + point[1] * frame[1][1] + point[2] * frame[2][1]) as f32;
            output[offset + 2] = (point[0] * frame[0][2] + point[1] * frame[1][2] + point[2] * frame[2][2]) as f32;
        }
        offset += 3;
    }
    output
}

fn surface_area_and_longest(mesh: &MeshData, indices: &[u32]) -> (f64, f64) {
    let mut min_bound = [f64::INFINITY; 3];
    let mut max_bound = [f64::NEG_INFINITY; 3];
    for chunk in mesh.positions.chunks_exact(3) {
        for axis in 0..3 {
            let value = chunk[axis] as f64;
            min_bound[axis] = min_bound[axis].min(value);
            max_bound[axis] = max_bound[axis].max(value);
        }
    }
    let longest = (max_bound[0] - min_bound[0])
        .max(max_bound[1] - min_bound[1])
        .max(max_bound[2] - min_bound[2]);
    let mut area = 0.0_f64;
    for triangle in indices.chunks_exact(3) {
        let point_a = read_pos_f64(&mesh.positions, triangle[0] as usize);
        let point_b = read_pos_f64(&mesh.positions, triangle[1] as usize);
        let point_c = read_pos_f64(&mesh.positions, triangle[2] as usize);
        let crossed = cross3(sub3(point_b, point_a), sub3(point_c, point_a));
        area += 0.5 * norm_sq3(crossed).sqrt();
    }
    (area, longest)
}

fn search_remesh_for_target(
    mesh: &MeshData,
    remesh_mode: RemeshMode,
    target_faces: u32,
    area: f64,
    longest: f64,
) -> Result<(MeshData, f64), String> {
    let target = target_faces as f64;
    let max_resolution = MAX_REMESH_RESOLUTION as f64;
    let mut resolution = (longest * (target / area.max(1e-30)).sqrt()).clamp(2.0, max_resolution);
    let mut best: Option<(MeshData, f64, f64)> = None;
    let mut low_bracket: Option<(f64, usize)> = None;
    let mut high_bracket: Option<(f64, usize)> = None;
    let mut tried = Vec::new();

    for attempt in 0..SEARCH_ATTEMPTS {
        let outcome = remesh_mesh(mesh, remesh_mode, None, Some(resolution), 2, 1.0, 0.0);
        match outcome {
            Ok(result) => {
                let faces = result.mesh.face_count();
                let diff = (faces as f64 - target).abs();
                tried.push(format!("{faces} faces at res {:.3}", resolution));
                if best.as_ref().map_or(true, |(_, _, best_diff)| diff < *best_diff) {
                    best = Some((result.mesh.clone(), result.voxel_size, diff));
                }
                if diff <= RETOPO_FACE_TOLERANCE * target {
                    return Ok((result.mesh, result.voxel_size));
                }
                if (faces as f64) < target {
                    low_bracket = Some((resolution, faces));
                } else {
                    high_bracket = Some((resolution, faces));
                }
                let next = if let (Some((low_res, _)), Some((high_res, _))) = (low_bracket, high_bracket) {
                    0.5 * (low_res + high_res)
                } else {
                    (resolution * (target / (faces.max(1) as f64)).sqrt()).clamp(2.0, max_resolution)
                };
                if (next - resolution).abs() < 1e-4 && attempt >= 2 {
                    break;
                }
                resolution = next;
            }
            Err(err) => {
                if attempt + 1 >= SEARCH_ATTEMPTS && best.is_none() {
                    return Err(err);
                }
                resolution = (resolution * 1.15).clamp(2.0, max_resolution);
            }
        }
    }

    if let Some((mesh_out, voxel_size, best_diff)) = best {
        if best_diff <= RETOPO_FACE_TOLERANCE * target || target_faces <= 24 {
            return Ok((mesh_out, voxel_size));
        }
    }
    Err(format!(
        "retopo could not land within {}% of {target_faces} faces (tried {}).",
        (RETOPO_FACE_TOLERANCE * 100.0) as u32,
        tried.join("; ")
    ))
}

fn build_quad_adjacency(mesh: &MeshData) -> (Vec<Vec<usize>>, Vec<Vec<usize>>) {
    let vertex_count = mesh.vertex_count();
    let mut neighbors = vec![Vec::new(); vertex_count];
    let mut vertex_faces = vec![Vec::new(); vertex_count];
    for face in 0..mesh.face_count() {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        for corner in start..end {
            let vertex = mesh.corner_vertices[corner] as usize;
            let next = mesh.corner_vertices[if corner + 1 == end { start } else { corner + 1 }] as usize;
            if !neighbors[vertex].contains(&next) {
                neighbors[vertex].push(next);
            }
            if !neighbors[next].contains(&vertex) {
                neighbors[next].push(vertex);
            }
            vertex_faces[vertex].push(face);
        }
    }
    (neighbors, vertex_faces)
}

fn quad_face_normal(positions: &[f32], corners: &[u32]) -> [f64; 3] {
    let mut nx = 0.0_f64;
    let mut ny = 0.0_f64;
    let mut nz = 0.0_f64;
    let count = corners.len();
    for i in 0..count {
        let point_a = read_pos_f64(positions, corners[i] as usize);
        let point_b = read_pos_f64(positions, corners[(i + 1) % count] as usize);
        nx += (point_a[1] - point_b[1]) * (point_a[2] + point_b[2]);
        ny += (point_a[2] - point_b[2]) * (point_a[0] + point_b[0]);
        nz += (point_a[0] - point_b[0]) * (point_a[1] + point_b[1]);
    }
    normalize3([nx, ny, nz])
}

fn quad_corners_valid(
    positions: &[f32],
    mesh: &MeshData,
    face: usize,
    ref_normal: [f64; 3],
) -> bool {
    let start = mesh.face_offsets[face] as usize;
    let end = mesh.face_offsets[face + 1] as usize;
    let corners = &mesh.corner_vertices[start..end];
    let normal = quad_face_normal(positions, corners);
    if norm_sq3(normal) < 1e-12 {
        return false;
    }
    if norm_sq3(ref_normal) > 1e-12 && dot3(normal, ref_normal) < MIN_QUAD_NORMAL_DOT {
        return false;
    }
    let count = corners.len();
    for i in 0..count {
        let previous = read_pos_f64(positions, corners[(i + count - 1) % count] as usize);
        let current = read_pos_f64(positions, corners[i] as usize);
        let next = read_pos_f64(positions, corners[(i + 1) % count] as usize);
        let edge_next = sub3(next, current);
        let edge_prev = sub3(previous, current);
        let length_next = norm_sq3(edge_next).sqrt();
        let length_prev = norm_sq3(edge_prev).sqrt();
        if length_next <= 1e-12 || length_prev <= 1e-12 {
            return false;
        }
        let cos_angle = (dot3(edge_next, edge_prev) / (length_next * length_prev)).clamp(-1.0, 1.0);
        if cos_angle < MIN_QUAD_CORNER_COS || cos_angle > MAX_QUAD_CORNER_COS {
            return false;
        }
    }
    true
}

fn closest_point_on_segment(point: [f64; 3], start: [f64; 3], end: [f64; 3]) -> ([f64; 3], f64) {
    let segment = sub3(end, start);
    let len_sq = norm_sq3(segment);
    let t = if len_sq > 1e-18 {
        (dot3(sub3(point, start), segment) / len_sq).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let closest = add3(start, scale3(segment, t));
    (closest, norm_sq3(sub3(point, closest)))
}

fn nearest_crease_snap(
    point: [f64; 3],
    crease: &CreaseGraph,
    spatial_index: Option<&CreaseSpatialIndex>,
    max_dist_sq: f64,
) -> Option<(usize, [f64; 3], bool)> {
    let mut best_corner_sq = max_dist_sq;
    let mut best_corner = None;
    if let Some(index) = spatial_index {
        let base_x = cell_coord(point[0], index.cell_size);
        let base_y = cell_coord(point[1], index.cell_size);
        let base_z = cell_coord(point[2], index.cell_size);
        for dz in -1_i64..=1 {
            for dy in -1_i64..=1 {
                for dx in -1_i64..=1 {
                    let hash = spatial_cell_hash(base_x + dx, base_y + dy, base_z + dz);
                    let start = index.corner_entries.partition_point(|entry| entry.0 < hash);
                    let mut cursor = start;
                    while cursor < index.corner_entries.len() && index.corner_entries[cursor].0 == hash {
                        let corner = crease.corners[index.corner_entries[cursor].1];
                        let dist_sq = norm_sq3(sub3(point, corner));
                        if dist_sq < best_corner_sq {
                            best_corner_sq = dist_sq;
                            best_corner = Some(corner);
                        }
                        cursor += 1;
                    }
                }
            }
        }
    } else {
        for &corner in &crease.corners {
            let dist_sq = norm_sq3(sub3(point, corner));
            if dist_sq < best_corner_sq {
                best_corner_sq = dist_sq;
                best_corner = Some(corner);
            }
        }
    }
    if let Some(corner) = best_corner {
        return Some((usize::MAX, corner, true));
    }

    let mut best_seg_sq = max_dist_sq;
    let mut best_seg = None;
    if let Some(index) = spatial_index {
        let base_x = cell_coord(point[0], index.cell_size);
        let base_y = cell_coord(point[1], index.cell_size);
        let base_z = cell_coord(point[2], index.cell_size);
        for dz in -1_i64..=1 {
            for dy in -1_i64..=1 {
                for dx in -1_i64..=1 {
                    let hash = spatial_cell_hash(base_x + dx, base_y + dy, base_z + dz);
                    let start = index.segment_entries.partition_point(|entry| entry.0 < hash);
                    let mut cursor = start;
                    while cursor < index.segment_entries.len() && index.segment_entries[cursor].0 == hash {
                        let segment_index = index.segment_entries[cursor].1;
                        let (start_pt, end_pt) = crease.segments[segment_index];
                        let (closest, dist_sq) = closest_point_on_segment(point, start_pt, end_pt);
                        if dist_sq < best_seg_sq {
                            best_seg_sq = dist_sq;
                            best_seg = Some((segment_index, closest, false));
                        }
                        cursor += 1;
                    }
                }
            }
        }
    } else {
        for (segment_index, &(start, end)) in crease.segments.iter().enumerate() {
            let (closest, dist_sq) = closest_point_on_segment(point, start, end);
            if dist_sq < best_seg_sq {
                best_seg_sq = dist_sq;
                best_seg = Some((segment_index, closest, false));
            }
        }
    }
    best_seg
}

fn project_vertices_bvh_simd(
    positions: &mut [f32],
    locked_corners: &[bool],
    locked_segments: &[Option<usize>],
    crease: &CreaseGraph,
    source_positions: &[f64],
    source_indices: &[u32],
    bvh: &TriangleBvh,
    heap: &mut BinaryHeap<HeapNode>,
) {
    let vertex_count = positions.len() / 3;
    let mut batch_points = [[0.0_f32; 4]; 4];
    let mut vertex_offset = 0usize;
    while vertex_offset < vertex_count {
        let chunk = (vertex_count - vertex_offset).min(4);
        for lane in 0..chunk {
            let base = (vertex_offset + lane) * 3;
            batch_points[lane] = [positions[base], positions[base + 1], positions[base + 2], 0.0];
        }
        for lane in 0..chunk {
            let vertex = vertex_offset + lane;
            if locked_corners[vertex] {
                continue;
            }
            let point = [
                batch_points[lane][0] as f64,
                batch_points[lane][1] as f64,
                batch_points[lane][2] as f64,
            ];
            let projected = if let Some(seg_idx) = locked_segments[vertex] {
                let (start, end) = crease.segments[seg_idx];
                closest_point_on_segment(point, start, end).0
            } else {
                let (_, _, closest) = nearest_surface_query(point, source_positions, source_indices, bvh, heap);
                closest
            };
            let base = vertex * 3;
            positions[base] = projected[0] as f32;
            positions[base + 1] = projected[1] as f32;
            positions[base + 2] = projected[2] as f32;
        }
        vertex_offset += chunk;
    }
}

fn compute_mean_quad_quality(mesh: &MeshData) -> f32 {
    let face_count = mesh.face_count();
    if face_count == 0 {
        return 0.0;
    }
    let mut quality_sum = 0.0_f64;
    for face in 0..face_count {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        let count = end - start;
        if count != 4 {
            quality_sum += 0.5;
            continue;
        }
        let mut deviation_sum = 0.0_f64;
        for i in 0..4 {
            let previous = read_pos_f64(&mesh.positions, mesh.corner_vertices[start + (i + 3) % 4] as usize);
            let current = read_pos_f64(&mesh.positions, mesh.corner_vertices[start + i] as usize);
            let next = read_pos_f64(&mesh.positions, mesh.corner_vertices[start + (i + 1) % 4] as usize);
            let edge_next = sub3(next, current);
            let edge_prev = sub3(previous, current);
            let length_next = norm_sq3(edge_next).sqrt();
            let length_prev = norm_sq3(edge_prev).sqrt();
            if length_next <= 1e-12 || length_prev <= 1e-12 {
                deviation_sum += 90.0;
            } else {
                let cos_angle = (dot3(edge_next, edge_prev) / (length_next * length_prev)).clamp(-1.0, 1.0);
                let degrees = cos_angle.acos() * 180.0 / PI;
                deviation_sum += (degrees - 90.0).abs();
            }
        }
        let face_quality = (1.0 - (deviation_sum * 0.25) / 90.0).clamp(0.0, 1.0);
        quality_sum += face_quality;
    }
    (quality_sum / face_count as f64) as f32
}

pub fn quad_retopo(
    mesh: &MeshData,
    target_faces: u32,
    mode: RetopoMode,
    relax_iterations: u32,
    crease_angle_deg: f32,
    preserve_boundaries: bool,
) -> Result<QuadRetopoResult, String> {
    if target_faces < MIN_RETOPO_FACES || target_faces > MAX_RETOPO_FACES {
        return Err(format!(
            "retopo: targetFaces was {target_faces}; pass a whole number from {MIN_RETOPO_FACES} to {MAX_RETOPO_FACES}."
        ));
    }
    if relax_iterations > MAX_RELAX_ITERATIONS {
        return Err(format!(
            "retopo: relaxIterations was {relax_iterations}; pass a whole number from 0 to {MAX_RELAX_ITERATIONS}."
        ));
    }
    let crease_deg = crease_angle_deg as f64;
    if !crease_deg.is_finite() || !(0.0..=180.0).contains(&crease_deg) {
        return Err("retopo: creaseAngle must be from 0 to 180 degrees.".to_string());
    }
    if mesh.face_count() == 0 {
        return Err("retopo needs a mesh with at least one face.".to_string());
    }

    let (triangle_corners, _) = triangulate_mesh_with_faces(mesh)?;
    let source_indices: Vec<u32> = triangle_corners
        .into_iter()
        .map(|corner| mesh.corner_vertices[corner as usize])
        .collect();
    let source_positions: Vec<f64> = mesh.positions.iter().map(|&value| value as f64).collect();
    let bvh = build_triangle_bvh(&source_positions, &source_indices, 8, 64)?;
    let (area, longest) = surface_area_and_longest(mesh, &source_indices);

    let crease = if mode == RetopoMode::QuadFlow {
        extract_crease_graph_and_rosy(mesh, crease_deg, preserve_boundaries)
    } else {
        CreaseGraph {
            segments: Vec::new(),
            corners: Vec::new(),
            dominant_frame: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
        }
    };

    let identity = crease.dominant_frame == [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    let stripped_positions = if mode == RetopoMode::QuadFlow && !identity {
        rotate_mesh_positions(&mesh.positions, &crease.dominant_frame, true)
    } else {
        mesh.positions.clone()
    };
    let remesh_base = MeshData {
        positions: stripped_positions,
        face_offsets: mesh.face_offsets.clone(),
        corner_vertices: mesh.corner_vertices.clone(),
        edge_vertices: mesh.edge_vertices.clone(),
        corner_edges: mesh.corner_edges.clone(),
        attributes: mesh.attributes.clone(),
    };
    let aligned_input = if mesh.face_count() > 24_000 && (target_faces as usize) * 2 < mesh.face_count() {
        let proxy_target = ((target_faces as usize) * 2)
            .max(16_000)
            .min(mesh.face_count() / 2);
        let ratio = (proxy_target as f64 / mesh.face_count() as f64).clamp(0.05, 0.75);
        crate::decimate::decimate_ex(
            &remesh_base,
            &crate::decimate::DecimateExOptions {
                ratio,
                delimiter_mask: crate::decimate::DELIMIT_NORMAL
                    | crate::decimate::DELIMIT_MATERIAL
                    | crate::decimate::DELIMIT_SEAM
                    | crate::decimate::DELIMIT_SHARP,
                angle_limit_deg: crease_angle_deg as f64,
                barrier_weight: 100.0,
                uv_tolerance: 1e-4,
            },
        )
        .map(|result| result.mesh)
        .unwrap_or(remesh_base)
    } else {
        remesh_base
    };

    let (mut quad_mesh, voxel_size) = match mode {
        RetopoMode::Sharp => search_remesh_for_target(&aligned_input, RemeshMode::Sharp, target_faces, area, longest)?,
        RetopoMode::Soup => search_remesh_for_target(&aligned_input, RemeshMode::Soup, target_faces, area, longest)?,
        RetopoMode::QuadFlow => {
            match search_remesh_for_target(&aligned_input, RemeshMode::Sharp, target_faces, area, longest) {
                Ok(found) => found,
                Err(_) => search_remesh_for_target(&aligned_input, RemeshMode::Soup, target_faces, area, longest)?,
            }
        }
    };

    if mode == RetopoMode::QuadFlow && !identity {
        quad_mesh.positions = rotate_mesh_positions(&quad_mesh.positions, &crease.dominant_frame, false);
    }

    let vertex_count = quad_mesh.vertex_count();
    let (neighbors, vertex_faces) = build_quad_adjacency(&quad_mesh);
    let mut locked_corners = vec![false; vertex_count];
    let mut locked_segments: Vec<Option<usize>> = vec![None; vertex_count];
    let mut heap = BinaryHeap::with_capacity(64);
    let mut fold_repairs: u32 = 0;

    if mode == RetopoMode::QuadFlow && !crease.segments.is_empty() {
        let snap_dist_sq = (voxel_size * 0.45) * (voxel_size * 0.45);
        let spatial_index = build_crease_spatial_index(&crease, voxel_size);
        let mut ref_normals = Vec::with_capacity(8);
        for vertex in 0..vertex_count {
            let point = read_pos_f64(&quad_mesh.positions, vertex);
            if let Some((seg_idx, snapped, is_corner)) =
                nearest_crease_snap(point, &crease, spatial_index.as_ref(), snap_dist_sq)
            {
                let saved_point = read_pos_f64(&quad_mesh.positions, vertex);
                ref_normals.clear();
                for &face in &vertex_faces[vertex] {
                    let start = quad_mesh.face_offsets[face] as usize;
                    let end = quad_mesh.face_offsets[face + 1] as usize;
                    ref_normals.push(quad_face_normal(&quad_mesh.positions, &quad_mesh.corner_vertices[start..end]));
                }
                quad_mesh.positions[vertex * 3] = snapped[0] as f32;
                quad_mesh.positions[vertex * 3 + 1] = snapped[1] as f32;
                quad_mesh.positions[vertex * 3 + 2] = snapped[2] as f32;
                let valid = vertex_faces[vertex]
                    .iter()
                    .enumerate()
                    .all(|(slot, &face)| quad_corners_valid(&quad_mesh.positions, &quad_mesh, face, ref_normals[slot]));
                if valid {
                    if is_corner {
                        locked_corners[vertex] = true;
                    } else {
                        locked_segments[vertex] = Some(seg_idx);
                    }
                } else {
                    quad_mesh.positions[vertex * 3] = saved_point[0] as f32;
                    quad_mesh.positions[vertex * 3 + 1] = saved_point[1] as f32;
                    quad_mesh.positions[vertex * 3 + 2] = saved_point[2] as f32;
                    fold_repairs += 1;
                }
            }
        }
    }

    for _pass in 0..relax_iterations {
        let mut vertex_normals = vec![[0.0_f64; 3]; vertex_count];
        let mut pre_face_normals = Vec::with_capacity(quad_mesh.face_count());
        for face in 0..quad_mesh.face_count() {
            let start = quad_mesh.face_offsets[face] as usize;
            let end = quad_mesh.face_offsets[face + 1] as usize;
            let face_normal = quad_face_normal(&quad_mesh.positions, &quad_mesh.corner_vertices[start..end]);
            pre_face_normals.push(face_normal);
            for &corner_vertex in &quad_mesh.corner_vertices[start..end] {
                let vertex = corner_vertex as usize;
                vertex_normals[vertex] = add3(vertex_normals[vertex], face_normal);
            }
        }
        for normal in &mut vertex_normals {
            *normal = normalize3(*normal);
        }

        if mode == RetopoMode::QuadFlow {
            for vertex in 0..vertex_count {
                if locked_corners[vertex] || neighbors[vertex].is_empty() {
                    continue;
                }
                let old_point = read_pos_f64(&quad_mesh.positions, vertex);
                let mut average = [0.0_f64; 3];
                for &neighbor in &neighbors[vertex] {
                    average = add3(average, read_pos_f64(&quad_mesh.positions, neighbor));
                }
                average = scale3(average, 1.0 / neighbors[vertex].len() as f64);
                let mut step = sub3(average, old_point);
                if let Some(seg_idx) = locked_segments[vertex] {
                    let (start, end) = crease.segments[seg_idx];
                    let direction = normalize3(sub3(end, start));
                    step = scale3(direction, dot3(step, direction));
                } else {
                    let normal = vertex_normals[vertex];
                    step = sub3(step, scale3(normal, dot3(step, normal)));
                }

                let mut accepted = false;
                for scale_factor in [RELAX_STEP, RELAX_STEP * 0.5, RELAX_STEP * 0.25] {
                    let candidate = add3(old_point, scale3(step, scale_factor));
                    quad_mesh.positions[vertex * 3] = candidate[0] as f32;
                    quad_mesh.positions[vertex * 3 + 1] = candidate[1] as f32;
                    quad_mesh.positions[vertex * 3 + 2] = candidate[2] as f32;
                    let valid = vertex_faces[vertex]
                        .iter()
                        .all(|&face| quad_corners_valid(&quad_mesh.positions, &quad_mesh, face, pre_face_normals[face]));
                    if valid {
                        accepted = true;
                        if scale_factor < RELAX_STEP {
                            fold_repairs += 1;
                        }
                        break;
                    }
                }
                if !accepted {
                    quad_mesh.positions[vertex * 3] = old_point[0] as f32;
                    quad_mesh.positions[vertex * 3 + 1] = old_point[1] as f32;
                    quad_mesh.positions[vertex * 3 + 2] = old_point[2] as f32;
                    fold_repairs += 1;
                }
            }

            let saved = quad_mesh.positions.clone();
            project_vertices_bvh_simd(
                &mut quad_mesh.positions,
                &locked_corners,
                &locked_segments,
                &crease,
                &source_positions,
                &source_indices,
                &bvh,
                &mut heap,
            );
            for vertex in 0..vertex_count {
                let any_bad = vertex_faces[vertex]
                    .iter()
                    .any(|&face| !quad_corners_valid(&quad_mesh.positions, &quad_mesh, face, pre_face_normals[face]));
                if any_bad {
                    let base = vertex * 3;
                    quad_mesh.positions[base] = 0.5 * (saved[base] + quad_mesh.positions[base]);
                    quad_mesh.positions[base + 1] = 0.5 * (saved[base + 1] + quad_mesh.positions[base + 1]);
                    quad_mesh.positions[base + 2] = 0.5 * (saved[base + 2] + quad_mesh.positions[base + 2]);
                    let still_bad = vertex_faces[vertex]
                        .iter()
                        .any(|&face| !quad_corners_valid(&quad_mesh.positions, &quad_mesh, face, pre_face_normals[face]));
                    if still_bad {
                        quad_mesh.positions[base..base + 3].copy_from_slice(&saved[base..base + 3]);
                    }
                    fold_repairs += 1;
                }
            }
        } else {
            let mut relaxed = quad_mesh.positions.clone();
            for vertex in 0..vertex_count {
                if neighbors[vertex].is_empty() {
                    continue;
                }
                let old_point = read_pos_f64(&quad_mesh.positions, vertex);
                let mut average = [0.0_f64; 3];
                for &neighbor in &neighbors[vertex] {
                    average = add3(average, read_pos_f64(&quad_mesh.positions, neighbor));
                }
                average = scale3(average, 1.0 / neighbors[vertex].len() as f64);
                let step = sub3(average, old_point);
                let normal = vertex_normals[vertex];
                let along = dot3(step, normal);
                let base = vertex * 3;
                relaxed[base] += (RELAX_STEP * (step[0] - along * normal[0])) as f32;
                relaxed[base + 1] += (RELAX_STEP * (step[1] - along * normal[1])) as f32;
                relaxed[base + 2] += (RELAX_STEP * (step[2] - along * normal[2])) as f32;
            }
            quad_mesh.positions = relaxed;
            project_vertices_bvh_simd(
                &mut quad_mesh.positions,
                &locked_corners,
                &locked_segments,
                &crease,
                &source_positions,
                &source_indices,
                &bvh,
                &mut heap,
            );
        }
    }

    if relax_iterations == 0 || mode != RetopoMode::QuadFlow {
        let saved = quad_mesh.positions.clone();
        project_vertices_bvh_simd(
            &mut quad_mesh.positions,
            &locked_corners,
            &locked_segments,
            &crease,
            &source_positions,
            &source_indices,
            &bvh,
            &mut heap,
        );
        if mode == RetopoMode::QuadFlow {
            for vertex in 0..vertex_count {
                let any_bad = vertex_faces[vertex]
                    .iter()
                    .any(|&face| !quad_corners_valid(&quad_mesh.positions, &quad_mesh, face, [0.0, 0.0, 0.0]));
                if any_bad {
                    let base = vertex * 3;
                    quad_mesh.positions[base..base + 3].copy_from_slice(&saved[base..base + 3]);
                    fold_repairs += 1;
                }
            }
        }
    }

    let (edge_vertices, corner_edges) = derive_edges(
        quad_mesh.vertex_count(),
        &quad_mesh.face_offsets,
        &quad_mesh.corner_vertices,
    );
    quad_mesh.edge_vertices = edge_vertices;
    quad_mesh.corner_edges = corner_edges;
    let (oriented, _) = recalc_normals(&quad_mesh, false)?;
    let mean_quad_quality = compute_mean_quad_quality(&oriented);

    Ok(QuadRetopoResult {
        mesh: oriented,
        fold_repairs,
        mean_quad_quality,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bmesh::{BMeshArena, MeshAttributes};

    fn unit_cube() -> MeshData {
        let positions = vec![
            -0.5, -0.5, -0.5,
             0.5, -0.5, -0.5,
             0.5,  0.5, -0.5,
            -0.5,  0.5, -0.5,
            -0.5, -0.5,  0.5,
             0.5, -0.5,  0.5,
             0.5,  0.5,  0.5,
            -0.5,  0.5,  0.5,
        ];
        let face_offsets = vec![0, 4, 8, 12, 16, 20, 24];
        let corner_vertices = vec![
            0, 3, 2, 1,
            4, 5, 6, 7,
            0, 1, 5, 4,
            1, 2, 6, 5,
            2, 3, 7, 6,
            3, 0, 4, 7,
        ];
        let (edge_vertices, corner_edges) = derive_edges(8, &face_offsets, &corner_vertices);
        MeshData {
            positions,
            face_offsets,
            corner_vertices,
            edge_vertices,
            corner_edges,
            attributes: MeshAttributes::default(),
        }
    }

    #[test]
    fn quad_flow_retopo_produces_clean_manifold_quads() {
        let cube = unit_cube();
        let outcome = quad_retopo(&cube, 96, RetopoMode::QuadFlow, 3, 30.0, true).expect("quad_retopo");
        assert!(outcome.mesh.face_count() >= 80 && outcome.mesh.face_count() <= 112);
        let report = BMeshArena::from_mesh_data(&outcome.mesh).expect("arena").validate_topology();
        assert!(report.ok);
        assert_eq!(report.non_manifold_edges, 0);
        assert_eq!(report.inverted_winding_edges, 0);
        assert!(outcome.mean_quad_quality > 0.7);
    }
}
