//! The engine for one file at a time, with everything passed through one shared buffer.
//!
//! JavaScript puts something in [`buffer`] and calls a function with its length. Results are
//! left in the buffer too. A function that returns a length returns -1 for an error, and then
//! [`error`] tells which. JavaScript slices the file, so no more than one run of blocks is in
//! memory.
use std::cell::RefCell;

use enigmatrix_core::{
    Direction, Error, FileCipher, Format, Header, Info, PrivateKey, PublicKey, Result, Secret, Workspace,
};

#[derive(Default)]
struct Engine {
    buffer: Vec<u8>,
    file: Option<FileCipher>,
    work: Workspace,
    error: Option<Error>,
}

impl Engine {
    /// Take the first bytes of the buffer out of it.
    fn take(&mut self, len: usize) -> Vec<u8> {
        self.buffer.drain(..len).collect()
    }

    fn give(&mut self, bytes: &[u8]) -> i32 {
        self.buffer.clear();
        self.buffer.extend(bytes);
        bytes.len() as i32
    }

    fn file(&self) -> &FileCipher {
        self.file.as_ref().expect("a file was opened")
    }

    fn or_error(&mut self, result: Result<i32>) -> i32 {
        result.unwrap_or_else(|error| {
            self.error = Some(error);
            -1
        })
    }
}

thread_local! {
    static ENGINE: RefCell<Engine> = RefCell::default();
}

#[link(wasm_import_module = "env")]
unsafe extern "C" {
    /// JavaScript fills these bytes with random ones, because WebAssembly can't make any.
    /// Returns false if it has none.
    fn random(to: *mut u8, len: usize) -> bool;
}

fn with<T>(job: impl FnOnce(&mut Engine) -> T) -> T {
    ENGINE.with_borrow_mut(job)
}

/// Room for `len` bytes. Its address can change with every call to any function.
#[unsafe(no_mangle)]
pub extern "C" fn buffer(len: usize) -> *mut u8 {
    with(|e| {
        e.buffer.resize(len, 0);
        e.buffer.as_mut_ptr()
    })
}

/// Where the result of the last function is.
#[unsafe(no_mangle)]
pub extern "C" fn result() -> *const u8 {
    with(|e| e.buffer.as_ptr())
}

/// Leave the code of the last error in the buffer.
#[unsafe(no_mangle)]
pub extern "C" fn error() -> i32 {
    with(|e| {
        let code = e.error.as_ref().map_or("", Error::code);
        e.give(code.as_bytes())
    })
}

/// Look at the start of a file with `size` bytes. 1 if it needs a private key, and 0 if not.
#[unsafe(no_mangle)]
pub extern "C" fn inspect(len: usize, size: f64) -> i32 {
    with(|e| {
        let info = info(&e.take(len), size).map(|info| info.needs_private_key().into());
        e.or_error(info)
    })
}

/// Start a new file with `size` bytes. The buffer has the password, or the PEM text of a
/// public key. Leaves the header there.
///
/// The same [`random`] bytes give the same header and keys. So several workers can each do a
/// part of one file, but the bytes must never be used for another.
#[unsafe(no_mangle)]
pub extern "C" fn encrypt(secret: usize, rsa: bool, size: f64, format: u32) -> i32 {
    with(|e| {
        let secret = e.take(secret);
        let format = Format::from_number(format.into()).expect("a format that exists");
        let file = (|| {
            let rsa = if rsa { Some(PublicKey::from_pem(&String::from_utf8_lossy(&secret))?) } else { None };
            FileCipher::encrypt(size as u64, &secret, rsa.as_ref(), format)
        })();
        let header = file.map(|file| {
            let header = file.header().to_bytes();
            e.file = Some(file);
            e.give(&header)
        });
        e.or_error(header)
    })
}

/// Open a file with `size` bytes. The buffer has its start, then the password or the PEM text
/// of a private key. Returns 1 if damage and a wrong password will be noticed, and 0 for
/// files of format 1.
#[unsafe(no_mangle)]
pub extern "C" fn decrypt(start: usize, secret: usize, rsa: bool, size: f64) -> i32 {
    with(|e| {
        let (start, secret) = (e.take(start), e.take(secret));
        let file = (|| {
            let info = info(&start, size)?;
            if rsa {
                let key = PrivateKey::from_pem(&String::from_utf8_lossy(&secret))?;
                FileCipher::decrypt(&info, Secret::PrivateKey(&key))
            } else {
                FileCipher::decrypt(&info, Secret::Key(&secret))
            }
        })();
        let trusted = file.map(|file| e.file.insert(file).trusted().into());
        e.or_error(trusted)
    })
}

fn info(start: &[u8], size: f64) -> Result<Info> {
    Info::new(Header::read(&mut &start[..])?, size as u64)
}

#[unsafe(no_mangle)]
pub extern "C" fn blocks() -> f64 {
    with(|e| e.file().blocks() as f64)
}

/// Bytes of the original in each block but the last.
#[unsafe(no_mangle)]
pub extern "C" fn block_size() -> usize {
    with(|e| e.file().block_size())
}

/// Where a block starts in the encrypted file.
#[unsafe(no_mangle)]
pub extern "C" fn offset(block: f64) -> f64 {
    with(|e| e.file().offset(block as u64) as f64)
}

/// Whether [`check_last_block`] can tell anything about this file.
#[unsafe(no_mangle)]
pub extern "C" fn last_block_tells() -> bool {
    with(|e| e.file().last_block_tells())
}

/// Find a wrong password in a file of format 1 by its last block, which is in the buffer.
#[unsafe(no_mangle)]
pub extern "C" fn check_last_block() -> i32 {
    with(|e| {
        let mut block = std::mem::take(&mut e.buffer);
        let checked = e.file().check_last_block(&mut block).map(|()| 0);
        e.or_error(checked)
    })
}

/// Encrypt or decrypt the blocks in the buffer, of which the first is `first`. Leaves only
/// what belongs in the output there.
#[unsafe(no_mangle)]
pub extern "C" fn process(first: f64, count: usize) -> i32 {
    with(|e| {
        let Engine { buffer, file, work, .. } = e;
        let file = file.as_ref().expect("a file was opened");
        let first = first as u64;
        let stored = (file.offset(first + count as u64) - file.offset(first)) as usize;
        let encrypting = file.direction() == Direction::Encrypt;
        if encrypting {
            // Make room for a tag after each block.
            let mut from = buffer.len();
            buffer.resize(stored, 0);
            for i in (0..count as u64).rev() {
                let len = file.plain_len(first + i);
                from -= len;
                let to = (file.offset(first + i) - file.offset(first)) as usize;
                buffer.copy_within(from..from + len, to);
            }
        }
        let mut len = stored;
        let done = file.process(first, &mut buffer[..stored], work);
        if !encrypting && done.is_ok() {
            len = 0;
            for i in 0..count as u64 {
                let from = (file.offset(first + i) - file.offset(first)) as usize;
                let plain = file.plain_len(first + i);
                buffer.copy_within(from..from + plain, len);
                len += plain;
            }
        }
        e.or_error(done.map(|()| len as i32))
    })
}

#[unsafe(no_mangle)]
unsafe extern "Rust" fn __getrandom_v03_custom(to: *mut u8, len: usize) -> core::result::Result<(), getrandom::Error> {
    // SAFETY: the caller has `len` bytes there.
    if unsafe { random(to, len) } { Ok(()) } else { Err(getrandom::Error::UNSUPPORTED) }
}
