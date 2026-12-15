use std::cmp::{Ordering, Reverse};
use std::collections::BinaryHeap;

use crate::bmesh::{
    derive_edges, AttributeBuffer, AttributeColumn, AttributeKind, Domain, MeshAttributes, MeshData,
    EDGE_ATTR_SEAM, EDGE_ATTR_SHARP,
};

const TAG_PREFIX: &str = "tag:";
const MATERIAL_SLOT_ATTRIBUTE: &str = "material_slot";
const UV_ATTRIBUTE: &str = "uv";

pub const MIN_DECIMATED_TRIANGLES: usize = 4;
const CONSTRAINT_WEIGHT: f64 = 100.0;
const MINIMUM_NORMAL_AGREEMENT: f64 = 0.2;
const MAXIMUM_DRIFT_IN_EDGE_LENGTHS: f64 = 1.5;
const MAX_EAR_CLIPPING_CORNERS: usize = 4096;

pub const DELIMIT_NORMAL: u8 = 1 << 0;
pub const DELIMIT_MATERIAL: u8 = 1 << 1;
pub const DELIMIT_SEAM: u8 = 1 << 2;
pub const DELIMIT_SHARP: u8 = 1 << 3;
pub const DELIMIT_UV: u8 = 1 << 4;

const EDGE_SET_EMPTY: u64 = u64::MAX;
const EDGE_SET_TOMBSTONE: u64 = u64::MAX - 1;

#[derive(Clone, Debug)]
struct FastEdgeSet {
    slots: Vec<u64>,
    count: usize,
    occupied: usize,
}

impl FastEdgeSet {
    fn new() -> Self {
        Self {
            slots: Vec::new(),
            count: 0,
            occupied: 0,
        }
    }

    #[inline]
    fn hash_key(key: u64) -> usize {
        let mixed = key.wrapping_mul(0x9e37_79b9_7f4a_7c15);
        (mixed ^ (mixed >> 29)) as usize
    }

    fn reserve_for_insert(&mut self) {
        if self.slots.is_empty() {
            self.slots = vec![EDGE_SET_EMPTY; 64];
            return;
        }
        if (self.occupied + 1) * 3 > self.slots.len() * 2 {
            let next_capacity = (self.count * 3).max(16).next_power_of_two();
            let old_slots = std::mem::replace(&mut self.slots, vec![EDGE_SET_EMPTY; next_capacity]);
            self.count = 0;
            self.occupied = 0;
            for key in old_slots {
                if key < EDGE_SET_TOMBSTONE {
                    self.insert(key);
                }
            }
        }
    }

    #[inline]
    fn contains(&self, key: u64) -> bool {
        if self.count == 0 {
            return false;
        }
        let mask = self.slots.len() - 1;
        let mut slot = Self::hash_key(key) & mask;
        loop {
            let entry = self.slots[slot];
            if entry == key {
                return true;
            }
            if entry == EDGE_SET_EMPTY {
                return false;
            }
            slot = (slot + 1) & mask;
        }
    }

    fn insert(&mut self, key: u64) -> bool {
        self.reserve_for_insert();
        let mask = self.slots.len() - 1;
        let mut slot = Self::hash_key(key) & mask;
        let mut first_tombstone = usize::MAX;
        loop {
            let entry = self.slots[slot];
            if entry == key {
                return false;
            }
            if entry == EDGE_SET_EMPTY {
                let target = if first_tombstone != usize::MAX {
                    first_tombstone
                } else {
                    self.occupied += 1;
                    slot
                };
                self.slots[target] = key;
                self.count += 1;
                return true;
            }
            if entry == EDGE_SET_TOMBSTONE && first_tombstone == usize::MAX {
                first_tombstone = slot;
            }
            slot = (slot + 1) & mask;
        }
    }

    fn remove(&mut self, key: u64) -> bool {
        if self.count == 0 {
            return false;
        }
        let mask = self.slots.len() - 1;
        let mut slot = Self::hash_key(key) & mask;
        loop {
            let entry = self.slots[slot];
            if entry == key {
                self.slots[slot] = EDGE_SET_TOMBSTONE;
                self.count -= 1;
                return true;
            }
            if entry == EDGE_SET_EMPTY {
                return false;
            }
            slot = (slot + 1) & mask;
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct DecimateExOptions {
    pub ratio: f64,
    pub delimiter_mask: u8,
    pub angle_limit_deg: f64,
    pub barrier_weight: f64,
    pub uv_tolerance: f64,
}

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
    first_ver: u32,
    second_ver: u32,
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
    #[inline]
    fn cmp(&self, other: &Self) -> Ordering {
        if self.cost < other.cost {
            Ordering::Less
        } else if self.cost > other.cost {
            Ordering::Greater
        } else {
            self.first
                .cmp(&other.first)
                .then_with(|| self.second.cmp(&other.second))
        }
    }
}

const INLINE_VERTEX_TRIS: usize = 8;

#[derive(Clone, Debug)]
struct VertexTris {
    inline: [u32; INLINE_VERTEX_TRIS],
    inline_len: u8,
    overflow: Vec<u32>,
}

impl VertexTris {
    #[inline]
    fn new() -> Self {
        Self {
            inline: [0; INLINE_VERTEX_TRIS],
            inline_len: 0,
            overflow: Vec::new(),
        }
    }

    #[inline]
    fn reserve_extra(&mut self, count: usize) {
        if count > INLINE_VERTEX_TRIS {
            self.overflow.reserve(count - INLINE_VERTEX_TRIS);
        }
    }

    #[inline]
    fn push(&mut self, triangle: u32) {
        let len = self.inline_len as usize;
        if len < INLINE_VERTEX_TRIS {
            self.inline[len] = triangle;
            self.inline_len = (len + 1) as u8;
        } else {
            self.overflow.push(triangle);
        }
    }

    #[inline]
    fn contains(&self, triangle: u32) -> bool {
        let len = self.inline_len as usize;
        for slot in 0..len {
            if self.inline[slot] == triangle {
                return true;
            }
        }
        if !self.overflow.is_empty() {
            return self.overflow.contains(&triangle);
        }
        false
    }

    #[inline]
    fn remove(&mut self, triangle: u32) {
        let len = self.inline_len as usize;
        for slot in 0..len {
            if self.inline[slot] == triangle {
                if let Some(last) = self.overflow.pop() {
                    self.inline[slot] = last;
                } else {
                    self.inline[slot] = self.inline[len - 1];
                    self.inline_len = (len - 1) as u8;
                }
                return;
            }
        }
        if let Some(pos) = self.overflow.iter().position(|&item| item == triangle) {
            self.overflow.swap_remove(pos);
        }
    }
}

impl Default for VertexTris {
    fn default() -> Self {
        Self::new()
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
        let point_a = mesh.corner_vertices[corner] as usize * 3;
        let point_b = mesh.corner_vertices[next] as usize * 3;
        let ax = mesh.positions[point_a] as f64;
        let ay = mesh.positions[point_a + 1] as f64;
        let az = mesh.positions[point_a + 2] as f64;
        let bx = mesh.positions[point_b] as f64;
        let by = mesh.positions[point_b + 1] as f64;
        let bz = mesh.positions[point_b + 2] as f64;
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

fn cross3(left: [f64; 3], right: [f64; 3]) -> [f64; 3] {
    [
        left[1] * right[2] - left[2] * right[1],
        left[2] * right[0] - left[0] * right[2],
        left[0] * right[1] - left[1] * right[0],
    ]
}

fn normalize3(vector: [f64; 3]) -> [f64; 3] {
    let len = (vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2]).sqrt();
    if len > 0.0 {
        [vector[0] / len, vector[1] / len, vector[2] / len]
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
        let vertex_base = mesh.corner_vertices[corner] as usize * 3;
        let dx = mesh.positions[vertex_base] as f64 - ox;
        let dy = mesh.positions[vertex_base + 1] as f64 - oy;
        let dz = mesh.positions[vertex_base + 2] as f64 - oz;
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
    let corner_count = mesh.corner_count();
    let mut all_triangles = corner_count == face_count * 3;
    let mut triangle_count = 0usize;
    if all_triangles {
        for face in 0..face_count {
            if mesh.face_offsets[face + 1] - mesh.face_offsets[face] != 3 {
                all_triangles = false;
                break;
            }
        }
    }
    if all_triangles {
        let triangle_corners: Vec<u32> = (0..corner_count as u32).collect();
        let triangle_faces: Vec<usize> = (0..face_count).collect();
        return Ok((triangle_corners, triangle_faces));
    }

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
fn quadric_error(quadric: &[f64; 10], x: f64, y: f64, z: f64) -> f64 {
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

#[inline]
fn optimal_point(quadric: &[f64; 10]) -> Option<[f64; 3]> {
    let [aa, ab, ac, ad, bb, bc, bd, cc, cd, _] = *quadric;
    let m00 = bb * cc - bc * bc;
    let m01 = ab * cc - bc * ac;
    let m02 = ab * bc - bb * ac;
    let determinant = aa * m00 - ab * m01 + ac * m02;
    let scale = aa.abs() * bb.abs() * cc.abs();
    if determinant.abs() <= 1e-9 * scale || scale == 0.0 {
        return None;
    }
    let inv_det = -1.0 / determinant;
    let b_c = bd * cc - bc * cd;
    let b_b = bd * bc - bb * cd;
    let a_c = ab * cd - bd * ac;
    let x = (ad * m00 - ab * b_c + ac * b_b) * inv_det;
    let y = (aa * b_c - ad * m01 + ac * a_c) * inv_det;
    let z = (aa * (bb * cd - bd * bc) - ab * a_c + ad * m02) * inv_det;
    if x.is_finite() && y.is_finite() && z.is_finite() {
        Some([x, y, z])
    } else {
        None
    }
}

#[inline]
fn edge_key(first: u32, second: u32) -> u64 {
    let low = first.min(second) as u64;
    let high = first.max(second) as u64;
    (low << 32) | high
}

fn attribute_nonzero(column: &AttributeColumn, index: usize) -> bool {
    let offset = index * column.size;
    match &column.buffer {
        AttributeBuffer::Uint8(values) => values.get(offset).copied().unwrap_or(0) != 0,
        AttributeBuffer::Uint16(values) => values.get(offset).copied().unwrap_or(0) != 0,
        AttributeBuffer::Uint32(values) => values.get(offset).copied().unwrap_or(0) != 0,
        AttributeBuffer::Int32(values) => values.get(offset).copied().unwrap_or(0) != 0,
        AttributeBuffer::Float32(values) => values.get(offset).copied().unwrap_or(0.0) != 0.0,
    }
}

fn face_signatures(mesh: &MeshData) -> Vec<u64> {
    let mut tag_columns: Vec<&AttributeColumn> = mesh
        .attributes
        .face
        .iter()
        .filter(|column| column.name.starts_with(TAG_PREFIX))
        .collect();
    if tag_columns.is_empty() {
        return Vec::new();
    }
    tag_columns.sort_by(|left, right| left.name.cmp(&right.name));
    let mut signatures = Vec::with_capacity(mesh.face_count());
    for face in 0..mesh.face_count() {
        let mut signature = 0_u64;
        for (index, column) in tag_columns.iter().enumerate() {
            let bit = if attribute_nonzero(column, face) { (index + 1) as u64 } else { 0 };
            signature = signature.wrapping_mul(1315423911).wrapping_add(bit);
        }
        signatures.push(signature);
    }
    signatures
}

fn read_material_slots(mesh: &MeshData) -> Option<(AttributeKind, Vec<i32>)> {
    let column = mesh.attributes.find(Domain::Face, MATERIAL_SLOT_ATTRIBUTE)?;
    let kind = column.buffer.kind();
    let count = mesh.face_count();
    let mut values = Vec::with_capacity(count);
    for face in 0..count {
        let offset = face * column.size;
        let slot = match &column.buffer {
            AttributeBuffer::Uint8(data) => data.get(offset).copied().unwrap_or(0) as i32,
            AttributeBuffer::Uint16(data) => data.get(offset).copied().unwrap_or(0) as i32,
            AttributeBuffer::Uint32(data) => data.get(offset).copied().unwrap_or(0) as i32,
            AttributeBuffer::Int32(data) => data.get(offset).copied().unwrap_or(0),
            AttributeBuffer::Float32(data) => data.get(offset).copied().unwrap_or(0.0) as i32,
        };
        values.push(slot);
    }
    Some((kind, values))
}

fn read_edge_attr_set(mesh: &MeshData, attr_name: &str, vertex_count: usize) -> (bool, FastEdgeSet, Vec<bool>) {
    let Some(column) = mesh.attributes.find(Domain::Edge, attr_name) else {
        return (false, FastEdgeSet::new(), Vec::new());
    };
    let mut set = FastEdgeSet::new();
    let mut vertex_flags = vec![false; vertex_count];
    let edge_count = mesh.edge_count();
    for edge in 0..edge_count {
        if attribute_nonzero(column, edge) {
            let first = mesh.edge_vertices[edge * 2];
            let second = mesh.edge_vertices[edge * 2 + 1];
            vertex_flags[first as usize] = true;
            vertex_flags[second as usize] = true;
            set.insert(edge_key(first, second));
        }
    }
    (true, set, vertex_flags)
}

fn read_triangle_uvs(mesh: &MeshData, triangle_corners: &[u32]) -> Option<Vec<[f32; 2]>> {
    let column = mesh.attributes.find(Domain::Corner, UV_ATTRIBUTE)?;
    if column.size != 2 {
        return None;
    }
    let AttributeBuffer::Float32(values) = &column.buffer else {
        return None;
    };
    let mut uvs = Vec::with_capacity(triangle_corners.len());
    for &corner in triangle_corners {
        let offset = corner as usize * 2;
        if offset + 1 < values.len() {
            uvs.push([values[offset], values[offset + 1]]);
        } else {
            uvs.push([0.0, 0.0]);
        }
    }
    Some(uvs)
}

#[inline]
fn uv_area_2d(first: [f32; 2], second: [f32; 2], third: [f32; 2]) -> f64 {
    let ux = (second[0] - first[0]) as f64;
    let uy = (second[1] - first[1]) as f64;
    let vx = (third[0] - first[0]) as f64;
    let vy = (third[1] - first[1]) as f64;
    ux * vy - uy * vx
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
    vertex_version: Vec<u32>,
    vertex_triangles: Vec<VertexTris>,
    face_normals_raw: Vec<[f64; 3]>,
    quadrics: Vec<f64>,
    constrained_vertex: Vec<bool>,
    constraint_edges: FastEdgeSet,
    constraint_degree: Vec<u32>,
    ex_options: Option<DecimateExOptions>,
    material_slots: Option<(AttributeKind, Vec<i32>)>,
    triangle_uvs: Option<Vec<[f32; 2]>>,
    seam_edges: FastEdgeSet,
    sharp_edges: FastEdgeSet,
    vertex_has_seam: Vec<bool>,
    vertex_has_sharp: Vec<bool>,
    has_seam_attr: bool,
    has_sharp_attr: bool,
    unique_edges: Vec<(u32, u32)>,
    neighbor_stamp: Vec<u32>,
    stamp_counter: u32,
    scratch_shared: Vec<usize>,
    scratch_neighbors: Vec<u32>,
    scratch_uv_updates: Vec<(usize, [f32; 2])>,
}

impl<'mesh> CollapseState<'mesh> {
    fn new(mesh: &'mesh MeshData, ex_options: Option<DecimateExOptions>) -> Result<Self, String> {
        let (triangle_corners, source_faces) = triangulate_mesh_with_faces(mesh)?;
        let triangle_count = source_faces.len();
        let triangles: Vec<u32> = if triangle_corners.len() == mesh.corner_count() {
            let mut identity = true;
            for (index, &corner) in triangle_corners.iter().enumerate() {
                if corner as usize != index {
                    identity = false;
                    break;
                }
            }
            if identity {
                mesh.corner_vertices.clone()
            } else {
                triangle_corners
                    .iter()
                    .map(|&corner| mesh.corner_vertices[corner as usize])
                    .collect()
            }
        } else {
            triangle_corners
                .iter()
                .map(|&corner| mesh.corner_vertices[corner as usize])
                .collect()
        };
        let vertex_count = mesh.vertex_count();
        let positions: Vec<f64> = mesh.positions.iter().map(|&value| value as f64).collect();
        let mut counts = vec![0_u32; vertex_count];
        for &vertex in &triangles {
            counts[vertex as usize] += 1;
        }
        let mut vertex_triangles = vec![VertexTris::new(); vertex_count];
        for vertex in 0..vertex_count {
            vertex_triangles[vertex].reserve_extra(counts[vertex] as usize);
        }
        for (tri, chunk) in triangles.chunks_exact(3).enumerate() {
            let tri_u32 = tri as u32;
            for &vertex in chunk {
                vertex_triangles[vertex as usize].push(tri_u32);
            }
        }
        let (material_slots, triangle_uvs, has_seam_attr, seam_edges, vertex_has_seam, has_sharp_attr, sharp_edges, vertex_has_sharp) =
            if ex_options.is_some() {
                let slots = read_material_slots(mesh);
                let uvs = read_triangle_uvs(mesh, &triangle_corners);
                let (has_seam, seams, seam_flags) = read_edge_attr_set(mesh, EDGE_ATTR_SEAM, vertex_count);
                let (has_sharp, sharps, sharp_flags) = read_edge_attr_set(mesh, EDGE_ATTR_SHARP, vertex_count);
                (slots, uvs, has_seam, seams, seam_flags, has_sharp, sharps, sharp_flags)
            } else {
                (None, None, false, FastEdgeSet::new(), Vec::new(), false, FastEdgeSet::new(), Vec::new())
            };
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
            vertex_version: vec![0_u32; vertex_count],
            vertex_triangles,
            face_normals_raw: vec![[0.0_f64; 3]; triangle_count],
            quadrics: vec![0.0_f64; vertex_count * 10],
            constrained_vertex: vec![false; vertex_count],
            constraint_edges: FastEdgeSet::new(),
            constraint_degree: vec![0; vertex_count],
            ex_options,
            material_slots,
            triangle_uvs,
            seam_edges,
            sharp_edges,
            vertex_has_seam,
            vertex_has_sharp,
            has_seam_attr,
            has_sharp_attr,
            unique_edges: Vec::new(),
            neighbor_stamp: vec![0_u32; vertex_count],
            stamp_counter: 0,
            scratch_shared: Vec::with_capacity(4),
            scratch_neighbors: Vec::with_capacity(16),
            scratch_uv_updates: Vec::with_capacity(16),
        };
        state.build_quadrics();
        Ok(state)
    }

    #[inline]
    fn triangle_normal_raw(&self, triangle: usize, replaced: Option<(u32, [f64; 3])>) -> [f64; 3] {
        let base_t = triangle * 3;
        let mut pts = [[0.0_f64; 3]; 3];
        for corner in 0..3 {
            let vertex = self.triangles[base_t + corner];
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

    fn edge_uv_continuous(&self, tri_a: usize, tri_b: usize, first: u32, second: u32, tolerance: f64) -> bool {
        let Some(uvs) = &self.triangle_uvs else {
            return true;
        };
        let find_uv = |tri: usize, vertex: u32| -> Option<[f32; 2]> {
            for corner in 0..3 {
                if self.triangles[tri * 3 + corner] == vertex {
                    return Some(uvs[tri * 3 + corner]);
                }
            }
            None
        };
        let (Some(uv_a0), Some(uv_a1), Some(uv_b0), Some(uv_b1)) = (
            find_uv(tri_a, first),
            find_uv(tri_a, second),
            find_uv(tri_b, first),
            find_uv(tri_b, second),
        ) else {
            return false;
        };
        ((uv_a0[0] - uv_b0[0]).abs() as f64) <= tolerance
            && ((uv_a0[1] - uv_b0[1]).abs() as f64) <= tolerance
            && ((uv_a1[0] - uv_b1[0]).abs() as f64) <= tolerance
            && ((uv_a1[1] - uv_b1[1]).abs() as f64) <= tolerance
    }

    fn build_quadrics(&mut self) {
        let signatures = face_signatures(self.mesh);
        let has_tags = !signatures.is_empty();
        let need_normals = self
            .ex_options
            .map_or(false, |options| (options.delimiter_mask & DELIMIT_NORMAL) != 0);
        let mut unit_normals = if need_normals {
            vec![[0.0_f64; 3]; self.triangle_count]
        } else {
            Vec::new()
        };
        let mut edge_entries: Vec<(u64, u32)> = Vec::with_capacity(self.triangle_count * 3);

        for triangle in 0..self.triangle_count {
            let normal = self.triangle_normal_raw(triangle, None);
            self.face_normals_raw[triangle] = normal;
            let length = (normal[0] * normal[0] + normal[1] * normal[1] + normal[2] * normal[2]).sqrt();
            if length > 0.0 {
                let ux = normal[0] / length;
                let uy = normal[1] / length;
                let uz = normal[2] / length;
                if need_normals {
                    unit_normals[triangle] = [ux, uy, uz];
                }
                let first = self.triangles[triangle * 3] as usize * 3;
                let plane_dist = -(ux * self.positions[first] + uy * self.positions[first + 1] + uz * self.positions[first + 2]);
                let weight = length * 0.5;
                for corner in 0..3 {
                    let vertex = self.triangles[triangle * 3 + corner] as usize;
                    add_plane(&mut self.quadrics, vertex, ux, uy, uz, plane_dist, weight);
                }
            }
            let base = triangle * 3;
            let v0 = self.triangles[base];
            let v1 = self.triangles[base + 1];
            let v2 = self.triangles[base + 2];
            edge_entries.push((edge_key(v0, v1), triangle as u32));
            edge_entries.push((edge_key(v1, v2), triangle as u32));
            edge_entries.push((edge_key(v2, v0), triangle as u32));
        }

        edge_entries.sort_unstable_by_key(|&(key, _)| key);
        self.unique_edges = Vec::with_capacity(edge_entries.len() / 2);

        let barrier_scale = self
            .ex_options
            .map(|options| options.barrier_weight)
            .unwrap_or(CONSTRAINT_WEIGHT);
        let normal_cos_limit = self
            .ex_options
            .map(|options| (options.angle_limit_deg * std::f64::consts::PI / 180.0).cos())
            .unwrap_or(1.0);

        let mut cursor = 0usize;
        while cursor < edge_entries.len() {
            let key = edge_entries[cursor].0;
            let mut end = cursor + 1;
            while end < edge_entries.len() && edge_entries[end].0 == key {
                end += 1;
            }
            let first = (key >> 32) as usize;
            let second = (key & 0xffff_ffff) as usize;
            self.unique_edges.push((first as u32, second as u32));

            let incident_count = end - cursor;
            let mut is_constraint = incident_count != 2;
            if !is_constraint && has_tags {
                let first_sig = signatures[self.source_faces[edge_entries[cursor].1 as usize]];
                let second_sig = signatures[self.source_faces[edge_entries[cursor + 1].1 as usize]];
                if first_sig != second_sig {
                    is_constraint = true;
                }
            }
            if !is_constraint {
                if let Some(options) = self.ex_options {
                    let tri_a = edge_entries[cursor].1 as usize;
                    let tri_b = edge_entries[cursor + 1].1 as usize;
                    if (options.delimiter_mask & DELIMIT_MATERIAL) != 0 {
                        if let Some((_, slots)) = &self.material_slots {
                            if slots[self.source_faces[tri_a]] != slots[self.source_faces[tri_b]] {
                                is_constraint = true;
                            }
                        }
                    }
                    if !is_constraint && (options.delimiter_mask & DELIMIT_SEAM) != 0 && self.seam_edges.contains(key) {
                        is_constraint = true;
                    }
                    if !is_constraint && (options.delimiter_mask & DELIMIT_SHARP) != 0 && self.sharp_edges.contains(key) {
                        is_constraint = true;
                    }
                    if !is_constraint && need_normals {
                        let normal_a = unit_normals[tri_a];
                        let normal_b = unit_normals[tri_b];
                        let dot = normal_a[0] * normal_b[0] + normal_a[1] * normal_b[1] + normal_a[2] * normal_b[2];
                        if dot < normal_cos_limit {
                            is_constraint = true;
                        }
                    }
                    if !is_constraint
                        && (options.delimiter_mask & DELIMIT_UV) != 0
                        && !self.edge_uv_continuous(tri_a, tri_b, first as u32, second as u32, options.uv_tolerance)
                    {
                        is_constraint = true;
                    }
                }
            }

            if is_constraint {
                self.constraint_edges.insert(key);
                self.constrained_vertex[first] = true;
                self.constrained_vertex[second] = true;
                self.constraint_degree[first] += 1;
                self.constraint_degree[second] += 1;
                for slot in cursor..end {
                    self.add_constraint_plane(first, second, edge_entries[slot].1 as usize, barrier_scale);
                }
            }
            cursor = end;
        }
    }

    fn add_constraint_plane(&mut self, first: usize, second: usize, triangle: usize, barrier_scale: f64) {
        let ex = self.positions[second * 3] - self.positions[first * 3];
        let ey = self.positions[second * 3 + 1] - self.positions[first * 3 + 1];
        let ez = self.positions[second * 3 + 2] - self.positions[first * 3 + 2];
        let face = self.face_normals_raw[triangle];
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
        let weight = barrier_scale * (ex * ex + ey * ey + ez * ez);
        add_plane(&mut self.quadrics, first, ux, uy, uz, plane_offset, weight);
        add_plane(&mut self.quadrics, second, ux, uy, uz, plane_offset, weight);
    }

    #[inline]
    fn next_stamp(&mut self) -> u32 {
        self.stamp_counter = self.stamp_counter.wrapping_add(1);
        if self.stamp_counter == 0 {
            self.neighbor_stamp.fill(0);
            self.stamp_counter = 1;
        }
        self.stamp_counter
    }

    fn collect_neighbors_into_scratch(&mut self, vertex: u32) {
        let stamp = self.next_stamp();
        self.scratch_neighbors.clear();
        let list = &self.vertex_triangles[vertex as usize];
        let inline_len = list.inline_len as usize;
        for slot in 0..inline_len {
            let base = list.inline[slot] as usize * 3;
            for corner in 0..3 {
                let candidate = self.triangles[base + corner];
                if candidate != vertex && self.neighbor_stamp[candidate as usize] != stamp {
                    self.neighbor_stamp[candidate as usize] = stamp;
                    self.scratch_neighbors.push(candidate);
                }
            }
        }
        for slot in 0..list.overflow.len() {
            let base = list.overflow[slot] as usize * 3;
            for corner in 0..3 {
                let candidate = self.triangles[base + corner];
                if candidate != vertex && self.neighbor_stamp[candidate as usize] != stamp {
                    self.neighbor_stamp[candidate as usize] = stamp;
                    self.scratch_neighbors.push(candidate);
                }
            }
        }
    }

    #[inline]
    fn choose_target(&self, first: u32, second: u32, first_constrained: bool, second_constrained: bool) -> ([f64; 3], f64) {
        let f_base = first as usize * 10;
        let s_base = second as usize * 10;
        let combined = [
            self.quadrics[f_base] + self.quadrics[s_base],
            self.quadrics[f_base + 1] + self.quadrics[s_base + 1],
            self.quadrics[f_base + 2] + self.quadrics[s_base + 2],
            self.quadrics[f_base + 3] + self.quadrics[s_base + 3],
            self.quadrics[f_base + 4] + self.quadrics[s_base + 4],
            self.quadrics[f_base + 5] + self.quadrics[s_base + 5],
            self.quadrics[f_base + 6] + self.quadrics[s_base + 6],
            self.quadrics[f_base + 7] + self.quadrics[s_base + 7],
            self.quadrics[f_base + 8] + self.quadrics[s_base + 8],
            self.quadrics[f_base + 9] + self.quadrics[s_base + 9],
        ];
        let point_first = [
            self.positions[first as usize * 3],
            self.positions[first as usize * 3 + 1],
            self.positions[first as usize * 3 + 2],
        ];
        let point_second = [
            self.positions[second as usize * 3],
            self.positions[second as usize * 3 + 1],
            self.positions[second as usize * 3 + 2],
        ];
        let mut candidates = [[0.0_f64; 3]; 4];
        let mut candidate_count;
        if self.ex_options.is_some()
            && self.constraint_degree[first as usize] >= 3
            && self.constraint_degree[second as usize] < 3
        {
            candidates[0] = point_first;
            candidate_count = 1;
        } else if self.ex_options.is_some()
            && self.constraint_degree[second as usize] >= 3
            && self.constraint_degree[first as usize] < 3
        {
            candidates[0] = point_second;
            candidate_count = 1;
        } else if first_constrained != second_constrained {
            candidates[0] = if first_constrained { point_first } else { point_second };
            candidate_count = 1;
        } else {
            let mid = [
                (point_first[0] + point_second[0]) * 0.5,
                (point_first[1] + point_second[1]) * 0.5,
                (point_first[2] + point_second[2]) * 0.5,
            ];
            candidates[0] = point_first;
            candidates[1] = point_second;
            candidates[2] = mid;
            candidate_count = 3;
            if !first_constrained {
                if let Some(opt) = optimal_point(&combined) {
                    let drift = ((opt[0] - mid[0]).powi(2) + (opt[1] - mid[1]).powi(2) + (opt[2] - mid[2]).powi(2)).sqrt();
                    let edge_len = ((point_first[0] - point_second[0]).powi(2) + (point_first[1] - point_second[1]).powi(2) + (point_first[2] - point_second[2]).powi(2)).sqrt();
                    if drift <= MAXIMUM_DRIFT_IN_EDGE_LENGTHS * edge_len {
                        candidates[3] = opt;
                        candidate_count = 4;
                    }
                }
            }
        }
        let mut best_point = candidates[0];
        let mut best_cost = f64::INFINITY;
        for slot in 0..candidate_count {
            let point = candidates[slot];
            let cost = quadric_error(&combined, point[0], point[1], point[2]).max(0.0);
            if cost < best_cost {
                best_cost = cost;
                best_point = point;
            }
        }
        (best_point, best_cost)
    }

    #[inline]
    fn collapse_uv_parameter(&self, first: u32, second: u32, point: [f64; 3]) -> f32 {
        let base_a = first as usize * 3;
        let base_b = second as usize * 3;
        let dx = self.positions[base_b] - self.positions[base_a];
        let dy = self.positions[base_b + 1] - self.positions[base_a + 1];
        let dz = self.positions[base_b + 2] - self.positions[base_a + 2];
        let len_sq = dx * dx + dy * dy + dz * dz;
        if len_sq <= 1e-24 {
            return 0.0;
        }
        let px = point[0] - self.positions[base_a];
        let py = point[1] - self.positions[base_a + 1];
        let pz = point[2] - self.positions[base_a + 2];
        ((px * dx + py * dy + pz * dz) / len_sq).clamp(0.0, 1.0) as f32
    }

    #[inline]
    fn interpolated_uv_for_corner(
        uvs: &[[f32; 2]],
        triangles: &[u32],
        shared: &[usize],
        first: u32,
        second: u32,
        target_uv_at_second: [f32; 2],
        param: f32,
    ) -> [f32; 2] {
        let mut best_uv_first: Option<[f32; 2]> = None;
        let mut best_dist = f32::INFINITY;
        for &shared_tri in shared {
            let base = shared_tri * 3;
            let mut uv_first = None;
            let mut uv_second = None;
            for corner in 0..3 {
                let vert = triangles[base + corner];
                if vert == first {
                    uv_first = Some(uvs[base + corner]);
                } else if vert == second {
                    uv_second = Some(uvs[base + corner]);
                }
            }
            if let (Some(cand_first), Some(cand_second)) = (uv_first, uv_second) {
                let du = cand_second[0] - target_uv_at_second[0];
                let dv = cand_second[1] - target_uv_at_second[1];
                let dist_sq = du * du + dv * dv;
                if dist_sq < best_dist {
                    best_dist = dist_sq;
                    best_uv_first = Some(cand_first);
                }
            }
        }
        if let Some(uv_first) = best_uv_first {
            [
                uv_first[0] + (target_uv_at_second[0] - uv_first[0]) * param,
                uv_first[1] + (target_uv_at_second[1] - uv_first[1]) * param,
            ]
        } else {
            target_uv_at_second
        }
    }

    fn keeps_uv_orientation(&mut self, first: u32, second: u32, point: [f64; 3]) -> bool {
        let Some(uvs) = &self.triangle_uvs else {
            return true;
        };
        let param = self.collapse_uv_parameter(first, second, point);
        self.scratch_uv_updates.clear();

        if param > 1e-6 {
            let list = &self.vertex_triangles[first as usize];
            let inline_len = list.inline_len as usize;
            let total_first = inline_len + list.overflow.len();
            for item_idx in 0..total_first {
                let tri = if item_idx < inline_len {
                    list.inline[item_idx] as usize
                } else {
                    list.overflow[item_idx - inline_len] as usize
                };
                if self.scratch_shared.contains(&tri) {
                    continue;
                }
                let base = tri * 3;
                let old_uvs = [uvs[base], uvs[base + 1], uvs[base + 2]];
                let area_before = uv_area_2d(old_uvs[0], old_uvs[1], old_uvs[2]);
                let mut new_uvs = old_uvs;
                for corner in 0..3 {
                    if self.triangles[base + corner] == first {
                        for &shared_tri in &self.scratch_shared {
                            let s_base = shared_tri * 3;
                            let mut uv_first = None;
                            let mut uv_second = None;
                            for shared_corner in 0..3 {
                                let vert = self.triangles[s_base + shared_corner];
                                if vert == first {
                                    uv_first = Some(uvs[s_base + shared_corner]);
                                } else if vert == second {
                                    uv_second = Some(uvs[s_base + shared_corner]);
                                }
                            }
                            if let (Some(cand_first), Some(cand_second)) = (uv_first, uv_second) {
                                let du = cand_first[0] - old_uvs[corner][0];
                                let dv = cand_first[1] - old_uvs[corner][1];
                                if du * du + dv * dv <= 1e-8 {
                                    let updated = [
                                        cand_first[0] + (cand_second[0] - cand_first[0]) * param,
                                        cand_first[1] + (cand_second[1] - cand_first[1]) * param,
                                    ];
                                    new_uvs[corner] = updated;
                                    self.scratch_uv_updates.push((base + corner, updated));
                                    break;
                                }
                            }
                        }
                    }
                }
                if area_before.abs() > 1e-12 {
                    let area_after = uv_area_2d(new_uvs[0], new_uvs[1], new_uvs[2]);
                    if area_before * area_after <= 0.0 {
                        return false;
                    }
                }
            }
        }

        let list = &self.vertex_triangles[second as usize];
        let inline_len = list.inline_len as usize;
        let total_second = inline_len + list.overflow.len();
        for item_idx in 0..total_second {
            let tri = if item_idx < inline_len {
                list.inline[item_idx] as usize
            } else {
                list.overflow[item_idx - inline_len] as usize
            };
            if self.scratch_shared.contains(&tri) {
                continue;
            }
            let base = tri * 3;
            let old_uvs = [uvs[base], uvs[base + 1], uvs[base + 2]];
            let area_before = uv_area_2d(old_uvs[0], old_uvs[1], old_uvs[2]);
            let mut new_uvs = old_uvs;
            for corner in 0..3 {
                if self.triangles[base + corner] == second {
                    let updated = Self::interpolated_uv_for_corner(
                        uvs,
                        &self.triangles,
                        &self.scratch_shared,
                        first,
                        second,
                        old_uvs[corner],
                        param,
                    );
                    new_uvs[corner] = updated;
                    self.scratch_uv_updates.push((base + corner, updated));
                }
            }
            if area_before.abs() > 1e-12 {
                let area_after = uv_area_2d(new_uvs[0], new_uvs[1], new_uvs[2]);
                if area_before * area_after <= 0.0 {
                    return false;
                }
            }
        }
        true
    }

    fn keeps_orientation(&self, first: u32, second: u32, shared: &[usize], point: [f64; 3]) -> bool {
        let min_agree_sq = MINIMUM_NORMAL_AGREEMENT * MINIMUM_NORMAL_AGREEMENT;
        for vertex in [first, second] {
            let list = &self.vertex_triangles[vertex as usize];
            let inline_len = list.inline_len as usize;
            let total = inline_len + list.overflow.len();
            for item_idx in 0..total {
                let tri = if item_idx < inline_len {
                    list.inline[item_idx] as usize
                } else {
                    list.overflow[item_idx - inline_len] as usize
                };
                if shared.contains(&tri) {
                    continue;
                }
                let before = self.face_normals_raw[tri];
                let after = self.triangle_normal_raw(tri, Some((vertex, point)));
                let len_before_sq = before[0] * before[0] + before[1] * before[1] + before[2] * before[2];
                let len_after_sq = after[0] * after[0] + after[1] * after[1] + after[2] * after[2];
                let lengths_sq = len_before_sq * len_after_sq;
                if lengths_sq == 0.0 {
                    return false;
                }
                let dot = before[0] * after[0] + before[1] * after[1] + before[2] * after[2];
                if dot <= 0.0 || dot * dot < min_agree_sq * lengths_sq {
                    return false;
                }
            }
        }
        true
    }

    fn evaluate(&mut self, first: u32, second: u32) -> Option<([f64; 3], f64)> {
        self.scratch_shared.clear();
        let list_first = &self.vertex_triangles[first as usize];
        let list_second = &self.vertex_triangles[second as usize];
        let inline_len = list_first.inline_len as usize;
        for slot in 0..inline_len {
            let tri_u32 = list_first.inline[slot];
            if list_second.contains(tri_u32) {
                self.scratch_shared.push(tri_u32 as usize);
            }
        }
        for &tri_u32 in &list_first.overflow {
            if list_second.contains(tri_u32) {
                self.scratch_shared.push(tri_u32 as usize);
            }
        }
        let shared_len = self.scratch_shared.len();
        if shared_len == 0 {
            return None;
        }
        let first_constrained = self.constrained_vertex[first as usize];
        let second_constrained = self.constrained_vertex[second as usize];
        if first_constrained
            && second_constrained
            && !self.constraint_edges.contains(edge_key(first, second))
        {
            return None;
        }
        if self.ex_options.is_some()
            && self.constraint_degree[first as usize] >= 3
            && self.constraint_degree[second as usize] >= 3
        {
            return None;
        }

        let mark_first = self.next_stamp();
        {
            let list = &self.vertex_triangles[first as usize];
            let inline_len = list.inline_len as usize;
            for slot in 0..inline_len {
                let base = list.inline[slot] as usize * 3;
                for corner in 0..3 {
                    let candidate = self.triangles[base + corner];
                    if candidate != first {
                        self.neighbor_stamp[candidate as usize] = mark_first;
                    }
                }
            }
            for &tri_u32 in &list.overflow {
                let base = tri_u32 as usize * 3;
                for corner in 0..3 {
                    let candidate = self.triangles[base + corner];
                    if candidate != first {
                        self.neighbor_stamp[candidate as usize] = mark_first;
                    }
                }
            }
        }
        let mark_second = self.next_stamp();
        let mut common_count = 0usize;
        {
            let list = &self.vertex_triangles[second as usize];
            let inline_len = list.inline_len as usize;
            for slot in 0..inline_len {
                let base = list.inline[slot] as usize * 3;
                for corner in 0..3 {
                    let candidate = self.triangles[base + corner];
                    if candidate != second {
                        let prev_stamp = self.neighbor_stamp[candidate as usize];
                        if prev_stamp == mark_first {
                            common_count += 1;
                            self.neighbor_stamp[candidate as usize] = mark_second;
                        } else if prev_stamp != mark_second {
                            self.neighbor_stamp[candidate as usize] = mark_second;
                        }
                    }
                }
            }
            for &tri_u32 in &list.overflow {
                let base = tri_u32 as usize * 3;
                for corner in 0..3 {
                    let candidate = self.triangles[base + corner];
                    if candidate != second {
                        let prev_stamp = self.neighbor_stamp[candidate as usize];
                        if prev_stamp == mark_first {
                            common_count += 1;
                            self.neighbor_stamp[candidate as usize] = mark_second;
                        } else if prev_stamp != mark_second {
                            self.neighbor_stamp[candidate as usize] = mark_second;
                        }
                    }
                }
            }
        }
        if common_count != shared_len {
            return None;
        }

        let (point, cost) = self.choose_target(first, second, first_constrained, second_constrained);
        if !self.keeps_orientation(first, second, &self.scratch_shared, point) {
            return None;
        }
        if self.ex_options.is_some() && !self.keeps_uv_orientation(first, second, point) {
            return None;
        }
        Some((point, cost))
    }

    #[inline]
    fn drop_triangle(&mut self, vertex: u32, triangle: u32) {
        self.vertex_triangles[vertex as usize].remove(triangle);
    }

    fn move_constraint_edges(&mut self, first: u32, second: u32) {
        let s_idx = second as usize;
        let has_constraints = self.constrained_vertex[s_idx];
        let has_seam = !self.vertex_has_seam.is_empty() && self.vertex_has_seam[s_idx];
        let has_sharp = !self.vertex_has_sharp.is_empty() && self.vertex_has_sharp[s_idx];
        if !has_constraints && !has_seam && !has_sharp {
            return;
        }
        self.collect_neighbors_into_scratch(second);
        let f_idx = first as usize;
        for index in 0..self.scratch_neighbors.len() {
            let other = self.scratch_neighbors[index];
            let key = edge_key(second, other);
            let moved_key = edge_key(first, other);
            if has_seam && self.seam_edges.remove(key) && other != first {
                self.seam_edges.insert(moved_key);
                self.vertex_has_seam[f_idx] = true;
            }
            if has_sharp && self.sharp_edges.remove(key) && other != first {
                self.sharp_edges.insert(moved_key);
                self.vertex_has_sharp[f_idx] = true;
            }
            if has_constraints && self.constraint_edges.remove(key) {
                if other != first {
                    self.constraint_edges.insert(moved_key);
                } else {
                    self.constraint_degree[f_idx] = self.constraint_degree[f_idx].saturating_sub(1);
                    self.constraint_degree[s_idx] = self.constraint_degree[s_idx].saturating_sub(1);
                }
            }
        }
        if self.ex_options.is_some() {
            self.constraint_degree[f_idx] =
                self.constraint_degree[f_idx].saturating_add(self.constraint_degree[s_idx]);
            self.constraint_degree[s_idx] = 0;
        }
    }

    fn collapse(&mut self, first: u32, second: u32, point: [f64; 3]) {
        if let Some(uvs_mut) = &mut self.triangle_uvs {
            for &(slot, uv_val) in &self.scratch_uv_updates {
                uvs_mut[slot] = uv_val;
            }
        }

        self.move_constraint_edges(first, second);
        let incident = std::mem::take(&mut self.vertex_triangles[second as usize]);
        let inline_len = incident.inline_len as usize;
        let total = inline_len + incident.overflow.len();
        for item_idx in 0..total {
            let tri_u32 = if item_idx < inline_len {
                incident.inline[item_idx]
            } else {
                incident.overflow[item_idx - inline_len]
            };
            let tri = tri_u32 as usize;
            let base = tri * 3;
            let corners = [self.triangles[base], self.triangles[base + 1], self.triangles[base + 2]];
            if corners.contains(&first) {
                self.alive[tri] = false;
                self.alive_count -= 1;
                for vertex in corners {
                    if vertex != second {
                        self.drop_triangle(vertex, tri_u32);
                    }
                }
                continue;
            }
            for offset in 0..3 {
                if self.triangles[base + offset] == second {
                    self.triangles[base + offset] = first;
                    break;
                }
            }
            self.vertex_triangles[first as usize].push(tri_u32);
        }

        let f_pos = first as usize * 3;
        self.positions[f_pos] = point[0];
        self.positions[f_pos + 1] = point[1];
        self.positions[f_pos + 2] = point[2];
        let f_q = first as usize * 10;
        let s_q = second as usize * 10;
        for slot in 0..10 {
            self.quadrics[f_q + slot] += self.quadrics[s_q + slot];
        }
        {
            let list = &self.vertex_triangles[first as usize];
            let inline_len = list.inline_len as usize;
            for slot in 0..inline_len {
                let tri = list.inline[slot] as usize;
                self.face_normals_raw[tri] = self.triangle_normal_raw(tri, None);
            }
            for &tri_u32 in &list.overflow {
                let tri = tri_u32 as usize;
                self.face_normals_raw[tri] = self.triangle_normal_raw(tri, None);
            }
        }
        self.constrained_vertex[first as usize] |= self.constrained_vertex[second as usize];
        self.vertex_alive[second as usize] = false;
        self.vertex_version[first as usize] = self.vertex_version[first as usize].wrapping_add(1);
        self.vertex_version[second as usize] = self.vertex_version[second as usize].wrapping_add(1);
    }

    fn run(&mut self, target_triangles: usize) {
        let initial_edges = std::mem::take(&mut self.unique_edges);
        let mut heap_entries = Vec::with_capacity(initial_edges.len());
        let has_ex = self.ex_options.is_some();
        for (first, second) in initial_edges {
            let fc = self.constrained_vertex[first as usize];
            let sc = self.constrained_vertex[second as usize];
            if fc && sc && !self.constraint_edges.contains(edge_key(first, second)) {
                continue;
            }
            if has_ex && self.constraint_degree[first as usize] >= 3 && self.constraint_degree[second as usize] >= 3 {
                continue;
            }
            let (_, cost) = self.choose_target(first, second, fc, sc);
            if cost.is_finite() {
                heap_entries.push(Reverse(HeapEntry {
                    cost,
                    first,
                    second,
                    first_ver: 0,
                    second_ver: 0,
                }));
            }
        }
        let mut heap = BinaryHeap::from(heap_entries);

        while self.alive_count > target_triangles {
            let Some(Reverse(entry)) = heap.pop() else {
                break;
            };
            let f_idx = entry.first as usize;
            let s_idx = entry.second as usize;
            if !self.vertex_alive[f_idx]
                || !self.vertex_alive[s_idx]
                || entry.first_ver != self.vertex_version[f_idx]
                || entry.second_ver != self.vertex_version[s_idx]
            {
                continue;
            }
            let Some((point, _current_cost)) = self.evaluate(entry.first, entry.second) else {
                continue;
            };
            self.collapse(entry.first, entry.second, point);

            self.collect_neighbors_into_scratch(entry.first);
            let fc = self.constrained_vertex[f_idx];
            let f_ver = self.vertex_version[f_idx];
            let f_deg_high = has_ex && self.constraint_degree[f_idx] >= 3;
            for slot in 0..self.scratch_neighbors.len() {
                let neighbor = self.scratch_neighbors[slot];
                let n_idx = neighbor as usize;
                let sc = self.constrained_vertex[n_idx];
                if fc && sc && !self.constraint_edges.contains(edge_key(entry.first, neighbor)) {
                    continue;
                }
                if f_deg_high && self.constraint_degree[n_idx] >= 3 {
                    continue;
                }
                let (_, cost) = self.choose_target(entry.first, neighbor, fc, sc);
                if cost.is_finite() {
                    heap.push(Reverse(HeapEntry {
                        cost,
                        first: entry.first,
                        second: neighbor,
                        first_ver: f_ver,
                        second_ver: self.vertex_version[n_idx],
                    }));
                }
            }
        }
    }

    fn build_output(&self, include_extended: bool) -> MeshData {
        let mut vertex_map = vec![-1_i32; self.vertex_count];
        let mut inverse_vertex_map = if self.has_seam_attr || self.has_sharp_attr {
            Vec::with_capacity(self.vertex_count)
        } else {
            Vec::new()
        };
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
                let vertex = self.triangles[tri * 3 + corner] as usize;
                if vertex_map[vertex] < 0 {
                    let mapped = (out_positions.len() / 3) as i32;
                    vertex_map[vertex] = mapped;
                    if !inverse_vertex_map.is_empty() || self.has_seam_attr || self.has_sharp_attr {
                        inverse_vertex_map.push(vertex);
                    }
                    out_positions.push(self.positions[vertex * 3] as f32);
                    out_positions.push(self.positions[vertex * 3 + 1] as f32);
                    out_positions.push(self.positions[vertex * 3 + 2] as f32);
                }
                corner_vertices[slot * 3 + corner] = vertex_map[vertex] as u32;
            }
        }
        let face_offsets: Vec<u32> = (0..=kept_triangles.len()).map(|i| (i * 3) as u32).collect();
        let mut face_attrs = Vec::new();
        for column in &self.mesh.attributes.face {
            if !column.name.starts_with(TAG_PREFIX) {
                continue;
            }
            let data: Vec<u8> = kept_triangles
                .iter()
                .map(|&tri| if attribute_nonzero(column, self.source_faces[tri]) { 1 } else { 0 })
                .collect();
            face_attrs.push(AttributeColumn {
                name: column.name.clone(),
                size: 1,
                buffer: AttributeBuffer::Uint8(data),
            });
        }

        if !include_extended {
            return MeshData {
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
            };
        }

        if let Some((kind, slots)) = &self.material_slots {
            let buffer = match kind {
                AttributeKind::Uint8 => AttributeBuffer::Uint8(
                    kept_triangles.iter().map(|&tri| slots[self.source_faces[tri]] as u8).collect(),
                ),
                AttributeKind::Uint16 => AttributeBuffer::Uint16(
                    kept_triangles.iter().map(|&tri| slots[self.source_faces[tri]] as u16).collect(),
                ),
                AttributeKind::Uint32 => AttributeBuffer::Uint32(
                    kept_triangles.iter().map(|&tri| slots[self.source_faces[tri]] as u32).collect(),
                ),
                AttributeKind::Int32 => AttributeBuffer::Int32(
                    kept_triangles.iter().map(|&tri| slots[self.source_faces[tri]]).collect(),
                ),
                AttributeKind::Float32 => AttributeBuffer::Float32(
                    kept_triangles.iter().map(|&tri| slots[self.source_faces[tri]] as f32).collect(),
                ),
            };
            face_attrs.push(AttributeColumn {
                name: MATERIAL_SLOT_ATTRIBUTE.to_string(),
                size: 1,
                buffer,
            });
        }

        let mut corner_attrs = Vec::new();
        if let Some(uvs) = &self.triangle_uvs {
            let mut out_uvs = Vec::with_capacity(kept_triangles.len() * 6);
            for &tri in &kept_triangles {
                let base = tri * 3;
                for corner in 0..3 {
                    let uv = uvs[base + corner];
                    out_uvs.push(uv[0]);
                    out_uvs.push(uv[1]);
                }
            }
            corner_attrs.push(AttributeColumn {
                name: UV_ATTRIBUTE.to_string(),
                size: 2,
                buffer: AttributeBuffer::Float32(out_uvs),
            });
        }

        let out_vertex_count = out_positions.len() / 3;
        let (edge_vertices, corner_edges) = derive_edges(out_vertex_count, &face_offsets, &corner_vertices);
        let out_edge_count = edge_vertices.len() / 2;
        let mut edge_attrs = Vec::new();
        if self.has_seam_attr {
            let mut out_seam = vec![0_u8; out_edge_count];
            for edge in 0..out_edge_count {
                let first_old = inverse_vertex_map[edge_vertices[edge * 2] as usize] as u32;
                let second_old = inverse_vertex_map[edge_vertices[edge * 2 + 1] as usize] as u32;
                if self.seam_edges.contains(edge_key(first_old, second_old)) {
                    out_seam[edge] = 1;
                }
            }
            edge_attrs.push(AttributeColumn {
                name: EDGE_ATTR_SEAM.to_string(),
                size: 1,
                buffer: AttributeBuffer::Uint8(out_seam),
            });
        }
        if self.has_sharp_attr {
            let mut out_sharp = vec![0_u8; out_edge_count];
            for edge in 0..out_edge_count {
                let first_old = inverse_vertex_map[edge_vertices[edge * 2] as usize] as u32;
                let second_old = inverse_vertex_map[edge_vertices[edge * 2 + 1] as usize] as u32;
                if self.sharp_edges.contains(edge_key(first_old, second_old)) {
                    out_sharp[edge] = 1;
                }
            }
            edge_attrs.push(AttributeColumn {
                name: EDGE_ATTR_SHARP.to_string(),
                size: 1,
                buffer: AttributeBuffer::Uint8(out_sharp),
            });
        }

        MeshData {
            positions: out_positions,
            face_offsets,
            corner_vertices,
            edge_vertices,
            corner_edges,
            attributes: MeshAttributes {
                point: Vec::new(),
                edge: edge_attrs,
                face: face_attrs,
                corner: corner_attrs,
            },
        }
    }
}

pub fn decimate_collapse(mesh: &MeshData, ratio: f64) -> Result<DecimateResult, String> {
    if !ratio.is_finite() || ratio <= 0.0 || ratio > 1.0 {
        return Err("ratio must be above 0 and at most 1.".to_string());
    }
    let mut state = CollapseState::new(mesh, None)?;
    let before = state.alive_count;
    let target = MIN_DECIMATED_TRIANGLES.max((before as f64 * ratio).ceil() as usize);
    state.run(target);
    let reduced = state.build_output(false);
    let after = reduced.face_count();
    Ok(DecimateResult {
        mesh: reduced,
        before,
        after,
        reached_target: after <= target,
    })
}

pub fn decimate_ex(mesh: &MeshData, options: &DecimateExOptions) -> Result<DecimateResult, String> {
    if !options.ratio.is_finite() || options.ratio <= 0.0 || options.ratio > 1.0 {
        return Err("ratio must be above 0 and at most 1.".to_string());
    }
    if !options.angle_limit_deg.is_finite() || !(0.0..=180.0).contains(&options.angle_limit_deg) {
        return Err("angleLimit must be from 0 to 180 degrees.".to_string());
    }
    if !options.barrier_weight.is_finite() || options.barrier_weight < 0.0 {
        return Err("barrierWeight must be non-negative.".to_string());
    }
    if !options.uv_tolerance.is_finite() || options.uv_tolerance < 0.0 {
        return Err("uvTolerance must be non-negative.".to_string());
    }
    let mut state = CollapseState::new(mesh, Some(*options))?;
    let before = state.alive_count;
    let target = MIN_DECIMATED_TRIANGLES.max((before as f64 * options.ratio).ceil() as usize);
    state.run(target);
    let reduced = state.build_output(true);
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
    use crate::bmesh::BMeshArena;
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

    #[test]
    fn decimate_ex_preserves_material_slots_uvs_and_seams() {
        let mut cube = unit_cube();
        let (edge_vertices, corner_edges) = derive_edges(8, &cube.face_offsets, &cube.corner_vertices);
        let edge_count = edge_vertices.len() / 2;
        cube.edge_vertices = edge_vertices;
        cube.corner_edges = corner_edges;
        let mut seam = vec![0_u8; edge_count];
        seam[0] = 1;
        let mut sharp = vec![0_u8; edge_count];
        sharp[1] = 1;
        cube.attributes.edge.push(AttributeColumn {
            name: EDGE_ATTR_SEAM.to_string(),
            size: 1,
            buffer: AttributeBuffer::Uint8(seam),
        });
        cube.attributes.edge.push(AttributeColumn {
            name: EDGE_ATTR_SHARP.to_string(),
            size: 1,
            buffer: AttributeBuffer::Uint8(sharp),
        });
        cube.attributes.face.push(AttributeColumn {
            name: MATERIAL_SLOT_ATTRIBUTE.to_string(),
            size: 1,
            buffer: AttributeBuffer::Uint8(vec![0, 1, 0, 0, 1, 1]),
        });
        let mut corner_uvs = vec![0.0_f32; cube.corner_count() * 2];
        for face in 0..cube.face_count() {
            let start = cube.face_offsets[face] as usize;
            let uv_coords = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]];
            for i in 0..4 {
                corner_uvs[(start + i) * 2] = uv_coords[i][0];
                corner_uvs[(start + i) * 2 + 1] = uv_coords[i][1];
            }
        }
        cube.attributes.corner.push(AttributeColumn {
            name: UV_ATTRIBUTE.to_string(),
            size: 2,
            buffer: AttributeBuffer::Float32(corner_uvs),
        });

        let high = subdivide_mesh(&cube, 2, &[]).expect("subdivide");
        let outcome = decimate_ex(
            &high,
            &DecimateExOptions {
                ratio: 0.4,
                delimiter_mask: DELIMIT_MATERIAL | DELIMIT_SEAM | DELIMIT_SHARP | DELIMIT_UV | DELIMIT_NORMAL,
                angle_limit_deg: 30.0,
                barrier_weight: 100.0,
                uv_tolerance: 1e-5,
            },
        )
        .expect("decimate_ex");
        assert!(outcome.after < outcome.before);
        let report = BMeshArena::from_mesh_data(&outcome.mesh).expect("arena").validate_topology();
        assert!(report.ok);
        assert_eq!(report.non_manifold_edges, 0);
        assert!(outcome.mesh.attributes.find(Domain::Face, MATERIAL_SLOT_ATTRIBUTE).is_some());
        assert!(outcome.mesh.attributes.find(Domain::Corner, UV_ATTRIBUTE).is_some());
        assert!(outcome.mesh.attributes.find(Domain::Edge, EDGE_ATTR_SEAM).is_some());
        assert!(outcome.mesh.attributes.find(Domain::Edge, EDGE_ATTR_SHARP).is_some());
    }
}
