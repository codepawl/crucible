#![forbid(unsafe_code)]

//! Clean-room geometry and topology kernel for Crucible.
//! Zero external dependencies; compiles to both native CLI and wasm32-unknown-unknown.

pub mod bevel;
pub mod bmesh;
pub mod bvh;
pub mod codec;
pub mod decimate;
pub mod deform;
pub mod normals;
pub mod remesh;
pub mod sculpt;
pub mod soup_field;
pub mod subdivide;
pub mod uv;
pub mod weld;

pub use codec::dispatch_cmsh;
