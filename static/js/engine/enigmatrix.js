// The Enigmatrix file cipher (.emx), one 1 MiB block at a time.
// Blocks don't depend on each other, so they can run on every core and in any order.
import { UserError } from "./errors.js";
import { MT19937 } from "./mt19937.js";
import { expandChain, sha512 } from "./sha512.js";

export const BLOCK_SIZE = 1024 * 1024;
const SIDE = 1024;
const SWAPS = 512;

const toBigInt = (bytes) => bytes.reduce((n, b) => (n << 8n) | BigInt(b), 0n);

function concat(...arrays) {
    const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
    let offset = 0;
    for (const a of arrays) { out.set(a, offset); offset += a.length; }
    return out;
}

// Everything that depends on the key alone: which steps run, in what order, and the
// row/column permutation. Row and column swaps commute, so the 1,024 swaps collapse into
// two lookup tables.
export function makePlan(rawKey) {
    const hash = sha512(rawKey);
    const [p1, p2, p3, p4] = [0, 16, 32, 48].map((i) => toBigInt(hash.subarray(i, i + 16)));

    const steps = MT19937.fromBigInt(p1 ^ p3).shuffleLikePython(["permutation", "xor", "modular"]);

    const rng = MT19937.fromBigInt(p2 ^ p4);
    const table = () => {
        const swaps = Array.from({ length: SWAPS }, () => [rng.randBelow(SIDE), rng.randBelow(SIDE)]);
        const order = Uint16Array.from({ length: SIDE }, (_, i) => i);
        for (const [i, j] of swaps) [order[i], order[j]] = [order[j], order[i]];
        return order;
    };
    const rows = table();
    const cols = table();
    const [firstMod] = rng.shuffleLikePython(["add", "sub"]);

    return { rawKey, hash, steps, rows, cols, sign: firstMod === "add" ? 1 : -1 };
}

function subkey(plan, index) {
    const indexBytes = new Uint8Array(8);
    new DataView(indexBytes.buffer).setBigUint64(0, BigInt(index));
    const seed = sha512(concat(plan.hash, plan.rawKey, indexBytes));
    return expandChain(concat(seed, plan.rawKey), BLOCK_SIZE);
}

export function transformBlock(plan, index, input, decrypt) {
    const key = subkey(plan, index);
    const { rows, cols } = plan;
    let block = input;

    for (const step of decrypt ? [...plan.steps].reverse() : plan.steps) {
        const out = new Uint8Array(BLOCK_SIZE);
        if (step === "xor") {
            for (let i = 0; i < BLOCK_SIZE; i++) out[i] = block[i] ^ key[i];
        } else if (step === "modular") {
            // Add the subkey and subtract its transpose, or the reverse.
            const sign = decrypt ? -plan.sign : plan.sign;
            for (let r = 0, i = 0; r < SIDE; r++) {
                for (let c = 0; c < SIDE; c++, i++) {
                    out[i] = block[i] + sign * (key[i] - key[c * SIDE + r]);
                }
            }
        } else {
            for (let r = 0, i = 0; r < SIDE; r++) {
                const from = rows[r] * SIDE;
                if (decrypt) for (let c = 0; c < SIDE; c++, i++) out[from + cols[c]] = block[i];
                else for (let c = 0; c < SIDE; c++, i++) out[i] = block[from + cols[c]];
            }
        }
        block = out;
    }
    return block;
}

// ---- Header: flag(1) [ keyLength(4) wrappedKey ] lastBlockSize(8), little-endian ----

export function packHeader(lastBlockSize, wrappedKey) {
    const tail = new Uint8Array(8);
    new DataView(tail.buffer).setBigUint64(0, BigInt(lastBlockSize), true);
    if (!wrappedKey) return concat(Uint8Array.of(0), tail);
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, wrappedKey.length, true);
    return concat(Uint8Array.of(1), length, wrappedKey, tail);
}

// Enough bytes to hold any real header (a 16,384-bit RSA key wraps to 2,048 bytes).
export const MAX_HEADER = 1 + 4 + 2048 + 8;

export function readHeader(bytes, fileSize) {
    const bad = () => new UserError("This isn’t an Enigmatrix file, or it’s damaged. Choose a file that ends in .emx.", "NOT_EMX");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 9 || bytes[0] > 1) throw bad();
    let offset = 1;
    let wrappedKey = null;
    if (bytes[0] === 1) {
        const length = view.getUint32(1, true);
        if (length > 2048 || bytes.length < 13 + length) throw bad();
        wrappedKey = bytes.slice(5, 5 + length);
        offset = 5 + length;
    }
    const lastBlockSize = Number(view.getBigUint64(offset, true));
    const headerSize = offset + 8;
    const body = fileSize - headerSize;
    if (body <= 0 || body % BLOCK_SIZE || lastBlockSize >= BLOCK_SIZE) throw bad();
    return { wrappedKey, lastBlockSize, headerSize, blocks: body / BLOCK_SIZE };
}

// The last block is padded with zeros before encryption. If they don't come back as zeros
// the key is wrong. The original code never checked, and returned garbage as a success.
export function paddingIntact(block, lastBlockSize) {
    if (!lastBlockSize) return true;
    for (let i = lastBlockSize; i < BLOCK_SIZE; i++) if (block[i]) return false;
    return true;
}
