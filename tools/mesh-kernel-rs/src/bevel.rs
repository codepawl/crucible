use std::collections::{BTreeMap, BTreeSet, HashMap};

use crate::bmesh::{derive_edges, AttributeBuffer, AttributeColumn, MeshAttributes, MeshData};

const TAG_PREFIX: &str = "tag:";
const CLAMP_FRACTION: f64 = 0.5;
const MINIMUM_PROFILE: f64 = 0.001;
const MAXIMUM_PROFILE: f64 = 0.99;
const PROFILE_CIRCLE_EXPONENT: f64 = 2.0;
const PROFILE_LINE_EXPONENT: f64 = 1.0;
const REACH_SAMPLES: usize = 64;
const MAX_BEVEL_SEGMENTS: usize = 16;

const CIRCLE_FULLNESS_BY_SEGMENTS: [f64; 11] = [
    0.0, 0.559, 0.642, 0.551, 0.646, 0.624, 0.646, 0.619, 0.647, 0.639, 0.647,
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BevelAffect {
    Edges = 0,
    Vertices = 1,
}

impl BevelAffect {
    pub fn from_byte(byte: u8) -> Result<Self, String> {
        match byte {
            0 => Ok(BevelAffect::Edges),
            1 => Ok(BevelAffect::Vertices),
            other => Err(format!("Unknown bevel affect id {other}.")),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BevelOffsetType {
    Offset = 0,
    Width = 1,
    Depth = 2,
    Percent = 3,
    Absolute = 4,
}

impl BevelOffsetType {
    pub fn from_byte(byte: u8) -> Result<Self, String> {
        match byte {
            0 => Ok(BevelOffsetType::Offset),
            1 => Ok(BevelOffsetType::Width),
            2 => Ok(BevelOffsetType::Depth),
            3 => Ok(BevelOffsetType::Percent),
            4 => Ok(BevelOffsetType::Absolute),
            other => Err(format!("Unknown bevel offset type id {other}.")),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BevelVmeshMethod {
    GridFill = 0,
    Cutoff = 1,
}

impl BevelVmeshMethod {
    pub fn from_byte(byte: u8) -> Result<Self, String> {
        match byte {
            0 => Ok(BevelVmeshMethod::GridFill),
            1 => Ok(BevelVmeshMethod::Cutoff),
            other => Err(format!("Unknown bevel vertex mesh method id {other}.")),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BevelMiterMode {
    Sharp = 0,
    Patch = 1,
    Arc = 2,
}

impl BevelMiterMode {
    pub fn from_byte(byte: u8) -> Result<Self, String> {
        match byte {
            0 => Ok(BevelMiterMode::Sharp),
            1 => Ok(BevelMiterMode::Patch),
            2 => Ok(BevelMiterMode::Arc),
            other => Err(format!("Unknown bevel miter mode id {other}.")),
        }
    }
}

#[derive(Clone, Debug)]
pub struct BevelOptions {
    pub width: f64,
    pub segments: usize,
    pub profile: f64,
    pub clamp_overlap: bool,
    pub name: String,
    pub affect: BevelAffect,
    pub offset_type: BevelOffsetType,
    pub vmesh_method: BevelVmeshMethod,
    pub miter_outer: BevelMiterMode,
    pub miter_inner: BevelMiterMode,
    pub spread: f64,
    pub loop_slide: bool,
    pub mark_seam: bool,
    pub mark_sharp: bool,
    pub use_weights: bool,
}

#[derive(Clone, Debug)]
pub struct BevelOutcome {
    pub mesh: MeshData,
    pub width: f64,
    pub profile: f64,
    pub profile_clamped: bool,
    pub clamped: bool,
    pub bevel_edges: usize,
    pub strip_faces: usize,
    pub corner_faces: usize,
    pub filled_corners: usize,
}

#[inline]
fn subtract3(first: [f64; 3], second: [f64; 3]) -> [f64; 3] {
    [first[0] - second[0], first[1] - second[1], first[2] - second[2]]
}

#[inline]
fn add3(first: [f64; 3], second: [f64; 3]) -> [f64; 3] {
    [first[0] + second[0], first[1] + second[1], first[2] + second[2]]
}

#[inline]
fn scale3(vector: [f64; 3], factor: f64) -> [f64; 3] {
    [vector[0] * factor, vector[1] * factor, vector[2] * factor]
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
fn length3(vector: [f64; 3]) -> f64 {
    (vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2]).sqrt()
}

#[inline]
fn distance3(first: [f64; 3], second: [f64; 3]) -> f64 {
    length3(subtract3(first, second))
}

#[inline]
fn normalize3(vector: [f64; 3]) -> [f64; 3] {
    let size = length3(vector);
    if size == 0.0 {
        [0.0, 0.0, 0.0]
    } else {
        scale3(vector, 1.0 / size)
    }
}

#[inline]
fn midpoint3(first: [f64; 3], second: [f64; 3]) -> [f64; 3] {
    [
        (first[0] + second[0]) * 0.5,
        (first[1] + second[1]) * 0.5,
        (first[2] + second[2]) * 0.5,
    ]
}

#[inline]
fn average_four(first: [f64; 3], second: [f64; 3], third: [f64; 3], fourth: [f64; 3]) -> [f64; 3] {
    [
        (first[0] + second[0] + third[0] + fourth[0]) * 0.25,
        (first[1] + second[1] + third[1] + fourth[1]) * 0.25,
        (first[2] + second[2] + third[2] + fourth[2]) * 0.25,
    ]
}

fn profile_exponent(profile: f64) -> f64 {
    let exponent = -std::f64::consts::LN_2 / profile.max(MINIMUM_PROFILE).sqrt().ln();
    if (exponent - PROFILE_CIRCLE_EXPONENT).abs() < 1e-4 {
        PROFILE_CIRCLE_EXPONENT
    } else if (exponent - PROFILE_LINE_EXPONENT).abs() < 1e-4 {
        PROFILE_LINE_EXPONENT
    } else {
        exponent
    }
}

fn superellipse_coordinate(x_value: f64, exponent: f64, large_exponent: bool) -> f64 {
    if large_exponent {
        let inner = (1.0 - x_value.max(0.0).powf(exponent)).max(0.0);
        inner.powf(1.0 / exponent)
    } else {
        let inner = (1.0 - (1.0 - x_value).max(0.0).powf(exponent)).max(0.0);
        1.0 - inner.powf(1.0 / exponent)
    }
}

fn find_superellipse_chord_endpoint(
    x_start: f64,
    target_distance: f64,
    exponent: f64,
    large_exponent: bool,
) -> f64 {
    let y_start = superellipse_coordinate(x_start, exponent, large_exponent);
    let tolerance = 1e-13;
    let max_iterations = 10;
    let mut minimum_x = (x_start + (std::f64::consts::SQRT_2 / 2.0) * target_distance).min(1.0);
    let mut maximum_x = (x_start + target_distance).min(1.0);
    let minimum_y = superellipse_coordinate(minimum_x, exponent, large_exponent);
    let maximum_y = superellipse_coordinate(maximum_x, exponent, large_exponent);
    let mut maximum_error = (maximum_x - x_start).hypot(maximum_y - y_start) - target_distance;
    let mut minimum_error = (minimum_x - x_start).hypot(minimum_y - y_start) - target_distance;
    if (maximum_error - minimum_error).abs() < 1e-15 {
        return maximum_x;
    }
    let mut candidate_x = maximum_x - maximum_error * (maximum_x - minimum_x) / (maximum_error - minimum_error);
    let mut last_updated_upper = true;

    for _ in 0..max_iterations {
        let candidate_y = superellipse_coordinate(candidate_x, exponent, large_exponent);
        let candidate_error = (candidate_x - x_start).hypot(candidate_y - y_start) - target_distance;
        if candidate_error.abs() < tolerance {
            break;
        }
        if candidate_error < 0.0 {
            minimum_x = candidate_x;
            minimum_error = candidate_error;
            let denominator = if !last_updated_upper {
                maximum_error * 0.5 - minimum_error
            } else {
                maximum_error - minimum_error
            };
            candidate_x = if denominator.abs() < 1e-15 {
                (minimum_x + maximum_x) * 0.5
            } else if !last_updated_upper {
                (maximum_error * 0.5 * minimum_x - minimum_error * maximum_x) / denominator
            } else {
                maximum_x - maximum_error * (maximum_x - minimum_x) / denominator
            };
            last_updated_upper = false;
        } else {
            maximum_x = candidate_x;
            maximum_error = candidate_error;
            let denominator = if last_updated_upper {
                maximum_error - minimum_error * 0.5
            } else {
                maximum_error - minimum_error
            };
            candidate_x = if denominator.abs() < 1e-15 {
                (minimum_x + maximum_x) * 0.5
            } else if last_updated_upper {
                (maximum_error * minimum_x - minimum_error * 0.5 * maximum_x) / denominator
            } else {
                maximum_x - maximum_error * (maximum_x - minimum_x) / denominator
            };
            last_updated_upper = true;
        }
    }
    candidate_x
}

fn find_even_superellipse_chords(segments: usize, exponent: f64) -> (Vec<f64>, Vec<f64>) {
    let mut x_values = vec![0.0_f64; segments + 1];
    let mut y_values = vec![0.0_f64; segments + 1];
    let is_odd = segments % 2 == 1;
    if (exponent - PROFILE_LINE_EXPONENT).abs() < 1e-4 {
        for step in 0..=segments {
            x_values[step] = step as f64 / segments as f64;
            y_values[step] = 1.0 - step as f64 / segments as f64;
        }
        return (x_values, y_values);
    }
    if (exponent - PROFILE_CIRCLE_EXPONENT).abs() < 1e-4 {
        let angle_step = std::f64::consts::FRAC_PI_2 / segments as f64;
        for step in 0..=segments {
            x_values[step] = (step as f64 * angle_step).sin();
            y_values[step] = (step as f64 * angle_step).cos();
        }
        return (x_values, y_values);
    }

    let max_index = (segments + 1) / 2 - 1;
    let large_exponent = exponent > 1.0;
    let diagonal_point = if large_exponent {
        0.5_f64.powf(1.0 / exponent)
    } else {
        1.0 - 0.5_f64.powf(1.0 / exponent)
    };
    for step in 0..=max_index {
        x_values[step] = (step as f64 * diagonal_point * 2.0) / segments as f64;
        y_values[step] = superellipse_coordinate(x_values[step], exponent, large_exponent);
    }
    y_values[0] = 1.0;

    let smooth_tolerance = 1e-7;
    for _ in 0..10 {
        let mut total = 0.0_f64;
        let mut minimum_segment = 2.0_f64;
        let mut maximum_segment = 0.0_f64;
        for step in 0..max_index {
            let segment_length = (x_values[step + 1] - x_values[step]).hypot(y_values[step + 1] - y_values[step]);
            total += segment_length;
            maximum_segment = maximum_segment.max(segment_length);
            minimum_segment = minimum_segment.min(segment_length);
        }
        let average = if is_odd {
            total += (std::f64::consts::SQRT_2 / 2.0) * (y_values[max_index] - x_values[max_index]);
            total / (max_index as f64 + 0.5)
        } else {
            total += (x_values[max_index] - diagonal_point).hypot(y_values[max_index] - diagonal_point);
            total / (max_index as f64 + 1.0)
        };
        if maximum_segment - average <= smooth_tolerance && minimum_segment - average >= -smooth_tolerance {
            break;
        }
        for step in 1..=max_index {
            x_values[step] = find_superellipse_chord_endpoint(x_values[step - 1], average, exponent, large_exponent);
            y_values[step] = superellipse_coordinate(x_values[step], exponent, large_exponent);
        }
    }

    if !is_odd {
        x_values[max_index + 1] = diagonal_point;
        y_values[max_index + 1] = diagonal_point;
    }
    for step in (max_index + 1)..=segments {
        y_values[step] = x_values[segments - step];
        x_values[step] = y_values[segments - step];
    }
    if !large_exponent {
        for step in 0..=segments {
            let original_x = x_values[step];
            x_values[step] = 1.0 - y_values[step];
            y_values[step] = 1.0 - original_x;
        }
    }
    (x_values, y_values)
}

fn profile_depth_reach(exponent: f64) -> f64 {
    let (x_values, y_values) = find_even_superellipse_chords(REACH_SAMPLES, exponent);
    let mut reach = 1.0_f64;
    for step in 1..REACH_SAMPLES {
        let start_weight = 1.0 - x_values[step];
        let end_weight = 1.0 - y_values[step];
        reach = reach.max(start_weight + end_weight);
    }
    reach
}

fn sabin_gamma(valence: usize) -> f64 {
    match valence {
        0..=2 => 0.0,
        3 => 0.065247584,
        4 => 0.25,
        5 => 0.401983447,
        6 => 0.523423277,
        _ => {
            let cosine = (std::f64::consts::PI / valence as f64).cos();
            let c2 = cosine * cosine;
            let c4 = c2 * c2;
            let c6 = c4 * c2;
            let y_term = (3.0_f64.sqrt() * (64.0 * c6 - 144.0 * c4 + 135.0 * c2 - 27.0).sqrt() + 9.0 * cosine)
                .powf(1.0 / 3.0);
            let root = 0.480749856769136 * y_term - (0.231120424783545 * (12.0 * c2 - 9.0)) / y_term;
            (cosine * root + 2.0 * c2 - 1.0) / (root * root * (cosine * root + 1.0))
        }
    }
}

fn find_profile_fullness(profile: f64, segments: usize, exponent: f64) -> f64 {
    if (exponent - PROFILE_LINE_EXPONENT).abs() < 1e-4 {
        return 0.0;
    }
    if (exponent - PROFILE_CIRCLE_EXPONENT).abs() < 1e-4
        && segments >= 1
        && segments <= CIRCLE_FULLNESS_BY_SEGMENTS.len()
    {
        return CIRCLE_FULLNESS_BY_SEGMENTS[segments - 1];
    }
    if segments % 2 == 0 {
        2.4506 * profile - 0.000003 * segments as f64 - 0.6266
    } else {
        2.3635 * profile + 0.000152 * segments as f64 - 0.6060
    }
}

struct VmeshGrid {
    side_count: usize,
    segments: usize,
    half_segments: usize,
    is_odd: bool,
    stride_row: usize,
    stride_side: usize,
    coordinates: Vec<[f64; 3]>,
}

impl VmeshGrid {
    fn new(side_count: usize, segments: usize) -> Self {
        let half_segments = segments / 2;
        let stride_row = segments + 1;
        let stride_side = (half_segments + 1) * stride_row;
        Self {
            side_count,
            segments,
            half_segments,
            is_odd: segments % 2 == 1,
            stride_row,
            stride_side,
            coordinates: vec![[0.0, 0.0, 0.0]; side_count * stride_side],
        }
    }

    #[inline]
    fn slot(&self, side_index: usize, ring_index: usize, segment_index: usize) -> usize {
        side_index * self.stride_side + ring_index * self.stride_row + segment_index
    }

    fn canonical_tuple(&self, side_index: usize, ring_index: usize, segment_index: usize) -> (usize, usize, usize) {
        let odd_offset = usize::from(self.is_odd);
        if !self.is_odd && ring_index == self.half_segments && segment_index == self.half_segments {
            return (0, ring_index, segment_index);
        }
        if ring_index + 1 <= self.half_segments + odd_offset && segment_index <= self.half_segments {
            return (side_index, ring_index, segment_index);
        }
        if segment_index <= self.half_segments {
            return (
                (side_index + self.side_count - 1) % self.side_count,
                segment_index,
                self.segments - ring_index,
            );
        }
        (
            (side_index + 1) % self.side_count,
            self.segments - segment_index,
            ring_index,
        )
    }

    fn canonical_slot(&self, side_index: usize, ring_index: usize, segment_index: usize) -> usize {
        let (canon_side, canon_ring, canon_segment) = self.canonical_tuple(side_index, ring_index, segment_index);
        self.slot(canon_side, canon_ring, canon_segment)
    }

    fn is_canonical(&self, side_index: usize, ring_index: usize, segment_index: usize) -> bool {
        if self.is_odd {
            ring_index <= self.half_segments && segment_index <= self.half_segments
        } else {
            (ring_index < self.half_segments && segment_index <= self.half_segments)
                || (ring_index == self.half_segments && segment_index == self.half_segments && side_index == 0)
        }
    }

    fn copy_equiv_coords(&mut self) {
        for side_index in 0..self.side_count {
            for ring_index in 0..=self.half_segments {
                for segment_index in 0..=self.segments {
                    if self.is_canonical(side_index, ring_index, segment_index) {
                        continue;
                    }
                    let source = self.canonical_slot(side_index, ring_index, segment_index);
                    let target = self.slot(side_index, ring_index, segment_index);
                    self.coordinates[target] = self.coordinates[source];
                }
            }
        }
    }
}

fn get_spacing<'cache>(
    cache: &'cache mut BTreeMap<usize, (Vec<f64>, Vec<f64>)>,
    segments: usize,
    exponent: f64,
) -> &'cache (Vec<f64>, Vec<f64>) {
    cache.entry(segments).or_insert_with(|| find_even_superellipse_chords(segments, exponent))
}

fn cubic_subdivide_vmesh<F>(grid_in: &mut VmeshGrid, profile_sampler: &mut F) -> VmeshGrid
where
    F: FnMut(usize, usize, usize) -> [f64; 3],
{
    let side_count = grid_in.side_count;
    let in_segments = grid_in.segments;
    let in_half = grid_in.half_segments;
    let out_segments = 2 * in_segments;
    let mut grid_out = VmeshGrid::new(side_count, out_segments);

    for side_index in 0..side_count {
        let start_point = grid_in.coordinates[grid_in.slot(side_index, 0, 0)];
        let target_start = grid_out.slot(side_index, 0, 0);
        grid_out.coordinates[target_start] = start_point;
        for segment_index in 1..in_segments {
            let point = grid_in.coordinates[grid_in.slot(side_index, 0, segment_index)];
            let previous_point = grid_in.coordinates[grid_in.slot(side_index, 0, segment_index - 1)];
            let next_point = grid_in.coordinates[grid_in.slot(side_index, 0, segment_index + 1)];
            let second_difference = add3(add3(previous_point, next_point), scale3(point, -2.0));
            let smoothed = add3(point, scale3(second_difference, -1.0 / 6.0));
            let canon = grid_out.canonical_slot(side_index, 0, 2 * segment_index);
            grid_out.coordinates[canon] = smoothed;
        }
    }

    for side_index in 0..side_count {
        let mut segment_index = 1;
        while segment_index < out_segments {
            let point = profile_sampler(side_index, segment_index, out_segments);
            let previous_point = grid_out.coordinates[grid_out.canonical_slot(side_index, 0, segment_index - 1)];
            let next_point = grid_out.coordinates[grid_out.canonical_slot(side_index, 0, segment_index + 1)];
            let second_difference = add3(add3(previous_point, next_point), scale3(point, -2.0));
            let smoothed = add3(point, scale3(second_difference, -1.0 / 6.0));
            let canon = grid_out.canonical_slot(side_index, 0, segment_index);
            grid_out.coordinates[canon] = smoothed;
            segment_index += 2;
        }
    }
    grid_out.copy_equiv_coords();

    for side_index in 0..side_count {
        for segment_index in 0..in_segments {
            let value = grid_out.coordinates[grid_out.slot(side_index, 0, 2 * segment_index)];
            let target = grid_in.slot(side_index, 0, segment_index);
            grid_in.coordinates[target] = value;
        }
    }
    grid_in.copy_equiv_coords();

    for side_index in 0..side_count {
        for ring_index in 0..in_half {
            for segment_index in 0..in_half {
                let value = average_four(
                    grid_in.coordinates[grid_in.slot(side_index, ring_index, segment_index)],
                    grid_in.coordinates[grid_in.slot(side_index, ring_index, segment_index + 1)],
                    grid_in.coordinates[grid_in.slot(side_index, ring_index + 1, segment_index)],
                    grid_in.coordinates[grid_in.slot(side_index, ring_index + 1, segment_index + 1)],
                );
                let target = grid_out.slot(side_index, 2 * ring_index + 1, 2 * segment_index + 1);
                grid_out.coordinates[target] = value;
            }
        }
    }

    for side_index in 0..side_count {
        for ring_index in 0..in_half {
            for segment_index in 1..=in_half {
                let value = average_four(
                    grid_in.coordinates[grid_in.slot(side_index, ring_index, segment_index)],
                    grid_in.coordinates[grid_in.slot(side_index, ring_index + 1, segment_index)],
                    grid_out.coordinates[grid_out.canonical_slot(side_index, 2 * ring_index + 1, 2 * segment_index - 1)],
                    grid_out.coordinates[grid_out.canonical_slot(side_index, 2 * ring_index + 1, 2 * segment_index + 1)],
                );
                let target = grid_out.slot(side_index, 2 * ring_index + 1, 2 * segment_index);
                grid_out.coordinates[target] = value;
            }
        }
    }

    for side_index in 0..side_count {
        for ring_index in 1..in_half {
            for segment_index in 0..in_half {
                let value = average_four(
                    grid_in.coordinates[grid_in.slot(side_index, ring_index, segment_index)],
                    grid_in.coordinates[grid_in.slot(side_index, ring_index, segment_index + 1)],
                    grid_out.coordinates[grid_out.canonical_slot(side_index, 2 * ring_index - 1, 2 * segment_index + 1)],
                    grid_out.coordinates[grid_out.canonical_slot(side_index, 2 * ring_index + 1, 2 * segment_index + 1)],
                );
                let target = grid_out.slot(side_index, 2 * ring_index, 2 * segment_index + 1);
                grid_out.coordinates[target] = value;
            }
        }
    }

    for side_index in 0..side_count {
        for ring_index in 1..in_half {
            for segment_index in 1..=in_half {
                let edge_average = average_four(
                    grid_out.coordinates[grid_out.canonical_slot(side_index, 2 * ring_index, 2 * segment_index - 1)],
                    grid_out.coordinates[grid_out.canonical_slot(side_index, 2 * ring_index, 2 * segment_index + 1)],
                    grid_out.coordinates[grid_out.canonical_slot(side_index, 2 * ring_index - 1, 2 * segment_index)],
                    grid_out.coordinates[grid_out.canonical_slot(side_index, 2 * ring_index + 1, 2 * segment_index)],
                );
                let face_average = average_four(
                    grid_out.coordinates[grid_out.canonical_slot(side_index, 2 * ring_index - 1, 2 * segment_index - 1)],
                    grid_out.coordinates[grid_out.canonical_slot(side_index, 2 * ring_index + 1, 2 * segment_index - 1)],
                    grid_out.coordinates[grid_out.canonical_slot(side_index, 2 * ring_index - 1, 2 * segment_index + 1)],
                    grid_out.coordinates[grid_out.canonical_slot(side_index, 2 * ring_index + 1, 2 * segment_index + 1)],
                );
                let original = grid_in.coordinates[grid_in.slot(side_index, ring_index, segment_index)];
                let target = grid_out.slot(side_index, 2 * ring_index, 2 * segment_index);
                grid_out.coordinates[target] = add3(add3(edge_average, scale3(face_average, -0.25)), scale3(original, 0.25));
            }
        }
    }
    grid_out.copy_equiv_coords();

    let center_gamma = sabin_gamma(side_count);
    let mut center_edge_sum = [0.0, 0.0, 0.0];
    let mut center_face_sum = [0.0, 0.0, 0.0];
    for side_index in 0..side_count {
        center_edge_sum = add3(center_edge_sum, grid_out.coordinates[grid_out.slot(side_index, in_segments, in_segments - 1)]);
        center_face_sum = add3(center_face_sum, grid_out.coordinates[grid_out.slot(side_index, in_segments - 1, in_segments - 1)]);
        center_face_sum = add3(center_face_sum, grid_out.coordinates[grid_out.slot(side_index, in_segments - 1, in_segments + 1)]);
    }
    let new_center = add3(
        add3(
            scale3(center_edge_sum, 1.0 / side_count as f64),
            scale3(center_face_sum, -center_gamma / (2.0 * side_count as f64)),
        ),
        scale3(grid_in.coordinates[grid_in.slot(0, in_half, in_half)], center_gamma),
    );
    for side_index in 0..side_count {
        let target = grid_out.slot(side_index, in_segments, in_segments);
        grid_out.coordinates[target] = new_center;
    }

    for side_index in 0..side_count {
        let next_side = (side_index + 1) % side_count;
        for segment_index in 0..=out_segments {
            let boundary_point = profile_sampler(side_index, segment_index, out_segments);
            let primary = grid_out.slot(side_index, 0, segment_index);
            grid_out.coordinates[primary] = boundary_point;
            if segment_index >= in_segments && segment_index < out_segments {
                let shared = grid_out.slot(next_side, out_segments - segment_index, 0);
                grid_out.coordinates[shared] = boundary_point;
            }
        }
    }
    grid_out
}

fn fill_fraction_array<F>(mut sampler: F, count: usize) -> Vec<f64>
where
    F: FnMut(usize) -> [f64; 3],
{
    let mut fractions = vec![0.0_f64; count + 1];
    let mut total = 0.0_f64;
    let mut previous = sampler(0);
    for step in 0..count {
        let next = sampler(step + 1);
        total += distance3(previous, next);
        fractions[step + 1] = total;
        previous = next;
    }
    if total > 0.0 {
        for value in fractions.iter_mut().skip(1) {
            *value /= total;
        }
    } else {
        fractions[count] = 1.0;
    }
    fractions
}

fn interpolate_fraction_range(fractions: &[f64], count: usize, target: f64) -> (usize, f64) {
    for step in 0..count {
        if target <= fractions[step + 1] {
            let remainder = target - fractions[step];
            let rest = if remainder == 0.0 {
                0.0
            } else {
                remainder / (fractions[step + 1] - fractions[step])
            };
            if step == count - 1 && rest == 1.0 {
                return (count, 0.0);
            }
            return (step, rest);
        }
    }
    (count, 0.0)
}

fn interpolate_vmesh<F>(grid_in: &VmeshGrid, target_segments: usize, profile_sampler: &mut F) -> VmeshGrid
where
    F: FnMut(usize, usize, usize) -> [f64; 3],
{
    let side_count = grid_in.side_count;
    let in_segments = grid_in.segments;
    let out_half = target_segments / 2;
    let out_odd_offset = target_segments % 2;
    let mut grid_out = VmeshGrid::new(side_count, target_segments);
    let epsilon = 1e-5;

    let mut previous_in_fractions = fill_fraction_array(
        |step| grid_in.coordinates[grid_in.slot(side_count - 1, 0, step)],
        in_segments,
    );
    let mut previous_out_fractions = fill_fraction_array(
        |step| profile_sampler(side_count - 1, step, target_segments),
        target_segments,
    );

    for side_index in 0..side_count {
        let in_fractions = fill_fraction_array(
            |step| grid_in.coordinates[grid_in.slot(side_index, 0, step)],
            in_segments,
        );
        let out_fractions = fill_fraction_array(
            |step| profile_sampler(side_index, step, target_segments),
            target_segments,
        );
        for ring_index in 0..=(out_half + out_odd_offset - 1) {
            for segment_index in 0..=out_half {
                let (k_index, k_rest) = interpolate_fraction_range(&in_fractions, in_segments, out_fractions[segment_index]);
                let (prev_index, prev_rest) = interpolate_fraction_range(
                    &previous_in_fractions,
                    in_segments,
                    previous_out_fractions[target_segments - ring_index],
                );
                let mut j_in = in_segments - prev_index;
                let mut j_rest = -prev_rest;
                if j_rest > -epsilon {
                    j_rest = 0.0;
                } else {
                    j_in -= 1;
                    j_rest += 1.0;
                }
                let result = if j_rest < epsilon && k_rest < epsilon {
                    grid_in.coordinates[grid_in.canonical_slot(side_index, j_in, k_index)]
                } else {
                    let j_step = usize::from(!(j_rest < epsilon || j_in == in_segments));
                    let k_step = usize::from(!(k_rest < epsilon || k_index == in_segments));
                    let p00 = grid_in.coordinates[grid_in.canonical_slot(side_index, j_in, k_index)];
                    let p10 = grid_in.coordinates[grid_in.canonical_slot(side_index, j_in, k_index + k_step)];
                    let p11 = grid_in.coordinates[grid_in.canonical_slot(side_index, j_in + j_step, k_index + k_step)];
                    let p01 = grid_in.coordinates[grid_in.canonical_slot(side_index, j_in + j_step, k_index)];
                    let bottom = add3(p00, scale3(subtract3(p10, p00), k_rest));
                    let top = add3(p01, scale3(subtract3(p11, p01), k_rest));
                    add3(bottom, scale3(subtract3(top, bottom), j_rest))
                };
                let target = grid_out.slot(side_index, ring_index, segment_index);
                grid_out.coordinates[target] = result;
            }
        }
        previous_in_fractions = in_fractions;
        previous_out_fractions = out_fractions;
    }
    grid_out.copy_equiv_coords();
    grid_out
}

fn snap_to_superellipsoid(coordinate: [f64; 3], exponent: f64) -> [f64; 3] {
    if (exponent - PROFILE_CIRCLE_EXPONENT).abs() < 1e-4 {
        return normalize3(coordinate);
    }
    let axis_x = coordinate[0].max(0.0);
    let axis_y = coordinate[1].max(0.0);
    let axis_z = coordinate[2].max(0.0);
    let maximum = axis_x.max(axis_y).max(axis_z);
    if maximum == 0.0 {
        return [0.0, 0.0, 0.0];
    }
    let scaled_x = axis_x / maximum;
    let scaled_y = axis_y / maximum;
    let scaled_z = axis_z / maximum;
    let powered_sum = scaled_x.powf(exponent) + scaled_y.powf(exponent) + scaled_z.powf(exponent);
    let factor = powered_sum.powf(-1.0 / exponent) / maximum;
    [axis_x * factor, axis_y * factor, axis_z * factor]
}

fn transform_from_unit_cube(
    point: [f64; 3],
    vertex_a: [f64; 3],
    vertex_b: [f64; 3],
    vertex_c: [f64; 3],
    origin_corner: [f64; 3],
) -> [f64; 3] {
    let column0 = scale3(add3(subtract3(subtract3(vertex_a, vertex_b), vertex_c), origin_corner), 0.5);
    let column1 = scale3(add3(subtract3(subtract3(vertex_b, vertex_a), vertex_c), origin_corner), 0.5);
    let column2 = scale3(add3(subtract3(subtract3(vertex_c, vertex_a), vertex_b), origin_corner), 0.5);
    let offset = scale3(subtract3(add3(add3(vertex_a, vertex_b), vertex_c), origin_corner), 0.5);
    add3(
        add3(scale3(column0, point[0]), scale3(column1, point[1])),
        add3(scale3(column2, point[2]), offset),
    )
}

fn build_cube_corner_octant_vmesh(
    segments: usize,
    exponent: f64,
    spacing_cache: &mut BTreeMap<usize, (Vec<f64>, Vec<f64>)>,
) -> VmeshGrid {
    let mut sampler = |side_index: usize, step: usize, segment_count: usize| -> [f64; 3] {
        let mut start = [0.0, 0.0, 0.0];
        let mut end = [0.0, 0.0, 0.0];
        let mut corner = [0.0, 0.0, 0.0];
        start[side_index] = 1.0;
        end[(side_index + 1) % 3] = 1.0;
        corner[side_index] = 1.0;
        corner[(side_index + 1) % 3] = 1.0;
        if step == 0 {
            return start;
        }
        if step == segment_count {
            return end;
        }
        let (x_values, y_values) = get_spacing(spacing_cache, segment_count, exponent);
        add3(
            add3(corner, scale3(subtract3(start, corner), 1.0 - x_values[step])),
            scale3(subtract3(end, corner), 1.0 - y_values[step]),
        )
    };

    let mut grid = VmeshGrid::new(3, 2);
    for side_index in 0..3 {
        let p0 = sampler(side_index, 0, 2);
        let p1 = sampler(side_index, 1, 2);
        let slot0 = grid.slot(side_index, 0, 0);
        let slot1 = grid.slot(side_index, 0, 1);
        grid.coordinates[slot0] = p0;
        grid.coordinates[slot1] = p1;
    }
    let initial_radius = if segments > 2 {
        if exponent > 1.5 {
            1.4
        } else if exponent < 0.75 {
            0.6
        } else {
            1.0
        }
    } else {
        1.0
    };
    let sqrt_one_third = 1.0 / 3.0_f64.sqrt();
    let center_slot = grid.slot(0, 1, 1);
    grid.coordinates[center_slot] = [
        sqrt_one_third * initial_radius,
        sqrt_one_third * initial_radius,
        sqrt_one_third * initial_radius,
    ];
    grid.copy_equiv_coords();

    while grid.segments < segments {
        grid = cubic_subdivide_vmesh(&mut grid, &mut sampler);
    }
    if grid.segments != segments {
        grid = interpolate_vmesh(&grid, segments, &mut sampler);
    }

    for side_index in 0..3 {
        for ring_index in 0..=grid.half_segments {
            for segment_index in 0..=segments {
                let slot = grid.slot(side_index, ring_index, segment_index);
                grid.coordinates[slot] = snap_to_superellipsoid(grid.coordinates[slot], exponent);
            }
        }
    }
    grid
}

fn is_trihedral_cube_corner(corner_position: [f64; 3], boundary_points: &[[f64; 3]], exponent: f64) -> bool {
    if boundary_points.len() != 3 {
        return false;
    }
    let mut distances = [0.0_f64; 3];
    for index in 0..3 {
        distances[index] = distance3(boundary_points[index], corner_position);
        if distances[index] < 1e-7 {
            return false;
        }
    }
    let average = (distances[0] + distances[1] + distances[2]) / 3.0;
    for distance in distances {
        if (distance - average).abs() > 1e-4 * average.max(1.0) {
            return false;
        }
    }
    let rays = [
        scale3(subtract3(boundary_points[0], corner_position), 1.0 / distances[0]),
        scale3(subtract3(boundary_points[1], corner_position), 1.0 / distances[1]),
        scale3(subtract3(boundary_points[2], corner_position), 1.0 / distances[2]),
    ];
    let dots = [
        dot3(rays[0], rays[1]).abs(),
        dot3(rays[1], rays[2]).abs(),
        dot3(rays[2], rays[0]).abs(),
    ];
    let limit = if (exponent - 1e4).abs() < 1.0 { 0.195 } else { 0.707 };
    dots.iter().all(|&value| value <= limit)
}

fn closest_point_on_edge_line(
    line_origin: [f64; 3],
    line_other: [f64; 3],
    start_point: [f64; 3],
    end_point: [f64; 3],
    fallback_corner: [f64; 3],
) -> [f64; 3] {
    let axis = subtract3(line_other, line_origin);
    let segment = subtract3(end_point, start_point);
    let axis_dot = dot3(axis, axis);
    let axis_segment_dot = dot3(axis, segment);
    let segment_dot = dot3(segment, segment);
    let difference = subtract3(line_origin, start_point);
    let axis_difference_dot = dot3(axis, difference);
    let segment_difference_dot = dot3(segment, difference);
    let denominator = axis_dot * segment_dot - axis_segment_dot * axis_segment_dot;
    if axis_dot < 1e-12 || denominator < 1e-12 * axis_dot * segment_dot {
        let middle = midpoint3(start_point, end_point);
        if axis_dot < 1e-12 {
            return fallback_corner;
        }
        let projection = dot3(subtract3(middle, line_origin), axis) / axis_dot;
        return add3(line_origin, scale3(axis, projection));
    }
    let line_parameter = (axis_segment_dot * segment_difference_dot - segment_dot * axis_difference_dot) / denominator;
    add3(line_origin, scale3(axis, line_parameter))
}

#[derive(Clone)]
enum SourceIndex {
    None,
    Direct(usize),
}

struct MeshBuilderCollector<'source> {
    source: &'source MeshData,
    positions: Vec<f64>,
    vertex_sources: Vec<SourceIndex>,
    face_offsets: Vec<u32>,
    corner_vertices: Vec<u32>,
    corner_sources: Vec<SourceIndex>,
    face_sources: Vec<Option<usize>>,
    face_keep_tags: Vec<bool>,
    face_tags: Vec<Vec<String>>,
}

impl<'source> MeshBuilderCollector<'source> {
    fn new(source: &'source MeshData) -> Self {
        Self {
            source,
            positions: Vec::new(),
            vertex_sources: Vec::new(),
            face_offsets: vec![0],
            corner_vertices: Vec::new(),
            corner_sources: Vec::new(),
            face_sources: Vec::new(),
            face_keep_tags: Vec::new(),
            face_tags: Vec::new(),
        }
    }

    fn add_point(&mut self, position: [f64; 3], source_vertex: Option<usize>) -> u32 {
        let index = (self.positions.len() / 3) as u32;
        self.positions.push(position[0]);
        self.positions.push(position[1]);
        self.positions.push(position[2]);
        self.vertex_sources.push(match source_vertex {
            Some(vertex) => SourceIndex::Direct(vertex),
            None => SourceIndex::None,
        });
        index
    }

    fn point_position(&self, point: u32) -> [f64; 3] {
        let offset = point as usize * 3;
        [self.positions[offset], self.positions[offset + 1], self.positions[offset + 2]]
    }

    fn add_face(
        &mut self,
        vertices: &[u32],
        source_face: Option<usize>,
        source_corners: Option<&[usize]>,
        keep_tags: bool,
        tags: Vec<String>,
    ) {
        for (index, &vertex) in vertices.iter().enumerate() {
            self.corner_vertices.push(vertex);
            let corner_source = match source_corners {
                Some(list) => SourceIndex::Direct(list[index]),
                None => SourceIndex::None,
            };
            self.corner_sources.push(corner_source);
        }
        self.face_offsets.push(self.corner_vertices.len() as u32);
        self.face_sources.push(source_face);
        self.face_keep_tags.push(keep_tags);
        self.face_tags.push(tags);
    }

    fn build(self) -> MeshData {
        let vertex_count = self.positions.len() / 3;
        let face_count = self.face_sources.len();
        let corner_count = self.corner_vertices.len();
        let (edge_vertices, corner_edges) = derive_edges(vertex_count, &self.face_offsets, &self.corner_vertices);
        let edge_count = edge_vertices.len() / 2;

        let mut attributes = MeshAttributes::default();

        if self.vertex_sources.iter().any(|entry| !matches!(entry, SourceIndex::None)) {
            for column in &self.source.attributes.point {
                let mut buffer = AttributeBuffer::new_zeroed(column.buffer.kind(), vertex_count * column.size);
                for (target, entry) in self.vertex_sources.iter().enumerate() {
                    if let SourceIndex::Direct(source_vertex) = entry {
                        copy_attribute_slot(&column.buffer, *source_vertex, &mut buffer, target, column.size);
                    }
                }
                attributes.point.push(AttributeColumn {
                    name: column.name.clone(),
                    size: column.size,
                    buffer,
                });
            }
        }

        for column in &self.source.attributes.face {
            let mut buffer = AttributeBuffer::new_zeroed(column.buffer.kind(), face_count * column.size);
            let is_tag = column.name.starts_with(TAG_PREFIX);
            for face in 0..face_count {
                let Some(source_face) = self.face_sources[face] else {
                    continue;
                };
                if is_tag && !self.face_keep_tags[face] {
                    continue;
                }
                copy_attribute_slot(&column.buffer, source_face, &mut buffer, face, column.size);
            }
            attributes.face.push(AttributeColumn {
                name: column.name.clone(),
                size: column.size,
                buffer,
            });
        }

        for (face, tags) in self.face_tags.iter().enumerate() {
            for tag in tags {
                let full_name = format!("{TAG_PREFIX}{tag}");
                if let Some(existing) = attributes.face.iter_mut().find(|col| col.name == full_name) {
                    if let AttributeBuffer::Uint8(ref mut values) = existing.buffer {
                        values[face] = 1;
                    }
                } else {
                    let mut values = vec![0u8; face_count];
                    values[face] = 1;
                    attributes.face.push(AttributeColumn {
                        name: full_name,
                        size: 1,
                        buffer: AttributeBuffer::Uint8(values),
                    });
                }
            }
        }

        for column in &self.source.attributes.corner {
            let mut buffer = AttributeBuffer::new_zeroed(column.buffer.kind(), corner_count * column.size);
            for (target, entry) in self.corner_sources.iter().enumerate() {
                if let SourceIndex::Direct(source_corner) = entry {
                    copy_attribute_slot(&column.buffer, *source_corner, &mut buffer, target, column.size);
                }
            }
            attributes.corner.push(AttributeColumn {
                name: column.name.clone(),
                size: column.size,
                buffer,
            });
        }

        for column in &self.source.attributes.edge {
            let buffer = AttributeBuffer::new_zeroed(column.buffer.kind(), edge_count * column.size);
            attributes.edge.push(AttributeColumn {
                name: column.name.clone(),
                size: column.size,
                buffer,
            });
        }

        MeshData {
            positions: self.positions.into_iter().map(|value| value as f32).collect(),
            face_offsets: self.face_offsets,
            corner_vertices: self.corner_vertices,
            edge_vertices,
            corner_edges,
            attributes,
        }
    }
}

fn copy_attribute_slot(
    source: &AttributeBuffer,
    source_slot: usize,
    target: &mut AttributeBuffer,
    target_slot: usize,
    size: usize,
) {
    let source_start = source_slot * size;
    let target_start = target_slot * size;
    match (source, target) {
        (AttributeBuffer::Float32(from), AttributeBuffer::Float32(to)) => {
            to[target_start..target_start + size].copy_from_slice(&from[source_start..source_start + size]);
        }
        (AttributeBuffer::Uint8(from), AttributeBuffer::Uint8(to)) => {
            to[target_start..target_start + size].copy_from_slice(&from[source_start..source_start + size]);
        }
        (AttributeBuffer::Uint16(from), AttributeBuffer::Uint16(to)) => {
            to[target_start..target_start + size].copy_from_slice(&from[source_start..source_start + size]);
        }
        (AttributeBuffer::Uint32(from), AttributeBuffer::Uint32(to)) => {
            to[target_start..target_start + size].copy_from_slice(&from[source_start..source_start + size]);
        }
        (AttributeBuffer::Int32(from), AttributeBuffer::Int32(to)) => {
            to[target_start..target_start + size].copy_from_slice(&from[source_start..source_start + size]);
        }
        _ => {}
    }
}

struct LoopTopology {
    edge_vertices: Vec<u32>,
    edge_count: usize,
    loop_vertex: Vec<u32>,
    loop_edge: Vec<u32>,
    loop_face: Vec<usize>,
    loop_next: Vec<usize>,
    loop_prev: Vec<usize>,
    loop_radial_next: Vec<usize>,
    edge_loops: Vec<Vec<usize>>,
    vertex_edges: Vec<Vec<usize>>,
}

fn build_loop_topology(mesh: &MeshData) -> LoopTopology {
    let corner_count = mesh.corner_count();
    let face_count = mesh.face_count();
    let vertex_count = mesh.vertex_count();
    let (edge_vertices, corner_edges) = if !mesh.edge_vertices.is_empty() && mesh.corner_edges.len() == corner_count {
        (mesh.edge_vertices.clone(), mesh.corner_edges.clone())
    } else {
        derive_edges(vertex_count, &mesh.face_offsets, &mesh.corner_vertices)
    };
    let edge_count = edge_vertices.len() / 2;

    let mut loop_vertex = Vec::with_capacity(corner_count);
    let mut loop_edge = Vec::with_capacity(corner_count);
    let mut loop_face = Vec::with_capacity(corner_count);
    let mut loop_next = vec![0usize; corner_count];
    let mut loop_prev = vec![0usize; corner_count];
    let mut edge_loops = vec![Vec::with_capacity(2); edge_count];

    for face in 0..face_count {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        for corner in start..end {
            let edge = corner_edges[corner] as usize;
            loop_vertex.push(mesh.corner_vertices[corner]);
            loop_edge.push(corner_edges[corner]);
            loop_face.push(face);
            loop_next[corner] = if corner + 1 == end { start } else { corner + 1 };
            loop_prev[corner] = if corner == start { end - 1 } else { corner - 1 };
            edge_loops[edge].push(corner);
        }
    }

    let mut loop_radial_next = (0..corner_count).collect::<Vec<usize>>();
    for edge in 0..edge_count {
        let list = &edge_loops[edge];
        if list.len() > 1 {
            for index in 0..list.len() {
                loop_radial_next[list[index]] = list[(index + 1) % list.len()];
            }
        }
    }

    let mut vertex_edges = vec![Vec::new(); vertex_count];
    for edge in 0..edge_count {
        vertex_edges[edge_vertices[edge * 2] as usize].push(edge);
        vertex_edges[edge_vertices[edge * 2 + 1] as usize].push(edge);
    }

    LoopTopology {
        edge_vertices,
        edge_count,
        loop_vertex,
        loop_edge,
        loop_face,
        loop_next,
        loop_prev,
        loop_radial_next,
        edge_loops,
        vertex_edges,
    }
}

#[inline]
fn vertex_position(mesh: &MeshData, vertex: usize) -> [f64; 3] {
    [
        mesh.positions[vertex * 3] as f64,
        mesh.positions[vertex * 3 + 1] as f64,
        mesh.positions[vertex * 3 + 2] as f64,
    ]
}

#[inline]
fn other_edge_vertex(edge_vertices: &[u32], edge: usize, vertex: u32) -> u32 {
    let first = edge_vertices[edge * 2];
    if first == vertex {
        edge_vertices[edge * 2 + 1]
    } else {
        first
    }
}

fn compute_face_normals(mesh: &MeshData) -> Vec<[f64; 3]> {
    let face_count = mesh.face_count();
    let mut normals = Vec::with_capacity(face_count);
    for face in 0..face_count {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        let mut normal = [0.0, 0.0, 0.0];
        if end - start >= 3 {
            let count = end - start;
            for offset in 0..count {
                let current = vertex_position(mesh, mesh.corner_vertices[start + offset] as usize);
                let next = vertex_position(mesh, mesh.corner_vertices[start + ((offset + 1) % count)] as usize);
                normal[0] += (current[1] - next[1]) * (current[2] + next[2]);
                normal[1] += (current[2] - next[2]) * (current[0] + next[0]);
                normal[2] += (current[0] - next[0]) * (current[1] + next[1]);
            }
        }
        normals.push(normalize3(normal));
    }
    normals
}

fn emit_cutoff_corner(
    builder: &mut MeshBuilderCollector<'_>,
    bridges: &[Vec<u32>],
    reversed: bool,
    tag_name: &str,
) -> usize {
    let oriented_bridges: Vec<Vec<u32>> = if reversed {
        bridges.iter().rev().map(|bridge| bridge.iter().copied().rev().collect()).collect()
    } else {
        bridges.to_vec()
    };
    let mut center = [0.0, 0.0, 0.0];
    for bridge in &oriented_bridges {
        center = add3(center, builder.point_position(bridge[0]));
    }
    center = scale3(center, 1.0 / oriented_bridges.len() as f64);

    let mut inner_points = Vec::with_capacity(oriented_bridges.len());
    for bridge in &oriented_bridges {
        let corner_pos = builder.point_position(bridge[0]);
        inner_points.push(builder.add_point(midpoint3(corner_pos, center), None));
    }

    let mut emitted_faces = 0;
    for side_index in 0..oriented_bridges.len() {
        let next_side = (side_index + 1) % oriented_bridges.len();
        let mut raw_poly = Vec::with_capacity(oriented_bridges[side_index].len() + 2);
        raw_poly.extend_from_slice(&oriented_bridges[side_index]);
        raw_poly.push(inner_points[next_side]);
        raw_poly.push(inner_points[side_index]);
        let mut cleaned = Vec::with_capacity(raw_poly.len());
        for (index, &point) in raw_poly.iter().enumerate() {
            let previous = raw_poly[(index + raw_poly.len() - 1) % raw_poly.len()];
            if point != previous {
                cleaned.push(point);
            }
        }
        let unique_count = cleaned.iter().copied().collect::<BTreeSet<u32>>().len();
        if cleaned.len() >= 3 && unique_count == cleaned.len() {
            builder.add_face(&cleaned, None, None, false, vec![tag_name.to_string()]);
            emitted_faces += 1;
        }
    }
    let unique_inner = inner_points.iter().copied().collect::<BTreeSet<u32>>().len();
    if inner_points.len() >= 3 && unique_inner == inner_points.len() {
        builder.add_face(&inner_points, None, None, false, vec![tag_name.to_string()]);
        emitted_faces += 1;
    }
    emitted_faces
}

#[allow(clippy::too_many_arguments)]
fn emit_grid_fill_corner(
    builder: &mut MeshBuilderCollector<'_>,
    corner_position: [f64; 3],
    bridges: &[Vec<u32>],
    bridge_corners: &[[f64; 3]],
    segments: usize,
    profile: f64,
    exponent: f64,
    spacing_cache: &mut BTreeMap<usize, (Vec<f64>, Vec<f64>)>,
    reversed: bool,
    tag_name: &str,
) -> usize {
    let oriented_bridges: Vec<Vec<u32>> = if reversed {
        bridges.iter().rev().map(|bridge| bridge.iter().copied().rev().collect()).collect()
    } else {
        bridges.to_vec()
    };
    let oriented_corners: Vec<[f64; 3]> = if reversed {
        bridge_corners.iter().copied().rev().collect()
    } else {
        bridge_corners.to_vec()
    };
    let side_count = oriented_bridges.len();
    let boundary_corners: Vec<[f64; 3]> = oriented_bridges
        .iter()
        .map(|bridge| builder.point_position(bridge[0]))
        .collect();

    let grid = if is_trihedral_cube_corner(corner_position, &boundary_corners, exponent) {
        let mut octant = build_cube_corner_octant_vmesh(segments, exponent, spacing_cache);
        for side_index in 0..3 {
            for ring_index in 0..=octant.half_segments {
                for segment_index in 0..=segments {
                    let slot = octant.slot(side_index, ring_index, segment_index);
                    octant.coordinates[slot] = transform_from_unit_cube(
                        octant.coordinates[slot],
                        boundary_corners[0],
                        boundary_corners[1],
                        boundary_corners[2],
                        corner_position,
                    );
                }
            }
        }
        octant
    } else {
        let start_positions: Vec<[f64; 3]> = oriented_bridges
            .iter()
            .map(|bridge| builder.point_position(bridge[0]))
            .collect();
        let end_positions: Vec<[f64; 3]> = oriented_bridges
            .iter()
            .map(|bridge| builder.point_position(bridge[bridge.len() - 1]))
            .collect();
        let mut sampler = |side_index: usize, step: usize, segment_count: usize| -> [f64; 3] {
            let start_point = start_positions[side_index];
            let end_point = end_positions[side_index];
            if step == 0 {
                return start_point;
            }
            if step == segment_count {
                return end_point;
            }
            let local_corner = oriented_corners[side_index];
            let (x_values, y_values) = get_spacing(spacing_cache, segment_count, exponent);
            add3(
                add3(local_corner, scale3(subtract3(start_point, local_corner), 1.0 - x_values[step])),
                scale3(subtract3(end_point, local_corner), 1.0 - y_values[step]),
            )
        };

        let mut general = VmeshGrid::new(side_count, 2);
        let mut boundary_centroid = [0.0, 0.0, 0.0];
        for side_index in 0..side_count {
            let start_point = start_positions[side_index];
            let p1 = sampler(side_index, 1, 2);
            let slot0 = general.slot(side_index, 0, 0);
            let slot1 = general.slot(side_index, 0, 1);
            general.coordinates[slot0] = start_point;
            general.coordinates[slot1] = p1;
            boundary_centroid = add3(boundary_centroid, start_point);
        }
        boundary_centroid = scale3(boundary_centroid, 1.0 / side_count as f64);
        let fullness = find_profile_fullness(profile, segments, exponent);
        let center_direction = subtract3(corner_position, boundary_centroid);
        let center_slot = general.slot(0, 1, 1);
        general.coordinates[center_slot] = if length3(center_direction) > 1e-7 {
            add3(boundary_centroid, scale3(center_direction, fullness))
        } else {
            boundary_centroid
        };
        general.copy_equiv_coords();

        while general.segments < segments {
            general = cubic_subdivide_vmesh(&mut general, &mut sampler);
        }
        if general.segments != segments {
            general = interpolate_vmesh(&general, segments, &mut sampler);
        }
        general
    };

    let mut point_handles: Vec<Option<u32>> = vec![None; grid.coordinates.len()];
    for side_index in 0..side_count {
        let bridge = &oriented_bridges[side_index];
        for step in 0..=segments {
            point_handles[grid.slot(side_index, 0, step)] = Some(bridge[step]);
        }
    }

    let mut resolve_canonical_handle = |builder: &mut MeshBuilderCollector<'_>,
                                        side_index: usize,
                                        ring_index: usize,
                                        segment_index: usize|
     -> u32 {
        if ring_index == 0 {
            return oriented_bridges[side_index][segment_index];
        }
        if segment_index == 0 {
            return oriented_bridges[(side_index + side_count - 1) % side_count][segments - ring_index];
        }
        if segment_index == segments {
            return oriented_bridges[(side_index + 1) % side_count][ring_index];
        }
        let (canon_side, canon_ring, canon_segment) = grid.canonical_tuple(side_index, ring_index, segment_index);
        if canon_ring == 0 {
            return oriented_bridges[canon_side][canon_segment];
        }
        if canon_segment == 0 {
            return oriented_bridges[(canon_side + side_count - 1) % side_count][segments - canon_ring];
        }
        if canon_segment == segments {
            return oriented_bridges[(canon_side + 1) % side_count][canon_ring];
        }
        let slot = grid.slot(canon_side, canon_ring, canon_segment);
        if let Some(handle) = point_handles[slot] {
            handle
        } else {
            let handle = builder.add_point(grid.coordinates[slot], None);
            point_handles[slot] = Some(handle);
            handle
        }
    };

    let mut emitted_faces = 0;
    let odd_offset = usize::from(grid.is_odd);
    for side_index in 0..side_count {
        for ring_index in 0..grid.half_segments {
            for segment_index in 0..(grid.half_segments + odd_offset) {
                let quad = [
                    resolve_canonical_handle(builder, side_index, ring_index, segment_index),
                    resolve_canonical_handle(builder, side_index, ring_index, segment_index + 1),
                    resolve_canonical_handle(builder, side_index, ring_index + 1, segment_index + 1),
                    resolve_canonical_handle(builder, side_index, ring_index + 1, segment_index),
                ];
                builder.add_face(&quad, None, None, false, vec![tag_name.to_string()]);
                emitted_faces += 1;
            }
        }
    }
    if grid.is_odd {
        let mut center_ring = Vec::with_capacity(side_count);
        for side_index in 0..side_count {
            center_ring.push(resolve_canonical_handle(builder, side_index, grid.half_segments, grid.half_segments));
        }
        let unique_center = center_ring.iter().copied().collect::<BTreeSet<u32>>().len();
        if center_ring.len() >= 3 && unique_center == center_ring.len() {
            builder.add_face(&center_ring, None, None, false, vec![tag_name.to_string()]);
            emitted_faces += 1;
        }
    }
    emitted_faces
}

fn apply_edge_markings(mesh: &mut MeshData, mark_seam: bool, mark_sharp: bool, name: &str) {
    if !mark_seam && !mark_sharp {
        return;
    }
    let strip_name = format!("{TAG_PREFIX}{name}.strip");
    let corner_name = format!("{TAG_PREFIX}{name}.corner");
    let face_count = mesh.face_count();
    let mut is_bevel_face = vec![false; face_count];
    if let Some(column) = mesh.attributes.face.iter().find(|col| col.name == strip_name) {
        if let AttributeBuffer::Uint8(values) = &column.buffer {
            for face in 0..face_count {
                if values[face] != 0 {
                    is_bevel_face[face] = true;
                }
            }
        }
    }
    if let Some(column) = mesh.attributes.face.iter().find(|col| col.name == corner_name) {
        if let AttributeBuffer::Uint8(values) = &column.buffer {
            for face in 0..face_count {
                if values[face] != 0 {
                    is_bevel_face[face] = true;
                }
            }
        }
    }
    if !is_bevel_face.iter().any(|&flag| flag) {
        return;
    }

    let edge_count = mesh.edge_count();
    let mut edge_faces_list = vec![Vec::with_capacity(2); edge_count];
    for face in 0..face_count {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        for corner in start..end {
            edge_faces_list[mesh.corner_edges[corner] as usize].push(face);
        }
    }
    let mut edge_is_border = vec![false; edge_count];
    for edge in 0..edge_count {
        let faces = &edge_faces_list[edge];
        let has_bevel = faces.iter().any(|&face| is_bevel_face[face]);
        let has_non_bevel = faces.iter().any(|&face| !is_bevel_face[face]);
        if has_bevel && (has_non_bevel || faces.len() == 1) {
            edge_is_border[edge] = true;
        }
    }

    let stamp = |edge_columns: &mut Vec<AttributeColumn>, attribute_name: &str| {
        if let Some(existing) = edge_columns.iter_mut().find(|col| col.name == attribute_name) {
            if let AttributeBuffer::Uint8(ref mut values) = existing.buffer {
                for edge in 0..edge_count {
                    if edge_is_border[edge] {
                        values[edge] = 1;
                    }
                }
                return;
            }
        }
        let mut values = vec![0u8; edge_count];
        for edge in 0..edge_count {
            if edge_is_border[edge] {
                values[edge] = 1;
            }
        }
        edge_columns.push(AttributeColumn {
            name: attribute_name.to_string(),
            size: 1,
            buffer: AttributeBuffer::Uint8(values),
        });
    };

    if mark_seam {
        stamp(&mut mesh.attributes.edge, "seam");
    }
    if mark_sharp {
        stamp(&mut mesh.attributes.edge, "sharp");
    }
}

fn find_edge_bevel_weights(mesh: &MeshData, use_weights: bool) -> Option<Vec<f64>> {
    if !use_weights {
        return None;
    }
    let column = mesh.attributes.edge.iter().find(|col| col.name == "bevel_weight")?;
    if column.size != 1 {
        return None;
    }
    match &column.buffer {
        AttributeBuffer::Float32(values) => Some(values.iter().map(|&value| value as f64).collect()),
        _ => None,
    }
}

fn bevel_vertices_core(
    mesh: &MeshData,
    topology: &LoopTopology,
    selection_mask: &[u8],
    options: &BevelOptions,
    profile: f64,
    profile_clamped: bool,
    exponent: f64,
) -> Result<BevelOutcome, String> {
    let vertex_count = mesh.vertex_count();
    let face_count = mesh.face_count();
    let selected_count: usize = selection_mask.iter().map(|&flag| usize::from(flag != 0)).sum();
    if selected_count == 0 {
        return Err("The vertex rule selects no vertices to bevel.".to_string());
    }
    let weight_data = find_edge_bevel_weights(mesh, options.use_weights);

    let mut edge_lengths = Vec::with_capacity(topology.edge_count);
    for edge in 0..topology.edge_count {
        let first = topology.edge_vertices[edge * 2] as usize;
        let second = topology.edge_vertices[edge * 2 + 1] as usize;
        edge_lengths.push(distance3(vertex_position(mesh, first), vertex_position(mesh, second)));
    }

    let mut effective_width = options.width;
    let mut selected_vertices = Vec::with_capacity(selected_count);
    for vertex in 0..vertex_count {
        if selection_mask[vertex] == 0 {
            continue;
        }
        let incident = &topology.vertex_edges[vertex];
        if incident.len() < 2 {
            return Err(format!("Vertex {vertex} needs at least two edges to bevel."));
        }
        selected_vertices.push(vertex);
        for &edge in incident {
            let length = edge_lengths[edge];
            if length < 1e-8 {
                continue;
            }
            if options.clamp_overlap {
                if options.offset_type == BevelOffsetType::Percent {
                    effective_width = effective_width.min(50.0);
                } else {
                    effective_width = effective_width.min(CLAMP_FRACTION * length);
                }
            }
        }
    }
    let clamped = effective_width < options.width;

    let mut builder = MeshBuilderCollector::new(mesh);
    let mut original_points: HashMap<usize, u32> = HashMap::new();
    let mut slide_points: HashMap<(usize, usize), u32> = HashMap::new();

    for &vertex in &selected_vertices {
        let origin = vertex_position(mesh, vertex);
        for &edge in &topology.vertex_edges[vertex] {
            let edge_length = edge_lengths[edge];
            let weight = weight_data.as_ref().map_or(1.0, |weights| weights[edge]);
            let base_amount = effective_width * weight;
            let mut distance = if options.offset_type == BevelOffsetType::Percent {
                edge_length * (base_amount / 100.0)
            } else {
                base_amount
            };
            if options.clamp_overlap {
                distance = distance.min(CLAMP_FRACTION * edge_length);
            }
            let other = other_edge_vertex(&topology.edge_vertices, edge, vertex as u32) as usize;
            let direction = normalize3(subtract3(vertex_position(mesh, other), origin));
            let handle = builder.add_point(add3(origin, scale3(direction, distance)), None);
            slide_points.insert((vertex, edge), handle);
        }
    }

    let mut spacing_cache: BTreeMap<usize, (Vec<f64>, Vec<f64>)> = BTreeMap::new();
    let mut curves: HashMap<(usize, u32, u32), Vec<u32>> = HashMap::new();

    for face in 0..face_count {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        let mut vertices: Vec<u32> = Vec::new();
        let mut source_corners: Vec<usize> = Vec::new();
        for loop_index in start..end {
            let vertex = topology.loop_vertex[loop_index] as usize;
            if selection_mask[vertex] == 0 {
                let handle = *original_points
                    .entry(vertex)
                    .or_insert_with(|| builder.add_point(vertex_position(mesh, vertex), Some(vertex)));
                vertices.push(handle);
                source_corners.push(loop_index);
                continue;
            }
            let incoming = topology.loop_edge[topology.loop_prev[loop_index]] as usize;
            let outgoing = topology.loop_edge[loop_index] as usize;
            let first_slide = slide_points[&(vertex, incoming)];
            let second_slide = slide_points[&(vertex, outgoing)];
            let bridge = build_curve(
                mesh,
                &mut builder,
                &mut curves,
                &mut spacing_cache,
                vertex,
                first_slide,
                second_slide,
                vertex_position(mesh, vertex),
                options.segments,
                exponent,
            );
            for point in bridge {
                if vertices.last().copied() == Some(point) {
                    continue;
                }
                vertices.push(point);
                source_corners.push(loop_index);
            }
        }
        while vertices.len() > 1 && vertices.first() == vertices.last() {
            vertices.pop();
            source_corners.pop();
        }
        if vertices.len() >= 3 {
            builder.add_face(&vertices, Some(face), Some(&source_corners), true, Vec::new());
        }
    }

    let mut directed_edges: BTreeSet<(u32, u32)> = BTreeSet::new();
    for face in 0..(builder.face_offsets.len() - 1) {
        let start = builder.face_offsets[face] as usize;
        let end = builder.face_offsets[face + 1] as usize;
        for corner in start..end {
            let next = if corner + 1 == end { start } else { corner + 1 };
            directed_edges.insert((builder.corner_vertices[corner], builder.corner_vertices[next]));
        }
    }

    let mut corner_faces = 0;
    let mut filled_corners = 0;
    let corner_tag = format!("{}.corner", options.name);

    for &vertex in &selected_vertices {
        let any_edge = topology.vertex_edges[vertex][0];
        let start_loop = topology.edge_loops[any_edge]
            .iter()
            .map(|&loop_index| {
                if topology.loop_vertex[loop_index] as usize == vertex {
                    loop_index
                } else {
                    topology.loop_next[loop_index]
                }
            })
            .next();
        let Some(start_loop) = start_loop else {
            continue;
        };

        let mut bridges: Vec<Vec<u32>> = Vec::new();
        let mut ring: Vec<u32> = Vec::new();
        let mut current_loop = start_loop;
        let mut guard = 0;
        let mut open = false;
        loop {
            let incoming = topology.loop_edge[topology.loop_prev[current_loop]] as usize;
            let outgoing = topology.loop_edge[current_loop] as usize;
            let slide_in = slide_points[&(vertex, incoming)];
            let slide_out = slide_points[&(vertex, outgoing)];
            let bridge = build_curve(
                mesh,
                &mut builder,
                &mut curves,
                &mut spacing_cache,
                vertex,
                slide_in,
                slide_out,
                vertex_position(mesh, vertex),
                options.segments,
                exponent,
            );
            for &point in &bridge[..bridge.len() - 1] {
                ring.push(point);
            }
            bridges.push(bridge);
            let across = topology.loop_radial_next[current_loop];
            if across == current_loop {
                open = true;
                break;
            }
            current_loop = topology.loop_next[across];
            guard += 1;
            if current_loop == start_loop || guard >= 1024 {
                break;
            }
        }
        if open || ring.len() < 3 {
            continue;
        }
        let mut same_direction = 0;
        let mut opposite_direction = 0;
        for index in 0..ring.len() {
            let from = ring[index];
            let to = ring[(index + 1) % ring.len()];
            if directed_edges.contains(&(from, to)) {
                same_direction += 1;
            }
            if directed_edges.contains(&(to, from)) {
                opposite_direction += 1;
            }
        }
        let reversed = same_direction > opposite_direction;
        filled_corners += 1;
        if options.segments == 1 || bridges.len() < 3 {
            let polygon = if reversed {
                ring.into_iter().rev().collect::<Vec<u32>>()
            } else {
                ring
            };
            builder.add_face(&polygon, None, None, false, vec![corner_tag.clone()]);
            corner_faces += 1;
        } else if options.vmesh_method == BevelVmeshMethod::Cutoff {
            corner_faces += emit_cutoff_corner(&mut builder, &bridges, reversed, &corner_tag);
        } else {
            let corner_pos = vertex_position(mesh, vertex);
            let bridge_corners = vec![corner_pos; bridges.len()];
            corner_faces += emit_grid_fill_corner(
                &mut builder,
                corner_pos,
                &bridges,
                &bridge_corners,
                options.segments,
                profile,
                exponent,
                &mut spacing_cache,
                reversed,
                &corner_tag,
            );
        }
    }

    let mut built = builder.build();
    apply_edge_markings(&mut built, options.mark_seam, options.mark_sharp, &options.name);
    Ok(BevelOutcome {
        mesh: built,
        width: effective_width,
        profile,
        profile_clamped,
        clamped,
        bevel_edges: selected_count,
        strip_faces: 0,
        corner_faces,
        filled_corners,
    })
}

#[allow(clippy::too_many_arguments)]
fn build_curve(
    _mesh: &MeshData,
    builder: &mut MeshBuilderCollector<'_>,
    curves: &mut HashMap<(usize, u32, u32), Vec<u32>>,
    spacing_cache: &mut BTreeMap<usize, (Vec<f64>, Vec<f64>)>,
    vertex: usize,
    from: u32,
    to: u32,
    corner: [f64; 3],
    segments: usize,
    exponent: f64,
) -> Vec<u32> {
    let low = from.min(to);
    let high = from.max(to);
    let key = (vertex, low, high);
    if !curves.contains_key(&key) {
        let low_pos = builder.point_position(low);
        let high_pos = builder.point_position(high);
        let mut points = Vec::with_capacity(segments + 1);
        points.push(low);
        if segments > 1 {
            let (x_values, y_values) = get_spacing(spacing_cache, segments, exponent);
            let to_low = subtract3(low_pos, corner);
            let to_high = subtract3(high_pos, corner);
            for step in 1..segments {
                let point_pos = add3(
                    add3(corner, scale3(to_low, 1.0 - x_values[step])),
                    scale3(to_high, 1.0 - y_values[step]),
                );
                points.push(builder.add_point(point_pos, None));
            }
        }
        points.push(high);
        curves.insert(key, points);
    }
    let stored = &curves[&key];
    if from == stored[0] {
        stored.clone()
    } else {
        stored.iter().copied().rev().collect()
    }
}

#[derive(Clone, Copy)]
struct CornerRecord {
    face: usize,
    loop_index: usize,
    vertex: usize,
    incoming: usize,
    outgoing: usize,
    in_beveled: bool,
    out_beveled: bool,
}

struct SlideNeed {
    vertex: usize,
    slide_edge: usize,
    bevel_edge: usize,
    face: usize,
    sine: f64,
    edge_length: f64,
    scale_factor: f64,
}

/// Bevels selected edges or vertices on a mesh with full BMesh-equivalent corner & superellipse fidelity.
pub fn bevel_mesh(
    mesh: &MeshData,
    selection_mask: &[u8],
    options: &BevelOptions,
) -> Result<BevelOutcome, String> {
    if !options.width.is_finite() || options.width <= 0.0 || options.width > 1e6 {
        return Err(format!("bevel width must be finite and positive, got {}.", options.width));
    }
    if options.segments == 0 || options.segments > MAX_BEVEL_SEGMENTS {
        return Err(format!(
            "bevel segments must be from 1 to {MAX_BEVEL_SEGMENTS}, got {}.",
            options.segments
        ));
    }
    if !options.profile.is_finite() || options.profile < 0.0 || options.profile > 1.0 {
        return Err(format!("bevel profile must be from 0 to 1, got {}.", options.profile));
    }
    if !options.spread.is_finite() || options.spread < 0.0 || options.spread > 1e6 {
        return Err(format!("bevel spread must be non-negative and finite, got {}.", options.spread));
    }

    let profile = options.profile.min(MAXIMUM_PROFILE);
    let profile_clamped = profile < options.profile;
    let exponent = profile_exponent(profile);
    let topology = build_loop_topology(mesh);

    if options.affect == BevelAffect::Vertices {
        if selection_mask.len() != mesh.vertex_count() {
            return Err(format!(
                "Vertex selection mask length {} does not match mesh vertex count {}.",
                selection_mask.len(),
                mesh.vertex_count()
            ));
        }
        return bevel_vertices_core(mesh, &topology, selection_mask, options, profile, profile_clamped, exponent);
    }

    if selection_mask.len() != topology.edge_count {
        return Err(format!(
            "Edge selection mask length {} does not match mesh edge count {}.",
            selection_mask.len(),
            topology.edge_count
        ));
    }

    let weight_data = find_edge_bevel_weights(mesh, options.use_weights);
    let mut beveled = vec![0u8; topology.edge_count];
    let mut bevel_count = 0usize;
    for edge in 0..topology.edge_count {
        if selection_mask[edge] == 0 {
            continue;
        }
        if let Some(weights) = &weight_data {
            if weights[edge] <= 0.0 {
                continue;
            }
        }
        beveled[edge] = 1;
        bevel_count += 1;
    }
    if bevel_count == 0 {
        return Err("The edge rule selects no edges with two faces. Check tags with mesh_inspect, or lower angle.".to_string());
    }

    let face_normals = compute_face_normals(mesh);
    let mut edge_scale = vec![0.0_f64; topology.edge_count];
    for edge in 0..topology.edge_count {
        if beveled[edge] == 0 {
            continue;
        }
        let edge_loops = &topology.edge_loops[edge];
        if edge_loops.len() != 2 || topology.loop_vertex[edge_loops[0]] == topology.loop_vertex[edge_loops[1]] {
            return Err(format!(
                "Edge {edge} needs exactly two consistently wound faces to bevel. Run mesh_inspect and fix non-manifold or flipped faces first."
            ));
        }
        let weight = weight_data.as_ref().map_or(1.0, |weights| weights[edge]);
        let face_a = topology.loop_face[edge_loops[0]];
        let face_b = topology.loop_face[edge_loops[1]];
        let normal_dot = dot3(face_normals[face_a], face_normals[face_b]).clamp(-1.0, 1.0);
        let interior_angle = std::f64::consts::PI - normal_dot.acos();
        edge_scale[edge] = match options.offset_type {
            BevelOffsetType::Width => weight / (2.0 * (interior_angle * 0.5).sin()).max(1e-6),
            BevelOffsetType::Depth => weight / (interior_angle * 0.5).cos().abs().max(1e-6),
            _ => weight,
        };
    }

    let profile_reach = profile_depth_reach(exponent);
    let mut beveled_degree = vec![0usize; mesh.vertex_count()];
    for edge in 0..topology.edge_count {
        if beveled[edge] == 0 {
            continue;
        }
        beveled_degree[topology.edge_vertices[edge * 2] as usize] += 1;
        beveled_degree[topology.edge_vertices[edge * 2 + 1] as usize] += 1;
    }

    let mut slide_needs: BTreeMap<(usize, usize, usize), SlideNeed> = BTreeMap::new();
    let mut effective_width = options.width;
    let face_count = mesh.face_count();
    let mut corners = Vec::with_capacity(mesh.corner_count());

    for face in 0..face_count {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        for loop_index in start..end {
            let vertex = topology.loop_vertex[loop_index] as usize;
            let incoming = topology.loop_edge[topology.loop_prev[loop_index]] as usize;
            let outgoing = topology.loop_edge[loop_index] as usize;
            let in_beveled = beveled[incoming] == 1;
            let out_beveled = beveled[outgoing] == 1;
            corners.push(CornerRecord {
                face,
                loop_index,
                vertex,
                incoming,
                outgoing,
                in_beveled,
                out_beveled,
            });
            if in_beveled == out_beveled {
                continue;
            }
            let bevel_edge = if in_beveled { incoming } else { outgoing };
            let slide_edge = if in_beveled { outgoing } else { incoming };
            let origin = vertex_position(mesh, vertex);
            let slide_other = other_edge_vertex(&topology.edge_vertices, slide_edge, vertex as u32) as usize;
            let bevel_other = other_edge_vertex(&topology.edge_vertices, bevel_edge, vertex as u32) as usize;
            let along = subtract3(vertex_position(mesh, slide_other), origin);
            let across = normalize3(subtract3(vertex_position(mesh, bevel_other), origin));
            let edge_length = length3(along);
            let sine = length3(cross3(normalize3(along), across));
            if sine < 1e-6 {
                return Err(format!(
                    "Face {face} has a beveled edge parallel to its neighbour at vertex {vertex}; bevel cannot slide there."
                ));
            }
            let key = if options.loop_slide {
                (vertex, slide_edge, 0)
            } else {
                (vertex, face, loop_index)
            };
            let scale_factor = edge_scale[bevel_edge];
            let entry = slide_needs.entry(key).or_insert(SlideNeed {
                vertex,
                slide_edge,
                bevel_edge,
                face,
                sine: f64::INFINITY,
                edge_length,
                scale_factor,
            });
            entry.sine = entry.sine.min(sine);
            entry.scale_factor = entry.scale_factor.max(scale_factor);
            if options.clamp_overlap {
                let candidate = match options.offset_type {
                    BevelOffsetType::Percent => 50.0 / entry.scale_factor.max(1e-6),
                    BevelOffsetType::Absolute => {
                        (CLAMP_FRACTION * edge_length) / (entry.scale_factor * profile_reach).max(1e-6)
                    }
                    _ => (CLAMP_FRACTION * edge_length * entry.sine) / (entry.scale_factor * profile_reach).max(1e-6),
                };
                effective_width = effective_width.min(candidate);
            }
        }
    }

    if options.clamp_overlap {
        for corner in &corners {
            if !corner.in_beveled || !corner.out_beveled {
                continue;
            }
            let origin = vertex_position(mesh, corner.vertex);
            let in_other = other_edge_vertex(&topology.edge_vertices, corner.incoming, corner.vertex as u32) as usize;
            let out_other = other_edge_vertex(&topology.edge_vertices, corner.outgoing, corner.vertex as u32) as usize;
            let first_length = distance3(vertex_position(mesh, in_other), origin);
            let second_length = distance3(vertex_position(mesh, out_other), origin);
            let max_scale = edge_scale[corner.incoming].max(edge_scale[corner.outgoing]).max(1e-6);
            let candidate = if options.offset_type == BevelOffsetType::Percent {
                50.0 / max_scale
            } else {
                (CLAMP_FRACTION * first_length.min(second_length)) / (max_scale * profile_reach)
            };
            effective_width = effective_width.min(candidate);
        }
    }
    let clamped = effective_width < options.width;

    let mut builder = MeshBuilderCollector::new(mesh);
    let mut original_points: HashMap<usize, u32> = HashMap::new();
    let mut slide_points: BTreeMap<(usize, usize, usize), u32> = BTreeMap::new();

    for (key, need) in &slide_needs {
        let origin = vertex_position(mesh, need.vertex);
        let amount = effective_width * need.scale_factor;
        let slide_distance = match options.offset_type {
            BevelOffsetType::Percent => need.edge_length * (amount / 100.0),
            BevelOffsetType::Absolute => amount,
            _ => amount / need.sine,
        };
        let slide_other = other_edge_vertex(&topology.edge_vertices, need.slide_edge, need.vertex as u32) as usize;
        let slide_direction = normalize3(subtract3(vertex_position(mesh, slide_other), origin));
        let direction = if options.loop_slide {
            slide_direction
        } else {
            let bevel_other = other_edge_vertex(&topology.edge_vertices, need.bevel_edge, need.vertex as u32) as usize;
            let bevel_direction = normalize3(subtract3(vertex_position(mesh, bevel_other), origin));
            let perpendicular = normalize3(cross3(face_normals[need.face], bevel_direction));
            if dot3(perpendicular, slide_direction) >= 0.0 {
                perpendicular
            } else {
                scale3(perpendicular, -1.0)
            }
        };
        slide_points.insert(*key, builder.add_point(add3(origin, scale3(direction, slide_distance)), None));
    }

    let slide_key = |corner: &CornerRecord, edge: usize| -> (usize, usize, usize) {
        if options.loop_slide {
            (corner.vertex, edge, 0)
        } else {
            (corner.vertex, corner.face, corner.loop_index)
        }
    };

    let mut spacing_cache: BTreeMap<usize, (Vec<f64>, Vec<f64>)> = BTreeMap::new();
    let mut sequence_of_loop: Vec<Vec<u32>> = vec![Vec::new(); mesh.corner_count()];
    let effective_miter_outer = if options.vmesh_method == BevelVmeshMethod::Cutoff {
        BevelMiterMode::Sharp
    } else {
        options.miter_outer
    };
    let effective_miter_inner = if options.vmesh_method == BevelVmeshMethod::Cutoff {
        BevelMiterMode::Sharp
    } else {
        options.miter_inner
    };

    for corner in &corners {
        let sequence = if corner.in_beveled && corner.out_beveled {
            let origin = vertex_position(mesh, corner.vertex);
            let normal = face_normals[corner.face];
            let in_other = other_edge_vertex(&topology.edge_vertices, corner.incoming, corner.vertex as u32) as usize;
            let out_other = other_edge_vertex(&topology.edge_vertices, corner.outgoing, corner.vertex as u32) as usize;
            let previous = vertex_position(mesh, in_other);
            let next = vertex_position(mesh, out_other);
            let edge_direction_in = normalize3(subtract3(previous, origin));
            let edge_direction_out = normalize3(subtract3(next, origin));
            let inward_in = normalize3(cross3(normal, subtract3(origin, previous)));
            let inward_out = normalize3(cross3(normal, subtract3(next, origin)));
            let average_width = 0.5 * (effective_width * edge_scale[corner.incoming] + effective_width * edge_scale[corner.outgoing]);
            let bisector = normalize3(add3(inward_in, inward_out));
            let cosine = dot3(bisector, inward_in).max(0.05);
            let center_position = add3(origin, scale3(bisector, average_width / cosine));

            let turn = dot3(cross3(edge_direction_out, edge_direction_in), normal);
            let is_reflex = turn < -1e-4 && beveled_degree[corner.vertex] >= 3;
            let is_convex = turn > 1e-4;
            let want_outer = is_reflex && effective_miter_outer != BevelMiterMode::Sharp;
            let want_inner = is_convex && effective_miter_inner != BevelMiterMode::Sharp;

            if want_outer || want_inner {
                let clamped_spread = options
                    .spread
                    .min(0.25 * distance3(previous, origin).min(distance3(next, origin)));
                let first_position = add3(center_position, scale3(edge_direction_in, clamped_spread));
                let second_position = add3(center_position, scale3(edge_direction_out, clamped_spread));
                let first_point = builder.add_point(first_position, None);
                let second_point = builder.add_point(second_position, None);
                if want_outer && effective_miter_outer == BevelMiterMode::Patch {
                    let patch_middle = builder.add_point(center_position, None);
                    vec![first_point, patch_middle, second_point]
                } else if options.segments > 1 {
                    let (x_values, y_values) = get_spacing(&mut spacing_cache, options.segments, exponent);
                    let to_first = subtract3(first_position, center_position);
                    let to_second = subtract3(second_position, center_position);
                    let mut arc_points = Vec::with_capacity(options.segments + 1);
                    arc_points.push(first_point);
                    for step in 1..options.segments {
                        let arc_pos = add3(
                            add3(center_position, scale3(to_first, 1.0 - x_values[step])),
                            scale3(to_second, 1.0 - y_values[step]),
                        );
                        arc_points.push(builder.add_point(arc_pos, None));
                    }
                    arc_points.push(second_point);
                    arc_points
                } else {
                    vec![first_point, second_point]
                }
            } else {
                vec![builder.add_point(center_position, None)]
            }
        } else if corner.in_beveled {
            vec![slide_points[&slide_key(corner, corner.outgoing)]]
        } else if corner.out_beveled {
            vec![slide_points[&slide_key(corner, corner.incoming)]]
        } else {
            let start_key = slide_key(corner, corner.incoming);
            let start = match slide_points.get(&start_key) {
                Some(&handle) => handle,
                None => *original_points
                    .entry(corner.vertex)
                    .or_insert_with(|| builder.add_point(vertex_position(mesh, corner.vertex), Some(corner.vertex))),
            };
            let end_key = slide_key(corner, corner.outgoing);
            let end = match slide_points.get(&end_key) {
                Some(&handle) => handle,
                None => *original_points
                    .entry(corner.vertex)
                    .or_insert_with(|| builder.add_point(vertex_position(mesh, corner.vertex), Some(corner.vertex))),
            };
            if start == end {
                vec![start]
            } else {
                vec![start, end]
            }
        };
        sequence_of_loop[corner.loop_index] = sequence;
    }

    let mut curves: HashMap<(usize, u32, u32), Vec<u32>> = HashMap::new();
    let mut curve_corners: HashMap<(usize, u32, u32), [f64; 3]> = HashMap::new();

    #[allow(clippy::too_many_arguments)]
    fn edge_curve(
        mesh: &MeshData,
        topology: &LoopTopology,
        beveled_degree: &[usize],
        builder: &mut MeshBuilderCollector<'_>,
        spacing_cache: &mut BTreeMap<usize, (Vec<f64>, Vec<f64>)>,
        curves: &mut HashMap<(usize, u32, u32), Vec<u32>>,
        curve_corners: &mut HashMap<(usize, u32, u32), [f64; 3]>,
        segments: usize,
        exponent: f64,
        vertex: usize,
        from: u32,
        to: u32,
        edge: Option<usize>,
    ) -> Vec<u32> {
        let low = from.min(to);
        let high = from.max(to);
        let key = (vertex, low, high);
        if !curves.contains_key(&key) {
            let fallback_corner = vertex_position(mesh, vertex);
            let low_pos = builder.point_position(low);
            let high_pos = builder.point_position(high);
            let resolved_corner = match edge {
                Some(edge_index) if beveled_degree[vertex] != 2 => {
                    let other = other_edge_vertex(&topology.edge_vertices, edge_index, vertex as u32) as usize;
                    let projected = closest_point_on_edge_line(
                        fallback_corner,
                        vertex_position(mesh, other),
                        low_pos,
                        high_pos,
                        fallback_corner,
                    );
                    let leg_a = normalize3(subtract3(low_pos, projected));
                    let leg_b = normalize3(subtract3(high_pos, projected));
                    if dot3(leg_a, leg_b).abs() > 0.9998 {
                        fallback_corner
                    } else {
                        projected
                    }
                }
                _ => fallback_corner,
            };
            curve_corners.insert(key, resolved_corner);
            let mut points = Vec::with_capacity(segments + 1);
            points.push(low);
            if segments > 1 {
                let (x_values, y_values) = get_spacing(spacing_cache, segments, exponent);
                let to_low = subtract3(low_pos, resolved_corner);
                let to_high = subtract3(high_pos, resolved_corner);
                for step in 1..segments {
                    let point_pos = add3(
                        add3(resolved_corner, scale3(to_low, 1.0 - x_values[step])),
                        scale3(to_high, 1.0 - y_values[step]),
                    );
                    points.push(builder.add_point(point_pos, None));
                }
            }
            points.push(high);
            curves.insert(key, points);
        }
        let stored = &curves[&key];
        if from == stored[0] {
            stored.clone()
        } else {
            stored.iter().copied().rev().collect()
        }
    }

    let mut corners_of_vertex: BTreeMap<usize, Vec<CornerRecord>> = BTreeMap::new();
    for &corner in &corners {
        corners_of_vertex.entry(corner.vertex).or_default().push(corner);
    }
    let mut ends_in_third_face: BTreeSet<usize> = BTreeSet::new();
    for (&vertex, around) in &corners_of_vertex {
        let third: Vec<&CornerRecord> = around
            .iter()
            .filter(|corner| !corner.in_beveled && !corner.out_beveled)
            .collect();
        if around.len() != 3 || third.len() != 1 {
            continue;
        }
        let seq = &sequence_of_loop[third[0].loop_index];
        if seq.len() >= 2 {
            let new_seq = edge_curve(
                mesh,
                &topology,
                &beveled_degree,
                &mut builder,
                &mut spacing_cache,
                &mut curves,
                &mut curve_corners,
                options.segments,
                exponent,
                vertex,
                seq[0],
                seq[1],
                None,
            );
            sequence_of_loop[third[0].loop_index] = new_seq;
            ends_in_third_face.insert(vertex);
        }
    }

    for face in 0..face_count {
        let start = mesh.face_offsets[face] as usize;
        let end = mesh.face_offsets[face + 1] as usize;
        let mut vertices = Vec::new();
        let mut source_corners = Vec::new();
        for loop_index in start..end {
            for &point in &sequence_of_loop[loop_index] {
                if vertices.last().copied() == Some(point) {
                    continue;
                }
                vertices.push(point);
                source_corners.push(loop_index);
            }
        }
        while vertices.len() > 1 && vertices.first() == vertices.last() {
            vertices.pop();
            source_corners.pop();
        }
        if vertices.len() >= 3 {
            builder.add_face(&vertices, Some(face), Some(&source_corners), true, Vec::new());
        }
    }

    let mut strip_faces = 0;
    let strip_tag = format!("{}.strip", options.name);
    for edge in 0..topology.edge_count {
        if beveled[edge] == 0 {
            continue;
        }
        let first = topology.edge_loops[edge][0];
        let second = topology.edge_loops[edge][1];
        let start = topology.loop_vertex[first] as usize;
        let end = topology.loop_vertex[topology.loop_next[first]] as usize;
        let first_at_start = *sequence_of_loop[first].last().unwrap();
        let first_at_end = sequence_of_loop[topology.loop_next[first]][0];
        let second_at_end = *sequence_of_loop[second].last().unwrap();
        let second_at_start = sequence_of_loop[topology.loop_next[second]][0];
        let start_curve = edge_curve(
            mesh,
            &topology,
            &beveled_degree,
            &mut builder,
            &mut spacing_cache,
            &mut curves,
            &mut curve_corners,
            options.segments,
            exponent,
            start,
            first_at_start,
            second_at_start,
            Some(edge),
        );
        let end_curve = edge_curve(
            mesh,
            &topology,
            &beveled_degree,
            &mut builder,
            &mut spacing_cache,
            &mut curves,
            &mut curve_corners,
            options.segments,
            exponent,
            end,
            first_at_end,
            second_at_end,
            Some(edge),
        );
        for step in 0..options.segments {
            let raw_quad = [end_curve[step], start_curve[step], start_curve[step + 1], end_curve[step + 1]];
            let mut quad = Vec::with_capacity(4);
            for (index, &point) in raw_quad.iter().enumerate() {
                if point != raw_quad[(index + 3) % 4] {
                    quad.push(point);
                }
            }
            let unique_quad = quad.iter().copied().collect::<BTreeSet<u32>>().len();
            if quad.len() >= 3 && unique_quad == quad.len() {
                builder.add_face(&quad, None, None, false, vec![strip_tag.clone()]);
                strip_faces += 1;
            }
        }
    }

    let mut directed_edges: BTreeSet<(u32, u32)> = BTreeSet::new();
    for face in 0..(builder.face_offsets.len() - 1) {
        let start = builder.face_offsets[face] as usize;
        let end = builder.face_offsets[face + 1] as usize;
        for corner in start..end {
            let next = if corner + 1 == end { start } else { corner + 1 };
            directed_edges.insert((builder.corner_vertices[corner], builder.corner_vertices[next]));
        }
    }

    let mut corner_faces = 0;
    let mut filled_corners = 0;
    let corner_tag = format!("{}.corner", options.name);
    let mut touched_seen = vec![false; mesh.vertex_count()];
    let mut touched_vertices = Vec::new();
    for edge in 0..topology.edge_count {
        if beveled[edge] != 0 {
            for vertex in [topology.edge_vertices[edge * 2] as usize, topology.edge_vertices[edge * 2 + 1] as usize] {
                if !touched_seen[vertex] {
                    touched_seen[vertex] = true;
                    touched_vertices.push(vertex);
                }
            }
        }
    }

    for vertex in touched_vertices {
        if ends_in_third_face.contains(&vertex) {
            continue;
        }
        let Some(&incident_bevel_edge) = topology.vertex_edges[vertex].iter().find(|&&edge| beveled[edge] != 0) else {
            continue;
        };
        let start_loop = {
            let first = topology.edge_loops[incident_bevel_edge][0];
            if topology.loop_vertex[first] as usize == vertex {
                first
            } else {
                topology.loop_next[first]
            }
        };
        let mut ring: Vec<u32> = Vec::new();
        let mut bridges: Vec<Vec<u32>> = Vec::new();
        let mut single_point_faces = true;
        let mut current_loop = start_loop;
        let mut guard = 0;
        let mut open = false;
        loop {
            let sequence = &sequence_of_loop[current_loop];
            if sequence.len() != 1 {
                single_point_faces = false;
            }
            ring.extend_from_slice(sequence);
            let outgoing = topology.loop_edge[current_loop] as usize;
            let across = topology.loop_radial_next[current_loop];
            if across == current_loop {
                open = true;
                break;
            }
            let next_loop = topology.loop_next[across];
            if beveled[outgoing] != 0 {
                let bridge = edge_curve(
                    mesh,
                    &topology,
                    &beveled_degree,
                    &mut builder,
                    &mut spacing_cache,
                    &mut curves,
                    &mut curve_corners,
                    options.segments,
                    exponent,
                    vertex,
                    *sequence.last().unwrap(),
                    sequence_of_loop[next_loop][0],
                    Some(outgoing),
                );
                if bridge.len() > 2 {
                    ring.extend_from_slice(&bridge[1..bridge.len() - 1]);
                }
                bridges.push(bridge);
            }
            current_loop = next_loop;
            guard += 1;
            if current_loop == start_loop || guard >= 1024 {
                break;
            }
        }
        if open {
            continue;
        }
        let mut polygon = Vec::with_capacity(ring.len());
        for (index, &point) in ring.iter().enumerate() {
            if point != ring[(index + ring.len() - 1) % ring.len()] {
                polygon.push(point);
            }
        }
        let unique_poly = polygon.iter().copied().collect::<BTreeSet<u32>>().len();
        if polygon.len() < 3 || unique_poly != polygon.len() {
            continue;
        }
        let mut same_direction = 0;
        let mut opposite_direction = 0;
        for index in 0..polygon.len() {
            let from = polygon[index];
            let to = polygon[(index + 1) % polygon.len()];
            if directed_edges.contains(&(from, to)) {
                same_direction += 1;
            }
            if directed_edges.contains(&(to, from)) {
                opposite_direction += 1;
            }
        }
        let reversed = same_direction > opposite_direction;
        if reversed {
            polygon.reverse();
        }
        filled_corners += 1;

        if options.segments > 1
            && single_point_faces
            && bridges.len() >= 3
            && polygon.len() == bridges.len() * options.segments
        {
            if options.vmesh_method == BevelVmeshMethod::Cutoff {
                corner_faces += emit_cutoff_corner(&mut builder, &bridges, reversed, &corner_tag);
            } else {
                let corner_pos = vertex_position(mesh, vertex);
                let bridge_corners: Vec<[f64; 3]> = bridges
                    .iter()
                    .map(|bridge| {
                        let first_point = bridge[0];
                        let last_point = bridge[bridge.len() - 1];
                        let key = (vertex, first_point.min(last_point), first_point.max(last_point));
                        curve_corners.get(&key).copied().unwrap_or(corner_pos)
                    })
                    .collect();
                corner_faces += emit_grid_fill_corner(
                    &mut builder,
                    corner_pos,
                    &bridges,
                    &bridge_corners,
                    options.segments,
                    profile,
                    exponent,
                    &mut spacing_cache,
                    reversed,
                    &corner_tag,
                );
            }
            continue;
        }

        if options.segments == 1 {
            builder.add_face(&polygon, None, None, false, vec![corner_tag.clone()]);
            corner_faces += 1;
            continue;
        }

        let mut centroid = [0.0, 0.0, 0.0];
        for &point in &polygon {
            centroid = add3(centroid, builder.point_position(point));
        }
        centroid = scale3(centroid, 1.0 / polygon.len() as f64);
        let corner_pos = vertex_position(mesh, vertex);
        let center_pos = add3(centroid, scale3(subtract3(corner_pos, centroid), 2.0 * profile.sqrt() - 1.0));
        let center_handle = builder.add_point(center_pos, None);
        for index in 0..polygon.len() {
            let tri = [polygon[index], polygon[(index + 1) % polygon.len()], center_handle];
            builder.add_face(&tri, None, None, false, vec![corner_tag.clone()]);
            corner_faces += 1;
        }
    }

    let mut built = builder.build();
    apply_edge_markings(&mut built, options.mark_seam, options.mark_sharp, &options.name);
    Ok(BevelOutcome {
        mesh: built,
        width: effective_width,
        profile,
        profile_clamped,
        clamped,
        bevel_edges: bevel_count,
        strip_faces,
        corner_faces,
        filled_corners,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit_cube() -> MeshData {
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

    fn default_options(width: f64, segments: usize) -> BevelOptions {
        BevelOptions {
            width,
            segments,
            profile: 0.5,
            clamp_overlap: true,
            name: "bevel".to_string(),
            affect: BevelAffect::Edges,
            offset_type: BevelOffsetType::Offset,
            vmesh_method: BevelVmeshMethod::GridFill,
            miter_outer: BevelMiterMode::Sharp,
            miter_inner: BevelMiterMode::Sharp,
            spread: 0.1,
            loop_slide: true,
            mark_seam: false,
            mark_sharp: false,
            use_weights: false,
        }
    }

    #[test]
    fn cube_all_round_matches_quad_grid_counts() {
        let cube = unit_cube();
        let outcome = bevel_mesh(&cube, &[1u8; 12], &default_options(0.1, 3)).expect("bevel cube");
        assert_eq!(outcome.mesh.vertex_count(), 96);
        assert_eq!(outcome.mesh.edge_count(), 192);
        assert_eq!(outcome.mesh.face_count(), 98);
        assert_eq!(outcome.corner_faces, 56);
    }

    #[test]
    fn cube_clamped_at_half() {
        let cube = unit_cube();
        let outcome = bevel_mesh(&cube, &[1u8; 12], &default_options(0.8, 1)).expect("clamped");
        assert!(outcome.clamped);
        assert!((outcome.width - 0.5).abs() < 1e-6);
        assert_eq!(outcome.mesh.vertex_count(), 24);
        assert_eq!(outcome.mesh.face_count(), 26);
    }

    #[test]
    fn vertex_bevel_and_markings_work() {
        let cube = unit_cube();
        let mut options = default_options(0.2, 2);
        options.affect = BevelAffect::Vertices;
        options.mark_seam = true;
        options.mark_sharp = true;
        let outcome = bevel_mesh(&cube, &[1u8; 8], &options).expect("vertex bevel");
        assert_eq!(outcome.filled_corners, 8);
        assert!(outcome.corner_faces >= 24);
        assert!(outcome.mesh.attributes.edge.iter().any(|col| col.name == "seam"));
        assert!(outcome.mesh.attributes.edge.iter().any(|col| col.name == "sharp"));
    }
}
