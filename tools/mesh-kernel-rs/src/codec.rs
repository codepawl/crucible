use crate::bake::{bake_maps_chunk, BakeMapKind, BakeMapsChunkInput, BakeMapsChunkOutput};
use crate::bevel::{
    bevel_mesh, BevelAffect, BevelMiterMode, BevelOffsetType, BevelOptions, BevelVmeshMethod,
};
use crate::bmesh::{
    AttributeBuffer, AttributeColumn, AttributeKind, BMeshArena, Domain, MeshAttributes, MeshData,
};
use crate::bvh::build_triangle_bvh;
use crate::decimate::{decimate_collapse, decimate_ex, DecimateExOptions};
use crate::deform::{laplacian_deform_mesh, mesh_deform_evaluate};
use crate::normals::recalc_normals;
use crate::pack_opt::pack_optimize;
use crate::quad_retopo::{quad_retopo, RetopoMode};
use crate::remesh::{remesh_mesh, RemeshMode};
use crate::sculpt::{sculpt_mesh, SculptBrushKind, SculptFalloffKind, SculptStroke};
use crate::segment::{segment_parts, SegmentMode};
use crate::subdivide::{subdivide_mesh_with_options, SubdivideOptions, UvSmoothMode};
use crate::uv::{pack_uv_islands, unwrap_uv, PackShape, RotationMethod, UvMethod};
use crate::weld::merge_by_distance;

pub const MESH_KERNEL_MAGIC: &[u8; 8] = b"CMSH0001";
pub const OP_BUILD_BVH: u32 = 1;
pub const OP_SUBDIVIDE: u32 = 2;
pub const OP_RECALC_NORMALS: u32 = 3;
pub const OP_MERGE_BY_DISTANCE: u32 = 4;
pub const OP_BMESH_VALIDATE: u32 = 5;
pub const OP_BEVEL: u32 = 6;
pub const OP_DECIMATE: u32 = 7;
pub const OP_REMESH: u32 = 8;
pub const OP_UV_UNWRAP: u32 = 9;
pub const OP_UV_PACK: u32 = 10;
pub const OP_SCULPT: u32 = 11;
pub const OP_LAPLACIAN_DEFORM: u32 = 12;
pub const OP_MESH_DEFORM: u32 = 13;
pub const OP_QUAD_RETOPO: u32 = 14;
pub const OP_DECIMATE_EX: u32 = 15;
pub const OP_SEGMENT_PARTS: u32 = 16;
pub const OP_PACK_OPTIMIZE: u32 = 17;
pub const OP_BAKE_MAPS_CHUNK: u32 = 18;

struct Reader<'slice> {
    bytes: &'slice [u8],
    offset: usize,
}

impl<'slice> Reader<'slice> {
    fn new(bytes: &'slice [u8]) -> Self {
        Self { bytes, offset: 0 }
    }

    fn remaining(&self) -> usize {
        self.bytes.len().saturating_sub(self.offset)
    }

    fn take(&mut self, count: usize) -> Result<&'slice [u8], String> {
        let end = self.offset.checked_add(count).ok_or_else(|| "Offset overflow in binary frame.".to_string())?;
        if end > self.bytes.len() {
            return Err("Unexpected end of binary frame.".to_string());
        }
        let slice = &self.bytes[self.offset..end];
        self.offset = end;
        Ok(slice)
    }

    fn read_u8(&mut self) -> Result<u8, String> {
        Ok(self.take(1)?[0])
    }

    fn read_i8(&mut self) -> Result<i8, String> {
        Ok(self.take(1)?[0] as i8)
    }

    fn read_u32(&mut self) -> Result<u32, String> {
        let slice = self.take(4)?;
        Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
    }

    fn read_u64(&mut self) -> Result<u64, String> {
        let slice = self.take(8)?;
        Ok(u64::from_le_bytes([
            slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6], slice[7],
        ]))
    }

    fn read_f32(&mut self) -> Result<f32, String> {
        let slice = self.take(4)?;
        Ok(f32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
    }

    fn read_f64(&mut self) -> Result<f64, String> {
        let slice = self.take(8)?;
        Ok(f64::from_le_bytes([
            slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6], slice[7],
        ]))
    }

    fn read_u32_vec(&mut self, count: usize) -> Result<Vec<u32>, String> {
        let byte_len = count.checked_mul(4).ok_or_else(|| "u32 vector count overflow in binary frame.".to_string())?;
        let slice = self.take(byte_len)?;
        let mut out = Vec::with_capacity(count);
        for chunk in slice.chunks_exact(4) {
            out.push(u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
        }
        Ok(out)
    }

    fn read_i32_vec(&mut self, count: usize) -> Result<Vec<i32>, String> {
        let byte_len = count.checked_mul(4).ok_or_else(|| "i32 vector count overflow in binary frame.".to_string())?;
        let slice = self.take(byte_len)?;
        let mut out = Vec::with_capacity(count);
        for chunk in slice.chunks_exact(4) {
            out.push(i32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
        }
        Ok(out)
    }

    fn read_u16_vec(&mut self, count: usize) -> Result<Vec<u16>, String> {
        let byte_len = count.checked_mul(2).ok_or_else(|| "u16 vector count overflow in binary frame.".to_string())?;
        let slice = self.take(byte_len)?;
        let mut out = Vec::with_capacity(count);
        for chunk in slice.chunks_exact(2) {
            out.push(u16::from_le_bytes([chunk[0], chunk[1]]));
        }
        Ok(out)
    }

    fn read_f32_vec(&mut self, count: usize) -> Result<Vec<f32>, String> {
        let byte_len = count.checked_mul(4).ok_or_else(|| "f32 vector count overflow in binary frame.".to_string())?;
        let slice = self.take(byte_len)?;
        let mut out = Vec::with_capacity(count);
        for chunk in slice.chunks_exact(4) {
            out.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
        }
        Ok(out)
    }

    fn read_f64_vec(&mut self, count: usize) -> Result<Vec<f64>, String> {
        let byte_len = count.checked_mul(8).ok_or_else(|| "f64 vector count overflow in binary frame.".to_string())?;
        let slice = self.take(byte_len)?;
        let mut out = Vec::with_capacity(count);
        for chunk in slice.chunks_exact(8) {
            out.push(f64::from_le_bytes([
                chunk[0], chunk[1], chunk[2], chunk[3],
                chunk[4], chunk[5], chunk[6], chunk[7],
            ]));
        }
        Ok(out)
    }

    fn read_string(&mut self) -> Result<String, String> {
        let byte_length = self.read_u32()? as usize;
        let bytes = self.take(byte_length)?;
        String::from_utf8(bytes.to_vec()).map_err(|_| "Invalid UTF-8 string in binary frame.".to_string())
    }
}

fn write_u32(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn write_i32(out: &mut Vec<u8>, value: i32) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn write_f32(out: &mut Vec<u8>, value: f32) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn write_f64(out: &mut Vec<u8>, value: f64) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn write_string(out: &mut Vec<u8>, text: &str) {
    write_u32(out, text.len() as u32);
    out.extend_from_slice(text.as_bytes());
}

fn read_mesh_data(reader: &mut Reader<'_>) -> Result<MeshData, String> {
    let vertex_count = reader.read_u32()? as usize;
    let face_count = reader.read_u32()? as usize;
    let corner_count = reader.read_u32()? as usize;
    let edge_count = reader.read_u32()? as usize;
    let attribute_count = reader.read_u32()? as usize;

    let position_floats = vertex_count
        .checked_mul(3)
        .ok_or_else(|| "MeshData vertex_count * 3 overflow.".to_string())?;
    let face_offset_count = face_count
        .checked_add(1)
        .ok_or_else(|| "MeshData face_count + 1 overflow.".to_string())?;
    let edge_vertex_count = edge_count
        .checked_mul(2)
        .ok_or_else(|| "MeshData edge_count * 2 overflow.".to_string())?;

    let positions = reader.read_f32_vec(position_floats)?;
    let face_offsets = reader.read_u32_vec(face_offset_count)?;
    let corner_vertices = reader.read_u32_vec(corner_count)?;
    let edge_vertices = reader.read_u32_vec(edge_vertex_count)?;
    let corner_edges = if edge_count > 0 {
        reader.read_u32_vec(corner_count)?
    } else {
        Vec::new()
    };

    if positions.len() % 3 != 0 || face_offsets.first().copied() != Some(0) {
        return Err("Invalid MeshData header: faceOffsets must start at 0.".to_string());
    }
    let mut previous_offset = 0_u32;
    for &offset in &face_offsets {
        if offset < previous_offset {
            return Err("Invalid MeshData: faceOffsets must be monotonically non-decreasing.".to_string());
        }
        previous_offset = offset;
    }
    if face_offsets.last().copied().unwrap_or(0) as usize != corner_vertices.len() {
        return Err("Invalid MeshData: final faceOffset must equal cornerCount.".to_string());
    }
    for &vertex in &corner_vertices {
        if (vertex as usize) >= vertex_count {
            return Err(format!("Invalid MeshData: cornerVertex {vertex} out of bounds [0, {vertex_count})."));
        }
    }
    if edge_count > 0 {
        for &edge in &corner_edges {
            if (edge as usize) >= edge_count {
                return Err(format!("Invalid MeshData: cornerEdge {edge} out of bounds [0, {edge_count})."));
            }
        }
        for &endpoint in &edge_vertices {
            if (endpoint as usize) >= vertex_count {
                return Err(format!("Invalid MeshData: edgeVertex {endpoint} out of bounds [0, {vertex_count})."));
            }
        }
    }

    if attribute_count > reader.remaining() / 9 {
        return Err("MeshData attributeCount exceeds remaining binary frame bytes.".to_string());
    }

    let mut attributes = MeshAttributes::default();
    for _ in 0..attribute_count {
        let domain = Domain::from_byte(reader.read_u8()?)?;
        let kind = AttributeKind::from_byte(reader.read_u8()?)?;
        let size = reader.read_u8()? as usize;
        let _reserved = reader.read_u8()?;
        let element_count = reader.read_u32()? as usize;
        let name = reader.read_string()?;
        let total = element_count
            .checked_mul(size)
            .ok_or_else(|| "MeshData attribute element_count * size overflow.".to_string())?;
        let buffer = match kind {
            AttributeKind::Float32 => AttributeBuffer::Float32(reader.read_f32_vec(total)?),
            AttributeKind::Uint8 => AttributeBuffer::Uint8(reader.take(total)?.to_vec()),
            AttributeKind::Uint16 => AttributeBuffer::Uint16(reader.read_u16_vec(total)?),
            AttributeKind::Uint32 => AttributeBuffer::Uint32(reader.read_u32_vec(total)?),
            AttributeKind::Int32 => AttributeBuffer::Int32(reader.read_i32_vec(total)?),
        };
        attributes.columns_mut(domain).push(AttributeColumn { name, size, buffer });
    }

    Ok(MeshData {
        positions,
        face_offsets,
        corner_vertices,
        edge_vertices,
        corner_edges,
        attributes,
    })
}

fn write_mesh_data(out: &mut Vec<u8>, mesh: &MeshData) {
    let attribute_count = mesh.attributes.point.len()
        + mesh.attributes.edge.len()
        + mesh.attributes.face.len()
        + mesh.attributes.corner.len();
    write_u32(out, mesh.vertex_count() as u32);
    write_u32(out, mesh.face_count() as u32);
    write_u32(out, mesh.corner_count() as u32);
    write_u32(out, mesh.edge_count() as u32);
    write_u32(out, attribute_count as u32);

    for &value in &mesh.positions {
        write_f32(out, value);
    }
    for &value in &mesh.face_offsets {
        write_u32(out, value);
    }
    for &value in &mesh.corner_vertices {
        write_u32(out, value);
    }
    for &value in &mesh.edge_vertices {
        write_u32(out, value);
    }
    if !mesh.edge_vertices.is_empty() {
        for &value in &mesh.corner_edges {
            write_u32(out, value);
        }
    }

    let domains = [
        (Domain::Point, &mesh.attributes.point),
        (Domain::Edge, &mesh.attributes.edge),
        (Domain::Face, &mesh.attributes.face),
        (Domain::Corner, &mesh.attributes.corner),
    ];
    for (domain, columns) in domains {
        for column in columns {
            out.push(domain as u8);
            out.push(column.buffer.kind() as u8);
            out.push(column.size as u8);
            out.push(0);
            let element_count = if column.size == 0 { 0 } else { column.buffer.len() / column.size };
            write_u32(out, element_count as u32);
            write_string(out, &column.name);
            match &column.buffer {
                AttributeBuffer::Float32(values) => {
                    for &value in values {
                        write_f32(out, value);
                    }
                }
                AttributeBuffer::Uint8(values) => out.extend_from_slice(values),
                AttributeBuffer::Uint16(values) => {
                    for &value in values {
                        out.extend_from_slice(&value.to_le_bytes());
                    }
                }
                AttributeBuffer::Uint32(values) => {
                    for &value in values {
                        write_u32(out, value);
                    }
                }
                AttributeBuffer::Int32(values) => {
                    for &value in values {
                        write_i32(out, value);
                    }
                }
            }
        }
    }
}

pub fn encode_ok(payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(16 + payload.len());
    out.extend_from_slice(MESH_KERNEL_MAGIC);
    write_u32(&mut out, 0);
    write_u32(&mut out, payload.len() as u32);
    out.extend_from_slice(payload);
    out
}

pub fn encode_error(message: &str) -> Vec<u8> {
    let bytes = message.as_bytes();
    let mut out = Vec::with_capacity(16 + bytes.len());
    out.extend_from_slice(MESH_KERNEL_MAGIC);
    write_u32(&mut out, 1);
    write_u32(&mut out, bytes.len() as u32);
    out.extend_from_slice(bytes);
    out
}

pub fn dispatch_cmsh(input: &[u8]) -> Result<Vec<u8>, String> {
    if input.len() < 20 {
        return Err("CMSH0001 header is shorter than 20 bytes.".to_string());
    }
    let mut reader = Reader::new(input);
    let magic = reader.take(8)?;
    if magic != MESH_KERNEL_MAGIC {
        return Err("Invalid CMSH0001 magic header.".to_string());
    }
    let op_code = reader.read_u32()?;
    let flags = reader.read_u32()?;
    let payload_length = reader.read_u32()? as usize;
    let payload = reader.take(payload_length)?;
    let mut body = Reader::new(payload);

    match op_code {
        OP_BUILD_BVH => {
            let position_count = body.read_u32()? as usize;
            let index_count = body.read_u32()? as usize;
            let leaf_size = body.read_u32()? as usize;
            let max_depth = body.read_u32()? as usize;
            let positions = body.read_f64_vec(position_count)?;
            let indices = body.read_u32_vec(index_count)?;
            let bvh = build_triangle_bvh(&positions, &indices, leaf_size, max_depth)?;
            let mut out_payload = Vec::with_capacity(
                12 + bvh.triangle_order.len() * 4 + bvh.node_count * (48 + 4 + 4 + 4),
            );
            write_u32(&mut out_payload, bvh.triangle_order.len() as u32);
            write_u32(&mut out_payload, bvh.node_count as u32);
            for &triangle in &bvh.triangle_order {
                write_u32(&mut out_payload, triangle);
            }
            for &bound in &bvh.node_bounds {
                write_f64(&mut out_payload, bound);
            }
            for &child in &bvh.right_child {
                write_i32(&mut out_payload, child);
            }
            for &start in &bvh.range_start {
                write_u32(&mut out_payload, start);
            }
            for &count in &bvh.range_count {
                write_u32(&mut out_payload, count);
            }
            Ok(encode_ok(&out_payload))
        }
        OP_SUBDIVIDE => {
            let levels = body.read_u32()? as usize;
            let sharpness_count = body.read_u32()? as usize;
            let mesh = read_mesh_data(&mut body)?;
            let sharpness = body.read_f64_vec(sharpness_count)?;
            let options = SubdivideOptions {
                simple: (flags & 1) != 0,
                boundary_smooth_all: (flags & 2) != 0,
                uv_smooth: UvSmoothMode::from_bits((flags >> 2) & 3)?,
            };
            let result = subdivide_mesh_with_options(&mesh, levels, &sharpness, options)?;
            let mut out_payload = Vec::new();
            write_mesh_data(&mut out_payload, &result);
            Ok(encode_ok(&out_payload))
        }
        OP_RECALC_NORMALS => {
            let inside = (flags & 1) != 0;
            let mesh = read_mesh_data(&mut body)?;
            let (result, flipped) = recalc_normals(&mesh, inside)?;
            let mut out_payload = Vec::new();
            write_u32(&mut out_payload, flipped as u32);
            write_mesh_data(&mut out_payload, &result);
            Ok(encode_ok(&out_payload))
        }
        OP_MERGE_BY_DISTANCE => {
            let distance = body.read_f32()?;
            let mesh = read_mesh_data(&mut body)?;
            let (result, removed_vertices, removed_faces) = merge_by_distance(&mesh, distance)?;
            let mut out_payload = Vec::new();
            write_u32(&mut out_payload, removed_vertices as u32);
            write_u32(&mut out_payload, removed_faces as u32);
            write_mesh_data(&mut out_payload, &result);
            Ok(encode_ok(&out_payload))
        }
        OP_BMESH_VALIDATE => {
            let mesh = read_mesh_data(&mut body)?;
            let arena = BMeshArena::from_mesh_data(&mesh)?;
            let report = arena.validate_topology();
            let compacted = arena.to_mesh_data()?;
            let mut out_payload = Vec::new();
            write_u32(&mut out_payload, if report.ok { 1 } else { 0 });
            write_u32(&mut out_payload, report.vertex_count as u32);
            write_u32(&mut out_payload, report.edge_count as u32);
            write_u32(&mut out_payload, report.face_count as u32);
            write_u32(&mut out_payload, report.corner_count as u32);
            write_u32(&mut out_payload, report.non_manifold_edges as u32);
            write_u32(&mut out_payload, report.boundary_edges as u32);
            write_u32(&mut out_payload, report.wire_edges as u32);
            write_u32(&mut out_payload, report.loose_vertices as u32);
            write_u32(&mut out_payload, report.inverted_winding_edges as u32);
            write_mesh_data(&mut out_payload, &compacted);
            Ok(encode_ok(&out_payload))
        }
        OP_BEVEL => {
            let mesh = read_mesh_data(&mut body)?;
            let mask_length = body.read_u32()? as usize;
            let selection_mask = body.take(mask_length)?;
            let width = body.read_f64()?;
            let profile = body.read_f64()?;
            let spread = body.read_f64()?;
            let segments = body.read_u32()? as usize;
            let affect = BevelAffect::from_byte(body.read_u8()?)?;
            let offset_type = BevelOffsetType::from_byte(body.read_u8()?)?;
            let vmesh_method = BevelVmeshMethod::from_byte(body.read_u8()?)?;
            let miter_outer = BevelMiterMode::from_byte(body.read_u8()?)?;
            let miter_inner = BevelMiterMode::from_byte(body.read_u8()?)?;
            let option_flags = body.read_u8()?;
            let name = body.read_string()?;
            let options = BevelOptions {
                width,
                segments,
                profile,
                clamp_overlap: (option_flags & 1) != 0,
                name,
                affect,
                offset_type,
                vmesh_method,
                miter_outer,
                miter_inner,
                spread,
                loop_slide: (option_flags & 2) != 0,
                mark_seam: (option_flags & 4) != 0,
                mark_sharp: (option_flags & 8) != 0,
                use_weights: (option_flags & 16) != 0,
            };
            let outcome = bevel_mesh(&mesh, selection_mask, &options)?;
            let mut out_payload = Vec::new();
            write_mesh_data(&mut out_payload, &outcome.mesh);
            write_f64(&mut out_payload, outcome.width);
            write_f64(&mut out_payload, outcome.profile);
            let result_flags = u8::from(outcome.profile_clamped) | (u8::from(outcome.clamped) << 1);
            out_payload.push(result_flags);
            write_u32(&mut out_payload, outcome.bevel_edges as u32);
            write_u32(&mut out_payload, outcome.strip_faces as u32);
            write_u32(&mut out_payload, outcome.corner_faces as u32);
            write_u32(&mut out_payload, outcome.filled_corners as u32);
            Ok(encode_ok(&out_payload))
        }
        OP_DECIMATE => {
            let ratio = body.read_f64()?;
            let mesh = read_mesh_data(&mut body)?;
            let outcome = decimate_collapse(&mesh, ratio)?;
            let mut out_payload = Vec::new();
            write_u32(&mut out_payload, outcome.before as u32);
            write_u32(&mut out_payload, outcome.after as u32);
            out_payload.push(u8::from(outcome.reached_target));
            write_mesh_data(&mut out_payload, &outcome.mesh);
            Ok(encode_ok(&out_payload))
        }
        OP_REMESH => {
            let mode = RemeshMode::from_byte(body.read_u8()?)?;
            let has_voxel_size = body.read_u8()? != 0;
            let size_or_resolution = body.read_f64()?;
            let smooth_iterations = body.read_u32()? as usize;
            let sharpness = body.read_f64()?;
            let shell_thickness = body.read_f64()?;
            let mesh = read_mesh_data(&mut body)?;
            let (voxel_size, resolution) = if has_voxel_size {
                (Some(size_or_resolution), None)
            } else {
                (None, Some(size_or_resolution))
            };
            let outcome = remesh_mesh(
                &mesh,
                mode,
                voxel_size,
                resolution,
                smooth_iterations,
                sharpness,
                shell_thickness,
            )?;
            let mut out_payload = Vec::new();
            write_f64(&mut out_payload, outcome.voxel_size);
            write_u32(&mut out_payload, outcome.cells as u32);
            write_mesh_data(&mut out_payload, &outcome.mesh);
            Ok(encode_ok(&out_payload))
        }
        OP_UV_UNWRAP => {
            let method = UvMethod::from_byte(body.read_u8()?)?;
            let pack_shape = PackShape::from_byte(body.read_u8()?)?;
            let rotation_method = RotationMethod::from_byte(body.read_u8()?)?;
            let margin = body.read_f64()?;
            let max_distortion = body.read_f64()?;
            let seam_length = body.read_u32()? as usize;
            let seam_mask = body.take(seam_length)?;
            let mesh = read_mesh_data(&mut body)?;
            let outcome = unwrap_uv(
                &mesh,
                seam_mask,
                method,
                margin,
                max_distortion,
                pack_shape,
                rotation_method,
            )?;
            let mut out_payload = Vec::new();
            write_u32(&mut out_payload, outcome.islands as u32);
            write_u32(&mut out_payload, outcome.seam_edges as u32);
            write_u32(&mut out_payload, outcome.cut_edges as u32);
            write_u32(&mut out_payload, outcome.chart_edges as u32);
            write_u32(&mut out_payload, outcome.flat_islands as u32);
            write_u32(&mut out_payload, outcome.flipped as u32);
            write_f64(&mut out_payload, outcome.area_distortion);
            write_f64(&mut out_payload, outcome.utilization);
            write_mesh_data(&mut out_payload, &outcome.mesh);
            Ok(encode_ok(&out_payload))
        }
        OP_UV_PACK => {
            let pack_shape = PackShape::from_byte(body.read_u8()?)?;
            let rotation_method = RotationMethod::from_byte(body.read_u8()?)?;
            let margin = body.read_f64()?;
            let mesh = read_mesh_data(&mut body)?;
            let outcome = pack_uv_islands(&mesh, margin, pack_shape, rotation_method)?;
            let mut out_payload = Vec::new();
            write_u32(&mut out_payload, outcome.islands as u32);
            write_f64(&mut out_payload, outcome.utilization);
            write_mesh_data(&mut out_payload, &outcome.mesh);
            Ok(encode_ok(&out_payload))
        }
        OP_SCULPT => {
            let mesh = read_mesh_data(&mut body)?;
            let symmetry_flags = body.read_u8()?;
            let has_selection_mask = body.read_u8()? != 0;
            let selection_mask = if has_selection_mask {
                Some(body.take(mesh.vertex_count())?)
            } else {
                None
            };
            let stroke_count = body.read_u32()? as usize;
            let needed_stroke_bytes = stroke_count
                .checked_mul(74)
                .ok_or_else(|| "sculpt strokeCount overflow.".to_string())?;
            if needed_stroke_bytes > body.remaining() {
                return Err("Unexpected end of binary frame in sculpt strokes.".to_string());
            }
            let mut strokes = Vec::with_capacity(stroke_count);
            for _ in 0..stroke_count {
                let brush = SculptBrushKind::from_byte(body.read_u8()?)?;
                let falloff = SculptFalloffKind::from_byte(body.read_u8()?)?;
                let center = [body.read_f64()?, body.read_f64()?, body.read_f64()?];
                let radius = body.read_f64()?;
                let strength = body.read_f64()?;
                let vector_param = [body.read_f64()?, body.read_f64()?, body.read_f64()?];
                let scalar_param = body.read_f64()?;
                strokes.push(SculptStroke {
                    brush,
                    falloff,
                    center,
                    radius,
                    strength,
                    vector_param,
                    scalar_param,
                });
            }
            let outcome = sculpt_mesh(&mesh, &strokes, symmetry_flags, selection_mask)?;
            let vertex_count = mesh.vertex_count();
            let mut out_payload = Vec::with_capacity(9 + outcome.positions.len() * 4);
            write_u32(&mut out_payload, outcome.moved_vertices);
            out_payload.push(u8::from(outcome.mask.is_some()));
            write_u32(&mut out_payload, vertex_count as u32);
            for value in outcome.positions {
                write_f32(&mut out_payload, value);
            }
            if let Some(mask_values) = outcome.mask {
                for value in mask_values {
                    write_f32(&mut out_payload, value);
                }
            }
            Ok(encode_ok(&out_payload))
        }
        OP_LAPLACIAN_DEFORM => {
            let mesh = read_mesh_data(&mut body)?;
            let iterations = body.read_u32()?;
            let anchor_weight = body.read_f64()?;
            let vertex_count = mesh.vertex_count();
            let anchor_flags = body.take(vertex_count)?;
            let anchor_float_count = vertex_count
                .checked_mul(3)
                .ok_or_else(|| "laplacian_deform vertex_count * 3 overflow.".to_string())?;
            let anchor_targets = body.read_f32_vec(anchor_float_count)?;
            let outcome = laplacian_deform_mesh(&mesh, iterations, anchor_weight, anchor_flags, &anchor_targets)?;
            let mut out_payload = Vec::with_capacity(8 + outcome.positions.len() * 4);
            write_u32(&mut out_payload, outcome.anchor_count);
            write_u32(&mut out_payload, vertex_count as u32);
            for value in outcome.positions {
                write_f32(&mut out_payload, value);
            }
            Ok(encode_ok(&out_payload))
        }
        OP_MESH_DEFORM => {
            let mesh = read_mesh_data(&mut body)?;
            let dynamic = body.read_u8()? != 0;
            let cage_vertex_count = body.read_u32()? as usize;
            let cage_tri_index_count = body.read_u32()? as usize;
            let cage_float_count = cage_vertex_count
                .checked_mul(3)
                .ok_or_else(|| "mesh_deform cage_vertex_count * 3 overflow.".to_string())?;
            let rest_cage = body.read_f32_vec(cage_float_count)?;
            let deformed_cage = body.read_f32_vec(cage_float_count)?;
            let cage_tris = body.read_u32_vec(cage_tri_index_count)?;
            let outcome = mesh_deform_evaluate(&mesh, dynamic, &rest_cage, &deformed_cage, &cage_tris)?;
            let mut out_payload = Vec::with_capacity(8 + outcome.positions.len() * 4);
            write_u32(&mut out_payload, outcome.bound_count);
            write_u32(&mut out_payload, mesh.vertex_count() as u32);
            for value in outcome.positions {
                write_f32(&mut out_payload, value);
            }
            Ok(encode_ok(&out_payload))
        }
        OP_QUAD_RETOPO => {
            let mesh = read_mesh_data(&mut body)?;
            let target_faces = body.read_u32()?;
            let mode = RetopoMode::from_byte(body.read_u8()?)?;
            let relax_iterations = body.read_u32()?;
            let crease_angle_deg = body.read_f32()?;
            let preserve_boundaries = body.read_u8()? != 0;
            let outcome = quad_retopo(
                &mesh,
                target_faces,
                mode,
                relax_iterations,
                crease_angle_deg,
                preserve_boundaries,
            )?;
            let mut out_payload = Vec::new();
            write_mesh_data(&mut out_payload, &outcome.mesh);
            write_u32(&mut out_payload, outcome.fold_repairs);
            write_f32(&mut out_payload, outcome.mean_quad_quality);
            Ok(encode_ok(&out_payload))
        }
        OP_DECIMATE_EX => {
            let mesh = read_mesh_data(&mut body)?;
            let ratio = body.read_f32()? as f64;
            let delimiter_mask = body.read_u8()?;
            let angle_limit_deg = body.read_f32()? as f64;
            let barrier_weight = body.read_f32()? as f64;
            let uv_tolerance = body.read_f32()? as f64;
            let outcome = decimate_ex(
                &mesh,
                &DecimateExOptions {
                    ratio,
                    delimiter_mask,
                    angle_limit_deg,
                    barrier_weight,
                    uv_tolerance,
                },
            )?;
            let mut out_payload = Vec::new();
            write_mesh_data(&mut out_payload, &outcome.mesh);
            write_u32(&mut out_payload, outcome.before as u32);
            write_u32(&mut out_payload, outcome.after as u32);
            out_payload.push(u8::from(outcome.reached_target));
            Ok(encode_ok(&out_payload))
        }
        OP_SEGMENT_PARTS => {
            let mesh = read_mesh_data(&mut body)?;
            let mode = SegmentMode::from_byte(body.read_u8()?)?;
            let crease_angle_deg = body.read_f32()?;
            let min_faces_per_part = body.read_u32()?;
            let seal_caps = body.read_u8()? != 0;
            let parts = segment_parts(&mesh, mode, crease_angle_deg, min_faces_per_part, seal_caps)?;
            let mut out_payload = Vec::new();
            write_u32(&mut out_payload, parts.len() as u32);
            for part in parts {
                write_u32(&mut out_payload, part.face_indices.len() as u32);
                for face_idx in part.face_indices {
                    write_u32(&mut out_payload, face_idx);
                }
                write_f32(&mut out_payload, part.pivot[0]);
                write_f32(&mut out_payload, part.pivot[1]);
                write_f32(&mut out_payload, part.pivot[2]);
                if let Some(sealed) = part.sealed_mesh {
                    out_payload.push(1);
                    write_mesh_data(&mut out_payload, &sealed);
                } else {
                    out_payload.push(0);
                }
            }
            Ok(encode_ok(&out_payload))
        }
        OP_PACK_OPTIMIZE => {
            let vertex_count = body.read_u32()? as usize;
            let index_count = body.read_u32()? as usize;
            let op_flags = body.read_u32()?;
            let filter = body.read_u8()?;
            let quant_bits = body.read_u8()?;
            let has_normals = body.read_u8()? != 0;
            let has_uvs = body.read_u8()? != 0;
            let position_float_count = vertex_count
                .checked_mul(3)
                .ok_or_else(|| "pack_optimize vertex_count * 3 overflow.".to_string())?;
            let uv_float_count = vertex_count
                .checked_mul(2)
                .ok_or_else(|| "pack_optimize vertex_count * 2 overflow.".to_string())?;
            let positions = body.read_f32_vec(position_float_count)?;
            let normals = if has_normals {
                Some(body.read_f32_vec(position_float_count)?)
            } else {
                None
            };
            let uvs = if has_uvs {
                Some(body.read_f32_vec(uv_float_count)?)
            } else {
                None
            };
            let indices = body.read_u32_vec(index_count)?;
            let outcome = pack_optimize(
                vertex_count,
                &positions,
                normals.as_deref(),
                uvs.as_deref(),
                &indices,
                op_flags,
                filter,
                quant_bits,
            )?;
            let out_vertex_count = outcome.positions.len() / 3;
            let mut out_payload = Vec::new();
            write_u32(&mut out_payload, out_vertex_count as u32);
            write_u32(&mut out_payload, outcome.indices.len() as u32);
            write_u32(&mut out_payload, vertex_count as u32);
            out_payload.push(u8::from(outcome.normals.is_some()));
            out_payload.push(u8::from(outcome.uvs.is_some()));
            for value in outcome.positions {
                write_f32(&mut out_payload, value);
            }
            if let Some(out_normals) = outcome.normals {
                for value in out_normals {
                    write_f32(&mut out_payload, value);
                }
            }
            if let Some(out_uvs) = outcome.uvs {
                for value in out_uvs {
                    write_f32(&mut out_payload, value);
                }
            }
            for value in outcome.indices {
                write_u32(&mut out_payload, value);
            }
            for mapped in outcome.vertex_remap {
                write_u32(&mut out_payload, mapped);
            }
            write_f32(&mut out_payload, outcome.pre_acmr);
            write_f32(&mut out_payload, outcome.post_acmr);
            write_u32(&mut out_payload, outcome.blocks.len() as u32);
            for block in outcome.blocks {
                out_payload.push(block.kind);
                out_payload.push(block.mode);
                out_payload.push(block.filter);
                write_u32(&mut out_payload, block.count);
                write_u32(&mut out_payload, block.byte_stride);
                write_u32(&mut out_payload, block.encoded_bytes.len() as u32);
                out_payload.extend_from_slice(&block.encoded_bytes);
            }
            Ok(encode_ok(&out_payload))
        }
        OP_BAKE_MAPS_CHUNK => {
            let job_key = body.read_u64()?;
            let has_mesh = body.read_u8()? != 0;
            let (mesh, high_mesh) = if has_mesh {
                let primary = read_mesh_data(&mut body)?;
                let has_high = body.read_u8()? != 0;
                let high = if has_high { Some(read_mesh_data(&mut body)?) } else { None };
                (Some(primary), high)
            } else {
                (None, None)
            };
            let map_kind = BakeMapKind::from_byte(body.read_u8()?)?;
            let resolution = body.read_u32()?;
            if resolution == 0 || resolution > 4096 {
                return Err(format!("bake_maps_chunk: resolution {resolution} must be in 1..=4096."));
            }
            let max_texels = (resolution as usize)
                .checked_mul(resolution as usize)
                .ok_or_else(|| "bake_maps_chunk resolution overflow.".to_string())?;
            let texel_start = body.read_u32()?;
            let texel_count = body.read_u32()?;
            let texel_count_usize = texel_count as usize;
            if texel_count_usize > max_texels {
                return Err(format!(
                    "bake_maps_chunk: texelCount {texel_count} exceeds resolution^2 ({max_texels})."
                ));
            }
            if (texel_start as usize).checked_add(texel_count_usize).is_none() {
                return Err("bake_maps_chunk texelStart + texelCount overflow.".to_string());
            }
            let rays = body.read_u32()?;
            let distance = body.read_f32()?;
            let radius = body.read_f32()?;
            let gain = body.read_f32()?;
            let seed = body.read_u32()?;
            let sign = body.read_i8()?;
            let has_texel_data = body.read_u8()? != 0;
            let (texel_triangles, texel_points) = if has_texel_data {
                let point_float_count = texel_count_usize
                    .checked_mul(3)
                    .ok_or_else(|| "bake_maps_chunk texelCount * 3 overflow.".to_string())?;
                let triangles = body.read_i32_vec(texel_count_usize)?;
                let points = body.read_f32_vec(point_float_count)?;
                (Some(triangles), Some(points))
            } else {
                (None, None)
            };
            let outcome = bake_maps_chunk(&BakeMapsChunkInput {
                job_key,
                has_mesh,
                mesh,
                high_mesh,
                map_kind,
                resolution,
                texel_start,
                texel_count,
                rays,
                distance,
                radius,
                gain,
                seed,
                sign,
                texel_triangles,
                texel_points,
            })?;
            let mut out_payload = Vec::new();
            match outcome {
                BakeMapsChunkOutput::Scalars(values) => {
                    out_payload.push(0);
                    write_u32(&mut out_payload, values.len() as u32);
                    for value in values {
                        write_f32(&mut out_payload, value);
                    }
                }
                BakeMapsChunkOutput::NormalRgba(rgba) => {
                    out_payload.push(1);
                    write_u32(&mut out_payload, rgba.len() as u32);
                    out_payload.extend_from_slice(&rgba);
                }
            }
            Ok(encode_ok(&out_payload))
        }
        other => Err(format!("Unknown CMSH0001 operation code {other}.")),
    }
}
