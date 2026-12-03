use std::alloc::{alloc as std_alloc, dealloc as std_dealloc, Layout};
use std::cell::RefCell;
use std::slice;

thread_local! {
    static LAST_OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn alloc(length: usize) -> *mut u8 {
    if length == 0 {
        return std::ptr::NonNull::<u8>::dangling().as_ptr();
    }
    let Ok(layout) = Layout::from_size_align(length, 8) else {
        return std::ptr::null_mut();
    };
    unsafe { std_alloc(layout) }
}

#[no_mangle]
pub extern "C" fn dealloc(pointer: *mut u8, length: usize) {
    if pointer.is_null() || length == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(length, 8) {
        unsafe { std_dealloc(pointer, layout) };
    }
}

#[no_mangle]
pub extern "C" fn exec_cmsh(pointer: *const u8, length: usize) -> u32 {
    if pointer.is_null() && length > 0 {
        LAST_OUTPUT.with(|cell| {
            *cell.borrow_mut() = crucible_mesh_kernel::codec::encode_error("Null input pointer.");
        });
        return 1;
    }
    let input = if length == 0 {
        &[]
    } else {
        unsafe { slice::from_raw_parts(pointer, length) }
    };
    let (status, output) = match crucible_mesh_kernel::dispatch_cmsh(input) {
        Ok(bytes) => (0u32, bytes),
        Err(message) => (1u32, crucible_mesh_kernel::codec::encode_error(&message)),
    };
    LAST_OUTPUT.with(|cell| {
        *cell.borrow_mut() = output;
    });
    status
}

#[no_mangle]
pub extern "C" fn out_ptr() -> *const u8 {
    LAST_OUTPUT.with(|cell| cell.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn out_len() -> usize {
    LAST_OUTPUT.with(|cell| cell.borrow().len())
}
