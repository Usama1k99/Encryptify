// How a typed key becomes numbers. Mirrors get_key / get_seed / get_image_seed in pycore.
import { UserError } from "./errors.js";

export const codePoints = (str) => Array.from(str, (c) => c.codePointAt(0));

const INT_LIST = /^\s*\[\s*-?(?:0|[1-9]\d*)(?:\s*,\s*-?(?:0|[1-9]\d*))*\s*\]\s*$/;

// Normally each character is one key byte. A key written as a JSON list ("[12, 200, 7]")
// is taken as the bytes themselves; Steganos stores its built-in keys that way.
export function parseKey(key) {
    if (Array.isArray(key)) return key;
    if (!key || !key.trim()) throw new UserError("Enter a key.", "NO_KEY");
    if (INT_LIST.test(key)) {
        return key.match(/-?\d+/g).map((n) => Number(((BigInt(n) % 256n) + 256n) % 256n));
    }
    return codePoints(key).map((c) => c % 256);
}

export function reverseBits(byte) {
    let out = 0;
    for (let i = 0; i < 8; i++) out |= ((byte >> i) & 1) << (7 - i);
    return out;
}

// The folded value grows with every odd*odd step, so this needs arbitrary precision.
function fold(bytes) {
    let a = BigInt(bytes[0]);
    for (let i = 1; i < bytes.length; i++) {
        const b = BigInt(bytes[i]);
        const aEven = (a & 1n) === 0n;
        const bEven = (b & 1n) === 0n;
        if (aEven && bEven) a = 2n * a + b;
        else if (aEven) a = 2n * b + a;
        else if (bEven) a = (b + a) / a;
        else a = a * b + (b > a ? b - a : a - b) / a;
    }
    return a;
}

const sum = (bytes) => bytes.reduce((t, b) => t + b, 0);
const toSeed = (big, extra) => Number((big + BigInt(extra)) & 0xffffffffn);

export const textSeed = (key) => toSeed(fold(key), Math.floor(sum(key) / key.length));

export function imageSeed(key) {
    const total = sum(key);
    return toSeed(fold([...key].reverse()), total * key.length + total);
}

// Seed formula used by the first web release, kept so its images still open.
export const legacyImageSeed = (key) =>
    toSeed(fold([...key].reverse()), Math.floor(sum(key) / key.length));
