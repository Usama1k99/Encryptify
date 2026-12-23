// The page's side of the engine: a small pool of workers, started on first use.
import { UserError } from "./engine/errors.js";
import { BLOCK_SIZE, MAX_HEADER, packHeader, readHeader } from "./engine/enigmatrix.js";
import { unwrapKey, wrapKey } from "./engine/rsa.js";

const MAX_WORKERS = Math.min(Math.max((navigator.hardwareConcurrency || 2) - 1, 1), 8);
const pool = [];
const queue = [];
let nextId = 0;

function startWorker() {
    const worker = new Worker(new URL("./engine/worker.js", import.meta.url), { type: "module" });
    const slot = { worker, task: null };
    const settle = (method, value) => {
        const { task } = slot;
        slot.task = null;
        task?.[method](value);
        pump();
    };
    worker.onmessage = ({ data: { result, error } }) => {
        if (!error) settle("resolve", result);
        else if (error.code === "UNEXPECTED") settle("reject", new Error(error.message));
        else settle("reject", new UserError(error.message, error.code));
    };
    worker.onerror = (event) => {
        // The worker failed to load or ran out of memory. Drop it so the next job gets a new one.
        event.preventDefault();
        pool.splice(pool.indexOf(slot), 1);
        worker.terminate();
        settle("reject", new Error(event.message || "Worker stopped"));
    };
    pool.push(slot);
    return slot;
}

function pump() {
    while (queue.length) {
        const slot = pool.find((s) => !s.task) || (pool.length < MAX_WORKERS && startWorker());
        if (!slot) return;
        slot.task = queue.shift();
        slot.worker.postMessage(slot.task.message);
    }
}

function run(job, payload) {
    return new Promise((resolve, reject) => {
        queue.push({ message: { id: ++nextId, job, payload }, resolve, reject });
        pump();
    });
}

// ---- Files ------------------------------------------------------------------------
// The file is read one block at a time and never held in memory whole, so its size is
// limited by free disk space instead of RAM.

async function processBlocks({ count, blobAt, first, rawKey, decrypt, keep, onProgress, signal }) {
    const parts = new Array(count);
    let done = 0;
    const one = async (index) => {
        signal?.throwIfAborted();
        const isLast = index === count - 1;
        const result = await run("block", { blob: blobAt(index), index, rawKey, decrypt, keep: isLast ? keep : undefined });
        parts[index] = result.data;
        onProgress?.(++done / count);
        return result.intact;
    };
    if (first !== undefined && !(await one(first))) return null;

    let next = 0;
    let failed = false;
    const lane = async () => {
        while (!failed) {
            if (next === first) next++;
            if (next >= count) return;
            await one(next++).catch((err) => { failed = true; throw err; });
        }
    };
    await Promise.all(Array.from({ length: MAX_WORKERS }, lane));
    return parts;
}

export async function encryptFile(file, { key, publicPem, onProgress, signal }) {
    if (!file.size) throw new UserError("This file is empty, so there’s nothing to encrypt.");
    // With a public key, nobody needs to know the file's own key: it's random and travels
    // inside the file, wrapped so that only the private key can open it.
    const rawKey = publicPem
        ? new TextEncoder().encode(randomKey(43))
        : new TextEncoder().encode(key);
    if (rawKey.length < 4) throw new UserError("Use a key with at least 4 characters.", "NO_KEY");
    const wrapped = publicPem ? await wrapKey(rawKey, publicPem) : null;

    const parts = await processBlocks({
        count: Math.ceil(file.size / BLOCK_SIZE),
        blobAt: (i) => file.slice(i * BLOCK_SIZE, (i + 1) * BLOCK_SIZE),
        rawKey, decrypt: false, onProgress, signal,
    });
    return new Blob([packHeader(file.size % BLOCK_SIZE, wrapped), ...parts]);
}

export async function inspectFile(file) {
    return readHeader(new Uint8Array(await file.slice(0, MAX_HEADER).arrayBuffer()), file.size);
}

export async function decryptFile(file, { key, privatePem, onProgress, signal }) {
    const { wrappedKey, lastBlockSize, headerSize, blocks } = await inspectFile(file);
    const rawKey = wrappedKey ? await unwrapKey(wrappedKey, privatePem) : new TextEncoder().encode(key);
    if (!rawKey.length) throw new UserError("Enter the key this file was encrypted with.", "NO_KEY");

    // The last block tells us whether the key is right, so it goes first.
    const parts = await processBlocks({
        count: blocks,
        blobAt: (i) => file.slice(headerSize + i * BLOCK_SIZE, headerSize + (i + 1) * BLOCK_SIZE),
        first: blocks - 1, keep: lastBlockSize,
        rawKey, decrypt: true, onProgress, signal,
    });
    if (!parts) throw new UserError("That key doesn’t open this file. Check for typos, capitals and extra spaces.", "WRONG_KEY");
    return new Blob(parts);
}

// ---- Images -----------------------------------------------------------------------

// needsExactPixels: the image is supposed to carry something Encryptify wrote into it.
export async function loadImage(file, { needsExactPixels = false } = {}) {
    const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    if (head[0] === 137 && head[1] === 80 && head[2] === 78 && head[3] === 71) {
        return run("decodePng", { blob: file });
    }
    if (needsExactPixels && head[0] === 0xff && head[1] === 0xd8) {
        throw new UserError("This is a JPEG, and JPEG compression destroys what was stored in the pixels. Ask for the original PNG.", "JPEG");
    }
    let bitmap;
    try {
        bitmap = await createImageBitmap(file);
    } catch {
        throw new UserError("Your browser can’t open this image. Save it as PNG or JPEG and try again.", "BAD_IMAGE");
    }
    const canvas = document.createElement("canvas");
    const { width, height } = Object.assign(canvas, { width: bitmap.width, height: bitmap.height });
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const rgba = ctx.getImageData(0, 0, width, height).data;
    const rgb = new Uint8Array(width * height * 3);
    for (let i = 0, o = 0; i < rgba.length; i += 4) {
        rgb[o++] = rgba[i]; rgb[o++] = rgba[i + 1]; rgb[o++] = rgba[i + 2];
    }
    return { width, height, rgb };
}

export const encryptImage = (source, key, mode) => run("encryptImage", { source, key, mode });
export const decryptImage = (source, key, mode) => run("decryptImage", { source, key, mode });
export const hideMessage = (source, message, key, cipher) => run("hideMessage", { source, message, key, cipher });
export const readMessage = (source, key) => run("readMessage", { source, key });
export const textToImage = (message, key, cipher) => run("textToImage", { message, key, cipher });
export const imageToText = (source, key) => run("imageToText", { source, key });

// ---- Keys -------------------------------------------------------------------------

// No 0/O, 1/l/I: these get read aloud and copied by hand.
const ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function randomKey(length = 20) {
    let out = "";
    while (out.length < length) {
        for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
            if (byte < 224 && out.length < length) out += ALPHABET[byte % 56]; // 224 = 4 * 56, no bias
        }
    }
    return out;
}
