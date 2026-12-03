const BIN_COUNT: usize = 16;

#[derive(Clone, Debug, PartialEq)]
pub struct TriangleBvh {
    pub triangle_order: Vec<u32>,
    pub node_bounds: Vec<f64>,
    pub right_child: Vec<i32>,
    pub range_start: Vec<u32>,
    pub range_count: Vec<u32>,
    pub node_count: usize,
}

fn triangle_bounds_and_centroids(positions: &[f64], indices: &[u32]) -> (Vec<f64>, Vec<f64>) {
    let triangle_count = indices.len() / 3;
    let mut bounds = vec![0.0_f64; triangle_count * 6];
    let mut centroids = vec![0.0_f64; triangle_count * 3];
    for triangle in 0..triangle_count {
        let i0 = indices[triangle * 3] as usize * 3;
        let i1 = indices[triangle * 3 + 1] as usize * 3;
        let i2 = indices[triangle * 3 + 2] as usize * 3;
        for axis in 0..3 {
            let first = positions[i0 + axis];
            let second = positions[i1 + axis];
            let third = positions[i2 + axis];
            let low = first.min(second).min(third);
            let high = first.max(second).max(third);
            bounds[triangle * 6 + axis] = low;
            bounds[triangle * 6 + 3 + axis] = high;
            centroids[triangle * 3 + axis] = (low + high) * 0.5;
        }
    }
    (bounds, centroids)
}

fn union_bounds(triangle_bounds: &[f64], order: &[u32], start: usize, end: usize) -> [f64; 6] {
    let mut out = [
        f64::INFINITY,
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for &triangle in &order[start..end] {
        let offset = triangle as usize * 6;
        for axis in 0..3 {
            out[axis] = out[axis].min(triangle_bounds[offset + axis]);
            out[3 + axis] = out[3 + axis].max(triangle_bounds[offset + 3 + axis]);
        }
    }
    out
}

fn surface_area(bounds: &[f64; 6]) -> f64 {
    let width = bounds[3] - bounds[0];
    let height = bounds[4] - bounds[1];
    let depth = bounds[5] - bounds[2];
    if width < 0.0 {
        0.0
    } else {
        2.0 * (width * height + height * depth + depth * width)
    }
}

fn centroid_axis(centroids: &[f64], order: &[u32], start: usize, end: usize) -> (usize, f64, f64) {
    let mut low = [f64::INFINITY; 3];
    let mut high = [f64::NEG_INFINITY; 3];
    for &triangle in &order[start..end] {
        let base = triangle as usize * 3;
        for axis in 0..3 {
            let value = centroids[base + axis];
            low[axis] = low[axis].min(value);
            high[axis] = high[axis].max(value);
        }
    }
    let extents = [high[0] - low[0], high[1] - low[1], high[2] - low[2]];
    let mut best_axis = 0;
    if extents[1] > extents[best_axis] {
        best_axis = 1;
    }
    if extents[2] > extents[best_axis] {
        best_axis = 2;
    }
    (best_axis, low[best_axis], extents[best_axis])
}

fn sweep_costs(counts: &[u32; BIN_COUNT], bin_bounds: &[[f64; 6]; BIN_COUNT], forward: bool) -> [f64; BIN_COUNT] {
    let mut costs = [0.0_f64; BIN_COUNT];
    let mut running = [
        f64::INFINITY,
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    let mut count = 0_u32;
    for step in 0..BIN_COUNT {
        let bin = if forward { step } else { BIN_COUNT - 1 - step };
        count += counts[bin];
        for axis in 0..3 {
            running[axis] = running[axis].min(bin_bounds[bin][axis]);
            running[3 + axis] = running[3 + axis].max(bin_bounds[bin][3 + axis]);
        }
        costs[bin] = (count as f64) * surface_area(&running);
    }
    costs
}

fn best_bin_split(
    triangle_bounds: &[f64],
    centroids: &[f64],
    order: &[u32],
    start: usize,
    end: usize,
    axis: usize,
    low: f64,
    extent: f64,
) -> isize {
    let mut counts = [0_u32; BIN_COUNT];
    let empty = [
        f64::INFINITY,
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    let mut bin_bounds = [empty; BIN_COUNT];
    let scale = (BIN_COUNT as f64) / extent;
    for &triangle in &order[start..end] {
        let index = triangle as usize;
        let raw_bin = ((centroids[index * 3 + axis] - low) * scale).floor() as usize;
        let bin = raw_bin.min(BIN_COUNT - 1);
        counts[bin] += 1;
        for component in 0..3 {
            bin_bounds[bin][component] = bin_bounds[bin][component].min(triangle_bounds[index * 6 + component]);
            bin_bounds[bin][3 + component] = bin_bounds[bin][3 + component].max(triangle_bounds[index * 6 + 3 + component]);
        }
    }
    let left_cost = sweep_costs(&counts, &bin_bounds, true);
    let right_cost = sweep_costs(&counts, &bin_bounds, false);
    let total = (end - start) as u32;
    let mut best_bin: isize = -1;
    let mut best_cost = f64::INFINITY;
    let mut left_count = 0_u32;
    for bin in 0..(BIN_COUNT - 1) {
        left_count += counts[bin];
        if left_count == 0 || left_count == total {
            continue;
        }
        let cost = left_cost[bin] + right_cost[bin + 1];
        if cost < best_cost {
            best_cost = cost;
            best_bin = bin as isize;
        }
    }
    best_bin
}

fn partition_range(order: &mut [u32], centroids: &[f64], start: usize, end: usize, axis: usize, threshold: f64) -> usize {
    let mut left = start;
    let mut right = end - 1;
    while left <= right {
        if centroids[order[left] as usize * 3 + axis] < threshold {
            left += 1;
        } else {
            order.swap(left, right);
            if right == 0 {
                break;
            }
            right -= 1;
        }
    }
    left
}

fn split_range(triangle_bounds: &[f64], centroids: &[f64], order: &mut [u32], start: usize, end: usize) -> Option<usize> {
    let (axis, low, extent) = centroid_axis(centroids, order, start, end);
    if !(extent > 0.0) {
        return None;
    }
    let best_bin = best_bin_split(triangle_bounds, centroids, order, start, end, axis, low, extent);
    let mut middle = if best_bin < 0 {
        start
    } else {
        let boundary = low + extent * ((best_bin + 1) as f64) / (BIN_COUNT as f64);
        partition_range(order, centroids, start, end, axis, boundary)
    };
    if middle == start || middle == end {
        let midpoint = low + extent * 0.5;
        middle = partition_range(order, centroids, start, end, axis, midpoint);
    }
    if middle == start || middle == end {
        None
    } else {
        Some(middle)
    }
}

pub fn build_triangle_bvh(positions: &[f64], indices: &[u32], leaf_size: usize, max_depth: usize) -> Result<TriangleBvh, String> {
    if positions.len() % 3 != 0 {
        return Err("Triangle BVH positions length must be a multiple of 3.".to_string());
    }
    if indices.len() % 3 != 0 {
        return Err("Triangle BVH indices length must be a multiple of 3.".to_string());
    }
    if leaf_size == 0 {
        return Err("Triangle BVH leafSize must be a positive integer.".to_string());
    }
    let vertex_count = positions.len() / 3;
    if !positions.iter().all(|value| value.is_finite()) {
        return Err("Triangle BVH positions must be finite.".to_string());
    }
    for &vertex in indices {
        if (vertex as usize) >= vertex_count {
            return Err(format!("Triangle BVH index {vertex} is out of range [0, {vertex_count})."));
        }
    }

    let triangle_count = indices.len() / 3;
    let (triangle_bounds, centroids) = triangle_bounds_and_centroids(positions, indices);
    let mut triangle_order: Vec<u32> = (0..triangle_count as u32).collect();
    let capacity = (triangle_count * 2).max(1);
    let mut node_bounds = vec![0.0_f64; capacity * 6];
    let mut right_child = vec![-1_i32; capacity];
    let mut range_start = vec![0_u32; capacity];
    let mut range_count = vec![0_u32; capacity];
    let mut node_count = 0usize;

    let mut pending = Vec::with_capacity(128);
    pending.push((0usize, triangle_count, 0usize, -1_i32));

    while let Some((start, end, depth, parent)) = pending.pop() {
        let node = node_count;
        node_count += 1;
        if node >= capacity {
            node_bounds.resize((node + 1) * 6, 0.0);
            right_child.resize(node + 1, -1);
            range_start.resize(node + 1, 0);
            range_count.resize(node + 1, 0);
        }
        if parent >= 0 {
            right_child[parent as usize] = node as i32;
        }
        let bounds = union_bounds(&triangle_bounds, &triangle_order, start, end);
        node_bounds[node * 6..node * 6 + 6].copy_from_slice(&bounds);
        range_start[node] = start as u32;
        range_count[node] = (end - start) as u32;

        if end - start <= leaf_size || depth >= max_depth {
            continue;
        }
        if let Some(middle) = split_range(&triangle_bounds, &centroids, &mut triangle_order, start, end) {
            pending.push((middle, end, depth + 1, node as i32));
            pending.push((start, middle, depth + 1, -1));
        }
    }

    node_bounds.truncate(node_count * 6);
    right_child.truncate(node_count);
    range_start.truncate(node_count);
    range_count.truncate(node_count);
    Ok(TriangleBvh {
        triangle_order,
        node_bounds,
        right_child,
        range_start,
        range_count,
        node_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_valid_bvh_for_two_triangles() {
        let positions = vec![
            0.0, 0.0, 0.0,
            1.0, 0.0, 0.0,
            0.0, 1.0, 0.0,
            2.0, 0.0, 0.0,
            3.0, 0.0, 0.0,
            2.0, 1.0, 0.0,
        ];
        let indices = vec![0, 1, 2, 3, 4, 5];
        let bvh = build_triangle_bvh(&positions, &indices, 1, 16).expect("bvh");
        assert_eq!(bvh.node_count, 3);
        assert_eq!(bvh.triangle_order.len(), 2);
        assert_eq!(bvh.right_child[0], 2);
        assert_eq!(bvh.right_child[1], -1);
        assert_eq!(bvh.right_child[2], -1);
    }
}
