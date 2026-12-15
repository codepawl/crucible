pub const PACK_FLAG_VERTEX_CACHE: u32 = 1 << 0;
pub const PACK_FLAG_VERTEX_FETCH: u32 = 1 << 1;
pub const PACK_FLAG_ENCODE_ATTRIBUTES: u32 = 1 << 2;
pub const PACK_FLAG_ENCODE_INDICES: u32 = 1 << 3;
pub const PACK_FLAG_FORCE_U32_INDICES: u32 = 1 << 4;

pub const MESHOPT_FILTER_NONE: u8 = 0;
pub const MESHOPT_FILTER_OCTAHEDRAL: u8 = 1;
pub const MESHOPT_FILTER_QUATERNION: u8 = 2;
pub const MESHOPT_FILTER_EXPONENTIAL: u8 = 3;

pub const MESHOPT_MODE_ATTRIBUTES: u8 = 0;
pub const MESHOPT_MODE_TRIANGLES: u8 = 1;
pub const MESHOPT_MODE_INDICES: u8 = 2;

pub const BLOCK_KIND_POSITIONS: u8 = 0;
pub const BLOCK_KIND_NORMALS: u8 = 1;
pub const BLOCK_KIND_UVS: u8 = 2;
pub const BLOCK_KIND_INDICES: u8 = 3;

const FORSYTH_CACHE_SIZE: usize = 32;
const ACMR_CACHE_SIZE: usize = 16;

#[derive(Clone, Debug)]
pub struct MeshoptEncodedBlock {
    pub kind: u8,
    pub mode: u8,
    pub filter: u8,
    pub count: u32,
    pub byte_stride: u32,
    pub encoded_bytes: Vec<u8>,
}

#[derive(Clone, Debug)]
pub struct PackOptimizeResult {
    pub positions: Vec<f32>,
    pub normals: Option<Vec<f32>>,
    pub uvs: Option<Vec<f32>>,
    pub indices: Vec<u32>,
    pub vertex_remap: Vec<u32>,
    pub pre_acmr: f32,
    pub post_acmr: f32,
    pub blocks: Vec<MeshoptEncodedBlock>,
}

fn compute_acmr(indices: &[u32], vertex_count: usize, cache_size: usize) -> f32 {
    let tri_count = indices.len() / 3;
    if tri_count == 0 || cache_size == 0 || vertex_count == 0 {
        return 0.0;
    }
    let mut ring = [u32::MAX; ACMR_CACHE_SIZE];
    let mut in_cache = vec![0_u8; vertex_count];
    let mut head: usize = 0;
    let mut filled: usize = 0;
    let mut misses: usize = 0;
    for &vertex in indices {
        let index = vertex as usize;
        if index >= vertex_count {
            misses += 1;
            continue;
        }
        if in_cache[index] == 0 {
            misses += 1;
            if filled == cache_size {
                let evicted = ring[head];
                if evicted != u32::MAX {
                    in_cache[evicted as usize] = 0;
                }
            } else {
                filled += 1;
            }
            ring[head] = vertex;
            in_cache[index] = 1;
            head = (head + 1) % cache_size;
        }
    }
    misses as f32 / tri_count as f32
}

#[inline]
fn cache_position_score(cache_pos: i32, age_table: &[f32; FORSYTH_CACHE_SIZE]) -> f32 {
    if cache_pos < 0 {
        0.0
    } else {
        age_table[(cache_pos as usize).min(FORSYTH_CACHE_SIZE - 1)]
    }
}

#[inline]
fn valence_score_fast(valence: u32, valence_table: &[f32; 64]) -> f32 {
    if valence == 0 {
        0.0
    } else if (valence as usize) < valence_table.len() {
        valence_table[valence as usize]
    } else {
        2.0 / (valence as f32).sqrt()
    }
}

fn optimize_vertex_cache_forsyth(indices: &[u32], vertex_count: usize) -> Vec<u32> {
    let tri_count = indices.len() / 3;
    if tri_count <= 1 || vertex_count == 0 {
        return indices.to_vec();
    }

    let mut age_table = [0.0_f32; FORSYTH_CACHE_SIZE];
    let scaler = 1.0 / (FORSYTH_CACHE_SIZE as f32 - 3.0);
    for slot in 0..FORSYTH_CACHE_SIZE {
        age_table[slot] = if slot < 3 {
            0.75
        } else {
            let weight = (1.0 - (slot - 3) as f32 * scaler).clamp(0.0, 1.0);
            weight * weight.sqrt()
        };
    }
    let mut valence_table = [0.0_f32; 64];
    for valence in 1..64 {
        valence_table[valence] = 2.0 / (valence as f32).sqrt();
    }

    let mut valence = vec![0_u32; vertex_count];
    for &vertex in indices {
        if (vertex as usize) < vertex_count {
            valence[vertex as usize] += 1;
        }
    }

    let mut offsets = Vec::with_capacity(vertex_count + 1);
    let mut running = 0_usize;
    offsets.push(0_u32);
    for &count in &valence {
        running += count as usize;
        offsets.push(running as u32);
    }

    let mut write_cursors = offsets[..vertex_count].to_vec();
    let mut flat_tris = vec![0_u32; running];
    for (tri, chunk) in indices.chunks_exact(3).enumerate() {
        let tri_u32 = tri as u32;
        for &vertex in chunk {
            let v_index = vertex as usize;
            let cursor = write_cursors[v_index] as usize;
            flat_tris[cursor] = tri_u32;
            write_cursors[v_index] = (cursor + 1) as u32;
        }
    }

    let mut active_counts = valence.clone();
    let mut vert_score = vec![0.0_f32; vertex_count];
    for vertex in 0..vertex_count {
        if valence[vertex] == 0 {
            vert_score[vertex] = -1.0;
        } else {
            vert_score[vertex] = valence_score_fast(valence[vertex], &valence_table);
        }
    }

    let mut tri_emitted = vec![false; tri_count];
    let mut last_scored_step = vec![0_u32; tri_count];
    let mut cache = [0_u32; FORSYTH_CACHE_SIZE + 3];
    let mut cache_len = 0usize;
    let mut out_indices = Vec::with_capacity(indices.len());
    let mut scan_cursor = 0usize;
    let mut best_tri: Option<usize> = None;

    for step_index in 0..tri_count {
        let step_tag = (step_index + 1) as u32;
        let chosen = match best_tri {
            Some(tri) if !tri_emitted[tri] => tri,
            _ => {
                while scan_cursor < tri_count && tri_emitted[scan_cursor] {
                    scan_cursor += 1;
                }
                if scan_cursor >= tri_count {
                    break;
                }
                scan_cursor
            }
        };

        tri_emitted[chosen] = true;
        let tri_verts = [
            indices[chosen * 3],
            indices[chosen * 3 + 1],
            indices[chosen * 3 + 2],
        ];
        out_indices.extend_from_slice(&tri_verts);

        for &vertex in &tri_verts {
            let v_index = vertex as usize;
            valence[v_index] = valence[v_index].saturating_sub(1);
            let start = offsets[v_index] as usize;
            let count = active_counts[v_index] as usize;
            let chosen_u32 = chosen as u32;
            for offset in 0..count {
                if flat_tris[start + offset] == chosen_u32 {
                    flat_tris[start + offset] = flat_tris[start + count - 1];
                    active_counts[v_index] = (count - 1) as u32;
                    break;
                }
            }

            let existing = cache[..cache_len].iter().position(|&item| item == vertex);
            if let Some(pos) = existing {
                if pos > 0 {
                    cache.copy_within(0..pos, 1);
                    cache[0] = vertex;
                }
            } else {
                if cache_len > 0 {
                    let shift_end = cache_len.min(FORSYTH_CACHE_SIZE + 2);
                    cache.copy_within(0..shift_end, 1);
                }
                cache[0] = vertex;
                if cache_len < FORSYTH_CACHE_SIZE + 3 {
                    cache_len += 1;
                }
            }
        }

        let mut next_best_tri = usize::MAX;
        let mut next_best_score = f32::NEG_INFINITY;

        for slot in 0..cache_len {
            let vertex = cache[slot];
            let v_index = vertex as usize;
            let new_pos = if slot < FORSYTH_CACHE_SIZE { slot as i32 } else { -1 };
            let remaining = valence[v_index];
            vert_score[v_index] = if remaining == 0 {
                -1.0
            } else {
                cache_position_score(new_pos, &age_table) + valence_score_fast(remaining, &valence_table)
            };
        }

        for slot in 0..cache_len {
            let vertex = cache[slot] as usize;
            let start = offsets[vertex] as usize;
            let count = active_counts[vertex] as usize;
            for offset in 0..count {
                let tri = flat_tris[start + offset] as usize;
                if last_scored_step[tri] == step_tag {
                    continue;
                }
                last_scored_step[tri] = step_tag;
                let base = tri * 3;
                let score = vert_score[indices[base] as usize]
                    + vert_score[indices[base + 1] as usize]
                    + vert_score[indices[base + 2] as usize];
                if score > next_best_score || (score == next_best_score && tri < next_best_tri) {
                    next_best_score = score;
                    next_best_tri = tri;
                }
            }
        }

        if cache_len > FORSYTH_CACHE_SIZE {
            cache_len = FORSYTH_CACHE_SIZE;
        }
        best_tri = if next_best_tri != usize::MAX {
            Some(next_best_tri)
        } else {
            None
        };
    }

    out_indices
}

fn optimize_vertex_fetch(
    indices: &mut [u32],
    positions: &[f32],
    normals: Option<&[f32]>,
    uvs: Option<&[f32]>,
    vertex_count: usize,
) -> (Vec<f32>, Option<Vec<f32>>, Option<Vec<f32>>, Vec<u32>) {
    let mut vertex_remap = vec![u32::MAX; vertex_count];
    let mut out_positions = Vec::with_capacity(positions.len());
    let mut out_normals = normals.map(|slice| Vec::with_capacity(slice.len()));
    let mut out_uvs = uvs.map(|slice| Vec::with_capacity(slice.len()));
    let mut next_vertex = 0_u32;

    for slot in indices.iter_mut() {
        let old_vertex = *slot as usize;
        let mapped = if vertex_remap[old_vertex] == u32::MAX {
            let assigned = next_vertex;
            next_vertex += 1;
            vertex_remap[old_vertex] = assigned;
            let base3 = old_vertex * 3;
            out_positions.extend_from_slice(&positions[base3..base3 + 3]);
            if let (Some(src), Some(dst)) = (normals, out_normals.as_mut()) {
                dst.extend_from_slice(&src[base3..base3 + 3]);
            }
            if let (Some(src), Some(dst)) = (uvs, out_uvs.as_mut()) {
                let base2 = old_vertex * 2;
                dst.extend_from_slice(&src[base2..base2 + 2]);
            }
            assigned
        } else {
            vertex_remap[old_vertex]
        };
        *slot = mapped;
    }

    (out_positions, out_normals, out_uvs, vertex_remap)
}

#[inline]
fn zigzag_u8(delta: i8) -> u8 {
    ((delta << 1) ^ (delta >> 7)) as u8
}

#[inline]
fn zigzag_i32(delta: i32) -> u32 {
    ((delta << 1) ^ (delta >> 31)) as u32
}

fn write_leb128(out: &mut Vec<u8>, mut value: u32) {
    loop {
        let byte = (value & 0x7f) as u8;
        value >>= 7;
        if value == 0 {
            out.push(byte);
            break;
        }
        out.push(byte | 0x80);
    }
}

pub fn encode_meshopt_vertex_buffer_v0(raw_bytes: &[u8], element_count: usize, byte_stride: usize) -> Result<Vec<u8>, String> {
    if !(4..=256).contains(&byte_stride) || byte_stride % 4 != 0 {
        return Err(format!("Invalid meshopt byteStride {byte_stride}: expected multiple of 4 in 4..=256."));
    }
    if element_count == 0 {
        return Err("meshopt vertex buffer encoding requires elementCount >= 1.".to_string());
    }
    if raw_bytes.len() != element_count * byte_stride {
        return Err("meshopt vertex buffer byte length mismatch.".to_string());
    }

    let max_block_elements = ((0x2000 / byte_stride) & !0x0f).min(0x100);
    let mut out = Vec::with_capacity(raw_bytes.len() + 64);
    out.push(0xa0);

    let mut previous = vec![0_u8; byte_stride];
    let mut deltas = vec![0_u8; max_block_elements * byte_stride];

    let mut element_base = 0usize;
    while element_base < element_count {
        let block_elements = (element_count - element_base).min(max_block_elements);
        let group_count = (block_elements + 15) / 16;
        let header_bytes = (group_count + 3) / 4;

        deltas[..block_elements * byte_stride].fill(0);
        for elem in 0..block_elements {
            let src_base = (element_base + elem) * byte_stride;
            for byte in 0..byte_stride {
                let current = raw_bytes[src_base + byte];
                let diff = current.wrapping_sub(previous[byte]) as i8;
                previous[byte] = current;
                deltas[byte * block_elements + elem] = zigzag_u8(diff);
            }
        }

        for byte in 0..byte_stride {
            let delta_base = byte * block_elements;
            let header_offset = out.len();
            out.resize(header_offset + header_bytes, 0);

            for group in 0..group_count {
                let group_start = group * 16;
                let mut group_values = [0_u8; 16];
                let valid_len = (block_elements - group_start).min(16);
                group_values[..valid_len].copy_from_slice(&deltas[delta_base + group_start..delta_base + group_start + valid_len]);

                let mut all_zero = true;
                let mut sentinels_2bit = 0usize;
                let mut sentinels_4bit = 0usize;
                for chunk in group_values.chunks_exact(4) {
                    for &delta_value in chunk {
                        if delta_value != 0 {
                            all_zero = false;
                        }
                        if delta_value >= 3 {
                            sentinels_2bit += 1;
                        }
                        if delta_value >= 15 {
                            sentinels_4bit += 1;
                        }
                    }
                }

                let size_2bit = 4 + sentinels_2bit;
                let size_4bit = 8 + sentinels_4bit;
                let mode: u8 = if all_zero {
                    0
                } else if size_2bit <= size_4bit && size_2bit <= 16 {
                    1
                } else if size_4bit <= 16 {
                    2
                } else {
                    3
                };

                out[header_offset + (group >> 2)] |= mode << ((group & 3) << 1);

                match mode {
                    0 => {}
                    1 => {
                        let packed = [
                            (group_values[0].min(3) << 6)
                                | (group_values[1].min(3) << 4)
                                | (group_values[2].min(3) << 2)
                                | group_values[3].min(3),
                            (group_values[4].min(3) << 6)
                                | (group_values[5].min(3) << 4)
                                | (group_values[6].min(3) << 2)
                                | group_values[7].min(3),
                            (group_values[8].min(3) << 6)
                                | (group_values[9].min(3) << 4)
                                | (group_values[10].min(3) << 2)
                                | group_values[11].min(3),
                            (group_values[12].min(3) << 6)
                                | (group_values[13].min(3) << 4)
                                | (group_values[14].min(3) << 2)
                                | group_values[15].min(3),
                        ];
                        out.extend_from_slice(&packed);
                        for &delta_value in &group_values {
                            if delta_value >= 3 {
                                out.push(delta_value);
                            }
                        }
                    }
                    2 => {
                        let packed = [
                            (group_values[0].min(15) << 4) | group_values[1].min(15),
                            (group_values[2].min(15) << 4) | group_values[3].min(15),
                            (group_values[4].min(15) << 4) | group_values[5].min(15),
                            (group_values[6].min(15) << 4) | group_values[7].min(15),
                            (group_values[8].min(15) << 4) | group_values[9].min(15),
                            (group_values[10].min(15) << 4) | group_values[11].min(15),
                            (group_values[12].min(15) << 4) | group_values[13].min(15),
                            (group_values[14].min(15) << 4) | group_values[15].min(15),
                        ];
                        out.extend_from_slice(&packed);
                        for &delta_value in &group_values {
                            if delta_value >= 15 {
                                out.push(delta_value);
                            }
                        }
                    }
                    _ => {
                        out.extend_from_slice(&group_values);
                    }
                }
            }
        }

        element_base += block_elements;
    }

    let tail_size_padded = byte_stride.max(32);
    out.resize(out.len() + tail_size_padded, 0);
    Ok(out)
}

fn encode_exponential_floats(values: &[f32], components: usize, quant_bits: u8) -> Vec<u8> {
    let bits = if quant_bits == 0 { 23 } else { quant_bits.clamp(4, 23) };
    let mut out = Vec::with_capacity(values.len() * 4);
    let max_mantissa = ((1_i64 << (bits as i64 - 1)) - 1).min(8_388_607) as f64;
    for chunk in values.chunks_exact(components) {
        for &value in chunk {
            let packed: i32 = if value == 0.0 || !value.is_finite() {
                0
            } else {
                let abs_val = (value as f64).abs();
                let exp_floor = abs_val.log2().floor() as i32;
                let mut scale_exp = (exp_floor - (bits as i32 - 2)).clamp(-126, 127);
                let mut mantissa = ((value as f64) * 2.0_f64.powi(-scale_exp)).round();
                if mantissa.abs() > max_mantissa {
                    if scale_exp < 127 {
                        scale_exp += 1;
                        mantissa = ((value as f64) * 2.0_f64.powi(-scale_exp)).round();
                    }
                    mantissa = mantissa.clamp(-8_388_607.0, 8_388_607.0);
                }
                let mantissa_i32 = mantissa as i32;
                ((scale_exp as i8 as i32) << 24) | (mantissa_i32 & 0x00ff_ffff)
            };
            out.extend_from_slice(&packed.to_le_bytes());
        }
    }
    out
}

fn encode_octahedral_normals(normals: &[f32], byte_stride: usize, quant_bits: u8) -> Vec<u8> {
    let is_8bit = byte_stride == 4;
    let max_int: i32 = if is_8bit { 127 } else { 32767 };
    let target_bits = if is_8bit {
        if quant_bits == 0 { 8 } else { quant_bits.clamp(2, 8) }
    } else {
        if quant_bits == 0 { 16 } else { quant_bits.clamp(2, 16) }
    };
    let one: i32 = ((1_i32 << (target_bits - 1)) - 1).clamp(1, max_int);
    let mut out = Vec::with_capacity((normals.len() / 3) * byte_stride);

    for chunk in normals.chunks_exact(3) {
        let nx = chunk[0] as f64;
        let ny = chunk[1] as f64;
        let nz = chunk[2] as f64;
        let len = (nx * nx + ny * ny + nz * nz).sqrt();
        let (ux, uy, uz) = if len > 1e-18 {
            (nx / len, ny / len, nz / len)
        } else {
            (0.0, 0.0, 1.0)
        };
        let l1_norm = ux.abs() + uy.abs() + uz.abs();
        let mut ox = ux / l1_norm;
        let mut oy = uy / l1_norm;
        if uz < 0.0 {
            let folded_x = (1.0 - oy.abs()) * if ox >= 0.0 { 1.0 } else { -1.0 };
            let folded_y = (1.0 - ox.abs()) * if oy >= 0.0 { 1.0 } else { -1.0 };
            ox = folded_x;
            oy = folded_y;
        }
        let qx = (ox * one as f64).round().clamp(-one as f64, one as f64) as i32;
        let qy = (oy * one as f64).round().clamp(-one as f64, one as f64) as i32;
        if is_8bit {
            out.push(qx as i8 as u8);
            out.push(qy as i8 as u8);
            out.push(one as i8 as u8);
            out.push(0);
        } else {
            out.extend_from_slice(&(qx as i16).to_le_bytes());
            out.extend_from_slice(&(qy as i16).to_le_bytes());
            out.extend_from_slice(&(one as i16).to_le_bytes());
            out.extend_from_slice(&0_i16.to_le_bytes());
        }
    }
    out
}

fn encode_raw_floats(values: &[f32]) -> Vec<u8> {
    let mut out = vec![0_u8; values.len() * 4];
    for (source, dest) in values.chunks_exact(4).zip(out.chunks_exact_mut(16)) {
        dest[0..4].copy_from_slice(&source[0].to_le_bytes());
        dest[4..8].copy_from_slice(&source[1].to_le_bytes());
        dest[8..12].copy_from_slice(&source[2].to_le_bytes());
        dest[12..16].copy_from_slice(&source[3].to_le_bytes());
    }
    let remainder = values.len() & !3;
    for (offset, &value) in values[remainder..].iter().enumerate() {
        let byte_start = (remainder + offset) * 4;
        out[byte_start..byte_start + 4].copy_from_slice(&value.to_le_bytes());
    }
    out
}

pub fn encode_quaternion_i16x4(quaternions: &[f32], quant_bits: u8) -> Vec<u8> {
    let bits = if quant_bits == 0 { 12 } else { quant_bits.clamp(4, 16) };
    let scale = ((1_i32 << (bits - 1)) - 1).min(32767) as f64;
    let inv_sqrt_half = std::f64::consts::SQRT_2;
    let mut out = Vec::with_capacity((quaternions.len() / 4) * 8);
    for chunk in quaternions.chunks_exact(4) {
        let len = (chunk[0] as f64 * chunk[0] as f64
            + chunk[1] as f64 * chunk[1] as f64
            + chunk[2] as f64 * chunk[2] as f64
            + chunk[3] as f64 * chunk[3] as f64)
            .sqrt();
        let mut quat = if len > 1e-18 {
            [
                chunk[0] as f64 / len,
                chunk[1] as f64 / len,
                chunk[2] as f64 / len,
                chunk[3] as f64 / len,
            ]
        } else {
            [0.0, 0.0, 0.0, 1.0]
        };
        let mut max_comp = 0usize;
        for axis in 1..4 {
            if quat[axis].abs() > quat[max_comp].abs() {
                max_comp = axis;
            }
        }
        if quat[max_comp] < 0.0 {
            for component in &mut quat {
                *component = -*component;
            }
        }
        let max_int = (scale as i32) | 3;
        let step_scale = (max_int as f64) * inv_sqrt_half;
        let c0 = (quat[(max_comp + 1) % 4] * step_scale).round().clamp(-32767.0, 32767.0) as i16;
        let c1 = (quat[(max_comp + 2) % 4] * step_scale).round().clamp(-32767.0, 32767.0) as i16;
        let c2 = (quat[(max_comp + 3) % 4] * step_scale).round().clamp(-32767.0, 32767.0) as i16;
        let packed_w = ((max_int & !3) | (max_comp as i32)) as i16;
        out.extend_from_slice(&c0.to_le_bytes());
        out.extend_from_slice(&c1.to_le_bytes());
        out.extend_from_slice(&c2.to_le_bytes());
        out.extend_from_slice(&packed_w.to_le_bytes());
    }
    out
}

#[inline]
fn read_fifo(fifo: &[u32], offset: usize, index: usize) -> u32 {
    fifo[(offset.wrapping_sub(1).wrapping_sub(index)) & (fifo.len() - 1)]
}

#[inline]
fn push_fifo(fifo: &mut [u32], offset: &mut usize, value: u32) {
    fifo[*offset] = value;
    *offset = (*offset + 1) & (fifo.len() - 1);
}

pub fn encode_meshopt_index_buffer(indices: &[u32]) -> Result<Vec<u8>, String> {
    if indices.is_empty() || indices.len() % 3 != 0 {
        return Err("meshopt TRIANGLES encoding requires non-empty index count divisible by 3.".to_string());
    }
    let tri_count = indices.len() / 3;
    let mut codes = Vec::with_capacity(tri_count);
    let mut data = Vec::with_capacity(tri_count * 2);

    let mut next: u32 = 0;
    let mut last: u32 = 0;
    let mut edge_fifo = [0_u32; 32];
    let mut edge_offset: usize = 0;
    let mut edge_pushed: usize = 0;
    let mut vertex_fifo = [0_u32; 16];
    let mut vertex_offset: usize = 0;
    let mut vertex_pushed: usize = 0;

    for tri in indices.chunks_exact(3) {
        let verts = [tri[0], tri[1], tri[2]];

        // Match (verts[0], verts[1]) against edge_fifo to preserve exact triangle vertex order.
        let active_edges = edge_pushed.min(15);
        let mut found_edge: Option<usize> = None;
        for slot in 0..active_edges {
            let ea = read_fifo(&edge_fifo, edge_offset, slot * 2);
            let eb = read_fifo(&edge_fifo, edge_offset, slot * 2 + 1);
            if verts[0] == ea && verts[1] == eb {
                found_edge = Some(slot);
                break;
            }
        }

        if let Some(slot) = found_edge {
            let [va, vb, vc] = verts;
            let active_verts = vertex_pushed.min(13);
            let b1: u8 = if vc == next {
                next += 1;
                push_fifo(&mut vertex_fifo, &mut vertex_offset, vc);
                vertex_pushed += 1;
                0x00
            } else if let Some(pos) = (1..active_verts).find(|&pos| read_fifo(&vertex_fifo, vertex_offset, pos) == vc) {
                pos as u8
            } else if vc == last.wrapping_sub(1) {
                last = vc;
                push_fifo(&mut vertex_fifo, &mut vertex_offset, vc);
                vertex_pushed += 1;
                0x0d
            } else if vc == last.wrapping_add(1) {
                last = vc;
                push_fifo(&mut vertex_fifo, &mut vertex_offset, vc);
                vertex_pushed += 1;
                0x0e
            } else {
                let delta = (vc as i64 - last as i64) as i32;
                last = vc;
                write_leb128(&mut data, zigzag_i32(delta));
                push_fifo(&mut vertex_fifo, &mut vertex_offset, vc);
                vertex_pushed += 1;
                0x0f
            };

            codes.push(((slot as u8) << 4) | b1);
            push_fifo(&mut edge_fifo, &mut edge_offset, vb);
            push_fifo(&mut edge_fifo, &mut edge_offset, vc);
            push_fifo(&mut edge_fifo, &mut edge_offset, vc);
            push_fifo(&mut edge_fifo, &mut edge_offset, va);
            edge_pushed += 2;
        } else {
            let [va, vb, vc] = verts;
            let active_verts = vertex_pushed.min(15);

            let b1: u8 = if va == next {
                next += 1;
                0x0e
            } else {
                0x0f
            };

            // Determine z for vb and w for vc without accidentally triggering e == 0x00 when next != 0.
            let mut z: u8 = if vb == next && (b1 != 0x0e || next == 0) {
                0x00
            } else if let Some(pos) = (0..active_verts).find(|&pos| read_fifo(&vertex_fifo, vertex_offset, pos) == vb) {
                (pos + 1) as u8
            } else {
                0x0f
            };

            let mut w: u8 = if vc == next {
                0x00
            } else if let Some(pos) = (0..active_verts).find(|&pos| read_fifo(&vertex_fifo, vertex_offset, pos) == vc) {
                (pos + 1) as u8
            } else {
                0x0f
            };

            // Note: decoder checks `if (e === 0x00) next = 0` BEFORE decoding a, b, c.
            // If next > 0 and z == 0 && w == 0, encode vb via 0x0f so e != 0x00.
            if z == 0 && w == 0 && next > 0 {
                z = 0x0f;
            }
            // If vb == next and vc == next (impossible for non-degenerate tri, but safe guard):
            if z == 0 && w == 0 && vb == vc {
                w = 0x0f;
            }
            // Also if va == next was already incremented above, check vb == next accurately:
            // If z == 0, decoder will assign b = next++ AFTER a.
            if z == 0 && vb != next {
                z = 0x0f;
            }
            let expected_c_next = if z == 0 { next + 1 } else { next };
            if w == 0 && vc != expected_c_next {
                w = 0x0f;
            }
            if z == 0 && w == 0 && next > 0 {
                z = 0x0f;
            }

            let e_byte = (z << 4) | w;
            codes.push(0xf0 | b1);
            data.push(e_byte);

            if b1 == 0x0f {
                let delta = (va as i64 - last as i64) as i32;
                last = va;
                write_leb128(&mut data, zigzag_i32(delta));
            }
            if z == 0x00 {
                next += 1;
            } else if z == 0x0f {
                let delta = (vb as i64 - last as i64) as i32;
                last = vb;
                write_leb128(&mut data, zigzag_i32(delta));
            }
            if w == 0x00 {
                next += 1;
            } else if w == 0x0f {
                let delta = (vc as i64 - last as i64) as i32;
                last = vc;
                write_leb128(&mut data, zigzag_i32(delta));
            }

            push_fifo(&mut vertex_fifo, &mut vertex_offset, va);
            vertex_pushed += 1;
            if z == 0x00 || z == 0x0f {
                push_fifo(&mut vertex_fifo, &mut vertex_offset, vb);
                vertex_pushed += 1;
            }
            if w == 0x00 || w == 0x0f {
                push_fifo(&mut vertex_fifo, &mut vertex_offset, vc);
                vertex_pushed += 1;
            }

            push_fifo(&mut edge_fifo, &mut edge_offset, va);
            push_fifo(&mut edge_fifo, &mut edge_offset, vb);
            push_fifo(&mut edge_fifo, &mut edge_offset, vb);
            push_fifo(&mut edge_fifo, &mut edge_offset, vc);
            push_fifo(&mut edge_fifo, &mut edge_offset, vc);
            push_fifo(&mut edge_fifo, &mut edge_offset, va);
            edge_pushed += 3;
        }
    }

    let mut out = Vec::with_capacity(1 + codes.len() + data.len() + 16);
    out.push(0xe1);
    out.extend_from_slice(&codes);
    out.extend_from_slice(&data);
    out.resize(out.len() + 16, 0);
    Ok(out)
}

pub fn encode_meshopt_index_sequence(indices: &[u32]) -> Result<Vec<u8>, String> {
    if indices.is_empty() {
        return Err("meshopt INDICES encoding requires non-empty indices.".to_string());
    }
    let mut out = Vec::with_capacity(1 + indices.len() * 2);
    out.push(0xd1);
    let mut last = [0_u32; 2];
    for &index in indices {
        let diff0 = index as i64 - last[0] as i64;
        let diff1 = index as i64 - last[1] as i64;
        let slot = if diff0.abs() <= diff1.abs() { 0 } else { 1 };
        let delta = if slot == 0 { diff0 } else { diff1 } as i32;
        last[slot] = index;
        let encoded = (zigzag_i32(delta) << 1) | (slot as u32);
        write_leb128(&mut out, encoded);
    }
    out.extend_from_slice(&[0, 0, 0, 0]);
    Ok(out)
}

pub fn pack_optimize(
    vertex_count: usize,
    positions: &[f32],
    normals: Option<&[f32]>,
    uvs: Option<&[f32]>,
    indices: &[u32],
    flags: u32,
    filter: u8,
    quant_bits: u8,
) -> Result<PackOptimizeResult, String> {
    let expected_positions = vertex_count
        .checked_mul(3)
        .ok_or_else(|| "pack_optimize: vertexCount * 3 overflow.".to_string())?;
    let expected_uvs = vertex_count
        .checked_mul(2)
        .ok_or_else(|| "pack_optimize: vertexCount * 2 overflow.".to_string())?;
    if positions.len() != expected_positions {
        return Err("pack_optimize: positions length must equal vertexCount * 3.".to_string());
    }
    if let Some(norm) = normals {
        if norm.len() != expected_positions {
            return Err("pack_optimize: normals length must equal vertexCount * 3.".to_string());
        }
    }
    if let Some(uv) = uvs {
        if uv.len() != expected_uvs {
            return Err("pack_optimize: uvs length must equal vertexCount * 2.".to_string());
        }
    }
    for &index in indices {
        if (index as usize) >= vertex_count {
            return Err(format!("pack_optimize: index {index} out of bounds [0, {vertex_count})."));
        }
    }
    if filter > MESHOPT_FILTER_EXPONENTIAL {
        return Err(format!("pack_optimize: unknown filter id {filter}."));
    }

    let pre_acmr = compute_acmr(indices, vertex_count, ACMR_CACHE_SIZE);
    let mut working_indices = if (flags & PACK_FLAG_VERTEX_CACHE) != 0 && indices.len() % 3 == 0 {
        optimize_vertex_cache_forsyth(indices, vertex_count)
    } else {
        indices.to_vec()
    };

    let (out_positions, out_normals, out_uvs, vertex_remap) = if (flags & PACK_FLAG_VERTEX_FETCH) != 0 {
        optimize_vertex_fetch(&mut working_indices, positions, normals, uvs, vertex_count)
    } else {
        let mut remap = vec![u32::MAX; vertex_count];
        for &index in &working_indices {
            remap[index as usize] = index;
        }
        (
            positions.to_vec(),
            normals.map(|slice| slice.to_vec()),
            uvs.map(|slice| slice.to_vec()),
            remap,
        )
    };

    let post_acmr = compute_acmr(&working_indices, out_positions.len() / 3, ACMR_CACHE_SIZE);
    let out_vertex_count = out_positions.len() / 3;
    let mut blocks = Vec::new();

    if (flags & PACK_FLAG_ENCODE_ATTRIBUTES) != 0 && out_vertex_count > 0 {
        let pos_filter = if filter == MESHOPT_FILTER_EXPONENTIAL {
            MESHOPT_FILTER_EXPONENTIAL
        } else {
            MESHOPT_FILTER_NONE
        };
        let pos_raw = if pos_filter == MESHOPT_FILTER_EXPONENTIAL {
            encode_exponential_floats(&out_positions, 3, quant_bits)
        } else {
            encode_raw_floats(&out_positions)
        };
        blocks.push(MeshoptEncodedBlock {
            kind: BLOCK_KIND_POSITIONS,
            mode: MESHOPT_MODE_ATTRIBUTES,
            filter: pos_filter,
            count: out_vertex_count as u32,
            byte_stride: 12,
            encoded_bytes: encode_meshopt_vertex_buffer_v0(&pos_raw, out_vertex_count, 12)?,
        });

        if let Some(norm) = &out_normals {
            let (norm_filter, norm_stride, norm_raw) = if filter == MESHOPT_FILTER_OCTAHEDRAL {
                let stride = if quant_bits > 0 && quant_bits <= 8 { 4 } else { 8 };
                (
                    MESHOPT_FILTER_OCTAHEDRAL,
                    stride,
                    encode_octahedral_normals(norm, stride, quant_bits),
                )
            } else if filter == MESHOPT_FILTER_EXPONENTIAL {
                (
                    MESHOPT_FILTER_EXPONENTIAL,
                    12,
                    encode_exponential_floats(norm, 3, quant_bits),
                )
            } else {
                (MESHOPT_FILTER_NONE, 12, encode_raw_floats(norm))
            };
            blocks.push(MeshoptEncodedBlock {
                kind: BLOCK_KIND_NORMALS,
                mode: MESHOPT_MODE_ATTRIBUTES,
                filter: norm_filter,
                count: out_vertex_count as u32,
                byte_stride: norm_stride as u32,
                encoded_bytes: encode_meshopt_vertex_buffer_v0(&norm_raw, out_vertex_count, norm_stride)?,
            });
        }

        if let Some(uv) = &out_uvs {
            let uv_filter = if filter == MESHOPT_FILTER_EXPONENTIAL {
                MESHOPT_FILTER_EXPONENTIAL
            } else {
                MESHOPT_FILTER_NONE
            };
            let uv_raw = if uv_filter == MESHOPT_FILTER_EXPONENTIAL {
                encode_exponential_floats(uv, 2, quant_bits)
            } else {
                encode_raw_floats(uv)
            };
            blocks.push(MeshoptEncodedBlock {
                kind: BLOCK_KIND_UVS,
                mode: MESHOPT_MODE_ATTRIBUTES,
                filter: uv_filter,
                count: out_vertex_count as u32,
                byte_stride: 8,
                encoded_bytes: encode_meshopt_vertex_buffer_v0(&uv_raw, out_vertex_count, 8)?,
            });
        }
    }

    if (flags & PACK_FLAG_ENCODE_INDICES) != 0 && !working_indices.is_empty() {
        let index_stride: u32 = if out_vertex_count <= 65_535 && (flags & PACK_FLAG_FORCE_U32_INDICES) == 0 {
            2
        } else {
            4
        };
        let (mode, encoded_bytes) = if working_indices.len() % 3 == 0 {
            (MESHOPT_MODE_TRIANGLES, encode_meshopt_index_buffer(&working_indices)?)
        } else {
            (MESHOPT_MODE_INDICES, encode_meshopt_index_sequence(&working_indices)?)
        };
        blocks.push(MeshoptEncodedBlock {
            kind: BLOCK_KIND_INDICES,
            mode,
            filter: MESHOPT_FILTER_NONE,
            count: working_indices.len() as u32,
            byte_stride: index_stride,
            encoded_bytes,
        });
    }

    Ok(PackOptimizeResult {
        positions: out_positions,
        normals: out_normals,
        uvs: out_uvs,
        indices: working_indices,
        vertex_remap,
        pre_acmr,
        post_acmr,
        blocks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pack_optimize_reorders_remaps_and_encodes_streams() {
        let positions = vec![
            0.0, 0.0, 0.0,
            1.0, 0.0, 0.0,
            1.0, 1.0, 0.0,
            0.0, 1.0, 0.0,
            99.0, 99.0, 99.0, // unreferenced vertex
            0.0, 0.0, 1.0,
        ];
        let normals = vec![
            0.0, 0.0, 1.0,
            0.0, 0.0, 1.0,
            0.0, 0.0, 1.0,
            0.0, 0.0, 1.0,
            0.0, 1.0, 0.0,
            0.0, 0.0, -1.0,
        ];
        let uvs = vec![
            0.0, 0.0,
            1.0, 0.0,
            1.0, 1.0,
            0.0, 1.0,
            0.5, 0.5,
            0.25, 0.25,
        ];
        let indices = vec![0, 1, 2, 0, 2, 3, 0, 1, 5];
        let outcome = pack_optimize(
            6,
            &positions,
            Some(&normals),
            Some(&uvs),
            &indices,
            PACK_FLAG_VERTEX_CACHE | PACK_FLAG_VERTEX_FETCH | PACK_FLAG_ENCODE_ATTRIBUTES | PACK_FLAG_ENCODE_INDICES,
            MESHOPT_FILTER_EXPONENTIAL,
            16,
        )
        .expect("pack_optimize");
        assert_eq!(outcome.vertex_remap.len(), 6);
        assert_eq!(outcome.vertex_remap[4], u32::MAX);
        assert_eq!(outcome.positions.len(), 5 * 3);
        assert_eq!(outcome.blocks.len(), 4);
        assert!(outcome.post_acmr <= outcome.pre_acmr + 1e-6);
    }
}
