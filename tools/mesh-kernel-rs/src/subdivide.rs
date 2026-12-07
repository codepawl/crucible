use crate::bmesh::{
    derive_edges, AttributeBuffer, AttributeColumn, MeshAttributes, MeshData, EDGE_ATTR_CREASE,
};

pub const MAX_SUBDIVISION_LEVELS: usize = 4;
pub const MAX_CREASE_SHARPNESS: f64 = 10.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum UvSmoothMode {
    #[default]
    Linear = 0,
    KeepCorners = 1,
    All = 2,
}

impl UvSmoothMode {
    pub fn from_bits(bits: u32) -> Result<Self, String> {
        match bits {
            0 => Ok(Self::Linear),
            1 => Ok(Self::KeepCorners),
            2 => Ok(Self::All),
            other => Err(format!("Unknown uvSmooth mode bits {other}.")),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct SubdivideOptions {
    pub simple: bool,
    pub boundary_smooth_all: bool,
    pub uv_smooth: UvSmoothMode,
}

struct SubdivideLevel {
    positions: Vec<f64>,
    vertex_count: usize,
    edge_count: usize,
    face_count: usize,
    corner_count: usize,
    face_offsets: Vec<u32>,
    corner_vertices: Vec<u32>,
    edge_vertices: Vec<u32>,
    corner_edges: Vec<u32>,
    edge_sharpness: Vec<f64>,
    attributes: MeshAttributes,
}

fn next_corner_of(corner: usize, face_start: usize, face_end: usize) -> usize {
    if corner + 1 == face_end {
        face_start
    } else {
        corner + 1
    }
}

fn face_points(level: &SubdivideLevel) -> Vec<f64> {
    let mut points = vec![0.0_f64; level.face_count * 3];
    for face in 0..level.face_count {
        let start = level.face_offsets[face] as usize;
        let end = level.face_offsets[face + 1] as usize;
        for corner in start..end {
            let vertex = level.corner_vertices[corner] as usize * 3;
            points[face * 3] += level.positions[vertex];
            points[face * 3 + 1] += level.positions[vertex + 1];
            points[face * 3 + 2] += level.positions[vertex + 2];
        }
        let size = (end - start) as f64;
        points[face * 3] /= size;
        points[face * 3 + 1] /= size;
        points[face * 3 + 2] /= size;
    }
    points
}

fn edge_adjacency(level: &SubdivideLevel) -> (Vec<i32>, Vec<i32>, Vec<u32>) {
    let mut first_face = vec![-1_i32; level.edge_count];
    let mut second_face = vec![-1_i32; level.edge_count];
    let mut face_uses = vec![0_u32; level.edge_count];
    for face in 0..level.face_count {
        let start = level.face_offsets[face] as usize;
        let end = level.face_offsets[face + 1] as usize;
        for corner in start..end {
            let edge = level.corner_edges[corner] as usize;
            if face_uses[edge] == 0 {
                first_face[edge] = face as i32;
            }
            if face_uses[edge] == 1 {
                second_face[edge] = face as i32;
            }
            face_uses[edge] += 1;
        }
    }
    (first_face, second_face, face_uses)
}

fn effective_sharpness(level: &SubdivideLevel, face_uses: &[u32]) -> Vec<f64> {
    let mut sharpness = vec![0.0_f64; level.edge_count];
    for edge in 0..level.edge_count {
        sharpness[edge] = if face_uses[edge] == 2 {
            level.edge_sharpness[edge]
        } else {
            f64::INFINITY
        };
    }
    sharpness
}

fn edge_points(
    level: &SubdivideLevel,
    face_centroids: &[f64],
    first_face: &[i32],
    second_face: &[i32],
    sharpness: &[f64],
) -> Vec<f64> {
    let mut points = vec![0.0_f64; level.edge_count * 3];
    for edge in 0..level.edge_count {
        let first = level.edge_vertices[edge * 2] as usize * 3;
        let second = level.edge_vertices[edge * 2 + 1] as usize * 3;
        let sharp_weight = sharpness[edge].min(1.0);
        if sharp_weight >= 1.0 {
            for axis in 0..3 {
                points[edge * 3 + axis] = (level.positions[first + axis] + level.positions[second + axis]) * 0.5;
            }
            continue;
        }
        let face_a = first_face[edge] as usize * 3;
        let face_b = second_face[edge] as usize * 3;
        for axis in 0..3 {
            let midpoint = (level.positions[first + axis] + level.positions[second + axis]) * 0.5;
            let smooth = (level.positions[first + axis]
                + level.positions[second + axis]
                + face_centroids[face_a + axis]
                + face_centroids[face_b + axis])
                * 0.25;
            points[edge * 3 + axis] = smooth + (midpoint - smooth) * sharp_weight;
        }
    }
    points
}

fn vertex_points(
    level: &SubdivideLevel,
    face_centroids: &[f64],
    sharpness: &[f64],
    boundary_smooth_all: bool,
) -> Vec<f64> {
    let vertex_count = level.vertex_count;
    let mut face_sum = vec![0.0_f64; vertex_count * 3];
    let mut midpoint_sum = vec![0.0_f64; vertex_count * 3];
    let mut sharp_neighbor_sum = vec![0.0_f64; vertex_count * 3];
    let mut face_total = vec![0_u32; vertex_count];
    let mut edge_total = vec![0_u32; vertex_count];
    let mut sharp_total = vec![0_u32; vertex_count];
    let mut sharpness_sum = vec![0.0_f64; vertex_count];

    for face in 0..level.face_count {
        let start = level.face_offsets[face] as usize;
        let end = level.face_offsets[face + 1] as usize;
        for corner in start..end {
            let vertex = level.corner_vertices[corner] as usize;
            face_total[vertex] += 1;
            for axis in 0..3 {
                face_sum[vertex * 3 + axis] += face_centroids[face * 3 + axis];
            }
        }
    }

    for edge in 0..level.edge_count {
        let is_sharp = sharpness[edge] > 0.0;
        let clamped_sharp = sharpness[edge].min(1.0);
        let endpoints = [
            level.edge_vertices[edge * 2] as usize,
            level.edge_vertices[edge * 2 + 1] as usize,
        ];
        for end in 0..2 {
            let vertex = endpoints[end];
            let other = endpoints[1 - end];
            edge_total[vertex] += 1;
            for axis in 0..3 {
                midpoint_sum[vertex * 3 + axis] +=
                    (level.positions[vertex * 3 + axis] + level.positions[other * 3 + axis]) * 0.5;
                if is_sharp {
                    sharp_neighbor_sum[vertex * 3 + axis] += level.positions[other * 3 + axis];
                }
            }
            if is_sharp {
                sharp_total[vertex] += 1;
                sharpness_sum[vertex] += clamped_sharp;
            }
        }
    }

    let mut points = vec![0.0_f64; vertex_count * 3];
    for vertex in 0..vertex_count {
        let valence = edge_total[vertex];
        if valence == 0 {
            points[vertex * 3..vertex * 3 + 3]
                .copy_from_slice(&level.positions[vertex * 3..vertex * 3 + 3]);
            continue;
        }
        let sharp_count = sharp_total[vertex];
        let is_corner = sharp_count >= 3
            || (!boundary_smooth_all
                && sharp_count == 2
                && face_total[vertex] == 1
                && valence == 2);
        let is_crease = sharp_count == 2 && !is_corner;
        let blend = if sharp_count >= 2 {
            (sharpness_sum[vertex] / sharp_count as f64).min(1.0)
        } else {
            0.0
        };
        let face_divisor = face_total[vertex].max(1) as f64;
        let valence_float = valence as f64;
        for axis in 0..3 {
            let position = level.positions[vertex * 3 + axis];
            let faces_average = face_sum[vertex * 3 + axis] / face_divisor;
            let edges_average = midpoint_sum[vertex * 3 + axis] / valence_float;
            let smooth = (faces_average + 2.0 * edges_average + (valence_float - 3.0) * position)
                / valence_float;
            let sharp = if is_corner {
                position
            } else if is_crease {
                (6.0 * position + sharp_neighbor_sum[vertex * 3 + axis]) / 8.0
            } else {
                smooth
            };
            points[vertex * 3 + axis] = smooth + (sharp - smooth) * blend;
        }
    }
    points
}

fn refine_topology(
    level: &SubdivideLevel,
    face_centroids: &[f64],
    edge_midpoints: &[f64],
    vertex_positions: &[f64],
) -> (Vec<f64>, Vec<u32>, Vec<u32>) {
    let total_vertices = level.vertex_count + level.edge_count + level.face_count;
    let mut positions = vec![0.0_f64; total_vertices * 3];
    positions[..level.vertex_count * 3].copy_from_slice(vertex_positions);
    positions[level.vertex_count * 3..(level.vertex_count + level.edge_count) * 3]
        .copy_from_slice(edge_midpoints);
    positions[(level.vertex_count + level.edge_count) * 3..].copy_from_slice(face_centroids);

    let mut next_corners = vec![0_u32; level.corner_count * 4];
    for face in 0..level.face_count {
        let start = level.face_offsets[face] as usize;
        let end = level.face_offsets[face + 1] as usize;
        for corner in start..end {
            let previous = if corner == start { end - 1 } else { corner - 1 };
            next_corners[corner * 4] = level.corner_vertices[corner];
            next_corners[corner * 4 + 1] = (level.vertex_count + level.corner_edges[corner] as usize) as u32;
            next_corners[corner * 4 + 2] = (level.vertex_count + level.edge_count + face) as u32;
            next_corners[corner * 4 + 3] = (level.vertex_count + level.corner_edges[previous] as usize) as u32;
        }
    }
    let mut next_face_offsets = Vec::with_capacity(level.corner_count + 1);
    for face in 0..=level.corner_count {
        next_face_offsets.push((face * 4) as u32);
    }
    (positions, next_face_offsets, next_corners)
}

fn refine_point_attributes(level: &SubdivideLevel) -> Vec<AttributeColumn> {
    let next_count = level.vertex_count + level.edge_count + level.face_count;
    level
        .attributes
        .point
        .iter()
        .map(|column| {
            let width = column.size;
            let mut next = AttributeBuffer::new_zeroed(column.buffer.kind(), next_count * width);
            match (&column.buffer, &mut next) {
                (AttributeBuffer::Float32(source), AttributeBuffer::Float32(target)) => {
                    target[..level.vertex_count * width].copy_from_slice(&source[..level.vertex_count * width]);
                    for edge in 0..level.edge_count {
                        let first = level.edge_vertices[edge * 2] as usize * width;
                        let second = level.edge_vertices[edge * 2 + 1] as usize * width;
                        let target_base = (level.vertex_count + edge) * width;
                        for component in 0..width {
                            target[target_base + component] = (source[first + component] + source[second + component]) * 0.5;
                        }
                    }
                    for face in 0..level.face_count {
                        let start = level.face_offsets[face] as usize;
                        let end = level.face_offsets[face + 1] as usize;
                        let target_base = (level.vertex_count + level.edge_count + face) * width;
                        let divisor = (end - start) as f32;
                        for component in 0..width {
                            let mut sum = 0.0_f32;
                            for corner in start..end {
                                sum += source[level.corner_vertices[corner] as usize * width + component];
                            }
                            target[target_base + component] = sum / divisor;
                        }
                    }
                }
                _ => {
                    for vertex in 0..level.vertex_count {
                        let value = column.buffer.gather_slots(&[vertex], width);
                        copy_single_slot(&value, &mut next, vertex, width);
                    }
                    for edge in 0..level.edge_count {
                        let first = level.edge_vertices[edge * 2] as usize;
                        let value = column.buffer.gather_slots(&[first], width);
                        copy_single_slot(&value, &mut next, level.vertex_count + edge, width);
                    }
                    for face in 0..level.face_count {
                        let start = level.face_offsets[face] as usize;
                        let first = level.corner_vertices[start] as usize;
                        let value = column.buffer.gather_slots(&[first], width);
                        copy_single_slot(&value, &mut next, level.vertex_count + level.edge_count + face, width);
                    }
                }
            }
            AttributeColumn {
                name: column.name.clone(),
                size: width,
                buffer: next,
            }
        })
        .collect()
}

fn copy_single_slot(single: &AttributeBuffer, target: &mut AttributeBuffer, target_slot: usize, width: usize) {
    let base = target_slot * width;
    match (single, target) {
        (AttributeBuffer::Float32(source), AttributeBuffer::Float32(output)) => output[base..base + width].copy_from_slice(source),
        (AttributeBuffer::Uint8(source), AttributeBuffer::Uint8(output)) => output[base..base + width].copy_from_slice(source),
        (AttributeBuffer::Uint16(source), AttributeBuffer::Uint16(output)) => output[base..base + width].copy_from_slice(source),
        (AttributeBuffer::Uint32(source), AttributeBuffer::Uint32(output)) => output[base..base + width].copy_from_slice(source),
        (AttributeBuffer::Int32(source), AttributeBuffer::Int32(output)) => output[base..base + width].copy_from_slice(source),
        _ => {}
    }
}

fn refine_face_attributes(level: &SubdivideLevel) -> Vec<AttributeColumn> {
    level
        .attributes
        .face
        .iter()
        .map(|column| {
            let mut sources = vec![0usize; level.corner_count];
            for face in 0..level.face_count {
                let start = level.face_offsets[face] as usize;
                let end = level.face_offsets[face + 1] as usize;
                for corner in start..end {
                    sources[corner] = face;
                }
            }
            AttributeColumn {
                name: column.name.clone(),
                size: column.size,
                buffer: column.buffer.gather_slots(&sources, column.size),
            }
        })
        .collect()
}

struct DisjointSets {
    parents: Vec<usize>,
}

impl DisjointSets {
    fn new(size: usize) -> Self {
        Self {
            parents: (0..size).collect(),
        }
    }

    fn find(&mut self, mut node: usize) -> usize {
        while self.parents[node] != node {
            let parent = self.parents[node];
            self.parents[node] = self.parents[parent];
            node = parent;
        }
        node
    }

    fn union(&mut self, first: usize, second: usize) {
        let root_a = self.find(first);
        let root_b = self.find(second);
        if root_a != root_b {
            self.parents[root_b] = root_a;
        }
    }
}

fn same_uv_pair(source: &[f32], first_corner: usize, second_corner: usize) -> bool {
    let tolerance = 1e-6_f32;
    (source[first_corner * 2] - source[second_corner * 2]).abs() <= tolerance
        && (source[first_corner * 2 + 1] - source[second_corner * 2 + 1]).abs() <= tolerance
}

fn refine_uv_smooth_column(level: &SubdivideLevel, source: &[f32], uv_smooth: UvSmoothMode) -> Vec<f32> {
    let corner_count = level.corner_count;
    let face_count = level.face_count;
    let mut next_corner = vec![0usize; corner_count];
    let mut prev_corner = vec![0usize; corner_count];
    for face in 0..face_count {
        let start = level.face_offsets[face] as usize;
        let end = level.face_offsets[face + 1] as usize;
        for corner in start..end {
            next_corner[corner] = if corner + 1 == end { start } else { corner + 1 };
            prev_corner[corner] = if corner == start { end - 1 } else { corner - 1 };
        }
    }

    let mut edge_corners: Vec<Vec<usize>> = vec![Vec::with_capacity(2); level.edge_count];
    for (corner, &edge_id) in level.corner_edges.iter().enumerate() {
        edge_corners[edge_id as usize].push(corner);
    }

    let mut corner_groups = DisjointSets::new(corner_count);
    for corners_on_edge in &edge_corners {
        if corners_on_edge.len() != 2 {
            continue;
        }
        let first = corners_on_edge[0];
        let second = corners_on_edge[1];
        if level.corner_vertices[first] == level.corner_vertices[second] {
            continue;
        }
        if same_uv_pair(source, first, next_corner[second])
            && same_uv_pair(source, next_corner[first], second)
        {
            corner_groups.union(first, next_corner[second]);
            corner_groups.union(next_corner[first], second);
        }
    }

    let mut root_to_uv_vertex = vec![usize::MAX; corner_count];
    let mut uv_positions: Vec<[f64; 2]> = Vec::new();
    let mut corner_uv_vertex = vec![0usize; corner_count];
    for corner in 0..corner_count {
        let root = corner_groups.find(corner);
        let uv_vertex = if root_to_uv_vertex[root] == usize::MAX {
            let id = uv_positions.len();
            root_to_uv_vertex[root] = id;
            uv_positions.push([source[corner * 2] as f64, source[corner * 2 + 1] as f64]);
            id
        } else {
            root_to_uv_vertex[root]
        };
        corner_uv_vertex[corner] = uv_vertex;
    }
    let uv_vertex_count = uv_positions.len();

    let mut uv_face_points = vec![[0.0_f64; 2]; face_count];
    for face in 0..face_count {
        let start = level.face_offsets[face] as usize;
        let end = level.face_offsets[face + 1] as usize;
        let size = (end - start) as f64;
        for corner in start..end {
            uv_face_points[face][0] += source[corner * 2] as f64;
            uv_face_points[face][1] += source[corner * 2 + 1] as f64;
        }
        uv_face_points[face][0] /= size;
        uv_face_points[face][1] /= size;
    }

    let mut edge_lookup: std::collections::HashMap<(usize, usize), usize> = std::collections::HashMap::new();
    struct UvEdgeInfo {
        first: usize,
        second: usize,
        first_face: usize,
        second_face: usize,
        uses: u32,
    }
    let mut uv_edges: Vec<UvEdgeInfo> = Vec::new();
    let mut corner_uv_edge = vec![usize::MAX; corner_count];
    for face in 0..face_count {
        let start = level.face_offsets[face] as usize;
        let end = level.face_offsets[face + 1] as usize;
        for corner in start..end {
            let va = corner_uv_vertex[corner];
            let vb = corner_uv_vertex[next_corner[corner]];
            if va == vb {
                continue;
            }
            let key = if va < vb { (va, vb) } else { (vb, va) };
            let edge_id = if let Some(&existing) = edge_lookup.get(&key) {
                let info = &mut uv_edges[existing];
                if info.uses == 1 {
                    info.second_face = face;
                }
                info.uses += 1;
                existing
            } else {
                let id = uv_edges.len();
                edge_lookup.insert(key, id);
                uv_edges.push(UvEdgeInfo {
                    first: key.0,
                    second: key.1,
                    first_face: face,
                    second_face: face,
                    uses: 1,
                });
                id
            };
            corner_uv_edge[corner] = edge_id;
        }
    }

    let uv_edge_points: Vec<[f64; 2]> = uv_edges
        .iter()
        .map(|info| {
            let pa = uv_positions[info.first];
            let pb = uv_positions[info.second];
            if info.uses == 2 {
                let fa = uv_face_points[info.first_face];
                let fb = uv_face_points[info.second_face];
                [
                    (pa[0] + pb[0] + fa[0] + fb[0]) * 0.25,
                    (pa[1] + pb[1] + fa[1] + fb[1]) * 0.25,
                ]
            } else {
                [(pa[0] + pb[0]) * 0.5, (pa[1] + pb[1]) * 0.5]
            }
        })
        .collect();

    let mut face_sum = vec![[0.0_f64; 2]; uv_vertex_count];
    let mut face_total = vec![0_u32; uv_vertex_count];
    let mut midpoint_sum = vec![[0.0_f64; 2]; uv_vertex_count];
    let mut valence = vec![0_u32; uv_vertex_count];
    let mut boundary_neighbor_sum = vec![[0.0_f64; 2]; uv_vertex_count];
    let mut boundary_count = vec![0_u32; uv_vertex_count];

    for face in 0..face_count {
        let start = level.face_offsets[face] as usize;
        let end = level.face_offsets[face + 1] as usize;
        for corner in start..end {
            let uv_vertex = corner_uv_vertex[corner];
            face_sum[uv_vertex][0] += uv_face_points[face][0];
            face_sum[uv_vertex][1] += uv_face_points[face][1];
            face_total[uv_vertex] += 1;
        }
    }

    for info in &uv_edges {
        let is_boundary = info.uses != 2;
        let ends = [info.first, info.second];
        for end_index in 0..2 {
            let uv_vertex = ends[end_index];
            let other_vertex = ends[1 - end_index];
            valence[uv_vertex] += 1;
            midpoint_sum[uv_vertex][0] +=
                (uv_positions[uv_vertex][0] + uv_positions[other_vertex][0]) * 0.5;
            midpoint_sum[uv_vertex][1] +=
                (uv_positions[uv_vertex][1] + uv_positions[other_vertex][1]) * 0.5;
            if is_boundary {
                boundary_count[uv_vertex] += 1;
                boundary_neighbor_sum[uv_vertex][0] += uv_positions[other_vertex][0];
                boundary_neighbor_sum[uv_vertex][1] += uv_positions[other_vertex][1];
            }
        }
    }

    let mut smoothed_uv_vertices = vec![[0.0_f64; 2]; uv_vertex_count];
    for uv_vertex in 0..uv_vertex_count {
        let vertex_valence = valence[uv_vertex];
        if vertex_valence == 0 {
            smoothed_uv_vertices[uv_vertex] = uv_positions[uv_vertex];
            continue;
        }
        let boundary_edges = boundary_count[uv_vertex];
        let position = uv_positions[uv_vertex];
        if boundary_edges == 0 {
            let face_divisor = face_total[uv_vertex].max(1) as f64;
            let valence_float = vertex_valence as f64;
            let face_average = [
                face_sum[uv_vertex][0] / face_divisor,
                face_sum[uv_vertex][1] / face_divisor,
            ];
            let midpoint_average = [
                midpoint_sum[uv_vertex][0] / valence_float,
                midpoint_sum[uv_vertex][1] / valence_float,
            ];
            smoothed_uv_vertices[uv_vertex] = [
                (face_average[0] + 2.0 * midpoint_average[0] + (valence_float - 3.0) * position[0])
                    / valence_float,
                (face_average[1] + 2.0 * midpoint_average[1] + (valence_float - 3.0) * position[1])
                    / valence_float,
            ];
        } else {
            let pin_corner = match uv_smooth {
                UvSmoothMode::KeepCorners => {
                    boundary_edges != 2 || (face_total[uv_vertex] == 1 && vertex_valence == 2)
                }
                UvSmoothMode::All => boundary_edges != 2,
                UvSmoothMode::Linear => true,
            };
            smoothed_uv_vertices[uv_vertex] = if pin_corner {
                position
            } else {
                [
                    (6.0 * position[0] + boundary_neighbor_sum[uv_vertex][0]) * 0.125,
                    (6.0 * position[1] + boundary_neighbor_sum[uv_vertex][1]) * 0.125,
                ]
            };
        }
    }

    let mut next = vec![0.0_f32; corner_count * 4 * 2];
    for face in 0..face_count {
        let start = level.face_offsets[face] as usize;
        let end = level.face_offsets[face + 1] as usize;
        let center = uv_face_points[face];
        for corner in start..end {
            let base = corner * 4 * 2;
            let here_vertex = smoothed_uv_vertices[corner_uv_vertex[corner]];
            let next_edge_point = if corner_uv_edge[corner] != usize::MAX {
                uv_edge_points[corner_uv_edge[corner]]
            } else {
                here_vertex
            };
            let previous_corner = prev_corner[corner];
            let previous_edge_point = if corner_uv_edge[previous_corner] != usize::MAX {
                uv_edge_points[corner_uv_edge[previous_corner]]
            } else {
                here_vertex
            };
            next[base] = here_vertex[0] as f32;
            next[base + 1] = here_vertex[1] as f32;
            next[base + 2] = next_edge_point[0] as f32;
            next[base + 3] = next_edge_point[1] as f32;
            next[base + 4] = center[0] as f32;
            next[base + 5] = center[1] as f32;
            next[base + 6] = previous_edge_point[0] as f32;
            next[base + 7] = previous_edge_point[1] as f32;
        }
    }
    next
}

fn refine_corner_attributes(level: &SubdivideLevel, uv_smooth: UvSmoothMode) -> Vec<AttributeColumn> {
    level
        .attributes
        .corner
        .iter()
        .map(|column| {
            let width = column.size;
            let mut next = AttributeBuffer::new_zeroed(column.buffer.kind(), level.corner_count * 4 * width);
            match (&column.buffer, &mut next) {
                (AttributeBuffer::Float32(source), AttributeBuffer::Float32(target)) => {
                    if uv_smooth != UvSmoothMode::Linear && column.name == "uv" && width == 2 {
                        *target = refine_uv_smooth_column(level, source, uv_smooth);
                    } else {
                        for face in 0..level.face_count {
                            let start = level.face_offsets[face] as usize;
                            let end = level.face_offsets[face + 1] as usize;
                            let count = (end - start) as f32;
                            for component in 0..width {
                                let mut sum = 0.0_f32;
                                for corner in start..end {
                                    sum += source[corner * width + component];
                                }
                                let center = sum / count;
                                for corner in start..end {
                                    let base = corner * 4 * width + component;
                                    let here = source[corner * width + component];
                                    let after = source[next_corner_of(corner, start, end) * width + component];
                                    let before_corner = if corner == start { end - 1 } else { corner - 1 };
                                    let before = source[before_corner * width + component];
                                    target[base] = here;
                                    target[base + width] = (here + after) * 0.5;
                                    target[base + 2 * width] = center;
                                    target[base + 3 * width] = (here + before) * 0.5;
                                }
                            }
                        }
                    }
                }
                _ => {
                    let mut sources = vec![0usize; level.corner_count * 4];
                    for face in 0..level.face_count {
                        let start = level.face_offsets[face] as usize;
                        let end = level.face_offsets[face + 1] as usize;
                        for corner in start..end {
                            sources[corner * 4] = corner;
                            sources[corner * 4 + 1] = corner;
                            sources[corner * 4 + 2] = start;
                            sources[corner * 4 + 3] = corner;
                        }
                    }
                    next = column.buffer.gather_slots(&sources, width);
                }
            }
            AttributeColumn {
                name: column.name.clone(),
                size: width,
                buffer: next,
            }
        })
        .collect()
}

fn refine_edge_data(
    level: &SubdivideLevel,
    next_edge_count: usize,
    next_corner_edges: &[u32],
) -> (Vec<f64>, Vec<AttributeColumn>) {
    let mut corner_face_starts = vec![0usize; level.corner_count];
    let mut corner_face_ends = vec![0usize; level.corner_count];
    for face in 0..level.face_count {
        let start = level.face_offsets[face] as usize;
        let end = level.face_offsets[face + 1] as usize;
        for corner in start..end {
            corner_face_starts[corner] = start;
            corner_face_ends[corner] = end;
        }
    }
    let mut next_sharpness = vec![0.0_f64; next_edge_count];
    let mut source_edges = vec![-1_i32; next_edge_count];
    for corner in 0..level.corner_count {
        let old_edge = level.corner_edges[corner] as usize;
        let face_start = corner_face_starts[corner];
        let previous_corner = if corner == face_start {
            corner_face_ends[corner] - 1
        } else {
            corner - 1
        };
        let halves = [
            next_corner_edges[corner * 4] as usize,
            next_corner_edges[corner * 4 + 3] as usize,
        ];
        let parents = [old_edge, level.corner_edges[previous_corner] as usize];
        for index in 0..2 {
            let half_edge = halves[index];
            let parent = parents[index];
            source_edges[half_edge] = parent as i32;
            next_sharpness[half_edge] = (level.edge_sharpness[parent] - 1.0).max(0.0);
        }
    }

    let refined = level
        .attributes
        .edge
        .iter()
        .map(|column| {
            let width = column.size;
            let mut next = AttributeBuffer::new_zeroed(column.buffer.kind(), next_edge_count * width);
            for (edge, &source) in source_edges.iter().enumerate() {
                if source >= 0 {
                    let single = column.buffer.gather_slots(&[source as usize], width);
                    copy_single_slot(&single, &mut next, edge, width);
                }
            }
            AttributeColumn {
                name: column.name.clone(),
                size: width,
                buffer: next,
            }
        })
        .collect();
    (next_sharpness, refined)
}

fn refine_level(level: SubdivideLevel, options: SubdivideOptions) -> SubdivideLevel {
    let centroids = face_points(&level);
    let (midpoints, vertices) = if options.simple {
        let mut simple_midpoints = vec![0.0_f64; level.edge_count * 3];
        for edge in 0..level.edge_count {
            let first = level.edge_vertices[edge * 2] as usize * 3;
            let second = level.edge_vertices[edge * 2 + 1] as usize * 3;
            for axis in 0..3 {
                simple_midpoints[edge * 3 + axis] =
                    (level.positions[first + axis] + level.positions[second + axis]) * 0.5;
            }
        }
        (simple_midpoints, level.positions.clone())
    } else {
        let (first_face, second_face, face_uses) = edge_adjacency(&level);
        let sharpness = effective_sharpness(&level, &face_uses);
        (
            edge_points(&level, &centroids, &first_face, &second_face, &sharpness),
            vertex_points(&level, &centroids, &sharpness, options.boundary_smooth_all),
        )
    };
    let (positions, face_offsets, corner_vertices) =
        refine_topology(&level, &centroids, &midpoints, &vertices);
    let next_vertex_count = positions.len() / 3;
    let (edge_vertices, corner_edges) = derive_edges(next_vertex_count, &face_offsets, &corner_vertices);
    let next_edge_count = edge_vertices.len() / 2;
    let next_face_count = level.corner_count;
    let next_corner_count = level.corner_count * 4;
    let (next_sharpness, edge_attributes) = refine_edge_data(&level, next_edge_count, &corner_edges);
    let attributes = MeshAttributes {
        point: refine_point_attributes(&level),
        edge: edge_attributes,
        face: refine_face_attributes(&level),
        corner: refine_corner_attributes(&level, options.uv_smooth),
    };
    SubdivideLevel {
        positions,
        vertex_count: next_vertex_count,
        edge_count: next_edge_count,
        face_count: next_face_count,
        corner_count: next_corner_count,
        face_offsets,
        corner_vertices,
        edge_vertices,
        corner_edges,
        edge_sharpness: next_sharpness,
        attributes,
    }
}

pub fn subdivide_mesh(mesh: &MeshData, levels: usize, edge_sharpness: &[f64]) -> Result<MeshData, String> {
    subdivide_mesh_with_options(mesh, levels, edge_sharpness, SubdivideOptions::default())
}

pub fn subdivide_mesh_with_options(
    mesh: &MeshData,
    levels: usize,
    edge_sharpness: &[f64],
    options: SubdivideOptions,
) -> Result<MeshData, String> {
    if levels == 0 || levels > MAX_SUBDIVISION_LEVELS {
        return Err(format!("subdivideMesh levels must be from 1 to {MAX_SUBDIVISION_LEVELS}, got {levels}."));
    }
    let (edge_vertices, corner_edges) = if !mesh.edge_vertices.is_empty() && mesh.corner_edges.len() == mesh.corner_count() {
        (mesh.edge_vertices.clone(), mesh.corner_edges.clone())
    } else {
        derive_edges(mesh.vertex_count(), &mesh.face_offsets, &mesh.corner_vertices)
    };
    let edge_count = edge_vertices.len() / 2;
    let mut sharpness = vec![0.0_f64; edge_count];
    if let Some(crease_column) = mesh
        .attributes
        .edge
        .iter()
        .find(|column| column.name == EDGE_ATTR_CREASE && column.size == 1)
    {
        for (edge, value) in sharpness.iter_mut().enumerate() {
            let raw = match &crease_column.buffer {
                AttributeBuffer::Float32(values) => values.get(edge).copied().unwrap_or(0.0) as f64,
                AttributeBuffer::Uint8(values) => values.get(edge).copied().unwrap_or(0) as f64,
                AttributeBuffer::Uint16(values) => values.get(edge).copied().unwrap_or(0) as f64,
                AttributeBuffer::Uint32(values) => values.get(edge).copied().unwrap_or(0) as f64,
                AttributeBuffer::Int32(values) => values.get(edge).copied().unwrap_or(0) as f64,
            };
            if raw.is_finite() {
                *value = raw.clamp(0.0, MAX_CREASE_SHARPNESS);
            }
        }
    }
    if !edge_sharpness.is_empty() {
        if edge_sharpness.len() != edge_count {
            return Err(format!("Expected {edge_count} edge sharpness values, got {}.", edge_sharpness.len()));
        }
        for edge in 0..edge_count {
            sharpness[edge] = sharpness[edge].max(edge_sharpness[edge]);
        }
    }

    let mut level = SubdivideLevel {
        positions: mesh.positions.iter().map(|&value| value as f64).collect(),
        vertex_count: mesh.vertex_count(),
        edge_count,
        face_count: mesh.face_count(),
        corner_count: mesh.corner_count(),
        face_offsets: mesh.face_offsets.clone(),
        corner_vertices: mesh.corner_vertices.clone(),
        edge_vertices,
        corner_edges,
        edge_sharpness: sharpness,
        attributes: mesh.attributes.clone(),
    };
    for _ in 0..levels {
        level = refine_level(level, options);
    }
    Ok(MeshData {
        positions: level.positions.into_iter().map(|value| value as f32).collect(),
        face_offsets: level.face_offsets,
        corner_vertices: level.corner_vertices,
        edge_vertices: level.edge_vertices,
        corner_edges: level.corner_edges,
        attributes: level.attributes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bmesh::{derive_edges, MeshAttributes};

    #[test]
    fn subdivides_cube_and_keeps_creased_edges_sharp() {
        let positions = vec![
            -0.5, -0.5, -0.5,
            0.5, -0.5, -0.5,
            0.5, 0.5, -0.5,
            -0.5, 0.5, -0.5,
            -0.5, -0.5, 0.5,
            0.5, -0.5, 0.5,
            0.5, 0.5, 0.5,
            -0.5, 0.5, 0.5,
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
        let mesh = MeshData {
            positions,
            face_offsets,
            corner_vertices,
            edge_vertices,
            corner_edges,
            attributes: MeshAttributes::default(),
        };
        let smooth = subdivide_mesh(&mesh, 1, &[]).expect("smooth");
        assert_eq!(smooth.vertex_count(), 26);
        assert_eq!(smooth.face_count(), 24);
        assert_eq!(smooth.edge_count(), 48);

        let creased = subdivide_mesh(&mesh, 1, &vec![10.0; 12]).expect("creased");
        assert_eq!(creased.vertex_count(), 26);
        // With full creases every corner stays on the original box radius (0.5 on each axis).
        assert!((creased.positions[0].abs() - 0.5).abs() < 1e-6);

        let mut attributed = mesh.clone();
        attributed.attributes.edge.push(AttributeColumn {
            name: EDGE_ATTR_CREASE.to_string(),
            size: 1,
            buffer: AttributeBuffer::Float32(vec![10.0; 12]),
        });
        let from_attr = subdivide_mesh(&attributed, 1, &[]).expect("from edge.crease attribute");
        assert_eq!(from_attr.positions, creased.positions);
    }

    #[test]
    fn simple_subdivision_and_boundary_smooth_all_and_uv_smooth() {
        let positions = vec![
            0.0, 0.0, 0.0,
            1.0, 0.0, 0.0,
            2.0, 0.0, 0.0,
            0.0, 1.0, 0.0,
            1.0, 1.0, 0.0,
            2.0, 1.0, 0.0,
            0.0, 2.0, 0.0,
            1.0, 2.0, 0.0,
            2.0, 2.0, 0.0,
        ];
        let face_offsets = vec![0, 4, 8, 12, 16];
        let corner_vertices = vec![
            0, 1, 4, 3,
            1, 2, 5, 4,
            3, 4, 7, 6,
            4, 5, 8, 7,
        ];
        let uv_data = vec![
            0.0, 0.0, 0.5, 0.0, 0.5, 0.5, 0.0, 0.5,
            0.5, 0.0, 1.0, 0.0, 1.0, 0.5, 0.5, 0.5,
            0.0, 0.5, 0.5, 0.5, 0.5, 1.0, 0.0, 1.0,
            0.5, 0.5, 1.0, 0.5, 1.0, 1.0, 0.5, 1.0,
        ];
        let (edge_vertices, corner_edges) = derive_edges(9, &face_offsets, &corner_vertices);
        let mut attributes = MeshAttributes::default();
        attributes.corner.push(AttributeColumn {
            name: "uv".to_string(),
            size: 2,
            buffer: AttributeBuffer::Float32(uv_data),
        });
        let grid = MeshData {
            positions,
            face_offsets,
            corner_vertices,
            edge_vertices,
            corner_edges,
            attributes,
        };

        let simple = subdivide_mesh_with_options(
            &grid,
            1,
            &[],
            SubdivideOptions {
                simple: true,
                boundary_smooth_all: false,
                uv_smooth: UvSmoothMode::Linear,
            },
        )
        .expect("simple");
        assert_eq!(simple.positions[0], 0.0);
        assert_eq!(simple.positions[1], 0.0);

        let keep_corners = subdivide_mesh_with_options(
            &grid,
            1,
            &[],
            SubdivideOptions {
                simple: false,
                boundary_smooth_all: false,
                uv_smooth: UvSmoothMode::KeepCorners,
            },
        )
        .expect("keep_corners");
        assert!((keep_corners.positions[0] - 0.0).abs() < 1e-6);
        let keep_uv = match &keep_corners.attributes.corner[0].buffer {
            AttributeBuffer::Float32(values) => values,
            _ => panic!("expected f32 uv"),
        };
        assert!((keep_uv[0] - 0.0).abs() < 1e-6);

        let smooth_all = subdivide_mesh_with_options(
            &grid,
            1,
            &[],
            SubdivideOptions {
                simple: false,
                boundary_smooth_all: true,
                uv_smooth: UvSmoothMode::All,
            },
        )
        .expect("smooth_all");
        assert!(
            (smooth_all.positions[0] - 0.125).abs() < 1e-6,
            "expected 0.125 boundary smooth, got {}",
            smooth_all.positions[0]
        );
        let all_uv = match &smooth_all.attributes.corner[0].buffer {
            AttributeBuffer::Float32(values) => values,
            _ => panic!("expected f32 uv"),
        };
        assert!(
            (all_uv[0] - 0.0625).abs() < 1e-6,
            "expected 0.0625 smooth all uv, got {}",
            all_uv[0]
        );
    }
}
