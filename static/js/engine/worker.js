// Runs the heavy work off the main thread. One job at a time; the client pools workers.
import { UserError } from "./errors.js";
import { Engine, MAX_HEADER } from "./enigmatrix.js";
import { decodePng, encodePng } from "./png.js";
import * as image from "./image.js";

const RUN = 4 * 1024 * 1024; // bytes to work on at a time

const read = async (blob, from, to) => new Uint8Array(await blob.slice(from, to).arrayBuffer());

let current = { id: null };

// The engine for a file. Every worker that helps with it opens it once for itself.
async function open(task) {
    if (current.id === task.id) return current;
    const { id, file, encrypting } = task;
    current = { id: null };
    const engine = await Engine.load();
    const opened = { id, engine };
    if (encrypting) {
        opened.header = engine.encrypt({ ...task, size: file.size });
    } else {
        opened.checked = engine.decrypt({ ...task, start: await read(file, 0, MAX_HEADER), size: file.size });
    }
    opened.perRun = Math.max(1, Math.floor(RUN / engine.blockSize));
    current = opened;
    return opened;
}

const jobs = {
    needsPrivateKey: async ({ file }) => (await Engine.load()).needsPrivateKey(await read(file, 0, MAX_HEADER), file.size),
    async open(task) {
        const { engine, header, checked, perRun } = await open(task);
        const { blocks } = engine;
        if (!task.encrypting && engine.lastBlockTells) {
            engine.checkLastBlock(await read(task.file, engine.offset(blocks - 1), engine.offset(blocks)));
        }
        return { header, checked, runs: Math.ceil(blocks / perRun) };
    },
    async run({ task, index }) {
        const { engine, perRun } = await open(task);
        const first = index * perRun;
        const end = Math.min(first + perRun, engine.blocks);
        const at = task.encrypting ? (block) => block * engine.blockSize : (block) => engine.offset(block);
        return new Blob([engine.process(first, end - first, await read(task.file, at(first), at(end)))]);
    },
    decodePng: async ({ blob }) => decodePng(new Uint8Array(await blob.arrayBuffer())),
    encryptImage: async ({ source, key, mode }) => encodePng(image.encryptImage(source, key, mode), { noise: mode !== "xor" }),
    decryptImage: async ({ source, key, mode }) => encodePng(image.decryptImage(source, key, mode)),
    hideMessage: async ({ source, message, key, cipher }) => encodePng(image.hideMessage(source, message, key, cipher)),
    readMessage: async ({ source, key }) => image.readMessage(source, key),
    textToImage: async ({ message, key, cipher }) => encodePng(image.textToImage(message, key, cipher), { noise: true }),
    imageToText: async ({ source, key }) => image.imageToText(source, key),
};

self.onmessage = async ({ data: { id, job, payload } }) => {
    try {
        self.postMessage({ id, result: await jobs[job](payload) });
    } catch (err) {
        const known = err instanceof UserError;
        if (!known) console.error(err);
        self.postMessage({ id, error: { message: err.message, name: err.name, code: known ? err.code : "UNEXPECTED" } });
    }
};
