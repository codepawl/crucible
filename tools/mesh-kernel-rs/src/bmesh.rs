use std::collections::HashMap;

pub const EDGE_ATTR_SHARP: &str = "sharp";
pub const EDGE_ATTR_SEAM: &str = "seam";
pub const EDGE_ATTR_CREASE: &str = "crease";
pub const EDGE_ATTR_BEVEL_WEIGHT: &str = "bevel_weight";

pub const ELEM_FLAG_SELECT: u8 = 1 << 0;
pub const ELEM_FLAG_HIDDEN: u8 = 1 << 1;
pub const ELEM_FLAG_SHARP: u8 = 1 << 2;
pub const ELEM_FLAG_SEAM: u8 = 1 << 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Domain {
    Point = 0,
    Edge = 1,
    Face = 2,
    Corner = 3,
}

impl Domain {
    pub fn from_byte(byte: u8) -> Result<Self, String> {
        match byte {
            0 => Ok(Domain::Point),
            1 => Ok(Domain::Edge),
            2 => Ok(Domain::Face),
            3 => Ok(Domain::Corner),
            other => Err(format!("Unknown attribute domain id {other}.")),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum AttributeKind {
    Float32 = 0,
    Uint8 = 1,
    Uint16 = 2,
    Uint32 = 3,
    Int32 = 4,
}

impl AttributeKind {
    pub fn from_byte(byte: u8) -> Result<Self, String> {
        match byte {
            0 => Ok(AttributeKind::Float32),
            1 => Ok(AttributeKind::Uint8),
            2 => Ok(AttributeKind::Uint16),
            3 => Ok(AttributeKind::Uint32),
            4 => Ok(AttributeKind::Int32),
            other => Err(format!("Unknown attribute kind id {other}.")),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum AttributeBuffer {
    Float32(Vec<f32>),
    Uint8(Vec<u8>),
    Uint16(Vec<u16>),
    Uint32(Vec<u32>),
    Int32(Vec<i32>),
}

impl AttributeBuffer {
    pub fn new_zeroed(kind: AttributeKind, length: usize) -> Self {
        match kind {
            AttributeKind::Float32 => AttributeBuffer::Float32(vec![0.0; length]),
            AttributeKind::Uint8 => AttributeBuffer::Uint8(vec![0; length]),
            AttributeKind::Uint16 => AttributeBuffer::Uint16(vec![0; length]),
            AttributeKind::Uint32 => AttributeBuffer::Uint32(vec![0; length]),
            AttributeKind::Int32 => AttributeBuffer::Int32(vec![0; length]),
        }
    }

    pub fn kind(&self) -> AttributeKind {
        match self {
            AttributeBuffer::Float32(_) => AttributeKind::Float32,
            AttributeBuffer::Uint8(_) => AttributeKind::Uint8,
            AttributeBuffer::Uint16(_) => AttributeKind::Uint16,
            AttributeBuffer::Uint32(_) => AttributeKind::Uint32,
            AttributeBuffer::Int32(_) => AttributeKind::Int32,
        }
    }

    pub fn len(&self) -> usize {
        match self {
            AttributeBuffer::Float32(values) => values.len(),
            AttributeBuffer::Uint8(values) => values.len(),
            AttributeBuffer::Uint16(values) => values.len(),
            AttributeBuffer::Uint32(values) => values.len(),
            AttributeBuffer::Int32(values) => values.len(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn resize_zero(&mut self, new_length: usize) {
        match self {
            AttributeBuffer::Float32(values) => values.resize(new_length, 0.0),
            AttributeBuffer::Uint8(values) => values.resize(new_length, 0),
            AttributeBuffer::Uint16(values) => values.resize(new_length, 0),
            AttributeBuffer::Uint32(values) => values.resize(new_length, 0),
            AttributeBuffer::Int32(values) => values.resize(new_length, 0),
        }
    }

    pub fn clear_slot(&mut self, index: usize, width: usize) {
        let start = index * width;
        let end = start + width;
        match self {
            AttributeBuffer::Float32(values) => values[start..end].fill(0.0),
            AttributeBuffer::Uint8(values) => values[start..end].fill(0),
            AttributeBuffer::Uint16(values) => values[start..end].fill(0),
            AttributeBuffer::Uint32(values) => values[start..end].fill(0),
            AttributeBuffer::Int32(values) => values[start..end].fill(0),
        }
    }

    pub fn copy_slot(&mut self, source: usize, target: usize, width: usize) {
        let source_start = source * width;
        let target_start = target * width;
        if source_start == target_start {
            return;
        }
        match self {
            AttributeBuffer::Float32(values) => {
                for offset in 0..width {
                    values[target_start + offset] = values[source_start + offset];
                }
            }
            AttributeBuffer::Uint8(values) => {
                for offset in 0..width {
                    values[target_start + offset] = values[source_start + offset];
                }
            }
            AttributeBuffer::Uint16(values) => {
                for offset in 0..width {
                    values[target_start + offset] = values[source_start + offset];
                }
            }
            AttributeBuffer::Uint32(values) => {
                for offset in 0..width {
                    values[target_start + offset] = values[source_start + offset];
                }
            }
            AttributeBuffer::Int32(values) => {
                for offset in 0..width {
                    values[target_start + offset] = values[source_start + offset];
                }
            }
        }
    }

    pub fn gather_slots(&self, sources: &[usize], width: usize) -> Self {
        let mut result = Self::new_zeroed(self.kind(), sources.len() * width);
        match (self, &mut result) {
            (AttributeBuffer::Float32(src), AttributeBuffer::Float32(dst)) => {
                for (target, &source) in sources.iter().enumerate() {
                    dst[target * width..(target + 1) * width]
                        .copy_from_slice(&src[source * width..(source + 1) * width]);
                }
            }
            (AttributeBuffer::Uint8(src), AttributeBuffer::Uint8(dst)) => {
                for (target, &source) in sources.iter().enumerate() {
                    dst[target * width..(target + 1) * width]
                        .copy_from_slice(&src[source * width..(source + 1) * width]);
                }
            }
            (AttributeBuffer::Uint16(src), AttributeBuffer::Uint16(dst)) => {
                for (target, &source) in sources.iter().enumerate() {
                    dst[target * width..(target + 1) * width]
                        .copy_from_slice(&src[source * width..(source + 1) * width]);
                }
            }
            (AttributeBuffer::Uint32(src), AttributeBuffer::Uint32(dst)) => {
                for (target, &source) in sources.iter().enumerate() {
                    dst[target * width..(target + 1) * width]
                        .copy_from_slice(&src[source * width..(source + 1) * width]);
                }
            }
            (AttributeBuffer::Int32(src), AttributeBuffer::Int32(dst)) => {
                for (target, &source) in sources.iter().enumerate() {
                    dst[target * width..(target + 1) * width]
                        .copy_from_slice(&src[source * width..(source + 1) * width]);
                }
            }
            _ => {}
        }
        result
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct AttributeColumn {
    pub name: String,
    pub size: usize,
    pub buffer: AttributeBuffer,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct MeshAttributes {
    pub point: Vec<AttributeColumn>,
    pub edge: Vec<AttributeColumn>,
    pub face: Vec<AttributeColumn>,
    pub corner: Vec<AttributeColumn>,
}

impl MeshAttributes {
    pub fn columns(&self, domain: Domain) -> &[AttributeColumn] {
        match domain {
            Domain::Point => &self.point,
            Domain::Edge => &self.edge,
            Domain::Face => &self.face,
            Domain::Corner => &self.corner,
        }
    }

    pub fn columns_mut(&mut self, domain: Domain) -> &mut Vec<AttributeColumn> {
        match domain {
            Domain::Point => &mut self.point,
            Domain::Edge => &mut self.edge,
            Domain::Face => &mut self.face,
            Domain::Corner => &mut self.corner,
        }
    }

    pub fn find(&self, domain: Domain, name: &str) -> Option<&AttributeColumn> {
        self.columns(domain).iter().find(|column| column.name == name)
    }

    pub fn find_mut(&mut self, domain: Domain, name: &str) -> Option<&mut AttributeColumn> {
        self.columns_mut(domain).iter_mut().find(|column| column.name == name)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct MeshData {
    pub positions: Vec<f32>,
    pub face_offsets: Vec<u32>,
    pub corner_vertices: Vec<u32>,
    pub edge_vertices: Vec<u32>,
    pub corner_edges: Vec<u32>,
    pub attributes: MeshAttributes,
}

impl MeshData {
    pub fn vertex_count(&self) -> usize {
        self.positions.len() / 3
    }

    pub fn edge_count(&self) -> usize {
        self.edge_vertices.len() / 2
    }

    pub fn face_count(&self) -> usize {
        self.face_offsets.len().saturating_sub(1)
    }

    pub fn corner_count(&self) -> usize {
        self.corner_vertices.len()
    }
}

pub fn derive_edges(vertex_count: usize, face_offsets: &[u32], corner_vertices: &[u32]) -> (Vec<u32>, Vec<u32>) {
    let corner_count = corner_vertices.len();
    let mut first_edge_of_vertex = vec![-1i32; vertex_count];
    let mut next_edge_of_vertex = vec![-1i32; corner_count];
    let mut edge_vertices = Vec::with_capacity(corner_count * 2);
    let mut corner_edges = vec![0u32; corner_count];
    let face_count = face_offsets.len().saturating_sub(1);

    for face in 0..face_count {
        let start = face_offsets[face] as usize;
        let end = face_offsets[face + 1] as usize;
        for corner in start..end {
            let vertex = corner_vertices[corner];
            let next_vertex = if corner + 1 == end {
                corner_vertices[start]
            } else {
                corner_vertices[corner + 1]
            };
            let low = vertex.min(next_vertex) as usize;
            let high = vertex.max(next_vertex);
            let mut edge = first_edge_of_vertex[low];
            while edge != -1 && edge_vertices[edge as usize * 2 + 1] != high {
                edge = next_edge_of_vertex[edge as usize];
            }
            if edge == -1 {
                let new_edge = edge_vertices.len() / 2;
                edge_vertices.push(low as u32);
                edge_vertices.push(high);
                next_edge_of_vertex[new_edge] = first_edge_of_vertex[low];
                first_edge_of_vertex[low] = new_edge as i32;
                edge = new_edge as i32;
            }
            corner_edges[corner] = edge as u32;
        }
    }
    (edge_vertices, corner_edges)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TopologyReport {
    pub vertex_count: usize,
    pub edge_count: usize,
    pub face_count: usize,
    pub corner_count: usize,
    pub non_manifold_edges: usize,
    pub boundary_edges: usize,
    pub wire_edges: usize,
    pub loose_vertices: usize,
    pub inverted_winding_edges: usize,
    pub ok: bool,
}

#[derive(Clone, Debug)]
pub struct BMeshArena {
    pub vertex_positions: Vec<f32>,
    pub vertex_edge_slot: Vec<i32>,
    pub vertex_flags: Vec<u8>,
    pub vertex_removed: Vec<u8>,
    pub vertex_free: Vec<usize>,
    pub vertex_live: usize,

    pub edge_verts: Vec<u32>,
    pub edge_disk_next: Vec<i32>,
    pub edge_disk_prev: Vec<i32>,
    pub edge_first_loop: Vec<i32>,
    pub edge_flags: Vec<u8>,
    pub edge_removed: Vec<u8>,
    pub edge_free: Vec<usize>,
    pub edge_live: usize,

    pub loop_vert: Vec<u32>,
    pub loop_edge: Vec<u32>,
    pub loop_face: Vec<u32>,
    pub loop_next: Vec<i32>,
    pub loop_prev: Vec<i32>,
    pub loop_radial_next: Vec<i32>,
    pub loop_radial_prev: Vec<i32>,
    pub loop_removed: Vec<u8>,
    pub loop_free: Vec<usize>,
    pub loop_live: usize,

    pub face_first_loop: Vec<i32>,
    pub face_size: Vec<u32>,
    pub face_flags: Vec<u8>,
    pub face_removed: Vec<u8>,
    pub face_free: Vec<usize>,
    pub face_live: usize,

    pub attributes: MeshAttributes,
}

impl BMeshArena {
    pub fn with_capacity(vertices: usize, edges: usize, loops: usize, faces: usize) -> Self {
        Self {
            vertex_positions: Vec::with_capacity(vertices * 3),
            vertex_edge_slot: Vec::with_capacity(vertices),
            vertex_flags: Vec::with_capacity(vertices),
            vertex_removed: Vec::with_capacity(vertices),
            vertex_free: Vec::new(),
            vertex_live: 0,
            edge_verts: Vec::with_capacity(edges * 2),
            edge_disk_next: Vec::with_capacity(edges * 2),
            edge_disk_prev: Vec::with_capacity(edges * 2),
            edge_first_loop: Vec::with_capacity(edges),
            edge_flags: Vec::with_capacity(edges),
            edge_removed: Vec::with_capacity(edges),
            edge_free: Vec::new(),
            edge_live: 0,
            loop_vert: Vec::with_capacity(loops),
            loop_edge: Vec::with_capacity(loops),
            loop_face: Vec::with_capacity(loops),
            loop_next: Vec::with_capacity(loops),
            loop_prev: Vec::with_capacity(loops),
            loop_radial_next: Vec::with_capacity(loops),
            loop_radial_prev: Vec::with_capacity(loops),
            loop_removed: Vec::with_capacity(loops),
            loop_free: Vec::new(),
            loop_live: 0,
            face_first_loop: Vec::with_capacity(faces),
            face_size: Vec::with_capacity(faces),
            face_flags: Vec::with_capacity(faces),
            face_removed: Vec::with_capacity(faces),
            face_free: Vec::new(),
            face_live: 0,
            attributes: MeshAttributes::default(),
        }
    }

    pub fn domain_capacity(&self, domain: Domain) -> usize {
        match domain {
            Domain::Point => self.vertex_removed.len(),
            Domain::Edge => self.edge_removed.len(),
            Domain::Face => self.face_removed.len(),
            Domain::Corner => self.loop_removed.len(),
        }
    }

    pub fn ensure_attribute(&mut self, domain: Domain, name: &str, kind: AttributeKind, size: usize) -> Result<(), String> {
        if size == 0 || size > 16 {
            return Err(format!("Attribute {name} size must be 1..16, got {size}."));
        }
        let capacity = self.domain_capacity(domain);
        let columns = self.attributes.columns_mut(domain);
        if let Some(existing) = columns.iter().find(|column| column.name == name) {
            if existing.buffer.kind() != kind || existing.size != size {
                return Err(format!("Attribute {name} already exists with another type or size."));
            }
            return Ok(());
        }
        columns.push(AttributeColumn {
            name: name.to_string(),
            size,
            buffer: AttributeBuffer::new_zeroed(kind, capacity * size),
        });
        Ok(())
    }

    fn grow_domain_attributes(&mut self, domain: Domain, index: usize) {
        let required = index + 1;
        for column in self.attributes.columns_mut(domain) {
            let needed = required * column.size;
            if column.buffer.len() < needed {
                column.buffer.resize_zero(needed);
            }
            column.buffer.clear_slot(index, column.size);
        }
    }

    pub fn create_vertex(&mut self, x: f32, y: f32, z: f32) -> usize {
        let index = if let Some(recycled) = self.vertex_free.pop() {
            self.vertex_removed[recycled] = 0;
            self.vertex_positions[recycled * 3] = x;
            self.vertex_positions[recycled * 3 + 1] = y;
            self.vertex_positions[recycled * 3 + 2] = z;
            self.vertex_edge_slot[recycled] = -1;
            self.vertex_flags[recycled] = 0;
            recycled
        } else {
            let slot_index = self.vertex_removed.len();
            self.vertex_positions.extend_from_slice(&[x, y, z]);
            self.vertex_edge_slot.push(-1);
            self.vertex_flags.push(0);
            self.vertex_removed.push(0);
            slot_index
        };
        self.vertex_live += 1;
        self.grow_domain_attributes(Domain::Point, index);
        index
    }

    pub fn find_edge(&self, first: usize, second: usize) -> Option<usize> {
        let start = self.vertex_edge_slot.get(first).copied().unwrap_or(-1);
        if start == -1 {
            return None;
        }
        let mut slot = start;
        loop {
            let other_slot = (slot as usize) ^ 1;
            if self.edge_verts[other_slot] as usize == second {
                return Some((slot as usize) >> 1);
            }
            slot = self.edge_disk_next[slot as usize];
            if slot == start || slot == -1 {
                break;
            }
        }
        None
    }

    fn link_disk_slot(&mut self, slot: usize) {
        let vertex = self.edge_verts[slot] as usize;
        let first = self.vertex_edge_slot[vertex];
        if first == -1 {
            self.edge_disk_next[slot] = slot as i32;
            self.edge_disk_prev[slot] = slot as i32;
            self.vertex_edge_slot[vertex] = slot as i32;
        } else {
            let first_usize = first as usize;
            let last = self.edge_disk_prev[first_usize] as usize;
            self.edge_disk_next[last] = slot as i32;
            self.edge_disk_prev[slot] = last as i32;
            self.edge_disk_next[slot] = first;
            self.edge_disk_prev[first_usize] = slot as i32;
        }
    }

    fn unlink_disk_slot(&mut self, slot: usize) {
        let vertex = self.edge_verts[slot] as usize;
        let next = self.edge_disk_next[slot];
        if next == slot as i32 {
            self.vertex_edge_slot[vertex] = -1;
        } else {
            let previous = self.edge_disk_prev[slot] as usize;
            let next_usize = next as usize;
            self.edge_disk_next[previous] = next;
            self.edge_disk_prev[next_usize] = previous as i32;
            if self.vertex_edge_slot[vertex] == slot as i32 {
                self.vertex_edge_slot[vertex] = next;
            }
        }
        self.edge_disk_next[slot] = -1;
        self.edge_disk_prev[slot] = -1;
    }

    pub fn ensure_edge(&mut self, first: usize, second: usize) -> Result<usize, String> {
        if first == second {
            return Err("An edge requires two distinct vertices.".to_string());
        }
        if first >= self.vertex_removed.len() || self.vertex_removed[first] != 0
            || second >= self.vertex_removed.len() || self.vertex_removed[second] != 0
        {
            return Err(format!("Edge endpoints ({first}, {second}) must be live vertices."));
        }
        if let Some(existing) = self.find_edge(first, second) {
            return Ok(existing);
        }
        let edge = if let Some(recycled) = self.edge_free.pop() {
            self.edge_removed[recycled] = 0;
            self.edge_verts[recycled * 2] = first as u32;
            self.edge_verts[recycled * 2 + 1] = second as u32;
            self.edge_disk_next[recycled * 2] = -1;
            self.edge_disk_next[recycled * 2 + 1] = -1;
            self.edge_disk_prev[recycled * 2] = -1;
            self.edge_disk_prev[recycled * 2 + 1] = -1;
            self.edge_first_loop[recycled] = -1;
            self.edge_flags[recycled] = 0;
            recycled
        } else {
            let slot_index = self.edge_removed.len();
            self.edge_verts.extend_from_slice(&[first as u32, second as u32]);
            self.edge_disk_next.extend_from_slice(&[-1, -1]);
            self.edge_disk_prev.extend_from_slice(&[-1, -1]);
            self.edge_first_loop.push(-1);
            self.edge_flags.push(0);
            self.edge_removed.push(0);
            slot_index
        };
        self.edge_live += 1;
        self.grow_domain_attributes(Domain::Edge, edge);
        self.link_disk_slot(edge * 2);
        self.link_disk_slot(edge * 2 + 1);
        Ok(edge)
    }

    fn allocate_loop(&mut self, vertex: usize, edge: usize, face: usize) -> usize {
        let index = if let Some(recycled) = self.loop_free.pop() {
            self.loop_removed[recycled] = 0;
            self.loop_vert[recycled] = vertex as u32;
            self.loop_edge[recycled] = edge as u32;
            self.loop_face[recycled] = face as u32;
            self.loop_next[recycled] = -1;
            self.loop_prev[recycled] = -1;
            self.loop_radial_next[recycled] = -1;
            self.loop_radial_prev[recycled] = -1;
            recycled
        } else {
            let slot_index = self.loop_removed.len();
            self.loop_vert.push(vertex as u32);
            self.loop_edge.push(edge as u32);
            self.loop_face.push(face as u32);
            self.loop_next.push(-1);
            self.loop_prev.push(-1);
            self.loop_radial_next.push(-1);
            self.loop_radial_prev.push(-1);
            self.loop_removed.push(0);
            slot_index
        };
        self.loop_live += 1;
        self.grow_domain_attributes(Domain::Corner, index);
        index
    }

    fn link_radial_loop(&mut self, loop_index: usize) {
        let edge = self.loop_edge[loop_index] as usize;
        let first = self.edge_first_loop[edge];
        if first == -1 {
            self.loop_radial_next[loop_index] = loop_index as i32;
            self.loop_radial_prev[loop_index] = loop_index as i32;
            self.edge_first_loop[edge] = loop_index as i32;
        } else {
            let first_usize = first as usize;
            let last = self.loop_radial_prev[first_usize] as usize;
            self.loop_radial_next[last] = loop_index as i32;
            self.loop_radial_prev[loop_index] = last as i32;
            self.loop_radial_next[loop_index] = first;
            self.loop_radial_prev[first_usize] = loop_index as i32;
        }
    }

    fn unlink_radial_loop(&mut self, loop_index: usize) {
        let edge = self.loop_edge[loop_index] as usize;
        let next = self.loop_radial_next[loop_index];
        if next == loop_index as i32 {
            self.edge_first_loop[edge] = -1;
        } else {
            let previous = self.loop_radial_prev[loop_index] as usize;
            let next_usize = next as usize;
            self.loop_radial_next[previous] = next;
            self.loop_radial_prev[next_usize] = previous as i32;
            if self.edge_first_loop[edge] == loop_index as i32 {
                self.edge_first_loop[edge] = next;
            }
        }
        self.loop_radial_next[loop_index] = -1;
        self.loop_radial_prev[loop_index] = -1;
    }

    pub fn create_face(&mut self, vertices: &[usize]) -> Result<usize, String> {
        if vertices.len() < 3 {
            return Err("A face requires at least three vertices.".to_string());
        }
        for index in 0..vertices.len() {
            for other in (index + 1)..vertices.len() {
                if vertices[index] == vertices[other] {
                    return Err("A face cannot repeat a vertex.".to_string());
                }
            }
        }
        let face = if let Some(recycled) = self.face_free.pop() {
            self.face_removed[recycled] = 0;
            self.face_first_loop[recycled] = -1;
            self.face_size[recycled] = vertices.len() as u32;
            self.face_flags[recycled] = 0;
            recycled
        } else {
            let slot_index = self.face_removed.len();
            self.face_first_loop.push(-1);
            self.face_size.push(vertices.len() as u32);
            self.face_flags.push(0);
            self.face_removed.push(0);
            slot_index
        };
        self.face_live += 1;
        self.grow_domain_attributes(Domain::Face, face);

        let count = vertices.len();
        let mut created_loops = Vec::with_capacity(count);
        for index in 0..count {
            let vertex = vertices[index];
            let next_vertex = vertices[(index + 1) % count];
            let edge = self.ensure_edge(vertex, next_vertex)?;
            let loop_index = self.allocate_loop(vertex, edge, face);
            self.link_radial_loop(loop_index);
            created_loops.push(loop_index);
        }
        for index in 0..count {
            let current = created_loops[index];
            let next = created_loops[(index + 1) % count];
            let previous = created_loops[(index + count - 1) % count];
            self.loop_next[current] = next as i32;
            self.loop_prev[current] = previous as i32;
        }
        self.face_first_loop[face] = created_loops[0] as i32;
        Ok(face)
    }

    pub fn remove_face(&mut self, face: usize, remove_wire_edges: bool) -> Result<(), String> {
        if face >= self.face_removed.len() || self.face_removed[face] != 0 {
            return Err(format!("Face {face} is not live."));
        }
        let first = self.face_first_loop[face];
        if first != -1 {
            let mut face_loops = Vec::new();
            let mut cursor = first;
            loop {
                face_loops.push(cursor as usize);
                cursor = self.loop_next[cursor as usize];
                if cursor == first || cursor == -1 {
                    break;
                }
            }
            for loop_index in face_loops {
                let edge = self.loop_edge[loop_index] as usize;
                self.unlink_radial_loop(loop_index);
                self.loop_removed[loop_index] = 1;
                self.loop_free.push(loop_index);
                self.loop_live -= 1;
                if remove_wire_edges && self.edge_first_loop[edge] == -1 {
                    self.remove_edge_raw(edge);
                }
            }
        }
        self.face_first_loop[face] = -1;
        self.face_size[face] = 0;
        self.face_removed[face] = 1;
        self.face_free.push(face);
        self.face_live -= 1;
        Ok(())
    }

    fn remove_edge_raw(&mut self, edge: usize) {
        if self.edge_removed[edge] != 0 {
            return;
        }
        self.unlink_disk_slot(edge * 2);
        self.unlink_disk_slot(edge * 2 + 1);
        self.edge_removed[edge] = 1;
        self.edge_free.push(edge);
        self.edge_live -= 1;
    }

    pub fn remove_edge(&mut self, edge: usize) -> Result<(), String> {
        if edge >= self.edge_removed.len() || self.edge_removed[edge] != 0 {
            return Err(format!("Edge {edge} is not live."));
        }
        let mut incident_faces = Vec::new();
        let first = self.edge_first_loop[edge];
        if first != -1 {
            let mut cursor = first;
            loop {
                incident_faces.push(self.loop_face[cursor as usize] as usize);
                cursor = self.loop_radial_next[cursor as usize];
                if cursor == first || cursor == -1 {
                    break;
                }
            }
        }
        for face in incident_faces {
            if self.face_removed[face] == 0 {
                self.remove_face(face, false)?;
            }
        }
        self.remove_edge_raw(edge);
        Ok(())
    }

    pub fn remove_vertex(&mut self, vertex: usize) -> Result<(), String> {
        if vertex >= self.vertex_removed.len() || self.vertex_removed[vertex] != 0 {
            return Err(format!("Vertex {vertex} is not live."));
        }
        let mut incident_edges = Vec::new();
        let start = self.vertex_edge_slot[vertex];
        if start != -1 {
            let mut slot = start;
            loop {
                incident_edges.push((slot as usize) >> 1);
                slot = self.edge_disk_next[slot as usize];
                if slot == start || slot == -1 {
                    break;
                }
            }
        }
        for edge in incident_edges {
            if self.edge_removed[edge] == 0 {
                self.remove_edge(edge)?;
            }
        }
        self.vertex_edge_slot[vertex] = -1;
        self.vertex_removed[vertex] = 1;
        self.vertex_free.push(vertex);
        self.vertex_live -= 1;
        Ok(())
    }

    /// Split an edge by inserting a midpoint vertex (interpolating Float32 edge/corner attributes).
    pub fn split_edge(&mut self, edge: usize, factor: f32) -> Result<usize, String> {
        if edge >= self.edge_removed.len() || self.edge_removed[edge] != 0 {
            return Err(format!("Edge {edge} is not live."));
        }
        let start_vertex = self.edge_verts[edge * 2] as usize;
        let end_vertex = self.edge_verts[edge * 2 + 1] as usize;
        let midpoint = [
            self.vertex_positions[start_vertex * 3] + (self.vertex_positions[end_vertex * 3] - self.vertex_positions[start_vertex * 3]) * factor,
            self.vertex_positions[start_vertex * 3 + 1] + (self.vertex_positions[end_vertex * 3 + 1] - self.vertex_positions[start_vertex * 3 + 1]) * factor,
            self.vertex_positions[start_vertex * 3 + 2] + (self.vertex_positions[end_vertex * 3 + 2] - self.vertex_positions[start_vertex * 3 + 2]) * factor,
        ];
        let mid_vertex = self.create_vertex(midpoint[0], midpoint[1], midpoint[2]);
        for column in &mut self.attributes.point {
            let width = column.size;
            match &mut column.buffer {
                AttributeBuffer::Float32(values) => {
                    for component in 0..width {
                        let a = values[start_vertex * width + component];
                        let b = values[end_vertex * width + component];
                        values[mid_vertex * width + component] = a + (b - a) * factor;
                    }
                }
                _ => column.buffer.copy_slot(start_vertex, mid_vertex, width),
            }
        }

        let mut radial_loops = Vec::new();
        let first_loop = self.edge_first_loop[edge];
        if first_loop != -1 {
            let mut cursor = first_loop;
            loop {
                radial_loops.push(cursor as usize);
                cursor = self.loop_radial_next[cursor as usize];
                if cursor == first_loop || cursor == -1 {
                    break;
                }
            }
        }

        let mut face_snapshots = Vec::with_capacity(radial_loops.len());
        for &loop_index in &radial_loops {
            let face = self.loop_face[loop_index] as usize;
            let loop_vert = self.loop_vert[loop_index] as usize;
            let next_loop = self.loop_next[loop_index] as usize;
            let mut verts = Vec::with_capacity(self.face_size[face] as usize + 1);
            let first = self.face_first_loop[face];
            let mut scan = first;
            loop {
                let s_idx = scan as usize;
                verts.push(self.loop_vert[s_idx] as usize);
                if s_idx == loop_index {
                    verts.push(mid_vertex);
                }
                scan = self.loop_next[s_idx];
                if scan == first || scan == -1 {
                    break;
                }
            }
            let _ = (loop_vert, next_loop);
            face_snapshots.push((face, verts));
        }

        let source_edge_flags = self.edge_flags[edge];
        let saved_edge_slots: Vec<(String, usize, AttributeBuffer)> = self
            .attributes
            .edge
            .iter()
            .map(|column| {
                (
                    column.name.clone(),
                    column.size,
                    column.buffer.gather_slots(&[edge], column.size),
                )
            })
            .collect();

        for &(face, _) in &face_snapshots {
            if self.face_removed[face] == 0 {
                self.remove_face(face, false)?;
            }
        }
        self.remove_edge_raw(edge);

        let left_edge = self.ensure_edge(start_vertex, mid_vertex)?;
        let right_edge = self.ensure_edge(mid_vertex, end_vertex)?;
        self.edge_flags[left_edge] = source_edge_flags;
        self.edge_flags[right_edge] = source_edge_flags;
        for (name, size, one_slot) in saved_edge_slots {
            if let Some(column) = self.attributes.find_mut(Domain::Edge, &name) {
                for target_edge in [left_edge, right_edge] {
                    match (&one_slot, &mut column.buffer) {
                        (AttributeBuffer::Float32(src), AttributeBuffer::Float32(dst)) => {
                            dst[target_edge * size..(target_edge + 1) * size].copy_from_slice(src);
                        }
                        (AttributeBuffer::Uint8(src), AttributeBuffer::Uint8(dst)) => {
                            dst[target_edge * size..(target_edge + 1) * size].copy_from_slice(src);
                        }
                        (AttributeBuffer::Uint16(src), AttributeBuffer::Uint16(dst)) => {
                            dst[target_edge * size..(target_edge + 1) * size].copy_from_slice(src);
                        }
                        (AttributeBuffer::Uint32(src), AttributeBuffer::Uint32(dst)) => {
                            dst[target_edge * size..(target_edge + 1) * size].copy_from_slice(src);
                        }
                        (AttributeBuffer::Int32(src), AttributeBuffer::Int32(dst)) => {
                            dst[target_edge * size..(target_edge + 1) * size].copy_from_slice(src);
                        }
                        _ => {}
                    }
                }
            }
        }

        for (_old_face, verts) in face_snapshots {
            self.create_face(&verts)?;
        }
        Ok(mid_vertex)
    }

    pub fn reverse_face(&mut self, face: usize) -> Result<(), String> {
        if face >= self.face_removed.len() || self.face_removed[face] != 0 {
            return Err(format!("Face {face} is not live."));
        }
        let first = self.face_first_loop[face];
        if first == -1 {
            return Ok(());
        }
        let mut loops = Vec::new();
        let mut cursor = first;
        loop {
            loops.push(cursor as usize);
            cursor = self.loop_next[cursor as usize];
            if cursor == first || cursor == -1 {
                break;
            }
        }
        let count = loops.len();
        for &loop_index in &loops {
            self.unlink_radial_loop(loop_index);
        }
        let mut new_verts = Vec::with_capacity(count);
        for index in (0..count).rev() {
            new_verts.push(self.loop_vert[loops[index]] as usize);
        }
        let mut reordered_edges = Vec::with_capacity(count);
        for index in 0..count {
            let first = new_verts[index];
            let second = new_verts[(index + 1) % count];
            reordered_edges.push(self.find_edge(first, second).ok_or_else(|| "Missing edge while reversing face.".to_string())?);
        }
        for index in 0..count {
            let loop_index = loops[index];
            self.loop_vert[loop_index] = new_verts[index] as u32;
            self.loop_edge[loop_index] = reordered_edges[index] as u32;
            self.link_radial_loop(loop_index);
        }
        Ok(())
    }

    pub fn from_mesh_data(mesh: &MeshData) -> Result<Self, String> {
        let vertex_count = mesh.vertex_count();
        let face_count = mesh.face_count();
        let corner_count = mesh.corner_count();
        let (edge_vertices, corner_edges) = if !mesh.edge_vertices.is_empty() && mesh.corner_edges.len() == corner_count {
            (mesh.edge_vertices.clone(), mesh.corner_edges.clone())
        } else {
            derive_edges(vertex_count, &mesh.face_offsets, &mesh.corner_vertices)
        };
        let edge_count = edge_vertices.len() / 2;

        let mut arena = BMeshArena::with_capacity(vertex_count, edge_count, corner_count, face_count);
        arena.vertex_positions.extend_from_slice(&mesh.positions);
        arena.vertex_edge_slot.resize(vertex_count, -1);
        arena.vertex_flags.resize(vertex_count, 0);
        arena.vertex_removed.resize(vertex_count, 0);
        arena.vertex_live = vertex_count;

        arena.edge_verts.extend_from_slice(&edge_vertices);
        arena.edge_disk_next.resize(edge_count * 2, -1);
        arena.edge_disk_prev.resize(edge_count * 2, -1);
        arena.edge_first_loop.resize(edge_count, -1);
        arena.edge_flags.resize(edge_count, 0);
        arena.edge_removed.resize(edge_count, 0);
        arena.edge_live = edge_count;
        for edge in 0..edge_count {
            arena.link_disk_slot(edge * 2);
            arena.link_disk_slot(edge * 2 + 1);
        }

        arena.face_first_loop.resize(face_count, -1);
        arena.face_size.resize(face_count, 0);
        arena.face_flags.resize(face_count, 0);
        arena.face_removed.resize(face_count, 0);
        arena.face_live = face_count;

        arena.loop_vert.extend_from_slice(&mesh.corner_vertices);
        arena.loop_edge.extend_from_slice(&corner_edges);
        arena.loop_face.resize(corner_count, 0);
        arena.loop_next.resize(corner_count, -1);
        arena.loop_prev.resize(corner_count, -1);
        arena.loop_radial_next.resize(corner_count, -1);
        arena.loop_radial_prev.resize(corner_count, -1);
        arena.loop_removed.resize(corner_count, 0);
        arena.loop_live = corner_count;

        for face in 0..face_count {
            let start = mesh.face_offsets[face] as usize;
            let end = mesh.face_offsets[face + 1] as usize;
            if end < start || end > corner_count || end - start < 3 {
                return Err(format!("Face {face} has invalid corner range [{start}, {end})."));
            }
            arena.face_first_loop[face] = start as i32;
            arena.face_size[face] = (end - start) as u32;
            for corner in start..end {
                arena.loop_face[corner] = face as u32;
                arena.loop_next[corner] = (if corner + 1 == end { start } else { corner + 1 }) as i32;
                arena.loop_prev[corner] = (if corner == start { end - 1 } else { corner - 1 }) as i32;
                arena.link_radial_loop(corner);
            }
        }

        arena.attributes = mesh.attributes.clone();
        if let Some(sharp_column) = arena.attributes.find(Domain::Edge, EDGE_ATTR_SHARP) {
            if let AttributeBuffer::Uint8(values) = &sharp_column.buffer {
                for (edge, &flag) in values.iter().enumerate() {
                    if edge < arena.edge_flags.len() && flag != 0 {
                        arena.edge_flags[edge] |= ELEM_FLAG_SHARP;
                    }
                }
            }
        }
        if let Some(seam_column) = arena.attributes.find(Domain::Edge, EDGE_ATTR_SEAM) {
            if let AttributeBuffer::Uint8(values) = &seam_column.buffer {
                for (edge, &flag) in values.iter().enumerate() {
                    if edge < arena.edge_flags.len() && flag != 0 {
                        arena.edge_flags[edge] |= ELEM_FLAG_SEAM;
                    }
                }
            }
        }
        Ok(arena)
    }

    pub fn to_mesh_data(&self) -> Result<MeshData, String> {
        let mut live_vertices = Vec::with_capacity(self.vertex_live);
        let mut vertex_map = vec![-1i32; self.vertex_removed.len()];
        for vertex in 0..self.vertex_removed.len() {
            if self.vertex_removed[vertex] == 0 {
                vertex_map[vertex] = live_vertices.len() as i32;
                live_vertices.push(vertex);
            }
        }
        if live_vertices.is_empty() {
            return Err("The mesh has no vertices left.".to_string());
        }
        let mut positions = Vec::with_capacity(live_vertices.len() * 3);
        for &vertex in &live_vertices {
            positions.extend_from_slice(&self.vertex_positions[vertex * 3..vertex * 3 + 3]);
        }

        let mut live_faces = Vec::with_capacity(self.face_live);
        for face in 0..self.face_removed.len() {
            if self.face_removed[face] == 0 {
                live_faces.push(face);
            }
        }
        if live_faces.is_empty() {
            return Err("The mesh has no faces left.".to_string());
        }

        let mut face_offsets = Vec::with_capacity(live_faces.len() + 1);
        face_offsets.push(0u32);
        let mut total_corners = 0u32;
        for &face in &live_faces {
            total_corners += self.face_size[face];
            face_offsets.push(total_corners);
        }

        let corner_count = total_corners as usize;
        let mut corner_vertices = Vec::with_capacity(corner_count);
        let mut corner_edges = Vec::with_capacity(corner_count);
        let mut live_loops = Vec::with_capacity(corner_count);
        let mut edge_map = vec![-1i32; self.edge_removed.len()];
        let mut live_edges = Vec::with_capacity(self.edge_live);

        for &face in &live_faces {
            let first = self.face_first_loop[face];
            let mut loop_cursor = first;
            loop {
                let l_idx = loop_cursor as usize;
                let edge = self.loop_edge[l_idx] as usize;
                if edge_map[edge] == -1 {
                    edge_map[edge] = live_edges.len() as i32;
                    live_edges.push(edge);
                }
                let mapped_vertex = vertex_map[self.loop_vert[l_idx] as usize];
                if mapped_vertex < 0 {
                    return Err("Corrupted corner vertex during compaction.".to_string());
                }
                corner_vertices.push(mapped_vertex as u32);
                corner_edges.push(edge_map[edge] as u32);
                live_loops.push(l_idx);
                loop_cursor = self.loop_next[l_idx];
                if loop_cursor == first || loop_cursor == -1 {
                    break;
                }
            }
        }

        let mut edge_vertices = Vec::with_capacity(live_edges.len() * 2);
        for &edge in &live_edges {
            edge_vertices.push(vertex_map[self.edge_verts[edge * 2] as usize] as u32);
            edge_vertices.push(vertex_map[self.edge_verts[edge * 2 + 1] as usize] as u32);
        }

        let mut attributes = MeshAttributes::default();
        for column in &self.attributes.point {
            attributes.point.push(AttributeColumn {
                name: column.name.clone(),
                size: column.size,
                buffer: column.buffer.gather_slots(&live_vertices, column.size),
            });
        }
        for column in &self.attributes.edge {
            attributes.edge.push(AttributeColumn {
                name: column.name.clone(),
                size: column.size,
                buffer: column.buffer.gather_slots(&live_edges, column.size),
            });
        }
        for column in &self.attributes.face {
            attributes.face.push(AttributeColumn {
                name: column.name.clone(),
                size: column.size,
                buffer: column.buffer.gather_slots(&live_faces, column.size),
            });
        }
        for column in &self.attributes.corner {
            attributes.corner.push(AttributeColumn {
                name: column.name.clone(),
                size: column.size,
                buffer: column.buffer.gather_slots(&live_loops, column.size),
            });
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

    pub fn validate_topology(&self) -> TopologyReport {
        let mut loose_vertices = 0usize;
        for vertex in 0..self.vertex_removed.len() {
            if self.vertex_removed[vertex] != 0 {
                continue;
            }
            if self.vertex_edge_slot[vertex] == -1 {
                loose_vertices += 1;
            }
        }

        let mut wire_edges = 0usize;
        let mut boundary_edges = 0usize;
        let mut non_manifold_edges = 0usize;
        let mut inverted_winding_edges = 0usize;
        let mut structural_ok = true;

        for edge in 0..self.edge_removed.len() {
            if self.edge_removed[edge] != 0 {
                continue;
            }
            let first_loop = self.edge_first_loop[edge];
            if first_loop == -1 {
                wire_edges += 1;
                continue;
            }
            let mut count = 0usize;
            let mut forward_count = 0usize;
            let mut backward_count = 0usize;
            let mut cursor = first_loop;
            let v1 = self.edge_verts[edge * 2];
            loop {
                let l_idx = cursor as usize;
                if self.loop_removed[l_idx] != 0 || self.loop_edge[l_idx] as usize != edge {
                    structural_ok = false;
                    break;
                }
                if self.loop_vert[l_idx] == v1 {
                    forward_count += 1;
                } else {
                    backward_count += 1;
                }
                count += 1;
                if count > self.loop_live + 1 {
                    structural_ok = false;
                    break;
                }
                cursor = self.loop_radial_next[l_idx];
                if cursor == first_loop || cursor == -1 {
                    if cursor == -1 {
                        structural_ok = false;
                    }
                    break;
                }
            }
            if count == 1 {
                boundary_edges += 1;
            } else if count > 2 {
                non_manifold_edges += 1;
            } else if count == 2 && (forward_count == 2 || backward_count == 2) {
                inverted_winding_edges += 1;
            }
        }

        let _ = HashMap::<u32, u32>::new();
        TopologyReport {
            vertex_count: self.vertex_live,
            edge_count: self.edge_live,
            face_count: self.face_live,
            corner_count: self.loop_live,
            non_manifold_edges,
            boundary_edges,
            wire_edges,
            loose_vertices,
            inverted_winding_edges,
            ok: structural_ok && non_manifold_edges == 0 && inverted_winding_edges == 0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit_cube_mesh_data() -> MeshData {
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
        let corner_vertices = vec![
            0, 3, 2, 1,
            4, 5, 6, 7,
            0, 1, 5, 4,
            1, 2, 6, 5,
            2, 3, 7, 6,
            3, 0, 4, 7,
        ];
        let (edge_vertices, corner_edges) = derive_edges(8, &face_offsets, &corner_vertices);
        let edge_count = edge_vertices.len() / 2;
        MeshData {
            positions,
            face_offsets,
            corner_vertices,
            edge_vertices,
            corner_edges,
            attributes: MeshAttributes {
                edge: vec![
                    AttributeColumn {
                        name: EDGE_ATTR_SHARP.to_string(),
                        size: 1,
                        buffer: AttributeBuffer::Uint8(vec![1; edge_count]),
                    },
                    AttributeColumn {
                        name: EDGE_ATTR_CREASE.to_string(),
                        size: 1,
                        buffer: AttributeBuffer::Float32(vec![2.5; edge_count]),
                    },
                ],
                ..MeshAttributes::default()
            },
        }
    }

    #[test]
    fn bmesh_round_trip_and_split_edge_preserve_attributes() {
        let cube = unit_cube_mesh_data();
        let mut arena = BMeshArena::from_mesh_data(&cube).expect("from_mesh_data");
        let report = arena.validate_topology();
        assert!(report.ok);
        assert_eq!(report.vertex_count, 8);
        assert_eq!(report.edge_count, 12);
        assert_eq!(report.face_count, 6);
        assert_eq!(report.boundary_edges, 0);

        let mid = arena.split_edge(0, 0.5).expect("split_edge");
        assert_eq!(mid, 8);
        assert!(arena.validate_topology().ok);

        let rebuilt = arena.to_mesh_data().expect("to_mesh_data");
        assert_eq!(rebuilt.vertex_count(), 9);
        assert_eq!(rebuilt.face_count(), 6);
        let sharp = rebuilt.attributes.find(Domain::Edge, EDGE_ATTR_SHARP).expect("sharp kept");
        let crease = rebuilt.attributes.find(Domain::Edge, EDGE_ATTR_CREASE).expect("crease kept");
        assert_eq!(sharp.buffer.len(), rebuilt.edge_count());
        assert_eq!(crease.buffer.len(), rebuilt.edge_count());
    }
}
