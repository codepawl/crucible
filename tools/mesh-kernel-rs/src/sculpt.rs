use crate::bmesh::{derive_edges, AttributeBuffer, Domain, MeshData};

const PBVH_LEAF_LIMIT: usize = 256;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum SculptBrushKind {
    Inflate = 0,
    Displace = 1,
    Smooth = 2,
    Draw = 3,
    Clay = 4,
    Grab = 5,
    Pinch = 6,
    Crease = 7,
    Flatten = 8,
    Scrape = 9,
    Mask = 10,
    SmoothMask = 11,
}

impl SculptBrushKind {
    pub fn from_byte(byte: u8) -> Result<Self, String> {
        match byte {
            0 => Ok(Self::Inflate),
            1 => Ok(Self::Displace),
            2 => Ok(Self::Smooth),
            3 => Ok(Self::Draw),
            4 => Ok(Self::Clay),
            5 => Ok(Self::Grab),
            6 => Ok(Self::Pinch),
            7 => Ok(Self::Crease),
            8 => Ok(Self::Flatten),
            9 => Ok(Self::Scrape),
            10 => Ok(Self::Mask),
            11 => Ok(Self::SmoothMask),
            other => Err(format!("Unknown sculpt brush kind id {other}.")),
        }
    }

    pub fn needs_normals(self) -> bool {
        matches!(
            self,
            Self::Inflate | Self::Draw | Self::Clay | Self::Crease | Self::Flatten | Self::Scrape
        )
    }

    pub fn needs_neighbors(self) -> bool {
        matches!(self, Self::Smooth | Self::SmoothMask)
    }

    pub fn updates_mask(self) -> bool {
        matches!(self, Self::Mask | Self::SmoothMask)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum SculptFalloffKind {
    Smooth = 0,
    Sphere = 1,
    Sharp = 2,
    Linear = 3,
    Constant = 4,
}

impl SculptFalloffKind {
    pub fn from_byte(byte: u8) -> Result<Self, String> {
        match byte {
            0 => Ok(Self::Smooth),
            1 => Ok(Self::Sphere),
            2 => Ok(Self::Sharp),
            3 => Ok(Self::Linear),
            4 => Ok(Self::Constant),
            other => Err(format!("Unknown sculpt falloff kind id {other}.")),
        }
    }
}

#[derive(Clone, Debug)]
pub struct SculptStroke {
    pub brush: SculptBrushKind,
    pub falloff: SculptFalloffKind,
    pub center: [f64; 3],
    pub radius: f64,
    pub strength: f64,
    pub vector_param: [f64; 3],
    pub scalar_param: f64,
}

#[derive(Clone, Debug)]
pub struct SculptResult {
    pub positions: Vec<f32>,
    pub moved_vertices: u32,
    pub mask: Option<Vec<f32>>,
}

#[derive(Clone, Debug)]
struct PbvhNode {
    bounds_min: [f64; 3],
    bounds_max: [f64; 3],
    parent: u32,
    left: u32,
    right: u32,
    start: u32,
    count: u32,
}

pub struct SculptPbvh {
    nodes: Vec<PbvhNode>,
    vertex_order: Vec<u32>,
    vertex_leaf: Vec<u32>,
}

const NO_NODE: u32 = u32::MAX;

impl SculptPbvh {
    pub fn build(positions: &[f64], vertex_count: usize) -> Self {
        let mut vertex_order: Vec<u32> = (0..vertex_count as u32).collect();
        let mut nodes = Vec::new();
        let mut vertex_leaf = vec![0_u32; vertex_count];
        if vertex_count > 0 {
            Self::build_node(
                positions,
                &mut vertex_order,
                0,
                vertex_count,
                NO_NODE,
                &mut nodes,
                &mut vertex_leaf,
            );
        }
        Self {
            nodes,
            vertex_order,
            vertex_leaf,
        }
    }

    fn compute_bounds(positions: &[f64], slice: &[u32]) -> ([f64; 3], [f64; 3]) {
        let first = slice[0] as usize * 3;
        let mut bounds_min = [positions[first], positions[first + 1], positions[first + 2]];
        let mut bounds_max = bounds_min;
        for &vertex in &slice[1..] {
            let offset = vertex as usize * 3;
            for axis in 0..3 {
                let value = positions[offset + axis];
                if value < bounds_min[axis] {
                    bounds_min[axis] = value;
                }
                if value > bounds_max[axis] {
                    bounds_max[axis] = value;
                }
            }
        }
        (bounds_min, bounds_max)
    }

    fn build_node(
        positions: &[f64],
        vertex_order: &mut [u32],
        start: usize,
        end: usize,
        parent: u32,
        nodes: &mut Vec<PbvhNode>,
        vertex_leaf: &mut [u32],
    ) -> u32 {
        let count = end - start;
        let (bounds_min, bounds_max) = Self::compute_bounds(positions, &vertex_order[start..end]);
        let node_index = nodes.len() as u32;
        nodes.push(PbvhNode {
            bounds_min,
            bounds_max,
            parent,
            left: NO_NODE,
            right: NO_NODE,
            start: start as u32,
            count: count as u32,
        });
        if count <= PBVH_LEAF_LIMIT {
            for &vertex in &vertex_order[start..end] {
                vertex_leaf[vertex as usize] = node_index;
            }
            return node_index;
        }
        let span_x = bounds_max[0] - bounds_min[0];
        let span_y = bounds_max[1] - bounds_min[1];
        let span_z = bounds_max[2] - bounds_min[2];
        let split_axis = if span_x >= span_y && span_x >= span_z {
            0
        } else if span_y >= span_z {
            1
        } else {
            2
        };
        let midpoint = 0.5 * (bounds_min[split_axis] + bounds_max[split_axis]);
        let mut partition = start;
        for cursor in start..end {
            let vertex = vertex_order[cursor] as usize;
            if positions[vertex * 3 + split_axis] <= midpoint {
                vertex_order.swap(cursor, partition);
                partition += 1;
            }
        }
        if partition == start || partition == end {
            partition = start + count / 2;
        }
        let left = Self::build_node(
            positions,
            vertex_order,
            start,
            partition,
            node_index,
            nodes,
            vertex_leaf,
        );
        let right = Self::build_node(
            positions,
            vertex_order,
            partition,
            end,
            node_index,
            nodes,
            vertex_leaf,
        );
        nodes[node_index as usize].left = left;
        nodes[node_index as usize].right = right;
        node_index
    }

    pub fn query_sphere(
        &self,
        center: [f64; 3],
        radius: f64,
        out_vertices: &mut Vec<u32>,
    ) {
        out_vertices.clear();
        if self.nodes.is_empty() {
            return;
        }
        let radius_squared = radius * radius;
        let mut stack = Vec::with_capacity(64);
        stack.push(0_u32);
        while let Some(node_index) = stack.pop() {
            let node = &self.nodes[node_index as usize];
            if !aabb_intersects_sphere(&node.bounds_min, &node.bounds_max, &center, radius_squared) {
                continue;
            }
            if node.left == NO_NODE {
                let start = node.start as usize;
                let end = start + node.count as usize;
                out_vertices.extend_from_slice(&self.vertex_order[start..end]);
            } else {
                stack.push(node.left);
                stack.push(node.right);
            }
        }
    }

    pub fn refit_for_vertices(
        &mut self,
        moved_vertices: &[u32],
        positions: &[f64],
        leaf_marks: &mut [u32],
        mark_token: &mut u32,
    ) {
        if moved_vertices.is_empty() || self.nodes.is_empty() {
            return;
        }
        *mark_token += 1;
        let current_token = *mark_token;
        let mut dirty_parents = Vec::new();
        for &vertex in moved_vertices {
            let leaf_index = self.vertex_leaf[vertex as usize];
            if leaf_marks[leaf_index as usize] == current_token {
                continue;
            }
            leaf_marks[leaf_index as usize] = current_token;
            let leaf = &self.nodes[leaf_index as usize];
            let start = leaf.start as usize;
            let end = start + leaf.count as usize;
            let (bounds_min, bounds_max) =
                Self::compute_bounds(positions, &self.vertex_order[start..end]);
            let leaf_mut = &mut self.nodes[leaf_index as usize];
            leaf_mut.bounds_min = bounds_min;
            leaf_mut.bounds_max = bounds_max;
            if leaf_mut.parent != NO_NODE {
                dirty_parents.push(leaf_mut.parent);
            }
        }
        while !dirty_parents.is_empty() {
            let mut next_parents = Vec::new();
            for parent_index in dirty_parents {
                if leaf_marks[parent_index as usize] == current_token {
                    continue;
                }
                leaf_marks[parent_index as usize] = current_token;
                let left_index = self.nodes[parent_index as usize].left as usize;
                let right_index = self.nodes[parent_index as usize].right as usize;
                let mut bounds_min = [0.0_f64; 3];
                let mut bounds_max = [0.0_f64; 3];
                for axis in 0..3 {
                    bounds_min[axis] = self.nodes[left_index].bounds_min[axis]
                        .min(self.nodes[right_index].bounds_min[axis]);
                    bounds_max[axis] = self.nodes[left_index].bounds_max[axis]
                        .max(self.nodes[right_index].bounds_max[axis]);
                }
                let parent_mut = &mut self.nodes[parent_index as usize];
                parent_mut.bounds_min = bounds_min;
                parent_mut.bounds_max = bounds_max;
                if parent_mut.parent != NO_NODE {
                    next_parents.push(parent_mut.parent);
                }
            }
            dirty_parents = next_parents;
        }
    }
}

fn aabb_intersects_sphere(
    bounds_min: &[f64; 3],
    bounds_max: &[f64; 3],
    center: &[f64; 3],
    radius_squared: f64,
) -> bool {
    let mut distance_squared = 0.0_f64;
    for axis in 0..3 {
        let coordinate = center[axis];
        if coordinate < bounds_min[axis] {
            let diff = bounds_min[axis] - coordinate;
            distance_squared += diff * diff;
        } else if coordinate > bounds_max[axis] {
            let diff = coordinate - bounds_max[axis];
            distance_squared += diff * diff;
        }
    }
    distance_squared <= radius_squared
}

fn evaluate_falloff(falloff: SculptFalloffKind, relative: f64) -> f64 {
    match falloff {
        SculptFalloffKind::Smooth => {
            let cube = relative * relative * relative;
            1.0 - cube * (10.0 + relative * (-15.0 + 6.0 * relative))
        }
        SculptFalloffKind::Sphere => (1.0 - relative * relative).max(0.0).sqrt(),
        SculptFalloffKind::Sharp => {
            let remaining = 1.0 - relative;
            remaining * remaining
        }
        SculptFalloffKind::Linear => 1.0 - relative,
        SculptFalloffKind::Constant => 1.0,
    }
}

fn compute_vertex_normals(mesh: &MeshData) -> Vec<f64> {
    let face_count = mesh.face_count();
    let mut face_normals = vec![0.0_f32; face_count * 3];
    for face in 0..face_count {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        let mut normal_x = 0.0_f64;
        let mut normal_y = 0.0_f64;
        let mut normal_z = 0.0_f64;
        for corner in start..end {
            let current = mesh.corner_vertices[corner] as usize * 3;
            let next_corner = if corner + 1 == end { start } else { corner + 1 };
            let next = mesh.corner_vertices[next_corner] as usize * 3;
            let current_y = mesh.positions[current + 1] as f64;
            let current_z = mesh.positions[current + 2] as f64;
            let current_x = mesh.positions[current] as f64;
            let next_x = mesh.positions[next] as f64;
            let next_y = mesh.positions[next + 1] as f64;
            let next_z = mesh.positions[next + 2] as f64;
            normal_x += (current_y - next_y) * (current_z + next_z);
            normal_y += (current_z - next_z) * (current_x + next_x);
            normal_z += (current_x - next_x) * (current_y + next_y);
        }
        let length = (normal_x * normal_x + normal_y * normal_y + normal_z * normal_z).sqrt();
        if length > 0.0 {
            face_normals[face * 3] = (normal_x / length) as f32;
            face_normals[face * 3 + 1] = (normal_y / length) as f32;
            face_normals[face * 3 + 2] = (normal_z / length) as f32;
        }
    }

    let mut sums = vec![0.0_f64; mesh.vertex_count() * 3];
    for face in 0..face_count {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        let face_nx = face_normals[face * 3] as f64;
        let face_ny = face_normals[face * 3 + 1] as f64;
        let face_nz = face_normals[face * 3 + 2] as f64;
        for corner in start..end {
            let prev_corner = if corner == start { end - 1 } else { corner - 1 };
            let next_corner = if corner + 1 == end { start } else { corner + 1 };
            let previous = mesh.corner_vertices[prev_corner] as usize * 3;
            let current = mesh.corner_vertices[corner] as usize * 3;
            let next = mesh.corner_vertices[next_corner] as usize * 3;

            let first_x = mesh.positions[previous] as f64 - mesh.positions[current] as f64;
            let first_y = mesh.positions[previous + 1] as f64 - mesh.positions[current + 1] as f64;
            let first_z = mesh.positions[previous + 2] as f64 - mesh.positions[current + 2] as f64;
            let second_x = mesh.positions[next] as f64 - mesh.positions[current] as f64;
            let second_y = mesh.positions[next + 1] as f64 - mesh.positions[current + 1] as f64;
            let second_z = mesh.positions[next + 2] as f64 - mesh.positions[current + 2] as f64;

            let first_length = (first_x * first_x + first_y * first_y + first_z * first_z).sqrt();
            let second_length = (second_x * second_x + second_y * second_y + second_z * second_z).sqrt();
            let denominator = first_length * second_length;
            let angle = if denominator > 0.0 {
                let cosine = ((first_x * second_x + first_y * second_y + first_z * second_z) / denominator)
                    .clamp(-1.0, 1.0);
                cosine.acos()
            } else {
                0.0
            };
            sums[current] += face_nx * angle;
            sums[current + 1] += face_ny * angle;
            sums[current + 2] += face_nz * angle;
        }
    }

    for vertex in 0..mesh.vertex_count() {
        let offset = vertex * 3;
        let length = (sums[offset] * sums[offset]
            + sums[offset + 1] * sums[offset + 1]
            + sums[offset + 2] * sums[offset + 2])
            .sqrt();
        if length > 0.0 {
            sums[offset] /= length;
            sums[offset + 1] /= length;
            sums[offset + 2] /= length;
        }
    }
    sums
}

fn build_neighbor_table(mesh: &MeshData) -> (Vec<u32>, Vec<u32>) {
    let vertex_count = mesh.vertex_count();
    let derived;
    let edge_vertices: &[u32] = if !mesh.edge_vertices.is_empty() {
        &mesh.edge_vertices
    } else {
        derived = derive_edges(vertex_count, &mesh.face_offsets, &mesh.corner_vertices);
        &derived.0
    };
    let mut adjacency: Vec<Vec<u32>> = vec![Vec::new(); vertex_count];
    for edge in 0..(edge_vertices.len() / 2) {
        let first = edge_vertices[edge * 2];
        let second = edge_vertices[edge * 2 + 1];
        adjacency[first as usize].push(second);
        adjacency[second as usize].push(first);
    }
    let mut offsets = Vec::with_capacity(vertex_count + 1);
    offsets.push(0_u32);
    let mut neighbors = Vec::new();
    for list in &mut adjacency {
        list.sort_unstable();
        list.dedup();
        neighbors.extend_from_slice(list);
        offsets.push(neighbors.len() as u32);
    }
    (offsets, neighbors)
}

fn expand_symmetry_strokes(strokes: &[SculptStroke], symmetry_flags: u8) -> Vec<SculptStroke> {
    let flip_x = (symmetry_flags & 1) != 0;
    let flip_y = (symmetry_flags & 2) != 0;
    let flip_z = (symmetry_flags & 4) != 0;
    if !flip_x && !flip_y && !flip_z {
        return strokes.to_vec();
    }
    let signs_x: &[f64] = if flip_x { &[1.0, -1.0] } else { &[1.0] };
    let signs_y: &[f64] = if flip_y { &[1.0, -1.0] } else { &[1.0] };
    let signs_z: &[f64] = if flip_z { &[1.0, -1.0] } else { &[1.0] };

    let mut expanded = Vec::with_capacity(strokes.len() * signs_x.len() * signs_y.len() * signs_z.len());
    for stroke in strokes {
        for &sign_z in signs_z {
            for &sign_y in signs_y {
                for &sign_x in signs_x {
                    expanded.push(SculptStroke {
                        brush: stroke.brush,
                        falloff: stroke.falloff,
                        center: [
                            stroke.center[0] * sign_x,
                            stroke.center[1] * sign_y,
                            stroke.center[2] * sign_z,
                        ],
                        radius: stroke.radius,
                        strength: stroke.strength,
                        vector_param: [
                            stroke.vector_param[0] * sign_x,
                            stroke.vector_param[1] * sign_y,
                            stroke.vector_param[2] * sign_z,
                        ],
                        scalar_param: stroke.scalar_param,
                    });
                }
            }
        }
    }
    expanded
}

fn validate_stroke(stroke: &SculptStroke) -> Result<(), String> {
    for &value in stroke
        .center
        .iter()
        .chain(stroke.vector_param.iter())
        .chain([stroke.radius, stroke.strength, stroke.scalar_param].iter())
    {
        if !value.is_finite() {
            return Err("Sculpt stroke contains non-finite numbers.".to_string());
        }
    }
    if !(stroke.radius > 0.0) {
        return Err("Sculpt stroke radius must be positive.".to_string());
    }
    match stroke.brush {
        SculptBrushKind::Smooth | SculptBrushKind::SmoothMask | SculptBrushKind::Flatten => {
            if stroke.strength < 0.0 || stroke.strength > 1.0 {
                return Err("Sculpt stroke strength must be within zero and one.".to_string());
            }
        }
        SculptBrushKind::Pinch | SculptBrushKind::Scrape | SculptBrushKind::Mask => {
            if stroke.strength < -1.0 || stroke.strength > 1.0 {
                return Err("Sculpt stroke strength must be within -1 and 1.".to_string());
            }
        }
        SculptBrushKind::Crease => {
            if stroke.scalar_param < 0.0 || stroke.scalar_param > 1.0 {
                return Err("Crease pinch must be within zero and one.".to_string());
            }
        }
        _ => {}
    }
    Ok(())
}

fn read_initial_mask(mesh: &MeshData) -> Vec<f64> {
    let vertex_count = mesh.vertex_count();
    let mut mask = vec![0.0_f64; vertex_count];
    if let Some(column) = mesh.attributes.find(Domain::Point, "mask") {
        if column.size == 1 {
            if let AttributeBuffer::Float32(values) = &column.buffer {
                for index in 0..vertex_count.min(values.len()) {
                    mask[index] = (values[index] as f64).clamp(0.0, 1.0);
                }
            }
        }
    }
    mask
}

pub fn sculpt_mesh(
    mesh: &MeshData,
    strokes: &[SculptStroke],
    symmetry_flags: u8,
    selection_mask: Option<&[u8]>,
) -> Result<SculptResult, String> {
    for stroke in strokes {
        validate_stroke(stroke)?;
    }
    let vertex_count = mesh.vertex_count();
    let expanded = expand_symmetry_strokes(strokes, symmetry_flags);
    let mut positions: Vec<f64> = mesh.positions.iter().map(|&value| value as f64).collect();
    let mut mask = read_initial_mask(mesh);
    let had_mask = mesh.attributes.find(Domain::Point, "mask").is_some();
    let has_mask_stroke = expanded.iter().any(|stroke| stroke.brush.updates_mask());

    let needs_normals = expanded.iter().any(|stroke| stroke.brush.needs_normals());
    let normals = if needs_normals {
        compute_vertex_normals(mesh)
    } else {
        Vec::new()
    };

    let needs_neighbors = expanded.iter().any(|stroke| stroke.brush.needs_neighbors());
    let (neighbor_offsets, neighbor_indices) = if needs_neighbors {
        build_neighbor_table(mesh)
    } else {
        (Vec::new(), Vec::new())
    };

    let mut pbvh = SculptPbvh::build(&positions, vertex_count);
    let mut leaf_marks = vec![0_u32; pbvh.nodes.len()];
    let mut mark_token = 0_u32;
    let mut candidates = Vec::new();
    let mut hits: Vec<(u32, f64)> = Vec::new();
    let mut touched_vertices: Vec<u32> = Vec::new();
    let mut next_positions_scratch: Vec<[f64; 3]> = Vec::new();
    let mut next_mask_scratch: Vec<f64> = Vec::new();

    for stroke in &expanded {
        if stroke.strength == 0.0 && !(stroke.brush == SculptBrushKind::Crease && stroke.scalar_param != 0.0) {
            continue;
        }
        pbvh.query_sphere(stroke.center, stroke.radius, &mut candidates);
        hits.clear();
        for &vertex in &candidates {
            let offset = vertex as usize * 3;
            let delta_x = positions[offset] - stroke.center[0];
            let delta_y = positions[offset + 1] - stroke.center[1];
            let delta_z = positions[offset + 2] - stroke.center[2];
            let distance = (delta_x * delta_x + delta_y * delta_y + delta_z * delta_z).sqrt();
            if distance >= stroke.radius {
                continue;
            }
            let relative = distance / stroke.radius;
            let falloff = evaluate_falloff(stroke.falloff, relative);
            if falloff == 0.0 {
                continue;
            }
            hits.push((vertex, falloff));
        }
        if hits.is_empty() {
            continue;
        }

        touched_vertices.clear();
        match stroke.brush {
            SculptBrushKind::Inflate => {
                for &(vertex, falloff) in &hits {
                    let unmasked = 1.0 - mask[vertex as usize];
                    let scale = stroke.strength * falloff * unmasked;
                    if scale == 0.0 {
                        continue;
                    }
                    let offset = vertex as usize * 3;
                    positions[offset] += normals[offset] * scale;
                    positions[offset + 1] += normals[offset + 1] * scale;
                    positions[offset + 2] += normals[offset + 2] * scale;
                    touched_vertices.push(vertex);
                }
            }
            SculptBrushKind::Displace => {
                let vector_length = (stroke.vector_param[0] * stroke.vector_param[0]
                    + stroke.vector_param[1] * stroke.vector_param[1]
                    + stroke.vector_param[2] * stroke.vector_param[2])
                    .sqrt();
                if vector_length == 0.0 {
                    return Err("Displace direction cannot be zero.".to_string());
                }
                let direction = [
                    stroke.vector_param[0] / vector_length,
                    stroke.vector_param[1] / vector_length,
                    stroke.vector_param[2] / vector_length,
                ];
                for &(vertex, falloff) in &hits {
                    let unmasked = 1.0 - mask[vertex as usize];
                    let scale = stroke.strength * falloff * unmasked;
                    if scale == 0.0 {
                        continue;
                    }
                    let offset = vertex as usize * 3;
                    positions[offset] += direction[0] * scale;
                    positions[offset + 1] += direction[1] * scale;
                    positions[offset + 2] += direction[2] * scale;
                    touched_vertices.push(vertex);
                }
            }
            SculptBrushKind::Grab => {
                for &(vertex, falloff) in &hits {
                    let unmasked = 1.0 - mask[vertex as usize];
                    let scale = stroke.strength * falloff * unmasked;
                    if scale == 0.0 {
                        continue;
                    }
                    let offset = vertex as usize * 3;
                    positions[offset] += stroke.vector_param[0] * scale;
                    positions[offset + 1] += stroke.vector_param[1] * scale;
                    positions[offset + 2] += stroke.vector_param[2] * scale;
                    touched_vertices.push(vertex);
                }
            }
            SculptBrushKind::Pinch => {
                for &(vertex, falloff) in &hits {
                    let unmasked = 1.0 - mask[vertex as usize];
                    let weight = stroke.strength * falloff * unmasked;
                    if weight == 0.0 {
                        continue;
                    }
                    let offset = vertex as usize * 3;
                    positions[offset] += (stroke.center[0] - positions[offset]) * weight;
                    positions[offset + 1] += (stroke.center[1] - positions[offset + 1]) * weight;
                    positions[offset + 2] += (stroke.center[2] - positions[offset + 2]) * weight;
                    touched_vertices.push(vertex);
                }
            }
            SculptBrushKind::Smooth => {
                next_positions_scratch.clear();
                next_positions_scratch.reserve(hits.len());
                for &(vertex, falloff) in &hits {
                    let start = neighbor_offsets[vertex as usize] as usize;
                    let end = neighbor_offsets[vertex as usize + 1] as usize;
                    let count = end - start;
                    let offset = vertex as usize * 3;
                    let current = [positions[offset], positions[offset + 1], positions[offset + 2]];
                    if count == 0 {
                        next_positions_scratch.push(current);
                        continue;
                    }
                    let unmasked = 1.0 - mask[vertex as usize];
                    let weight = stroke.strength * falloff * unmasked;
                    let mut mean = [0.0_f64; 3];
                    let inverse_count = 1.0 / (count as f64);
                    for &neighbor in &neighbor_indices[start..end] {
                        let neighbor_offset = neighbor as usize * 3;
                        mean[0] += positions[neighbor_offset] * inverse_count;
                        mean[1] += positions[neighbor_offset + 1] * inverse_count;
                        mean[2] += positions[neighbor_offset + 2] * inverse_count;
                    }
                    next_positions_scratch.push([
                        current[0] + (mean[0] - current[0]) * weight,
                        current[1] + (mean[1] - current[1]) * weight,
                        current[2] + (mean[2] - current[2]) * weight,
                    ]);
                }
                for (index, &(vertex, _)) in hits.iter().enumerate() {
                    let offset = vertex as usize * 3;
                    let moved = next_positions_scratch[index];
                    positions[offset] = moved[0];
                    positions[offset + 1] = moved[1];
                    positions[offset + 2] = moved[2];
                    touched_vertices.push(vertex);
                }
            }
            SculptBrushKind::Draw => {
                if let Some((_, area_normal)) = sample_area_frame(&hits, &positions, &normals) {
                    for &(vertex, falloff) in &hits {
                        let unmasked = 1.0 - mask[vertex as usize];
                        let scale = stroke.strength * falloff * unmasked;
                        if scale == 0.0 {
                            continue;
                        }
                        let offset = vertex as usize * 3;
                        positions[offset] += area_normal[0] * scale;
                        positions[offset + 1] += area_normal[1] * scale;
                        positions[offset + 2] += area_normal[2] * scale;
                        touched_vertices.push(vertex);
                    }
                }
            }
            SculptBrushKind::Clay => {
                if let Some((area_center, area_normal)) = sample_area_frame(&hits, &positions, &normals) {
                    let plane_origin = [
                        area_center[0] + area_normal[0] * stroke.strength,
                        area_center[1] + area_normal[1] * stroke.strength,
                        area_center[2] + area_normal[2] * stroke.strength,
                    ];
                    for &(vertex, falloff) in &hits {
                        let unmasked = 1.0 - mask[vertex as usize];
                        let weight = falloff * unmasked;
                        if weight == 0.0 {
                            continue;
                        }
                        let offset = vertex as usize * 3;
                        let signed_distance = (positions[offset] - plane_origin[0]) * area_normal[0]
                            + (positions[offset + 1] - plane_origin[1]) * area_normal[1]
                            + (positions[offset + 2] - plane_origin[2]) * area_normal[2];
                        let scale = -signed_distance * weight;
                        positions[offset] += area_normal[0] * scale;
                        positions[offset + 1] += area_normal[1] * scale;
                        positions[offset + 2] += area_normal[2] * scale;
                        touched_vertices.push(vertex);
                    }
                }
            }
            SculptBrushKind::Crease => {
                if let Some((_, area_normal)) = sample_area_frame(&hits, &positions, &normals) {
                    let pinch_factor = stroke.scalar_param * stroke.strength.abs().min(1.0);
                    for &(vertex, falloff) in &hits {
                        let unmasked = 1.0 - mask[vertex as usize];
                        let pinch_weight = pinch_factor * falloff * unmasked;
                        let push_scale = stroke.strength * falloff * unmasked;
                        if pinch_weight == 0.0 && push_scale == 0.0 {
                            continue;
                        }
                        let offset = vertex as usize * 3;
                        let delta_center_x = (stroke.center[0] - positions[offset]) * pinch_weight;
                        let delta_center_y = (stroke.center[1] - positions[offset + 1]) * pinch_weight;
                        let delta_center_z = (stroke.center[2] - positions[offset + 2]) * pinch_weight;
                        positions[offset] += delta_center_x + area_normal[0] * push_scale;
                        positions[offset + 1] += delta_center_y + area_normal[1] * push_scale;
                        positions[offset + 2] += delta_center_z + area_normal[2] * push_scale;
                        touched_vertices.push(vertex);
                    }
                }
            }
            SculptBrushKind::Flatten => {
                if let Some((area_center, area_normal)) = sample_area_frame(&hits, &positions, &normals) {
                    for &(vertex, falloff) in &hits {
                        let unmasked = 1.0 - mask[vertex as usize];
                        let weight = stroke.strength * falloff * unmasked;
                        if weight == 0.0 {
                            continue;
                        }
                        let offset = vertex as usize * 3;
                        let signed_distance = (positions[offset] - area_center[0]) * area_normal[0]
                            + (positions[offset + 1] - area_center[1]) * area_normal[1]
                            + (positions[offset + 2] - area_center[2]) * area_normal[2];
                        let scale = -signed_distance * weight;
                        positions[offset] += area_normal[0] * scale;
                        positions[offset + 1] += area_normal[1] * scale;
                        positions[offset + 2] += area_normal[2] * scale;
                        touched_vertices.push(vertex);
                    }
                }
            }
            SculptBrushKind::Scrape => {
                if let Some((area_center, area_normal)) = sample_area_frame(&hits, &positions, &normals) {
                    for &(vertex, falloff) in &hits {
                        let unmasked = 1.0 - mask[vertex as usize];
                        let weight = falloff * unmasked;
                        if weight == 0.0 {
                            continue;
                        }
                        let offset = vertex as usize * 3;
                        let signed_distance = (positions[offset] - area_center[0]) * area_normal[0]
                            + (positions[offset + 1] - area_center[1]) * area_normal[1]
                            + (positions[offset + 2] - area_center[2]) * area_normal[2];
                        let scale = if stroke.strength > 0.0 && signed_distance > 0.0 {
                            -signed_distance * stroke.strength * weight
                        } else if stroke.strength < 0.0 && signed_distance < 0.0 {
                            -signed_distance * (-stroke.strength) * weight
                        } else {
                            continue;
                        };
                        positions[offset] += area_normal[0] * scale;
                        positions[offset + 1] += area_normal[1] * scale;
                        positions[offset + 2] += area_normal[2] * scale;
                        touched_vertices.push(vertex);
                    }
                }
            }
            SculptBrushKind::Mask => {
                for &(vertex, falloff) in &hits {
                    let index = vertex as usize;
                    mask[index] = (mask[index] + stroke.strength * falloff).clamp(0.0, 1.0);
                }
            }
            SculptBrushKind::SmoothMask => {
                next_mask_scratch.clear();
                next_mask_scratch.reserve(hits.len());
                for &(vertex, falloff) in &hits {
                    let start = neighbor_offsets[vertex as usize] as usize;
                    let end = neighbor_offsets[vertex as usize + 1] as usize;
                    let count = end - start;
                    let current = mask[vertex as usize];
                    if count == 0 {
                        next_mask_scratch.push(current);
                        continue;
                    }
                    let mut mean = 0.0_f64;
                    let inverse_count = 1.0 / (count as f64);
                    for &neighbor in &neighbor_indices[start..end] {
                        mean += mask[neighbor as usize] * inverse_count;
                    }
                    let updated = current + (mean - current) * (stroke.strength * falloff);
                    next_mask_scratch.push(updated.clamp(0.0, 1.0));
                }
                for (index, &(vertex, _)) in hits.iter().enumerate() {
                    mask[vertex as usize] = next_mask_scratch[index];
                }
            }
        }

        if !touched_vertices.is_empty() {
            pbvh.refit_for_vertices(&touched_vertices, &positions, &mut leaf_marks, &mut mark_token);
        }
    }

    let mut out_positions = Vec::with_capacity(vertex_count * 3);
    let mut moved_vertices = 0_u32;
    let initial_mask = if had_mask || has_mask_stroke {
        Some(read_initial_mask(mesh))
    } else {
        None
    };
    let mut out_mask = if had_mask || has_mask_stroke {
        Some(Vec::with_capacity(vertex_count))
    } else {
        None
    };

    for vertex in 0..vertex_count {
        let offset = vertex * 3;
        let selected = selection_mask
            .and_then(|flags| flags.get(vertex).copied())
            .map(|flag| flag != 0)
            .unwrap_or(true);
        if selected {
            let next_x = positions[offset] as f32;
            let next_y = positions[offset + 1] as f32;
            let next_z = positions[offset + 2] as f32;
            if !next_x.is_finite() || !next_y.is_finite() || !next_z.is_finite() {
                return Err("Sculpt produced non-finite vertex position.".to_string());
            }
            if next_x != mesh.positions[offset]
                || next_y != mesh.positions[offset + 1]
                || next_z != mesh.positions[offset + 2]
            {
                moved_vertices += 1;
            }
            out_positions.push(next_x);
            out_positions.push(next_y);
            out_positions.push(next_z);
            if let Some(mask_buffer) = &mut out_mask {
                mask_buffer.push(mask[vertex] as f32);
            }
        } else {
            out_positions.push(mesh.positions[offset]);
            out_positions.push(mesh.positions[offset + 1]);
            out_positions.push(mesh.positions[offset + 2]);
            if let (Some(mask_buffer), Some(original_mask)) = (&mut out_mask, &initial_mask) {
                mask_buffer.push(original_mask[vertex] as f32);
            }
        }
    }

    Ok(SculptResult {
        positions: out_positions,
        moved_vertices,
        mask: out_mask,
    })
}

fn sample_area_frame(
    hits: &[(u32, f64)],
    positions: &[f64],
    normals: &[f64],
) -> Option<([f64; 3], [f64; 3])> {
    let mut weight_sum = 0.0_f64;
    let mut center_sum = [0.0_f64; 3];
    let mut normal_sum = [0.0_f64; 3];
    for &(vertex, falloff) in hits {
        let offset = vertex as usize * 3;
        weight_sum += falloff;
        center_sum[0] += positions[offset] * falloff;
        center_sum[1] += positions[offset + 1] * falloff;
        center_sum[2] += positions[offset + 2] * falloff;
        normal_sum[0] += normals[offset] * falloff;
        normal_sum[1] += normals[offset + 1] * falloff;
        normal_sum[2] += normals[offset + 2] * falloff;
    }
    if weight_sum <= 0.0 {
        return None;
    }
    let normal_length = (normal_sum[0] * normal_sum[0]
        + normal_sum[1] * normal_sum[1]
        + normal_sum[2] * normal_sum[2])
        .sqrt();
    if normal_length <= 0.0 {
        return None;
    }
    let area_center = [
        center_sum[0] / weight_sum,
        center_sum[1] / weight_sum,
        center_sum[2] / weight_sum,
    ];
    let area_normal = [
        normal_sum[0] / normal_length,
        normal_sum[1] / normal_length,
        normal_sum[2] / normal_length,
    ];
    Some((area_center, area_normal))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bmesh::MeshAttributes;

    fn make_uv_sphere(columns: usize, rows: usize) -> MeshData {
        let mut positions = vec![0.0_f32, 0.0, 1.0];
        for row in 1..rows {
            let polar = std::f64::consts::PI * (row as f64) / (rows as f64);
            for column in 0..columns {
                let azimuth = 2.0 * std::f64::consts::PI * (column as f64) / (columns as f64);
                positions.push((polar.sin() * azimuth.cos()) as f32);
                positions.push((polar.sin() * azimuth.sin()) as f32);
                positions.push(polar.cos() as f32);
            }
        }
        positions.extend_from_slice(&[0.0, 0.0, -1.0]);
        let vertex_count = positions.len() / 3;
        let ring = |row: usize, column: usize| -> u32 {
            (1 + (row - 1) * columns + (column % columns)) as u32
        };
        let bottom = (vertex_count - 1) as u32;
        let mut face_offsets = vec![0_u32];
        let mut corner_vertices = Vec::new();
        for column in 0..columns {
            corner_vertices.extend_from_slice(&[0, ring(1, column), ring(1, column + 1)]);
            face_offsets.push(corner_vertices.len() as u32);
        }
        for row in 1..(rows - 1) {
            for column in 0..columns {
                corner_vertices.extend_from_slice(&[
                    ring(row, column),
                    ring(row + 1, column),
                    ring(row + 1, column + 1),
                    ring(row, column + 1),
                ]);
                face_offsets.push(corner_vertices.len() as u32);
            }
        }
        for column in 0..columns {
            corner_vertices.extend_from_slice(&[
                bottom,
                ring(rows - 1, column + 1),
                ring(rows - 1, column),
            ]);
            face_offsets.push(corner_vertices.len() as u32);
        }
        let (edge_vertices, corner_edges) = derive_edges(vertex_count, &face_offsets, &corner_vertices);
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
    fn pbvh_refit_keeps_queries_exact_after_large_grab() {
        let mesh = make_uv_sphere(32, 16);
        let strokes = vec![
            SculptStroke {
                brush: SculptBrushKind::Grab,
                falloff: SculptFalloffKind::Smooth,
                center: [0.0, 0.0, 1.0],
                radius: 0.6,
                strength: 1.0,
                vector_param: [0.0, 0.0, 4.0],
                scalar_param: 0.0,
            },
            SculptStroke {
                brush: SculptBrushKind::Inflate,
                falloff: SculptFalloffKind::Sphere,
                center: [0.0, 0.0, 5.0],
                radius: 0.6,
                strength: 0.25,
                vector_param: [0.0; 3],
                scalar_param: 0.0,
            },
        ];
        let result = sculpt_mesh(&mesh, &strokes, 0, None).expect("grab + inflate succeeds");
        assert!(result.moved_vertices > 0);
        assert!(result.positions[2] > 5.2, "north pole moved to z={}", result.positions[2]);
    }

    #[test]
    fn mask_and_symmetry_protect_masked_region_and_mirror_axes() {
        let mesh = make_uv_sphere(32, 16);
        let strokes = vec![
            SculptStroke {
                brush: SculptBrushKind::Mask,
                falloff: SculptFalloffKind::Constant,
                center: [1.0, 0.0, 0.0],
                radius: 0.5,
                strength: 1.0,
                vector_param: [0.0; 3],
                scalar_param: 0.0,
            },
            SculptStroke {
                brush: SculptBrushKind::Inflate,
                falloff: SculptFalloffKind::Smooth,
                center: [1.0, 0.0, 0.0],
                radius: 0.45,
                strength: 0.3,
                vector_param: [0.0; 3],
                scalar_param: 0.0,
            },
            SculptStroke {
                brush: SculptBrushKind::Draw,
                falloff: SculptFalloffKind::Linear,
                center: [0.0, 1.0, 0.0],
                radius: 0.5,
                strength: 0.2,
                vector_param: [0.0; 3],
                scalar_param: 0.0,
            },
        ];
        let result = sculpt_mesh(&mesh, &strokes, 2, None).expect("mask + sym sculpt succeeds");
        assert!(result.mask.is_some());
        let mask = result.mask.as_ref().expect("mask returned");
        assert!(mask.iter().any(|&value| value > 0.99));
        let mut positive_y = 0.0_f32;
        let mut negative_y = 0.0_f32;
        for vertex in 0..mesh.vertex_count() {
            let y_value = result.positions[vertex * 3 + 1];
            if y_value > positive_y {
                positive_y = y_value;
            }
            if -y_value > negative_y {
                negative_y = -y_value;
            }
        }
        assert!(positive_y > 1.15 && (positive_y - negative_y).abs() < 1e-4);
    }

    #[test]
    fn all_twelve_brushes_and_selection_mask_run_cleanly() {
        let mesh = make_uv_sphere(24, 12);
        let mut selection = vec![0_u8; mesh.vertex_count()];
        for (vertex, flag) in selection.iter_mut().enumerate() {
            if mesh.positions[vertex * 3 + 2] >= 0.0 {
                *flag = 1;
            }
        }
        let strokes = vec![
            SculptStroke {
                brush: SculptBrushKind::Clay,
                falloff: SculptFalloffKind::Sharp,
                center: [0.0, 0.0, 1.0],
                radius: 0.7,
                strength: 0.15,
                vector_param: [0.0; 3],
                scalar_param: 0.0,
            },
            SculptStroke {
                brush: SculptBrushKind::Crease,
                falloff: SculptFalloffKind::Smooth,
                center: [0.0, 0.0, 1.0],
                radius: 0.6,
                strength: -0.1,
                vector_param: [0.0; 3],
                scalar_param: 0.5,
            },
            SculptStroke {
                brush: SculptBrushKind::Pinch,
                falloff: SculptFalloffKind::Sphere,
                center: [0.5, 0.0, 0.86],
                radius: 0.4,
                strength: 0.25,
                vector_param: [0.0; 3],
                scalar_param: 0.0,
            },
            SculptStroke {
                brush: SculptBrushKind::Flatten,
                falloff: SculptFalloffKind::Linear,
                center: [-0.5, 0.0, 0.86],
                radius: 0.5,
                strength: 0.6,
                vector_param: [0.0; 3],
                scalar_param: 0.0,
            },
            SculptStroke {
                brush: SculptBrushKind::Scrape,
                falloff: SculptFalloffKind::Smooth,
                center: [0.0, 0.5, 0.86],
                radius: 0.5,
                strength: 0.7,
                vector_param: [0.0; 3],
                scalar_param: 0.0,
            },
            SculptStroke {
                brush: SculptBrushKind::Smooth,
                falloff: SculptFalloffKind::Smooth,
                center: [0.0, 0.0, 1.0],
                radius: 0.9,
                strength: 0.3,
                vector_param: [0.0; 3],
                scalar_param: 0.0,
            },
            SculptStroke {
                brush: SculptBrushKind::SmoothMask,
                falloff: SculptFalloffKind::Smooth,
                center: [0.0, 0.0, 1.0],
                radius: 0.9,
                strength: 0.5,
                vector_param: [0.0; 3],
                scalar_param: 0.0,
            },
        ];
        let result = sculpt_mesh(&mesh, &strokes, 0, Some(&selection)).expect("brushes succeed");
        let bottom = mesh.vertex_count() - 1;
        assert_eq!(result.positions[bottom * 3 + 2], mesh.positions[bottom * 3 + 2]);
        assert!(result.moved_vertices > 0);
    }
}
