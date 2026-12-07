use std::collections::HashSet;

use crate::bmesh::{derive_edges, AttributeColumn, MeshAttributes, MeshData};

fn spatial_hash(cell_x: i64, cell_y: i64, cell_z: i64, mask: usize) -> usize {
    let hx = cell_x.wrapping_mul(73_856_093);
    let hy = cell_y.wrapping_mul(19_349_663);
    let hz = cell_z.wrapping_mul(83_492_791);
    ((hx ^ hy ^ hz) as usize) & mask
}

pub fn weld_vertices(positions: &[f32], tolerance: f32) -> Result<(Vec<u32>, Vec<usize>), String> {
    if !tolerance.is_finite() || tolerance < 0.0 {
        return Err("weldVertices tolerance must be a finite non-negative number.".to_string());
    }
    let count = positions.len() / 3;
    let mut weld_map = vec![0_u32; count];
    let mut representatives: Vec<usize> = Vec::new();
    let mut table_size = 1usize;
    while table_size < count * 2 {
        table_size *= 2;
    }
    let mask = table_size - 1;
    let mut bucket_head = vec![-1_i32; table_size];
    let mut bucket_next = vec![-1_i32; count];
    let cell_size = if tolerance > 0.0 { tolerance as f64 } else { 1.0_f64 };
    let squared_tolerance = (tolerance as f64) * (tolerance as f64);
    let search_radius: i64 = if tolerance > 0.0 { 1 } else { 0 };

    for vertex in 0..count {
        let x = positions[vertex * 3] as f64;
        let y = positions[vertex * 3 + 1] as f64;
        let z = positions[vertex * 3 + 2] as f64;
        let cell_x = (x / cell_size).floor() as i64;
        let cell_y = (y / cell_size).floor() as i64;
        let cell_z = (z / cell_size).floor() as i64;
        let mut matched: Option<usize> = None;

        'outer: for offset_x in -search_radius..=search_radius {
            for offset_y in -search_radius..=search_radius {
                for offset_z in -search_radius..=search_radius {
                    let mut candidate = bucket_head[spatial_hash(
                        cell_x + offset_x,
                        cell_y + offset_y,
                        cell_z + offset_z,
                        mask,
                    )];
                    while candidate != -1 {
                        let source = representatives[candidate as usize];
                        let delta_x = positions[source * 3] as f64 - x;
                        let delta_y = positions[source * 3 + 1] as f64 - y;
                        let delta_z = positions[source * 3 + 2] as f64 - z;
                        if delta_x * delta_x + delta_y * delta_y + delta_z * delta_z <= squared_tolerance {
                            matched = Some(candidate as usize);
                            break 'outer;
                        }
                        candidate = bucket_next[candidate as usize];
                    }
                }
            }
        }

        let assigned = match matched {
            Some(found) => found,
            None => {
                let slot = representatives.len();
                representatives.push(vertex);
                let bucket = spatial_hash(cell_x, cell_y, cell_z, mask);
                bucket_next[slot] = bucket_head[bucket];
                bucket_head[bucket] = slot as i32;
                slot
            }
        };
        weld_map[vertex] = assigned as u32;
    }

    Ok((weld_map, representatives))
}

pub fn merge_by_distance(mesh: &MeshData, distance: f32) -> Result<(MeshData, usize, usize), String> {
    let (weld_map, representatives) = weld_vertices(&mesh.positions, distance)?;
    let (edge_vertices_in, corner_edges_in) = if !mesh.edge_vertices.is_empty()
        && mesh.corner_edges.len() == mesh.corner_count()
    {
        (mesh.edge_vertices.clone(), mesh.corner_edges.clone())
    } else {
        derive_edges(mesh.vertex_count(), &mesh.face_offsets, &mesh.corner_vertices)
    };
    let _ = edge_vertices_in;

    let mut kept_corners = Vec::new();
    let mut kept_faces = Vec::new();
    let mut face_offsets = vec![0_u32];
    let mut corners = Vec::new();
    let mut unique = HashSet::new();

    for face in 0..mesh.face_count() {
        corners.clear();
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        for corner in start..end {
            let vertex = weld_map[mesh.corner_vertices[corner] as usize];
            if let Some(&last) = corners.last() {
                if weld_map[mesh.corner_vertices[last] as usize] == vertex {
                    continue;
                }
            }
            corners.push(corner);
        }
        while corners.len() > 1
            && weld_map[mesh.corner_vertices[corners[0]] as usize]
                == weld_map[mesh.corner_vertices[*corners.last().unwrap()] as usize]
        {
            corners.pop();
        }
        unique.clear();
        for &corner in &corners {
            unique.insert(weld_map[mesh.corner_vertices[corner] as usize]);
        }
        if corners.len() < 3 || unique.len() != corners.len() {
            continue;
        }
        kept_corners.extend_from_slice(&corners);
        kept_faces.push(face);
        face_offsets.push(kept_corners.len() as u32);
    }

    if kept_faces.is_empty() {
        return Err("merge_by_distance removed every face. Use a smaller distance.".to_string());
    }

    let mut used_welded = vec![-1_i32; representatives.len()];
    let mut kept_vertices = Vec::new();
    for &corner in &kept_corners {
        let welded = weld_map[mesh.corner_vertices[corner] as usize] as usize;
        if used_welded[welded] == -1 {
            used_welded[welded] = kept_vertices.len() as i32;
            kept_vertices.push(representatives[welded]);
        }
    }

    let mut positions = Vec::with_capacity(kept_vertices.len() * 3);
    for &vertex in &kept_vertices {
        positions.extend_from_slice(&mesh.positions[vertex * 3..vertex * 3 + 3]);
    }
    let corner_vertices: Vec<u32> = kept_corners
        .iter()
        .map(|&corner| used_welded[weld_map[mesh.corner_vertices[corner] as usize] as usize] as u32)
        .collect();
    let (edge_vertices, corner_edges) = derive_edges(kept_vertices.len(), &face_offsets, &corner_vertices);
    let new_edge_count = edge_vertices.len() / 2;
    let mut edge_sources = vec![0_usize; new_edge_count];
    for (corner, &edge) in corner_edges.iter().enumerate() {
        edge_sources[edge as usize] = corner_edges_in[kept_corners[corner]] as usize;
    }

    let gather_columns = |columns: &[AttributeColumn], sources: &[usize]| -> Vec<AttributeColumn> {
        columns
            .iter()
            .map(|column| AttributeColumn {
                name: column.name.clone(),
                size: column.size,
                buffer: column.buffer.gather_slots(sources, column.size),
            })
            .collect()
    };

    let attributes = MeshAttributes {
        point: gather_columns(&mesh.attributes.point, &kept_vertices),
        edge: gather_columns(&mesh.attributes.edge, &edge_sources),
        face: gather_columns(&mesh.attributes.face, &kept_faces),
        corner: gather_columns(&mesh.attributes.corner, &kept_corners),
    };

    let removed_vertices = mesh.vertex_count() - kept_vertices.len();
    let removed_faces = mesh.face_count() - kept_faces.len();
    Ok((
        MeshData {
            positions,
            face_offsets,
            corner_vertices,
            edge_vertices,
            corner_edges,
            attributes,
        },
        removed_vertices,
        removed_faces,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bmesh::MeshAttributes;

    #[test]
    fn merges_coincident_cube_vertices() {
        let positions = vec![
            0.0, 0.0, 0.0,
            1.0, 0.0, 0.0,
            1.0, 1.0, 0.0,
            0.0, 1.0, 0.0,
            0.0001, 0.0, 0.0,
            1.0, 0.0, 1.0,
            1.0, 1.0, 1.0,
            0.0, 1.0, 1.0,
        ];
        let face_offsets = vec![0, 4, 8];
        let corner_vertices = vec![0, 1, 2, 3, 4, 5, 6, 7];
        let (edge_vertices, corner_edges) = derive_edges(8, &face_offsets, &corner_vertices);
        let mesh = MeshData {
            positions,
            face_offsets,
            corner_vertices,
            edge_vertices,
            corner_edges,
            attributes: MeshAttributes::default(),
        };
        let (merged, removed_vertices, removed_faces) = merge_by_distance(&mesh, 0.001).expect("merge");
        assert_eq!(removed_vertices, 1);
        assert_eq!(removed_faces, 0);
        assert_eq!(merged.vertex_count(), 7);
    }
}
