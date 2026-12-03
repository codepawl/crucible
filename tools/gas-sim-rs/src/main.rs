#![forbid(unsafe_code)]

use std::io::{self, BufWriter, Read, Write};
use std::process;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::thread;
use std::time::Instant;

const HEADER_MAGIC: &[u8; 8] = b"CGAS0001";
const HEADER_BYTES: usize = 240;
const MINIMUM_AXIS: usize = 8;
const MAXIMUM_AXIS: usize = 96;
const MAXIMUM_FRAMES: usize = 240;
const MAXIMUM_TEMPERATURE: f64 = 5000.0;
const GAS_SIM_TEMPERATURE_UNIT: f64 = 1000.0;
const PARALLEL_CELL_THRESHOLD: usize = 16_384;
const MAXIMUM_WORKERS: usize = 12;

struct SimulationOptions {
    nx: usize,
    ny: usize,
    nz: usize,
    frames: usize,
    substeps: usize,
    seed: u32,
    pressure_iterations: usize,
    use_maccormack: bool,
    velocity: bool,
    fps: f64,
    max_seconds: f64,
    cell_size: f64,
    vorticity: f64,
    temperature_lift: f64,
    density_weight: f64,
    ambient_temperature: f64,
    cooling: f64,
    dissipation: f64,
    flame_decay: f64,
    burn_rate: f64,
    ignition_temperature: f64,
    heat_release: f64,
    smoke_yield: f64,
    burst_radius: f64,
    burst_fuel: f64,
    burst_smoke: f64,
    burst_temperature: f64,
    burst_speed: f64,
    burst_seconds: f64,
    turbulence: f64,
    detail: f64,
    burst_position: [f64; 3],
}

fn read_u32_le(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ])
}

fn read_f64_le(bytes: &[u8], offset: usize) -> f64 {
    f64::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
        bytes[offset + 4],
        bytes[offset + 5],
        bytes[offset + 6],
        bytes[offset + 7],
    ])
}

fn parse_header(header: &[u8]) -> Result<SimulationOptions, String> {
    if header.len() != HEADER_BYTES {
        return Err(format!(
            "Expected {HEADER_BYTES} header bytes, got {}.",
            header.len()
        ));
    }
    if &header[0..8] != HEADER_MAGIC {
        return Err("Invalid gas-sim header magic.".to_string());
    }

    let nx = read_u32_le(header, 8) as usize;
    let ny = read_u32_le(header, 12) as usize;
    let nz = read_u32_le(header, 16) as usize;
    let frames = read_u32_le(header, 20) as usize;
    let substeps = read_u32_le(header, 24) as usize;
    let seed = read_u32_le(header, 28);
    let pressure_iterations = read_u32_le(header, 32) as usize;
    let flags = read_u32_le(header, 36);

    for (axis_name, axis_value) in [("nx", nx), ("ny", ny), ("nz", nz)] {
        if !(MINIMUM_AXIS..=MAXIMUM_AXIS).contains(&axis_value) {
            return Err(format!(
                "{axis_name} must be between {MINIMUM_AXIS} and {MAXIMUM_AXIS}, got {axis_value}."
            ));
        }
    }
    if !(1..=MAXIMUM_FRAMES).contains(&frames) {
        return Err(format!(
            "frames must be between 1 and {MAXIMUM_FRAMES}, got {frames}."
        ));
    }
    if !(1..=8).contains(&substeps) {
        return Err(format!("substeps must be between 1 and 8, got {substeps}."));
    }
    if !(4..=100).contains(&pressure_iterations) {
        return Err(format!(
            "pressure_iterations must be between 4 and 100, got {pressure_iterations}."
        ));
    }

    let fps = read_f64_le(header, 40);
    let max_seconds = read_f64_le(header, 48);
    let cell_size = read_f64_le(header, 56);
    if !fps.is_finite()
        || fps <= 0.0
        || !max_seconds.is_finite()
        || max_seconds <= 0.0
        || !cell_size.is_finite()
        || cell_size <= 0.0
    {
        return Err("fps, max_seconds, and cell_size must be positive finite numbers.".to_string());
    }

    Ok(SimulationOptions {
        nx,
        ny,
        nz,
        frames,
        substeps,
        seed,
        pressure_iterations,
        use_maccormack: (flags & 1) != 0,
        velocity: (flags & 2) != 0,
        fps,
        max_seconds,
        cell_size,
        vorticity: read_f64_le(header, 64),
        temperature_lift: read_f64_le(header, 72),
        density_weight: read_f64_le(header, 80),
        ambient_temperature: read_f64_le(header, 88),
        cooling: read_f64_le(header, 96),
        dissipation: read_f64_le(header, 104),
        flame_decay: read_f64_le(header, 112),
        burn_rate: read_f64_le(header, 120),
        ignition_temperature: read_f64_le(header, 128),
        heat_release: read_f64_le(header, 136),
        smoke_yield: read_f64_le(header, 144),
        burst_radius: read_f64_le(header, 152),
        burst_fuel: read_f64_le(header, 160),
        burst_smoke: read_f64_le(header, 168),
        burst_temperature: read_f64_le(header, 176),
        burst_speed: read_f64_le(header, 184),
        burst_seconds: read_f64_le(header, 192),
        turbulence: read_f64_le(header, 200),
        detail: read_f64_le(header, 208),
        burst_position: [
            read_f64_le(header, 216),
            read_f64_le(header, 224),
            read_f64_le(header, 232),
        ],
    })
}

fn new_float_field(length: usize, initial: f32) -> Vec<AtomicU32> {
    let bits = initial.to_bits();
    (0..length).map(|_| AtomicU32::new(bits)).collect()
}

fn new_f64_field(length: usize) -> Vec<AtomicU64> {
    (0..length).map(|_| AtomicU64::new(0)).collect()
}

fn new_usize_field(length: usize) -> Vec<AtomicUsize> {
    (0..length).map(|_| AtomicUsize::new(0)).collect()
}

#[inline]
fn load_float(slice: &[AtomicU32], index: usize) -> f64 {
    f32::from_bits(slice[index].load(Ordering::Relaxed)) as f64
}

#[inline]
fn store_float(slice: &[AtomicU32], index: usize, value: f64) {
    slice[index].store((value as f32).to_bits(), Ordering::Relaxed);
}

#[inline]
fn store_f32(slice: &[AtomicU32], index: usize, value: f32) {
    slice[index].store(value.to_bits(), Ordering::Relaxed);
}

#[inline]
fn load_f32_bits(slice: &[AtomicU32], index: usize) -> u32 {
    slice[index].load(Ordering::Relaxed)
}

#[inline]
fn load_f64(slice: &[AtomicU64], index: usize) -> f64 {
    f64::from_bits(slice[index].load(Ordering::Relaxed))
}

#[inline]
fn store_f64(slice: &[AtomicU64], index: usize, value: f64) {
    slice[index].store(value.to_bits(), Ordering::Relaxed);
}

#[inline]
fn clamp_value(value: f64, minimum: f64, maximum: f64) -> f64 {
    if value < minimum {
        minimum
    } else if value > maximum {
        maximum
    } else {
        value
    }
}

#[inline]
fn smoothstep(edge0: f64, edge1: f64, value: f64) -> f64 {
    let unit = clamp_value((value - edge0) / (edge1 - edge0), 0.0, 1.0);
    unit * unit * (3.0 - 2.0 * unit)
}

#[inline]
fn js_round(value: f64) -> isize {
    (value + 0.5).floor() as isize
}

#[inline]
fn hypot3(component_x: f64, component_y: f64, component_z: f64) -> f64 {
    let abs_x = component_x.abs();
    let abs_y = component_y.abs();
    let abs_z = component_z.abs();
    let maximum = abs_x.max(abs_y).max(abs_z);
    if maximum == 0.0 {
        return 0.0;
    }
    let scaled_x = abs_x / maximum;
    let scaled_y = abs_y / maximum;
    let scaled_z = abs_z / maximum;
    maximum * (scaled_x * scaled_x + scaled_y * scaled_y + scaled_z * scaled_z).sqrt()
}

#[inline]
fn lattice_value(seed: u32, cell_x: i32, cell_y: i32, cell_z: i32) -> f64 {
    let mut hash = seed
        ^ (cell_x as u32).wrapping_mul(0x27d4_eb2d)
        ^ (cell_y as u32).wrapping_mul(0x1656_67b1)
        ^ (cell_z as u32).wrapping_mul(0x9e37_79b1);
    hash = (hash ^ (hash >> 15)).wrapping_mul(0x85eb_ca6b);
    hash = (hash ^ (hash >> 13)).wrapping_mul(0xc2b2_ae35);
    ((hash ^ (hash >> 16)) as f64) / 4_294_967_296.0
}

#[inline]
fn value_noise(seed: u32, coordinate_x: f64, coordinate_y: f64, coordinate_z: f64) -> f64 {
    let x0_float = coordinate_x.floor();
    let y0_float = coordinate_y.floor();
    let z0_float = coordinate_z.floor();
    let x0 = x0_float as i32;
    let y0 = y0_float as i32;
    let z0 = z0_float as i32;
    let fraction_x = smoothstep(0.0, 1.0, coordinate_x - x0_float);
    let fraction_y = smoothstep(0.0, 1.0, coordinate_y - y0_float);
    let fraction_z = smoothstep(0.0, 1.0, coordinate_z - z0_float);

    let c000 = lattice_value(seed, x0, y0, z0);
    let c001 = lattice_value(seed, x0, y0, z0 + 1);
    let c100 = lattice_value(seed, x0 + 1, y0, z0);
    let c101 = lattice_value(seed, x0 + 1, y0, z0 + 1);
    let c010 = lattice_value(seed, x0, y0 + 1, z0);
    let c011 = lattice_value(seed, x0, y0 + 1, z0 + 1);
    let c110 = lattice_value(seed, x0 + 1, y0 + 1, z0);
    let c111 = lattice_value(seed, x0 + 1, y0 + 1, z0 + 1);

    let low_y = (1.0 - fraction_x) * ((1.0 - fraction_z) * c000 + fraction_z * c001)
        + fraction_x * ((1.0 - fraction_z) * c100 + fraction_z * c101);
    let high_y = (1.0 - fraction_x) * ((1.0 - fraction_z) * c010 + fraction_z * c011)
        + fraction_x * ((1.0 - fraction_z) * c110 + fraction_z * c111);
    (1.0 - fraction_y) * low_y + fraction_y * high_y
}

struct StoredLocations {
    base: Vec<AtomicUsize>,
    fraction_x: Vec<AtomicU64>,
    fraction_y: Vec<AtomicU64>,
    fraction_z: Vec<AtomicU64>,
}

impl StoredLocations {
    fn new(cell_count: usize) -> Self {
        Self {
            base: new_usize_field(cell_count),
            fraction_x: new_f64_field(cell_count),
            fraction_y: new_f64_field(cell_count),
            fraction_z: new_f64_field(cell_count),
        }
    }
}

struct GasSolver {
    nx: usize,
    ny: usize,
    nz: usize,
    nxy: usize,
    cell_count: usize,
    max_x: usize,
    max_y: usize,
    max_z: usize,
    max_x_float: f64,
    max_y_float: f64,
    max_z_float: f64,
    use_maccormack: bool,
    velocity_x: Vec<AtomicU32>,
    velocity_y: Vec<AtomicU32>,
    velocity_z: Vec<AtomicU32>,
    density: Vec<AtomicU32>,
    temperature: Vec<AtomicU32>,
    fuel: Vec<AtomicU32>,
    flame: Vec<AtomicU32>,
    scratch_primary: Vec<AtomicU32>,
    scratch_secondary: Vec<AtomicU32>,
    scratch_tertiary: Vec<AtomicU32>,
    second_primary: Vec<AtomicU32>,
    second_secondary: Vec<AtomicU32>,
    second_tertiary: Vec<AtomicU32>,
    pressure: Vec<AtomicU32>,
    divergence: Vec<AtomicU32>,
    vorticity_x: Vec<AtomicU32>,
    vorticity_y: Vec<AtomicU32>,
    vorticity_z: Vec<AtomicU32>,
    vorticity_length: Vec<AtomicU32>,
    forward_x: Vec<AtomicU32>,
    forward_y: Vec<AtomicU32>,
    forward_z: Vec<AtomicU32>,
    back_location: StoredLocations,
    forward_location: StoredLocations,
    snapshot_density: Vec<AtomicU32>,
    snapshot_temperature: Vec<AtomicU32>,
}

impl GasSolver {
    fn new(options: &SimulationOptions) -> Self {
        let nx = options.nx;
        let ny = options.ny;
        let nz = options.nz;
        let nxy = nx * ny;
        let cell_count = nxy * nz;
        Self {
            nx,
            ny,
            nz,
            nxy,
            cell_count,
            max_x: nx - 1,
            max_y: ny - 1,
            max_z: nz - 1,
            max_x_float: (nx - 1) as f64,
            max_y_float: (ny - 1) as f64,
            max_z_float: (nz - 1) as f64,
            use_maccormack: options.use_maccormack,
            velocity_x: new_float_field(cell_count, 0.0),
            velocity_y: new_float_field(cell_count, 0.0),
            velocity_z: new_float_field(cell_count, 0.0),
            density: new_float_field(cell_count, 0.0),
            temperature: new_float_field(cell_count, options.ambient_temperature as f32),
            fuel: new_float_field(cell_count, 0.0),
            flame: new_float_field(cell_count, 0.0),
            scratch_primary: new_float_field(cell_count, 0.0),
            scratch_secondary: new_float_field(cell_count, 0.0),
            scratch_tertiary: new_float_field(cell_count, 0.0),
            second_primary: new_float_field(cell_count, 0.0),
            second_secondary: new_float_field(cell_count, 0.0),
            second_tertiary: new_float_field(cell_count, 0.0),
            pressure: new_float_field(cell_count, 0.0),
            divergence: new_float_field(cell_count, 0.0),
            vorticity_x: new_float_field(cell_count, 0.0),
            vorticity_y: new_float_field(cell_count, 0.0),
            vorticity_z: new_float_field(cell_count, 0.0),
            vorticity_length: new_float_field(cell_count, 0.0),
            forward_x: new_float_field(cell_count, 0.0),
            forward_y: new_float_field(cell_count, 0.0),
            forward_z: new_float_field(cell_count, 0.0),
            back_location: StoredLocations::new(cell_count),
            forward_location: StoredLocations::new(cell_count),
            snapshot_density: new_float_field(cell_count, 0.0),
            snapshot_temperature: new_float_field(cell_count, 0.0),
        }
    }

    #[inline]
    fn locate(&self, position_x: f64, position_y: f64, position_z: f64) -> (usize, f64, f64, f64) {
        let clamped_x = clamp_value(position_x, 0.0, self.max_x_float);
        let clamped_y = clamp_value(position_y, 0.0, self.max_y_float);
        let clamped_z = clamp_value(position_z, 0.0, self.max_z_float);
        let x0 = if clamped_x >= self.max_x_float {
            self.max_x - 1
        } else {
            clamped_x.floor() as usize
        };
        let y0 = if clamped_y >= self.max_y_float {
            self.max_y - 1
        } else {
            clamped_y.floor() as usize
        };
        let z0 = if clamped_z >= self.max_z_float {
            self.max_z - 1
        } else {
            clamped_z.floor() as usize
        };
        let fraction_x = clamped_x - (x0 as f64);
        let fraction_y = clamped_y - (y0 as f64);
        let fraction_z = clamped_z - (z0 as f64);
        let base = x0 + self.nx * y0 + self.nxy * z0;
        (base, fraction_x, fraction_y, fraction_z)
    }

    #[inline]
    fn interpolate(
        values: &[AtomicU32],
        nx: usize,
        nxy: usize,
        base: usize,
        fraction_x: f64,
        fraction_y: f64,
        fraction_z: f64,
    ) -> f64 {
        let corner_window = &values[base..(base + nxy + nx + 2)];
        let c000 = load_float(corner_window, 0);
        let c100 = load_float(corner_window, 1);
        let c010 = load_float(corner_window, nx);
        let c110 = load_float(corner_window, nx + 1);
        let c001 = load_float(corner_window, nxy);
        let c101 = load_float(corner_window, nxy + 1);
        let c011 = load_float(corner_window, nxy + nx);
        let c111 = load_float(corner_window, nxy + nx + 1);
        let low = (c000 + (c100 - c000) * fraction_x)
            + ((c010 + (c110 - c010) * fraction_x) - (c000 + (c100 - c000) * fraction_x))
                * fraction_y;
        let high = (c001 + (c101 - c001) * fraction_x)
            + ((c011 + (c111 - c011) * fraction_x) - (c001 + (c101 - c001) * fraction_x))
                * fraction_y;
        low + (high - low) * fraction_z
    }

    #[inline]
    fn corner_range(values: &[AtomicU32], nx: usize, nxy: usize, base: usize) -> (f64, f64) {
        let corner_window = &values[base..(base + nxy + nx + 2)];
        let c000 = load_float(corner_window, 0);
        let c100 = load_float(corner_window, 1);
        let c010 = load_float(corner_window, nx);
        let c110 = load_float(corner_window, nx + 1);
        let c001 = load_float(corner_window, nxy);
        let c101 = load_float(corner_window, nxy + 1);
        let c011 = load_float(corner_window, nxy + nx);
        let c111 = load_float(corner_window, nxy + nx + 1);
        let minimum = c000
            .min(c100)
            .min(c010)
            .min(c110)
            .min(c001)
            .min(c101)
            .min(c011)
            .min(c111);
        let maximum = c000
            .max(c100)
            .max(c010)
            .max(c110)
            .max(c001)
            .max(c101)
            .max(c011)
            .max(c111);
        (minimum, maximum)
    }

    fn apply_burst(&self, options: &SimulationOptions, delta_seconds: f64, time: f64) {
        if time >= options.burst_seconds {
            return;
        }
        let feed = delta_seconds / options.burst_seconds;
        let [center_x, center_y, center_z] = options.burst_position;
        let radius = options.burst_radius;
        let lattice = radius * 0.7;
        let noise_seed = options.seed;
        let cell = options.cell_size;
        let reach = ((radius * 1.8) / cell).ceil() as isize;
        let center_cell_x = js_round(center_x / cell - 0.5);
        let center_cell_y = js_round(center_y / cell - 0.5);
        let center_cell_z = js_round(center_z / cell - 0.5);
        let z_start = (center_cell_z - reach).max(0) as usize;
        let z_end = (center_cell_z + reach).min(self.max_z as isize) as usize;
        let y_start = (center_cell_y - reach).max(0) as usize;
        let y_end = (center_cell_y + reach).min(self.max_y as isize) as usize;
        let x_start = (center_cell_x - reach).max(0) as usize;
        let x_end = (center_cell_x + reach).min(self.max_x as isize) as usize;

        for cell_z in z_start..=z_end {
            for cell_y in y_start..=y_end {
                for cell_x in x_start..=x_end {
                    let offset_x = ((cell_x as f64) + 0.5) * cell - center_x;
                    let offset_y = ((cell_y as f64) + 0.5) * cell - center_y;
                    let offset_z = ((cell_z as f64) + 0.5) * cell - center_z;
                    let distance = hypot3(offset_x, offset_y, offset_z);
                    let shape = value_noise(
                        noise_seed,
                        offset_x / lattice + 31.7,
                        offset_y / lattice + 11.3,
                        offset_z / lattice + 57.1,
                    ) + 0.5
                        * value_noise(
                            noise_seed.wrapping_add(1),
                            offset_x / (lattice * 0.45) + 7.9,
                            offset_y / (lattice * 0.45) + 3.1,
                            offset_z / (lattice * 0.45) + 19.3,
                        );
                    let scaled_radius =
                        radius * (1.0 + options.turbulence * (shape / 0.75 - 1.0));
                    let weight = 1.0 - smoothstep(0.55, 1.0, distance / scaled_radius);
                    if weight <= 0.0 {
                        continue;
                    }
                    let index = cell_x + self.nx * cell_y + self.nxy * cell_z;
                    let inverse_distance = if distance > 1e-6 { 1.0 / distance } else { 0.0 };
                    let speed = options.burst_speed * weight;
                    store_float(
                        &self.fuel,
                        index,
                        (load_float(&self.fuel, index) + weight * options.burst_fuel * feed)
                            .min(1.0),
                    );
                    store_float(
                        &self.density,
                        index,
                        load_float(&self.density, index) + weight * options.burst_smoke * feed,
                    );
                    store_float(
                        &self.temperature,
                        index,
                        load_float(&self.temperature, index).max(
                            options.ambient_temperature
                                + weight * (options.burst_temperature - options.ambient_temperature),
                        ),
                    );
                    let previous_vx = load_float(&self.velocity_x, index);
                    let previous_vy = load_float(&self.velocity_y, index);
                    let previous_vz = load_float(&self.velocity_z, index);
                    store_float(
                        &self.velocity_x,
                        index,
                        previous_vx + (offset_x * inverse_distance * speed - previous_vx) * weight,
                    );
                    store_float(
                        &self.velocity_y,
                        index,
                        previous_vy + (offset_y * inverse_distance * speed - previous_vy) * weight,
                    );
                    store_float(
                        &self.velocity_z,
                        index,
                        previous_vz + (offset_z * inverse_distance * speed - previous_vz) * weight,
                    );
                }
            }
        }
    }

    fn apply_buoyancy_range(
        &self,
        options: &SimulationOptions,
        delta_seconds: f64,
        z_start: usize,
        z_end: usize,
    ) {
        let lift = options.temperature_lift / GAS_SIM_TEMPERATURE_UNIT;
        let cell_start = z_start * self.nxy;
        let cell_end = z_end * self.nxy;
        for index in cell_start..cell_end {
            let delta = delta_seconds
                * (lift * (load_float(&self.temperature, index) - options.ambient_temperature)
                    - options.density_weight * load_float(&self.density, index));
            store_float(&self.velocity_y, index, load_float(&self.velocity_y, index) + delta);
        }
    }

    fn vorticity_curl_range(&self, options: &SimulationOptions, z_start: usize, z_end: usize) {
        if options.vorticity == 0.0 {
            return;
        }
        let nx = self.nx;
        let nxy = self.nxy;
        let half = 0.5 / options.cell_size;
        let clamped_start = z_start.max(1);
        let clamped_end = z_end.min(self.max_z);

        for cell_z in clamped_start..clamped_end {
            for cell_y in 1..self.max_y {
                let row_offset = nxy * cell_z + nx * cell_y;
                for cell_x in 1..self.max_x {
                    let index = row_offset + cell_x;
                    let wx = ((load_float(&self.velocity_z, index + nx)
                        - load_float(&self.velocity_z, index - nx))
                        - load_float(&self.velocity_y, index + nxy)
                        + load_float(&self.velocity_y, index - nxy))
                        * half;
                    let wy = ((load_float(&self.velocity_x, index + nxy)
                        - load_float(&self.velocity_x, index - nxy))
                        - load_float(&self.velocity_z, index + 1)
                        + load_float(&self.velocity_z, index - 1))
                        * half;
                    let wz = ((load_float(&self.velocity_y, index + 1)
                        - load_float(&self.velocity_y, index - 1))
                        - load_float(&self.velocity_x, index + nx)
                        + load_float(&self.velocity_x, index - nx))
                        * half;
                    store_float(&self.vorticity_x, index, wx);
                    store_float(&self.vorticity_y, index, wy);
                    store_float(&self.vorticity_z, index, wz);
                    store_float(&self.vorticity_length, index, hypot3(wx, wy, wz));
                }
            }
        }
    }

    fn vorticity_force_range(
        &self,
        options: &SimulationOptions,
        delta_seconds: f64,
        z_start: usize,
        z_end: usize,
    ) {
        if options.vorticity == 0.0 {
            return;
        }
        let nx = self.nx;
        let nxy = self.nxy;
        let half = 0.5 / options.cell_size;
        let strength = options.vorticity * options.cell_size * delta_seconds;
        let clamped_start = z_start.max(2);
        let clamped_end = z_end.min(self.max_z - 1);

        for cell_z in clamped_start..clamped_end {
            for cell_y in 2..(self.max_y - 1) {
                let row_offset = nxy * cell_z + nx * cell_y;
                for cell_x in 2..(self.max_x - 1) {
                    let index = row_offset + cell_x;
                    let gradient_x = (load_float(&self.vorticity_length, index + 1)
                        - load_float(&self.vorticity_length, index - 1))
                        * half;
                    let gradient_y = (load_float(&self.vorticity_length, index + nx)
                        - load_float(&self.vorticity_length, index - nx))
                        * half;
                    let gradient_z = (load_float(&self.vorticity_length, index + nxy)
                        - load_float(&self.vorticity_length, index - nxy))
                        * half;
                    let inverse_length =
                        1.0 / (hypot3(gradient_x, gradient_y, gradient_z) + 1e-6);
                    let normal_x = gradient_x * inverse_length;
                    let normal_y = gradient_y * inverse_length;
                    let normal_z = gradient_z * inverse_length;
                    let vorticity_x = load_float(&self.vorticity_x, index);
                    let vorticity_y = load_float(&self.vorticity_y, index);
                    let vorticity_z = load_float(&self.vorticity_z, index);
                    store_float(
                        &self.velocity_x,
                        index,
                        load_float(&self.velocity_x, index)
                            + strength * (normal_y * vorticity_z - normal_z * vorticity_y),
                    );
                    store_float(
                        &self.velocity_y,
                        index,
                        load_float(&self.velocity_y, index)
                            + strength * (normal_z * vorticity_x - normal_x * vorticity_z),
                    );
                    store_float(
                        &self.velocity_z,
                        index,
                        load_float(&self.velocity_z, index)
                            + strength * (normal_x * vorticity_y - normal_y * vorticity_x),
                    );
                }
            }
        }
    }

    fn trace_velocity_range(
        &self,
        delta_seconds: f64,
        cell_size: f64,
        traces_forward: bool,
        z_start: usize,
        z_end: usize,
    ) {
        let step_in_cells = delta_seconds / cell_size;
        let nx = self.nx;
        let ny = self.ny;
        let nxy = self.nxy;

        for cell_z in z_start..z_end {
            let z_float = cell_z as f64;
            let z_offset = nxy * cell_z;
            for cell_y in 0..ny {
                let y_float = cell_y as f64;
                let row_offset = z_offset + nx * cell_y;
                for cell_x in 0..nx {
                    let index = row_offset + cell_x;
                    let x_float = cell_x as f64;
                    let velocity_x = load_float(&self.velocity_x, index);
                    let velocity_y = load_float(&self.velocity_y, index);
                    let velocity_z = load_float(&self.velocity_z, index);

                    let mid_x = x_float - 0.5 * step_in_cells * velocity_x;
                    let mid_y = y_float - 0.5 * step_in_cells * velocity_y;
                    let mid_z = z_float - 0.5 * step_in_cells * velocity_z;
                    let (mid_base, mid_fx, mid_fy, mid_fz) = self.locate(mid_x, mid_y, mid_z);
                    let mid_u =
                        Self::interpolate(&self.velocity_x, nx, nxy, mid_base, mid_fx, mid_fy, mid_fz);
                    let mid_v =
                        Self::interpolate(&self.velocity_y, nx, nxy, mid_base, mid_fx, mid_fy, mid_fz);
                    let mid_w =
                        Self::interpolate(&self.velocity_z, nx, nxy, mid_base, mid_fx, mid_fy, mid_fz);

                    let traced_back_x = ((x_float - step_in_cells * mid_u) as f32) as f64;
                    let traced_back_y = ((y_float - step_in_cells * mid_v) as f32) as f64;
                    let traced_back_z = ((z_float - step_in_cells * mid_w) as f32) as f64;
                    let (back_base, back_fx, back_fy, back_fz) =
                        self.locate(traced_back_x, traced_back_y, traced_back_z);
                    self.back_location.base[index].store(back_base, Ordering::Relaxed);
                    store_f64(&self.back_location.fraction_x, index, back_fx);
                    store_f64(&self.back_location.fraction_y, index, back_fy);
                    store_f64(&self.back_location.fraction_z, index, back_fz);

                    let forward_pos_x = ((x_float + step_in_cells * velocity_x) as f32) as f64;
                    let forward_pos_y = ((y_float + step_in_cells * velocity_y) as f32) as f64;
                    let forward_pos_z = ((z_float + step_in_cells * velocity_z) as f32) as f64;
                    store_float(&self.forward_x, index, forward_pos_x);
                    store_float(&self.forward_y, index, forward_pos_y);
                    store_float(&self.forward_z, index, forward_pos_z);

                    if traces_forward {
                        let (forward_base, forward_fx, forward_fy, forward_fz) =
                            self.locate(forward_pos_x, forward_pos_y, forward_pos_z);
                        self.forward_location.base[index].store(forward_base, Ordering::Relaxed);
                        store_f64(&self.forward_location.fraction_x, index, forward_fx);
                        store_f64(&self.forward_location.fraction_y, index, forward_fy);
                        store_f64(&self.forward_location.fraction_z, index, forward_fz);
                    }
                }
            }
        }
    }

    fn advect_back_range(
        values: &[AtomicU32],
        destination: &[AtomicU32],
        back_location: &StoredLocations,
        nx: usize,
        nxy: usize,
        z_start: usize,
        z_end: usize,
    ) {
        let cell_start = z_start * nxy;
        let cell_end = z_end * nxy;
        for index in cell_start..cell_end {
            let interpolated = Self::interpolate(
                values,
                nx,
                nxy,
                back_location.base[index].load(Ordering::Relaxed),
                load_f64(&back_location.fraction_x, index),
                load_f64(&back_location.fraction_y, index),
                load_f64(&back_location.fraction_z, index),
            );
            store_float(destination, index, interpolated);
        }
    }

    fn advect_maccormack_range(
        values: &[AtomicU32],
        scratch: &[AtomicU32],
        destination: &[AtomicU32],
        back_location: &StoredLocations,
        forward_location: &StoredLocations,
        nx: usize,
        nxy: usize,
        z_start: usize,
        z_end: usize,
    ) {
        let cell_start = z_start * nxy;
        let cell_end = z_end * nxy;
        for index in cell_start..cell_end {
            let returned = Self::interpolate(
                scratch,
                nx,
                nxy,
                forward_location.base[index].load(Ordering::Relaxed),
                load_f64(&forward_location.fraction_x, index),
                load_f64(&forward_location.fraction_y, index),
                load_f64(&forward_location.fraction_z, index),
            );
            let (corner_minimum, corner_maximum) = Self::corner_range(
                values,
                nx,
                nxy,
                back_location.base[index].load(Ordering::Relaxed),
            );
            let corrected =
                load_float(scratch, index) + 0.5 * (load_float(values, index) - returned);
            let clamped = if corrected < corner_minimum {
                corner_minimum
            } else if corrected > corner_maximum {
                corner_maximum
            } else {
                corrected
            };
            store_float(destination, index, clamped);
        }
    }

    fn copy_range(source: &[AtomicU32], destination: &[AtomicU32], z_start: usize, z_end: usize, nxy: usize) {
        let cell_start = z_start * nxy;
        let cell_end = z_end * nxy;
        for index in cell_start..cell_end {
            destination[index].store(load_f32_bits(source, index), Ordering::Relaxed);
        }
    }

    #[inline]
    fn leaving_share(&self, index: usize) -> f64 {
        let forward_x = load_float(&self.forward_x, index);
        let forward_y = load_float(&self.forward_y, index);
        let forward_z = load_float(&self.forward_z, index);
        let out_x = ((forward_x - self.max_x_float).max(0.0) + (-forward_x).max(0.0)).min(1.0);
        let out_y = (forward_y - self.max_y_float).max(0.0).min(1.0);
        let out_z = ((forward_z - self.max_z_float).max(0.0) + (-forward_z).max(0.0)).min(1.0);
        1.0 - (1.0 - out_x) * (1.0 - out_y) * (1.0 - out_z)
    }

    fn conserve_mass(&self, values: &[AtomicU32], before: f64, leaving: f64) {
        let mut after = 0.0_f64;
        for index in 0..self.cell_count {
            after += load_float(values, index);
        }
        let wanted = before - leaving;
        if after <= 1e-12 || wanted <= 0.0 {
            return;
        }
        let scale = wanted / after;
        for index in 0..self.cell_count {
            store_float(values, index, load_float(values, index) * scale);
        }
    }

    fn compute_before_and_leaving(&self, values: &[AtomicU32]) -> (f64, f64) {
        let mut before = 0.0_f64;
        let mut leaving = 0.0_f64;
        for index in 0..self.cell_count {
            let value = load_float(values, index);
            before += value;
            leaving += value * self.leaving_share(index);
        }
        (before, leaving)
    }

    fn project_divergence_range(&self, options: &SimulationOptions, z_start: usize, z_end: usize) {
        let nx = self.nx;
        let ny = self.ny;
        let nxy = self.nxy;
        let max_x = self.max_x;
        let max_y = self.max_y;
        let max_z = self.max_z;
        let half = 0.5 / options.cell_size;

        for cell_z in z_start..z_end {
            let z_offset = nxy * cell_z;
            let has_back = cell_z > 0;
            let has_front = cell_z < max_z;
            for cell_y in 0..ny {
                let row_offset = z_offset + nx * cell_y;
                let has_below = cell_y > 0;
                let has_up = cell_y < max_y;
                if has_back && has_front && has_below && has_up {
                    let row = &self.velocity_x;
                    for cell_x in 0..nx {
                        let index = row_offset + cell_x;
                        let right = if cell_x < max_x { index + 1 } else { index };
                        let left = if cell_x > 0 { index - 1 } else { index };
                        let vx_diff = load_float(row, right) - load_float(row, left);
                        let vy_diff = load_float(&self.velocity_y, index + nx)
                            - load_float(&self.velocity_y, index - nx);
                        let vz_diff = load_float(&self.velocity_z, index + nxy)
                            - load_float(&self.velocity_z, index - nxy);
                        store_float(&self.divergence, index, (vx_diff + vy_diff + vz_diff) * half);
                    }
                } else {
                    for cell_x in 0..nx {
                        let index = row_offset + cell_x;
                        let right = if cell_x < max_x { index + 1 } else { index };
                        let left = if cell_x > 0 { index - 1 } else { index };
                        let up = if has_up { index + nx } else { index };
                        let front = if has_front { index + nxy } else { index };
                        let back = if has_back { index - nxy } else { index };
                        let below_velocity = if has_below {
                            load_float(&self.velocity_y, index - nx)
                        } else {
                            -load_float(&self.velocity_y, index)
                        };
                        let div = ((load_float(&self.velocity_x, right)
                            - load_float(&self.velocity_x, left))
                            + (load_float(&self.velocity_y, up) - below_velocity)
                            + (load_float(&self.velocity_z, front)
                                - load_float(&self.velocity_z, back)))
                            * half;
                        store_float(&self.divergence, index, div);
                    }
                }
            }
        }
    }

    fn project_red_black_range(
        &self,
        cell_squared: f64,
        color: usize,
        z_start: usize,
        z_end: usize,
    ) {
        let nx = self.nx;
        let ny = self.ny;
        let nxy = self.nxy;
        let max_x = self.max_x;
        let max_y = self.max_y;
        let max_z = self.max_z;
        let pressure = &self.pressure;

        for cell_z in z_start..z_end {
            let z_offset = nxy * cell_z;
            let has_back = cell_z > 0;
            let has_front = cell_z < max_z;
            for cell_y in 0..ny {
                let row_offset = z_offset + nx * cell_y;
                let has_below = cell_y > 0;
                let has_up = cell_y < max_y;
                let start_x = (color + cell_y + cell_z) & 1;

                if has_back && has_front && has_below && has_up {
                    let mut cell_x = start_x;
                    if cell_x == 0 && max_x > 0 {
                        let index = row_offset;
                        let sum = load_float(pressure, index + 1)
                            + load_float(pressure, index + nx)
                            + load_float(pressure, index - nx)
                            + load_float(pressure, index + nxy)
                            + load_float(pressure, index - nxy);
                        store_float(
                            pressure,
                            index,
                            (sum - load_float(&self.divergence, index) * cell_squared) / 6.0,
                        );
                        cell_x += 2;
                    }
                    while cell_x < max_x {
                        let index = row_offset + cell_x;
                        let sum = load_float(pressure, index + 1)
                            + load_float(pressure, index - 1)
                            + load_float(pressure, index + nx)
                            + load_float(pressure, index - nx)
                            + load_float(pressure, index + nxy)
                            + load_float(pressure, index - nxy);
                        store_float(
                            pressure,
                            index,
                            (sum - load_float(&self.divergence, index) * cell_squared) / 6.0,
                        );
                        cell_x += 2;
                    }
                    if cell_x == max_x {
                        let index = row_offset + max_x;
                        let sum = load_float(pressure, index - 1)
                            + load_float(pressure, index + nx)
                            + load_float(pressure, index - nx)
                            + load_float(pressure, index + nxy)
                            + load_float(pressure, index - nxy);
                        store_float(
                            pressure,
                            index,
                            (sum - load_float(&self.divergence, index) * cell_squared) / 6.0,
                        );
                    }
                } else {
                    let mut cell_x = start_x;
                    while cell_x < nx {
                        let index = row_offset + cell_x;
                        let right = if cell_x < max_x {
                            load_float(pressure, index + 1)
                        } else {
                            0.0
                        };
                        let left = if cell_x > 0 {
                            load_float(pressure, index - 1)
                        } else {
                            0.0
                        };
                        let up = if has_up {
                            load_float(pressure, index + nx)
                        } else {
                            0.0
                        };
                        let below = if has_below {
                            load_float(pressure, index - nx)
                        } else {
                            load_float(pressure, index)
                        };
                        let front = if has_front {
                            load_float(pressure, index + nxy)
                        } else {
                            0.0
                        };
                        let back = if has_back {
                            load_float(pressure, index - nxy)
                        } else {
                            0.0
                        };
                        let sum = right + left + up + below + front + back;
                        store_float(
                            pressure,
                            index,
                            (sum - load_float(&self.divergence, index) * cell_squared) / 6.0,
                        );
                        cell_x += 2;
                    }
                }
            }
        }
    }

    fn project_gradient_range(&self, options: &SimulationOptions, z_start: usize, z_end: usize) {
        let nx = self.nx;
        let ny = self.ny;
        let nxy = self.nxy;
        let max_x = self.max_x;
        let max_y = self.max_y;
        let max_z = self.max_z;
        let half = 0.5 / options.cell_size;
        let pressure = &self.pressure;

        for cell_z in z_start..z_end {
            let z_offset = nxy * cell_z;
            let has_back = cell_z > 0;
            let has_front = cell_z < max_z;
            for cell_y in 0..ny {
                let row_offset = z_offset + nx * cell_y;
                let has_below = cell_y > 0;
                let has_up = cell_y < max_y;
                for cell_x in 0..nx {
                    let index = row_offset + cell_x;
                    let right_pressure = if cell_x < max_x {
                        load_float(pressure, index + 1)
                    } else {
                        0.0
                    };
                    let left_pressure = if cell_x > 0 {
                        load_float(pressure, index - 1)
                    } else {
                        0.0
                    };
                    let up_pressure = if has_up {
                        load_float(pressure, index + nx)
                    } else {
                        0.0
                    };
                    let below_pressure = if has_below {
                        load_float(pressure, index - nx)
                    } else {
                        load_float(pressure, index)
                    };
                    let front_pressure = if has_front {
                        load_float(pressure, index + nxy)
                    } else {
                        0.0
                    };
                    let back_pressure = if has_back {
                        load_float(pressure, index - nxy)
                    } else {
                        0.0
                    };
                    store_float(
                        &self.velocity_x,
                        index,
                        load_float(&self.velocity_x, index) - (right_pressure - left_pressure) * half,
                    );
                    store_float(
                        &self.velocity_y,
                        index,
                        load_float(&self.velocity_y, index) - (up_pressure - below_pressure) * half,
                    );
                    store_float(
                        &self.velocity_z,
                        index,
                        load_float(&self.velocity_z, index) - (front_pressure - back_pressure) * half,
                    );
                }
            }
        }
    }

    fn apply_combustion_range(
        &self,
        options: &SimulationOptions,
        delta_seconds: f64,
        z_start: usize,
        z_end: usize,
    ) {
        let burn_fraction = 1.0 - (-options.burn_rate * delta_seconds).exp();
        let flame_keep = (-options.flame_decay * delta_seconds).exp();
        let cool_keep = (-options.cooling * delta_seconds).exp();
        let smoke_keep = (-options.dissipation * delta_seconds).exp();
        let cell_start = z_start * self.nxy;
        let cell_end = z_end * self.nxy;

        for index in cell_start..cell_end {
            let mut heat = load_float(&self.temperature, index);
            let cell_fuel = load_float(&self.fuel, index);
            if cell_fuel > 1e-5 && heat > options.ignition_temperature {
                let burned = cell_fuel * burn_fraction;
                store_float(&self.fuel, index, cell_fuel - burned);
                store_float(
                    &self.flame,
                    index,
                    load_float(&self.flame, index) * flame_keep + burned,
                );
                heat += burned * options.heat_release;
                store_float(
                    &self.density,
                    index,
                    load_float(&self.density, index) + burned * options.smoke_yield,
                );
            } else {
                store_float(&self.flame, index, load_float(&self.flame, index) * flame_keep);
            }
            heat = options.ambient_temperature + (heat - options.ambient_temperature) * cool_keep;
            store_float(
                &self.temperature,
                index,
                if heat > MAXIMUM_TEMPERATURE {
                    MAXIMUM_TEMPERATURE
                } else {
                    heat
                },
            );
            store_float(
                &self.density,
                index,
                load_float(&self.density, index) * smoke_keep,
            );
        }
    }

    fn prepare_snapshot_range(
        &self,
        options: &SimulationOptions,
        frame_index: usize,
        z_start: usize,
        z_end: usize,
    ) {
        let nx = self.nx;
        let ny = self.ny;
        let nxy = self.nxy;
        let kelvin_per_unit = 1.0 / GAS_SIM_TEMPERATURE_UNIT;
        let cell_start = z_start * nxy;
        let cell_end = z_end * nxy;

        for index in cell_start..cell_end {
            store_float(
                &self.snapshot_temperature,
                index,
                (load_float(&self.temperature, index) - options.ambient_temperature)
                    * kelvin_per_unit,
            );
        }

        if options.detail > 0.0 {
            let rise = (frame_index as f64) * 0.15;
            let large_seed = options.seed.wrapping_add(101);
            let small_seed = options.seed.wrapping_add(102);
            for cell_z in z_start..z_end {
                let z_float = cell_z as f64;
                let z_offset = nxy * cell_z;
                for cell_y in 0..ny {
                    let shifted_y = (cell_y as f64) - rise;
                    let row_offset = z_offset + nx * cell_y;
                    for cell_x in 0..nx {
                        let index = row_offset + cell_x;
                        let cell_smoke = load_float(&self.density, index);
                        if cell_smoke == 0.0 {
                            store_f32(&self.snapshot_density, index, 0.0);
                            continue;
                        }
                        let x_float = cell_x as f64;
                        let large = value_noise(
                            large_seed,
                            x_float / 5.0,
                            shifted_y / 5.0,
                            z_float / 5.0,
                        );
                        let small = value_noise(
                            small_seed,
                            x_float / 2.5,
                            shifted_y / 2.5,
                            z_float / 2.5,
                        );
                        let factor =
                            (1.0 + 4.0 * options.detail * ((large + 0.5 * small) / 1.5 - 0.5))
                                .max(0.0);
                        store_float(&self.snapshot_density, index, cell_smoke * factor);
                    }
                }
            }
        }
    }

    fn write_f32_slice(
        writer: &mut BufWriter<io::StdoutLock<'_>>,
        byte_buffer: &mut Vec<u8>,
        values: &[AtomicU32],
    ) -> io::Result<()> {
        byte_buffer.clear();
        byte_buffer.reserve(values.len() * 4);
        for value in values {
            byte_buffer.extend_from_slice(&value.load(Ordering::Relaxed).to_le_bytes());
        }
        writer.write_all(byte_buffer)
    }

    fn write_snapshot_output(
        &self,
        writer: &mut BufWriter<io::StdoutLock<'_>>,
        byte_buffer: &mut Vec<u8>,
        options: &SimulationOptions,
    ) -> io::Result<()> {
        if options.detail > 0.0 {
            Self::write_f32_slice(writer, byte_buffer, &self.snapshot_density)?;
        } else {
            Self::write_f32_slice(writer, byte_buffer, &self.density)?;
        }
        Self::write_f32_slice(writer, byte_buffer, &self.snapshot_temperature)?;
        Self::write_f32_slice(writer, byte_buffer, &self.flame)?;
        if options.velocity {
            Self::write_f32_slice(writer, byte_buffer, &self.velocity_x)?;
            Self::write_f32_slice(writer, byte_buffer, &self.velocity_y)?;
            Self::write_f32_slice(writer, byte_buffer, &self.velocity_z)?;
        }
        Ok(())
    }
}

#[derive(Copy, Clone)]
enum WorkerPhase {
    ApplyBuoyancy { delta_seconds: f64 },
    VorticityCurl,
    VorticityForce { delta_seconds: f64 },
    TraceVelocity { delta_seconds: f64, traces_forward: bool },
    AdvectVelocityPass1,
    AdvectVelocityCopyBack,
    ProjectDivergence,
    ProjectRedBlack { color: usize },
    ProjectGradient,
    AdvectPassivesPass1,
    AdvectPassivesPass2MacCormack,
    AdvectPassivesCopyBack,
    ApplyCombustion { delta_seconds: f64 },
    PrepareSnapshot { frame_index: usize },
}

fn execute_phase(
    solver: &GasSolver,
    options: &SimulationOptions,
    phase: WorkerPhase,
    z_start: usize,
    z_end: usize,
) {
    let nx = solver.nx;
    let nxy = solver.nxy;
    match phase {
        WorkerPhase::ApplyBuoyancy { delta_seconds } => {
            solver.apply_buoyancy_range(options, delta_seconds, z_start, z_end);
        }
        WorkerPhase::VorticityCurl => {
            solver.vorticity_curl_range(options, z_start, z_end);
        }
        WorkerPhase::VorticityForce { delta_seconds } => {
            solver.vorticity_force_range(options, delta_seconds, z_start, z_end);
        }
        WorkerPhase::TraceVelocity {
            delta_seconds,
            traces_forward,
        } => {
            solver.trace_velocity_range(
                delta_seconds,
                options.cell_size,
                traces_forward,
                z_start,
                z_end,
            );
        }
        WorkerPhase::AdvectVelocityPass1 => {
            GasSolver::advect_back_range(
                &solver.velocity_x,
                &solver.scratch_primary,
                &solver.back_location,
                nx,
                nxy,
                z_start,
                z_end,
            );
            GasSolver::advect_back_range(
                &solver.velocity_y,
                &solver.scratch_secondary,
                &solver.back_location,
                nx,
                nxy,
                z_start,
                z_end,
            );
            GasSolver::advect_back_range(
                &solver.velocity_z,
                &solver.scratch_tertiary,
                &solver.back_location,
                nx,
                nxy,
                z_start,
                z_end,
            );
        }
        WorkerPhase::AdvectVelocityCopyBack => {
            GasSolver::copy_range(&solver.scratch_primary, &solver.velocity_x, z_start, z_end, nxy);
            GasSolver::copy_range(&solver.scratch_secondary, &solver.velocity_y, z_start, z_end, nxy);
            GasSolver::copy_range(&solver.scratch_tertiary, &solver.velocity_z, z_start, z_end, nxy);
        }
        WorkerPhase::ProjectDivergence => {
            solver.project_divergence_range(options, z_start, z_end);
        }
        WorkerPhase::ProjectRedBlack { color } => {
            solver.project_red_black_range(
                options.cell_size * options.cell_size,
                color,
                z_start,
                z_end,
            );
        }
        WorkerPhase::ProjectGradient => {
            solver.project_gradient_range(options, z_start, z_end);
        }
        WorkerPhase::AdvectPassivesPass1 => {
            GasSolver::advect_back_range(
                &solver.density,
                &solver.scratch_primary,
                &solver.back_location,
                nx,
                nxy,
                z_start,
                z_end,
            );
            GasSolver::advect_back_range(
                &solver.fuel,
                &solver.scratch_secondary,
                &solver.back_location,
                nx,
                nxy,
                z_start,
                z_end,
            );
            GasSolver::advect_back_range(
                &solver.temperature,
                &solver.scratch_tertiary,
                &solver.back_location,
                nx,
                nxy,
                z_start,
                z_end,
            );
            GasSolver::advect_back_range(
                &solver.flame,
                &solver.second_tertiary,
                &solver.back_location,
                nx,
                nxy,
                z_start,
                z_end,
            );
        }
        WorkerPhase::AdvectPassivesPass2MacCormack => {
            GasSolver::advect_maccormack_range(
                &solver.density,
                &solver.scratch_primary,
                &solver.second_primary,
                &solver.back_location,
                &solver.forward_location,
                nx,
                nxy,
                z_start,
                z_end,
            );
            GasSolver::advect_maccormack_range(
                &solver.fuel,
                &solver.scratch_secondary,
                &solver.second_secondary,
                &solver.back_location,
                &solver.forward_location,
                nx,
                nxy,
                z_start,
                z_end,
            );
            GasSolver::advect_maccormack_range(
                &solver.temperature,
                &solver.scratch_tertiary,
                &solver.vorticity_x,
                &solver.back_location,
                &solver.forward_location,
                nx,
                nxy,
                z_start,
                z_end,
            );
            GasSolver::advect_maccormack_range(
                &solver.flame,
                &solver.second_tertiary,
                &solver.vorticity_y,
                &solver.back_location,
                &solver.forward_location,
                nx,
                nxy,
                z_start,
                z_end,
            );
        }
        WorkerPhase::AdvectPassivesCopyBack => {
            if solver.use_maccormack {
                GasSolver::copy_range(&solver.second_primary, &solver.density, z_start, z_end, nxy);
                GasSolver::copy_range(&solver.second_secondary, &solver.fuel, z_start, z_end, nxy);
                GasSolver::copy_range(&solver.vorticity_x, &solver.temperature, z_start, z_end, nxy);
                GasSolver::copy_range(&solver.vorticity_y, &solver.flame, z_start, z_end, nxy);
            } else {
                GasSolver::copy_range(&solver.scratch_primary, &solver.density, z_start, z_end, nxy);
                GasSolver::copy_range(&solver.scratch_secondary, &solver.fuel, z_start, z_end, nxy);
                GasSolver::copy_range(&solver.scratch_tertiary, &solver.temperature, z_start, z_end, nxy);
                GasSolver::copy_range(&solver.second_tertiary, &solver.flame, z_start, z_end, nxy);
            }
        }
        WorkerPhase::ApplyCombustion { delta_seconds } => {
            solver.apply_combustion_range(options, delta_seconds, z_start, z_end);
        }
        WorkerPhase::PrepareSnapshot { frame_index } => {
            solver.prepare_snapshot_range(options, frame_index, z_start, z_end);
        }
    }
}

const OP_STOP: u64 = 0;
const OP_BUOYANCY: u64 = 1;
const OP_VORTICITY_CURL: u64 = 14;
const OP_VORTICITY_FORCE: u64 = 2;
const OP_TRACE: u64 = 3;
const OP_ADVECT_VEL_1: u64 = 4;
const OP_ADVECT_VEL_COPY: u64 = 5;
const OP_PROJECT_DIV: u64 = 6;
const OP_PROJECT_RB: u64 = 7;
const OP_PROJECT_GRAD: u64 = 8;
const OP_ADVECT_PASSIVES_1: u64 = 9;
const OP_ADVECT_PASSIVES_2: u64 = 10;
const OP_ADVECT_PASSIVES_COPY: u64 = 11;
const OP_COMBUSTION: u64 = 12;
const OP_SNAPSHOT: u64 = 13;

struct PhaseSync {
    worker_count: usize,
    generation: AtomicUsize,
    completed: AtomicUsize,
    operation: AtomicU64,
    parameter_float: AtomicU64,
    parameter_usize: AtomicUsize,
    parameter_flag: AtomicBool,
}

impl PhaseSync {
    fn new(worker_count: usize) -> Self {
        Self {
            worker_count,
            generation: AtomicUsize::new(0),
            completed: AtomicUsize::new(0),
            operation: AtomicU64::new(OP_STOP),
            parameter_float: AtomicU64::new(0),
            parameter_usize: AtomicUsize::new(0),
            parameter_flag: AtomicBool::new(false),
        }
    }

    fn spin_wait_equals(atomic: &AtomicUsize, target: usize) -> usize {
        let mut spins = 0_u32;
        loop {
            let current = atomic.load(Ordering::Acquire);
            if current == target {
                return current;
            }
            if spins < 256 {
                std::hint::spin_loop();
                spins += 1;
            } else {
                thread::yield_now();
            }
        }
    }

    fn run_phase(
        &self,
        solver: &GasSolver,
        options: &SimulationOptions,
        operation_code: u64,
        phase: WorkerPhase,
        float_arg: f64,
        usize_arg: usize,
        flag_arg: bool,
        z_start: usize,
        z_end: usize,
    ) {
        if self.worker_count <= 1 {
            execute_phase(solver, options, phase, 0, solver.nz);
            return;
        }
        self.parameter_float.store(float_arg.to_bits(), Ordering::Relaxed);
        self.parameter_usize.store(usize_arg, Ordering::Relaxed);
        self.parameter_flag.store(flag_arg, Ordering::Relaxed);
        self.operation.store(operation_code, Ordering::Relaxed);
        self.completed.store(0, Ordering::Release);
        self.generation.fetch_add(1, Ordering::Release);

        execute_phase(solver, options, phase, z_start, z_end);

        let expected_workers = self.worker_count - 1;
        Self::spin_wait_equals(&self.completed, expected_workers);
    }

    fn worker_loop(
        &self,
        solver: &GasSolver,
        options: &SimulationOptions,
        z_start: usize,
        z_end: usize,
    ) {
        let mut seen_generation = 0_usize;
        loop {
            let mut spins = 0_u32;
            let next_generation = loop {
                let current = self.generation.load(Ordering::Acquire);
                if current != seen_generation {
                    break current;
                }
                if spins < 256 {
                    std::hint::spin_loop();
                    spins += 1;
                } else {
                    thread::yield_now();
                }
            };
            seen_generation = next_generation;

            let operation_code = self.operation.load(Ordering::Relaxed);
            if operation_code == OP_STOP {
                return;
            }
            let delta_seconds = f64::from_bits(self.parameter_float.load(Ordering::Relaxed));
            let usize_arg = self.parameter_usize.load(Ordering::Relaxed);
            let flag_arg = self.parameter_flag.load(Ordering::Relaxed);
            let phase = match operation_code {
                OP_BUOYANCY => WorkerPhase::ApplyBuoyancy { delta_seconds },
                OP_VORTICITY_CURL => WorkerPhase::VorticityCurl,
                OP_VORTICITY_FORCE => WorkerPhase::VorticityForce { delta_seconds },
                OP_TRACE => WorkerPhase::TraceVelocity {
                    delta_seconds,
                    traces_forward: flag_arg,
                },
                OP_ADVECT_VEL_1 => WorkerPhase::AdvectVelocityPass1,
                OP_ADVECT_VEL_COPY => WorkerPhase::AdvectVelocityCopyBack,
                OP_PROJECT_DIV => WorkerPhase::ProjectDivergence,
                OP_PROJECT_RB => WorkerPhase::ProjectRedBlack { color: usize_arg },
                OP_PROJECT_GRAD => WorkerPhase::ProjectGradient,
                OP_ADVECT_PASSIVES_1 => WorkerPhase::AdvectPassivesPass1,
                OP_ADVECT_PASSIVES_2 => WorkerPhase::AdvectPassivesPass2MacCormack,
                OP_ADVECT_PASSIVES_COPY => WorkerPhase::AdvectPassivesCopyBack,
                OP_COMBUSTION => WorkerPhase::ApplyCombustion { delta_seconds },
                OP_SNAPSHOT => WorkerPhase::PrepareSnapshot {
                    frame_index: usize_arg,
                },
                _ => return,
            };

            execute_phase(solver, options, phase, z_start, z_end);
            self.completed.fetch_add(1, Ordering::Release);
        }
    }

    fn stop_workers(&self) {
        if self.worker_count <= 1 {
            return;
        }
        self.operation.store(OP_STOP, Ordering::Relaxed);
        self.generation.fetch_add(1, Ordering::Release);
    }
}

fn slice_range(nz: usize, worker_count: usize, worker_index: usize) -> (usize, usize) {
    let base = nz / worker_count;
    let remainder = nz % worker_count;
    let start = worker_index * base + worker_index.min(remainder);
    let len = base + usize::from(worker_index < remainder);
    (start, start + len)
}

fn run_step(
    solver: &GasSolver,
    options: &SimulationOptions,
    sync: &PhaseSync,
    delta_seconds: f64,
    time: f64,
    coord_z_start: usize,
    coord_z_end: usize,
) {
    solver.apply_burst(options, delta_seconds, time);
    sync.run_phase(
        solver,
        options,
        OP_BUOYANCY,
        WorkerPhase::ApplyBuoyancy { delta_seconds },
        delta_seconds,
        0,
        false,
        coord_z_start,
        coord_z_end,
    );
    if options.vorticity != 0.0 {
        sync.run_phase(
            solver,
            options,
            OP_VORTICITY_CURL,
            WorkerPhase::VorticityCurl,
            0.0,
            0,
            false,
            coord_z_start,
            coord_z_end,
        );
        sync.run_phase(
            solver,
            options,
            OP_VORTICITY_FORCE,
            WorkerPhase::VorticityForce { delta_seconds },
            delta_seconds,
            0,
            false,
            coord_z_start,
            coord_z_end,
        );
    }
    sync.run_phase(
        solver,
        options,
        OP_TRACE,
        WorkerPhase::TraceVelocity {
            delta_seconds,
            traces_forward: false,
        },
        delta_seconds,
        0,
        false,
        coord_z_start,
        coord_z_end,
    );
    sync.run_phase(
        solver,
        options,
        OP_ADVECT_VEL_1,
        WorkerPhase::AdvectVelocityPass1,
        0.0,
        0,
        false,
        coord_z_start,
        coord_z_end,
    );
    sync.run_phase(
        solver,
        options,
        OP_ADVECT_VEL_COPY,
        WorkerPhase::AdvectVelocityCopyBack,
        0.0,
        0,
        false,
        coord_z_start,
        coord_z_end,
    );
    sync.run_phase(
        solver,
        options,
        OP_PROJECT_DIV,
        WorkerPhase::ProjectDivergence,
        0.0,
        0,
        false,
        coord_z_start,
        coord_z_end,
    );
    for iteration in 0..(options.pressure_iterations * 2) {
        let color = iteration & 1;
        sync.run_phase(
            solver,
            options,
            OP_PROJECT_RB,
            WorkerPhase::ProjectRedBlack { color },
            0.0,
            color,
            false,
            coord_z_start,
            coord_z_end,
        );
    }
    sync.run_phase(
        solver,
        options,
        OP_PROJECT_GRAD,
        WorkerPhase::ProjectGradient,
        0.0,
        0,
        false,
        coord_z_start,
        coord_z_end,
    );
    for index in 0..solver.nxy {
        store_float(
            &solver.velocity_y,
            index,
            load_float(&solver.velocity_y, index).max(0.0),
        );
    }

    sync.run_phase(
        solver,
        options,
        OP_TRACE,
        WorkerPhase::TraceVelocity {
            delta_seconds,
            traces_forward: solver.use_maccormack,
        },
        delta_seconds,
        0,
        solver.use_maccormack,
        coord_z_start,
        coord_z_end,
    );

    let (density_before, density_leaving) = solver.compute_before_and_leaving(&solver.density);
    let (fuel_before, fuel_leaving) = solver.compute_before_and_leaving(&solver.fuel);

    sync.run_phase(
        solver,
        options,
        OP_ADVECT_PASSIVES_1,
        WorkerPhase::AdvectPassivesPass1,
        0.0,
        0,
        false,
        coord_z_start,
        coord_z_end,
    );
    if solver.use_maccormack {
        sync.run_phase(
            solver,
            options,
            OP_ADVECT_PASSIVES_2,
            WorkerPhase::AdvectPassivesPass2MacCormack,
            0.0,
            0,
            false,
            coord_z_start,
            coord_z_end,
        );
    }
    sync.run_phase(
        solver,
        options,
        OP_ADVECT_PASSIVES_COPY,
        WorkerPhase::AdvectPassivesCopyBack,
        0.0,
        0,
        false,
        coord_z_start,
        coord_z_end,
    );

    solver.conserve_mass(&solver.density, density_before, density_leaving);
    solver.conserve_mass(&solver.fuel, fuel_before, fuel_leaving);

    sync.run_phase(
        solver,
        options,
        OP_COMBUSTION,
        WorkerPhase::ApplyCombustion { delta_seconds },
        delta_seconds,
        0,
        false,
        coord_z_start,
        coord_z_end,
    );
}

fn main() {
    let mut header = Vec::with_capacity(HEADER_BYTES);
    if let Err(error) = io::stdin().lock().read_to_end(&mut header) {
        eprintln!("crucible-gas-sim: failed reading stdin: {error}");
        process::exit(1);
    }
    let options = match parse_header(&header) {
        Ok(parsed) => parsed,
        Err(message) => {
            eprintln!("crucible-gas-sim: {message}");
            process::exit(1);
        }
    };

    let started = Instant::now();
    let solver = GasSolver::new(&options);
    let worker_count = if solver.cell_count >= PARALLEL_CELL_THRESHOLD && solver.nz >= 12 {
        thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(4)
            .min(MAXIMUM_WORKERS)
            .min(solver.nz)
    } else {
        1
    };
    let sync = PhaseSync::new(worker_count);
    let step_seconds = 1.0 / (options.fps * (options.substeps as f64));
    let mut exit_code = 0;

    thread::scope(|scope| {
        for worker_index in 1..worker_count {
            let (z_start, z_end) = slice_range(solver.nz, worker_count, worker_index);
            let solver_ref = &solver;
            let options_ref = &options;
            let sync_ref = &sync;
            scope.spawn(move || {
                sync_ref.worker_loop(solver_ref, options_ref, z_start, z_end);
            });
        }

        let (coord_z_start, coord_z_end) = slice_range(solver.nz, worker_count, 0);
        let mut time = 0.0;
        let stdout = io::stdout();
        let mut writer = BufWriter::with_capacity(1 << 20, stdout.lock());
        let mut byte_buffer = Vec::with_capacity(solver.cell_count * 4);

        for frame in 0..options.frames {
            for _ in 0..options.substeps {
                run_step(
                    &solver,
                    &options,
                    &sync,
                    step_seconds,
                    time,
                    coord_z_start,
                    coord_z_end,
                );
                time += step_seconds;
            }
            let elapsed = started.elapsed().as_secs_f64();
            if elapsed > options.max_seconds {
                eprintln!(
                    "bakeGasSim: maxSeconds {} passed after {:.1} s at frame {} of {}; lower resolution, frames or substeps, or raise maxSeconds",
                    options.max_seconds,
                    elapsed,
                    frame + 1,
                    options.frames
                );
                exit_code = 2;
                break;
            }
            sync.run_phase(
                &solver,
                &options,
                OP_SNAPSHOT,
                WorkerPhase::PrepareSnapshot { frame_index: frame },
                0.0,
                frame,
                false,
                coord_z_start,
                coord_z_end,
            );
            if let Err(error) = solver.write_snapshot_output(&mut writer, &mut byte_buffer, &options)
            {
                eprintln!("crucible-gas-sim: failed writing frame {}: {error}", frame);
                exit_code = 1;
                break;
            }
        }

        if exit_code == 0 {
            if let Err(error) = writer.flush() {
                eprintln!("crucible-gas-sim: failed flushing stdout: {error}");
                exit_code = 1;
            }
        }
        sync.stop_workers();
    });

    if exit_code != 0 {
        process::exit(exit_code);
    }
}
