use std::collections::{HashMap, HashSet};
use std::f64::consts::PI;

use crate::bmesh::{
    derive_edges, AttributeBuffer, AttributeColumn, Domain, MeshAttributes, MeshData,
    EDGE_ATTR_SEAM, EDGE_ATTR_SHARP,
};
use crate::normals::recalc_normals;

const MATERIAL_SLOT_ATTRIBUTE: &str = "material_slot";
const TAG_PREFIX: &str = "tag:";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum SegmentMode {
    Loose = 0,
    Material = 1,
    Semantic = 2,
}

impl SegmentMode {
    pub fn from_byte(byte: u8) -> Result<Self, String> {
        match byte {
            0 => Ok(SegmentMode::Loose),
            1 => Ok(SegmentMode::Material),
            2 => Ok(SegmentMode::Semantic),
            other => Err(format!("Unknown segment mode id {other}.")),
        }
    }
}

#[derive(Clone, Debug)]
pub struct SegmentPart {
    pub face_indices: Vec<u32>,
    pub pivot: [f32; 3],
    pub sealed_mesh: Option<MeshData>,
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

fn face_normal_and_centroid(mesh: &MeshData, face: usize) -> ([f64; 3], [f64; 3]) {
    let start = mesh.face_offsets[face] as usize;
    let end = mesh.face_offsets[face + 1] as usize;
    let count = (end - start).max(1) as f64;
    let mut nx = 0.0_f64;
    let mut ny = 0.0_f64;
    let mut nz = 0.0_f64;
    let mut cx = 0.0_f64;
    let mut cy = 0.0_f64;
    let mut cz = 0.0_f64;
    for corner in start..end {
        let next = if corner + 1 == end { start } else { corner + 1 };
        let point_a = read_pos_f64(&mesh.positions, mesh.corner_vertices[corner] as usize);
        let point_b = read_pos_f64(&mesh.positions, mesh.corner_vertices[next] as usize);
        nx += (point_a[1] - point_b[1]) * (point_a[2] + point_b[2]);
        ny += (point_a[2] - point_b[2]) * (point_a[0] + point_b[0]);
        nz += (point_a[0] - point_b[0]) * (point_a[1] + point_b[1]);
        cx += point_a[0];
        cy += point_a[1];
        cz += point_a[2];
    }
    let length = (nx * nx + ny * ny + nz * nz).sqrt();
    let normal = if length > 1e-18 {
        [nx / length, ny / length, nz / length]
    } else {
        [0.0, 0.0, 0.0]
    };
    (normal, [cx / count, cy / count, cz / count])
}

fn read_edge_flags(mesh: &MeshData, edge_count: usize, name: &str) -> Vec<bool> {
    let mut flags = vec![false; edge_count];
    if let Some(column) = mesh.attributes.find(Domain::Edge, name) {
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

fn read_material_slots(mesh: &MeshData) -> Option<Vec<i32>> {
    let column = mesh.attributes.find(Domain::Face, MATERIAL_SLOT_ATTRIBUTE)?;
    let count = mesh.face_count();
    let mut slots = Vec::with_capacity(count);
    for face in 0..count {
        let offset = face * column.size;
        let value = match &column.buffer {
            AttributeBuffer::Uint8(values) => values.get(offset).copied().unwrap_or(0) as i32,
            AttributeBuffer::Uint16(values) => values.get(offset).copied().unwrap_or(0) as i32,
            AttributeBuffer::Uint32(values) => values.get(offset).copied().unwrap_or(0) as i32,
            AttributeBuffer::Int32(values) => values.get(offset).copied().unwrap_or(0),
            AttributeBuffer::Float32(values) => values.get(offset).copied().unwrap_or(0.0) as i32,
        };
        slots.push(value);
    }
    Some(slots)
}

fn find_root(parents: &mut [usize], mut node: usize) -> usize {
    let mut root = node;
    while parents[root] != root {
        root = parents[root];
    }
    while parents[node] != root {
        let next = parents[node];
        parents[node] = root;
        node = next;
    }
    root
}

fn compute_part_pivot(mesh: &MeshData, faces: &[u32]) -> [f32; 3] {
    let mut min_bound = [f64::INFINITY; 3];
    let mut max_bound = [f64::NEG_INFINITY; 3];
    for &face in faces {
        let start = mesh.face_offsets[face as usize] as usize;
        let end = mesh.face_offsets[face as usize + 1] as usize;
        for &vertex in &mesh.corner_vertices[start..end] {
            let point = read_pos_f64(&mesh.positions, vertex as usize);
            for axis in 0..3 {
                min_bound[axis] = min_bound[axis].min(point[axis]);
                max_bound[axis] = max_bound[axis].max(point[axis]);
            }
        }
    }
    if !min_bound[0].is_finite() {
        return [0.0, 0.0, 0.0];
    }
    [
        (0.5 * (min_bound[0] + max_bound[0])) as f32,
        min_bound[1] as f32,
        (0.5 * (min_bound[2] + max_bound[2])) as f32,
    ]
}

fn chain_boundary_loops(half_edges: &[(u32, u32)]) -> Vec<Vec<u32>> {
    let mut outgoing: HashMap<u32, Vec<u32>> = HashMap::new();
    for &(start, end) in half_edges {
        outgoing.entry(start).or_default().push(end);
    }
    for neighbors in outgoing.values_mut() {
        neighbors.sort_unstable();
    }
    let mut sorted_starts: Vec<u32> = outgoing.keys().copied().collect();
    sorted_starts.sort_unstable();

    let mut used: HashSet<(u32, u32)> = HashSet::new();
    let mut loops = Vec::new();
    for &seed in &sorted_starts {
        let next_candidates = outgoing.get(&seed).cloned().unwrap_or_default();
        for first_next in next_candidates {
            if used.contains(&(seed, first_next)) {
                continue;
            }
            let mut ring = vec![seed];
            let mut visited_verts = HashSet::new();
            visited_verts.insert(seed);
            let mut current = seed;
            let mut next = first_next;
            let mut closed = false;
            while !used.contains(&(current, next)) {
                used.insert((current, next));
                if next == seed {
                    closed = true;
                    break;
                }
                if !visited_verts.insert(next) {
                    break;
                }
                ring.push(next);
                current = next;
                let Some(candidates) = outgoing.get(&current) else {
                    break;
                };
                let Some(&chosen) = candidates.iter().find(|&&cand| !used.contains(&(current, cand))) else {
                    break;
                };
                next = chosen;
            }
            if closed && ring.len() >= 3 {
                loops.push(ring);
            }
        }
    }
    loops
}

fn build_part_mesh(
    mesh: &MeshData,
    faces: &[u32],
    edge_faces: &[Vec<usize>],
    corner_edges: &[u32],
    seal_caps: bool,
) -> Result<MeshData, String> {
    let face_set: HashSet<usize> = faces.iter().map(|&face| face as usize).collect();
    let mut vertex_remap: HashMap<u32, u32> = HashMap::new();
    let mut positions = Vec::new();
    let mut face_offsets = Vec::with_capacity(faces.len() + 1);
    let mut corner_vertices = Vec::new();
    let mut source_corners = Vec::new();
    let mut cut_half_edges: Vec<(u32, u32)> = Vec::new();
    face_offsets.push(0);

    for &face in faces {
        let face_idx = face as usize;
        let start = mesh.face_offsets[face_idx] as usize;
        let end = mesh.face_offsets[face_idx + 1] as usize;
        for corner in start..end {
            let old_v = mesh.corner_vertices[corner];
            let next_old_v = mesh.corner_vertices[if corner + 1 == end { start } else { corner + 1 }];
            let new_v = *vertex_remap.entry(old_v).or_insert_with(|| {
                let assigned = (positions.len() / 3) as u32;
                let base = old_v as usize * 3;
                positions.push(mesh.positions[base]);
                positions.push(mesh.positions[base + 1]);
                positions.push(mesh.positions[base + 2]);
                assigned
            });
            let new_next_v = *vertex_remap.entry(next_old_v).or_insert_with(|| {
                let assigned = (positions.len() / 3) as u32;
                let base = next_old_v as usize * 3;
                positions.push(mesh.positions[base]);
                positions.push(mesh.positions[base + 1]);
                positions.push(mesh.positions[base + 2]);
                assigned
            });
            corner_vertices.push(new_v);
            source_corners.push(corner);
            if seal_caps {
                let orig_edge = corner_edges[corner] as usize;
                let incident = &edge_faces[orig_edge];
                if incident.len() == 2 && (!face_set.contains(&incident[0]) || !face_set.contains(&incident[1])) {
                    // Cap face walks reversed half-edge so shared edge traverses in opposite directions.
                    cut_half_edges.push((new_next_v, new_v));
                }
            }
        }
        face_offsets.push(corner_vertices.len() as u32);
    }

    let cap_loops = if seal_caps && !cut_half_edges.is_empty() {
        chain_boundary_loops(&cut_half_edges)
    } else {
        Vec::new()
    };

    let cap_count = cap_loops.len();
    for ring in &cap_loops {
        corner_vertices.extend_from_slice(ring);
        face_offsets.push(corner_vertices.len() as u32);
    }

    let mut face_attrs = Vec::new();
    for column in &mesh.attributes.face {
        if column.name == MATERIAL_SLOT_ATTRIBUTE || column.name.starts_with(TAG_PREFIX) {
            let mut indices: Vec<usize> = faces.iter().map(|&face| face as usize).collect();
            let gathered = column.buffer.gather_slots(&indices, column.size);
            let mut extended = gathered;
            if cap_count > 0 {
                let new_len = (faces.len() + cap_count) * column.size;
                extended.resize_zero(new_len);
            }
            indices.clear();
            face_attrs.push(AttributeColumn {
                name: column.name.clone(),
                size: column.size,
                buffer: extended,
            });
        }
    }

    let mut corner_attrs = Vec::new();
    for column in &mesh.attributes.corner {
        if column.size == 0 {
            continue;
        }
        let mut gathered = column.buffer.gather_slots(&source_corners, column.size);
        if corner_vertices.len() > source_corners.len() {
            gathered.resize_zero(corner_vertices.len() * column.size);
        }
        corner_attrs.push(AttributeColumn {
            name: column.name.clone(),
            size: column.size,
            buffer: gathered,
        });
    }

    let out_vertex_count = positions.len() / 3;
    let (edge_vertices, out_corner_edges) = derive_edges(out_vertex_count, &face_offsets, &corner_vertices);
    let built = MeshData {
        positions,
        face_offsets,
        corner_vertices,
        edge_vertices,
        corner_edges: out_corner_edges,
        attributes: MeshAttributes {
            point: Vec::new(),
            edge: Vec::new(),
            face: face_attrs,
            corner: corner_attrs,
        },
    };
    if cap_count > 0 {
        Ok(recalc_normals(&built, false)?.0)
    } else {
        Ok(built)
    }
}

pub fn segment_parts(
    mesh: &MeshData,
    mode: SegmentMode,
    crease_angle_deg: f32,
    min_faces_per_part: u32,
    seal_caps: bool,
) -> Result<Vec<SegmentPart>, String> {
    let face_count = mesh.face_count();
    if face_count == 0 {
        return Ok(Vec::new());
    }
    let crease_deg = crease_angle_deg as f64;
    if !crease_deg.is_finite() || !(0.0..=180.0).contains(&crease_deg) {
        return Err("segment_parts: creaseAngle must be from 0 to 180 degrees.".to_string());
    }
    let vertex_count = mesh.vertex_count();
    let (edge_vertices, corner_edges) = if !mesh.edge_vertices.is_empty() && mesh.corner_edges.len() == mesh.corner_count() {
        (mesh.edge_vertices.clone(), mesh.corner_edges.clone())
    } else {
        derive_edges(vertex_count, &mesh.face_offsets, &mesh.corner_vertices)
    };
    let edge_count = edge_vertices.len() / 2;
    let mut edge_faces: Vec<Vec<usize>> = vec![Vec::with_capacity(2); edge_count];
    let mut normals = Vec::with_capacity(face_count);
    let mut centroids = Vec::with_capacity(face_count);
    for face in 0..face_count {
        let (normal, centroid) = face_normal_and_centroid(mesh, face);
        normals.push(normal);
        centroids.push(centroid);
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        for corner in start..end {
            edge_faces[corner_edges[corner] as usize].push(face);
        }
    }

    let seam_flags = read_edge_flags(mesh, edge_count, EDGE_ATTR_SEAM);
    let sharp_flags = read_edge_flags(mesh, edge_count, EDGE_ATTR_SHARP);
    let material_slots = read_material_slots(mesh);
    let cos_crease = (crease_deg * PI / 180.0).cos();
    let valley_cos = ((crease_deg * 0.65).max(18.0).min(180.0) * PI / 180.0).cos();

    let mut cut_edges = vec![false; edge_count];
    for edge in 0..edge_count {
        let faces = &edge_faces[edge];
        if faces.len() != 2 {
            continue;
        }
        let face_a = faces[0];
        let face_b = faces[1];
        let is_cut = match mode {
            SegmentMode::Loose => false,
            SegmentMode::Material => material_slots
                .as_ref()
                .map_or(false, |slots| slots[face_a] != slots[face_b]),
            SegmentMode::Semantic => {
                let material_diff = material_slots
                    .as_ref()
                    .map_or(false, |slots| slots[face_a] != slots[face_b]);
                let dot = normals[face_a][0] * normals[face_b][0]
                    + normals[face_a][1] * normals[face_b][1]
                    + normals[face_a][2] * normals[face_b][2];
                let sharp_dihedral = dot < cos_crease;
                let concave_valley = if dot < valley_cos {
                    let delta = [
                        centroids[face_b][0] - centroids[face_a][0],
                        centroids[face_b][1] - centroids[face_a][1],
                        centroids[face_b][2] - centroids[face_a][2],
                    ];
                    let delta_len = (delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]).sqrt();
                    let concavity = delta[0] * normals[face_a][0]
                        + delta[1] * normals[face_a][1]
                        + delta[2] * normals[face_a][2];
                    concavity > 1e-6 * delta_len
                } else {
                    false
                };
                seam_flags[edge] || sharp_flags[edge] || material_diff || sharp_dihedral || concave_valley
            }
        };
        cut_edges[edge] = is_cut;
    }

    let mut parents: Vec<usize> = (0..face_count).collect();
    for (edge, faces) in edge_faces.iter().enumerate() {
        if cut_edges[edge] || faces.len() < 2 {
            continue;
        }
        let root_a = find_root(&mut parents, faces[0]);
        for &other_face in faces.iter().skip(1) {
            let root_b = find_root(&mut parents, other_face);
            if root_a != root_b {
                parents[root_b] = root_a;
            }
        }
    }

    // Merge small islands (< min_faces_per_part) into largest adjacent neighbor in Semantic mode.
    if mode == SegmentMode::Semantic && min_faces_per_part > 1 {
        let min_faces = min_faces_per_part as usize;
        loop {
            let mut sizes: HashMap<usize, usize> = HashMap::new();
            for face in 0..face_count {
                let root = find_root(&mut parents, face);
                *sizes.entry(root).or_insert(0) += 1;
            }
            let mut small_roots: Vec<usize> = sizes
                .iter()
                .filter_map(|(&root, &size)| if size < min_faces { Some(root) } else { None })
                .collect();
            if small_roots.is_empty() {
                break;
            }
            small_roots.sort_unstable();

            let mut best_neighbors: HashMap<usize, (usize, usize)> = HashMap::new();
            for faces in &edge_faces {
                if faces.len() != 2 {
                    continue;
                }
                let root_a = find_root(&mut parents, faces[0]);
                let root_b = find_root(&mut parents, faces[1]);
                if root_a == root_b {
                    continue;
                }
                let size_a = sizes[&root_a];
                let size_b = sizes[&root_b];
                if size_a < min_faces {
                    best_neighbors
                        .entry(root_a)
                        .and_modify(|current| {
                            if size_b > current.1 || (size_b == current.1 && root_b < current.0) {
                                *current = (root_b, size_b);
                            }
                        })
                        .or_insert((root_b, size_b));
                }
                if size_b < min_faces {
                    best_neighbors
                        .entry(root_b)
                        .and_modify(|current| {
                            if size_a > current.1 || (size_a == current.1 && root_a < current.0) {
                                *current = (root_a, size_a);
                            }
                        })
                        .or_insert((root_a, size_a));
                }
            }

            let mut merged_any = false;
            for small in small_roots {
                if let Some(&(target, _)) = best_neighbors.get(&small) {
                    let root_small = find_root(&mut parents, small);
                    let root_target = find_root(&mut parents, target);
                    if root_small != root_target {
                        parents[root_small] = root_target;
                        merged_any = true;
                    }
                }
            }
            if !merged_any {
                break;
            }
        }
    }

    let mut groups: HashMap<usize, Vec<u32>> = HashMap::new();
    for face in 0..face_count {
        let root = find_root(&mut parents, face);
        groups.entry(root).or_default().push(face as u32);
    }

    let mut parts_faces: Vec<Vec<u32>> = groups.into_values().collect();
    for list in &mut parts_faces {
        list.sort_unstable();
    }
    parts_faces.sort_by_key(|list| list[0]);

    let mut parts = Vec::with_capacity(parts_faces.len());
    for face_indices in parts_faces {
        let pivot = compute_part_pivot(mesh, &face_indices);
        let sealed_mesh = if seal_caps {
            Some(build_part_mesh(mesh, &face_indices, &edge_faces, &corner_edges, true)?)
        } else {
            None
        };
        parts.push(SegmentPart {
            face_indices,
            pivot,
            sealed_mesh,
        });
    }
    Ok(parts)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bmesh::BMeshArena;

    fn two_boxes_joined() -> MeshData {
        let positions = vec![
            -1.0, 0.0, -0.5,  0.0, 0.0, -0.5,  0.0, 1.0, -0.5, -1.0, 1.0, -0.5,
            -1.0, 0.0,  0.5,  0.0, 0.0,  0.5,  0.0, 1.0,  0.5, -1.0, 1.0,  0.5,
             1.0, 0.0, -0.5,  2.0, 0.0, -0.5,  2.0, 1.0, -0.5,  1.0, 1.0, -0.5,
             1.0, 0.0,  0.5,  2.0, 0.0,  0.5,  2.0, 1.0,  0.5,  1.0, 1.0,  0.5,
        ];
        let face_offsets: Vec<u32> = (0..=12).map(|i| (i * 4) as u32).collect();
        let corner_vertices = vec![
            0, 3, 2, 1,  4, 5, 6, 7,  0, 1, 5, 4,  1, 2, 6, 5,  2, 3, 7, 6,  3, 0, 4, 7,
            8, 11, 10, 9, 12, 13, 14, 15, 8, 9, 13, 12, 9, 10, 14, 13, 10, 11, 15, 14, 11, 8, 12, 15,
        ];
        let (edge_vertices, corner_edges) = derive_edges(16, &face_offsets, &corner_vertices);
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
    fn segments_loose_material_and_semantic_with_caps() {
        let loose_mesh = two_boxes_joined();
        let loose = segment_parts(&loose_mesh, SegmentMode::Loose, 35.0, 4, false).expect("loose");
        assert_eq!(loose.len(), 2);

        let mut cube_mat = two_boxes_joined();
        cube_mat.face_offsets.truncate(7);
        cube_mat.corner_vertices.truncate(24);
        cube_mat.positions.truncate(24);
        let (edge_vertices, corner_edges) = derive_edges(8, &cube_mat.face_offsets, &cube_mat.corner_vertices);
        cube_mat.edge_vertices = edge_vertices;
        cube_mat.corner_edges = corner_edges;
        cube_mat.attributes.face.push(AttributeColumn {
            name: MATERIAL_SLOT_ATTRIBUTE.to_string(),
            size: 1,
            buffer: AttributeBuffer::Uint8(vec![0, 1, 0, 0, 0, 0]),
        });
        let by_mat = segment_parts(&cube_mat, SegmentMode::Material, 35.0, 1, true).expect("material");
        assert_eq!(by_mat.len(), 2);
        for part in &by_mat {
            let sealed = part.sealed_mesh.as_ref().expect("sealed");
            let report = BMeshArena::from_mesh_data(sealed).expect("arena").validate_topology();
            assert!(report.ok);
            assert_eq!(report.boundary_edges, 0);
            assert_eq!(report.non_manifold_edges, 0);
        }
    }
}
