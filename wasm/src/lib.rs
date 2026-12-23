//! One 1 MiB block at a time, in one shared buffer. Headers, RSA and padding stay in JavaScript.
use std::cell::RefCell;

use enigmatrix_core::{BLOCK_SIZE, Cipher, Direction, Workspace};

struct Engine {
    buffer: Vec<u8>,
    cipher: Option<(Cipher, Workspace)>,
}

thread_local! {
    static ENGINE: RefCell<Engine> = RefCell::new(Engine { buffer: vec![0; BLOCK_SIZE], cipher: None });
}

/// Where JavaScript puts the key or a block, and reads the result.
#[unsafe(no_mangle)]
pub extern "C" fn buffer() -> *mut u8 {
    ENGINE.with_borrow_mut(|e| e.buffer.as_mut_ptr())
}

/// Use the first `len` bytes of the buffer as the key.
#[unsafe(no_mangle)]
pub extern "C" fn set_key(len: usize) {
    ENGINE.with_borrow_mut(|e| {
        let cipher = Cipher::new(&e.buffer[..len]);
        let workspace = cipher.workspace(1);
        e.cipher = Some((cipher, workspace));
    });
}

/// Encrypt or decrypt the block in the buffer.
#[unsafe(no_mangle)]
pub extern "C" fn transform(index: u32, decrypt: bool) {
    ENGINE.with_borrow_mut(|e| {
        let (cipher, workspace) = e.cipher.as_mut().expect("set_key comes first");
        let direction = if decrypt { Direction::Decrypt } else { Direction::Encrypt };
        cipher.process(direction, index.into(), &mut e.buffer, workspace);
    });
}

/// The RSA code that needs random numbers isn't used here, so there's no source of them.
#[unsafe(no_mangle)]
unsafe extern "Rust" fn __getrandom_v03_custom(_: *mut u8, _: usize) -> Result<(), getrandom::Error> {
    Err(getrandom::Error::UNSUPPORTED)
}
