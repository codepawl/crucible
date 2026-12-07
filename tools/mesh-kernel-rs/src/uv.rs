use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap, HashSet};
use std::f64::consts::PI;

use crate::bmesh::{
    derive_edges, AttributeBuffer, AttributeColumn, MeshAttributes, MeshData, EDGE_ATTR_SEAM,
};
use crate::decimate::triangulate_mesh_with_faces;

const MAX_UV_MARGIN: f64 = 0.2;
const MAX_CUT_ROUNDS: usize = 8;
const MAX_SOLVER_ITERATIONS: usize = 4000;
const SAME_UV_TOLERANCE: f32 = 1e-6;
const ABF_ANGLE_MIN: f64 = 1e-4;
const ABF_ANGLE_MAX: f64 = PI - 1e-4;
const ABF_NEWTON_STEPS: usize = 12;
const BITMASK_GRID: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
#[repr(u8)]
pub enum UvMethod {
    #[default]
    Conformal = 0,
    AngleBased = 1,
}

impl UvMethod {
    pub fn from_byte(byte: u8) -> Result<Self, String> {
        match byte {
            0 => Ok(Self::Conformal),
            1 => Ok(Self::AngleBased),
            other => Err(format!("Unknown UV unwrap method id {other}.")),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
#[repr(u8)]
pub enum PackShape {
    #[default]
    Aabb = 0,
    Convex = 1,
    Concave = 2,
}

impl PackShape {
    pub fn from_byte(byte: u8) -> Result<Self, String> {
        match byte {
            0 => Ok(Self::Aabb),
            1 => Ok(Self::Convex),
            2 => Ok(Self::Concave),
            other => Err(format!("Unknown UV pack shape id {other}.")),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
#[repr(u8)]
pub enum RotationMethod {
    None = 0,
    #[default]
    AxisAligned = 1,
    Cardinal = 2,
    Any = 3,
}

impl RotationMethod {
    pub fn from_byte(byte: u8) -> Result<Self, String> {
        match byte {
            0 => Ok(Self::None),
            1 => Ok(Self::AxisAligned),
            2 => Ok(Self::Cardinal),
            3 => Ok(Self::Any),
            other => Err(format!("Unknown UV rotation method id {other}.")),
        }
    }
}

#[derive(Clone, Debug)]
pub struct UvUnwrapResult {
    pub mesh: MeshData,
    pub islands: usize,
    pub seam_edges: usize,
    pub cut_edges: usize,
    pub chart_edges: usize,
    pub flat_islands: usize,
    pub flipped: usize,
    pub area_distortion: f64,
    pub utilization: f64,
}

#[derive(Clone, Debug)]
pub struct UvPackResult {
    pub mesh: MeshData,
    pub islands: usize,
    pub utilization: f64,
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

#[derive(Clone, Copy, Debug)]
struct DijkstraEntry {
    distance: f64,
    vertex: usize,
}

impl PartialEq for DijkstraEntry {
    fn eq(&self, other: &Self) -> bool {
        self.distance == other.distance && self.vertex == other.vertex
    }
}

impl Eq for DijkstraEntry {}

impl PartialOrd for DijkstraEntry {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for DijkstraEntry {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .distance
            .total_cmp(&self.distance)
            .then_with(|| other.vertex.cmp(&self.vertex))
    }
}

fn position_of(positions: &[f32], vertex: usize) -> [f64; 3] {
    [
        positions[vertex * 3] as f64,
        positions[vertex * 3 + 1] as f64,
        positions[vertex * 3 + 2] as f64,
    ]
}

fn subtract3(first: [f64; 3], second: [f64; 3]) -> [f64; 3] {
    [
        first[0] - second[0],
        first[1] - second[1],
        first[2] - second[2],
    ]
}

fn dot3(first: [f64; 3], second: [f64; 3]) -> f64 {
    first[0] * second[0] + first[1] * second[1] + first[2] * second[2]
}

fn cross3(first: [f64; 3], second: [f64; 3]) -> [f64; 3] {
    [
        first[1] * second[2] - first[2] * second[1],
        first[2] * second[0] - first[0] * second[2],
        first[0] * second[1] - first[1] * second[0],
    ]
}

fn length3(vector: [f64; 3]) -> f64 {
    (vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2]).sqrt()
}

fn normalize3(vector: [f64; 3]) -> [f64; 3] {
    let size = length3(vector);
    if size == 0.0 {
        [0.0, 0.0, 0.0]
    } else {
        [vector[0] / size, vector[1] / size, vector[2] / size]
    }
}

fn signed_area_2d(first: [f64; 2], second: [f64; 2], third: [f64; 2]) -> f64 {
    ((second[0] - first[0]) * (third[1] - first[1])
        - (second[1] - first[1]) * (third[0] - first[0]))
        * 0.5
}

#[derive(Clone, Copy, Debug)]
struct Box2D {
    minimum_x: f64,
    minimum_y: f64,
    width: f64,
    height: f64,
}

fn bounds_2d(points: &[[f64; 2]]) -> Box2D {
    let mut minimum_x = f64::INFINITY;
    let mut maximum_x = f64::NEG_INFINITY;
    let mut minimum_y = f64::INFINITY;
    let mut maximum_y = f64::NEG_INFINITY;
    for &[x, y] in points {
        if x < minimum_x {
            minimum_x = x;
        }
        if x > maximum_x {
            maximum_x = x;
        }
        if y < minimum_y {
            minimum_y = y;
        }
        if y > maximum_y {
            maximum_y = y;
        }
    }
    if minimum_x.is_infinite() {
        return Box2D {
            minimum_x: 0.0,
            minimum_y: 0.0,
            width: 0.0,
            height: 0.0,
        };
    }
    Box2D {
        minimum_x,
        minimum_y,
        width: maximum_x - minimum_x,
        height: maximum_y - minimum_y,
    }
}

fn cross_2d(origin: [f64; 2], first: [f64; 2], second: [f64; 2]) -> f64 {
    (first[0] - origin[0]) * (second[1] - origin[1])
        - (first[1] - origin[1]) * (second[0] - origin[0])
}

fn convex_hull_2d(points: &[[f64; 2]]) -> Vec<[f64; 2]> {
    if points.len() < 3 {
        return points.to_vec();
    }
    let mut sorted = points.to_vec();
    sorted.sort_by(|left, right| {
        left[0]
            .total_cmp(&right[0])
            .then_with(|| left[1].total_cmp(&right[1]))
    });
    let mut deduplicated: Vec<[f64; 2]> = Vec::with_capacity(sorted.len());
    for point in sorted {
        if let Some(&last) = deduplicated.last() {
            if (last[0] - point[0]).abs() <= 1e-12 && (last[1] - point[1]).abs() <= 1e-12 {
                continue;
            }
        }
        deduplicated.push(point);
    }
    if deduplicated.len() < 3 {
        return deduplicated;
    }
    let mut lower: Vec<[f64; 2]> = Vec::new();
    for &point in &deduplicated {
        while lower.len() >= 2 && cross_2d(lower[lower.len() - 2], lower[lower.len() - 1], point) <= 0.0 {
            lower.pop();
        }
        lower.push(point);
    }
    let mut upper: Vec<[f64; 2]> = Vec::new();
    for &point in deduplicated.iter().rev() {
        while upper.len() >= 2 && cross_2d(upper[upper.len() - 2], upper[upper.len() - 1], point) <= 0.0 {
            upper.pop();
        }
        upper.push(point);
    }
    lower.pop();
    upper.pop();
    lower.extend(upper);
    lower
}

fn min_area_box_angle(points: &[[f64; 2]]) -> f64 {
    let hull = convex_hull_2d(points);
    if hull.len() < 2 {
        return 0.0;
    }
    let mut best_angle = 0.0;
    let mut best_area = f64::INFINITY;
    for i in 0..hull.len() {
        let next = hull[(i + 1) % hull.len()];
        let angle = -(next[1] - hull[i][1]).atan2(next[0] - hull[i][0]);
        let cosine = angle.cos();
        let sine = angle.sin();
        let mut minimum_x = f64::INFINITY;
        let mut maximum_x = f64::NEG_INFINITY;
        let mut minimum_y = f64::INFINITY;
        let mut maximum_y = f64::NEG_INFINITY;
        for &[x, y] in &hull {
            let rotated_x = x * cosine - y * sine;
            let rotated_y = x * sine + y * cosine;
            minimum_x = minimum_x.min(rotated_x);
            maximum_x = maximum_x.max(rotated_x);
            minimum_y = minimum_y.min(rotated_y);
            maximum_y = maximum_y.max(rotated_y);
        }
        let area = (maximum_x - minimum_x) * (maximum_y - minimum_y);
        if area < best_area {
            best_area = area;
            best_angle = angle;
        }
    }
    best_angle
}

fn rotate_points(points: &[[f64; 2]], angle: f64) -> Vec<[f64; 2]> {
    if angle.abs() <= 1e-12 {
        return points.to_vec();
    }
    let cosine = angle.cos();
    let sine = angle.sin();
    points
        .iter()
        .map(|&[x, y]| [x * cosine - y * sine, x * sine + y * cosine])
        .collect()
}

fn compute_face_normals_and_areas(
    mesh: &MeshData,
    triangle_corners: &[u32],
    triangle_faces: &[usize],
) -> (Vec<[f64; 3]>, Vec<f64>) {
    let face_count = mesh.face_count();
    let mut normals = vec![[0.0_f64; 3]; face_count];
    let mut areas = vec![0.0_f64; face_count];
    for (triangle_index, &face) in triangle_faces.iter().enumerate() {
        let corner_a = triangle_corners[triangle_index * 3] as usize;
        let corner_b = triangle_corners[triangle_index * 3 + 1] as usize;
        let corner_c = triangle_corners[triangle_index * 3 + 2] as usize;
        let point_a = position_of(&mesh.positions, mesh.corner_vertices[corner_a] as usize);
        let point_b = position_of(&mesh.positions, mesh.corner_vertices[corner_b] as usize);
        let point_c = position_of(&mesh.positions, mesh.corner_vertices[corner_c] as usize);
        let cross = cross3(subtract3(point_b, point_a), subtract3(point_c, point_a));
        let area = length3(cross) * 0.5;
        areas[face] += area;
        normals[face][0] += cross[0];
        normals[face][1] += cross[1];
        normals[face][2] += cross[2];
    }
    for normal in &mut normals {
        *normal = normalize3(*normal);
    }
    (normals, areas)
}

struct IslandDescription {
    vertex_of_local: Vec<usize>,
    corner_local: HashMap<usize, usize>,
    interior_edges: Vec<usize>,
    loops: Vec<Vec<usize>>,
    is_disk: bool,
}

fn groups_and_islands(
    mesh: &MeshData,
    seam: &[u8],
    edge_corners: &[Vec<usize>],
    next_corner: &[usize],
    face_of_corner: &[usize],
) -> (DisjointSets, Vec<Vec<usize>>) {
    let mut corners = DisjointSets::new(mesh.corner_count());
    let mut faces = DisjointSets::new(mesh.face_count());
    for (edge, corners_on_edge) in edge_corners.iter().enumerate() {
        if seam[edge] != 0 || corners_on_edge.len() != 2 {
            continue;
        }
        let first = corners_on_edge[0];
        let second = corners_on_edge[1];
        if mesh.corner_vertices[first] == mesh.corner_vertices[second] {
            continue;
        }
        corners.union(first, next_corner[second]);
        corners.union(next_corner[first], second);
        faces.union(face_of_corner[first], face_of_corner[second]);
    }
    let mut island_of_root: HashMap<usize, usize> = HashMap::new();
    let mut islands: Vec<Vec<usize>> = Vec::new();
    for face in 0..mesh.face_count() {
        let root = faces.find(face);
        let index = match island_of_root.get(&root) {
            Some(&existing) => existing,
            None => {
                let next_index = islands.len();
                island_of_root.insert(root, next_index);
                islands.push(Vec::new());
                next_index
            }
        };
        islands[index].push(face);
    }
    (corners, islands)
}

fn describe_island(
    mesh: &MeshData,
    island_faces: &[usize],
    corners: &mut DisjointSets,
    next_corner: &[usize],
    corner_edges: &[u32],
    seam: &[u8],
) -> IslandDescription {
    let mut local_of: HashMap<usize, usize> = HashMap::new();
    let mut vertex_of_local: Vec<usize> = Vec::new();
    let mut corner_local: HashMap<usize, usize> = HashMap::new();
    for &face in island_faces {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        for corner in start..end {
            let root = corners.find(corner);
            let local_index = match local_of.get(&root) {
                Some(&existing) => existing,
                None => {
                    let next_index = vertex_of_local.len();
                    local_of.insert(root, next_index);
                    vertex_of_local.push(mesh.corner_vertices[corner] as usize);
                    next_index
                }
            };
            corner_local.insert(corner, local_index);
        }
    }

    let mut edge_uses: HashMap<(usize, usize), usize> = HashMap::new();
    let mut interior_set: HashSet<usize> = HashSet::new();
    for &face in island_faces {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        for corner in start..end {
            let from = corner_local[&corner];
            let to = corner_local[&next_corner[corner]];
            let key = if from < to { (from, to) } else { (to, from) };
            *edge_uses.entry(key).or_insert(0) += 1;
            let mesh_edge = corner_edges[corner] as usize;
            if seam[mesh_edge] == 0 {
                interior_set.insert(mesh_edge);
            }
        }
    }

    let mut boundary_neighbors: HashMap<usize, Vec<usize>> = HashMap::new();
    for (&(from, to), &uses) in &edge_uses {
        if uses != 1 {
            continue;
        }
        boundary_neighbors.entry(from).or_default().push(to);
        boundary_neighbors.entry(to).or_default().push(from);
    }

    let mut boundary_starts: Vec<usize> = boundary_neighbors.keys().copied().collect();
    boundary_starts.sort_unstable();
    let mut loops: Vec<Vec<usize>> = Vec::new();
    let mut visited: HashSet<usize> = HashSet::new();
    for start in boundary_starts {
        if visited.contains(&start) {
            continue;
        }
        let mut loop_vertices = Vec::new();
        let mut stack = vec![start];
        visited.insert(start);
        while let Some(vertex) = stack.pop() {
            loop_vertices.push(vertex);
            if let Some(neighbors) = boundary_neighbors.get(&vertex) {
                for &neighbor in neighbors {
                    if visited.insert(neighbor) {
                        stack.push(neighbor);
                    }
                }
            }
        }
        loops.push(loop_vertices);
    }

    let mut interior_edges: Vec<usize> = interior_set.into_iter().collect();
    interior_edges.sort_unstable();
    let euler = vertex_of_local.len() as isize - edge_uses.len() as isize + island_faces.len() as isize;
    let is_disk = loops.len() == 1 && euler == 1;
    IslandDescription {
        vertex_of_local,
        corner_local,
        interior_edges,
        loops,
        is_disk,
    }
}

fn shortest_path(
    mesh: &MeshData,
    edge_vertices: &[u32],
    edges: &[usize],
    sources: &HashSet<usize>,
    targets: &HashSet<usize>,
) -> Option<Vec<usize>> {
    let mut neighbors: HashMap<usize, Vec<(usize, usize, f64)>> = HashMap::new();
    for &edge in edges {
        let first = edge_vertices[edge * 2] as usize;
        let second = edge_vertices[edge * 2 + 1] as usize;
        let distance = length3(subtract3(
            position_of(&mesh.positions, first),
            position_of(&mesh.positions, second),
        ));
        neighbors.entry(first).or_default().push((second, edge, distance));
        neighbors.entry(second).or_default().push((first, edge, distance));
    }

    let mut best: HashMap<usize, f64> = HashMap::new();
    let mut previous: HashMap<usize, (usize, usize)> = HashMap::new();
    let mut queue: BinaryHeap<DijkstraEntry> = BinaryHeap::new();
    for &source in sources {
        best.insert(source, 0.0);
        queue.push(DijkstraEntry {
            distance: 0.0,
            vertex: source,
        });
    }

    while let Some(DijkstraEntry { distance, vertex }) = queue.pop() {
        if distance > best.get(&vertex).copied().unwrap_or(f64::INFINITY) {
            continue;
        }
        if targets.contains(&vertex) && !sources.contains(&vertex) {
            let mut path = Vec::new();
            let mut current = vertex;
            while let Some(&(from_vertex, edge)) = previous.get(&current) {
                path.push(edge);
                current = from_vertex;
            }
            return Some(path);
        }
        if let Some(list) = neighbors.get(&vertex) {
            for &(next_vertex, edge, edge_len) in list {
                let candidate = distance + edge_len;
                let known = best.get(&next_vertex).copied().unwrap_or(f64::INFINITY);
                if candidate < known {
                    best.insert(next_vertex, candidate);
                    previous.insert(next_vertex, (vertex, edge));
                    queue.push(DijkstraEntry {
                        distance: candidate,
                        vertex: next_vertex,
                    });
                }
            }
        }
    }
    None
}

fn farthest_vertex(mesh: &MeshData, edge_vertices: &[u32], edges: &[usize], start: usize) -> usize {
    let start_point = position_of(&mesh.positions, start);
    let mut farthest = start;
    let mut farthest_distance = -1.0_f64;
    for &edge in edges {
        for end_index in 0..2 {
            let candidate = edge_vertices[edge * 2 + end_index] as usize;
            let distance = length3(subtract3(position_of(&mesh.positions, candidate), start_point));
            if distance > farthest_distance {
                farthest_distance = distance;
                farthest = candidate;
            }
        }
    }
    farthest
}

fn cut_to_disks(
    mesh: &MeshData,
    seam: &mut [u8],
    edge_vertices: &[u32],
    edge_corners: &[Vec<usize>],
    corner_edges: &[u32],
    next_corner: &[usize],
    face_of_corner: &[usize],
) -> usize {
    let mut added = 0usize;
    for _round in 0..MAX_CUT_ROUNDS {
        let (mut corners, islands) =
            groups_and_islands(mesh, seam, edge_corners, next_corner, face_of_corner);
        let mut changed = false;
        for island_faces in islands {
            let description =
                describe_island(mesh, &island_faces, &mut corners, next_corner, corner_edges, seam);
            if description.is_disk || description.interior_edges.is_empty() {
                continue;
            }
            let path = if description.loops.len() >= 2 {
                let sources: HashSet<usize> = description.loops[0]
                    .iter()
                    .map(|&local| description.vertex_of_local[local])
                    .collect();
                let targets: HashSet<usize> = description.loops[1..]
                    .iter()
                    .flatten()
                    .map(|&local| description.vertex_of_local[local])
                    .collect();
                shortest_path(mesh, edge_vertices, &description.interior_edges, &sources, &targets)
            } else if description.loops.is_empty() && !description.vertex_of_local.is_empty() {
                let seed = description.vertex_of_local[0];
                let first = farthest_vertex(mesh, edge_vertices, &description.interior_edges, seed);
                let second = farthest_vertex(mesh, edge_vertices, &description.interior_edges, first);
                let mut sources = HashSet::new();
                let mut targets = HashSet::new();
                sources.insert(first);
                targets.insert(second);
                shortest_path(mesh, edge_vertices, &description.interior_edges, &sources, &targets)
            } else {
                None
            };
            if let Some(cut_edges) = path {
                for edge in cut_edges {
                    if seam[edge] == 0 {
                        seam[edge] = 1;
                        added += 1;
                        changed = true;
                    }
                }
            }
        }
        if !changed {
            break;
        }
    }
    added
}

fn split_into_axis_charts(
    mesh: &MeshData,
    islands: &[&[usize]],
    seam: &mut [u8],
    edge_corners: &[Vec<usize>],
    face_of_corner: &[usize],
    face_normals: &[[f64; 3]],
) -> usize {
    let axis_of_face = |face: usize| -> usize {
        let normal = face_normals[face];
        let mut best = 0usize;
        for axis in 1..3 {
            if normal[axis].abs() > normal[best].abs() {
                best = axis;
            }
        }
        best * 2 + if normal[best] < 0.0 { 1 } else { 0 }
    };
    let mut chosen = vec![false; mesh.face_count()];
    for island_faces in islands {
        for &face in *island_faces {
            chosen[face] = true;
        }
    }
    let mut added = 0usize;
    for (edge, corners_on_edge) in edge_corners.iter().enumerate() {
        if seam[edge] != 0 || corners_on_edge.len() != 2 {
            continue;
        }
        let first = face_of_corner[corners_on_edge[0]];
        let second = face_of_corner[corners_on_edge[1]];
        if !chosen[first] || !chosen[second] || axis_of_face(first) == axis_of_face(second) {
            continue;
        }
        seam[edge] = 1;
        added += 1;
    }
    added
}

struct SparseRows {
    row_offsets: Vec<usize>,
    columns: Vec<usize>,
    values: Vec<f64>,
}

fn solve_least_squares(
    rows: &SparseRows,
    column_count: usize,
    right_side: &[f64],
    solution: &mut [f64],
) {
    let row_count = rows.row_offsets.len() - 1;
    if column_count == 0 || row_count == 0 {
        return;
    }
    let mut column_scale = vec![0.0_f64; column_count];
    for (entry, &value) in rows.values.iter().enumerate() {
        column_scale[rows.columns[entry]] += value * value;
    }
    for scale in &mut column_scale {
        *scale = if *scale > 0.0 { 1.0 / scale.sqrt() } else { 0.0 };
    }
    let mut scaled = vec![0.0_f64; rows.values.len()];
    for (entry, &value) in rows.values.iter().enumerate() {
        scaled[entry] = value * column_scale[rows.columns[entry]];
    }

    let mut scaled_solution = vec![0.0_f64; column_count];
    for column in 0..column_count {
        scaled_solution[column] = if column_scale[column] > 0.0 {
            solution[column] / column_scale[column]
        } else {
            0.0
        };
    }

    let mut residual = vec![0.0_f64; row_count];
    for row in 0..row_count {
        let mut sum = 0.0;
        for entry in rows.row_offsets[row]..rows.row_offsets[row + 1] {
            sum += scaled[entry] * scaled_solution[rows.columns[entry]];
        }
        residual[row] = right_side[row] - sum;
    }

    let mut gradient = vec![0.0_f64; column_count];
    for row in 0..row_count {
        let value = residual[row];
        for entry in rows.row_offsets[row]..rows.row_offsets[row + 1] {
            gradient[rows.columns[entry]] += scaled[entry] * value;
        }
    }
    let mut direction = gradient.clone();
    let mut step = vec![0.0_f64; row_count];
    let mut gamma: f64 = gradient.iter().map(|value| value * value).sum();
    let tolerance = gamma * 1e-16;

    for _iteration in 0..MAX_SOLVER_ITERATIONS {
        if gamma <= tolerance || gamma <= 0.0 {
            break;
        }
        let mut step_norm = 0.0;
        for row in 0..row_count {
            let mut sum = 0.0;
            for entry in rows.row_offsets[row]..rows.row_offsets[row + 1] {
                sum += scaled[entry] * direction[rows.columns[entry]];
            }
            step[row] = sum;
            step_norm += sum * sum;
        }
        if step_norm == 0.0 {
            break;
        }
        let alpha = gamma / step_norm;
        for column in 0..column_count {
            scaled_solution[column] += alpha * direction[column];
        }
        for row in 0..row_count {
            residual[row] -= alpha * step[row];
        }
        gradient.fill(0.0);
        for row in 0..row_count {
            let value = residual[row];
            for entry in rows.row_offsets[row]..rows.row_offsets[row + 1] {
                gradient[rows.columns[entry]] += scaled[entry] * value;
            }
        }
        let next_gamma: f64 = gradient.iter().map(|value| value * value).sum();
        let beta = next_gamma / gamma;
        for column in 0..column_count {
            direction[column] = gradient[column] + beta * direction[column];
        }
        gamma = next_gamma;
    }

    for column in 0..column_count {
        solution[column] = scaled_solution[column] * column_scale[column];
    }
}

fn planar_projection(
    mesh: &MeshData,
    description: &IslandDescription,
    normal: [f64; 3],
) -> Vec<[f64; 2]> {
    let reference = if normal[0].abs() < 0.9 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    let tangent = normalize3(cross3(reference, normal));
    let bitangent = cross3(normal, tangent);
    description
        .vertex_of_local
        .iter()
        .map(|&vertex| {
            let point = position_of(&mesh.positions, vertex);
            [dot3(point, tangent), dot3(point, bitangent)]
        })
        .collect()
}

fn select_conformal_pins(
    mesh: &MeshData,
    description: &IslandDescription,
    initial: &[[f64; 2]],
) -> (usize, usize) {
    let boundary = &description.loops[0];
    let mut pin_a = boundary[0];
    let mut pin_b = boundary[0];
    let mut widest = -1.0_f64;
    for (first_index, &first) in boundary.iter().enumerate() {
        let _ = first_index;
        let first_point = position_of(&mesh.positions, description.vertex_of_local[first]);
        for &second in boundary {
            let second_point = position_of(&mesh.positions, description.vertex_of_local[second]);
            let distance = length3(subtract3(first_point, second_point));
            if distance > widest {
                widest = distance;
                pin_a = first;
                pin_b = second;
            }
        }
        if boundary.len() > 400 {
            break;
        }
    }
    if pin_a == pin_b && initial.len() >= 2 {
        pin_b = if pin_a == 0 { 1 } else { 0 };
    }
    (pin_a, pin_b)
}

fn reconstruct_lscm_from_local_triangles(
    initial: &[[f64; 2]],
    pin_a: usize,
    pin_b: usize,
    triangle_locals: &[([usize; 3], [[f64; 2]; 3], f64)],
) -> Vec<[f64; 2]> {
    let count = initial.len();
    let mut column_of = vec![-1_isize; count * 2];
    let mut columns = 0usize;
    for local in 0..count {
        if local == pin_a || local == pin_b {
            continue;
        }
        column_of[local * 2] = columns as isize;
        column_of[local * 2 + 1] = (columns + 1) as isize;
        columns += 2;
    }

    let mut row_offsets = vec![0usize];
    let mut row_columns = Vec::new();
    let mut row_values = Vec::new();
    let mut right_side = Vec::new();

    for &(vertices, local_coords, weight) in triangle_locals {
        if !weight.is_finite() || weight <= 0.0 {
            continue;
        }
        let mut real_constant = 0.0;
        let mut imaginary_constant = 0.0;
        let mut real_entries: Vec<(usize, f64)> = Vec::with_capacity(6);
        let mut imaginary_entries: Vec<(usize, f64)> = Vec::with_capacity(6);
        for index in 0..3 {
            let next = local_coords[(index + 1) % 3];
            let after = local_coords[(index + 2) % 3];
            let weight_real = (after[0] - next[0]) * weight;
            let weight_imag = (after[1] - next[1]) * weight;
            let vertex = vertices[index];
            if vertex == pin_a || vertex == pin_b {
                let [u, v] = initial[vertex];
                real_constant += weight_real * u - weight_imag * v;
                imaginary_constant += weight_imag * u + weight_real * v;
            } else {
                let col_u = column_of[vertex * 2] as usize;
                let col_v = column_of[vertex * 2 + 1] as usize;
                real_entries.push((col_u, weight_real));
                real_entries.push((col_v, -weight_imag));
                imaginary_entries.push((col_u, weight_imag));
                imaginary_entries.push((col_v, weight_real));
            }
        }
        for (column, value) in real_entries {
            row_columns.push(column);
            row_values.push(value);
        }
        row_offsets.push(row_columns.len());
        right_side.push(-real_constant);

        for (column, value) in imaginary_entries {
            row_columns.push(column);
            row_values.push(value);
        }
        row_offsets.push(row_columns.len());
        right_side.push(-imaginary_constant);
    }

    let mut solution = vec![0.0_f64; columns];
    for local in 0..count {
        let col_u = column_of[local * 2];
        if col_u >= 0 {
            solution[col_u as usize] = initial[local][0];
            solution[col_u as usize + 1] = initial[local][1];
        }
    }
    let rows = SparseRows {
        row_offsets,
        columns: row_columns,
        values: row_values,
    };
    solve_least_squares(&rows, columns, &right_side, &mut solution);

    (0..count)
        .map(|local| {
            let col_u = column_of[local * 2];
            if col_u < 0 {
                initial[local]
            } else {
                [solution[col_u as usize], solution[col_u as usize + 1]]
            }
        })
        .collect()
}

fn build_3d_local_triangles(
    mesh: &MeshData,
    description: &IslandDescription,
    triangles: &[[usize; 3]],
) -> Vec<([usize; 3], [[f64; 2]; 3], f64)> {
    let mut out = Vec::with_capacity(triangles.len());
    for &[first, second, third] in triangles {
        let point_a = position_of(&mesh.positions, description.vertex_of_local[first]);
        let point_b = position_of(&mesh.positions, description.vertex_of_local[second]);
        let point_c = position_of(&mesh.positions, description.vertex_of_local[third]);
        let edge_ab = subtract3(point_b, point_a);
        let edge_ac = subtract3(point_c, point_a);
        let side_length = length3(edge_ab);
        let double_area = length3(cross3(edge_ab, edge_ac));
        if side_length == 0.0 || double_area == 0.0 {
            continue;
        }
        let local = [
            [0.0, 0.0],
            [side_length, 0.0],
            [
                dot3(edge_ac, edge_ab) / side_length,
                double_area / side_length,
            ],
        ];
        out.push(([first, second, third], local, 1.0 / double_area.sqrt()));
    }
    out
}

fn corner_angle(edge_a: [f64; 3], edge_b: [f64; 3]) -> f64 {
    let len_a = length3(edge_a);
    let len_b = length3(edge_b);
    if len_a <= 1e-12 || len_b <= 1e-12 {
        return PI / 3.0;
    }
    let cosine = (dot3(edge_a, edge_b) / (len_a * len_b)).clamp(-1.0, 1.0);
    cosine.acos().clamp(ABF_ANGLE_MIN, ABF_ANGLE_MAX)
}

fn solve_abf_plus_plus_angles(
    mesh: &MeshData,
    description: &IslandDescription,
    triangles: &[[usize; 3]],
) -> Option<(Vec<[f64; 3]>, Vec<f64>)> {
    let triangle_count = triangles.len();
    if triangle_count == 0 {
        return None;
    }
    let local_count = description.vertex_of_local.len();
    let mut is_boundary = vec![false; local_count];
    for &boundary_vertex in &description.loops[0] {
        is_boundary[boundary_vertex] = true;
    }

    let mut interior_index = vec![usize::MAX; local_count];
    let mut interior_vertices = Vec::new();
    for local in 0..local_count {
        if !is_boundary[local] {
            interior_index[local] = interior_vertices.len();
            interior_vertices.push(local);
        }
    }

    let mut raw_angles = vec![[PI / 3.0; 3]; triangle_count];
    let mut double_areas = vec![0.0_f64; triangle_count];
    let mut vertex_angle_sums = vec![0.0_f64; interior_vertices.len()];
    let mut interior_corners: Vec<Vec<(usize, usize)>> = vec![Vec::new(); interior_vertices.len()];

    for (triangle_index, &[v0, v1, v2]) in triangles.iter().enumerate() {
        let p0 = position_of(&mesh.positions, description.vertex_of_local[v0]);
        let p1 = position_of(&mesh.positions, description.vertex_of_local[v1]);
        let p2 = position_of(&mesh.positions, description.vertex_of_local[v2]);
        let double_area = length3(cross3(subtract3(p1, p0), subtract3(p2, p0)));
        if double_area <= 1e-18 {
            return None;
        }
        double_areas[triangle_index] = double_area;
        let a0 = corner_angle(subtract3(p1, p0), subtract3(p2, p0));
        let a1 = corner_angle(subtract3(p0, p1), subtract3(p2, p1));
        let a2 = corner_angle(subtract3(p0, p2), subtract3(p1, p2));
        let sum = a0 + a1 + a2;
        raw_angles[triangle_index] = [a0 * PI / sum, a1 * PI / sum, a2 * PI / sum];
        for corner_in_tri in 0..3 {
            let local_vertex = triangles[triangle_index][corner_in_tri];
            let interior_id = interior_index[local_vertex];
            if interior_id != usize::MAX {
                vertex_angle_sums[interior_id] += raw_angles[triangle_index][corner_in_tri];
                interior_corners[interior_id].push((triangle_index, corner_in_tri));
            }
        }
    }

    if interior_vertices.is_empty() {
        return Some((raw_angles, double_areas));
    }

    let angle_count = triangle_count * 3;
    let mut beta = vec![0.0_f64; angle_count];
    for triangle_index in 0..triangle_count {
        for corner_in_tri in 0..3 {
            let flat_index = triangle_index * 3 + corner_in_tri;
            let local_vertex = triangles[triangle_index][corner_in_tri];
            let interior_id = interior_index[local_vertex];
            let angle = raw_angles[triangle_index][corner_in_tri];
            beta[flat_index] = if interior_id != usize::MAX && vertex_angle_sums[interior_id] > 1e-12 {
                (angle * (2.0 * PI / vertex_angle_sums[interior_id])).clamp(ABF_ANGLE_MIN, ABF_ANGLE_MAX)
            } else {
                angle.clamp(ABF_ANGLE_MIN, ABF_ANGLE_MAX)
            };
        }
    }

    let mut inv_weight = vec![0.0_f64; angle_count];
    for index in 0..angle_count {
        inv_weight[index] = (beta[index] * beta[index]) * 0.5;
    }

    let row_count = triangle_count + interior_vertices.len() * 2;
    let mut alpha = beta.clone();

    for _step in 0..ABF_NEWTON_STEPS {
        let mut row_offsets = Vec::with_capacity(row_count + 1);
        let mut row_columns = Vec::with_capacity(triangle_count * 3 + angle_count * 3);
        let mut row_values = Vec::with_capacity(triangle_count * 3 + angle_count * 3);
        let mut residual = vec![0.0_f64; row_count];
        row_offsets.push(0);

        for triangle_index in 0..triangle_count {
            let base = triangle_index * 3;
            for offset in 0..3 {
                row_columns.push(base + offset);
                row_values.push(1.0);
            }
            residual[triangle_index] = PI - (alpha[base] + alpha[base + 1] + alpha[base + 2]);
            row_offsets.push(row_columns.len());
        }

        for (interior_id, corners_list) in interior_corners.iter().enumerate() {
            let planarity_row = triangle_count + interior_id * 2;
            let mut sum_angles = 0.0;
            for &(triangle_index, corner_in_tri) in corners_list {
                let col = triangle_index * 3 + corner_in_tri;
                row_columns.push(col);
                row_values.push(1.0);
                sum_angles += alpha[col];
            }
            residual[planarity_row] = 2.0 * PI - sum_angles;
            row_offsets.push(row_columns.len());

            let wheel_row = planarity_row + 1;
            let mut log_sine_sum = 0.0;
            for &(triangle_index, corner_in_tri) in corners_list {
                let left_col = triangle_index * 3 + (corner_in_tri + 1) % 3;
                let right_col = triangle_index * 3 + (corner_in_tri + 2) % 3;
                let left_angle = alpha[left_col];
                let right_angle = alpha[right_col];
                log_sine_sum += left_angle.sin().ln() - right_angle.sin().ln();
                let cot_left = (left_angle.cos() / left_angle.sin()).clamp(-1e4, 1e4);
                let cot_right = (right_angle.cos() / right_angle.sin()).clamp(-1e4, 1e4);
                row_columns.push(left_col);
                row_values.push(cot_left);
                row_columns.push(right_col);
                row_values.push(-cot_right);
            }
            residual[wheel_row] = -log_sine_sum;
            row_offsets.push(row_columns.len());
        }

        let constraint_norm_sq: f64 = residual.iter().map(|value| value * value).sum();
        if constraint_norm_sq < 1e-14 {
            break;
        }

        let mut gradient = vec![0.0_f64; angle_count];
        for index in 0..angle_count {
            gradient[index] = (alpha[index] - beta[index]) / inv_weight[index];
        }

        // Right-hand side of Schur complement: c - J * W^-1 * g = c - J * (alpha - beta)
        let mut right_side = vec![0.0_f64; row_count];
        let mut diag = vec![1e-9_f64; row_count];
        for row in 0..row_count {
            let mut dot = 0.0;
            let mut d_sum = 1e-9;
            for entry in row_offsets[row]..row_offsets[row + 1] {
                let col = row_columns[entry];
                let value = row_values[entry];
                dot += value * (alpha[col] - beta[col]);
                d_sum += value * value * inv_weight[col];
            }
            right_side[row] = -(residual[row] + dot);
            diag[row] = 1.0 / d_sum;
        }

        // Solve (J W^-1 J^T + 1e-9 I) lambda = right_side using preconditioned CG.
        let mut lambda = vec![0.0_f64; row_count];
        let mut cg_residual = right_side.clone();
        let mut cg_z: Vec<f64> = (0..row_count).map(|row| cg_residual[row] * diag[row]).collect();
        let mut cg_p = cg_z.clone();
        let mut rz: f64 = (0..row_count).map(|row| cg_residual[row] * cg_z[row]).sum();
        let mut scratch = vec![0.0_f64; angle_count];
        let mut ap = vec![0.0_f64; row_count];
        let cg_tol = rz * 1e-16 + 1e-24;

        for _cg_iter in 0..400 {
            if rz <= cg_tol {
                break;
            }
            scratch.fill(0.0);
            for row in 0..row_count {
                let p_val = cg_p[row];
                if p_val == 0.0 {
                    continue;
                }
                for entry in row_offsets[row]..row_offsets[row + 1] {
                    scratch[row_columns[entry]] += row_values[entry] * p_val;
                }
            }
            for (index, val) in scratch.iter_mut().enumerate() {
                *val *= inv_weight[index];
            }
            let mut pap = 0.0;
            for row in 0..row_count {
                let mut sum = 1e-9 * cg_p[row];
                for entry in row_offsets[row]..row_offsets[row + 1] {
                    sum += row_values[entry] * scratch[row_columns[entry]];
                }
                ap[row] = sum;
                pap += cg_p[row] * sum;
            }
            if pap <= 0.0 {
                break;
            }
            let step_alpha = rz / pap;
            for row in 0..row_count {
                lambda[row] += step_alpha * cg_p[row];
                cg_residual[row] -= step_alpha * ap[row];
                cg_z[row] = cg_residual[row] * diag[row];
            }
            let next_rz: f64 = (0..row_count).map(|row| cg_residual[row] * cg_z[row]).sum();
            let step_beta = next_rz / rz;
            for row in 0..row_count {
                cg_p[row] = cg_z[row] + step_beta * cg_p[row];
            }
            rz = next_rz;
        }

        // delta_alpha = -W^-1 * (g + J^T * lambda)
        let mut joint_grad = gradient;
        for row in 0..row_count {
            let lam = lambda[row];
            for entry in row_offsets[row]..row_offsets[row + 1] {
                joint_grad[row_columns[entry]] += row_values[entry] * lam;
            }
        }
        let mut delta_alpha = vec![0.0_f64; angle_count];
        let mut max_step = 1.0_f64;
        for index in 0..angle_count {
            let delta = -inv_weight[index] * joint_grad[index];
            if !delta.is_finite() {
                return None;
            }
            delta_alpha[index] = delta;
            if delta < -1e-12 {
                let limit = ((ABF_ANGLE_MIN - alpha[index]) / delta).min(1.0);
                if limit >= 0.0 && limit < max_step {
                    max_step = limit * 0.99;
                }
            } else if delta > 1e-12 {
                let limit = ((ABF_ANGLE_MAX - alpha[index]) / delta).min(1.0);
                if limit >= 0.0 && limit < max_step {
                    max_step = limit * 0.99;
                }
            }
        }
        if max_step < 1e-6 {
            break;
        }
        for index in 0..angle_count {
            alpha[index] = (alpha[index] + max_step * delta_alpha[index]).clamp(ABF_ANGLE_MIN, ABF_ANGLE_MAX);
        }
    }

    let mut out_angles = Vec::with_capacity(triangle_count);
    for triangle_index in 0..triangle_count {
        let base = triangle_index * 3;
        out_angles.push([alpha[base], alpha[base + 1], alpha[base + 2]]);
    }
    Some((out_angles, double_areas))
}

fn abf_plus_plus_map(
    mesh: &MeshData,
    description: &IslandDescription,
    triangles: &[[usize; 3]],
    initial: &[[f64; 2]],
    pin_a: usize,
    pin_b: usize,
) -> Option<Vec<[f64; 2]>> {
    let (angles, double_areas) = solve_abf_plus_plus_angles(mesh, description, triangles)?;
    let mut local_triangles = Vec::with_capacity(triangles.len());
    for (index, &vertices) in triangles.iter().enumerate() {
        let [a0, a1, a2] = angles[index];
        let double_area = double_areas[index];
        let ratio = a1.sin() / a2.sin().max(1e-8);
        let canonical_double_area = (ratio * a0.sin()).max(1e-8);
        let scale = (double_area / canonical_double_area).sqrt();
        let local = [
            [0.0, 0.0],
            [scale, 0.0],
            [scale * ratio * a0.cos(), scale * ratio * a0.sin()],
        ];
        local_triangles.push((vertices, local, 1.0 / double_area.sqrt()));
    }
    let solved = reconstruct_lscm_from_local_triangles(initial, pin_a, pin_b, &local_triangles);
    if solved.iter().any(|&[u, v]| !u.is_finite() || !v.is_finite()) {
        return None;
    }
    Some(solved)
}

fn count_flipped(points: &[[f64; 2]], triangles: &[[usize; 3]]) -> (usize, f64) {
    let mut uv_area = 0.0;
    for &[first, second, third] in triangles {
        uv_area += signed_area_2d(points[first], points[second], points[third]);
    }
    let sign = if uv_area < 0.0 { -1.0 } else { 1.0 };
    let mut flipped = 0usize;
    for &[first, second, third] in triangles {
        if signed_area_2d(points[first], points[second], points[third]) * sign < 0.0 {
            flipped += 1;
        }
    }
    (flipped, uv_area.abs())
}

fn flatten_island(
    mesh: &MeshData,
    island_faces: &[usize],
    corners: &mut DisjointSets,
    next_corner: &[usize],
    corner_edges: &[u32],
    seam: &[u8],
    face_normals: &[[f64; 3]],
    face_areas: &[f64],
    triangle_corners: &[u32],
    triangles_of_face: &[Vec<usize>],
    method: UvMethod,
    rotation_method: RotationMethod,
) -> (IslandDescription, Vec<[usize; 3]>, Vec<[f64; 2]>, usize, f64, f64) {
    let description = describe_island(mesh, island_faces, corners, next_corner, corner_edges, seam);
    let mut triangles: Vec<[usize; 3]> = Vec::new();
    let mut normal_sum = [0.0_f64; 3];
    let mut area = 0.0_f64;
    for &face in island_faces {
        area += face_areas[face];
        normal_sum[0] += face_normals[face][0] * face_areas[face];
        normal_sum[1] += face_normals[face][1] * face_areas[face];
        normal_sum[2] += face_normals[face][2] * face_areas[face];
        for &triangle in &triangles_of_face[face] {
            triangles.push([
                description.corner_local[&(triangle_corners[triangle * 3] as usize)],
                description.corner_local[&(triangle_corners[triangle * 3 + 1] as usize)],
                description.corner_local[&(triangle_corners[triangle * 3 + 2] as usize)],
            ]);
        }
    }

    let initial = planar_projection(mesh, &description, normalize3(normal_sum));
    let mut points = if initial.len() < 3 || !description.is_disk {
        initial.clone()
    } else {
        let (pin_a, pin_b) = select_conformal_pins(mesh, &description, &initial);
        let local_3d = build_3d_local_triangles(mesh, &description, &triangles);
        let conformal = reconstruct_lscm_from_local_triangles(&initial, pin_a, pin_b, &local_3d);
        if method == UvMethod::AngleBased {
            if let Some(abf_points) = abf_plus_plus_map(mesh, &description, &triangles, &initial, pin_a, pin_b) {
                let (conformal_flips, _) = count_flipped(&conformal, &triangles);
                let (abf_flips, _) = count_flipped(&abf_points, &triangles);
                if abf_flips <= conformal_flips {
                    abf_points
                } else {
                    conformal
                }
            } else {
                conformal
            }
        } else {
            conformal
        }
    };

    let mut uv_area = 0.0;
    for &[first, second, third] in &triangles {
        uv_area += signed_area_2d(points[first], points[second], points[third]);
    }
    if uv_area < 0.0 {
        for point in &mut points {
            point[0] = -point[0];
        }
        uv_area = -uv_area;
    }
    let scale_to_area = if uv_area > 0.0 { (area / uv_area).sqrt() } else { 1.0 };
    for point in &mut points {
        point[0] *= scale_to_area;
        point[1] *= scale_to_area;
    }
    if matches!(rotation_method, RotationMethod::AxisAligned | RotationMethod::Any) {
        let angle = min_area_box_angle(&points);
        points = rotate_points(&points, angle);
    }

    let mut flipped = 0usize;
    let mut distortion = 0.0_f64;
    for &[first, second, third] in &triangles {
        let area_2d = signed_area_2d(points[first], points[second], points[third]);
        let point_a = position_of(&mesh.positions, description.vertex_of_local[first]);
        let point_b = position_of(&mesh.positions, description.vertex_of_local[second]);
        let point_c = position_of(&mesh.positions, description.vertex_of_local[third]);
        let area_3d = length3(cross3(subtract3(point_b, point_a), subtract3(point_c, point_a))) * 0.5;
        if area_2d < 0.0 {
            flipped += 1;
        }
        if area_3d > 0.0 {
            distortion += ((area_2d.abs() / area_3d) - 1.0).abs() * area_3d;
        }
    }
    let distortion_mean = if area > 0.0 { distortion / area } else { 0.0 };
    (description, triangles, points, flipped, distortion_mean, area)
}

#[derive(Clone)]
struct PackIslandInput {
    points: Vec<[f64; 2]>,
    triangles: Vec<[usize; 3]>,
}

struct PlacedIslandLayout {
    rotated_points: Vec<[f64; 2]>,
    offset: [f64; 2],
}

fn shelf_layout(boxes: &[Box2D], order: &[usize], row_width: f64, gap: f64) -> (Vec<[f64; 2]>, f64) {
    let mut offsets = vec![[0.0, 0.0]; order.len()];
    let mut cursor_x = 0.0;
    let mut cursor_y = 0.0;
    let mut row_height = 0.0_f64;
    let mut layout_width = 0.0_f64;
    for &item in order {
        let current = boxes[item];
        if cursor_x > 0.0 && cursor_x + current.width > row_width {
            cursor_x = 0.0;
            cursor_y += row_height + gap;
            row_height = 0.0;
        }
        offsets[item] = [cursor_x - current.minimum_x, cursor_y - current.minimum_y];
        cursor_x += current.width + gap;
        row_height = row_height.max(current.height);
        layout_width = layout_width.max(cursor_x - gap);
    }
    let extent = layout_width.max(cursor_y + row_height).max(1e-12);
    (offsets, extent)
}

fn pack_aabb_skyline(
    islands: &[PackIslandInput],
    margin: f64,
    rotation_method: RotationMethod,
) -> (Vec<PlacedIslandLayout>, f64) {
    let mut working_points: Vec<Vec<[f64; 2]>> = islands
        .iter()
        .map(|item| {
            let mut pts = if rotation_method == RotationMethod::Any {
                let angle = min_area_box_angle(&item.points);
                rotate_points(&item.points, angle)
            } else {
                item.points.clone()
            };
            if matches!(
                rotation_method,
                RotationMethod::AxisAligned | RotationMethod::Cardinal | RotationMethod::Any
            ) {
                let box_2d = bounds_2d(&pts);
                if box_2d.height > box_2d.width {
                    pts = pts.into_iter().map(|[u, v]| [v, -u]).collect();
                }
            }
            pts
        })
        .collect();
    let boxes: Vec<Box2D> = working_points.iter().map(|pts| bounds_2d(pts)).collect();
    let mut order: Vec<usize> = (0..islands.len()).collect();
    order.sort_by(|&left, &right| {
        boxes[right]
            .height
            .total_cmp(&boxes[left].height)
            .then_with(|| boxes[right].width.total_cmp(&boxes[left].width))
            .then_with(|| left.cmp(&right))
    });
    let total_box_area: f64 = boxes
        .iter()
        .map(|entry| entry.width.max(1e-9) * entry.height.max(1e-9))
        .sum();
    let widest = boxes.iter().map(|entry| entry.width).fold(0.0_f64, f64::max);
    let initial_gap = margin * total_box_area.sqrt() * 1.2;

    let mut best_offsets = vec![[0.0, 0.0]; islands.len()];
    let mut best_extent = f64::INFINITY;
    for step in 0..=24 {
        let factor = 0.6 + (step as f64) * 0.1;
        let target_width = widest.max(total_box_area.sqrt() * factor);
        let (offsets, extent) = shelf_layout(&boxes, &order, target_width, initial_gap);
        if extent < best_extent {
            best_extent = extent;
            best_offsets = offsets;
        }
    }

    let layouts = working_points
        .drain(..)
        .enumerate()
        .map(|(index, rotated_points)| PlacedIslandLayout {
            rotated_points,
            offset: best_offsets[index],
        })
        .collect();
    (layouts, best_extent)
}

#[inline]
fn point_to_segment_distance_sq(point: [f64; 2], seg_a: [f64; 2], seg_b: [f64; 2]) -> f64 {
    let edge_x = seg_b[0] - seg_a[0];
    let edge_y = seg_b[1] - seg_a[1];
    let length_sq = edge_x * edge_x + edge_y * edge_y;
    if length_sq <= 1e-24 {
        let delta_x = point[0] - seg_a[0];
        let delta_y = point[1] - seg_a[1];
        return delta_x * delta_x + delta_y * delta_y;
    }
    let t = (((point[0] - seg_a[0]) * edge_x + (point[1] - seg_a[1]) * edge_y) / length_sq).clamp(0.0, 1.0);
    let delta_x = point[0] - (seg_a[0] + t * edge_x);
    let delta_y = point[1] - (seg_a[1] + t * edge_y);
    delta_x * delta_x + delta_y * delta_y
}

#[inline]
fn segments_intersect(a0: [f64; 2], a1: [f64; 2], b0: [f64; 2], b1: [f64; 2]) -> bool {
    let orient = |origin: [f64; 2], first: [f64; 2], second: [f64; 2]| -> f64 {
        (first[0] - origin[0]) * (second[1] - origin[1])
            - (first[1] - origin[1]) * (second[0] - origin[0])
    };
    let d1 = orient(b0, b1, a0);
    let d2 = orient(b0, b1, a1);
    let d3 = orient(a0, a1, b0);
    let d4 = orient(a0, a1, b1);
    if ((d1 > 1e-12 && d2 < -1e-12) || (d1 < -1e-12 && d2 > 1e-12))
        && ((d3 > 1e-12 && d4 < -1e-12) || (d3 < -1e-12 && d4 > 1e-12))
    {
        return true;
    }
    let on_segment = |p: [f64; 2], q: [f64; 2], r: [f64; 2]| -> bool {
        r[0] >= p[0].min(q[0]) - 1e-12
            && r[0] <= p[0].max(q[0]) + 1e-12
            && r[1] >= p[1].min(q[1]) - 1e-12
            && r[1] <= p[1].max(q[1]) + 1e-12
    };
    (d1.abs() <= 1e-12 && on_segment(b0, b1, a0))
        || (d2.abs() <= 1e-12 && on_segment(b0, b1, a1))
        || (d3.abs() <= 1e-12 && on_segment(a0, a1, b0))
        || (d4.abs() <= 1e-12 && on_segment(a0, a1, b1))
}

#[inline]
fn segment_distance_sq(a0: [f64; 2], a1: [f64; 2], b0: [f64; 2], b1: [f64; 2]) -> f64 {
    if segments_intersect(a0, a1, b0, b1) {
        return 0.0;
    }
    point_to_segment_distance_sq(a0, b0, b1)
        .min(point_to_segment_distance_sq(a1, b0, b1))
        .min(point_to_segment_distance_sq(b0, a0, a1))
        .min(point_to_segment_distance_sq(b1, a0, a1))
}

#[inline]
fn point_in_triangle_exact(point: [f64; 2], tri: [[f64; 2]; 3]) -> bool {
    let sign = |p0: [f64; 2], p1: [f64; 2], p2: [f64; 2]| -> f64 {
        (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0])
    };
    let s0 = sign(tri[0], tri[1], point);
    let s1 = sign(tri[1], tri[2], point);
    let s2 = sign(tri[2], tri[0], point);
    let has_neg = s0 < -1e-12 || s1 < -1e-12 || s2 < -1e-12;
    let has_pos = s0 > 1e-12 || s1 > 1e-12 || s2 > 1e-12;
    !(has_neg && has_pos)
}

#[inline]
fn triangle_pair_separated(
    tri_a: [[f64; 2]; 3],
    tri_b: [[f64; 2]; 3],
    offset_a: [f64; 2],
    offset_b: [f64; 2],
    gap: f64,
    gap_sq: f64,
) -> bool {
    let shift = |tri: [[f64; 2]; 3], off: [f64; 2]| -> [[f64; 2]; 3] {
        [
            [tri[0][0] + off[0], tri[0][1] + off[1]],
            [tri[1][0] + off[0], tri[1][1] + off[1]],
            [tri[2][0] + off[0], tri[2][1] + off[1]],
        ]
    };
    let a = shift(tri_a, offset_a);
    let b = shift(tri_b, offset_b);
    let min_ax = a[0][0].min(a[1][0]).min(a[2][0]);
    let max_ax = a[0][0].max(a[1][0]).max(a[2][0]);
    let min_bx = b[0][0].min(b[1][0]).min(b[2][0]);
    let max_bx = b[0][0].max(b[1][0]).max(b[2][0]);
    if max_ax + gap <= min_bx || max_bx + gap <= min_ax {
        return true;
    }
    let min_ay = a[0][1].min(a[1][1]).min(a[2][1]);
    let max_ay = a[0][1].max(a[1][1]).max(a[2][1]);
    let min_by = b[0][1].min(b[1][1]).min(b[2][1]);
    let max_by = b[0][1].max(b[1][1]).max(b[2][1]);
    if max_ay + gap <= min_by || max_by + gap <= min_ay {
        return true;
    }
    for i in 0..3 {
        if point_in_triangle_exact(a[i], b) || point_in_triangle_exact(b[i], a) {
            return false;
        }
    }
    for i in 0..3 {
        let a0 = a[i];
        let a1 = a[(i + 1) % 3];
        for j in 0..3 {
            let b0 = b[j];
            let b1 = b[(j + 1) % 3];
            if segment_distance_sq(a0, a1, b0, b1) < gap_sq {
                return false;
            }
        }
    }
    true
}

fn convex_polygons_separated(
    hull_a: &[[f64; 2]],
    hull_b: &[[f64; 2]],
    offset_a: [f64; 2],
    offset_b: [f64; 2],
    gap: f64,
    gap_sq: f64,
) -> bool {
    if hull_a.len() < 3 || hull_b.len() < 3 {
        return true;
    }
    let shifted_a: Vec<[f64; 2]> = hull_a
        .iter()
        .map(|&[x, y]| [x + offset_a[0], y + offset_a[1]])
        .collect();
    let shifted_b: Vec<[f64; 2]> = hull_b
        .iter()
        .map(|&[x, y]| [x + offset_b[0], y + offset_b[1]])
        .collect();

    let project_axis = |poly_first: &[[f64; 2]], poly_second: &[[f64; 2]], normal: [f64; 2]| -> f64 {
        let mut min_1 = f64::INFINITY;
        let mut max_1 = f64::NEG_INFINITY;
        for &[x, y] in poly_first {
            let proj = x * normal[0] + y * normal[1];
            min_1 = min_1.min(proj);
            max_1 = max_1.max(proj);
        }
        let mut min_2 = f64::INFINITY;
        let mut max_2 = f64::NEG_INFINITY;
        for &[x, y] in poly_second {
            let proj = x * normal[0] + y * normal[1];
            min_2 = min_2.min(proj);
            max_2 = max_2.max(proj);
        }
        (min_2 - max_1).max(min_1 - max_2)
    };

    let mut sat_separated = false;
    for (source, other) in [(&shifted_a, &shifted_b), (&shifted_b, &shifted_a)] {
        for i in 0..source.len() {
            let current = source[i];
            let next = source[(i + 1) % source.len()];
            let edge_x = next[0] - current[0];
            let edge_y = next[1] - current[1];
            let len = edge_x.hypot(edge_y);
            if len <= 1e-12 {
                continue;
            }
            let axis_gap = project_axis(source, other, [-edge_y / len, edge_x / len]);
            if axis_gap >= gap {
                return true;
            }
            if axis_gap > 0.0 {
                sat_separated = true;
            }
        }
    }
    if !sat_separated {
        return false;
    }
    if gap <= 1e-12 {
        return true;
    }
    for i in 0..shifted_a.len() {
        let a0 = shifted_a[i];
        let a1 = shifted_a[(i + 1) % shifted_a.len()];
        for j in 0..shifted_b.len() {
            let b0 = shifted_b[j];
            let b1 = shifted_b[(j + 1) % shifted_b.len()];
            if segment_distance_sq(a0, a1, b0, b1) < gap_sq {
                return false;
            }
        }
    }
    true
}

#[derive(Clone)]
struct RotatedCandidate {
    points: Vec<[f64; 2]>,
    width: f64,
    height: f64,
    hull: Vec<[f64; 2]>,
    triangles: Vec<[[f64; 2]; 3]>,
}

struct PlacedExactIsland {
    candidate: RotatedCandidate,
    offset: [f64; 2],
}

fn build_rotated_candidate(
    points: &[[f64; 2]],
    triangle_indices: &[[usize; 3]],
    angle: f64,
    shape: PackShape,
) -> RotatedCandidate {
    let rotated = rotate_points(points, angle);
    let box_2d = bounds_2d(&rotated);
    let normalized: Vec<[f64; 2]> = rotated
        .into_iter()
        .map(|[x, y]| [x - box_2d.minimum_x, y - box_2d.minimum_y])
        .collect();
    let hull = if shape == PackShape::Convex {
        convex_hull_2d(&normalized)
    } else {
        Vec::new()
    };
    let triangles = if shape == PackShape::Concave {
        triangle_indices
            .iter()
            .filter_map(|&[a, b, c]| {
                let pa = normalized[a];
                let pb = normalized[b];
                let pc = normalized[c];
                if signed_area_2d(pa, pb, pc).abs() > 1e-14 {
                    Some([pa, pb, pc])
                } else {
                    None
                }
            })
            .collect()
    } else {
        Vec::new()
    };
    RotatedCandidate {
        points: normalized,
        width: box_2d.width,
        height: box_2d.height,
        hull,
        triangles,
    }
}

fn candidate_rotations(
    item: &PackIslandInput,
    rotation_method: RotationMethod,
    shape: PackShape,
) -> Vec<RotatedCandidate> {
    let base_points = if rotation_method == RotationMethod::Any {
        let angle = min_area_box_angle(&item.points);
        rotate_points(&item.points, angle)
    } else {
        item.points.clone()
    };
    let angles: &[f64] = match rotation_method {
        RotationMethod::None => &[0.0],
        RotationMethod::AxisAligned => &[0.0, PI * 0.5],
        RotationMethod::Cardinal => &[0.0, PI * 0.5, PI, PI * 1.5],
        RotationMethod::Any => &[
            0.0,
            PI * 0.25,
            PI * 0.5,
            PI * 0.75,
            PI,
            PI * 1.25,
            PI * 1.5,
            PI * 1.75,
        ],
    };
    let mut out = Vec::with_capacity(angles.len());
    for &angle in angles {
        out.push(build_rotated_candidate(&base_points, &item.triangles, angle, shape));
    }
    if rotation_method == RotationMethod::AxisAligned && out.len() == 2 && out[1].height < out[0].height {
        out.swap(0, 1);
    }
    out
}

fn exact_island_clear(
    placed: &[PlacedExactIsland],
    candidate: &RotatedCandidate,
    offset: [f64; 2],
    container_side: f64,
    gap: f64,
    gap_sq: f64,
    shape: PackShape,
) -> bool {
    if offset[0] < -1e-9
        || offset[1] < -1e-9
        || offset[0] + candidate.width > container_side + 1e-9
        || offset[1] + candidate.height > container_side + 1e-9
    {
        return false;
    }
    for existing in placed {
        if offset[0] + candidate.width + gap <= existing.offset[0]
            || existing.offset[0] + existing.candidate.width + gap <= offset[0]
            || offset[1] + candidate.height + gap <= existing.offset[1]
            || existing.offset[1] + existing.candidate.height + gap <= offset[1]
        {
            continue;
        }
        match shape {
            PackShape::Aabb => return false,
            PackShape::Convex => {
                if !convex_polygons_separated(
                    &candidate.hull,
                    &existing.candidate.hull,
                    offset,
                    existing.offset,
                    gap,
                    gap_sq,
                ) {
                    return false;
                }
            }
            PackShape::Concave => {
                for &tri_a in &candidate.triangles {
                    for &tri_b in &existing.candidate.triangles {
                        if !triangle_pair_separated(
                            tri_a,
                            tri_b,
                            offset,
                            existing.offset,
                            gap,
                            gap_sq,
                        ) {
                            return false;
                        }
                    }
                }
            }
        }
    }
    true
}

fn try_pack_exact_square(
    island_rotations: &[Vec<RotatedCandidate>],
    order: &[usize],
    container_side: f64,
    gap: f64,
    shape: PackShape,
) -> Option<Vec<PlacedIslandLayout>> {
    let gap_sq = gap * gap;
    let cell = (container_side / (BITMASK_GRID as f64)).max(1e-9);
    let mut placed: Vec<PlacedExactIsland> = Vec::with_capacity(order.len());
    let mut result_layouts: Vec<Option<PlacedIslandLayout>> = (0..order.len()).map(|_| None).collect();

    for &island_index in order {
        let candidates = &island_rotations[island_index];
        let mut chosen: Option<(usize, [f64; 2])> = None;

        'rotations: for (rotation_index, candidate) in candidates.iter().enumerate() {
            let max_x = container_side - candidate.width;
            let max_y = container_side - candidate.height;
            if max_x < -1e-9 || max_y < -1e-9 {
                continue;
            }
            let clamp_max_x = max_x.max(0.0);
            let clamp_max_y = max_y.max(0.0);

            // Build bounded candidate X and Y anchors from existing bounds, notch vertices, and uniform grid.
            let mut x_anchors = vec![0.0_f64, clamp_max_x];
            let mut y_anchors = vec![0.0_f64, clamp_max_y];
            for existing in &placed {
                let ex_x = existing.offset[0];
                let ex_y = existing.offset[1];
                let push_x = ex_x + existing.candidate.width + gap;
                let push_y = ex_y + existing.candidate.height + gap;
                if push_x <= clamp_max_x + 1e-9 {
                    x_anchors.push(push_x.min(clamp_max_x));
                }
                if push_y <= clamp_max_y + 1e-9 {
                    y_anchors.push(push_y.min(clamp_max_y));
                }
                let ex_stride = (existing.candidate.points.len() / 16).max(1);
                for ex_pt in existing.candidate.points.iter().step_by(ex_stride) {
                    let next_x = ex_x + ex_pt[0] + gap;
                    let next_y = ex_y + ex_pt[1] + gap;
                    if next_x >= 0.0 && next_x <= clamp_max_x {
                        x_anchors.push(next_x);
                    }
                    if next_y >= 0.0 && next_y <= clamp_max_y {
                        y_anchors.push(next_y);
                    }
                }
            }
            let grid_steps = 24usize;
            for step in 0..=grid_steps {
                let ratio = step as f64 / grid_steps as f64;
                x_anchors.push((ratio * clamp_max_x).min(clamp_max_x));
                y_anchors.push((ratio * clamp_max_y).min(clamp_max_y));
            }
            let min_spacing = (container_side / 44.0).max(1e-5);
            let dedup = |values: &mut Vec<f64>| {
                values.sort_by(|left, right| left.total_cmp(right));
                let mut write = 0usize;
                for read in 0..values.len() {
                    if write == 0 || (values[read] - values[write - 1]).abs() > min_spacing {
                        values[write] = values[read];
                        write += 1;
                    }
                }
                values.truncate(write);
            };
            dedup(&mut x_anchors);
            dedup(&mut y_anchors);

            // Bottom-left search: iterate y ascending, then x ascending.
            'search: for &y in &y_anchors {
                for &x in &x_anchors {
                    if exact_island_clear(&placed, candidate, [x, y], container_side, gap, gap_sq, shape) {
                        // Slide left & down via binary search for tight bottom-left hug.
                        let mut low_y = 0.0;
                        let mut high_y = y;
                        for _ in 0..6 {
                            let mid_y = 0.5 * (low_y + high_y);
                            if exact_island_clear(&placed, candidate, [x, mid_y], container_side, gap, gap_sq, shape) {
                                high_y = mid_y;
                            } else {
                                low_y = mid_y;
                            }
                        }
                        let mut low_x = 0.0;
                        let mut high_x = x;
                        for _ in 0..6 {
                            let mid_x = 0.5 * (low_x + high_x);
                            if exact_island_clear(&placed, candidate, [mid_x, high_y], container_side, gap, gap_sq, shape) {
                                high_x = mid_x;
                            } else {
                                low_x = mid_x;
                            }
                        }
                        let _ = cell;
                        chosen = Some((rotation_index, [high_x, high_y]));
                        break 'search;
                    }
                }
            }
            if chosen.is_some() {
                break 'rotations;
            }
        }

        let (rotation_index, offset) = chosen?;
        let candidate = candidates[rotation_index].clone();
        result_layouts[island_index] = Some(PlacedIslandLayout {
            rotated_points: candidate.points.clone(),
            offset,
        });
        placed.push(PlacedExactIsland { candidate, offset });
    }

    Some(result_layouts.into_iter().map(|entry| entry.unwrap()).collect())
}

fn pack_islands_2d(
    islands: &[PackIslandInput],
    margin: f64,
    shape: PackShape,
    rotation_method: RotationMethod,
) -> (Vec<PlacedIslandLayout>, f64) {
    if islands.is_empty() {
        return (Vec::new(), 1.0);
    }
    let (aabb_layouts, aabb_extent) = pack_aabb_skyline(islands, margin, rotation_method);
    if shape == PackShape::Aabb || islands.len() <= 1 {
        let scale = (1.0 - 2.0 * margin) / aabb_extent;
        return (aabb_layouts, scale);
    }

    let island_areas: Vec<f64> = islands
        .iter()
        .map(|item| {
            let mut sum = 0.0;
            for &[a, b, c] in &item.triangles {
                sum += signed_area_2d(item.points[a], item.points[b], item.points[c]).abs();
            }
            sum
        })
        .collect();
    let total_shape_area: f64 = island_areas.iter().sum();
    let mut order: Vec<usize> = (0..islands.len()).collect();
    order.sort_by(|&left, &right| {
        island_areas[right]
            .total_cmp(&island_areas[left])
            .then_with(|| left.cmp(&right))
    });

    let island_rotations: Vec<Vec<RotatedCandidate>> = islands
        .iter()
        .map(|item| candidate_rotations(item, rotation_method, shape))
        .collect();

    let min_possible = total_shape_area.sqrt().max(
        island_rotations
            .iter()
            .filter_map(|candidates| {
                candidates
                    .iter()
                    .map(|candidate| candidate.width.min(candidate.height))
                    .min_by(f64::total_cmp)
            })
            .fold(0.0_f64, f64::max),
    );
    let mut high = aabb_extent * 1.05;
    let mut low = min_possible.min(high);
    let mut best_exact: Option<(Vec<PlacedIslandLayout>, f64)> = None;

    let margin_ratio = if margin > 0.0 {
        margin / (1.0 - 2.0 * margin).max(1e-6)
    } else {
        0.0
    };
    // Verify upper bound or tighten down cleanly via binary search.
    for _step in 0..10 {
        let mid = 0.5 * (low + high);
        let gap = mid * margin_ratio;
        if let Some(candidate_layout) = try_pack_exact_square(&island_rotations, &order, mid, gap, shape) {
            best_exact = Some((candidate_layout, mid));
            high = mid;
        } else {
            low = mid;
        }
    }

    if let Some((layouts, extent)) = best_exact {
        if extent <= aabb_extent + 1e-9 {
            return (layouts, (1.0 - 2.0 * margin) / extent);
        }
    }
    (aabb_layouts, (1.0 - 2.0 * margin) / aabb_extent)
}

fn with_uv_and_optional_seam(
    mesh: &MeshData,
    uv: Vec<f32>,
    seam: Option<&[u8]>,
) -> MeshData {
    let mut attributes = MeshAttributes::default();
    attributes.point = mesh.attributes.point.clone();
    attributes.face = mesh.attributes.face.clone();
    attributes.edge = mesh
        .attributes
        .edge
        .iter()
        .filter(|col| seam.is_none() || col.name != EDGE_ATTR_SEAM)
        .cloned()
        .collect();
    if let Some(seam_data) = seam {
        attributes.edge.push(AttributeColumn {
            name: EDGE_ATTR_SEAM.to_string(),
            size: 1,
            buffer: AttributeBuffer::Uint8(seam_data.to_vec()),
        });
    }
    attributes.corner = mesh
        .attributes
        .corner
        .iter()
        .filter(|col| col.name != "uv")
        .cloned()
        .collect();
    attributes.corner.push(AttributeColumn {
        name: "uv".to_string(),
        size: 2,
        buffer: AttributeBuffer::Float32(uv),
    });

    MeshData {
        positions: mesh.positions.clone(),
        face_offsets: mesh.face_offsets.clone(),
        corner_vertices: mesh.corner_vertices.clone(),
        edge_vertices: mesh.edge_vertices.clone(),
        corner_edges: mesh.corner_edges.clone(),
        attributes,
    }
}

pub fn unwrap_uv(
    mesh: &MeshData,
    seam_mask: &[u8],
    method: UvMethod,
    margin: f64,
    max_distortion: f64,
    pack_shape: PackShape,
    rotation_method: RotationMethod,
) -> Result<UvUnwrapResult, String> {
    if !margin.is_finite() || !(0.0..=MAX_UV_MARGIN).contains(&margin) {
        return Err(format!("unwrapUv margin must be between 0 and {MAX_UV_MARGIN}, got {margin}."));
    }
    if !max_distortion.is_finite() || !(0.0..=100.0).contains(&max_distortion) {
        return Err(format!("unwrapUv maxDistortion must be between 0 and 100, got {max_distortion}."));
    }

    let (edge_vertices, corner_edges) = if !mesh.edge_vertices.is_empty() && mesh.corner_edges.len() == mesh.corner_count() {
        (mesh.edge_vertices.clone(), mesh.corner_edges.clone())
    } else {
        derive_edges(mesh.vertex_count(), &mesh.face_offsets, &mesh.corner_vertices)
    };
    let edge_count = edge_vertices.len() / 2;
    if seam_mask.len() != edge_count {
        return Err(format!("Expected {edge_count} seam mask entries, got {}.", seam_mask.len()));
    }
    let mut seam: Vec<u8> = seam_mask.iter().map(|&flag| u8::from(flag != 0)).collect();
    let seam_edges: usize = seam.iter().map(|&flag| usize::from(flag != 0)).sum();

    let corner_count = mesh.corner_count();
    let face_count = mesh.face_count();
    let mut next_corner = vec![0usize; corner_count];
    let mut face_of_corner = vec![0usize; corner_count];
    for face in 0..face_count {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        for corner in start..end {
            next_corner[corner] = if corner + 1 == end { start } else { corner + 1 };
            face_of_corner[corner] = face;
        }
    }
    let mut edge_corners: Vec<Vec<usize>> = vec![Vec::with_capacity(2); edge_count];
    for (corner, &edge) in corner_edges.iter().enumerate() {
        edge_corners[edge as usize].push(corner);
    }

    let (triangle_corners, triangle_faces) = triangulate_mesh_with_faces(mesh)?;
    let (face_normals, face_areas) = compute_face_normals_and_areas(mesh, &triangle_corners, &triangle_faces);
    let mut triangles_of_face: Vec<Vec<usize>> = vec![Vec::new(); face_count];
    for (triangle_index, &face) in triangle_faces.iter().enumerate() {
        triangles_of_face[face].push(triangle_index);
    }

    let (mut initial_corners, initial_islands) =
        groups_and_islands(mesh, &seam, &edge_corners, &next_corner, &face_of_corner);
    let closed_islands: Vec<Vec<usize>> = initial_islands
        .into_iter()
        .filter(|island_faces| {
            describe_island(
                mesh,
                island_faces,
                &mut initial_corners,
                &next_corner,
                &corner_edges,
                &seam,
            )
            .loops
            .is_empty()
        })
        .collect();
    let mut chart_edges = if !closed_islands.is_empty() {
        let refs: Vec<&[usize]> = closed_islands.iter().map(|list| list.as_slice()).collect();
        split_into_axis_charts(mesh, &refs, &mut seam, &edge_corners, &face_of_corner, &face_normals)
    } else {
        0
    };
    let mut cut_edges = cut_to_disks(
        mesh,
        &mut seam,
        &edge_vertices,
        &edge_corners,
        &corner_edges,
        &next_corner,
        &face_of_corner,
    );

    let flatten_all = |seam_ref: &[u8]| {
        let (mut corners, islands) =
            groups_and_islands(mesh, seam_ref, &edge_corners, &next_corner, &face_of_corner);
        islands
            .into_iter()
            .map(|island_faces| {
                let flattened = flatten_island(
                    mesh,
                    &island_faces,
                    &mut corners,
                    &next_corner,
                    &corner_edges,
                    seam_ref,
                    &face_normals,
                    &face_areas,
                    &triangle_corners,
                    &triangles_of_face,
                    method,
                    rotation_method,
                );
                (island_faces, flattened)
            })
            .collect::<Vec<_>>()
    };

    let mut placed = flatten_all(&seam);
    let poor: Vec<&[usize]> = placed
        .iter()
        .filter_map(|(island_faces, (description, _, _, flipped, distortion, _))| {
            if !description.is_disk || *flipped > 0 || *distortion > max_distortion {
                Some(island_faces.as_slice())
            } else {
                None
            }
        })
        .collect();
    if !poor.is_empty() {
        let split_edges =
            split_into_axis_charts(mesh, &poor, &mut seam, &edge_corners, &face_of_corner, &face_normals);
        chart_edges += split_edges;
        if split_edges > 0 {
            cut_edges += cut_to_disks(
                mesh,
                &mut seam,
                &edge_vertices,
                &edge_corners,
                &corner_edges,
                &next_corner,
                &face_of_corner,
            );
            placed = flatten_all(&seam);
        }
    }

    let island_count = placed.len();
    let flat_islands = placed
        .iter()
        .filter(|(_, (description, _, _, _, _, _))| !description.is_disk)
        .count();

    let pack_inputs: Vec<PackIslandInput> = placed
        .iter()
        .map(|(_, (_, triangles, points, _, _, _))| PackIslandInput {
            points: points.clone(),
            triangles: triangles.clone(),
        })
        .collect();
    let (packed_layouts, pack_scale) = pack_islands_2d(&pack_inputs, margin, pack_shape, rotation_method);

    let mut uv = vec![0.0_f32; corner_count * 2];
    let mut flipped = 0usize;
    let mut uv_area_total = 0.0_f64;
    let mut mesh_area_total = 0.0_f64;
    let mut triangle_ratios: Vec<(f64, f64)> = Vec::new();

    for (index, (island_faces, (description, triangles, _, _, _, _))) in placed.iter().enumerate() {
        let layout = &packed_layouts[index];
        let final_points: Vec<[f64; 2]> = layout
            .rotated_points
            .iter()
            .map(|&[u, v]| {
                [
                    margin + (u + layout.offset[0]) * pack_scale,
                    margin + (v + layout.offset[1]) * pack_scale,
                ]
            })
            .collect();
        for &face in island_faces {
            let start = mesh.face_offsets[face] as usize;
            let end = mesh.face_offsets[face + 1] as usize;
            for corner in start..end {
                let point = final_points[description.corner_local[&corner]];
                uv[corner * 2] = point[0] as f32;
                uv[corner * 2 + 1] = point[1] as f32;
            }
        }
        for &[first, second, third] in triangles {
            let area_2d = signed_area_2d(final_points[first], final_points[second], final_points[third]);
            let point_a = position_of(&mesh.positions, description.vertex_of_local[first]);
            let point_b = position_of(&mesh.positions, description.vertex_of_local[second]);
            let point_c = position_of(&mesh.positions, description.vertex_of_local[third]);
            let area_3d = length3(cross3(subtract3(point_b, point_a), subtract3(point_c, point_a))) * 0.5;
            if area_2d < 0.0 {
                flipped += 1;
            }
            uv_area_total += area_2d.abs();
            mesh_area_total += area_3d;
            triangle_ratios.push((area_2d.abs(), area_3d));
        }
    }

    let global_ratio = if mesh_area_total > 0.0 {
        uv_area_total / mesh_area_total
    } else {
        1.0
    };
    let mut total_distortion = 0.0_f64;
    for (area_2d, area_3d) in triangle_ratios {
        if area_3d > 0.0 {
            total_distortion += (area_2d / (area_3d * global_ratio) - 1.0).abs() * area_3d;
        }
    }
    let area_distortion = if mesh_area_total > 0.0 {
        total_distortion / mesh_area_total
    } else {
        0.0
    };

    Ok(UvUnwrapResult {
        mesh: with_uv_and_optional_seam(mesh, uv, Some(&seam)),
        islands: island_count,
        seam_edges,
        cut_edges,
        chart_edges,
        flat_islands,
        flipped,
        area_distortion,
        utilization: uv_area_total,
    })
}

pub fn pack_uv_islands(
    mesh: &MeshData,
    margin: f64,
    pack_shape: PackShape,
    rotation_method: RotationMethod,
) -> Result<UvPackResult, String> {
    if !margin.is_finite() || !(0.0..=MAX_UV_MARGIN).contains(&margin) {
        return Err(format!("packUvIslands margin must be between 0 and {MAX_UV_MARGIN}, got {margin}."));
    }
    let uv_source = mesh
        .attributes
        .corner
        .iter()
        .find(|column| column.name == "uv" && column.size == 2)
        .and_then(|column| match &column.buffer {
            AttributeBuffer::Float32(values) => Some(values),
            _ => None,
        })
        .ok_or_else(|| {
            "the mesh has no uv to pack. Put uv_unwrap, or uv_project with pack false, before uv_pack.".to_string()
        })?;

    let (edge_vertices, corner_edges) = if !mesh.edge_vertices.is_empty() && mesh.corner_edges.len() == mesh.corner_count() {
        (mesh.edge_vertices.clone(), mesh.corner_edges.clone())
    } else {
        derive_edges(mesh.vertex_count(), &mesh.face_offsets, &mesh.corner_vertices)
    };
    let edge_count = edge_vertices.len() / 2;
    let face_count = mesh.face_count();
    let corner_count = mesh.corner_count();

    let mut next_corner = vec![0usize; corner_count];
    let mut face_of_corner = vec![0usize; corner_count];
    for face in 0..face_count {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        for corner in start..end {
            next_corner[corner] = if corner + 1 == end { start } else { corner + 1 };
            face_of_corner[corner] = face;
        }
    }
    let mut edge_corners: Vec<Vec<usize>> = vec![Vec::with_capacity(2); edge_count];
    for (corner, &edge) in corner_edges.iter().enumerate() {
        edge_corners[edge as usize].push(corner);
    }

    let same_uv = |left: usize, right: usize| -> bool {
        (uv_source[left * 2] - uv_source[right * 2]).abs() <= SAME_UV_TOLERANCE
            && (uv_source[left * 2 + 1] - uv_source[right * 2 + 1]).abs() <= SAME_UV_TOLERANCE
    };
    let mut face_sets = DisjointSets::new(face_count);
    for corners_on_edge in &edge_corners {
        if corners_on_edge.len() != 2 {
            continue;
        }
        let first = corners_on_edge[0];
        let second = corners_on_edge[1];
        if same_uv(first, next_corner[second]) && same_uv(next_corner[first], second) {
            face_sets.union(face_of_corner[first], face_of_corner[second]);
        }
    }
    let mut island_of_root: HashMap<usize, usize> = HashMap::new();
    let mut islands: Vec<Vec<usize>> = Vec::new();
    for face in 0..face_count {
        let root = face_sets.find(face);
        let index = match island_of_root.get(&root) {
            Some(&existing) => existing,
            None => {
                let next_index = islands.len();
                island_of_root.insert(root, next_index);
                islands.push(Vec::new());
                next_index
            }
        };
        islands[index].push(face);
    }
    if islands.is_empty() {
        return Ok(UvPackResult {
            mesh: mesh.clone(),
            islands: 0,
            utilization: 0.0,
        });
    }

    let mut island_corners: Vec<Vec<usize>> = Vec::with_capacity(islands.len());
    let mut pack_inputs: Vec<PackIslandInput> = Vec::with_capacity(islands.len());
    for island_faces in &islands {
        let mut corners = Vec::new();
        let mut corner_to_local: HashMap<usize, usize> = HashMap::new();
        let mut points = Vec::new();
        for &face in island_faces {
            let start = mesh.face_offsets[face] as usize;
            let end = mesh.face_offsets[face + 1] as usize;
            for corner in start..end {
                let local_index = corners.len();
                corners.push(corner);
                corner_to_local.insert(corner, local_index);
                points.push([uv_source[corner * 2] as f64, uv_source[corner * 2 + 1] as f64]);
            }
        }
        let mut triangles = Vec::new();
        for &face in island_faces {
            let start = mesh.face_offsets[face] as usize;
            let end = mesh.face_offsets[face + 1] as usize;
            let c0 = corner_to_local[&start];
            for corner in (start + 1)..(end.saturating_sub(1)) {
                triangles.push([c0, corner_to_local[&corner], corner_to_local[&(corner + 1)]]);
            }
        }
        island_corners.push(corners);
        pack_inputs.push(PackIslandInput { points, triangles });
    }

    let (packed_layouts, scale) = pack_islands_2d(&pack_inputs, margin, pack_shape, rotation_method);
    let mut packed_uv = vec![0.0_f32; corner_count * 2];
    let mut utilization = 0.0_f64;

    for (island_idx, layout) in packed_layouts.iter().enumerate() {
        let final_points: Vec<[f64; 2]> = layout
            .rotated_points
            .iter()
            .map(|&[u, v]| {
                [
                    margin + (u + layout.offset[0]) * scale,
                    margin + (v + layout.offset[1]) * scale,
                ]
            })
            .collect();
        for (local_idx, &corner) in island_corners[island_idx].iter().enumerate() {
            packed_uv[corner * 2] = final_points[local_idx][0] as f32;
            packed_uv[corner * 2 + 1] = final_points[local_idx][1] as f32;
        }
        for &[a, b, c] in &pack_inputs[island_idx].triangles {
            utilization += signed_area_2d(final_points[a], final_points[b], final_points[c]).abs();
        }
    }

    Ok(UvPackResult {
        mesh: with_uv_and_optional_seam(mesh, packed_uv, None),
        islands: islands.len(),
        utilization,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bmesh::derive_edges;

    fn cube_mesh() -> MeshData {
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
    fn unwraps_cube_with_all_seams() {
        let mesh = cube_mesh();
        let seams = vec![1_u8; mesh.edge_count()];
        let out = unwrap_uv(
            &mesh,
            &seams,
            UvMethod::Conformal,
            0.01,
            0.25,
            PackShape::Aabb,
            RotationMethod::AxisAligned,
        )
        .expect("unwrap");
        assert_eq!(out.islands, 6);
        assert_eq!(out.flipped, 0);
        assert!(out.area_distortion < 1e-5);
    }

    #[test]
    fn unwraps_curved_open_dome_with_abf_without_flips() {
        // Build a curved open 4x4 grid pushed out into a dome so interior vertices have Gaussian curvature.
        let size = 4usize;
        let mut positions = Vec::new();
        for row in 0..=size {
            for col in 0..=size {
                let u = (col as f32 / size as f32) * 2.0 - 1.0;
                let v = (row as f32 / size as f32) * 2.0 - 1.0;
                let r2 = (u * u + v * v) * 0.45;
                let height = (1.5_f32 - r2).max(0.1).sqrt();
                positions.extend_from_slice(&[u, height, v]);
            }
        }
        let mut face_offsets = vec![0_u32];
        let mut corner_vertices = Vec::new();
        for row in 0..size {
            for col in 0..size {
                let i0 = (row * (size + 1) + col) as u32;
                let i1 = i0 + 1;
                let i2 = i0 + (size as u32 + 1) + 1;
                let i3 = i0 + (size as u32 + 1);
                corner_vertices.extend_from_slice(&[i0, i3, i2, i1]);
                face_offsets.push(corner_vertices.len() as u32);
            }
        }
        let (edge_vertices, corner_edges) = derive_edges((size + 1) * (size + 1), &face_offsets, &corner_vertices);
        let dome = MeshData {
            positions,
            face_offsets,
            corner_vertices,
            edge_vertices,
            corner_edges,
            attributes: MeshAttributes::default(),
        };
        let seams = vec![0_u8; dome.edge_count()];
        let out = unwrap_uv(
            &dome,
            &seams,
            UvMethod::AngleBased,
            0.01,
            1.0,
            PackShape::Aabb,
            RotationMethod::AxisAligned,
        )
        .expect("abf unwrap");
        assert_eq!(out.islands, 1);
        assert_eq!(out.flipped, 0);
        assert!(
            out.utilization > 0.4,
            "utilization={} distortion={} chart_edges={} flat={}",
            out.utilization,
            out.area_distortion,
            out.chart_edges,
            out.flat_islands
        );
    }

    #[test]
    fn concave_and_convex_pack_tighter_than_aabb() {
        let vertices = vec![
            0.0, 0.0, 0.0,  0.2, 0.0, 0.0,  1.0, 0.0, 0.0,
            0.0, 0.2, 0.0,  0.2, 0.2, 0.0,  1.0, 0.2, 0.0,
            0.0, 0.8, 0.0,  0.2, 0.8, 0.0,  1.0, 0.8, 0.0,
            0.0, 1.0, 0.0,  0.2, 1.0, 0.0,  1.0, 1.0, 0.0,
            2.0, 0.0, 0.0,  2.5, 0.0, 0.0,  2.5, 0.5, 0.0,  2.0, 0.5, 0.0,
        ];
        let corners = vec![
            0, 1, 4, 3,
            1, 2, 5, 4,
            3, 4, 7, 6,
            6, 7, 10, 9,
            7, 8, 11, 10,
            12, 13, 14, 15,
        ];
        let offsets = vec![0, 4, 8, 12, 16, 20, 24];
        let mut uv_vec = Vec::with_capacity(24 * 2);
        for &vertex in &corners {
            uv_vec.push(vertices[vertex as usize * 3]);
            uv_vec.push(vertices[vertex as usize * 3 + 1]);
        }
        let (edge_vertices, corner_edges) = derive_edges(16, &offsets, &corners);
        let mut attributes = MeshAttributes::default();
        attributes.corner.push(AttributeColumn {
            name: "uv".to_string(),
            size: 2,
            buffer: AttributeBuffer::Float32(uv_vec),
        });
        let test_mesh = MeshData {
            positions: vertices,
            face_offsets: offsets,
            corner_vertices: corners,
            edge_vertices,
            corner_edges,
            attributes,
        };
        let aabb = pack_uv_islands(&test_mesh, 0.01, PackShape::Aabb, RotationMethod::AxisAligned).expect("aabb");
        let concave = pack_uv_islands(&test_mesh, 0.01, PackShape::Concave, RotationMethod::AxisAligned).expect("concave");
        assert_eq!(aabb.islands, 2);
        assert_eq!(concave.islands, 2);
        assert!(
            concave.utilization > aabb.utilization * 1.3,
            "concave ({}) should nest inside notch tighter than aabb ({})",
            concave.utilization,
            aabb.utilization
        );

        let tri_pos = vec![
            0.0, 0.0, 0.0,  1.0, 0.0, 0.0,  0.0, 1.0, 0.0,
            2.0, 0.0, 0.0,  3.0, 0.0, 0.0,  2.0, 1.0, 0.0,
        ];
        let tri_corners = vec![0, 1, 2, 3, 4, 5];
        let tri_offsets = vec![0, 3, 6];
        let tri_uv: Vec<f32> = tri_corners
            .iter()
            .flat_map(|&vertex| [tri_pos[vertex as usize * 3], tri_pos[vertex as usize * 3 + 1]])
            .collect();
        let (tri_edge_vertices, tri_corner_edges) = derive_edges(6, &tri_offsets, &tri_corners);
        let mut tri_attrs = MeshAttributes::default();
        tri_attrs.corner.push(AttributeColumn {
            name: "uv".to_string(),
            size: 2,
            buffer: AttributeBuffer::Float32(tri_uv),
        });
        let tri_mesh = MeshData {
            positions: tri_pos,
            face_offsets: tri_offsets,
            corner_vertices: tri_corners,
            edge_vertices: tri_edge_vertices,
            corner_edges: tri_corner_edges,
            attributes: tri_attrs,
        };
        let tri_aabb = pack_uv_islands(&tri_mesh, 0.01, PackShape::Aabb, RotationMethod::Cardinal).expect("tri aabb");
        let tri_convex = pack_uv_islands(&tri_mesh, 0.01, PackShape::Convex, RotationMethod::Cardinal).expect("tri convex");
        assert!(
            tri_convex.utilization > tri_aabb.utilization * 1.5,
            "convex ({}) should pair right triangles tighter than aabb ({})",
            tri_convex.utilization,
            tri_aabb.utilization
        );
    }
}
