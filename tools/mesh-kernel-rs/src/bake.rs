use std::cell::RefCell;
use std::rc::Rc;

use crate::bmesh::{AttributeBuffer, Domain, MeshData};
use crate::bvh::{build_triangle_bvh, TriangleBvh};
use crate::decimate::triangulate_mesh_with_faces;

const MAX_CACHED_BAKE_JOBS: usize = 8;
const RAY_START_OFFSET: f64 = 1e-4;
const GOLDEN_RATIO_CONJUGATE: f64 = 0.6180339887498949;
const INSIDE_TOLERANCE: f64 = 1e-6;
const MINIMUM_ALTITUDE: f64 = 1e-8;
const SAMPLE_SPACING_SHARE: f64 = 0.3;
const MINIMUM_FACING: f64 = -0.5;
const FOLD_TURN: f64 = 0.02;
const FULL_SHARE: f64 = 0.04;
const GRID_CELLS_PER_AXIS: usize = 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum BakeMapKind {
    Ao = 0,
    Thickness = 1,
    Curvature = 2,
    NormalHighToLow = 3,
}

impl BakeMapKind {
    pub fn from_byte(byte: u8) -> Result<Self, String> {
        match byte {
            0 => Ok(BakeMapKind::Ao),
            1 => Ok(BakeMapKind::Thickness),
            2 => Ok(BakeMapKind::Curvature),
            3 => Ok(BakeMapKind::NormalHighToLow),
            other => Err(format!("Unknown bake map kind id {other}.")),
        }
    }
}

#[derive(Clone, Debug)]
pub enum BakeMapsChunkOutput {
    Scalars(Vec<f32>),
    NormalRgba(Vec<u8>),
}

pub struct BakeMapsChunkInput {
    pub job_key: u64,
    pub has_mesh: bool,
    pub mesh: Option<MeshData>,
    pub high_mesh: Option<MeshData>,
    pub map_kind: BakeMapKind,
    pub resolution: u32,
    pub texel_start: u32,
    pub texel_count: u32,
    pub rays: u32,
    pub distance: f32,
    pub radius: f32,
    pub gain: f32,
    pub seed: u32,
    pub sign: i8,
    pub texel_triangles: Option<Vec<i32>>,
    pub texel_points: Option<Vec<f32>>,
}

struct CachedSurface {
    positions_f64: Vec<f64>,
    triangle_indices: Vec<u32>,
    triangle_normals: Vec<f64>,
    corner_uvs: Option<Vec<f32>>,
    vertex_normals: Option<Vec<f32>>,
    bvh_positions: Vec<f32>,
    bvh_node_bounds: Vec<f32>,
    bvh_indices: Vec<u32>,
    bvh_normals: Vec<f64>,
    bvh: TriangleBvh,
    low_corner: [f64; 3],
    diagonal: f64,
}

struct CurvatureGrid {
    resolution: u32,
    radius_bits: u64,
    grid_entries: Vec<(usize, u32)>,
    table_keys: Vec<usize>,
    table_spans: Vec<(u32, u32)>,
    table_mask: usize,
}

struct CachedJob {
    low: CachedSurface,
    high: Option<CachedSurface>,
    raster_cache: RefCell<Option<(u32, Vec<i32>, Vec<f32>)>>,
    curvature_cache: RefCell<Option<CurvatureGrid>>,
}

thread_local! {
    static BAKE_JOB_CACHE: RefCell<Vec<(u64, Rc<CachedJob>)>> = const { RefCell::new(Vec::new()) };
}

fn normalized_altitude(positions: &[f64], indices: &[u32], offset: usize, scale: f64) -> f64 {
    let first = indices[offset] as usize * 3;
    let second = indices[offset + 1] as usize * 3;
    let third = indices[offset + 2] as usize * 3;
    let inv_scale = if scale > 0.0 { 1.0 / scale } else { 1.0 };
    let ux = (positions[second] - positions[first]) * inv_scale;
    let uy = (positions[second + 1] - positions[first + 1]) * inv_scale;
    let uz = (positions[second + 2] - positions[first + 2]) * inv_scale;
    let vx = (positions[third] - positions[first]) * inv_scale;
    let vy = (positions[third + 1] - positions[first + 1]) * inv_scale;
    let vz = (positions[third + 2] - positions[first + 2]) * inv_scale;
    let bx = ux - vx;
    let by = uy - vy;
    let bz = uz - vz;
    let len_u = (ux * ux + uy * uy + uz * uz).sqrt();
    let len_v = (vx * vx + vy * vy + vz * vz).sqrt();
    let len_b = (bx * bx + by * by + bz * bz).sqrt();
    let longest = len_u.max(len_v).max(len_b);
    if longest <= 0.0 {
        return 0.0;
    }
    let cx = uy * vz - uz * vy;
    let cy = uz * vx - ux * vz;
    let cz = ux * vy - uy * vx;
    (cx * cx + cy * cy + cz * cz).sqrt() / longest
}

fn compute_triangle_normals_f64(positions: &[f64], indices: &[u32]) -> Vec<f64> {
    let tri_count = indices.len() / 3;
    let mut normals = Vec::with_capacity(tri_count * 3);
    for tri in indices.chunks_exact(3) {
        let first = tri[0] as usize * 3;
        let second = tri[1] as usize * 3;
        let third = tri[2] as usize * 3;
        let ux = positions[second] - positions[first];
        let uy = positions[second + 1] - positions[first + 1];
        let uz = positions[second + 2] - positions[first + 2];
        let vx = positions[third] - positions[first];
        let vy = positions[third + 1] - positions[first + 1];
        let vz = positions[third + 2] - positions[first + 2];
        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        let len = (nx * nx + ny * ny + nz * nz).sqrt();
        if len > 0.0 {
            normals.push(nx / len);
            normals.push(ny / len);
            normals.push(nz / len);
        } else {
            normals.push(0.0);
            normals.push(0.0);
            normals.push(0.0);
        }
    }
    normals
}

fn read_corner_uvs(mesh: &MeshData, triangle_corners: &[u32]) -> Option<Vec<f32>> {
    if let Some(column) = mesh.attributes.find(Domain::Corner, "uv") {
        if column.size == 2 {
            if let AttributeBuffer::Float32(values) = &column.buffer {
                let mut uvs = Vec::with_capacity(triangle_corners.len() * 2);
                for &corner in triangle_corners {
                    let offset = corner as usize * 2;
                    uvs.push(values.get(offset).copied().unwrap_or(0.0));
                    uvs.push(values.get(offset + 1).copied().unwrap_or(0.0));
                }
                return Some(uvs);
            }
        }
    }
    if let Some(column) = mesh.attributes.find(Domain::Point, "uv") {
        if column.size == 2 {
            if let AttributeBuffer::Float32(values) = &column.buffer {
                let mut uvs = Vec::with_capacity(triangle_corners.len() * 2);
                for &corner in triangle_corners {
                    let vert = mesh.corner_vertices[corner as usize] as usize;
                    uvs.push(values.get(vert * 2).copied().unwrap_or(0.0));
                    uvs.push(values.get(vert * 2 + 1).copied().unwrap_or(0.0));
                }
                return Some(uvs);
            }
        }
    }
    None
}

fn read_vertex_normals(mesh: &MeshData) -> Option<Vec<f32>> {
    let column = mesh.attributes.find(Domain::Point, "normal")?;
    if column.size < 3 {
        return None;
    }
    if let AttributeBuffer::Float32(values) = &column.buffer {
        let count = mesh.vertex_count();
        let mut out = Vec::with_capacity(count * 3);
        for vertex in 0..count {
            let base = vertex * column.size;
            out.push(values.get(base).copied().unwrap_or(0.0));
            out.push(values.get(base + 1).copied().unwrap_or(0.0));
            out.push(values.get(base + 2).copied().unwrap_or(0.0));
        }
        return Some(out);
    }
    None
}

fn build_cached_surface(mesh: &MeshData) -> Result<CachedSurface, String> {
    let (triangle_corners, _) = triangulate_mesh_with_faces(mesh)?;
    let triangle_indices: Vec<u32> = triangle_corners
        .iter()
        .map(|&corner| mesh.corner_vertices[corner as usize])
        .collect();
    let positions_f64: Vec<f64> = mesh.positions.iter().map(|&value| value as f64).collect();
    let mut low_corner = [f64::INFINITY; 3];
    let mut high_corner = [f64::NEG_INFINITY; 3];
    for chunk in positions_f64.chunks_exact(3) {
        for axis in 0..3 {
            low_corner[axis] = low_corner[axis].min(chunk[axis]);
            high_corner[axis] = high_corner[axis].max(chunk[axis]);
        }
    }
    let scale = (high_corner[0] - low_corner[0])
        .max(high_corner[1] - low_corner[1])
        .max(high_corner[2] - low_corner[2]);
    let diagonal = ((high_corner[0] - low_corner[0]).powi(2)
        + (high_corner[1] - low_corner[1]).powi(2)
        + (high_corner[2] - low_corner[2]).powi(2))
    .sqrt();

    let mut kept_indices = Vec::with_capacity(triangle_indices.len());
    for offset in (0..triangle_indices.len()).step_by(3) {
        let altitude = normalized_altitude(&positions_f64, &triangle_indices, offset, scale);
        if altitude.is_finite() && altitude > MINIMUM_ALTITUDE {
            kept_indices.push(triangle_indices[offset]);
            kept_indices.push(triangle_indices[offset + 1]);
            kept_indices.push(triangle_indices[offset + 2]);
        }
    }
    if kept_indices.is_empty() {
        return Err("bake_maps_chunk needs at least one non-degenerate triangle.".to_string());
    }

    let bvh = build_triangle_bvh(&positions_f64, &kept_indices, 8, 64)?;
    let mut bvh_node_bounds = Vec::with_capacity(bvh.node_bounds.len());
    for chunk in bvh.node_bounds.chunks_exact(6) {
        bvh_node_bounds.push(chunk[0] as f32 - 1e-5_f32);
        bvh_node_bounds.push(chunk[1] as f32 - 1e-5_f32);
        bvh_node_bounds.push(chunk[2] as f32 - 1e-5_f32);
        bvh_node_bounds.push(chunk[3] as f32 + 1e-5_f32);
        bvh_node_bounds.push(chunk[4] as f32 + 1e-5_f32);
        bvh_node_bounds.push(chunk[5] as f32 + 1e-5_f32);
    }
    let triangle_normals = compute_triangle_normals_f64(&positions_f64, &triangle_indices);
    let bvh_normals = compute_triangle_normals_f64(&positions_f64, &kept_indices);
    let corner_uvs = read_corner_uvs(mesh, &triangle_corners);
    let vertex_normals = read_vertex_normals(mesh);

    Ok(CachedSurface {
        bvh_positions: mesh.positions.clone(),
        bvh_node_bounds,
        positions_f64,
        triangle_indices,
        triangle_normals,
        corner_uvs,
        vertex_normals,
        bvh_indices: kept_indices,
        bvh_normals,
        bvh,
        low_corner,
        diagonal,
    })
}

fn get_or_build_job(input: &BakeMapsChunkInput) -> Result<Rc<CachedJob>, String> {
    if !input.has_mesh {
        let found = BAKE_JOB_CACHE.with(|cache| {
            cache
                .borrow()
                .iter()
                .find(|(key, _)| *key == input.job_key)
                .map(|(_, job)| Rc::clone(job))
        });
        if let Some(job) = found {
            return Ok(job);
        }
        return Err(format!("bake_maps_chunk: job_key {} not cached and has_mesh is 0.", input.job_key));
    }

    let Some(mesh) = &input.mesh else {
        return Err("bake_maps_chunk: has_mesh is 1 but mesh payload is missing.".to_string());
    };
    let low = build_cached_surface(mesh)?;
    let high = match &input.high_mesh {
        Some(high_mesh) => Some(build_cached_surface(high_mesh)?),
        None => None,
    };
    let job = Rc::new(CachedJob {
        low,
        high,
        raster_cache: RefCell::new(None),
        curvature_cache: RefCell::new(None),
    });

    BAKE_JOB_CACHE.with(|cache| {
        let mut entries = cache.borrow_mut();
        entries.retain(|(key, _)| *key != input.job_key);
        if entries.len() >= MAX_CACHED_BAKE_JOBS {
            entries.remove(0);
        }
        entries.push((input.job_key, Rc::clone(&job)));
    });
    Ok(job)
}

fn rasterize_full_surface(surface: &CachedSurface, resolution: u32) -> Result<(Vec<i32>, Vec<f32>), String> {
    let Some(uvs) = &surface.corner_uvs else {
        return Err("bake_maps_chunk requires corner or point UVs when texel data is omitted.".to_string());
    };
    let resolution_usize = resolution as usize;
    let texel_total = resolution_usize * resolution_usize;
    let mut triangle_of = vec![-1_i32; texel_total];
    let mut points = vec![0.0_f32; texel_total * 3];
    let tri_count = surface.triangle_indices.len() / 3;

    for triangle in 0..tri_count {
        let c0 = triangle * 3;
        let ax = uvs[c0 * 2] as f64 * resolution_usize as f64;
        let ay = uvs[c0 * 2 + 1] as f64 * resolution_usize as f64;
        let bx = uvs[(c0 + 1) * 2] as f64 * resolution_usize as f64;
        let by = uvs[(c0 + 1) * 2 + 1] as f64 * resolution_usize as f64;
        let cx = uvs[(c0 + 2) * 2] as f64 * resolution_usize as f64;
        let cy = uvs[(c0 + 2) * 2 + 1] as f64 * resolution_usize as f64;
        let area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
        if area.abs() < INSIDE_TOLERANCE {
            continue;
        }
        let inv_area = 1.0 / area;
        let first_col = ((ax.min(bx).min(cx) - 1.0).floor() as isize).max(0) as usize;
        let last_col = ((ax.max(bx).max(cx)).ceil() as isize).min(resolution_usize as isize - 1) as usize;
        let first_row = ((ay.min(by).min(cy) - 1.0).floor() as isize).max(0) as usize;
        let last_row = ((ay.max(by).max(cy)).ceil() as isize).min(resolution_usize as isize - 1) as usize;
        if first_col > last_col || first_row > last_row {
            continue;
        }
        let v0 = surface.triangle_indices[c0] as usize * 3;
        let v1 = surface.triangle_indices[c0 + 1] as usize * 3;
        let v2 = surface.triangle_indices[c0 + 2] as usize * 3;
        for row in first_row..=last_row {
            for column in first_col..=last_col {
                let point_x = column as f64 + 0.5;
                let point_y = row as f64 + 0.5;
                let weight_b = ((point_x - ax) * (cy - ay) - (cx - ax) * (point_y - ay)) * inv_area;
                let weight_c = ((bx - ax) * (point_y - ay) - (point_x - ax) * (by - ay)) * inv_area;
                let weight_a = 1.0 - weight_b - weight_c;
                if weight_a < -INSIDE_TOLERANCE || weight_b < -INSIDE_TOLERANCE || weight_c < -INSIDE_TOLERANCE {
                    continue;
                }
                let texel = row * resolution_usize + column;
                triangle_of[texel] = triangle as i32;
                for axis in 0..3 {
                    points[texel * 3 + axis] = (weight_a * surface.positions_f64[v0 + axis]
                        + weight_b * surface.positions_f64[v1 + axis]
                        + weight_c * surface.positions_f64[v2 + axis]) as f32;
                }
            }
        }
    }
    Ok((triangle_of, points))
}

#[inline]
fn texel_turn(texel: u32, seed: u32) -> f64 {
    let mut state = (texel.wrapping_add(1)).wrapping_mul(0x9e37_79b1)
        ^ (seed.wrapping_add(1)).wrapping_mul(0x85eb_ca6b);
    state = (state ^ (state >> 15)).wrapping_mul(0x2c1b_3c6d);
    state = (state ^ (state >> 12)).wrapping_mul(0x297a_2d39);
    ((state ^ (state >> 15)) as f64) / 4294967296.0
}

#[inline]
fn tangent_basis_f32(normal: [f32; 3]) -> ([f32; 3], [f32; 3]) {
    let [nx, ny, nz] = normal;
    let helper_is_x = nx.abs() < 0.9_f32;
    let helper_x = if helper_is_x { 1.0_f32 } else { 0.0_f32 };
    let helper_y = if helper_is_x { 0.0_f32 } else { 1.0_f32 };
    let mut tx = helper_y * nz;
    let mut ty = -helper_x * nz;
    let mut tz = helper_x * ny - helper_y * nx;
    let tangent_len = (tx * tx + ty * ty + tz * tz).sqrt();
    if tangent_len > 0.0_f32 {
        tx /= tangent_len;
        ty /= tangent_len;
        tz /= tangent_len;
    }
    let bx = ny * tz - nz * ty;
    let by = nz * tx - nx * tz;
    let bz = nx * ty - ny * tx;
    ([tx, ty, tz], [bx, by, bz])
}

#[inline]
fn hemisphere_direction_with_basis_f32(
    normal: [f32; 3],
    tangent: [f32; 3],
    bitangent: [f32; 3],
    ring_share: f32,
    turn_share: f32,
    sign: f32,
) -> [f32; 3] {
    let radius = ring_share.sqrt();
    let angle = 2.0_f32 * std::f32::consts::PI * turn_share;
    let sideways = radius * angle.cos();
    let forwards = radius * angle.sin();
    let upwards = sign * (1.0_f32 - ring_share).max(0.0_f32).sqrt();
    [
        tangent[0] * sideways + bitangent[0] * forwards + normal[0] * upwards,
        tangent[1] * sideways + bitangent[1] * forwards + normal[1] * upwards,
        tangent[2] * sideways + bitangent[2] * forwards + normal[2] * upwards,
    ]
}

#[inline]
fn ray_box_distance(
    origin: [f32; 3],
    inverse_direction: [f32; 3],
    bounds: &[f32],
    offset: usize,
    max_distance: f32,
) -> f32 {
    let mut tmin = 0.0_f32;
    let mut tmax = max_distance;
    for axis in 0..3 {
        let low = (bounds[offset + axis] - origin[axis]) * inverse_direction[axis];
        let high = (bounds[offset + 3 + axis] - origin[axis]) * inverse_direction[axis];
        let near = low.min(high);
        let far = low.max(high);
        tmin = tmin.max(near);
        tmax = tmax.min(far);
        if tmax < tmin {
            return f32::INFINITY;
        }
    }
    tmin
}

#[inline]
fn intersect_ray_triangle(
    origin: [f32; 3],
    direction: [f32; 3],
    p0: [f32; 3],
    p1: [f32; 3],
    p2: [f32; 3],
) -> f32 {
    let edge_first = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    let edge_second = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
    let pivot = [
        direction[1] * edge_second[2] - direction[2] * edge_second[1],
        direction[2] * edge_second[0] - direction[0] * edge_second[2],
        direction[0] * edge_second[1] - direction[1] * edge_second[0],
    ];
    let determinant = edge_first[0] * pivot[0] + edge_first[1] * pivot[1] + edge_first[2] * pivot[2];
    if determinant == 0.0_f32 {
        return -1.0_f32;
    }
    let inverse_determinant = 1.0_f32 / determinant;
    let offset = [origin[0] - p0[0], origin[1] - p0[1], origin[2] - p0[2]];
    let first_weight = (offset[0] * pivot[0] + offset[1] * pivot[1] + offset[2] * pivot[2]) * inverse_determinant;
    if !(0.0_f32..=1.0_f32).contains(&first_weight) {
        return -1.0_f32;
    }
    let query = [
        offset[1] * edge_first[2] - offset[2] * edge_first[1],
        offset[2] * edge_first[0] - offset[0] * edge_first[2],
        offset[0] * edge_first[1] - offset[1] * edge_first[0],
    ];
    let second_weight = (direction[0] * query[0] + direction[1] * query[1] + direction[2] * query[2]) * inverse_determinant;
    if second_weight < 0.0_f32 || first_weight + second_weight > 1.0_f32 {
        return -1.0_f32;
    }
    let distance = (edge_second[0] * query[0] + edge_second[1] * query[1] + edge_second[2] * query[2]) * inverse_determinant;
    if distance >= 0.0_f32 { distance } else { -1.0_f32 }
}

fn any_ray_hit(
    surface: &CachedSurface,
    origin: [f32; 3],
    direction: [f32; 3],
    max_distance: f32,
) -> bool {
    let inverse_direction = [
        if direction[0] == 0.0_f32 { f32::INFINITY } else { 1.0_f32 / direction[0] },
        if direction[1] == 0.0_f32 { f32::INFINITY } else { 1.0_f32 / direction[1] },
        if direction[2] == 0.0_f32 { f32::INFINITY } else { 1.0_f32 / direction[2] },
    ];
    let root_distance = ray_box_distance(origin, inverse_direction, &surface.bvh_node_bounds, 0, max_distance);
    if !root_distance.is_finite() {
        return false;
    }

    let mut stack = [0usize; 64];
    let mut stack_count = 1usize;
    let mut overflow_nodes: Vec<usize> = Vec::new();
    stack[0] = 0;

    while stack_count > 0 || !overflow_nodes.is_empty() {
        let node = if let Some(extra) = overflow_nodes.pop() {
            extra
        } else {
            stack_count -= 1;
            stack[stack_count]
        };

        let right = surface.bvh.right_child[node];
        if right < 0 {
            let start = surface.bvh.range_start[node] as usize;
            let count = surface.bvh.range_count[node] as usize;
            let order_slice = &surface.bvh.triangle_order[start..start + count];
            for &triangle_id in order_slice {
                let triangle = triangle_id as usize;
                let i0 = surface.bvh_indices[triangle * 3] as usize * 3;
                let i1 = surface.bvh_indices[triangle * 3 + 1] as usize * 3;
                let i2 = surface.bvh_indices[triangle * 3 + 2] as usize * 3;
                let p0 = [surface.bvh_positions[i0], surface.bvh_positions[i0 + 1], surface.bvh_positions[i0 + 2]];
                let p1 = [surface.bvh_positions[i1], surface.bvh_positions[i1 + 1], surface.bvh_positions[i1 + 2]];
                let p2 = [surface.bvh_positions[i2], surface.bvh_positions[i2 + 1], surface.bvh_positions[i2 + 2]];
                let hit_distance = intersect_ray_triangle(origin, direction, p0, p1, p2);
                if hit_distance >= 0.0_f32 && hit_distance <= max_distance {
                    return true;
                }
            }
        } else {
            let left_node = node + 1;
            let right_node = right as usize;
            let left_distance = ray_box_distance(origin, inverse_direction, &surface.bvh_node_bounds, left_node * 6, max_distance);
            let right_distance = ray_box_distance(origin, inverse_direction, &surface.bvh_node_bounds, right_node * 6, max_distance);
            let left_valid = left_distance <= max_distance;
            let right_valid = right_distance <= max_distance;
            if left_valid && right_valid {
                let (first_push, second_push) = if left_distance <= right_distance {
                    (right_node, left_node)
                } else {
                    (left_node, right_node)
                };
                for child in [first_push, second_push] {
                    if stack_count < stack.len() {
                        stack[stack_count] = child;
                        stack_count += 1;
                    } else {
                        overflow_nodes.push(child);
                    }
                }
            } else if left_valid {
                if stack_count < stack.len() {
                    stack[stack_count] = left_node;
                    stack_count += 1;
                } else {
                    overflow_nodes.push(left_node);
                }
            } else if right_valid {
                if stack_count < stack.len() {
                    stack[stack_count] = right_node;
                    stack_count += 1;
                } else {
                    overflow_nodes.push(right_node);
                }
            }
        }
    }

    false
}

fn first_ray_hit(
    surface: &CachedSurface,
    origin: [f32; 3],
    direction: [f32; 3],
    max_distance: f32,
) -> Option<(f32, usize)> {
    let inverse_direction = [
        if direction[0] == 0.0_f32 { f32::INFINITY } else { 1.0_f32 / direction[0] },
        if direction[1] == 0.0_f32 { f32::INFINITY } else { 1.0_f32 / direction[1] },
        if direction[2] == 0.0_f32 { f32::INFINITY } else { 1.0_f32 / direction[2] },
    ];
    let root_distance = ray_box_distance(origin, inverse_direction, &surface.bvh_node_bounds, 0, max_distance);
    if !root_distance.is_finite() {
        return None;
    }

    let mut stack = [(0usize, 0.0_f32); 64];
    let mut stack_count = 1usize;
    let mut overflow_nodes: Vec<(usize, f32)> = Vec::new();
    stack[0] = (0, root_distance);

    let mut best_distance = max_distance;
    let mut best_triangle: Option<usize> = None;

    while stack_count > 0 || !overflow_nodes.is_empty() {
        let (node, node_distance) = if let Some(extra) = overflow_nodes.pop() {
            extra
        } else {
            stack_count -= 1;
            stack[stack_count]
        };
        if node_distance > best_distance {
            continue;
        }
        let right = surface.bvh.right_child[node];
        if right < 0 {
            let start = surface.bvh.range_start[node] as usize;
            let count = surface.bvh.range_count[node] as usize;
            let order_slice = &surface.bvh.triangle_order[start..start + count];
            for &triangle_id in order_slice {
                let triangle = triangle_id as usize;
                let i0 = surface.bvh_indices[triangle * 3] as usize * 3;
                let i1 = surface.bvh_indices[triangle * 3 + 1] as usize * 3;
                let i2 = surface.bvh_indices[triangle * 3 + 2] as usize * 3;
                let p0 = [surface.bvh_positions[i0], surface.bvh_positions[i0 + 1], surface.bvh_positions[i0 + 2]];
                let p1 = [surface.bvh_positions[i1], surface.bvh_positions[i1 + 1], surface.bvh_positions[i1 + 2]];
                let p2 = [surface.bvh_positions[i2], surface.bvh_positions[i2 + 1], surface.bvh_positions[i2 + 2]];
                let hit_distance = intersect_ray_triangle(origin, direction, p0, p1, p2);
                if hit_distance >= 0.0_f32 && hit_distance <= best_distance {
                    if hit_distance < best_distance || best_triangle.map_or(true, |previous| triangle < previous) {
                        best_distance = hit_distance;
                        best_triangle = Some(triangle);
                    }
                }
            }
        } else {
            let left_node = node + 1;
            let right_node = right as usize;
            let left_distance = ray_box_distance(origin, inverse_direction, &surface.bvh_node_bounds, left_node * 6, best_distance);
            let right_distance = ray_box_distance(origin, inverse_direction, &surface.bvh_node_bounds, right_node * 6, best_distance);
            let left_valid = left_distance <= best_distance;
            let right_valid = right_distance <= best_distance;
            if left_valid && right_valid {
                let (first_push, second_push) = if left_distance <= right_distance {
                    ((right_node, right_distance), (left_node, left_distance))
                } else {
                    ((left_node, left_distance), (right_node, right_distance))
                };
                for child in [first_push, second_push] {
                    if stack_count < stack.len() {
                        stack[stack_count] = child;
                        stack_count += 1;
                    } else {
                        overflow_nodes.push(child);
                    }
                }
            } else if left_valid {
                let entry = (left_node, left_distance);
                if stack_count < stack.len() {
                    stack[stack_count] = entry;
                    stack_count += 1;
                } else {
                    overflow_nodes.push(entry);
                }
            } else if right_valid {
                let entry = (right_node, right_distance);
                if stack_count < stack.len() {
                    stack[stack_count] = entry;
                    stack_count += 1;
                } else {
                    overflow_nodes.push(entry);
                }
            }
        }
    }

    best_triangle.map(|triangle| (best_distance, triangle))
}

#[inline]
fn cell_index(value: f64, low: f64, cell_size: f64) -> usize {
    (((value - low) / cell_size).floor() as isize).clamp(0, (GRID_CELLS_PER_AXIS - 1) as isize) as usize
}

#[inline]
fn cell_key_of(cell_x: usize, cell_y: usize, cell_z: usize) -> usize {
    cell_x + GRID_CELLS_PER_AXIS * (cell_y + GRID_CELLS_PER_AXIS * cell_z)
}

fn build_curvature_grid(
    surface: &CachedSurface,
    all_triangles: &[i32],
    all_points: &[f32],
    resolution: u32,
    radius: f64,
) -> CurvatureGrid {
    let resolution_usize = resolution as usize;
    let total_texels = all_triangles.len();
    let max_tri = all_triangles.iter().copied().max().unwrap_or(-1);
    let tri_count = (max_tri + 1).max(0) as usize;
    let mut sums = vec![0.0_f64; tri_count * 2];
    let mut counts = vec![0.0_f64; tri_count * 2];
    for texel in 0..total_texels {
        let tri = all_triangles[texel];
        if tri < 0 {
            continue;
        }
        let tri_idx = tri as usize;
        let column = texel % resolution_usize;
        if column + 1 < resolution_usize && all_triangles[texel + 1] == tri {
            let d0 = [
                all_points[texel * 3] as f64 - all_points[(texel + 1) * 3] as f64,
                all_points[texel * 3 + 1] as f64 - all_points[(texel + 1) * 3 + 1] as f64,
                all_points[texel * 3 + 2] as f64 - all_points[(texel + 1) * 3 + 2] as f64,
            ];
            sums[tri_idx * 2] += (d0[0] * d0[0] + d0[1] * d0[1] + d0[2] * d0[2]).sqrt();
            counts[tri_idx * 2] += 1.0;
        }
        if texel + resolution_usize < total_texels && all_triangles[texel + resolution_usize] == tri {
            let d1 = [
                all_points[texel * 3] as f64 - all_points[(texel + resolution_usize) * 3] as f64,
                all_points[texel * 3 + 1] as f64 - all_points[(texel + resolution_usize) * 3 + 1] as f64,
                all_points[texel * 3 + 2] as f64 - all_points[(texel + resolution_usize) * 3 + 2] as f64,
            ];
            sums[tri_idx * 2 + 1] += (d1[0] * d1[0] + d1[1] * d1[1] + d1[2] * d1[2]).sqrt();
            counts[tri_idx * 2 + 1] += 1.0;
        }
    }

    let wanted_spacing = radius * SAMPLE_SPACING_SHARE;
    let mut step_x = vec![1_u16; tri_count];
    let mut step_y = vec![1_u16; tri_count];
    for tri in 0..tri_count {
        if counts[tri * 2] > 0.0 {
            let avg = sums[tri * 2] / counts[tri * 2];
            step_x[tri] = ((wanted_spacing / avg).floor() as usize).clamp(1, u16::MAX as usize) as u16;
        }
        if counts[tri * 2 + 1] > 0.0 {
            let avg = sums[tri * 2 + 1] / counts[tri * 2 + 1];
            step_y[tri] = ((wanted_spacing / avg).floor() as usize).clamp(1, u16::MAX as usize) as u16;
        }
    }

    let mut grid_entries: Vec<(usize, u32)> = Vec::with_capacity(total_texels / 2 + 1);
    for texel_y in 0..resolution_usize {
        for texel_x in 0..resolution_usize {
            let texel = texel_y * resolution_usize + texel_x;
            if texel >= total_texels {
                continue;
            }
            let tri = all_triangles[texel];
            if tri < 0 {
                continue;
            }
            let group = tri as usize;
            if texel_x % (step_x[group] as usize) != 0 || texel_y % (step_y[group] as usize) != 0 {
                continue;
            }
            let key = cell_key_of(
                cell_index(all_points[texel * 3] as f64, surface.low_corner[0], radius),
                cell_index(all_points[texel * 3 + 1] as f64, surface.low_corner[1], radius),
                cell_index(all_points[texel * 3 + 2] as f64, surface.low_corner[2], radius),
            );
            grid_entries.push((key, texel as u32));
        }
    }
    grid_entries.sort_unstable_by_key(|entry| entry.0);

    let mut unique_runs = 0usize;
    {
        let mut cursor = 0usize;
        while cursor < grid_entries.len() {
            let key = grid_entries[cursor].0;
            while cursor < grid_entries.len() && grid_entries[cursor].0 == key {
                cursor += 1;
            }
            unique_runs += 1;
        }
    }
    let table_cap = (unique_runs * 2 + 8).next_power_of_two().max(16);
    let table_mask = table_cap - 1;
    let mut table_keys = vec![usize::MAX; table_cap];
    let mut table_spans = vec![(0_u32, 0_u32); table_cap];
    let mut cursor = 0usize;
    while cursor < grid_entries.len() {
        let start = cursor;
        let key = grid_entries[cursor].0;
        while cursor < grid_entries.len() && grid_entries[cursor].0 == key {
            cursor += 1;
        }
        let mut hash = key.wrapping_mul(0x9e37_79b9);
        hash ^= hash >> 16;
        let mut slot = hash & table_mask;
        while table_keys[slot] != usize::MAX {
            slot = (slot + 1) & table_mask;
        }
        table_keys[slot] = key;
        table_spans[slot] = (start as u32, (cursor - start) as u32);
    }

    CurvatureGrid {
        resolution,
        radius_bits: radius.to_bits(),
        grid_entries,
        table_keys,
        table_spans,
        table_mask,
    }
}

fn evaluate_curvature_chunk(
    surface: &CachedSurface,
    all_triangles: &[i32],
    all_points: &[f32],
    grid: &CurvatureGrid,
    texel_start: u32,
    texel_count: u32,
    radius: f64,
    gain: f64,
) -> Vec<f32> {
    let total_texels = all_triangles.len();
    let radius_sq = radius * radius;
    let mut out = vec![0.0_f32; texel_count as usize];
    let mut last_key = usize::MAX;
    let mut candidates: Vec<u32> = Vec::new();

    for local_idx in 0..texel_count as usize {
        let texel = texel_start as usize + local_idx;
        if texel >= total_texels {
            continue;
        }
        let tri = all_triangles[texel];
        if tri < 0 {
            continue;
        }
        let own_normal_offset = tri as usize * 3;
        let own_x = all_points[texel * 3] as f64;
        let own_y = all_points[texel * 3 + 1] as f64;
        let own_z = all_points[texel * 3 + 2] as f64;
        let cell_x = cell_index(own_x, surface.low_corner[0], radius);
        let cell_y = cell_index(own_y, surface.low_corner[1], radius);
        let cell_z = cell_index(own_z, surface.low_corner[2], radius);
        let key = cell_key_of(cell_x, cell_y, cell_z);
        if key != last_key {
            candidates.clear();
            for step_z in -1_isize..=1 {
                for step_y_off in -1_isize..=1 {
                    for step_x_off in -1_isize..=1 {
                        let nx = cell_x as isize + step_x_off;
                        let ny = cell_y as isize + step_y_off;
                        let nz = cell_z as isize + step_z;
                        if nx < 0 || ny < 0 || nz < 0 {
                            continue;
                        }
                        let neighbor_key = cell_key_of(nx as usize, ny as usize, nz as usize);
                        let mut hash = neighbor_key.wrapping_mul(0x9e37_79b9);
                        hash ^= hash >> 16;
                        let mut slot = hash & grid.table_mask;
                        loop {
                            let existing = grid.table_keys[slot];
                            if existing == neighbor_key {
                                let (span_start, span_len) = grid.table_spans[slot];
                                let end = span_start as usize + span_len as usize;
                                for entry in &grid.grid_entries[span_start as usize..end] {
                                    candidates.push(entry.1);
                                }
                                break;
                            }
                            if existing == usize::MAX {
                                break;
                            }
                            slot = (slot + 1) & grid.table_mask;
                        }
                    }
                }
            }
            last_key = key;
        }

        let mut fold_sum = 0.0_f64;
        let mut fold_weight = 0.0_f64;
        let mut total_weight = 0.0_f64;
        let own_nx = surface.triangle_normals[own_normal_offset];
        let own_ny = surface.triangle_normals[own_normal_offset + 1];
        let own_nz = surface.triangle_normals[own_normal_offset + 2];

        for &other_u32 in &candidates {
            let other = other_u32 as usize;
            if other == texel {
                continue;
            }
            let delta_x = all_points[other * 3] as f64 - own_x;
            let delta_y = all_points[other * 3 + 1] as f64 - own_y;
            let delta_z = all_points[other * 3 + 2] as f64 - own_z;
            let dist_sq = delta_x * delta_x + delta_y * delta_y + delta_z * delta_z;
            if dist_sq > radius_sq || dist_sq < 1e-24 {
                continue;
            }
            let distance = dist_sq.sqrt();
            let other_offset = all_triangles[other] as usize * 3;
            let other_nx = surface.triangle_normals[other_offset];
            let other_ny = surface.triangle_normals[other_offset + 1];
            let other_nz = surface.triangle_normals[other_offset + 2];
            let facing = other_nx * own_nx + other_ny * own_ny + other_nz * own_nz;
            if facing < MINIMUM_FACING {
                continue;
            }
            let falloff = 1.0 - distance / radius;
            let weight = falloff * falloff;
            total_weight += weight;
            let turn_x = other_nx - own_nx;
            let turn_y = other_ny - own_ny;
            let turn_z = other_nz - own_nz;
            if turn_x * turn_x + turn_y * turn_y + turn_z * turn_z < FOLD_TURN * FOLD_TURN {
                continue;
            }
            fold_sum += (weight * (turn_x * delta_x + turn_y * delta_y + turn_z * delta_z)) / distance;
            fold_weight += weight;
        }
        out[local_idx] = if fold_weight == 0.0 {
            0.5
        } else {
            let presence = (fold_weight / total_weight / FULL_SHARE).min(1.0);
            (0.5 + 0.5 * ((gain * presence * fold_sum) / fold_weight).clamp(-1.0, 1.0)) as f32
        };
    }
    out
}

fn shading_normal(surface: &CachedSurface, triangle: usize, texel: usize, resolution: u32, face_normal: [f64; 3]) -> [f64; 3] {
    let (Some(v_normals), Some(uvs)) = (&surface.vertex_normals, &surface.corner_uvs) else {
        return face_normal;
    };
    let c0 = triangle * 3;
    let resolution_f64 = resolution as f64;
    let ax = uvs[c0 * 2] as f64 * resolution_f64;
    let ay = uvs[c0 * 2 + 1] as f64 * resolution_f64;
    let bx = uvs[(c0 + 1) * 2] as f64 * resolution_f64;
    let by = uvs[(c0 + 1) * 2 + 1] as f64 * resolution_f64;
    let cx = uvs[(c0 + 2) * 2] as f64 * resolution_f64;
    let cy = uvs[(c0 + 2) * 2 + 1] as f64 * resolution_f64;
    let area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if area.abs() < INSIDE_TOLERANCE {
        return face_normal;
    }
    let px = (texel % resolution as usize) as f64 + 0.5;
    let py = (texel / resolution as usize) as f64 + 0.5;
    let wb = ((px - ax) * (cy - ay) - (cx - ax) * (py - ay)) / area;
    let wc = ((bx - ax) * (py - ay) - (px - ax) * (by - ay)) / area;
    let weights = [1.0 - wb - wc, wb, wc];
    let mut blended = [0.0_f64; 3];
    for corner in 0..3 {
        let vert = surface.triangle_indices[c0 + corner] as usize;
        for axis in 0..3 {
            blended[axis] += weights[corner] * v_normals[vert * 3 + axis] as f64;
        }
    }
    let len = (blended[0] * blended[0] + blended[1] * blended[1] + blended[2] * blended[2]).sqrt();
    if len > 1e-12 {
        [blended[0] / len, blended[1] / len, blended[2] / len]
    } else {
        face_normal
    }
}

fn tangent_frame(surface: &CachedSurface, triangle: usize, normal: [f64; 3]) -> Option<([f64; 3], [f64; 3])> {
    let uvs = surface.corner_uvs.as_ref()?;
    let c0 = triangle * 3;
    let v0 = surface.triangle_indices[c0] as usize * 3;
    let v1 = surface.triangle_indices[c0 + 1] as usize * 3;
    let v2 = surface.triangle_indices[c0 + 2] as usize * 3;
    let e1 = [
        surface.positions_f64[v1] - surface.positions_f64[v0],
        surface.positions_f64[v1 + 1] - surface.positions_f64[v0 + 1],
        surface.positions_f64[v1 + 2] - surface.positions_f64[v0 + 2],
    ];
    let e2 = [
        surface.positions_f64[v2] - surface.positions_f64[v0],
        surface.positions_f64[v2 + 1] - surface.positions_f64[v0 + 1],
        surface.positions_f64[v2 + 2] - surface.positions_f64[v0 + 2],
    ];
    let du1 = uvs[(c0 + 1) * 2] as f64 - uvs[c0 * 2] as f64;
    let dv1 = uvs[(c0 + 1) * 2 + 1] as f64 - uvs[c0 * 2 + 1] as f64;
    let du2 = uvs[(c0 + 2) * 2] as f64 - uvs[c0 * 2] as f64;
    let dv2 = uvs[(c0 + 2) * 2 + 1] as f64 - uvs[c0 * 2 + 1] as f64;
    let det = du1 * dv2 - du2 * dv1;
    if det.abs() < 1e-20 {
        return None;
    }
    let tangent = [
        (e1[0] * dv2 - e2[0] * dv1) / det,
        (e1[1] * dv2 - e2[1] * dv1) / det,
        (e1[2] * dv2 - e2[2] * dv1) / det,
    ];
    let along_n = tangent[0] * normal[0] + tangent[1] * normal[1] + tangent[2] * normal[2];
    let flat = [
        tangent[0] - normal[0] * along_n,
        tangent[1] - normal[1] * along_n,
        tangent[2] - normal[2] * along_n,
    ];
    let len = (flat[0] * flat[0] + flat[1] * flat[1] + flat[2] * flat[2]).sqrt();
    if len == 0.0 {
        return None;
    }
    let unit_t = [flat[0] / len, flat[1] / len, flat[2] / len];
    let across = [
        normal[1] * unit_t[2] - normal[2] * unit_t[1],
        normal[2] * unit_t[0] - normal[0] * unit_t[2],
        normal[0] * unit_t[1] - normal[1] * unit_t[0],
    ];
    let toward_v = [
        (e2[0] * du1 - e1[0] * du2) / det,
        (e2[1] * du1 - e1[1] * du2) / det,
        (e2[2] * du1 - e1[2] * du2) / det,
    ];
    let along_v = across[0] * toward_v[0] + across[1] * toward_v[1] + across[2] * toward_v[2];
    let handed = if along_v < 0.0 { -1.0 } else { 1.0 };
    Some((unit_t, [across[0] * handed, across[1] * handed, across[2] * handed]))
}

pub fn bake_maps_chunk(input: &BakeMapsChunkInput) -> Result<BakeMapsChunkOutput, String> {
    if input.resolution == 0 || input.resolution > 4096 {
        return Err(format!("bake_maps_chunk: resolution {} must be in 1..=4096.", input.resolution));
    }
    let total_res_texels = (input.resolution as usize)
        .checked_mul(input.resolution as usize)
        .ok_or_else(|| "bake_maps_chunk: resolution * resolution overflow.".to_string())?;
    let texel_count = input.texel_count as usize;
    if texel_count > total_res_texels {
        return Err(format!(
            "bake_maps_chunk: texelCount {texel_count} exceeds resolution^2 ({total_res_texels})."
        ));
    }
    let texel_point_floats = texel_count
        .checked_mul(3)
        .ok_or_else(|| "bake_maps_chunk: texelCount * 3 overflow.".to_string())?;
    let texel_rgba_bytes = texel_count
        .checked_mul(4)
        .ok_or_else(|| "bake_maps_chunk: texelCount * 4 overflow.".to_string())?;
    let texel_end = (input.texel_start as usize)
        .checked_add(texel_count)
        .ok_or_else(|| "bake_maps_chunk: texelStart + texelCount overflow.".to_string())?;

    let job = get_or_build_job(input)?;
    let low_triangle_count = job.low.triangle_normals.len() / 3;
    let (chunk_triangles, chunk_points): (Vec<i32>, Vec<f32>) = match (&input.texel_triangles, &input.texel_points) {
        (Some(tris), Some(pts)) => {
            if tris.len() != texel_count || pts.len() != texel_point_floats {
                return Err("bake_maps_chunk: texel_triangles / texel_points length mismatch.".to_string());
            }
            for &tri in tris {
                if tri < -1 || (tri >= 0 && (tri as usize) >= low_triangle_count) {
                    return Err(format!(
                        "bake_maps_chunk: texel triangle index {tri} out of range [-1, {low_triangle_count})."
                    ));
                }
            }
            (tris.clone(), pts.clone())
        }
        (None, None) => {
            let mut cache_ref = job.raster_cache.borrow_mut();
            let need_raster = cache_ref
                .as_ref()
                .map_or(true, |(cached_res, _, _)| *cached_res != input.resolution);
            if need_raster {
                let (all_tris, all_pts) = rasterize_full_surface(&job.low, input.resolution)?;
                *cache_ref = Some((input.resolution, all_tris, all_pts));
            }
            let (_, all_tris, all_pts) = cache_ref.as_ref().expect("rasterized");
            let start = input.texel_start as usize;
            let end = texel_end.min(all_tris.len());
            let mut sub_tris = vec![-1_i32; texel_count];
            let mut sub_pts = vec![0.0_f32; texel_point_floats];
            if start < end {
                let copy_count = end - start;
                sub_tris[..copy_count].copy_from_slice(&all_tris[start..end]);
                sub_pts[..copy_count * 3].copy_from_slice(&all_pts[start * 3..end * 3]);
            }
            (sub_tris, sub_pts)
        }
        _ => return Err("bake_maps_chunk: texel_triangles and texel_points must both be supplied or omitted.".to_string()),
    };

    match input.map_kind {
        BakeMapKind::Ao | BakeMapKind::Thickness => {
            let is_ao = input.map_kind == BakeMapKind::Ao;
            let reach = (if input.distance > 0.0 {
                input.distance as f64
            } else if is_ao {
                job.low.diagonal * 0.25
            } else {
                job.low.diagonal
            }) as f32;
            let sign = if input.sign >= 0 { 1.0_f32 } else { -1.0_f32 };
            let rays = input.rays.max(1);
            let start_share = reach * (RAY_START_OFFSET as f32);
            let mut values = vec![0.0_f32; texel_count];
            let inverse_rays = 1.0_f32 / rays as f32;
            let inverse_reach = 1.0_f32 / reach;

            for local in 0..texel_count {
                let triangle = chunk_triangles[local];
                if triangle < 0 {
                    continue;
                }
                let tri_offset = triangle as usize * 3;
                let normal = [
                    job.low.triangle_normals[tri_offset] as f32,
                    job.low.triangle_normals[tri_offset + 1] as f32,
                    job.low.triangle_normals[tri_offset + 2] as f32,
                ];
                if normal[0] == 0.0_f32 && normal[1] == 0.0_f32 && normal[2] == 0.0_f32 {
                    continue;
                }
                let origin = [
                    chunk_points[local * 3] + normal[0] * sign * start_share,
                    chunk_points[local * 3 + 1] + normal[1] * sign * start_share,
                    chunk_points[local * 3 + 2] + normal[2] * sign * start_share,
                ];
                let global_texel = input.texel_start + local as u32;
                let turn_offset = texel_turn(global_texel, input.seed) as f32;
                let (tangent, bitangent) = tangent_basis_f32(normal);
                let mut total = 0.0_f32;

                if is_ao {
                    let mut ray = 0_u32;
                    while ray + 4 <= rays {
                        let mut directions = [[0.0_f32; 3]; 4];
                        for lane in 0..4 {
                            let ray_index = ray + lane as u32;
                            let ring_share = (ray_index as f32 + 0.5_f32) * inverse_rays;
                            let turn_share = (turn_offset + ray_index as f32 * (GOLDEN_RATIO_CONJUGATE as f32)) % 1.0_f32;
                            directions[lane] = hemisphere_direction_with_basis_f32(normal, tangent, bitangent, ring_share, turn_share, sign);
                        }
                        for direction in directions {
                            if any_ray_hit(&job.low, origin, direction, reach) {
                                total += 1.0_f32;
                            }
                        }
                        ray += 4;
                    }
                    while ray < rays {
                        let ring_share = (ray as f32 + 0.5_f32) * inverse_rays;
                        let turn_share = (turn_offset + ray as f32 * (GOLDEN_RATIO_CONJUGATE as f32)) % 1.0_f32;
                        let direction = hemisphere_direction_with_basis_f32(normal, tangent, bitangent, ring_share, turn_share, sign);
                        if any_ray_hit(&job.low, origin, direction, reach) {
                            total += 1.0_f32;
                        }
                        ray += 1;
                    }
                } else {
                    let mut ray = 0_u32;
                    while ray + 4 <= rays {
                        let mut directions = [[0.0_f32; 3]; 4];
                        for lane in 0..4 {
                            let ray_index = ray + lane as u32;
                            let ring_share = (ray_index as f32 + 0.5_f32) * inverse_rays;
                            let turn_share = (turn_offset + ray_index as f32 * (GOLDEN_RATIO_CONJUGATE as f32)) % 1.0_f32;
                            directions[lane] = hemisphere_direction_with_basis_f32(normal, tangent, bitangent, ring_share, turn_share, sign);
                        }
                        for direction in directions {
                            total += match first_ray_hit(&job.low, origin, direction, reach) {
                                None => 1.0_f32,
                                Some((distance, _)) => (distance * inverse_reach).min(1.0_f32),
                            };
                        }
                        ray += 4;
                    }
                    while ray < rays {
                        let ring_share = (ray as f32 + 0.5_f32) * inverse_rays;
                        let turn_share = (turn_offset + ray as f32 * (GOLDEN_RATIO_CONJUGATE as f32)) % 1.0_f32;
                        let direction = hemisphere_direction_with_basis_f32(normal, tangent, bitangent, ring_share, turn_share, sign);
                        total += match first_ray_hit(&job.low, origin, direction, reach) {
                            None => 1.0_f32,
                            Some((distance, _)) => (distance * inverse_reach).min(1.0_f32),
                        };
                        ray += 1;
                    }
                }
                values[local] = total * inverse_rays;
            }
            Ok(BakeMapsChunkOutput::Scalars(values))
        }
        BakeMapKind::Curvature => {
            let radius = if input.radius > 0.0 {
                input.radius as f64
            } else {
                (job.low.diagonal * 0.04).max(job.low.diagonal / GRID_CELLS_PER_AXIS as f64)
            };
            let gain = if input.gain > 0.0 { input.gain as f64 } else { 1.0 };
            let radius_bits = radius.to_bits();
            if input.texel_start == 0 && texel_count == total_res_texels {
                let grid = build_curvature_grid(&job.low, &chunk_triangles, &chunk_points, input.resolution, radius);
                let values = evaluate_curvature_chunk(
                    &job.low,
                    &chunk_triangles,
                    &chunk_points,
                    &grid,
                    0,
                    input.texel_count,
                    radius,
                    gain,
                );
                Ok(BakeMapsChunkOutput::Scalars(values))
            } else {
                let mut cache_ref = job.raster_cache.borrow_mut();
                let need_raster = cache_ref
                    .as_ref()
                    .map_or(true, |(cached_res, _, _)| *cached_res != input.resolution);
                if need_raster {
                    let (all_tris, all_pts) = rasterize_full_surface(&job.low, input.resolution)?;
                    *cache_ref = Some((input.resolution, all_tris, all_pts));
                    *job.curvature_cache.borrow_mut() = None;
                }
                let (_, all_tris, all_pts) = cache_ref.as_ref().expect("rasterized");
                let mut grid_ref = job.curvature_cache.borrow_mut();
                let need_grid = grid_ref.as_ref().map_or(true, |cached| {
                    cached.resolution != input.resolution || cached.radius_bits != radius_bits
                });
                if need_grid {
                    *grid_ref = Some(build_curvature_grid(&job.low, all_tris, all_pts, input.resolution, radius));
                }
                let grid = grid_ref.as_ref().expect("curvature grid cached");
                let values = evaluate_curvature_chunk(
                    &job.low,
                    all_tris,
                    all_pts,
                    grid,
                    input.texel_start,
                    input.texel_count,
                    radius,
                    gain,
                );
                Ok(BakeMapsChunkOutput::Scalars(values))
            }
        }
        BakeMapKind::NormalHighToLow => {
            let Some(high) = &job.high else {
                return Err("bake_maps_chunk: high_mesh is required for normal_high_to_low.".to_string());
            };
            let cage = if input.distance > 0.0 {
                input.distance as f64
            } else {
                job.low.diagonal * 0.1
            };
            let reach = if input.radius > 0.0 {
                cage + input.radius as f64
            } else {
                cage * 2.0
            };
            let mut rgba = vec![0_u8; texel_rgba_bytes];
            for local in 0..texel_count {
                let triangle = chunk_triangles[local];
                let mut encoded = [0.5_f64, 0.5_f64, 1.0_f64];
                if triangle >= 0 {
                    let tri_idx = triangle as usize;
                    let face_normal = [
                        job.low.triangle_normals[tri_idx * 3],
                        job.low.triangle_normals[tri_idx * 3 + 1],
                        job.low.triangle_normals[tri_idx * 3 + 2],
                    ];
                    let global_texel = input.texel_start as usize + local;
                    let low_normal = shading_normal(&job.low, tri_idx, global_texel, input.resolution, face_normal);
                    if let Some((tangent, bitangent)) = tangent_frame(&job.low, tri_idx, low_normal) {
                        let origin = [
                            chunk_points[local * 3] as f64 + low_normal[0] * cage,
                            chunk_points[local * 3 + 1] as f64 + low_normal[1] * cage,
                            chunk_points[local * 3 + 2] as f64 + low_normal[2] * cage,
                        ];
                        let direction = [-low_normal[0], -low_normal[1], -low_normal[2]];
                        let origin_f32 = [origin[0] as f32, origin[1] as f32, origin[2] as f32];
                        let direction_f32 = [direction[0] as f32, direction[1] as f32, direction[2] as f32];
                        if let Some((hit_dist_f32, high_tri)) = first_ray_hit(high, origin_f32, direction_f32, reach as f32) {
                            let hit_dist = hit_dist_f32 as f64;
                            let hit_point = [
                                origin[0] + direction[0] * hit_dist,
                                origin[1] + direction[1] * hit_dist,
                                origin[2] + direction[2] * hit_dist,
                            ];
                            let high_face_normal = [
                                high.bvh_normals[high_tri * 3],
                                high.bvh_normals[high_tri * 3 + 1],
                                high.bvh_normals[high_tri * 3 + 2],
                            ];
                            let high_normal = if let Some(high_vnormals) = &high.vertex_normals {
                                let i0 = high.bvh_indices[high_tri * 3] as usize;
                                let i1 = high.bvh_indices[high_tri * 3 + 1] as usize;
                                let i2 = high.bvh_indices[high_tri * 3 + 2] as usize;
                                let p0 = [high.bvh_positions[i0 * 3] as f64, high.bvh_positions[i0 * 3 + 1] as f64, high.bvh_positions[i0 * 3 + 2] as f64];
                                let p1 = [high.bvh_positions[i1 * 3] as f64, high.bvh_positions[i1 * 3 + 1] as f64, high.bvh_positions[i1 * 3 + 2] as f64];
                                let p2 = [high.bvh_positions[i2 * 3] as f64, high.bvh_positions[i2 * 3 + 1] as f64, high.bvh_positions[i2 * 3 + 2] as f64];
                                let e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
                                let e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
                                let off = [hit_point[0] - p0[0], hit_point[1] - p0[1], hit_point[2] - p0[2]];
                                let d11 = e1[0] * e1[0] + e1[1] * e1[1] + e1[2] * e1[2];
                                let d12 = e1[0] * e2[0] + e1[1] * e2[1] + e1[2] * e2[2];
                                let d22 = e2[0] * e2[0] + e2[1] * e2[1] + e2[2] * e2[2];
                                let denom = d11 * d22 - d12 * d12;
                                if denom.abs() > 1e-30 {
                                    let d1o = off[0] * e1[0] + off[1] * e1[1] + off[2] * e1[2];
                                    let d2o = off[0] * e2[0] + off[1] * e2[1] + off[2] * e2[2];
                                    let wb = (d22 * d1o - d12 * d2o) / denom;
                                    let wc = (d11 * d2o - d12 * d1o) / denom;
                                    let wa = 1.0 - wb - wc;
                                    let blended = [
                                        wa * high_vnormals[i0 * 3] as f64 + wb * high_vnormals[i1 * 3] as f64 + wc * high_vnormals[i2 * 3] as f64,
                                        wa * high_vnormals[i0 * 3 + 1] as f64 + wb * high_vnormals[i1 * 3 + 1] as f64 + wc * high_vnormals[i2 * 3 + 1] as f64,
                                        wa * high_vnormals[i0 * 3 + 2] as f64 + wb * high_vnormals[i1 * 3 + 2] as f64 + wc * high_vnormals[i2 * 3 + 2] as f64,
                                    ];
                                    let len = (blended[0] * blended[0] + blended[1] * blended[1] + blended[2] * blended[2]).sqrt();
                                    if len > 1e-12 {
                                        [blended[0] / len, blended[1] / len, blended[2] / len]
                                    } else {
                                        high_face_normal
                                    }
                                } else {
                                    high_face_normal
                                }
                            } else {
                                high_face_normal
                            };
                            let along_normal = high_normal[0] * low_normal[0]
                                + high_normal[1] * low_normal[1]
                                + high_normal[2] * low_normal[2];
                            let facing = if along_normal < 0.0 { -1.0 } else { 1.0 };
                            let local_x = facing * (high_normal[0] * tangent[0] + high_normal[1] * tangent[1] + high_normal[2] * tangent[2]);
                            let local_y = facing * (high_normal[0] * bitangent[0] + high_normal[1] * bitangent[1] + high_normal[2] * bitangent[2]);
                            let local_z = facing * along_normal;
                            encoded = [0.5 + 0.5 * local_x, 0.5 + 0.5 * local_y, 0.5 + 0.5 * local_z];
                        }
                    }
                }
                for channel in 0..3 {
                    rgba[local * 4 + channel] = (encoded[channel].clamp(0.0, 1.0) * 255.0).round() as u8;
                }
                rgba[local * 4 + 3] = 255;
            }
            Ok(BakeMapsChunkOutput::NormalRgba(rgba))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bmesh::{derive_edges, AttributeColumn, MeshAttributes};

    fn quad_plane_with_uvs() -> MeshData {
        let positions = vec![
            0.0, 0.0, 0.0,
            1.0, 0.0, 0.0,
            1.0, 1.0, 0.0,
            0.0, 1.0, 0.0,
        ];
        let face_offsets = vec![0, 4];
        let corner_vertices = vec![0, 1, 2, 3];
        let (edge_vertices, corner_edges) = derive_edges(4, &face_offsets, &corner_vertices);
        MeshData {
            positions,
            face_offsets,
            corner_vertices,
            edge_vertices,
            corner_edges,
            attributes: MeshAttributes {
                point: Vec::new(),
                edge: Vec::new(),
                face: Vec::new(),
                corner: vec![AttributeColumn {
                    name: "uv".to_string(),
                    size: 2,
                    buffer: AttributeBuffer::Float32(vec![0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0]),
                }],
            },
        }
    }

    #[test]
    fn bake_maps_chunk_caches_bvh_by_job_key() {
        let plane = quad_plane_with_uvs();
        let chunk0 = bake_maps_chunk(&BakeMapsChunkInput {
            job_key: 42,
            has_mesh: true,
            mesh: Some(plane),
            high_mesh: None,
            map_kind: BakeMapKind::Ao,
            resolution: 8,
            texel_start: 0,
            texel_count: 32,
            rays: 8,
            distance: 1.0,
            radius: 0.0,
            gain: 1.0,
            seed: 0,
            sign: 1,
            texel_triangles: None,
            texel_points: None,
        })
        .expect("chunk 0");
        let chunk1 = bake_maps_chunk(&BakeMapsChunkInput {
            job_key: 42,
            has_mesh: false,
            mesh: None,
            high_mesh: None,
            map_kind: BakeMapKind::Ao,
            resolution: 8,
            texel_start: 32,
            texel_count: 32,
            rays: 8,
            distance: 1.0,
            radius: 0.0,
            gain: 1.0,
            seed: 0,
            sign: 1,
            texel_triangles: None,
            texel_points: None,
        })
        .expect("chunk 1");
        let BakeMapsChunkOutput::Scalars(values0) = chunk0 else { panic!("expected scalars") };
        let BakeMapsChunkOutput::Scalars(values1) = chunk1 else { panic!("expected scalars") };
        assert_eq!(values0.len(), 32);
        assert_eq!(values1.len(), 32);
        assert!(values0.iter().all(|&value| value == 0.0));
        assert!(values1.iter().all(|&value| value == 0.0));
    }
}
