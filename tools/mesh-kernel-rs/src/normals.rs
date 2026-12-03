use std::collections::VecDeque;

use crate::bmesh::{derive_edges, MeshAttributes, MeshData};

fn triangle_signed_volume(positions: &[f32], vertex_a: usize, vertex_b: usize, vertex_c: usize) -> f64 {
    let ax = positions[vertex_a * 3] as f64;
    let ay = positions[vertex_a * 3 + 1] as f64;
    let az = positions[vertex_a * 3 + 2] as f64;
    let bx = positions[vertex_b * 3] as f64;
    let by = positions[vertex_b * 3 + 1] as f64;
    let bz = positions[vertex_b * 3 + 2] as f64;
    let cx = positions[vertex_c * 3] as f64;
    let cy = positions[vertex_c * 3 + 1] as f64;
    let cz = positions[vertex_c * 3 + 2] as f64;
    let cross_x = by * cz - bz * cy;
    let cross_y = bz * cx - bx * cz;
    let cross_z = bx * cy - by * cx;
    (ax * cross_x + ay * cross_y + az * cross_z) / 6.0
}

fn oriented_face_signed_volume(positions: &[f32], corners: &[u32], flipped: bool) -> f64 {
    if corners.len() < 3 {
        return 0.0;
    }
    let anchor = corners[0] as usize;
    let mut sum = 0.0_f64;
    for index in 1..(corners.len() - 1) {
        let second = corners[index] as usize;
        let third = corners[index + 1] as usize;
        sum += if flipped {
            triangle_signed_volume(positions, anchor, third, second)
        } else {
            triangle_signed_volume(positions, anchor, second, third)
        };
    }
    sum
}

/// Recalculates consistent outward (or inward) face winding per connected shell.
pub fn recalc_normals(mesh: &MeshData, inside: bool) -> Result<(MeshData, usize), String> {
    let face_count = mesh.face_count();
    let corner_count = mesh.corner_count();
    let (edge_vertices, corner_edges) = if !mesh.edge_vertices.is_empty() && mesh.corner_edges.len() == corner_count {
        (mesh.edge_vertices.clone(), mesh.corner_edges.clone())
    } else {
        derive_edges(mesh.vertex_count(), &mesh.face_offsets, &mesh.corner_vertices)
    };
    let edge_count = edge_vertices.len() / 2;

    // For each edge: record (face, forward_in_edge_order) entries.
    let mut edge_links: Vec<Vec<(usize, bool)>> = vec![Vec::with_capacity(2); edge_count];
    for face in 0..face_count {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        for corner in start..end {
            let edge = corner_edges[corner] as usize;
            let vertex = mesh.corner_vertices[corner];
            let next_vertex = if corner + 1 == end {
                mesh.corner_vertices[start]
            } else {
                mesh.corner_vertices[corner + 1]
            };
            let forward = vertex == edge_vertices[edge * 2] && next_vertex == edge_vertices[edge * 2 + 1];
            edge_links[edge].push((face, forward));
        }
    }

    let mut visited = vec![false; face_count];
    let mut flip = vec![false; face_count];
    let mut queue = VecDeque::new();

    for seed in 0..face_count {
        if visited[seed] {
            continue;
        }
        visited[seed] = true;
        flip[seed] = false;
        queue.push_back(seed);
        let mut component = Vec::new();

        while let Some(face) = queue.pop_front() {
            component.push(face);
            let start = mesh.face_offsets[face] as usize;
            let end = mesh.face_offsets[face + 1] as usize;
            for corner in start..end {
                let edge = corner_edges[corner] as usize;
                let links = &edge_links[edge];
                if links.len() != 2 {
                    continue;
                }
                let (self_dir, other_face, other_dir) = if links[0].0 == face {
                    (links[0].1, links[1].0, links[1].1)
                } else {
                    (links[1].1, links[0].0, links[0].1)
                };
                if visited[other_face] {
                    continue;
                }
                // Manifold faces sharing an edge should traverse that edge in opposite directions once oriented.
                let effective_self = self_dir ^ flip[face];
                let needs_opposite_other = other_dir == effective_self;
                flip[other_face] = needs_opposite_other;
                visited[other_face] = true;
                queue.push_back(other_face);
            }
        }

        let mut signed_volume = 0.0_f64;
        for &face in &component {
            let start = mesh.face_offsets[face] as usize;
            let end = mesh.face_offsets[face + 1] as usize;
            signed_volume += oriented_face_signed_volume(
                &mesh.positions,
                &mesh.corner_vertices[start..end],
                flip[face],
            );
        }
        let wrong_sign = if inside { signed_volume > 0.0 } else { signed_volume < 0.0 };
        if wrong_sign {
            for &face in &component {
                flip[face] = !flip[face];
            }
        }
    }

    let flipped_count = flip.iter().filter(|&&flag| flag).count();
    if flipped_count == 0 {
        return Ok((mesh.clone(), 0));
    }

    let mut new_corner_vertices = mesh.corner_vertices.clone();
    let mut new_corner_edges = corner_edges.clone();
    let mut corner_sources: Vec<usize> = (0..corner_count).collect();
    for face in 0..face_count {
        if !flip[face] {
            continue;
        }
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        let length = end - start;
        for offset in 0..length {
            let source_corner = start + (length - 1 - offset);
            new_corner_vertices[start + offset] = mesh.corner_vertices[source_corner];
            corner_sources[start + offset] = source_corner;
            let edge_source = if source_corner == start {
                end - 1
            } else {
                source_corner - 1
            };
            new_corner_edges[start + offset] = corner_edges[edge_source];
        }
    }

    let mut new_corner_attributes = Vec::with_capacity(mesh.attributes.corner.len());
    for column in &mesh.attributes.corner {
        new_corner_attributes.push(crate::bmesh::AttributeColumn {
            name: column.name.clone(),
            size: column.size,
            buffer: column.buffer.gather_slots(&corner_sources, column.size),
        });
    }

    let attributes = MeshAttributes {
        point: mesh.attributes.point.clone(),
        edge: mesh.attributes.edge.clone(),
        face: mesh.attributes.face.clone(),
        corner: new_corner_attributes,
    };
    Ok((
        MeshData {
            positions: mesh.positions.clone(),
            face_offsets: mesh.face_offsets.clone(),
            corner_vertices: new_corner_vertices,
            edge_vertices,
            corner_edges: new_corner_edges,
            attributes,
        },
        flipped_count,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bmesh::MeshAttributes;

    #[test]
    fn fixes_inverted_and_mixed_cube_normals() {
        let positions = vec![
            0.0, 0.0, 0.0,
            1.0, 0.0, 0.0,
            1.0, 1.0, 0.0,
            0.0, 1.0, 0.0,
            0.0, 0.0, 1.0,
            1.0, 0.0, 1.0,
            1.0, 1.0, 1.0,
            0.0, 1.0, 1.0,
        ];
        let face_offsets = vec![0, 4, 8, 12, 16, 20, 24];
        // Inverted first two faces, normal remaining four faces -> total mixed & partially inverted.
        let corner_vertices = vec![
            0, 1, 2, 3,
            4, 7, 6, 5,
            0, 4, 5, 1,
            1, 5, 6, 2,
            2, 6, 7, 3,
            3, 7, 4, 0,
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
        let (fixed, flipped) = recalc_normals(&mesh, false).expect("recalc");
        assert!(flipped > 0);
        let report = crate::bmesh::BMeshArena::from_mesh_data(&fixed).expect("arena").validate_topology();
        assert!(report.ok);
        assert_eq!(report.inverted_winding_edges, 0);
    }
}
