// Lossless PNG reader and writer.
// Reading pixels back through a canvas isn't exact: colour profiles, premultiplied alpha and
// anti-fingerprinting noise (Brave, Firefox) can all change values, and one wrong bit ruins
// a hidden message. PNGs therefore never go through a canvas.
import { UserError } from "./errors.js";

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

export const isPng = (bytes) => SIGNATURE.every((b, i) => bytes[i] === b);

const pipe = async (parts, stream) =>
    new Uint8Array(await new Response(new Blob(parts).stream().pipeThrough(stream)).arrayBuffer());

function unfilter(data, offset, rows, stride, bpp) {
    let prev = new Uint8Array(stride);
    for (let y = 0; y < rows; y++) {
        const type = data[offset++];
        const row = data.subarray(offset, offset + stride);
        if (type === 1) {
            for (let i = bpp; i < stride; i++) row[i] += row[i - bpp];
        } else if (type === 2) {
            for (let i = 0; i < stride; i++) row[i] += prev[i];
        } else if (type === 3) {
            for (let i = 0; i < stride; i++) row[i] += ((i >= bpp ? row[i - bpp] : 0) + prev[i]) >> 1;
        } else if (type === 4) {
            for (let i = 0; i < stride; i++) {
                const a = i >= bpp ? row[i - bpp] : 0;
                const b = prev[i];
                const c = i >= bpp ? prev[i - bpp] : 0;
                const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
                row[i] += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
            }
        }
        prev = row;
        offset += stride;
    }
    return offset;
}

export async function decodePng(bytes) {
    const damaged = () => new UserError("This PNG is damaged and can’t be read.");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let header, palette, transparency;
    const idat = [];
    for (let p = 8; p + 12 <= bytes.length;) {
        const length = view.getUint32(p);
        const type = String.fromCharCode(...bytes.subarray(p + 4, p + 8));
        const body = bytes.subarray(p + 8, p + 8 + length);
        if (type === "IHDR") {
            header = {
                width: view.getUint32(p + 8), height: view.getUint32(p + 12),
                depth: body[8], color: body[9], interlaced: body[12] === 1,
            };
        } else if (type === "PLTE") palette = body;
        else if (type === "tRNS") transparency = body;
        else if (type === "IDAT") idat.push(body);
        else if (type === "IEND") break;
        p += 12 + length;
    }
    if (!header || !idat.length || !CHANNELS[header.color]) throw damaged();

    const { width, height, depth, color, interlaced } = header;
    const channels = CHANNELS[color];
    const bpp = Math.max(1, (channels * depth) >> 3);
    let raw;
    try {
        raw = await pipe(idat, new DecompressionStream("deflate"));
    } catch {
        throw damaged();
    }

    const rgb = new Uint8Array(width * height * 3);
    const max = (1 << Math.min(depth, 8)) - 1;
    let offset = 0;

    for (const [x0, y0, dx, dy] of interlaced ? ADAM7 : [[0, 0, 1, 1]]) {
        const w = Math.ceil((width - x0) / dx);
        const h = Math.ceil((height - y0) / dy);
        if (w <= 0 || h <= 0) continue;
        const stride = Math.ceil((w * channels * depth) / 8);
        const start = offset;
        if (raw.length < start + h * (stride + 1)) throw damaged();
        offset = unfilter(raw, offset, h, stride, bpp);

        for (let y = 0; y < h; y++) {
            const row = start + y * (stride + 1) + 1;
            let o = ((y0 + y * dy) * width + x0) * 3;
            if (color === 2 && depth === 8 && dx === 1) {
                rgb.set(raw.subarray(row, row + stride), o);
                continue;
            }
            for (let x = 0; x < w; x++, o += dx * 3) {
                const sample = (c) => {
                    const n = x * channels + c;
                    if (depth === 8) return raw[row + n];
                    if (depth === 16) return raw[row + n * 2];
                    return (raw[row + ((n * depth) >> 3)] >> (8 - depth - ((n * depth) & 7))) & max;
                };
                let r, g, b, alpha = 255;
                if (color === 3) {
                    const i = sample(0);
                    [r, g, b] = [palette[i * 3], palette[i * 3 + 1], palette[i * 3 + 2]];
                    if (transparency && i < transparency.length) alpha = transparency[i];
                } else if (channels <= 2) {
                    r = g = b = depth < 8 ? (sample(0) * 255) / max : sample(0);
                    if (channels === 2) alpha = sample(1);
                } else {
                    [r, g, b] = [sample(0), sample(1), sample(2)];
                    if (channels === 4) alpha = sample(3);
                }
                if (alpha !== 255) {
                    // Transparent areas become white, since the output has no alpha channel.
                    const over = (v) => Math.round((v * alpha + 255 * (255 - alpha)) / 255);
                    [r, g, b] = [over(r), over(g), over(b)];
                }
                rgb[o] = r; rgb[o + 1] = g; rgb[o + 2] = b;
            }
        }
    }
    return { width, height, rgb };
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n;
});

function chunk(type, body) {
    const out = new Uint8Array(12 + body.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, body.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    let crc = 0xffffffff;
    for (let i = 4; i < 8 + body.length; i++) crc = CRC[(crc ^ out[i]) & 255] ^ (crc >>> 8);
    view.setUint32(8 + body.length, ~crc);
    return out;
}

// Per row, keep whichever of None/Sub/Up/Paeth has the smallest residual. Noise doesn't
// compress under any filter, so callers skip the search for it.
function filterRows({ width, height, rgb }, noise) {
    const stride = width * 3;
    const out = new Uint8Array(height * (stride + 1));
    const tries = [0, 1, 2, 4].map((type) => ({ type, row: new Uint8Array(stride) }));
    const blank = new Uint8Array(stride);
    for (let y = 0; y < height; y++) {
        const cur = rgb.subarray(y * stride, (y + 1) * stride);
        const at = y * (stride + 1);
        if (noise) { out.set(cur, at + 1); continue; }
        const up = y ? rgb.subarray((y - 1) * stride, y * stride) : blank;
        let best = null, bestCost = Infinity;
        for (const t of tries) {
            const { type, row } = t;
            let cost = 0;
            for (let i = 0; i < stride; i++) {
                const a = i >= 3 ? cur[i - 3] : 0;
                let predicted = 0;
                if (type === 1) predicted = a;
                else if (type === 2) predicted = up[i];
                else if (type === 4) {
                    const b = up[i], c = i >= 3 ? up[i - 3] : 0;
                    const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
                    predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
                }
                const v = (cur[i] - predicted) & 255;
                row[i] = v;
                cost += v < 128 ? v : 256 - v;
            }
            if (cost < bestCost) { best = t; bestCost = cost; }
        }
        out[at] = best.type;
        out.set(best.row, at + 1);
    }
    return out;
}

export async function encodePng(image, { noise = false } = {}) {
    const ihdr = new Uint8Array(13);
    const view = new DataView(ihdr.buffer);
    view.setUint32(0, image.width);
    view.setUint32(4, image.height);
    ihdr.set([8, 2, 0, 0, 0], 8);
    const idat = await pipe([filterRows(image, noise)], new CompressionStream("deflate"));
    return new Blob(
        [Uint8Array.from(SIGNATURE), chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))],
        { type: "image/png" },
    );
}
