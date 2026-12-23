// The Enigmatrix engine from wasm/src/lib.rs, which knows everything about .emx files.
// Each instance works on one file. Making a new one for the next gives the memory back and
// forgets the keys.
import { UserError } from "./errors.js";

const MESSAGES = {
    not_encrypted: ["This isn’t an Enigmatrix file, or it’s damaged. Choose a file that ends in .emx.", "NOT_EMX"],
    needs_newer_version: ["This file comes from a newer version of Enigmatrix than this page has. Reload the page and try again.", "TOO_NEW"],
    damaged: ["This file is damaged or incomplete, so nothing was decrypted. Try to get a fresh copy of it.", "DAMAGED"],
    wrong_password: ["That key doesn’t open this file. Check for typos, capitals and extra spaces.", "WRONG_KEY"],
    needs_password: ["This file was encrypted with a key, not for a key pair. Enter that key.", "NO_KEY"],
    needs_rsa_key: ["This file was encrypted with a public key, so it needs the matching private key.", "NO_KEY"],
    wrong_rsa_key: ["This private key doesn’t match the file. It was encrypted for a different key pair.", "WRONG_KEY"],
    bad_rsa_key: ["This RSA key can’t be used. It has to be a PEM key without a passphrase, of 2048 to 4096 bits.", "BAD_PEM"],
};

// Enough of a file to hold any header.
export const MAX_HEADER = 8192;

let compiled;

function compile() {
    compiled ??= import("./enigmatrix-wasm.js").then(({ default: code }) => {
        if (!globalThis.WebAssembly) {
            throw new UserError("This browser doesn’t allow WebAssembly, which the encryption needs. If Lockdown Mode is on, turn it off for this site, or use another browser.", "NO_WASM");
        }
        return WebAssembly.compile(Uint8Array.from(atob(code), (c) => c.charCodeAt(0)));
    });
    compiled.catch(() => { compiled = undefined; }); // so the next file tries again
    return compiled;
}

const utf8 = (text) => new TextEncoder().encode(text);

export class Engine {
    #wasm;
    #seed = null;

    static async load() {
        const engine = new Engine();
        const env = { random: (at, length) => engine.#random(at, length) };
        engine.#wasm = (await WebAssembly.instantiate(await compile(), { env })).exports;
        return engine;
    }

    #random(at, length) {
        // Looked up each time, because the old view stops working when the memory grows.
        const to = new Uint8Array(this.#wasm.memory.buffer, at, length);
        if (!this.#seed) crypto.getRandomValues(to);
        else if (this.#seed.length < length) return false;
        else {
            to.set(this.#seed.subarray(0, length));
            this.#seed = this.#seed.subarray(length);
        }
        return true;
    }

    #put(...parts) {
        let at = this.#wasm.buffer(parts.reduce((n, part) => n + part.length, 0));
        for (const part of parts) {
            new Uint8Array(this.#wasm.memory.buffer, at, part.length).set(part);
            at += part.length;
        }
    }

    #get(length) {
        return new Uint8Array(this.#wasm.memory.buffer, this.#wasm.result(), length).slice();
    }

    // What the engine's functions return: a number, or -1 for an error.
    #check(result) {
        if (result >= 0) return result;
        const code = new TextDecoder().decode(this.#get(this.#wasm.error()));
        throw code in MESSAGES ? new UserError(...MESSAGES[code]) : new Error(`Engine: ${code}`);
    }

    // `start` is the first MAX_HEADER bytes of a file with `size` bytes.
    needsPrivateKey(start, size) {
        this.#put(start);
        return this.#check(this.#wasm.inspect(start.length, size)) === 1;
    }

    // Starts a new file and returns its header. Engines given the same seed can each do some
    // of the blocks. A seed must be random, and never used for a second file.
    encrypt({ size, key, publicPem, seed, format = 2 }) {
        const secret = utf8(publicPem ?? key);
        this.#put(secret);
        this.#seed = seed;
        try {
            return this.#get(this.#check(this.#wasm.encrypt(secret.length, publicPem !== undefined, size, format)));
        } finally {
            this.#seed = null;
        }
    }

    // Returns whether the file has checks that notice any damage. Those made before version 4 don't.
    decrypt({ start, size, key, privatePem }) {
        const secret = utf8(privatePem ?? key);
        this.#put(start, secret);
        return this.#check(this.#wasm.decrypt(start.length, secret.length, privatePem !== undefined, size)) === 1;
    }

    get blocks() { return this.#wasm.blocks(); }
    get blockSize() { return this.#wasm.block_size(); }
    // Where a block starts in the encrypted file.
    offset(block) { return this.#wasm.offset(block); }

    // Files from before version 4 can only tell a wrong key by their last block.
    get lastBlockTells() { return Boolean(this.#wasm.last_block_tells()); }
    checkLastBlock(data) {
        this.#put(data);
        this.#check(this.#wasm.check_last_block());
    }

    // Encrypts or decrypts `count` whole blocks.
    process(first, count, data) {
        this.#put(data);
        return this.#get(this.#check(this.#wasm.process(first, count)));
    }
}
