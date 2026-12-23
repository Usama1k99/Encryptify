// Image ciphers. An image is { width, height, rgb } with 3 bytes per pixel.
import { UserError } from "./errors.js";
import { MT19937, unshuffleLikeNumpy } from "./mt19937.js";
import { codePoints, imageSeed, legacyImageSeed, parseKey, reverseBits } from "./keys.js";
import { CIPHERS, fromBytesIfNeeded, fromCodePoints, toBytesIfNeeded } from "./text.js";

// ==================== Encrypt a picture ====================

function xorBytes(rgb, key) {
    const stream = Uint8Array.from(key, reverseBits);
    const out = new Uint8Array(rgb.length);
    for (let i = 0, k = 0; i < rgb.length; i++) {
        out[i] = rgb[i] ^ stream[k];
        if (++k === stream.length) k = 0;
    }
    return out;
}

const shuffle = (rgb, seed) => MT19937.fromUint32(seed).shuffleLikeNumpy(rgb.slice());

// full: scramble then XOR. legacy: the same with the first release's seed formula.
export function encryptImage(image, keyText, mode) {
    const key = parseKey(keyText);
    let { rgb } = image;
    if (mode !== "xor") rgb = shuffle(rgb, mode === "legacy" ? legacyImageSeed(key) : imageSeed(key));
    if (mode !== "scramble") rgb = xorBytes(rgb, key);
    return { ...image, rgb };
}

export function decryptImage(image, keyText, mode) {
    const key = parseKey(keyText);
    let { rgb } = image;
    if (mode !== "scramble") rgb = xorBytes(rgb, key);
    if (mode !== "xor") rgb = unshuffleLikeNumpy(rgb, mode === "legacy" ? legacyImageSeed(key) : imageSeed(key));
    return { ...image, rgb };
}

// ==================== Marker text around hidden messages ====================

function wrap(message, signature, cipher, key) {
    const cps = toBytesIfNeeded(codePoints(`${signature} ${message} ${signature}`));
    return CIPHERS[cipher].encrypt(cps, key);
}

// Returns null when the markers aren't there, which means the key is wrong.
function unwrap(cps, signature, cipher, key) {
    let text;
    try {
        text = fromCodePoints(fromBytesIfNeeded(CIPHERS[cipher].decrypt(cps, key)));
    } catch {
        return null;
    }
    const start = `${signature} `;
    const end = ` ${signature}`;
    return text.startsWith(start) && text.endsWith(end) && text.length >= start.length + end.length
        ? text.slice(start.length, -end.length)
        : null;
}

// ==================== Hide a message in a photo (Steganos) ====================
// Each character takes 3 pixels = 9 channel values: 8 bits, then a "this was the last one" flag.
// A bit is stored as odd (1) or even (0). Pixel (0,0) records the scan direction and whether
// a key is needed.

const STEG_SIGNATURE = "Signature-Text-To-Be-Used-In-Steganos-To-Detect-Encoding";
const STEG_PREFIX = "Steganos-Prefix-Text";
const NOTHING_HIDDEN = "No hidden message found in this image. If it was sent through a chat app, ask for the original PNG.";

const setParity = (v, bit) => (v % 2 === bit ? v : bit ? v + 1 : v - 1);

// Position n along the scan to a byte offset. Direction 0 runs down columns, 1 along rows.
const scanner = ({ width, height }, direction) => (n) =>
    3 * (direction === 0 ? (n % height) * width + Math.floor(n / height) : n);

const builtInKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)));

export function stegCapacity({ width, height }, { cipher, withKey }) {
    const overhead = STEG_PREFIX.length + cipher.length + 4 + 2 * STEG_SIGNATURE.length + 2;
    // A built-in key is stored as text: up to 16 numbers of 3 digits and 15 commas.
    return Math.max(0, Math.floor((width * height - 1) / 3) - overhead - (withKey ? 0 : 63));
}

export function hideMessage(image, message, keyText, cipher, direction = Math.random() < 0.5 ? 0 : 1) {
    const locked = Boolean(keyText);
    const key = locked ? parseKey(keyText) : builtInKey();
    const payload = [
        ...codePoints(`${STEG_PREFIX}::${cipher}::`),
        ...wrap(message, STEG_SIGNATURE, cipher, key),
    ];
    const streams = locked ? [payload] : [codePoints(key.join(",")), payload];
    const needed = 1 + 3 * streams.reduce((n, s) => n + s.length, 0);
    if (needed > image.width * image.height) {
        throw new UserError("This message doesn’t fit in this photo. Shorten it, or choose a larger photo.", "TOO_LONG");
    }

    const rgb = image.rgb.slice();
    const at = scanner(image, direction);
    [direction, locked ? 1 : 0, locked ? 1 : 0].forEach((bit, c) => { rgb[c] = setParity(rgb[c], bit); });

    let pixel = 1;
    for (const stream of streams) {
        stream.forEach((char, index) => {
            const last = index === stream.length - 1 ? 1 : 0;
            for (let i = 0; i < 9; i++) {
                const o = at(pixel + Math.floor(i / 3)) + (i % 3);
                rgb[o] = setParity(rgb[o], i === 8 ? last : (char >> (7 - i)) & 1);
            }
            pixel += 3;
        });
    }
    return { ...image, rgb };
}

export function readMessage(image, keyText) {
    const { rgb } = image;
    const total = image.width * image.height;
    const nothing = () => new UserError(NOTHING_HIDDEN, "NOTHING_HIDDEN");
    const [direction, locked, lockedAgain] = [rgb[0] % 2, rgb[1] % 2, rgb[2] % 2];
    if (locked !== lockedAgain) throw nothing();

    const at = scanner(image, direction);
    let pixel = 1;
    // `accept` lets us give up at the first character that can't belong to a message.
    const readStream = (accept) => {
        const chars = [];
        for (;;) {
            if (pixel + 3 > total) throw nothing();
            let char = 0;
            for (let i = 0; i < 8; i++) char = (char << 1) | (rgb[at(pixel + Math.floor(i / 3)) + (i % 3)] % 2);
            const last = rgb[at(pixel + 2) + 2] % 2;
            if (!accept(char, chars.length)) throw nothing();
            chars.push(char);
            pixel += 3;
            if (last) return chars;
        }
    };

    const stored = locked ? null : fromCodePoints(readStream((c) => c === 44 || (c >= 48 && c <= 57)));
    const chars = readStream((c, i) => i >= STEG_PREFIX.length || c === STEG_PREFIX.charCodeAt(i));
    if (chars.length <= STEG_PREFIX.length) throw nothing();

    let body = chars.slice(STEG_PREFIX.length);
    let cipher = "vigenere";
    const tag = /^::(\w+)::/.exec(fromCodePoints(body.slice(0, 24)));
    if (tag && CIPHERS[tag[1]]) {
        cipher = tag[1];
        body = body.slice(tag[0].length);
    }
    if (locked && !keyText) throw new UserError("This message is locked. Enter the key to read it.", "NO_KEY");

    const message = unwrap(body, STEG_SIGNATURE, cipher, parseKey(locked ? keyText : `[${stored}]`));
    if (message === null) throw new UserError("There’s a message in here, but this key doesn’t open it.", "WRONG_KEY");
    return message;
}

// ==================== Turn text into an image (PicIt) ====================
// A square canvas with three characters per pixel. The corners and their neighbours hold the
// text length, start position, direction and cipher number, then the whole canvas is scrambled.

const PICIT_SIGNATURE = "PicIt-Signature-Text-To-Insert-With-Text-And-To-Check-Correctness-Of-The-Key";
const PICIT_CIPHERS = { 1: "vigenere", 2: "scramble", 3: "xor", 4: "binary", 5: "vigenere_plus" };
const PICIT_MAX_SIDE = 2360;

function picitCells(side, direction, fromRow, fromCol, visit) {
    const last = side - 1;
    const reserved = new Set([0, 1, side, last, last * side, last * side + last]);
    for (let i = fromRow, j = fromCol; i < side; i++, j = 0) {
        for (; j < side; j++) {
            const cell = direction === 0 ? j * side + i : i * side + j;
            if (!reserved.has(cell) && visit(cell, i, j) === false) return;
        }
    }
}

export function textToImage(message, keyText, cipher, direction = Math.random() < 0.5 ? 0 : 1) {
    const key = parseKey(keyText);
    const chars = wrap(message, PICIT_SIGNATURE, cipher, key);
    const pixels = Math.ceil(chars.length / 3);
    const side = Math.ceil(Math.sqrt(6 + pixels + Math.ceil(key.length / 3)));
    if (side > PICIT_MAX_SIDE) {
        throw new UserError("This text is too long for one image. Split it into smaller parts.", "TOO_LONG");
    }

    const rgb = new Uint8Array(side * side * 3);
    const put = (x, y, values) => rgb.set(values, (y * side + x) * 3);
    const last = side - 1;
    const code = Number(Object.keys(PICIT_CIPHERS).find((n) => PICIT_CIPHERS[n] === cipher));
    put(0, 1, [1, code, 0]);
    put(1, 0, [1, code, 0]);
    put(0, 0, [chars.length >> 16, (chars.length >> 8) & 255, chars.length & 255]);
    put(last, last, [0, direction, 0]);

    let written = 0;
    picitCells(side, direction, 0, 0, (cell, i, j) => {
        if (written === 0) {
            const filler = Math.floor(Math.random() * 256);
            put(0, last, direction === 0 ? [i, filler, j] : [j, filler, i]);
        }
        for (let c = 0; c < 3; c++) rgb[cell * 3 + c] = chars[written * 3 + c] ?? 0;
        return ++written < pixels;
    });
    return { width: side, height: side, rgb: shuffle(rgb, imageSeed(key)) };
}

// 90 degrees counter-clockwise
function rotate({ width: side, rgb }) {
    const out = new Uint8Array(rgb.length);
    for (let y = 0; y < side; y++) {
        for (let x = 0; x < side; x++) {
            const from = (x * side + (side - 1 - y)) * 3;
            const to = (y * side + x) * 3;
            out[to] = rgb[from]; out[to + 1] = rgb[from + 1]; out[to + 2] = rgb[from + 2];
        }
    }
    return { width: side, height: side, rgb: out };
}

function readPicit({ width: side, rgb: scrambled }, key) {
    const rgb = unshuffleLikeNumpy(scrambled, imageSeed(key));
    const get = (x, y) => rgb.subarray((y * side + x) * 3, (y * side + x) * 3 + 3);
    const last = side - 1;
    const flags = get(0, 1);
    if (flags.some((v, i) => v !== get(1, 0)[i])) return null;

    const [hi, mid, lo] = get(0, 0);
    const length = (hi << 16) | (mid << 8) | lo;
    if (!length || length > rgb.length) return null;
    const direction = get(last, last)[1];
    const [a, , b] = get(0, last);
    const [row, col] = direction === 1 ? [b, a] : [a, b];

    const chars = [];
    picitCells(side, direction, row, col, (cell) => {
        chars.push(rgb[cell * 3], rgb[cell * 3 + 1], rgb[cell * 3 + 2]);
        return chars.length < length;
    });
    return unwrap(chars.slice(0, length), PICIT_SIGNATURE, PICIT_CIPHERS[flags[1]] || "vigenere", key);
}

export function imageToText(image, keyText) {
    if (image.width !== image.height) {
        throw new UserError("This isn’t a text image. Those are always square.", "NOT_PICIT");
    }
    const key = parseKey(keyText);
    // It may have been turned on its side along the way.
    for (let turn = 0, current = image; turn < 4; turn++, current = rotate(current)) {
        const message = readPicit(current, key);
        if (message !== null) return message;
    }
    throw new UserError("This key doesn’t open this image. Check the key, and that the PNG is the original file.", "WRONG_KEY");
}
