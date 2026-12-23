// Text ciphers. Internally everything works on arrays of code points.
import { UserError } from "./errors.js";
import { MT19937, unshuffleLikeNumpy } from "./mt19937.js";
import { codePoints, parseKey, reverseBits, textSeed } from "./keys.js";

export function fromCodePoints(cps) {
    let out = "";
    for (let i = 0; i < cps.length; i += 8192) {
        out += String.fromCodePoint(...cps.slice(i, i + 8192));
    }
    return out;
}

// ---- Characters outside Latin-1 -------------------------------------------------
// Vigenere, binary and the image carriers only have room for one byte per character, and
// the original code silently destroyed anything else (Urdu, emoji, curly quotes). Such text
// is now spread over its UTF-8 bytes first. Text that already fitted is left exactly alone,
// so its output still matches earlier versions.

export const toBytesIfNeeded = (cps, limit = 255) =>
    cps.some((c) => c > limit) ? Array.from(new TextEncoder().encode(fromCodePoints(cps))) : cps;

export function fromBytesIfNeeded(cps) {
    if (!cps.some((c) => c > 127) || cps.some((c) => c > 255)) return cps;
    try {
        const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
        return codePoints(decoder.decode(Uint8Array.from(cps)));
    } catch {
        return cps;
    }
}

// ---- Ciphers --------------------------------------------------------------------

const shift = (cps, key, direction) => cps.map((c, i) => {
    let n = c + direction * key[i % key.length];
    if (n >= 255) n %= 255;
    else if (n < 0) n = 255 - (-n % 255);
    return n === 0 ? 255 : n;
});

const scramble = (cps, key) =>
    Array.from(MT19937.fromUint32(textSeed(key)).shuffleLikeNumpy(Uint32Array.from(cps)));

const unscramble = (cps, key) =>
    Array.from(unshuffleLikeNumpy(Uint32Array.from(cps), textSeed(key)));

const xor = (cps, key) => {
    const stream = key.map(reverseBits);
    return cps.map((c, i) => c ^ stream[i % stream.length]);
};

const toBinary = (cps) => codePoints(cps.map((c) => c.toString(2).padStart(8, "0")).join(" "));

function fromBinary(cps) {
    const bits = fromCodePoints(cps).replace(/[\s,]/g, "");
    if (/[^01]/.test(bits)) throw new UserError("Binary can only contain 0s and 1s.");
    if (bits.length % 8) {
        const missing = 8 - (bits.length % 8);
        throw new UserError(`Each character needs 8 digits. The last one is ${missing} short.`);
    }
    return (bits.match(/.{8}/g) || []).map((b) => parseInt(b, 2));
}

export const CIPHERS = {
    vigenere: { encrypt: (t, k) => shift(t, k, 1), decrypt: (t, k) => shift(t, k, -1) },
    vigenere_plus: {
        encrypt: (t, k) => shift(scramble(t, k), k, 1),
        decrypt: (t, k) => unscramble(shift(t, k, -1), k),
    },
    scramble: { encrypt: scramble, decrypt: unscramble },
    xor: { encrypt: xor, decrypt: xor },
    binary: { encrypt: toBinary, decrypt: fromBinary, keyless: true },
};

// Largest code point each cipher carries by itself. Scramble only moves characters around.
const LIMIT = { vigenere: 255, vigenere_plus: 255, binary: 255, xor: 0xffff, scramble: Infinity };

// ---- Paste-safe wrapping ----------------------------------------------------------
// Shifted and XORed text is full of control characters that text boxes and chat apps drop
// or rewrite, which makes it undecryptable. Wrapping it in Base64 lets it survive.

const ARMOR = "enc:";

export function armor(raw) {
    let binary = "";
    for (const byte of new TextEncoder().encode(raw)) binary += String.fromCharCode(byte);
    return ARMOR + btoa(binary);
}

export function unarmor(text) {
    const compact = text.trim();
    if (!compact.startsWith(ARMOR)) return text;
    try {
        const binary = atob(compact.slice(ARMOR.length).replace(/\s/g, ""));
        return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
            .decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
    } catch {
        throw new UserError("Part of this encrypted text is missing or changed. Copy all of it, including “enc:”.");
    }
}

// ---- Public API ---------------------------------------------------------------------

const keyFor = (cipher, key) => (CIPHERS[cipher].keyless ? null : parseKey(key));

export function encryptText(text, key, cipher) {
    const cps = toBytesIfNeeded(codePoints(text), LIMIT[cipher]);
    return fromCodePoints(CIPHERS[cipher].encrypt(cps, keyFor(cipher, key)));
}

export function decryptText(text, key, cipher) {
    const cps = CIPHERS[cipher].decrypt(codePoints(unarmor(text)), keyFor(cipher, key));
    return fromCodePoints(cipher === "scramble" ? cps : fromBytesIfNeeded(cps));
}
