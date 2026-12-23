// The page's side of the engine: a small pool of workers, started on first use.
import { UserError } from "./engine/errors.js";
import { cleanPem } from "./engine/rsa.js";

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
        else if (error.code === "UNEXPECTED") settle("reject", Object.assign(new Error(error.message), { name: error.name }));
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
// The file is read a few blocks at a time and never held in memory whole, so its size is
// limited by free disk space instead of RAM.

// Starting another worker takes about as long as one needs for this many runs.
const RUNS_PER_WORKER = 8;

async function processFile(task, { onProgress, signal }) {
    task.id = ++nextId;
    signal?.throwIfAborted();
    const { header, checked, runs } = await run("open", task); // finds a wrong key
    const parts = new Array(runs);
    let next = 0;
    let done = 0;
    let failed = false;
    const lane = async () => {
        while (!failed && next < runs) {
            const index = next++;
            try {
                signal?.throwIfAborted();
                parts[index] = await run("run", { task, index });
            } catch (err) {
                failed = true;
                throw err;
            }
            onProgress?.(++done / runs);
        }
    };
    const lanes = Math.min(MAX_WORKERS, Math.ceil(runs / RUNS_PER_WORKER));
    await Promise.all(Array.from({ length: lanes }, lane));
    return { blob: new Blob(header ? [header, ...parts] : parts), checked };
}

// Resolves to { blob }.
export async function encryptFile(file, { key, publicPem, ...options }) {
    if (!file.size) throw new UserError("This file is empty, so there’s nothing to encrypt.");
    if (publicPem) publicPem = cleanPem(publicPem, "PUBLIC");
    else if (new TextEncoder().encode(key).length < 4) throw new UserError("Use a key with at least 4 characters.", "NO_KEY");
    // Every worker makes the file's keys from this, so that they all make the same ones.
    // It must stay random and new for each file: using one twice would give both files away.
    const seed = crypto.getRandomValues(new Uint8Array(1024));
    return processFile({ file, encrypting: true, seed, ...(publicPem ? { publicPem } : { key }) }, options);
}

export const needsPrivateKey = (file) => run("needsPrivateKey", { file });

// Resolves to { blob, checked }. Files from before version 4 can't be checked for damage.
export async function decryptFile(file, { key, privatePem, ...options }) {
    if (privatePem) privatePem = cleanPem(privatePem, "PRIVATE");
    else if (!key) throw new UserError("Enter the key this file was encrypted with.", "NO_KEY");
    return processFile({ file, encrypting: false, ...(privatePem ? { privatePem } : { key }) }, options);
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
