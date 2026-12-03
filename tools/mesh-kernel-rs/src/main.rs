#![forbid(unsafe_code)]

use std::env;
use std::io::{self, Read, Write};
use std::process;

fn main() {
    let arguments: Vec<String> = env::args().collect();
    if arguments.iter().any(|argument| argument == "--version") {
        println!("crucible-mesh-kernel {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    let mut input = Vec::new();
    if let Err(error) = io::stdin().read_to_end(&mut input) {
        eprintln!("crucible-mesh-kernel: failed reading stdin: {error}");
        process::exit(1);
    }
    let output = match crucible_mesh_kernel::dispatch_cmsh(&input) {
        Ok(bytes) => bytes,
        Err(message) => {
            eprintln!("crucible-mesh-kernel: {message}");
            crucible_mesh_kernel::codec::encode_error(&message)
        }
    };
    if let Err(error) = io::stdout().write_all(&output) {
        eprintln!("crucible-mesh-kernel: failed writing stdout: {error}");
        process::exit(1);
    }
}
